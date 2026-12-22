import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

/**
 * R1-B4 · Acceso a datos de la bandeja «Por conciliar» (pagos de reserva y anticipos).
 *
 * Cada transición (verificar, conciliar, anular) se «reclama» con un UPDATE condicional dentro de una
 * transacción: solo la primera petición encuentra la fila en el estado de origen; una segunda petición
 * simultánea se bloquea hasta el commit y luego no encuentra fila (count 0) → no se duplica el
 * movimiento de caja ni la verificación.
 */
export type PaymentSource = 'RESERVA' | 'ANTICIPO';

export type ConciliateMovement = {
  cashSessionId: string;
  branchId: string;
  amount: number;
  concept: string;
  method: string;
  reference: string | null;
  note: string | null;
  category: string;
  createdByUserId: string;
  /** Virtuales ya verificados: el movimiento nace VERIFICADO (no queda como pendiente del cuadre virtual). */
  verifyState: string | null;
  verifiedByUserId: string | null;
  verifiedAt: Date | null;
};

/** Pagado (solo VERIFICADO) y saldo de la reserva, recalculados dentro de la transacción. */
async function recalcPaid(tx: Prisma.TransactionClient, reservationId: string): Promise<{ total: number; paid: number }> {
  const agg = await tx.reservationPayment.aggregate({ where: { reservationId, verification: 'VERIFICADO' }, _sum: { amount: true } });
  const paid = Number(agg._sum.amount ?? 0);
  const r = await tx.reservation.findUnique({ where: { id: reservationId }, select: { total: true } });
  const total = Number(r?.total ?? 0);
  await tx.reservation.update({ where: { id: reservationId }, data: { paid, balance: total - paid } });
  return { total, paid };
}

const pendingWhere = {
  OR: [{ verification: 'POR_VERIFICAR' }, { verification: 'VERIFICADO', conciliated: false }],
};

export const paymentReconciliationRepository = {
  recalcPaid: (reservationId: string) => prisma.$transaction((tx) => recalcPaid(tx, reservationId)),

  /** Pagos de reserva pendientes (por verificar o verificados sin caja) de la sucursal. */
  listReservationPending(branchId: string) {
    return prisma.reservationPayment.findMany({
      where: { kind: 'RECIBIDO', reservation: { branchId }, ...pendingWhere },
      include: { reservation: { select: { id: true, code: true, contactName: true, guestName: true, status: true } } },
      orderBy: { paidAt: 'asc' },
    });
  },
  listAdvancePending(branchId: string) {
    return prisma.advance.findMany({ where: { branchId, ...pendingWhere }, orderBy: { createdAt: 'asc' } });
  },

  findReservationPayment(id: string) {
    return prisma.reservationPayment.findUnique({
      where: { id },
      include: { reservation: { select: { id: true, branchId: true, code: true, contactName: true, guestName: true, status: true } } },
    });
  },
  findAdvance(id: string) {
    return prisma.advance.findUnique({ where: { id } });
  },

  /** Suma de pagos POR_VERIFICAR de una reserva (no cuentan, pero sí reservan saldo contra sobrepagos). */
  async porVerificarSum(reservationId: string): Promise<number> {
    const agg = await prisma.reservationPayment.aggregate({ where: { reservationId, verification: 'POR_VERIFICAR' }, _sum: { amount: true } });
    return Number(agg._sum.amount ?? 0);
  },
  countPorVerificar(reservationId: string): Promise<number> {
    return prisma.reservationPayment.count({ where: { reservationId, verification: 'POR_VERIFICAR' } });
  },

  // ── Verificar ────────────────────────────────────────────────────────────────────────────────
  /** POR_VERIFICAR → VERIFICADO. Devuelve false si otro usuario ya lo resolvió. */
  async verifyReservationPayment(id: string, reservationId: string, userId: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const r = await tx.reservationPayment.updateMany({
        where: { id, verification: 'POR_VERIFICAR' },
        data: { verification: 'VERIFICADO', verifiedAt: new Date(), verifiedByUserId: userId },
      });
      if (r.count === 0) return false;
      await recalcPaid(tx, reservationId);
      return true;
    });
  },
  async verifyAdvance(id: string, userId: string): Promise<boolean> {
    const r = await prisma.advance.updateMany({
      where: { id, verification: 'POR_VERIFICAR' },
      data: { verification: 'VERIFICADO', verifiedAt: new Date(), verifiedByUserId: userId },
    });
    return r.count > 0;
  },

  // ── Conciliar ────────────────────────────────────────────────────────────────────────────────
  /** VERIFICADO sin caja → conciliado con UN movimiento IN en la caja indicada. false si ya lo estaba. */
  async conciliateReservationPayment(id: string, userId: string, mv: ConciliateMovement): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const r = await tx.reservationPayment.updateMany({
        where: { id, kind: 'RECIBIDO', verification: 'VERIFICADO', conciliated: false, cashMovementId: null },
        data: { conciliated: true, conciliatedAt: now, conciliatedByUserId: userId, cashSessionId: mv.cashSessionId },
      });
      if (r.count === 0) return null;
      const m = await tx.cashMovement.create({ data: { ...mv, type: 'IN' } });
      await tx.reservationPayment.update({ where: { id }, data: { cashMovementId: m.id } });
      return m.id;
    });
  },
  async conciliateAdvance(id: string, userId: string, mv: ConciliateMovement): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const r = await tx.advance.updateMany({
        where: { id, verification: 'VERIFICADO', conciliated: false, cashMovementId: null },
        data: { conciliated: true, conciliatedAt: now, conciliatedByUserId: userId, cashSessionId: mv.cashSessionId },
      });
      if (r.count === 0) return null;
      const m = await tx.cashMovement.create({ data: { ...mv, type: 'IN' } });
      await tx.advance.update({ where: { id }, data: { cashMovementId: m.id } });
      return m.id;
    });
  },

  // ── Anular (solo registros POR_VERIFICAR: nunca dinero recibido) ────────────────────────────────
  async voidReservationPayment(id: string, reservationId: string, userId: string, reason: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const r = await tx.reservationPayment.updateMany({
        where: { id, verification: 'POR_VERIFICAR', conciliated: false, cashMovementId: null },
        data: { verification: 'ANULADO', voidedAt: new Date(), voidedByUserId: userId, voidReason: reason },
      });
      if (r.count === 0) return false;
      await recalcPaid(tx, reservationId);
      return true;
    });
  },
  async voidAdvance(id: string, userId: string, reason: string): Promise<boolean> {
    const r = await prisma.advance.updateMany({
      where: { id, verification: 'POR_VERIFICAR', conciliated: false, cashMovementId: null, applied: 0 },
      data: { verification: 'ANULADO', voidedAt: new Date(), voidedByUserId: userId, voidReason: reason },
    });
    return r.count > 0;
  },
};
