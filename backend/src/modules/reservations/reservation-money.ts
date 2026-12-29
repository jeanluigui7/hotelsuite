import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { pctOf, reservationsConfigService } from '../reservations-config/reservations-config.service';
import { reservationWaEvents } from './reservation-wa-events';

/**
 * R2-A · Montos de una reserva, recalculados dentro de una transacción.
 *
 * - recibido  = pagos VERIFICADOS (los por verificar y anulados no cuentan).
 * - gestionado = importe ya resuelto en cancelaciones/No show (retenido + a devolver).
 * - pagado    = recibido − gestionado: el abono que sigue respaldando a la reserva (o a las habitaciones
 *   que siguen activas tras una cancelación parcial). Los pagos originales nunca se modifican.
 * - cobrado en estadía (stayPaid) = FASE 2 · pagos reales cobrados en las estancias de la reserva que
 *   cubren su hospedaje (ver refreshReservationStayMoney). NO forma parte de `pagado` (el prepago
 *   disponible, la gestión y la reprogramación siguen dependiendo solo de `pagado`).
 * - saldo     = max(0, total − pagado − cobrado en estadía) mientras la reserva esté activa (incluye en
 *   estadía y finalizada); 0 si se canceló, fue No show o venció.
 */
type Tx = Prisma.TransactionClient;

const r2 = (n: number): number => Math.round(n * 100) / 100;
const EPS = 0.009;
const BALANCE_STATUSES = ['PENDING', 'CONFIRMED', 'IN_STAY', 'FULFILLED'];

export interface ReservationMoney {
  total: number;
  paid: number;
  received: number;
  settled: number;
}

export async function receivedAndSettled(tx: Tx, reservationId: string): Promise<{ received: number; settled: number }> {
  const agg = await tx.reservationPayment.aggregate({ where: { reservationId, verification: 'VERIFICADO' }, _sum: { amount: true } });
  const sett = await tx.reservationSettlement.aggregate({ where: { reservationId }, _sum: { affected: true } });
  return { received: r2(Number(agg._sum.amount ?? 0)), settled: r2(Number(sett._sum.affected ?? 0)) };
}

export async function recalcReservationMoney(tx: Tx, reservationId: string): Promise<ReservationMoney> {
  const { received, settled } = await receivedAndSettled(tx, reservationId);
  const paid = r2(Math.max(0, received - settled));
  const r = await tx.reservation.findUnique({ where: { id: reservationId }, select: { total: true, status: true, stayPaid: true } });
  const total = Number(r?.total ?? 0);
  const stayPaid = Number(r?.stayPaid ?? 0);
  const balance = r && BALANCE_STATUSES.includes(r.status) ? r2(Math.max(0, total - paid - stayPaid)) : 0;
  await tx.reservation.update({ where: { id: reservationId }, data: { paid, balance } });
  return { total, paid, received, settled };
}

/** Same rules as the payment state of reservations.service (SIN_PAGO / ABONO_INSUFICIENTE / PARCIAL / PAGADO). */
function derivedPayState(total: number, paid: number, minPct: number): string {
  if (paid <= EPS) return 'SIN_PAGO';
  if (total > 0 && paid >= total - EPS) return 'PAGADO';
  if (paid + EPS < pctOf(total, minPct)) return 'ABONO_INSUFICIENTE';
  return 'PARCIAL';
}

// Lodging lines of a stay sale (same classification as the cash detail, without renewals: a renewal is
// extra time beyond what was reserved, it does not pay the reservation).
const RX_ROOM = /^tarifa[:\s]|pernocta|hospedaje|servicio de hospedaje|early|d[ií]a hotelero/i;
const RX_RENEWAL = /renovaci|extensi/i;
const RX_EXTRA = /tiempo extra|tiempo excedido|hora extra/i;
function isLodgingLine(it: { description: string; productId: string | null; conceptKind: string | null; voided: boolean }): boolean {
  if (it.voided) return false;
  if (it.productId) return false;
  if (it.conceptKind === 'SERVICE' || it.conceptKind === 'PENALTY') return false;
  if (RX_EXTRA.test(it.description) || RX_RENEWAL.test(it.description)) return false;
  return RX_ROOM.test(it.description);
}

/**
 * FASE 2 · «Cobrado en estadía» de una reserva: suma de los pagos REALES (método ≠ RESERVA, ventas no
 * anuladas) de las estancias de la reserva, asignados primero a sus líneas de hospedaje (tarifa) y con
 * tope en el importe de hospedaje que no cubrió el prepago (pago RESERVA) de cada venta. Los extras
 * (productos, servicios, renovaciones) no pagan la reserva.
 */
export async function computeStayPaid(reservationId: string): Promise<number> {
  const stays = await prisma.stay.findMany({ where: { reservationId }, select: { id: true } });
  if (!stays.length) return 0;
  const sales = await prisma.sale.findMany({
    where: { stayId: { in: stays.map((s) => s.id) }, status: { not: 'CANCELLED' } },
    select: { items: { select: { description: true, productId: true, conceptKind: true, voided: true, subtotal: true } }, payments: { select: { method: true, amount: true } } },
  });
  let total = 0;
  for (const s of sales) {
    const lodging = s.items.filter(isLodgingLine).reduce((a, it) => a + Number(it.subtotal), 0);
    if (lodging <= EPS) continue;
    const prepaid = s.payments.filter((p) => p.method === 'RESERVA').reduce((a, p) => a + Number(p.amount), 0);
    const real = s.payments.filter((p) => p.method !== 'RESERVA').reduce((a, p) => a + Number(p.amount), 0);
    const lodgingLeft = Math.max(0, lodging - prepaid);
    total += Math.min(real, lodgingLeft);
  }
  return r2(total);
}

/**
 * FASE 2 · Recalcula el cobrado en estadía de una reserva, su saldo y su estado de pago (con pagado +
 * cobrado en estadía). No cambia el estado de la reserva (lo maneja el check-in / la gestión). Nunca
 * lanza: es un efecto posterior a operaciones de estancia/caja ya confirmadas.
 */
export async function refreshReservationStayMoney(reservationId: string | null | undefined): Promise<void> {
  if (!reservationId) return;
  try {
    const before = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { branchId: true, paymentStatus: true, status: true } });
    if (!before) return;
    const stayPaid = await computeStayPaid(reservationId);
    const money = await prisma.$transaction(async (tx) => {
      await tx.reservation.update({ where: { id: reservationId }, data: { stayPaid } });
      return recalcReservationMoney(tx, reservationId);
    });
    // Cancelled / No show / expired keep their closing payment state.
    if (!['PENDING', 'CONFIRMED', 'IN_STAY', 'FULFILLED'].includes(before.status)) return;
    const cfg = await reservationsConfigService.getForBranch(before.branchId);
    const next = derivedPayState(money.total, r2(money.paid + stayPaid), cfg.adelantos.minimoPct);
    if (next !== before.paymentStatus) {
      await prisma.reservation.update({ where: { id: reservationId }, data: { paymentStatus: next } });
      void reservationWaEvents.onMoneyStateChanged(reservationId, before.paymentStatus, next).catch(() => undefined);
    }
  } catch {
    /* best effort: the next money event recalculates it */
  }
}

/** FASE 2 · Same as refreshReservationStayMoney, starting from a stay (no-op if it has no reservation). */
export async function refreshStayReservationMoney(stayId: string | null | undefined): Promise<void> {
  if (!stayId) return;
  const stay = await prisma.stay.findUnique({ where: { id: stayId }, select: { reservationId: true } }).catch(() => null);
  await refreshReservationStayMoney(stay?.reservationId ?? null);
}

/** FASE 2 · Same as refreshReservationStayMoney, starting from a sale (no-op if it is not a reservation stay sale). */
export async function refreshSaleReservationMoney(saleId: string | null | undefined): Promise<void> {
  if (!saleId) return;
  const sale = await prisma.sale.findUnique({ where: { id: saleId }, select: { stayId: true } }).catch(() => null);
  await refreshStayReservationMoney(sale?.stayId ?? null);
}
