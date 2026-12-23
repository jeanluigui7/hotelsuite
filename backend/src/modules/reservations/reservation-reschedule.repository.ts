import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { ConflictError } from '../../shared/errors';
import { receivedAndSettled, recalcReservationMoney } from './reservation-money';

/**
 * R2-B · Persistencia de la reprogramación de reservas.
 *
 * - Con nueva fecha: cambia fechas y precios de las habitaciones activas de la MISMA reserva; los pagos
 *   se conservan. Si el nuevo total queda por debajo de lo abonado, el excedente pasa a un anticipo a
 *   favor del cliente (registrado como gestión «REPROGRAMACION»), sin nuevo ingreso en caja.
 * - Sin fecha: la reserva se cierra, se liberan sus habitaciones y TODO el abono disponible pasa a un
 *   anticipo a favor (gestión «REPROGRAMACION_SIN_FECHA»), sin nuevo ingreso en caja.
 *
 * Concurrencia: igual que R2-A, la transacción empieza bloqueando la fila de la reserva (UPDATE
 * condicional a que siga activa) y vuelve a comprobar las habitaciones activas y el dinero disponible.
 */
const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;
type Tx = Prisma.TransactionClient;

export const RESCHEDULE_ALREADY = 'Otro usuario modificó esta reserva mientras la reprogramabas. Actualiza la pantalla.';

export interface AdvanceSeed {
  clientName: string;
  phone: string | null;
  note: string;
}

async function nextAdvanceCode(tx: Tx, branchId: string): Promise<string> {
  const rows = await tx.advance.findMany({ where: { branchId, code: { not: null } }, select: { code: true } });
  let max = 0;
  for (const r of rows) {
    const n = parseInt((r.code ?? '').replace(/\D/g, ''), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return `A-${String(max + 1).padStart(4, '0')}`;
}

/** Bloquea la reserva y confirma que sus habitaciones activas son exactamente las esperadas. */
async function lockAndCheck(tx: Tx, reservationId: string, branchId: string, activeUnitIds: string[]): Promise<void> {
  const lock = await tx.reservation.updateMany({
    where: { id: reservationId, branchId, status: { in: ['PENDING', 'CONFIRMED'] } },
    data: { updatedAt: new Date() },
  });
  if (lock.count === 0) throw new ConflictError(RESCHEDULE_ALREADY);
  const units = await tx.reservationRoom.findMany({ where: { reservationId }, select: { id: true, unitStatus: true } });
  if (units.some((u) => u.unitStatus === 'EN_ESTADIA')) throw new ConflictError('La reserva ya tiene habitaciones ingresadas: no se puede reprogramar.');
  const active = units.filter((u) => u.unitStatus === 'RESERVADA' || u.unitStatus === 'ASIGNADA').map((u) => u.id).sort();
  const expected = [...activeUnitIds].sort();
  if (active.length !== expected.length || active.some((id, i) => id !== expected[i])) throw new ConflictError(RESCHEDULE_ALREADY);
}

/** Dinero disponible para transferir: recibido verificado − ya gestionado − acreditado a estancias. */
async function availableMoney(tx: Tx, reservationId: string, applied: number): Promise<number> {
  const pend = await tx.reservationPayment.count({ where: { reservationId, verification: 'POR_VERIFICAR' } });
  if (pend > 0) throw new ConflictError('Tiene pagos por verificar: verifícalos o anula el registro antes de pasar dinero a saldo a favor.');
  const { received, settled } = await receivedAndSettled(tx, reservationId);
  return r2(Math.max(0, received - settled - applied));
}

async function createAdvance(tx: Tx, branchId: string, reservationId: string, amount: number, userId: string, seed: AdvanceSeed) {
  const code = await nextAdvanceCode(tx, branchId);
  const now = new Date();
  // Saldo a favor: el dinero ya ingresó con los pagos de la reserva → sin movimiento de caja nuevo,
  // verificado y conciliado (no aparece en «Conciliaciones y devoluciones»).
  return tx.advance.create({
    data: {
      branchId, code, clientName: seed.clientName, phone: seed.phone, amount, applied: 0, status: 'POR_APLICAR',
      method: 'RESERVA', note: seed.note, createdByUserId: userId, cashMovementId: null, cashSessionId: null,
      conciliated: true, conciliatedAt: now, conciliatedByUserId: userId,
      verification: 'VERIFICADO', verifiedAt: now, verifiedByUserId: userId, sourceReservationId: reservationId,
    },
  });
}

export interface DatedRescheduleInput {
  reservationId: string;
  branchId: string;
  userId: string;
  activeUnitIds: string[];
  header: { expectedCheckInAt: Date; expectedCheckOutAt: Date; durationMinutes: number; total: number; roomId?: string | null };
  units: { id: string; price: number; nights: number | null; nightlyPrice: number | null; releaseRoom: boolean }[];
  applied: number;
  /** Excedente (abonado − nuevo total) a pasar a saldo a favor; 0 si no hay. */
  excess: number;
  advanceSeed: AdvanceSeed;
  log: Omit<Prisma.ReservationRescheduleUncheckedCreateInput, 'reservationId' | 'branchId' | 'createdByUserId' | 'toAdvance' | 'advanceId' | 'mode'>;
  reason: string;
  exception: boolean;
}

export interface OpenRescheduleInput {
  reservationId: string;
  branchId: string;
  userId: string;
  activeUnitIds: string[];
  applied: number;
  expectedAvailable: number;
  totalBefore: number;
  advanceSeed: AdvanceSeed;
  log: Omit<Prisma.ReservationRescheduleUncheckedCreateInput, 'reservationId' | 'branchId' | 'createdByUserId' | 'toAdvance' | 'advanceId' | 'mode' | 'totalAfter' | 'paid' | 'toCheckIn' | 'toCheckOut'>;
  reason: string;
  exception: boolean;
  unitsJson: string;
}

export const reservationRescheduleRepository = {
  listByReservation(reservationId: string) {
    return prisma.reservationReschedule.findMany({ where: { reservationId }, orderBy: { createdAt: 'asc' } });
  },
  findAdvanceCodes(ids: string[]) {
    return ids.length ? prisma.advance.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }) : Promise.resolve([]);
  },
  findReschedule(id: string) {
    return prisma.reservationReschedule.findUnique({ where: { id } });
  },
  /** Historial de reprogramaciones con el código del anticipo generado (para el detalle). */
  async history(reservationId: string) {
    const rows = await prisma.reservationReschedule.findMany({ where: { reservationId }, orderBy: { createdAt: 'asc' } });
    const ids = rows.map((x) => x.advanceId).filter((x): x is string => !!x);
    const codes = new Map((ids.length ? await prisma.advance.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }) : []).map((a) => [a.id, a.code]));
    return rows.map((x) => ({
      id: x.id, modo: x.mode, entradaAntes: x.fromCheckIn.toISOString(), salidaAntes: x.fromCheckOut?.toISOString() ?? null,
      entradaNueva: x.toCheckIn?.toISOString() ?? null, salidaNueva: x.toCheckOut?.toISOString() ?? null,
      totalAntes: Number(x.totalBefore), totalNuevo: Number(x.totalAfter), pagado: Number(x.paid), aSaldoAFavor: Number(x.toAdvance),
      anticipo: x.advanceId ? codes.get(x.advanceId) ?? null : null, numerosLiberados: x.roomsReleased, motivo: x.reason,
      aceptadaPorCliente: x.clientAccepted, excepcion: x.exception, fecha: x.createdAt.toISOString(),
    }));
  },

  async applyDated(p: DatedRescheduleInput): Promise<{ rescheduleId: string; advanceId: string | null; advanceCode: string | null }> {
    return prisma.$transaction(async (tx) => {
      await lockAndCheck(tx, p.reservationId, p.branchId, p.activeUnitIds);
      let advanceId: string | null = null;
      let advanceCode: string | null = null;
      if (p.excess > EPS) {
        const available = await availableMoney(tx, p.reservationId, p.applied);
        if (p.excess > available + EPS) throw new ConflictError(`${RESCHEDULE_ALREADY} (el excedente supera lo disponible).`);
        const { received } = await receivedAndSettled(tx, p.reservationId);
        const adv = await createAdvance(tx, p.branchId, p.reservationId, p.excess, p.userId, p.advanceSeed);
        advanceId = adv.id;
        advanceCode = adv.code;
        await tx.reservationSettlement.create({
          data: {
            reservationId: p.reservationId, branchId: p.branchId, kind: 'REPROGRAMACION', scope: 'EXCEDENTE', units: null,
            reason: p.reason, observations: null, totalBefore: p.log.totalBefore, totalAfter: p.header.total, received, available,
            affected: p.excess, retained: 0, refund: 0, transferred: p.excess, advanceId: adv.id, proposedRetained: 0, penaltyPct: 0, penaltyBase: 0,
            treatment: 'SALDO_A_FAVOR', exception: p.exception, exceptionNote: null, policySnapshot: null, createdByUserId: p.userId,
          },
        });
      }
      for (const u of p.units) {
        await tx.reservationRoom.update({
          where: { id: u.id },
          data: {
            price: u.price, nights: u.nights, nightlyPrice: u.nightlyPrice,
            ...(u.releaseRoom ? { roomId: null, roomNumber: null, unitStatus: 'RESERVADA' } : {}),
          },
        });
      }
      await tx.reservation.update({ where: { id: p.reservationId }, data: p.header });
      const log = await tx.reservationReschedule.create({
        data: { ...p.log, reservationId: p.reservationId, branchId: p.branchId, createdByUserId: p.userId, mode: 'CON_FECHA', toAdvance: p.excess > EPS ? p.excess : 0, advanceId },
      });
      await recalcReservationMoney(tx, p.reservationId);
      return { rescheduleId: log.id, advanceId, advanceCode };
    });
  },

  async applyOpen(p: OpenRescheduleInput): Promise<{ rescheduleId: string; settlementId: string; advanceId: string; advanceCode: string | null; amount: number }> {
    return prisma.$transaction(async (tx) => {
      await lockAndCheck(tx, p.reservationId, p.branchId, p.activeUnitIds);
      const available = await availableMoney(tx, p.reservationId, p.applied);
      if (available <= EPS) throw new ConflictError('La reserva no tiene abono disponible: para quitarla usa Cancelar reserva.');
      if (Math.abs(available - p.expectedAvailable) > EPS) throw new ConflictError(RESCHEDULE_ALREADY);
      await tx.reservationRoom.updateMany({ where: { id: { in: p.activeUnitIds } }, data: { unitStatus: 'CANCELADA' } });
      const adv = await createAdvance(tx, p.branchId, p.reservationId, available, p.userId, p.advanceSeed);
      const { received } = await receivedAndSettled(tx, p.reservationId);
      const s = await tx.reservationSettlement.create({
        data: {
          reservationId: p.reservationId, branchId: p.branchId, kind: 'REPROGRAMACION_SIN_FECHA', scope: 'TOTAL', units: p.unitsJson,
          reason: p.reason, observations: null, totalBefore: p.totalBefore, totalAfter: p.totalBefore, received, available,
          affected: available, retained: 0, refund: 0, transferred: available, advanceId: adv.id, proposedRetained: 0, penaltyPct: 0, penaltyBase: 0,
          treatment: 'SALDO_A_FAVOR', exception: p.exception, exceptionNote: null, policySnapshot: null, createdByUserId: p.userId,
        },
      });
      await tx.reservation.update({ where: { id: p.reservationId }, data: { status: 'CANCELLED', notes: `Reprogramación sin fecha: ${p.reason}` } });
      const log = await tx.reservationReschedule.create({
        data: {
          ...p.log, reservationId: p.reservationId, branchId: p.branchId, createdByUserId: p.userId, mode: 'SIN_FECHA',
          totalAfter: p.totalBefore, paid: available, toAdvance: available, advanceId: adv.id, toCheckIn: null, toCheckOut: null,
        },
      });
      await recalcReservationMoney(tx, p.reservationId);
      return { rescheduleId: log.id, settlementId: s.id, advanceId: adv.id, advanceCode: adv.code, amount: available };
    });
  },
};
