import { prisma } from '../../config/prisma';
import { ValidationError } from '../../shared/errors';
import type { CreateReservationDto } from './reservations.schema';

/** Perú no tiene horario de verano: la hora local de la sucursal es UTC-5. */
const LIMA_OFFSET_MIN = -300;
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** ¿La tarifa es de pernocte? (flag; el texto es respaldo para tarifas antiguas, igual que el check-in). */
export function isPernoctaRate(rate: { pernocta: boolean; label: string }): boolean {
  return !!rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label);
}

/** Minutos desde la medianoche local de una hora "HH:mm" (Políticas › Horarios). */
function hhmmToMin(hhmm: string, fallback = 12 * 60): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!m) return fallback;
  return Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]);
}

/**
 * Noches de pernocte = cortes de salida (hora de salida de Políticas, hora de Perú) que caen
 * necesarios hasta la salida, igual que el check-in (pernocta). Con salida 12:00: 14:00 → 12:00 del día
 * siguiente = 1 noche; 02:00 → 12:00 del mismo día = 1 (madrugada); 02:00 → 12:00 del día siguiente = 2;
 * 23:30 → 11:00 tres días después = 3. La salida se redondea al corte más cercano: una salida
 * tardía (13:00) no suma otra noche. Mínimo 1.
 */
export function reservationNights(entrada: Date, salida: Date, checkoutHora: string): number {
  const cut = hhmmToMin(checkoutHora);
  const toLocal = (d: Date): number => d.getTime() + LIMA_OFFSET_MIN * 60_000; // ms "locales" como si fueran UTC
  const a = toLocal(entrada);
  const b = toLocal(salida);
  if (b <= a) return 1;
  const DAY = 86_400_000;
  // Primer corte estrictamente posterior a la entrada.
  const dayStartA = Math.floor(a / DAY) * DAY;
  let first = dayStartA + cut * 60_000;
  if (first <= a) first += DAY;
  if (b <= first) return 1;
  // Cada noche extra = un corte más; la salida se redondea al corte más cercano (una salida tardía
  // de menos de medio día no suma noche: se cobra como late check-out).
  return 1 + Math.max(0, Math.round((b - first) / DAY));
}

export interface PricedUnit {
  rateId: string | null;
  price: number;
  nights: number | null;
  nightlyPrice: number | null;
}

/**
 * Valida tarifas y fija el precio de cada habitación (el servidor es la fuente de verdad):
 *  - La tarifa debe ser del tipo de la habitación y de la modalidad (pernocte ↔ tarifa de pernocte).
 *  - Pernocte: noches calculadas por cortes de salida; con precio por noche, total = noche × noches.
 *  - Horas: la estadía debe durar exactamente lo que dice la tarifa.
 *  - Cada habitación necesita un precio > 0; no se repite una habitación dentro de la reserva.
 * Muta `dto.habitaciones[i].precio` con el total calculado para que el total de la reserva cuadre.
 */
export interface PriceUnitsOpts {
  /**
   * Tipos ya guardados con ESTA misma modalidad (edición de una reserva existente): no se les exige
   * tarifa activa para no bloquear la edición de reservas antiguas. Sin opts se exige a todos.
   */
  keepTypeIds?: Set<string>;
  /** Reprogramación: la modalidad y los tipos no cambian; no se revalida la oferta del tipo. */
  skipTypeOffer?: boolean;
}

export async function priceUnits(branchId: string, dto: CreateReservationDto, checkoutHora: string, opts: PriceUnitsOpts = {}): Promise<PricedUnit[]> {
  if (dto.salidaAt.getTime() <= dto.entradaAt.getTime()) throw new ValidationError('La salida debe ser posterior a la entrada.');
  const seen = new Set<string>();
  for (const h of dto.habitaciones) {
    if (!h.roomId) continue;
    if (seen.has(h.roomId)) throw new ValidationError(`La habitación ${h.roomNumber ?? ''} está elegida más de una vez en la reserva.`.replace('  ', ' '));
    seen.add(h.roomId);
  }
  const rateIds = [...new Set(dto.habitaciones.map((h) => h.rateId).filter((x): x is string => !!x))];
  const rates = rateIds.length
    ? await prisma.rate.findMany({ where: { id: { in: rateIds }, branchId }, select: { id: true, roomTypeId: true, label: true, durationMinutes: true, price: true, pernocta: true } })
    : [];
  const rateMap = new Map(rates.map((r) => [r.id, r]));
  const pernocte = dto.modalidad === 'PERNOCTE';
  const nights = pernocte ? reservationNights(dto.entradaAt, dto.salidaAt, checkoutHora) : null;
  const stayMin = Math.round((dto.salidaAt.getTime() - dto.entradaAt.getTime()) / 60_000);

  // Fase 1 · el tipo debe ofrecer la modalidad: al menos una tarifa ACTIVA de pernocte (o por horas).
  if (!opts.skipTypeOffer) {
    const typeIds = [...new Set(dto.habitaciones.map((h) => h.roomTypeId).filter((x): x is string => !!x && !opts.keepTypeIds?.has(x)))];
    if (typeIds.length) {
      const active = await prisma.rate.findMany({
        where: { branchId, roomTypeId: { in: typeIds }, status: 'active' },
        select: { roomTypeId: true, label: true, pernocta: true },
      });
      for (const t of typeIds) {
        if (!active.some((r) => r.roomTypeId === t && isPernoctaRate(r) === pernocte)) {
          const name = (await prisma.roomType.findUnique({ where: { id: t }, select: { name: true } }))?.name ?? 'El tipo elegido';
          throw new ValidationError(`«${name}» no tiene tarifas activas ${pernocte ? 'de pernocte' : 'por horas'}: elige otro tipo de habitación o cambia la modalidad.`);
        }
      }
    }
  }

  return dto.habitaciones.map((h, i) => {
    const n = i + 1;
    const rate = h.rateId ? rateMap.get(h.rateId) : undefined;
    if (h.rateId && !rate) throw new ValidationError(`Habitación ${n}: la tarifa no existe en esta sucursal.`);
    if (rate) {
      if (rate.roomTypeId !== h.roomTypeId) throw new ValidationError(`Habitación ${n}: la tarifa «${rate.label}» no corresponde al tipo de habitación.`);
      const rp = isPernoctaRate(rate);
      if (pernocte && !rp) throw new ValidationError(`Habitación ${n}: «${rate.label}» es una tarifa por horas; la reserva es de pernocte.`);
      if (!pernocte && rp) throw new ValidationError(`Habitación ${n}: «${rate.label}» es una tarifa de pernocte; la reserva es por horas.`);
      if (!pernocte && Math.abs(stayMin - rate.durationMinutes) > 1) {
        throw new ValidationError(`Habitación ${n}: la tarifa «${rate.label}» dura ${rate.durationMinutes} min, pero la reserva dura ${stayMin} min. Ajusta la salida.`);
      }
    }
    let price = h.precio ?? 0;
    let nightlyPrice: number | null = null;
    if (pernocte && h.precioNoche != null) {
      nightlyPrice = r2(h.precioNoche);
      price = r2(nightlyPrice * (nights ?? 1));
    }
    if (!(price > 0)) throw new ValidationError(`Habitación ${n}: indica el precio (mayor que 0).`);
    h.precio = r2(price);
    return { rateId: rate?.id ?? null, price: r2(price), nights, nightlyPrice };
  });
}
