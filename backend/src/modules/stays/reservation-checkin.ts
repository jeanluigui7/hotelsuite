import { prisma } from '../../config/prisma';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { reservationsRepository } from '../reservations/reservations.repository';
import { pctOf, type ReservasConfigDto } from '../reservations-config/reservations-config.service';

/**
 * R1-B3 · Check-in de una reserva controlado por el servidor.
 *
 * - Reparto del abono: el prepago disponible (pagado − ya acreditado a otras habitaciones de la misma
 *   reserva) se reparte PROPORCIONAL al precio de cada habitación aún por ingresar; la última toma el
 *   resto. Recepción puede indicar otro monto (cliente que pagó por una habitación concreta) si
 *   Políticas › Reparto del abono lo permite. Nunca se acredita más de lo disponible ni del precio.
 * - Condiciones de ingreso (Políticas): por horas, personalizada y 1 noche exigen el pago completo;
 *   varias noches puede ingresar con saldo si tiene pagado el mínimo configurado.
 * - Los cobros del check-in (saldo de la tarifa + consumos) se validan ANTES de ocupar la habitación.
 */

const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;

export interface CreditPlan {
  code: string | null;
  /** Prepago aún disponible de la reserva (antes de este check-in). */
  available: number;
  /** Monto proporcional sugerido para esta habitación. */
  suggested: number;
  /** Monto que se acreditará (sugerido o personalizado). */
  credit: number;
  custom: boolean;
}

export async function planReservationCredit(
  branchId: string,
  reservationId: string,
  room: { id: string; roomTypeId: string },
  priceAgreed: number,
  requested: number | undefined,
  cfg: ReservasConfigDto,
): Promise<CreditPlan> {
  const resv = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { branchId: true, status: true, paid: true, code: true } });
  if (!resv || resv.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');
  if (!['PENDING', 'CONFIRMED', 'IN_STAY'].includes(resv.status)) throw new ConflictError('La reserva ya no está activa (cancelada, finalizada o no show).');

  const applied = await reservationsRepository.appliedPrepaid(reservationId);
  const available = r2(Math.max(0, Number(resv.paid ?? 0) - applied));
  const open = await prisma.reservationRoom.findMany({
    where: { reservationId, unitStatus: { in: ['RESERVADA', 'ASIGNADA'] } },
    select: { id: true, roomId: true, roomTypeId: true, price: true },
    orderBy: { sortOrder: 'asc' },
  });
  const unit = open.find((u) => u.roomId === room.id) ?? open.find((u) => !u.roomId && u.roomTypeId === room.roomTypeId) ?? open.find((u) => !u.roomId) ?? null;
  const others = open.filter((u) => u.id !== unit?.id);
  const thisW = Number(unit?.price ?? priceAgreed) || 0;
  const othersW = others.reduce((a, u) => a + (Number(u.price ?? 0) || 0), 0);
  let share: number;
  if (!others.length) share = available; // última habitación por ingresar: todo lo disponible
  else if (thisW + othersW > EPS) share = r2((available * thisW) / (thisW + othersW));
  else share = r2(available / (others.length + 1));
  const cap = r2(Math.min(available, priceAgreed));
  const suggested = r2(Math.min(share, cap));

  if (requested == null) return { code: resv.code, available, suggested, credit: suggested, custom: false };
  const want = r2(requested);
  if (Math.abs(want - suggested) <= EPS) return { code: resv.code, available, suggested, credit: suggested, custom: false };
  if (!cfg.repartoAbono.permitirPersonalizado) throw new ValidationError('Políticas de reservas: el abono se reparte en proporción al precio de cada habitación (no se permite otro monto).');
  if (want > cap + EPS) throw new ValidationError(`El abono a aplicar no puede superar S/ ${cap.toFixed(2)} (disponible de la reserva S/ ${available.toFixed(2)}, precio de la habitación S/ ${priceAgreed.toFixed(2)}).`);
  return { code: resv.code, available, suggested, credit: Math.max(0, want), custom: true };
}

export interface ExtraItem { productId?: string; description?: string; quantity: number; unitPrice?: number }

/**
 * Total de los cobros adicionales del check-in (early, consumos) a precio del servidor, y verificación
 * de stock en el almacén de origen ANTES de ocupar la habitación (evita estadía sin su cobro).
 */
export async function priceExtras(branchId: string, items: ExtraItem[], sourceArea: 'PRODUCTS' | 'RECEPTION' | 'FRIGOBAR'): Promise<number> {
  let total = 0;
  const productIds = [...new Set(items.filter((i) => i.productId).map((i) => i.productId!))];
  const products = productIds.length ? await prisma.product.findMany({ where: { id: { in: productIds }, branchId }, select: { id: true, name: true, salePrice: true } }) : [];
  const byId = new Map(products.map((p) => [p.id, p]));
  let warehouseId: string | null = null;
  if (productIds.length) {
    const wh = sourceArea === 'PRODUCTS'
      ? await prisma.warehouse.findFirst({ where: { branchId, type: 'PRODUCTS' }, orderBy: { createdAt: 'asc' } })
      : await prisma.warehouse.findFirst({ where: { branchId, type: sourceArea } });
    warehouseId = wh?.id ?? null;
  }
  const qtyBy = new Map<string, number>();
  for (const it of items) {
    if (it.productId) {
      const p = byId.get(it.productId);
      if (!p) throw new ValidationError('Producto inválido en el cobro del check-in');
      total += (it.unitPrice ?? Number(p.salePrice)) * it.quantity;
      qtyBy.set(p.id, (qtyBy.get(p.id) ?? 0) + it.quantity);
    } else {
      total += (it.unitPrice ?? 0) * it.quantity;
    }
  }
  for (const [productId, qty] of qtyBy) {
    const st = warehouseId ? await prisma.stock.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } }) : null;
    if ((st?.quantity ?? 0) < qty) throw new ConflictError(`Stock insuficiente de «${byId.get(productId)?.name ?? 'producto'}» (disponible ${st?.quantity ?? 0}). Quita el producto o repón stock antes del check-in.`);
  }
  return r2(total);
}

/** Condiciones de ingreso de Políticas de reservas (sin autorización que las omita). */
export function assertEntryRule(
  cfg: ReservasConfigDto,
  p: { custom: boolean; pernocta: boolean; nights: number; total: number; paid: number },
): { saldoPermitido: boolean; minimo: number } {
  const varias = p.pernocta && !p.custom && p.nights >= cfg.variasNoches.nochesMinimas;
  const exige = p.custom
    ? cfg.ingreso.exigirPagoTotalPersonalizada
    : !p.pernocta
      ? cfg.ingreso.exigirPagoTotalHoras
      : p.nights <= 1
        ? cfg.ingreso.exigirPagoTotalUnaNoche
        : !cfg.variasNoches.permitirSaldo;
  const total = r2(p.total);
  const paid = r2(p.paid);
  if (exige || !varias) {
    if (paid < total - EPS) {
      const tipo = p.custom ? 'tarifa personalizada' : !p.pernocta ? 'estadía por horas' : p.nights <= 1 ? '1 noche' : `${p.nights} noches`;
      throw new ValidationError(`Condiciones de ingreso (${tipo}): debe completar el pago antes del ingreso. Total S/ ${total.toFixed(2)}, pagado S/ ${paid.toFixed(2)} (faltan S/ ${(total - paid).toFixed(2)}).`);
    }
    return { saldoPermitido: false, minimo: total };
  }
  const minimo = pctOf(total, cfg.variasNoches.minimoPagadoPct);
  if (paid < minimo - EPS) {
    throw new ValidationError(`Condiciones de ingreso (varias noches): debe tener pagado al menos el ${cfg.variasNoches.minimoPagadoPct}% (S/ ${minimo.toFixed(2)}) para ingresar con saldo. Pagado S/ ${paid.toFixed(2)}.`);
  }
  return { saldoPermitido: true, minimo };
}
