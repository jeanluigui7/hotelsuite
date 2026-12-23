import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { ConflictError } from '../../shared/errors';
import { receivedAndSettled, recalcReservationMoney } from './reservation-money';

/**
 * R2-A · Persistencia de la gestión del dinero (cancelación / No show / tentativa vencida) y de las
 * devoluciones de reserva.
 *
 * Concurrencia: la transacción empieza con un UPDATE condicional sobre la fila de la reserva (solo si
 * sigue activa). Eso toma el bloqueo exclusivo de la fila: una segunda gestión simultánea de la misma
 * reserva espera al commit de la primera y luego relee el estado ya confirmado (habitaciones canceladas,
 * importe ya gestionado). Las habitaciones se reclaman con otro UPDATE condicional: si alguna ya no está
 * activa, la gestión se rechaza. Así nunca se gestiona (ni se devuelve) dos veces el mismo dinero.
 */
const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;

export const SETTLEMENT_ALREADY = 'Otro usuario ya gestionó esta reserva o alguna de sus habitaciones. Actualiza la pantalla.';
export const REFUND_ALREADY = 'Otro usuario ya registró esta devolución. Actualiza la bandeja.';

export type RefundMovement = {
  cashSessionId: string;
  branchId: string;
  amount: number;
  concept: string;
  method: string;
  reference: string | null;
  note: string | null;
  category: string;
  createdByUserId: string;
};

export interface ApplySettlementInput {
  reservationId: string;
  branchId: string;
  userId: string;
  unitIds: string[];
  /** Estado final de la reserva si se gestionan todas sus habitaciones activas; null = parcial. */
  newStatus: string | null;
  totalAfter: number;
  /** Prepago ya acreditado a estancias (no se puede volver a gestionar). */
  applied: number;
  notes: string | null;
  settlement: Omit<Prisma.ReservationSettlementUncheckedCreateInput, 'reservationId' | 'branchId' | 'createdByUserId' | 'received' | 'available'>;
  refund: null | {
    amount: number;
    method: string;
    reference: string | null;
    note: string | null;
    /** Devolver ahora: egreso de caja en la misma transacción. null = queda PENDIENTE. */
    movement: RefundMovement | null;
  };
}

export const reservationSettlementRepository = {
  listByReservation(reservationId: string) {
    return Promise.all([
      prisma.reservationSettlement.findMany({ where: { reservationId }, orderBy: { createdAt: 'asc' } }),
      prisma.reservationRefund.findMany({ where: { reservationId }, orderBy: { createdAt: 'asc' } }),
    ]);
  },

  async settledSum(reservationId: string): Promise<number> {
    const agg = await prisma.reservationSettlement.aggregate({ where: { reservationId }, _sum: { affected: true } });
    return r2(Number(agg._sum.affected ?? 0));
  },

  countSettlements(reservationId: string): Promise<number> {
    return prisma.reservationSettlement.count({ where: { reservationId } });
  },

  async apply(p: ApplySettlementInput): Promise<{ settlementId: string; refundId: string | null; cashMovementId: string | null }> {
    return prisma.$transaction(async (tx) => {
      // 1) Bloqueo de la fila de la reserva (y confirmación de que sigue activa).
      const lock = await tx.reservation.updateMany({
        where: { id: p.reservationId, branchId: p.branchId, status: { in: ['PENDING', 'CONFIRMED'] } },
        data: { updatedAt: new Date() },
      });
      if (lock.count === 0) throw new ConflictError(SETTLEMENT_ALREADY);

      // 2) Reclamo de las habitaciones: todas deben seguir activas.
      const claim = await tx.reservationRoom.updateMany({
        where: { id: { in: p.unitIds }, reservationId: p.reservationId, unitStatus: { in: ['RESERVADA', 'ASIGNADA'] } },
        data: { unitStatus: 'CANCELADA' },
      });
      if (claim.count !== p.unitIds.length) throw new ConflictError(SETTLEMENT_ALREADY);

      // 3) Nada por verificar y el importe gestionado nunca supera lo recibido y disponible.
      const pendingVerify = await tx.reservationPayment.count({ where: { reservationId: p.reservationId, verification: 'POR_VERIFICAR' } });
      if (pendingVerify > 0) throw new ConflictError('Tiene pagos por verificar: verifícalos o anula el registro antes de gestionar la reserva.');
      const { received, settled } = await receivedAndSettled(tx, p.reservationId);
      const available = r2(Math.max(0, received - settled - p.applied));
      const affected = Number(p.settlement.affected);
      if (affected > available + EPS) throw new ConflictError(`El importe a gestionar (S/ ${affected.toFixed(2)}) supera lo disponible (S/ ${available.toFixed(2)}). ${SETTLEMENT_ALREADY}`);

      // 4) Registro de la gestión (los pagos originales no se tocan).
      const s = await tx.reservationSettlement.create({
        data: { ...p.settlement, reservationId: p.reservationId, branchId: p.branchId, createdByUserId: p.userId, received, available },
      });

      // 5) Devolución: PENDIENTE (sin egreso) o realizada ahora con su egreso de caja.
      let refundId: string | null = null;
      let cashMovementId: string | null = null;
      if (p.refund && p.refund.amount > EPS) {
        const now = new Date();
        const rf = await tx.reservationRefund.create({
          data: {
            settlementId: s.id, reservationId: p.reservationId, branchId: p.branchId, amount: p.refund.amount,
            method: p.refund.method, reference: p.refund.reference, note: p.refund.note, createdByUserId: p.userId,
            status: p.refund.movement ? 'REALIZADA' : 'PENDIENTE',
            executedAt: p.refund.movement ? now : null, executedByUserId: p.refund.movement ? p.userId : null,
            cashSessionId: p.refund.movement?.cashSessionId ?? null,
          },
        });
        refundId = rf.id;
        if (p.refund.movement) {
          const m = await tx.cashMovement.create({ data: { ...p.refund.movement, type: 'OUT' } });
          cashMovementId = m.id;
          await tx.reservationRefund.update({ where: { id: rf.id }, data: { cashMovementId: m.id } });
        }
      }

      // 6) Cabecera: nuevo total, estado final (si es total) y montos recalculados.
      const data: Prisma.ReservationUncheckedUpdateInput = { total: p.totalAfter };
      if (p.newStatus) data.status = p.newStatus;
      if (p.notes) data.notes = p.notes;
      await tx.reservation.update({ where: { id: p.reservationId }, data });
      await recalcReservationMoney(tx, p.reservationId);
      return { settlementId: s.id, refundId, cashMovementId };
    });
  },

  // ── Devoluciones pendientes ─────────────────────────────────────────────────────────────────
  listPendingRefunds(branchId: string) {
    return prisma.reservationRefund.findMany({ where: { branchId, status: 'PENDIENTE' }, orderBy: { createdAt: 'asc' } });
  },
  /** Reserva y gestión de cada devolución pendiente (para la bandeja). */
  async refundContext(reservationIds: string[], settlementIds: string[]) {
    const [resvs, sets] = await Promise.all([
      reservationIds.length ? prisma.reservation.findMany({ where: { id: { in: reservationIds } }, select: { id: true, code: true, contactName: true, guestName: true } }) : Promise.resolve([]),
      settlementIds.length ? prisma.reservationSettlement.findMany({ where: { id: { in: settlementIds } }, select: { id: true, kind: true, reason: true } }) : Promise.resolve([]),
    ]);
    return { resvs, sets };
  },
  findRefund(id: string) {
    return prisma.reservationRefund.findUnique({ where: { id } });
  },
  findSettlement(id: string) {
    return prisma.reservationSettlement.findUnique({ where: { id } });
  },
  async pendingRefundsSummary(branchId: string): Promise<{ n: number; total: number }> {
    const agg = await prisma.reservationRefund.aggregate({ where: { branchId, status: 'PENDIENTE' }, _sum: { amount: true }, _count: true });
    return { n: agg._count, total: r2(Number(agg._sum.amount ?? 0)) };
  },

  /** PENDIENTE → REALIZADA con UN egreso de caja. null si otro usuario ya la ejecutó. */
  async executeRefund(id: string, userId: string, mv: RefundMovement): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const r = await tx.reservationRefund.updateMany({
        where: { id, status: 'PENDIENTE', cashMovementId: null },
        data: { status: 'REALIZADA', executedAt: now, executedByUserId: userId, method: mv.method, reference: mv.reference, cashSessionId: mv.cashSessionId },
      });
      if (r.count === 0) return null;
      const m = await tx.cashMovement.create({ data: { ...mv, type: 'OUT' } });
      await tx.reservationRefund.update({ where: { id }, data: { cashMovementId: m.id } });
      return m.id;
    });
  },

  // ── Resumen financiero (sin duplicar ingresos) ──────────────────────────────────────────────
  async moneySummary(branchId: string, from: Date, to: Date) {
    const [adel, antic, refDone, refPend, ret] = await Promise.all([
      prisma.reservationPayment.aggregate({ where: { reservation: { branchId }, kind: 'RECIBIDO', verification: 'VERIFICADO', paidAt: { gte: from, lt: to } }, _sum: { amount: true }, _count: true }),
      // R2-B · los saldos a favor (sourceReservationId) no son ingreso nuevo: ya entraron como adelanto.
      prisma.advance.aggregate({ where: { branchId, verification: 'VERIFICADO', sourceReservationId: null, createdAt: { gte: from, lt: to } }, _sum: { amount: true }, _count: true }),
      prisma.reservationRefund.aggregate({ where: { branchId, status: 'REALIZADA', executedAt: { gte: from, lt: to } }, _sum: { amount: true }, _count: true }),
      prisma.reservationRefund.aggregate({ where: { branchId, status: 'PENDIENTE' }, _sum: { amount: true }, _count: true }),
      prisma.reservationSettlement.aggregate({ where: { branchId, retained: { gt: 0 }, createdAt: { gte: from, lt: to } }, _sum: { retained: true }, _count: true }),
    ]);
    return {
      adelantosRecibidos: { n: adel._count, total: r2(Number(adel._sum.amount ?? 0)) },
      anticiposRecibidos: { n: antic._count, total: r2(Number(antic._sum.amount ?? 0)) },
      devolucionesRealizadas: { n: refDone._count, total: r2(Number(refDone._sum.amount ?? 0)) },
      devolucionesPendientes: { n: refPend._count, total: r2(Number(refPend._sum.amount ?? 0)) },
      penalidadesRetenidas: { n: ret._count, total: r2(Number(ret._sum.retained ?? 0)) },
    };
  },
};
