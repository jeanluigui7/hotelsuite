import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { recalcReservationMoney } from './reservation-money';

/**
 * FASE 2 · Bloque A (dinero y caja) — acceso a datos de la custodia del dinero de reservas y anticipos:
 * registro atómico pago + movimiento de caja, confirmación del efectivo por el dueño de la caja,
 * regularización (vínculo / caja cerrada original) y anulación/corrección conscientes de la reserva.
 *
 * Cada transición se «reclama» con un UPDATE condicional (updateMany … cashMovementId: null) dentro de
 * una transacción: una segunda petición simultánea no encuentra fila → nunca se duplica dinero.
 */
type Tx = Prisma.TransactionClient;
export type MoneySource = 'RESERVA' | 'ANTICIPO';

export type NewCashMovement = {
  cashSessionId: string;
  branchId: string;
  amount: number;
  concept: string;
  method: string;
  reference: string | null;
  note: string | null;
  category: string;
  createdByUserId: string;
  verifyState?: string | null;
  verifiedByUserId?: string | null;
  verifiedAt?: Date | null;
  createdAt?: Date;
};

export const RESERVATION_CASH_CATEGORIES = ['RESERVA', 'ANTICIPO', 'DEVOLUCION'];

const resvSelect = { id: true, branchId: true, code: true, contactName: true, guestName: true, status: true, total: true, paid: true } as const;

/** Link of a cash movement to the reservation money that created it (reverse lookup by cashMovementId). */
export interface MovementReservationLink {
  source: 'RESERVA' | 'ANTICIPO' | 'DEVOLUCION';
  /** ReservationPayment / Advance / ReservationRefund id. */
  id: string;
  reservationId: string | null;
  code: string;
  client: string;
  /** ANTICIPO_RESERVA (first payment) | ABONO (later payment) | ANTICIPO (stand-alone advance) | DEVOLUCION. */
  kind: 'ANTICIPO_RESERVA' | 'ABONO' | 'ANTICIPO' | 'DEVOLUCION';
  amount: number;
  method: string | null;
  verification: string | null;
  cashLinkMode: string | null;
  receivedByUserId: string | null;
  createdByUserId: string | null;
  regularizationReason: string | null;
  paidAt: Date;
}

export const reservationCashRepository = {
  // ── Registro atómico (pago / anticipo + movimiento de caja) ───────────────────────────────────
  /** Creates the reservation payment and, when given, its cash movement IN the same transaction; recalculates the money. */
  async createReservationPayment(reservationId: string, payment: Omit<Prisma.ReservationPaymentUncheckedCreateInput, 'reservationId'>, mv: NewCashMovement | null) {
    return prisma.$transaction(async (tx) => {
      let cashMovementId: string | null = null;
      if (mv) cashMovementId = (await tx.cashMovement.create({ data: { ...mv, type: 'IN' } })).id;
      await tx.reservationPayment.create({ data: { ...payment, reservationId, cashMovementId } });
      const { total, paid } = await recalcReservationMoney(tx, reservationId);
      return { total, paid, cashMovementId };
    });
  },

  /** Creates the advance and, when given, its cash movement IN the same transaction. */
  async createAdvance(data: Prisma.AdvanceUncheckedCreateInput, mv: NewCashMovement | null) {
    return prisma.$transaction(async (tx) => {
      let cashMovementId: string | null = null;
      if (mv) cashMovementId = (await tx.cashMovement.create({ data: { ...mv, type: 'IN' } })).id;
      return tx.advance.create({ data: { ...data, cashMovementId } });
    });
  },

  // ── Lecturas ───────────────────────────────────────────────────────────────────────────────
  findReservationPayment(id: string) {
    return prisma.reservationPayment.findUnique({ where: { id }, include: { reservation: { select: resvSelect } } });
  },
  findAdvance(id: string) {
    return prisma.advance.findUnique({ where: { id } });
  },
  findMovement(id: string) {
    return prisma.cashMovement.findUnique({ where: { id } });
  },
  findSession(id: string) {
    return prisma.cashSession.findUnique({ where: { id } });
  },
  /** Number + status of cash sessions by id. */
  async sessionsInfo(ids: string[]): Promise<Map<string, { number: number | null; status: string; openedByUserId: string; openedAt: Date; closedAt: Date | null }>> {
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return new Map();
    const rows = await prisma.cashSession.findMany({ where: { id: { in: uniq } }, select: { id: true, number: true, status: true, openedByUserId: true, openedAt: true, closedAt: true } });
    return new Map(rows.map((r) => [r.id, { number: r.number, status: r.status, openedByUserId: r.openedByUserId, openedAt: r.openedAt, closedAt: r.closedAt }]));
  },

  /** Cash receipts waiting for the confirmation of the owner of this cash session. */
  async listPendingReceipts(cashSessionId: string) {
    const where = { pendingCashSessionId: cashSessionId, cashConfirmState: 'PENDIENTE', verification: 'VERIFICADO', cashMovementId: null };
    const [rps, ads] = await Promise.all([
      prisma.reservationPayment.findMany({ where: { ...where, kind: 'RECIBIDO' }, include: { reservation: { select: resvSelect } }, orderBy: { paidAt: 'asc' } }),
      prisma.advance.findMany({ where, orderBy: { createdAt: 'asc' } }),
    ]);
    return { rps, ads };
  },
  async countPendingReceipts(cashSessionId: string): Promise<number> {
    const where = { pendingCashSessionId: cashSessionId, cashConfirmState: 'PENDIENTE', verification: 'VERIFICADO', cashMovementId: null };
    const [a, b] = await Promise.all([prisma.reservationPayment.count({ where: { ...where, kind: 'RECIBIDO' } }), prisma.advance.count({ where })]);
    return a + b;
  },

  // ── Confirmación del efectivo por el dueño de la caja (D1) ─────────────────────────────────────
  async confirmReceipt(source: MoneySource, id: string, sessionId: string, userId: string, mv: NewCashMovement): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const where = { id, pendingCashSessionId: sessionId, cashConfirmState: 'PENDIENTE', verification: 'VERIFICADO', cashMovementId: null, conciliated: false };
      const data = {
        cashConfirmState: 'CONFIRMADO', cashConfirmedAt: now, cashConfirmedByUserId: userId, cashLinkMode: 'CONFIRMACION',
        conciliated: true, conciliatedAt: now, conciliatedByUserId: userId, cashSessionId: sessionId, receivedByUserId: userId,
      };
      const r = source === 'RESERVA' ? await tx.reservationPayment.updateMany({ where: { ...where, kind: 'RECIBIDO' }, data }) : await tx.advance.updateMany({ where, data });
      if (r.count === 0) return null;
      const m = await tx.cashMovement.create({ data: { ...mv, type: 'IN' } });
      if (source === 'RESERVA') await tx.reservationPayment.update({ where: { id }, data: { cashMovementId: m.id } });
      else await tx.advance.update({ where: { id }, data: { cashMovementId: m.id } });
      return m.id;
    });
  },
  async rejectReceipt(source: MoneySource, id: string, sessionId: string, userId: string, reason: string): Promise<boolean> {
    const where = { id, pendingCashSessionId: sessionId, cashConfirmState: 'PENDIENTE', cashMovementId: null };
    const data = { cashConfirmState: 'RECHAZADO', cashConfirmedAt: new Date(), cashConfirmedByUserId: userId, regularizationReason: `Recepción rechazada por el responsable de caja: ${reason}` };
    const r = source === 'RESERVA' ? await prisma.reservationPayment.updateMany({ where, data }) : await prisma.advance.updateMany({ where, data });
    return r.count > 0;
  },
  /** Assigns a «verificado sin caja» CASH payment to the confirmation of the owner of an open cash (tray → D1 flow). */
  async assignPendingConfirmation(source: MoneySource, id: string, sessionId: string, ownerUserId: string): Promise<boolean> {
    const where = { id, verification: 'VERIFICADO', conciliated: false, cashMovementId: null };
    const data = { pendingCashSessionId: sessionId, cashConfirmState: 'PENDIENTE', receivedByUserId: ownerUserId, cashConfirmedAt: null, cashConfirmedByUserId: null };
    const r = source === 'RESERVA' ? await prisma.reservationPayment.updateMany({ where: { ...where, kind: 'RECIBIDO' }, data }) : await prisma.advance.updateMany({ where, data });
    return r.count > 0;
  },

  // ── Regularización (D2) ─────────────────────────────────────────────────────────────────────
  /** Movement ids (of the list) already linked to any reservation payment, advance or refund. */
  async linkedMovementIds(ids: string[], tx: Tx = prisma): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const [a, b, c] = await Promise.all([
      tx.reservationPayment.findMany({ where: { cashMovementId: { in: ids } }, select: { cashMovementId: true } }),
      tx.advance.findMany({ where: { cashMovementId: { in: ids } }, select: { cashMovementId: true } }),
      tx.reservationRefund.findMany({ where: { cashMovementId: { in: ids } }, select: { cashMovementId: true } }),
    ]);
    return new Set([...a, ...b, ...c].map((x) => x.cashMovementId).filter((x): x is string => !!x));
  },
  /** Existing IN movements of the branch with the same amount and method, not voided (candidates to link). */
  candidateMovements(branchId: string, amount: number, method: string, since: Date) {
    const methodWhere: Prisma.CashMovementWhereInput = method === 'CASH' ? { OR: [{ method: 'CASH' }, { method: null }] } : { method };
    return prisma.cashMovement.findMany({
      where: { branchId, type: 'IN', voided: false, amount, createdAt: { gte: since }, ...methodWhere },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  },
  /** Links the payment/advance to an EXISTING movement (no new money). null = already resolved or movement taken. */
  async linkToMovement(source: MoneySource, id: string, movementId: string, cashSessionId: string, userId: string, reason: string): Promise<'OK' | 'ALREADY' | 'TAKEN'> {
    return prisma.$transaction(async (tx) => {
      const taken = await this.linkedMovementIds([movementId], tx);
      if (taken.size) return 'TAKEN';
      const now = new Date();
      const where = { id, verification: 'VERIFICADO', conciliated: false, cashMovementId: null };
      const data = {
        cashMovementId: movementId, cashSessionId, conciliated: true, conciliatedAt: now, conciliatedByUserId: userId,
        cashLinkMode: 'VINCULO', regularizationReason: reason, cashConfirmState: null,
      };
      const r = source === 'RESERVA' ? await tx.reservationPayment.updateMany({ where: { ...where, kind: 'RECIBIDO' }, data }) : await tx.advance.updateMany({ where, data });
      return r.count === 0 ? 'ALREADY' : 'OK';
    });
  },
  /** Creates the missing movement in a given cash (open: CONCILIACION; closed original: HISTORICO). */
  async conciliateInto(source: MoneySource, id: string, mode: 'CONCILIACION' | 'HISTORICO', userId: string, reason: string | null, mv: NewCashMovement): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const where = { id, verification: 'VERIFICADO', conciliated: false, cashMovementId: null };
      const data = {
        conciliated: true, conciliatedAt: now, conciliatedByUserId: userId, cashSessionId: mv.cashSessionId,
        cashLinkMode: mode, cashConfirmState: null, ...(reason ? { regularizationReason: reason } : {}),
      };
      const r = source === 'RESERVA' ? await tx.reservationPayment.updateMany({ where: { ...where, kind: 'RECIBIDO' }, data }) : await tx.advance.updateMany({ where, data });
      if (r.count === 0) return null;
      const m = await tx.cashMovement.create({ data: { ...mv, type: 'IN' } });
      if (source === 'RESERVA') await tx.reservationPayment.update({ where: { id }, data: { cashMovementId: m.id } });
      else await tx.advance.update({ where: { id }, data: { cashMovementId: m.id } });
      return m.id;
    });
  },

  // ── Anular registro incorrecto / corregir (conscientes de la reserva) ───────────────────────────
  /** VERIFICADO → ANULADO (registro incorrecto, no es devolución) + soft-void of its movement. */
  async voidRegistered(source: MoneySource, id: string, userId: string, reason: string): Promise<{ ok: boolean; movementId: string | null }> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const data = { verification: 'ANULADO', voidedAt: now, voidedByUserId: userId, voidReason: reason, cashConfirmState: null };
      let movementId: string | null = null;
      if (source === 'RESERVA') {
        const p = await tx.reservationPayment.findUnique({ where: { id }, select: { reservationId: true, cashMovementId: true } });
        if (!p) return { ok: false, movementId: null };
        const r = await tx.reservationPayment.updateMany({ where: { id, verification: 'VERIFICADO', kind: 'RECIBIDO' }, data });
        if (r.count === 0) return { ok: false, movementId: null };
        movementId = p.cashMovementId;
        await recalcReservationMoney(tx, p.reservationId);
      } else {
        const a = await tx.advance.findUnique({ where: { id }, select: { cashMovementId: true } });
        if (!a) return { ok: false, movementId: null };
        const r = await tx.advance.updateMany({ where: { id, verification: 'VERIFICADO', applied: 0 }, data });
        if (r.count === 0) return { ok: false, movementId: null };
        movementId = a.cashMovementId;
      }
      if (movementId) await tx.cashMovement.updateMany({ where: { id: movementId, voided: false }, data: { voided: true, voidedAt: now, voidedByUserId: userId, voidReason: reason } });
      return { ok: true, movementId };
    });
  },
  /** Corrects amount / method / reference of a VERIFICADO payment/advance and its movement consistently. */
  async correctRegistered(source: MoneySource, id: string, patch: { amount: number; method: string; reference: string | null }, movementId: string | null): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      if (source === 'RESERVA') {
        const r = await tx.reservationPayment.updateMany({ where: { id, verification: 'VERIFICADO', kind: 'RECIBIDO' }, data: patch });
        if (r.count === 0) return false;
        const p = await tx.reservationPayment.findUnique({ where: { id }, select: { reservationId: true } });
        if (p) await recalcReservationMoney(tx, p.reservationId);
      } else {
        const r = await tx.advance.updateMany({ where: { id, verification: 'VERIFICADO' }, data: patch });
        if (r.count === 0) return false;
      }
      if (movementId) await tx.cashMovement.updateMany({ where: { id: movementId, voided: false }, data: patch });
      return true;
    });
  },

  // ── Reverse lookup for the cash detail ─────────────────────────────────────────────────────────
  async linksForMovements(ids: string[]): Promise<Map<string, MovementReservationLink>> {
    const out = new Map<string, MovementReservationLink>();
    if (!ids.length) return out;
    const [rps, ads, rfs] = await Promise.all([
      prisma.reservationPayment.findMany({ where: { cashMovementId: { in: ids } }, include: { reservation: { select: resvSelect } } }),
      prisma.advance.findMany({ where: { cashMovementId: { in: ids } } }),
      prisma.reservationRefund.findMany({ where: { cashMovementId: { in: ids } } }),
    ]);
    // First vs later payment: earliest RECIBIDO payment of the reservation that was not voided.
    const resvIds = [...new Set([...rps.map((p) => p.reservationId), ...rfs.map((f) => f.reservationId)])];
    const all = resvIds.length
      ? await prisma.reservationPayment.findMany({ where: { reservationId: { in: resvIds }, kind: 'RECIBIDO' }, select: { id: true, reservationId: true, paidAt: true, verification: true }, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }] })
      : [];
    const isFirst = (p: { id: string; reservationId: string }): boolean => {
      const idx = all.findIndex((x) => x.id === p.id);
      return !all.some((x, i) => x.reservationId === p.reservationId && x.id !== p.id && x.verification !== 'ANULADO' && i < idx);
    };
    for (const p of rps) {
      if (!p.cashMovementId) continue;
      out.set(p.cashMovementId, {
        source: 'RESERVA', id: p.id, reservationId: p.reservationId,
        code: p.reservation.code ?? `R-${p.reservationId.slice(0, 6)}`, client: p.reservation.contactName ?? p.reservation.guestName ?? 'Cliente',
        kind: isFirst(p) ? 'ANTICIPO_RESERVA' : 'ABONO', amount: Number(p.amount), method: p.method, verification: p.verification,
        cashLinkMode: p.cashLinkMode, receivedByUserId: p.receivedByUserId, createdByUserId: p.createdByUserId, regularizationReason: p.regularizationReason, paidAt: p.paidAt,
      });
    }
    for (const a of ads) {
      if (!a.cashMovementId) continue;
      out.set(a.cashMovementId, {
        source: 'ANTICIPO', id: a.id, reservationId: null, code: a.code ?? `A-${a.id.slice(0, 6)}`, client: a.clientName,
        kind: 'ANTICIPO', amount: Number(a.amount), method: a.method, verification: a.verification,
        cashLinkMode: a.cashLinkMode, receivedByUserId: a.receivedByUserId, createdByUserId: a.createdByUserId, regularizationReason: a.regularizationReason, paidAt: a.createdAt,
      });
    }
    if (rfs.length) {
      const rv = await prisma.reservation.findMany({ where: { id: { in: [...new Set(rfs.map((f) => f.reservationId))] } }, select: { id: true, code: true, contactName: true, guestName: true } });
      const rvMap = new Map(rv.map((r) => [r.id, r]));
      for (const f of rfs) {
        if (!f.cashMovementId) continue;
        const r = rvMap.get(f.reservationId);
        out.set(f.cashMovementId, {
          source: 'DEVOLUCION', id: f.id, reservationId: f.reservationId, code: r?.code ?? `R-${f.reservationId.slice(0, 6)}`, client: r?.contactName ?? r?.guestName ?? 'Cliente',
          kind: 'DEVOLUCION', amount: Number(f.amount), method: f.method, verification: null,
          cashLinkMode: null, receivedByUserId: null, createdByUserId: f.executedByUserId ?? f.createdByUserId, regularizationReason: null, paidAt: f.executedAt ?? f.createdAt,
        });
      }
    }
    return out;
  },

  /** Is this movement linked to reservation money (payment / advance / refund)? */
  async isLinked(movementId: string): Promise<boolean> {
    return (await this.linkedMovementIds([movementId])).size > 0;
  },
};
