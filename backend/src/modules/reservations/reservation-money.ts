import type { Prisma } from '@prisma/client';

/**
 * R2-A · Montos de una reserva, recalculados dentro de una transacción.
 *
 * - recibido  = pagos VERIFICADOS (los por verificar y anulados no cuentan).
 * - gestionado = importe ya resuelto en cancelaciones/No show (retenido + a devolver).
 * - pagado    = recibido − gestionado: el abono que sigue respaldando a la reserva (o a las habitaciones
 *   que siguen activas tras una cancelación parcial). Los pagos originales nunca se modifican.
 * - saldo     = total − pagado mientras la reserva esté activa; 0 si ya no lo está (cancelada, No show,
 *   vencida o finalizada): una reserva cerrada no tiene saldo por cobrar.
 */
type Tx = Prisma.TransactionClient;

const r2 = (n: number): number => Math.round(n * 100) / 100;
const ACTIVE = ['PENDING', 'CONFIRMED', 'IN_STAY'];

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
  const r = await tx.reservation.findUnique({ where: { id: reservationId }, select: { total: true, status: true } });
  const total = Number(r?.total ?? 0);
  const balance = r && ACTIVE.includes(r.status) ? r2(total - paid) : 0;
  await tx.reservation.update({ where: { id: reservationId }, data: { paid, balance } });
  return { total, paid, received, settled };
}
