import type { Prisma } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ConflictError, NotFoundError, ValidationError, ForbiddenError } from '../../shared/errors';
import {
  buildOrderBy,
  pageMeta,
  toPrismaPaging,
  type PaginationParams,
} from '../../shared/pagination';
import { requireActiveBranch } from '../../shared/scope';
import { operationsConfigService, requireReceptionFlag, commissionSnapshot } from '../operations-config/operations-config.service';
import { prisma } from '../../config/prisma';
import { guestsRepository } from '../guests/guests.repository';
import { pernoctaService } from '../pernocta/pernocta.service';
import { wifiService } from '../wifi/wifi.service';
import { changeCreditsService } from '../change-credits/change-credits.service';
import { cashRepository } from '../cash/cash.repository';
import { reservationsRepository } from '../reservations/reservations.repository';
import { refreshReservationStayMoney } from '../reservations/reservation-money';
import { salesService } from '../sales/sales.service';
import { recordActivity } from '../activity-log/activity.emitter';
import { frigobarReviewService } from '../frigobar-review/frigobar-review.service';
import { customRateBlockService } from '../custom-rate-block/custom-rate-block.service';
import { staysRepository, type StayWithRelations } from './stays.repository';
import { waEvents } from '../whatsapp/events/wa-events.service';
import { PAYMENT_METHOD_LABELS } from '../../shared/payments';
import { availabilityService } from '../reservations/availability.service';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';
import { assertEntryRule, planReservationCredit, priceExtras, type CreditPlan } from './reservation-checkin';
import type { CancelCheckInDto, CancelRenewalDto, ChangeRoomDto, CheckInDto, CheckOutDto, RevertCheckOutDto, PayStayDto, RenewDto, UpdateStayDetailsDto } from './stays.schema';

const SORTABLE = ['checkInAt', 'plannedCheckoutAt', 'status'] as const;

function serialize(stay: StayWithRelations) {
  return {
    id: stay.id,
    folioCode: stay.folioCode ?? null,
    reservationId: stay.reservationId ?? null,
    status: stay.status,
    room: stay.room,
    guest: stay.guest,
    rate: stay.rate,
    tier: stay.tier,
    checkInAt: stay.checkInAt,
    plannedCheckoutAt: stay.plannedCheckoutAt,
    checkOutAt: stay.checkOutAt,
    durationMinutes: stay.durationMinutes,
    priceAgreed: stay.priceAgreed,
    balanceDue: stay.balanceDue,
    vehiclePlate: stay.vehiclePlate,
    adults: stay.adults,
    children: stay.children,
    notes: stay.notes,
    additionalGuests: stay.additionalGuests.map((ag) => ({
      id: ag.guest.id,
      name: `${ag.guest.firstName} ${ag.guest.lastName ?? ''}`.trim(),
    })),
  };
}

/** priceAgreed = rate price minus the tier's discount, rounded to 2 decimals. */
function applyDiscount(price: number, discountPercent: number): number {
  const result = price * (1 - discountPercent / 100);
  return Math.round(result * 100) / 100;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Fila de beneficio de tarifa lista para crear en la estadía (sin stayId). */
export type StayBenefitRow = {
  branchId: string;
  rateId: string | null;
  conceptId: string;
  serviceName: string;
  includedQty: number;
  periodStart: Date;
  periodEnd: Date;
  scheduleFrom: string | null;
  scheduleTo: string | null;
  place: string;
  assignment: string;
  frequency: string;
  period: number;
};

type IncludedServiceConfig = {
  conceptId: string;
  quantity: number;
  assignment: string;
  frequency: string;
  availability: string;
  scheduleFrom: string | null;
  scheduleTo: string | null;
  place: string;
};

function parseHHMM(v: string | null, dh: number, dm: number): [number, number] {
  if (!v) return [dh, dm];
  const [h, m] = v.split(':').map((x) => Number(x));
  return [Number.isFinite(h) ? h : dh, Number.isFinite(m) ? m : dm];
}

/**
 * Congela los beneficios de una tarifa como filas StayBenefit (America/Lima). Reglas:
 *  - PER_NIGHT: UNA fila por NOCHE contratada, con su propio cupo (cantidad × personas) y su propia
 *    vigencia. No se habilitan todas desde el ingreso ni se acumulan. La fecha del beneficio es el
 *    mismo día de la noche (SAME_DAY) o la mañana siguiente (NEXT_MORNING). Vence al `scheduleTo`
 *    (o al cierre del día si no hay horario).
 *  - PER_STAY: UNA fila para toda la estancia; vence al checkout contratado.
 *  - PER_PERSON multiplica por ocupantes; PER_ROOM no.
 */
function buildBenefitRows(opts: {
  branchId: string;
  rateId: string | null;
  included: IncludedServiceConfig[];
  conceptNames: Map<string, string>;
  guests: number;
  nights: number;
  checkInAt: Date;
  periodEnd: Date;
  period: number;
}): StayBenefitRow[] {
  const { branchId, rateId, included, conceptNames, guests, nights, checkInAt, periodEnd, period } = opts;
  const ci = checkInAt;
  const rows: StayBenefitRow[] = [];
  for (const inc of included.filter((x) => conceptNames.has(x.conceptId))) {
    const personFactor = inc.assignment === 'PER_PERSON' ? Math.max(1, guests) : 1;
    const qtyPer = inc.quantity * personFactor;
    const [fh, fm] = parseHHMM(inc.scheduleFrom, 0, 0);
    const [th, tm] = parseHHMM(inc.scheduleTo, 23, 59);
    const base = {
      branchId, rateId, conceptId: inc.conceptId, serviceName: conceptNames.get(inc.conceptId) as string,
      scheduleFrom: inc.scheduleFrom, scheduleTo: inc.scheduleTo, place: inc.place,
      assignment: inc.assignment, frequency: inc.frequency, period,
    };
    if (inc.frequency === 'PER_NIGHT') {
      for (let n = 0; n < Math.max(1, nights); n++) {
        const dayOffset = inc.availability === 'NEXT_MORNING' ? n + 1 : n;
        const dayStart = new Date(ci.getFullYear(), ci.getMonth(), ci.getDate() + dayOffset, fh, fm, 0, 0);
        const dayEnd = new Date(ci.getFullYear(), ci.getMonth(), ci.getDate() + dayOffset, th, tm, 59, 999);
        // El día del check-in no puede empezar antes del check-in real.
        const periodStart = dayOffset === 0 && dayStart < ci ? ci : dayStart;
        rows.push({ ...base, includedQty: qtyPer, periodStart, periodEnd: dayEnd });
      }
    } else {
      // PER_STAY: una sola fila; vence al checkout (periodEnd contratado).
      let periodStart = ci;
      if (inc.availability === 'NEXT_MORNING') {
        periodStart = new Date(ci.getFullYear(), ci.getMonth(), ci.getDate() + 1, fh, fm, 0, 0);
      }
      rows.push({ ...base, includedQty: qtyPer, periodStart, periodEnd });
    }
  }
  return rows;
}

const RENEWAL_DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Limpiezas de renovación por NOCHES acumuladas de la estadía (NO por eventos/pagos de renovación):
 *  - Noches totales = span real check-in → checkout programado, en días (el desfase por la hora
 *    de corte es < 1 día, así que redondea a la noche correcta).
 *  - possible = noches totales − 1  (la primera noche no genera limpieza).
 *  - enabled  = limpiezas habilitadas HASTA HOY: una por cada checkout de noche ya alcanzado
 *    mientras el huésped sigue alojado (no se entregan todas por adelantado).
 * Independiente de la cantidad de pagos/renovaciones, montos o si fue deuda o pago inmediato.
 */
const CLEAN_AVAIL_HOUR = 6; // 06:30
const CLEAN_AVAIL_MIN = 30;
/**
 * Disponibilidad de la limpieza k (1..possible): desde las 06:30 del día calendario (k+1) contado
 * desde el check-in (Día 2 → limpieza 1, Día 3 → limpieza 2, …). Devuelve el timestamp de inicio.
 */
function cleaningAvailAt(checkInAt: Date, k: number): number {
  const ci = new Date(checkInAt);
  const d = new Date(ci.getFullYear(), ci.getMonth(), ci.getDate(), CLEAN_AVAIL_HOUR, CLEAN_AVAIL_MIN, 0, 0);
  d.setDate(d.getDate() + k); // Día (k+1) a las 06:30
  return d.getTime();
}
function renewalCleaningCounts(stay: { checkInAt: Date; plannedCheckoutAt: Date }): { possible: number; enabled: number } {
  const ci = new Date(stay.checkInAt).getTime();
  const pco = new Date(stay.plannedCheckoutAt).getTime();
  const totalNights = Math.max(1, Math.round((pco - ci) / RENEWAL_DAY_MS));
  const possible = Math.max(0, totalNights - 1);
  if (possible === 0) return { possible: 0, enabled: 0 };
  // Cada limpieza k habilita a las 06:30 de su día calendario. `enabled` = cuántas ya llegaron a esa hora.
  const now = Date.now();
  let enabled = 0;
  for (let k = 1; k <= possible; k++) if (now >= cleaningAvailAt(new Date(stay.checkInAt), k)) enabled++;
  return { possible, enabled };
}

/** Pendiente = recargos (balanceDue: early/late) + saldo no pagado de ventas OPEN de la estancia. */
async function computePending(stayId: string, balanceDue: Prisma.Decimal | number | null) {
  const sales = await prisma.sale.findMany({
    where: { stayId, status: { not: 'CANCELLED' } },
    include: { payments: true },
  });
  let salesPending = 0;
  for (const s of sales) {
    const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
    const owed = Number(s.total) - paid;
    if (owed > 0) salesPending += owed;
  }
  salesPending = round2(salesPending);
  const bd = balanceDue ? Number(balanceDue) : 0;
  return { balanceDue: bd, salesPending, total: round2(bd + salesPending) };
}

export const staysService = {
  async checkIn(scope: RequestScope, dto: CheckInDto) {
    const branchId = requireActiveBranch(scope);
    // Operación con dinero: requiere caja abierta (sin caja solo se verifica/visualiza). FASE 2 · la llegada
    // de una reserva totalmente pagada SIN ningún cobro adicional puede confirmarse sin caja (se valida más
    // abajo, cuando ya se conoce el abono acreditado y los cobros de esta operación).
    const cashOpen = await cashRepository.findOpen(branchId);
    const NO_CASH_MSG = 'Debes abrir caja para hacer check-in. Sin caja abierta solo puedes verificar y visualizar.';
    if (!cashOpen && !dto.reservationId) throw new ConflictError(NO_CASH_MSG);

    const room = await prisma.room.findUnique({ where: { id: dto.roomId } });
    if (!room || room.branchId !== branchId) throw new NotFoundError('Habitación no encontrada');
    // Se puede hacer check-in de una habitación libre o reservada.
    if (room.status !== 'FREE' && room.status !== 'RESERVADA') throw new ConflictError('La habitación no está disponible para check-in');
    // Bloqueo por falla CRÍTICA sin resolver: no se puede (re)alquilar hasta resolverla.
    if (room.blocked) throw new ConflictError('Habitación BLOQUEADA por una falla crítica sin resolver. Resuélvela en Operaciones › Mantenimientos antes de alquilar.');

    // Tarifa del catálogo o "Tarifa personalizada" (sin rateId → salida + precio propios).
    let rate = null as Prisma.RateGetPayload<{ include: { includedServices: true } }> | null;
    if (dto.rateId) {
      rate = await prisma.rate.findUnique({ where: { id: dto.rateId }, include: { includedServices: { orderBy: { sortOrder: 'asc' } } } });
      if (!rate || rate.branchId !== branchId) throw new ValidationError('Tarifa inválida');
      if (rate.roomTypeId !== room.roomTypeId) {
        throw new ValidationError('La tarifa no corresponde al tipo de la habitación');
      }
    } else if (!dto.customCheckoutAt || dto.priceOverride == null) {
      throw new ValidationError('Tarifa personalizada: indica la fecha de salida y el precio');
    }

    // Regla de bloqueo de tarifa personalizada (solo aplica a la personalizada = sin rateId).
    // Se re-evalúa aquí (server-side) con la disponibilidad y el horario del momento del alquiler.
    let customRateCondition: string | null = null;
    let customRateReasonText: string | null = null;
    let customRateRegisterAuto = false;
    if (!dto.rateId) {
      const ev = await customRateBlockService.evaluate(branchId, room.roomTypeId, new Date());
      customRateRegisterAuto = ev.registerReasonAuto;
      if (ev.allowed) {
        customRateCondition = ev.reason;
      } else {
        const reason = (dto.customRateReason ?? '').trim();
        const isAdmin = scope.isSuperAdmin || scope.permissions.includes('settings:edit');
        if (ev.allowAdminException && isAdmin && reason) {
          customRateCondition = 'AUTORIZACION_ADMIN';
          customRateReasonText = reason;
        } else {
          throw new ForbiddenError('Tarifa personalizada bloqueada para este tipo de habitación. Utilice una tarifa habitual.');
        }
      }
    }

    let discount = 0;
    if (dto.tierId) {
      const tier = await prisma.clientTier.findUnique({ where: { id: dto.tierId } });
      if (!tier || tier.branchId !== branchId) throw new ValidationError('Tier inválido');
      discount = Number(tier.discountPercent);
    }

    // Resolve the guest: existing or newly created (guests are global).
    let guestId = dto.guestId;
    if (!guestId && dto.newGuest) {
      const existing = await guestsRepository.findByDocument(
        dto.newGuest.documentType,
        dto.newGuest.documentNumber,
      );
      if (existing) {
        guestId = existing.id;
        // Actualiza nacionalidad / foto del documento si se enviaron en este check-in.
        if (dto.newGuest.nationality || dto.newGuest.documentPhotoUrl) {
          await guestsRepository.update(existing.id, {
            ...(dto.newGuest.nationality ? { nationality: dto.newGuest.nationality } : {}),
            ...(dto.newGuest.documentPhotoUrl ? { documentPhotoUrl: dto.newGuest.documentPhotoUrl } : {}),
          });
        }
      } else {
        guestId = (
          await guestsRepository.create({
            documentType: dto.newGuest.documentType,
            documentNumber: dto.newGuest.documentNumber,
            firstName: dto.newGuest.firstName,
            lastName: dto.newGuest.lastName || null,
            phone: dto.newGuest.phone || null,
            email: dto.newGuest.email || null,
            nationality: dto.newGuest.nationality || null,
            documentPhotoUrl: dto.newGuest.documentPhotoUrl || null,
            status: 'active',
          })
        ).id;
      }
    }
    if (!guestId) throw new ValidationError('Huésped requerido');

    // Lista Negra: si el titular está bloqueado con modo BLOQUEO, se impide el check-in por completo
    // (server-side, no bypasseable). Modo AVISO no bloquea: solo alerta en el frontend.
    const mainGuest = await guestsRepository.findById(guestId);
    if (mainGuest?.blacklisted && mainGuest.blacklistMode === 'BLOQUEO') {
      throw new ConflictError(`Cliente en LISTA NEGRA (bloqueo total): ${mainGuest.blacklistReason || 'sin motivo registrado'}. No se permite el check-in.`);
    }

    // REGLA (lineamiento de turismo): un huésped no puede tener OTRA estadía activa.
    // Aplica al titular y a los acompañantes (por documento, principal o acompañante).
    const involvedIds = [guestId, ...dto.additionalGuestIds].filter((x): x is string => !!x);
    const activeStay = await prisma.stay.findFirst({
      where: { branchId, status: 'OPEN', OR: [{ guestId: { in: involvedIds } }, { additionalGuests: { some: { guestId: { in: involvedIds } } } }] },
      include: { room: { select: { number: true } } },
    });
    if (activeStay) {
      throw new ConflictError(`Este huésped ya tiene una estadía activa (Hab. ${activeStay.room?.number ?? '—'}). No se puede registrar en otra habitación hasta que haga su check-out.`);
    }


    const checkInAt = new Date();
    let plannedCheckoutAt: Date;
    const balanceDue: number | null = null;
    let earlyNote = '';
    let durationMinutes: number;
    let basePrice: number;
    if (!rate) {
      // Tarifa personalizada: salida y precio definidos por el usuario.
      plannedCheckoutAt = new Date(dto.customCheckoutAt!);
      durationMinutes = Math.max(1, Math.round((plannedCheckoutAt.getTime() - checkInAt.getTime()) / 60_000));
      basePrice = Number(dto.priceOverride);
    } else {
      // Día hotelero / pernoctación: lo define el FLAG de la tarifa (el sistema obvia la
      // duración listada). El corte se rige por la hora de corte de la sucursal. El texto
      // queda como respaldo solo para tarifas antiguas sin el flag.
      const isDiaHotelero = rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label);
      durationMinutes = rate.durationMinutes;
      basePrice = Number(rate.price);
      if (isDiaHotelero) {
        // Pernoctación: 1 = hasta la próxima hora de corte; cada noche extra suma un día.
        const nights = dto.nights ?? 1;
        durationMinutes = nights * 1440;
        basePrice = Number(rate.price) * nights;
        // El early check-in (manual) mueve la salida al día siguiente; el monto se cobra como
        // línea de venta desde recepción (no hay cálculo automático por horas).
        const q = await pernoctaService.quoteCheckIn(scope, checkInAt, nights, dto.earlyCheckin ?? false);
        plannedCheckoutAt = q.plannedCheckoutAt;
        if (dto.earlyCheckin) earlyNote = ' Early check-in aplicado.';
      } else {
        plannedCheckoutAt = new Date(checkInAt.getTime() + rate.durationMinutes * 60_000);
      }
    }
    // R1-B2 · Reservas: la estadía COMPLETA (ahora → salida + preparación) no puede invadir una reserva
    // confirmada/con abono asignada a esta habitación, ni dejar sin cupo a reservas sin número del tipo
    // (y sus requisitos). Un alquiler anterior que termina a tiempo sí se permite. Se exime la reserva
    // que se está cumpliendo y las del mismo huésped.
    await availabilityService.assertWalkInFits(branchId, { roomId: room.id, roomNumber: room.number, from: checkInAt, to: plannedCheckoutAt, guestId, reservationId: dto.reservationId ?? null });

    // Reserva: el precio pactado de la habitación queda CONGELADO (aunque la tarifa haya cambiado),
    // siempre que se ingrese con la misma tarifa y, en pernocte, las mismas noches reservadas.
    let reservedPrice: number | null = null;
    if (dto.reservationId && rate && dto.priceOverride == null) {
      const units = await prisma.reservationRoom.findMany({
        where: { reservationId: dto.reservationId, unitStatus: { in: ['RESERVADA', 'ASIGNADA'] } },
        select: { roomId: true, roomTypeId: true, rateId: true, price: true, nights: true },
        orderBy: { sortOrder: 'asc' },
      });
      const unit = units.find((u) => u.roomId === dto.roomId) ?? units.find((u) => !u.roomId && u.roomTypeId === room.roomTypeId);
      const isPern = rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label);
      if (unit?.price != null && unit.rateId === rate.id && (!isPern || unit.nights == null || unit.nights === (dto.nights ?? 1))) {
        reservedPrice = round2(Number(unit.price));
      }
    }
    // Precio final editable (priceOverride), precio pactado en la reserva o tarifa con descuento de tier.
    const priceAgreed = dto.priceOverride != null ? round2(dto.priceOverride) : reservedPrice ?? applyDiscount(basePrice, discount);

    // R1-B3 · Check-in de reserva controlado por el servidor: reparto del abono (proporcional o
    // personalizado) y condiciones de ingreso de Políticas, con los cobros de ESTA operación, ANTES de
    // ocupar la habitación (no se puede omitir desde el navegador).
    const saleArea = dto.sale?.sourceArea ?? 'RECEPTION';
    const extrasTotal = dto.sale?.items.length ? await priceExtras(branchId, dto.sale.items, saleArea) : 0;
    const payTotal = round2((dto.sale?.payments ?? []).reduce((a, p) => a + p.amount, 0));
    let creditPlan: CreditPlan | null = null;
    if (dto.reservationId) {
      const rcfg = await reservationsConfigService.getForBranch(branchId);
      creditPlan = await planReservationCredit(branchId, dto.reservationId, room, priceAgreed, dto.reservationCredit, rcfg);
      const isPern = !!rate && (rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label));
      assertEntryRule(rcfg, {
        custom: !rate,
        pernocta: isPern,
        nights: isPern ? dto.nights ?? 1 : 0,
        total: priceAgreed + extrasTotal,
        paid: creditPlan.credit + payTotal,
      });
    }
    if (dto.sale && payTotal > round2(priceAgreed - (creditPlan?.credit ?? 0) + extrasTotal) + 0.009) {
      throw new ValidationError('El pago excede el total a cobrar en el check-in.');
    }
    if (!cashOpen) {
      // FASE 2 · sin caja abierta solo se confirma la llegada si NO hay ningún cobro: tarifa cubierta por el
      // abono, sin extras, sin pagos y sin venta que registrar (la venta del saldo nace en la caja abierta).
      const plannedCredit = creditPlan ? round2(Math.min(creditPlan.credit, priceAgreed)) : 0;
      const tarifaPendiente = round2(priceAgreed - plannedCredit);
      const willCreateSale = !!dto.sale && (tarifaPendiente > 0.009 || plannedCredit <= 0 || dto.sale.items.length > 0 || dto.sale.payments.length > 0);
      const chargesMoney = tarifaPendiente > 0.009 || extrasTotal > 0.009 || payTotal > 0.009 || willCreateSale;
      if (chargesMoney) throw new ConflictError(`${NO_CASH_MSG} (Solo se puede confirmar sin caja la llegada de una reserva totalmente pagada y sin cobros adicionales.)`);
    }

    // Beneficios incluidos en la tarifa: se CONGELAN como StayBenefit (editar la tarifa luego no los
    // altera). La cantidad se resuelve por asignación (× personas) y frecuencia (× noches contratadas).
    let benefitRows: StayBenefitRow[] = [];
    if (rate && rate.includedServices.length) {
      const ids = [...new Set(rate.includedServices.map((s) => s.conceptId))];
      const concepts = await prisma.serviceConcept.findMany({ where: { id: { in: ids }, branchId }, select: { id: true, name: true } });
      const conceptNames = new Map(concepts.map((c) => [c.id, c.name]));
      const guests = (dto.adults ?? 1) + (dto.children ?? 0);
      const nights = Math.max(1, Math.round(durationMinutes / 1440));
      benefitRows = buildBenefitRows({
        branchId, rateId: rate.id, included: rate.includedServices, conceptNames,
        guests, nights, checkInAt, periodEnd: plannedCheckoutAt, period: 1,
      });
    }

    const stay = await staysRepository.checkIn({
      branchId,
      roomId: room.id,
      guestId,
      rateId: rate?.id ?? null,
      tierId: dto.tierId ?? null,
      durationMinutes,
      priceAgreed,
      balanceDue,
      checkInAt,
      plannedCheckoutAt,
      adults: dto.adults,
      children: dto.children,
      vehiclePlate: (dto.vehiclePlate || '').trim().toUpperCase() || null,
      notes: ((dto.notes || '') + earlyNote).trim() || null,
      reservationId: dto.reservationId ?? null,
      additionalGuestIds: dto.additionalGuestIds.filter((id) => id !== guestId),
      benefits: benefitRows,
    });
    // Auto-asignación de credencial WiFi del pool según el tipo de tarifa de la estancia.
    const created = stay as StayWithRelations;
    const wifiCat = !rate
      ? 'PERSONALIZADA'
      : rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label) || durationMinutes >= 1440
        ? 'PERNOCTACION'
        : 'ESTADIA_CORTA';
    const gName = `${created.guest?.firstName ?? ''} ${created.guest?.lastName ?? ''}`.trim();
    await wifiService.assignAvailableToStay(branchId, created.id, wifiCat, room.number, gName || null);
    // ETAPA 3 · el check-in consume la reserva: marca la unidad EN_ESTADIA y avanza el estado.
    if (dto.reservationId) await reservationsRepository.markRoomInStay(dto.reservationId, room.id);
    // ETAPA 3 (3B-2): acredita el prepago de la reserva a la estancia SIN reingreso de caja.
    // El dinero YA entró a caja como movimiento de reserva/anticipo (posiblemente en otro turno), por
    // eso el pago del folio usa el método "RESERVA" con cashSessionId null: queda FUERA del cuadre de
    // caja (todas las agregaciones del turno filtran por cashSessionId), pero el folio lo cuenta como
    // "ya pagado" de la habitación. La venta nace sin turno; si el prepago no cubre todo, el saldo se
    // cobra luego por el flujo normal y se atribuye al turno donde se recaude.
    // R1-A (2026-12): el prepago se acredita UNA sola vez en total (disponible = pagado − ya acreditado a
    // otras habitaciones de la misma reserva) y la venta RESERVA cubre SOLO la parte prepagada de la
    // tarifa; el saldo lo cobra recepción en la venta del check-in (sin duplicar la tarifa).
    // R1-B3: el monto acreditado sale del plan validado arriba (proporcional o personalizado).
    let reservationCreditApplied = 0;
    if (dto.reservationId && creditPlan) {
      const resv = { code: creditPlan.code };
      {
        const existingSale = await prisma.sale.findFirst({ where: { stayId: created.id, status: { not: 'CANCELLED' } } });
        const price = round2(Number(created.priceAgreed));
        const applied = round2(Math.min(creditPlan.credit, price));
        if (!existingSale && applied > 0) {
          reservationCreditApplied = applied;
          await prisma.sale.create({
            data: {
              branchId, stayId: created.id, cashSessionId: null, total: applied,
              status: 'PAID', createdByUserId: scope.userId,
              items: { create: [{ description: `Tarifa: ${rate?.label ?? 'Hospedaje'} · prepago de reserva`, quantity: 1, unitPrice: applied, subtotal: applied }] },
              payments: { create: [{ branchId, method: 'RESERVA', amount: applied, reference: `Prepago reserva ${resv?.code ?? dto.reservationId.slice(0, 6)}`, cashSessionId: null, createdByUserId: scope.userId }] },
            },
          });
          void recordActivity(scope, {
            activity: 'DEBT_PAYMENT', area: 'HOSPEDAJE', roomId: room.id, entityId: created.id,
            reference: `Hab. ${room.number}`,
            detail: `Prepago de reserva acreditado · S/ ${applied.toFixed(2)}${applied < price ? ` de S/ ${price.toFixed(2)} (saldo por cobrar)` : ' (habitación cubierta)'}${creditPlan.custom ? ` · reparto personalizado (proporcional S/ ${creditPlan.suggested.toFixed(2)})` : ''} · sin reingreso de caja`,
            meta: { stayId: created.id, reservationId: dto.reservationId, prepaidApplied: applied, roomPrice: price, method: 'RESERVA', available: creditPlan.available, suggested: creditPlan.suggested, custom: creditPlan.custom },
          });
        }
      }
    }
    void recordActivity(scope, {
      activity: 'CHECK_IN', area: 'HOSPEDAJE', roomId: room.id, entityId: created.id,
      reference: `Hab. ${room.number}`,
      detail: `${gName || 'Huésped'} · ${rate?.label ?? 'Estancia'} · S/ ${Number(created.priceAgreed).toFixed(2)}`,
      meta: { room: room.number, guest: gName || null, rate: rate?.label ?? null, price: Number(created.priceAgreed), stayId: created.id, checkOutAt: created.plannedCheckoutAt },
    });
    // Registro del motivo por el que se permitió la tarifa personalizada (auto o autorización admin).
    if (customRateCondition && (customRateRegisterAuto || customRateCondition === 'AUTORIZACION_ADMIN')) {
      const condLabel: Record<string, string> = { HORARIO: 'por horario autorizado', DISPONIBILIDAD: 'por disponibilidad', BLOQUEO_OFF: 'bloqueo desactivado', AUTORIZACION_ADMIN: 'autorización Admin/Gerente' };
      void recordActivity(scope, {
        activity: 'TARIFA_PERSONALIZADA', area: 'HOSPEDAJE', roomId: room.id, entityId: created.id,
        reference: `Hab. ${room.number}`,
        detail: `Tarifa personalizada permitida · ${condLabel[customRateCondition] ?? customRateCondition}${customRateReasonText ? ` · motivo: ${customRateReasonText}` : ''}`,
        meta: { stayId: created.id, room: room.number, roomTypeId: room.roomTypeId, condition: customRateCondition, reason: customRateReasonText, authorizedBy: customRateCondition === 'AUTORIZACION_ADMIN' ? scope.userId : null },
      });
    }
    // Descuento / cortesía: si el precio final quedó por debajo de la tarifa base (o en S/0).
    const finalP = Number(created.priceAgreed);
    if (finalP < basePrice - 0.01) {
      const courtesy = finalP <= 0.001;
      void recordActivity(scope, {
        activity: courtesy ? 'COURTESY' : 'DISCOUNT', area: 'PRECIOS', roomId: room.id, entityId: created.id,
        reference: `Hab. ${room.number}`,
        detail: courtesy
          ? `Cortesía · Hab. ${room.number} · ${rate?.label ?? 'Estancia'} S/ ${basePrice.toFixed(2)} → S/ 0.00`
          : `Descuento · Hab. ${room.number} · S/ ${basePrice.toFixed(2)} → S/ ${finalP.toFixed(2)}`,
        meta: { room: room.number, base: basePrice, final: finalP, tierId: dto.tierId ?? null, priceOverride: dto.priceOverride ?? null, guest: gName || null, stayId: created.id },
      });
    }
    // R1-B3 · Cobro del check-in en la misma operación: saldo de la tarifa (precio − abono) + extras.
    // Ya se validó (regla de ingreso, stock, sobrepago) antes de ocupar; si aun así falla, se informa
    // sin ocultarlo para que recepción lo registre desde la estancia.
    let saleId: string | null = null;
    let saleError: string | null = null;
    if (dto.sale) {
      const tarifaSaldo = round2(Number(created.priceAgreed) - reservationCreditApplied);
      const items = [
        ...(tarifaSaldo > 0.009 || reservationCreditApplied <= 0
          ? [{ description: `Tarifa: ${rate?.label ?? 'Tarifa personalizada'}${reservationCreditApplied > 0 ? ' · saldo' : ''}`, unitPrice: Math.max(0, tarifaSaldo), quantity: 1 }]
          : []),
        ...dto.sale.items,
      ];
      if (items.length || dto.sale.payments.length) {
        try {
          const sale = await salesService.create(scope, { stayId: created.id, items, payments: dto.sale.payments, sourceArea: saleArea, opToken: dto.sale.opToken });
          saleId = (sale as { id: string }).id;
        } catch (e) {
          saleError = e instanceof Error ? e.message : 'No se pudo registrar el cobro.';
        }
      }
    }
    // FASE 2 · «cobrado en estadía»: el saldo de la reserva cobrado en este check-in reduce su saldo/estado.
    if (dto.reservationId) await refreshReservationStayMoney(dto.reservationId);
    // WhatsApp: bienvenida al huésped + nuevo alquiler (se arman ~60 s después, con pago/vuelto/WiFi).
    waEvents.checkIn({ branchId: created.branchId, stayId: created.id, userId: scope.userId });
    return { ...serialize(created), reservationCreditApplied, saleId, saleError };
  },

  /** Pendiente de pago de una estancia: recargos (balanceDue) + ventas OPEN no pagadas. */
  async pending(scope: RequestScope, id: string) {
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Estancia no encontrada');
    return computePending(id, stay.balanceDue);
  },

  /** Resumen previo al check-out: pendiente actual + cargo de late check-out estimado. */
  async checkoutSummary(scope: RequestScope, id: string) {
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Estancia no encontrada');
    const isDia = stay.durationMinutes >= 1440;
    let lateHours = 0;
    let lateCharge = 0;
    if (isDia) {
      const q = await pernoctaService.quoteCheckOut(scope, stay.plannedCheckoutAt, new Date());
      lateHours = q.lateHours;
      lateCharge = q.lateCharge;
    }
    const p = await computePending(id, stay.balanceDue);
    // Estado del frigobar para el PRE CHECK-OUT (bloquea "Continuar" solo si SIN_REVISAR).
    const room = await prisma.room.findUnique({ where: { id: stay.roomId }, select: { frigobarEnabled: true } });
    const frigobar = await frigobarReviewService.stateForStay(stay.branchId, id, room?.frigobarEnabled ?? false);
    return { ...p, lateHours, lateCharge, plannedCheckoutAt: stay.plannedCheckoutAt, totalWithLate: round2(p.total + lateCharge), frigobar };
  },

  async checkOut(scope: RequestScope, id: string, dto: CheckOutDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    if (stay.status !== 'OPEN') throw new ConflictError('La estancia ya está cerrada');
    // BLOQUEO: si la habitación tiene frigobar y aún no se inspeccionó, no se puede cerrar.
    const coRoom = await prisma.room.findUnique({ where: { id: stay.roomId }, select: { frigobarEnabled: true } });
    if (coRoom?.frigobarEnabled) {
      const fb = await frigobarReviewService.stateForStay(branchId, id, true);
      if (fb.status === 'SIN_REVISAR') throw new ConflictError('Debes inspeccionar el frigobar antes del check-out.');
    }
    // §4 BLOQUEO: no cerrar con pedidos de servicio pendientes de entrega (deben resolverse: entregar o
    // cancelar). Hoy la entrega es directa (DELIVERED), pero el pedido pendiente llegará con Restaurante/Bar.
    const pendingOrders = await prisma.serviceOrder.count({ where: { branchId, stayId: id, operationalStatus: 'PENDING' } });
    if (pendingOrders > 0) throw new ConflictError(`Hay ${pendingOrders} pedido(s) de servicio pendiente(s) de entrega. Resuélvelos (entregar o cancelar) antes del check-out.`);
    // Tiempo excedido (día hotelero): se muestra en el PRE CHECK-OUT y se puede cobrar por el flujo de
    // pagos existente. Al CONTINUAR sin cobrarlo NO se convierte en deuda; solo se registra en la bitácora.
    let lateCharge = 0;
    if (stay.durationMinutes >= 1440) {
      const q = await pernoctaService.quoteCheckOut(scope, stay.plannedCheckoutAt, new Date());
      if (q.lateCharge > 0) lateCharge = q.lateCharge;
    }
    const result = await staysRepository.checkOut(id, stay.roomId, dto.roomStatus, scope.userId, lateCharge > 0 ? lateCharge : null);
    // §4 Cierre de beneficios restantes: ninguna entrega nueva contra una estancia finalizada. Lo
    // disponible no utilizado queda como NO UTILIZADO (sin cobro/deuda/devolución), una sola vez.
    const openBenefits = await prisma.stayBenefit.findMany({ where: { branchId, stayId: id, status: 'ACTIVE' } });
    for (const b of openBenefits) {
      const available = Math.max(0, b.includedQty - b.pendingQty - b.deliveredQty);
      const closed = await prisma.stayBenefit.updateMany({ where: { id: b.id, status: 'ACTIVE' }, data: { status: 'EXPIRED', unusedQty: available, expiredAt: new Date() } });
      if (closed.count > 0 && available > 0) {
        await prisma.activityLog.create({ data: { branchId, userId: scope.userId, action: 'CHECK_OUT', module: 'services', activity: 'BENEFIT_EXPIRED', area: 'SERVICIOS', entityId: b.id, roomId: stay.roomId, reference: stay.room?.number ? `Hab. ${stay.room.number}` : null, summary: `No utilizado · ${b.serviceName} x${available}`, detail: `${b.serviceName} × ${available} — INCLUIDO · NO UTILIZADO (cierre de estancia)`, metaJson: JSON.stringify({ stayId: id, benefitId: b.id, service: b.serviceName, unused: available, reason: 'checkout' }) } }).catch(() => undefined);
      }
    }
    if (lateCharge > 0) {
      void recordActivity(scope, {
        activity: 'CHECK_OUT', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id,
        reference: `Hab. ${stay.room?.number ?? '?'}`, detail: `Tiempo excedido sin cobrar · S/ ${lateCharge.toFixed(2)}`,
        meta: { stayId: id, lateChargeWaived: lateCharge },
      });
    }
    // Al checkout, la credencial WiFi asignada a la estancia se consume ("Usada"), liberando el pool.
    await wifiService.releaseByStay(id);
    // Red de seguridad: si quedó vuelto pendiente sin entregar, se cierra como NO_RECLAMADO
    // (reclasificación pasivo→ingreso). Best-effort: si no hay caja abierta, se deja para regularizar.
    await changeCreditsService.closeUnclaimedByStay(scope, id).catch(() => undefined);
    const coGuest = `${stay.guest?.firstName ?? ''} ${stay.guest?.lastName ?? ''}`.trim();
    void recordActivity(scope, {
      activity: 'CHECK_OUT', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id,
      reference: `Hab. ${stay.room?.number ?? '?'}`,
      detail: `${coGuest || 'Huésped'} · Salida${lateCharge > 0 ? ` · Tiempo excedido S/ ${lateCharge.toFixed(2)} (sin cobrar)` : ''}`,
      meta: { room: stay.room?.number ?? null, guest: coGuest || null, lateCharge: lateCharge || 0, roomStatus: dto.roomStatus, stayId: id },
    });
    waEvents.checkOut({ branchId: stay.branchId, stayId: id, userId: scope.userId });
    return serialize(result as StayWithRelations);
  },

  /**
   * Revierte un CHECK-OUT hecho por accidente: reabre la estadía (OPEN) y devuelve la habitación
   * a OCUPADA. SOLO se permite si la limpieza de la habitación aún no inició y la habitación no fue
   * re-ocupada por otra estancia. NO toca nada contable (ventas/pagos/caja/vueltos intactos); el
   * check-out en sí no genera asientos, por lo que revertirlo es seguro. Reactiva los beneficios y el
   * WiFi que el check-out había cerrado.
   */
  async revertCheckOut(scope: RequestScope, id: string, dto: RevertCheckOutDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    if (stay.status !== 'CLOSED') throw new ConflictError('Solo se puede revertir una estancia cerrada por check-out.');
    const coAt = stay.checkOutAt;
    if (!coAt) throw new ConflictError('La estancia no tiene fecha de check-out registrada.');

    // GUARD 1: la limpieza no debe haber iniciado. Cualquier tarea de limpieza de la habitación
    // creada a partir del check-out indica que ya se intervino → no se puede revertir.
    const cleaning = await prisma.housekeepingTask.findFirst({ where: { branchId, roomId: stay.roomId, createdAt: { gte: coAt } }, select: { id: true } });
    if (cleaning) throw new ConflictError('No se puede revertir: la limpieza de la habitación ya se inició. Usa el flujo normal de check-in.');
    // GUARD 2: la habitación no debe haber sido re-ocupada por otra estancia activa.
    const reoccupied = await prisma.stay.findFirst({ where: { branchId, roomId: stay.roomId, status: 'OPEN', id: { not: id } }, select: { id: true } });
    if (reoccupied) throw new ConflictError('No se puede revertir: la habitación ya fue ocupada por otra estancia.');

    await prisma.$transaction(async (tx) => {
      // Reclamo atómico (anti doble-clic / carrera con un re-check-in): solo una petición revierte.
      const claim = await tx.stay.updateMany({ where: { id, status: 'CLOSED' }, data: { status: 'OPEN', checkOutAt: null, closedByUserId: null, lateCharge: null } });
      if (claim.count === 0) throw new ConflictError('La estancia ya no está cerrada; no se puede revertir.');
      await tx.room.update({ where: { id: stay.roomId }, data: { status: 'OCCUPIED' } });
      // Reactiva los beneficios que el check-out había dado por NO UTILIZADOS (EXPIRED en ese momento).
      await tx.stayBenefit.updateMany({ where: { stayId: id, status: 'EXPIRED', expiredAt: { gte: coAt } }, data: { status: 'ACTIVE', unusedQty: 0, expiredAt: null } });
    });
    // Reasigna WiFi (el check-out lo había marcado "Usada"). Best-effort: si el pool está vacío, se deja.
    const rvGuest = `${stay.guest?.firstName ?? ''} ${stay.guest?.lastName ?? ''}`.trim();
    await wifiService.reassignOnRenewal(branchId, id, stay.room?.number ?? null, rvGuest || null).catch(() => undefined);
    void recordActivity(scope, {
      activity: 'CHECKOUT_REVERT', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id,
      reference: `Hab. ${stay.room?.number ?? '?'}`,
      detail: `Check-out revertido · ${rvGuest || 'Huésped'} · Habitación → Ocupada${dto.reason?.trim() ? ` · Motivo: ${dto.reason.trim()}` : ''}`,
      meta: { stayId: id, room: stay.room?.number ?? null, revertedCheckoutAt: coAt, reason: dto.reason?.trim() || null },
    });
    return serialize((await staysRepository.findById(id)) as StayWithRelations);
  },

  /**
   * Anula un CHECK-IN y sincroniza todo: anula los cargos (conservando pagos para la devolución),
   * marca la estadía CANCELLED (NO cuenta como alquiler ni check-out), libera la habitación
   * (Disponible o Limpieza en espera), libera WiFi, cancela beneficios/renovaciones, y aplica
   * penalidad/devolución. No genera check-out ni limpieza ficticios.
   */
  async cancelCheckIn(scope: RequestScope, id: string, dto: CancelCheckInDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    const roomNum = stay.room?.number ?? '';
    const guestName = `${stay.guest?.firstName ?? ''} ${stay.guest?.lastName ?? ''}`.trim();
    // Reclamo atómico (anti doble-clic): solo una petición anula.
    const claim = await prisma.stay.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CANCELLED', checkOutAt: new Date(), closedByUserId: scope.userId } });
    if (claim.count === 0) throw new ConflictError('La estadía ya fue anulada o cerrada');

    const penaltyAmt = dto.roomOutcome === 'LIMPIEZA_USO' ? round2(dto.penaltyAmount ?? 0) : 0;
    const penaltyObs = dto.penaltyObservation?.trim() || null;
    const penaltyDesc = `Uso parcial de habitación${penaltyObs ? ` · ${penaltyObs}` : ''}`;

    // Anular cargos conservando los pagos (para netear la devolución). La penalidad va en la 1ª venta pagada.
    const sales = await prisma.sale.findMany({ where: { branchId, stayId: id, status: { not: 'CANCELLED' } }, include: { payments: true }, orderBy: { createdAt: 'asc' } });
    const ordered = [...sales].sort((a, b) => b.payments.reduce((x, p) => x + Number(p.amount), 0) - a.payments.reduce((x, p) => x + Number(p.amount), 0));
    let totalPaid = 0;
    let penaltyPlaced = false;
    for (const s of ordered) {
      const placePenalty = !penaltyPlaced && penaltyAmt > 0;
      const res = await salesService.voidAllLines(scope, s.id, { reason: dto.reason || 'Anulación de check-in', penalty: placePenalty ? { amount: penaltyAmt, description: penaltyDesc } : undefined });
      totalPaid = round2(totalPaid + res.paid);
      if (placePenalty) penaltyPlaced = true;
    }
    // Sin ninguna venta donde colocar la penalidad → crearla como deuda.
    if (penaltyAmt > 0 && !penaltyPlaced) {
      await salesService.create(scope, { stayId: id, items: [{ description: penaltyDesc, quantity: 1, unitPrice: penaltyAmt, conceptKind: 'PENALTY', modality: 'VENTA' }], payments: [], suppressActivity: true });
    }
    const refundable = round2(Math.max(0, totalPaid - penaltyAmt));
    if (refundable > 0) {
      const openS = await cashRepository.findOpen(branchId);
      await prisma.changeCredit.create({ data: { branchId, stayId: id, guestId: stay.guestId, room: roomNum || null, originSessionId: openS?.id ?? null, amount: refundable, remaining: refundable, kind: 'REFUND', status: 'PENDIENTE', createdByUserId: scope.userId, note: `Devolución por anulación de check-in${dto.refundMethod ? ` · método sugerido: ${dto.refundMethod}` : ''}` } });
    }
    // Cancelar beneficios/renovaciones y liberar la habitación (sin check-out ni limpieza ficticios).
    await prisma.$transaction(async (tx) => {
      await tx.stayBenefit.updateMany({ where: { stayId: id, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
      await tx.stayRenewal.updateMany({ where: { stayId: id, status: 'ACTIVE' }, data: { status: 'CANCELLED', cancelledByUserId: scope.userId, cancelledAt: new Date() } });
      await tx.room.update({ where: { id: stay.roomId }, data: { status: dto.roomOutcome === 'DISPONIBLE' ? 'FREE' : 'LIMPIEZA_EN_ESPERA' } });
    });
    await wifiService.releaseByStay(id).catch(() => undefined);
    void recordActivity(scope, {
      activity: 'CHECKIN_VOID', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id, reference: `Hab. ${roomNum}`,
      detail: `Check-in anulado · ${guestName || 'Huésped'} · Habitación → ${dto.roomOutcome === 'DISPONIBLE' ? 'Disponible' : 'Limpieza en espera'}${penaltyAmt > 0 ? ` · Penalidad S/ ${penaltyAmt.toFixed(2)}` : ''}${refundable > 0 ? ` · Devolución pendiente S/ ${refundable.toFixed(2)}` : ''}${dto.reason?.trim() ? ` · Motivo: ${dto.reason.trim()}` : ''}`,
      meta: { stayId: id, outcome: dto.roomOutcome, penalty: penaltyAmt, refundable, paid: totalPaid, reason: dto.reason?.trim() || null },
    });
    // FASE 2 · anular el check-in cambia lo cobrado en estadía de la reserva (si la hay).
    await refreshReservationStayMoney(stay.reservationId ?? null);
    return serialize((await staysRepository.findById(id)) as StayWithRelations);
  },

  /**
   * Anula una RENOVACIÓN. "Continúa ocupada" mantiene la estadía y recalcula la salida con SOLO las
   * renovaciones válidas; las demás finalizan la estadía y fijan el estado de la habitación. Aplica
   * penalidad/devolución igual que la anulación de check-in.
   */
  async cancelRenewal(scope: RequestScope, id: string, dto: CancelRenewalDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    if (stay.status !== 'OPEN') throw new ConflictError('La estadía no está activa');
    const ren = await prisma.stayRenewal.findFirst({
      where: { stayId: id, branchId, ...(dto.stayRenewalId ? { id: dto.stayRenewalId } : dto.saleId ? { saleId: dto.saleId } : { id: '__none__' }) },
    });
    if (!ren) throw new ValidationError('Renovación no encontrada');
    if (ren.status !== 'ACTIVE') throw new ConflictError('La renovación ya fue anulada');
    const roomNum = stay.room?.number ?? '';
    const penaltyAmt = dto.roomOutcome === 'LIMPIEZA_USO' ? round2(dto.penaltyAmount ?? 0) : 0;
    const penaltyObs = dto.penaltyObservation?.trim() || null;
    const penaltyDesc = `Uso parcial de habitación${penaltyObs ? ` · ${penaltyObs}` : ''}`;

    let paid = 0;
    let penaltyPlaced = false;
    if (ren.saleId) {
      const s = await prisma.sale.findUnique({ where: { id: ren.saleId } });
      if (s && s.status !== 'CANCELLED') {
        const res = await salesService.voidAllLines(scope, ren.saleId, { reason: dto.reason || 'Anulación de renovación', penalty: penaltyAmt > 0 ? { amount: penaltyAmt, description: penaltyDesc } : undefined });
        paid = res.paid; penaltyPlaced = penaltyAmt > 0;
      }
    }
    if (penaltyAmt > 0 && !penaltyPlaced) {
      await salesService.create(scope, { stayId: id, items: [{ description: penaltyDesc, quantity: 1, unitPrice: penaltyAmt, conceptKind: 'PENALTY', modality: 'VENTA' }], payments: [], suppressActivity: true });
    }
    const refundable = round2(Math.max(0, paid - penaltyAmt));
    if (refundable > 0) {
      const openS = await cashRepository.findOpen(branchId);
      await prisma.changeCredit.create({ data: { branchId, stayId: id, guestId: stay.guestId, room: roomNum || null, originSessionId: openS?.id ?? null, amount: refundable, remaining: refundable, kind: 'REFUND', status: 'PENDIENTE', createdByUserId: scope.userId, note: `Devolución por anulación de renovación${dto.refundMethod ? ` · método sugerido: ${dto.refundMethod}` : ''}` } });
    }

    await prisma.$transaction(async (tx) => {
      await tx.stayRenewal.updateMany({ where: { id: ren.id, status: 'ACTIVE' }, data: { status: 'CANCELLED', cancelledByUserId: scope.userId, cancelledAt: new Date() } });
      // Cancela los beneficios futuros no usados de esta renovación (preserva lo entregado).
      if (ren.saleId) {
        const bens = await tx.stayBenefit.findMany({ where: { saleId: ren.saleId, status: 'ACTIVE' } });
        for (const b of bens) {
          if (b.deliveredQty <= 0) await tx.stayBenefit.updateMany({ where: { id: b.id, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
          else if (b.includedQty > b.deliveredQty) await tx.stayBenefit.update({ where: { id: b.id }, data: { includedQty: b.deliveredQty } });
        }
      }
      // Recalcula la salida = salida_original + Σ(minutos de renovaciones ACTIVAS restantes).
      const all = await tx.stayRenewal.findMany({ where: { stayId: id } });
      const actives = all.filter((r) => r.status === 'ACTIVE');
      const base = all.length ? new Date(Math.min(...all.map((r) => r.prevCheckoutAt.getTime()))) : null;
      const newCheckout = base ? new Date(base.getTime() + actives.reduce((a, r) => a + r.addedMinutes, 0) * 60_000) : null;
      if (dto.roomOutcome === 'OCUPADA') {
        await tx.stay.update({ where: { id }, data: { ...(newCheckout ? { plannedCheckoutAt: newCheckout } : {}), renewalCount: actives.length, renewedAt: actives.length ? actives[actives.length - 1].createdAt : null } });
        await tx.room.update({ where: { id: stay.roomId }, data: { status: 'OCCUPIED' } });
      } else {
        await tx.stay.update({ where: { id }, data: { status: 'CLOSED', checkOutAt: new Date(), closedByUserId: scope.userId, ...(newCheckout ? { plannedCheckoutAt: newCheckout } : {}), renewalCount: actives.length } });
        await tx.stayBenefit.updateMany({ where: { stayId: id, status: 'ACTIVE' }, data: { status: 'EXPIRED', expiredAt: new Date() } });
        await tx.room.update({ where: { id: stay.roomId }, data: { status: dto.roomOutcome === 'DISPONIBLE' ? 'FREE' : 'LIMPIEZA_EN_ESPERA' } });
      }
    });
    if (dto.roomOutcome !== 'OCUPADA') await wifiService.releaseByStay(id).catch(() => undefined);
    void recordActivity(scope, {
      activity: 'RENEWAL_VOID', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id, reference: `Hab. ${roomNum}`,
      detail: `Renovación anulada · Habitación → ${dto.roomOutcome === 'OCUPADA' ? 'Continúa ocupada' : dto.roomOutcome === 'DISPONIBLE' ? 'Disponible' : 'Limpieza en espera'}${penaltyAmt > 0 ? ` · Penalidad S/ ${penaltyAmt.toFixed(2)}` : ''}${refundable > 0 ? ` · Devolución pendiente S/ ${refundable.toFixed(2)}` : ''}${dto.reason?.trim() ? ` · Motivo: ${dto.reason.trim()}` : ''}`,
      meta: { stayId: id, renewalId: ren.id, outcome: dto.roomOutcome, penalty: penaltyAmt, refundable, paid, reason: dto.reason?.trim() || null },
    });
    return serialize((await staysRepository.findById(id)) as StayWithRelations);
  },

  /** Folio de estancia: agrega huésped, fechas, montos, movimientos, productos, limpiezas y eventos. */
  async folio(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');

    const sales = await prisma.sale.findMany({
      where: { stayId: id, status: { not: 'CANCELLED' } },
      include: { items: true, payments: true },
      orderBy: { createdAt: 'asc' },
    });
    const room = await prisma.room.findUnique({ where: { id: stay.roomId }, include: { roomType: { select: { name: true } } } });
    const tasks = await prisma.housekeepingTask.findMany({ where: { branchId, roomId: stay.roomId, createdAt: { gte: stay.checkInAt } }, orderBy: { createdAt: 'asc' } });

    // Nombres de responsables
    const userIds = [...new Set([...sales.map((s) => s.createdByUserId), ...sales.flatMap((s) => s.payments.map((p) => p.createdByUserId)), ...tasks.map((t) => t.assignedToUserId)].filter((x): x is string => !!x))];
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
    const uname = (uid?: string | null): string => (uid ? users.find((u) => u.id === uid)?.name ?? '—' : '—');

    const isRoomLine = (desc: string): boolean => /^tarifa[:\s]/i.test(desc) || /pernocta|renovaci|tiempo extra|extensi/i.test(desc);
    const METHOD: Record<string, string> = PAYMENT_METHOD_LABELS;

    // Movimientos (ledger), productos y servicios/penalidades.
    // TIPO del folio: SERVICIO/PENALIDAD por la clasificación persistida (conceptKind), nunca PRODUCTO
    // para esas líneas. `modality` (VENTA|CORTESIA|INCLUIDO) se expone para la etiqueta de la descripción.
    type Mov = { at: Date; type: string; description: string; method?: string; charge: number; payment: number; by: string; modality?: string | null; voided?: boolean };
    const movs: Mov[] = [];
    const products: { name: string; quantity: number; amount: number; at: Date; paid: boolean }[] = [];
    const services: { name: string; quantity: number; amount: number; at: Date; modality: string | null; conceptKind: string | null; courtesy: boolean; voided: boolean }[] = [];
    let consumos = 0;
    let renovacionesSales = 0; // cargos de renovación (líneas de venta "Renovación")
    let renewalCount = 0;
    for (const s of sales) {
      const paidSale = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      const fullyPaid = paidSale + 0.001 >= Number(s.total);
      for (const it of s.items) {
        const sub = Number(it.subtotal);
        const isRenewal = /renovaci|tiempo extra|extensi/i.test(it.description);
        const isService = it.conceptKind === 'SERVICE' || it.conceptKind === 'PENALTY';
        const movType = isRoomLine(it.description)
          ? 'Estadía'
          : it.conceptKind === 'SERVICE' ? 'Servicio'
          : it.conceptKind === 'PENALTY' ? 'Penalidad'
          : /^frigobar/i.test(it.description) ? 'Frigobar' : 'Producto';
        movs.push({ at: s.createdAt, type: movType, description: it.description, charge: sub, payment: 0, by: uname(s.createdByUserId), modality: it.modality ?? null, voided: it.voided });
        if (isRenewal) { renovacionesSales += sub; renewalCount += it.quantity; }
        else if (!isRoomLine(it.description)) {
          if (!it.voided) consumos += sub;
          if (isService) {
            services.push({ name: it.description, quantity: it.quantity, amount: sub, at: s.createdAt, modality: it.modality ?? null, conceptKind: it.conceptKind ?? null, courtesy: it.courtesy, voided: it.voided });
          } else {
            products.push({ name: it.description, quantity: it.quantity, amount: sub, at: s.createdAt, paid: fullyPaid });
          }
        }
      }
      for (const p of s.payments) {
        movs.push({ at: p.createdAt, type: 'Pago', description: `Pago - ${METHOD[p.method] ?? p.method}`, method: p.method, charge: 0, payment: Number(p.amount), by: uname(p.createdByUserId) });
      }
    }
    // Devoluciones/vueltos de la estadía (ChangeCredit): salida de dinero (o pendiente) → se muestra en el folio.
    const credits = await prisma.changeCredit.findMany({ where: { branchId, stayId: id }, orderBy: { createdAt: 'asc' } });
    for (const c of credits) {
      const isRefund = c.kind === 'REFUND';
      const entregado = c.status === 'ENTREGADO' || c.status === 'CONSUMIDO';
      // Una devolución ENTREGADA revierte el sobrepago → se registra como cargo (+) para que el saldo
      // vuelva a 0. Mientras está pendiente, no afecta el saldo (el dinero aún no sale).
      movs.push({ at: c.createdAt, type: isRefund ? 'Devolución' : 'Vuelto', description: `${isRefund ? 'Devolución' : 'Vuelto'}${entregado ? '' : ' (pendiente)'}${c.note ? ` · ${c.note}` : ''}`, charge: entregado ? Number(c.amount) : 0, payment: 0, by: uname(c.createdByUserId) });
    }
    movs.sort((a, b) => a.at.getTime() - b.at.getTime());
    let bal = 0;
    const movements = movs.map((m) => { bal = Math.round((bal + m.charge - m.payment) * 100) / 100; return { ...m, balance: bal }; });

    // Limpiezas de RENOVACIÓN por NOCHES acumuladas + avance real de la estadía (no por eventos):
    // allowed = limpiezas habilitadas hasta hoy; possible = total según noches; done = completadas.
    const { possible: cleaningPossible, enabled: cleaningEnabled } = renewalCleaningCounts(stay);
    const cleaningExpired = stay.renewalCleaningExpired ?? 0;
    // Disponibles = habilitadas por 06:30 − vencidas (no acumulan; las no solicitadas vencen a las 00:00).
    const cleaningAllowed = Math.max(0, cleaningEnabled - cleaningExpired);
    const cleaningDone = stay.renewalCleaningDone ?? 0;
    const cleaningLog = tasks.map((t) => ({ at: t.completedAt ?? t.createdAt, action: t.status === 'PENDING' ? 'Solicitó' : t.status === 'IN_PROGRESS' ? 'Inició' : 'Finalizó', by: uname(t.assignedToUserId) }));

    const habitacion = round2(Number(stay.priceAgreed));
    // Renovaciones: cargos de renovación registrados como venta (con respaldo legacy en balanceDue).
    const renovaciones = renovacionesSales > 0 ? round2(renovacionesSales) : round2(stay.balanceDue ? Number(stay.balanceDue) : 0);
    const total = round2(habitacion + renovaciones + consumos);
    const paid = round2(sales.flatMap((s) => s.payments).reduce((a, p) => a + Number(p.amount), 0));
    const hospedaje = round2(habitacion + renovaciones);
    const ratio = hospedaje > 0 ? Math.round((consumos / hospedaje) * 1000) / 10 : 0;
    const limit = 20;
    const exceeded = ratio > limit;

    // Estado de facturación (Etapa 4): comprobantes emitidos ligados a la estancia
    // (por stayId directo o por saleId de sus ventas). Deriva Pendiente / Parcial / Facturado.
    const saleIds = sales.map((s) => s.id);
    const stayInvoices = await prisma.invoice.findMany({
      where: { branchId, status: 'ISSUED', OR: [{ stayId: id }, ...(saleIds.length ? [{ saleId: { in: saleIds } }] : [])] },
      select: { series: true, number: true, total: true, type: true, issuedAt: true },
      orderBy: { issuedAt: 'asc' },
    });
    const invoicedAmount = round2(stayInvoices.reduce((a, inv) => a + Number(inv.total), 0));
    const billingStatus = invoicedAmount <= 0 ? 'PENDIENTE' : invoicedAmount + 0.01 >= total ? 'FACTURADO' : 'PARCIAL';

    // SERVICIOS INCLUIDOS PROGRAMADOS (snapshot StayBenefit): incluidos/disponibles/entregados/no
    // utilizados por fecha. Existe desde la contratación aunque no haya entregas. America/Lima.
    const benefitRows = await prisma.stayBenefit.findMany({ where: { branchId, stayId: id, status: { in: ['ACTIVE', 'EXPIRED'] } }, orderBy: [{ periodStart: 'asc' }] });
    const nowB = Date.now();
    const benefits = benefitRows.map((b) => {
      const expired = b.status === 'EXPIRED' || nowB > b.periodEnd.getTime();
      const available = expired ? 0 : Math.max(0, b.includedQty - b.pendingQty - b.deliveredQty);
      const unused = expired ? (b.unusedQty || Math.max(0, b.includedQty - b.pendingQty - b.deliveredQty)) : 0;
      return {
        id: b.id, serviceName: b.serviceName, date: b.periodStart, periodEnd: b.periodEnd,
        scheduleFrom: b.scheduleFrom, scheduleTo: b.scheduleTo, place: b.place,
        includedQty: b.includedQty, deliveredQty: b.deliveredQty, pendingQty: b.pendingQty,
        availableQty: available, unusedQty: unused, status: expired ? 'EXPIRED' : b.status,
        scheduled: nowB < b.periodStart.getTime(), vigente: !expired && nowB >= b.periodStart.getTime() && nowB <= b.periodEnd.getTime(),
      };
    });

    // Frigobar (estado de la revisión/consumo para el Resumen del folio).
    const frigobar = await frigobarReviewService.stateForStay(branchId, id, room?.frigobarEnabled ?? false);
    const billing = {
      status: billingStatus,
      invoicedAmount,
      pending: round2(Math.max(0, total - invoicedAmount)),
      invoices: stayInvoices.map((inv) => ({ folio: `${inv.series}-${inv.number}`, type: inv.type, total: Number(inv.total), at: inv.issuedAt })),
    };

    // Renovaciones activas (para poder anular una desde el folio, con su fecha resultante).
    const renewalRows = await prisma.stayRenewal.findMany({ where: { branchId, stayId: id, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
    const renewalList = renewalRows.map((r, i) => ({ id: r.id, index: i + 1, mode: r.mode, saleId: r.saleId, addedMinutes: r.addedMinutes, prevCheckoutAt: r.prevCheckoutAt, newCheckoutAt: r.newCheckoutAt, createdAt: r.createdAt }));

    return {
      folio: { code: stay.folioCode ?? `FP-${stay.id.slice(0, 6).toUpperCase()}`, status: stay.status === 'OPEN' ? 'Activa' : 'Cerrada' },
      stayStatus: stay.status,
      guest: { name: `${stay.guest.firstName} ${stay.guest.lastName ?? ''}`.trim(), documentType: stay.guest.documentType, documentNumber: stay.guest.documentNumber, nationality: stay.guest.nationality, phone: stay.guest.phone },
      room: { number: room?.number ?? '—', typeName: room?.roomType.name ?? '—' },
      checkInAt: stay.checkInAt,
      plannedCheckoutAt: stay.plannedCheckoutAt,
      durationMinutes: stay.durationMinutes,
      renewals: renewalCount > 0 ? renewalCount : (renovaciones > 0 ? Math.max(1, Math.round(renovaciones / (habitacion || 1))) : 0),
      amounts: { habitacion, renovaciones, consumos: round2(consumos), total, paid },
      billing,
      frigobar,
      cleaning: { done: cleaningDone, allowed: cleaningAllowed, possible: cleaningPossible, status: stay.renewalCleaningStatus, pernocta: stay.durationMinutes >= 1440 },
      cleaningLog,
      movements,
      products,
      services,
      benefits,
      renewalList,
      simulator: {
        hospedaje, productos: round2(consumos), ratio, limit, exceeded,
        exceso: exceeded ? round2(consumos - hospedaje * limit / 100) : 0,
        igvAdicional: exceeded ? round2((consumos - hospedaje * limit / 100) * 0.18) : 0,
        suggested: round2(consumos / (limit / 100)),
      },
    };
  },

  /**
   * Auditoría de la estancia: bitácora cronológica real (ActivityLog) de todo lo relacionado con
   * la estancia — por entityId=stayId, por meta.stayId, o por eventos de la habitación desde el
   * check-in (limpiezas). Devuelve fecha/hora exacta, usuario, acción, área y detalle.
   */
  async activity(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    const rows = await prisma.activityLog.findMany({
      where: {
        branchId,
        activity: { not: null }, // solo eventos de dominio (no logs HTTP legacy)
        createdAt: { gte: stay.checkInAt },
        OR: [
          { entityId: id },
          { metaJson: { contains: id } },
          { roomId: stay.roomId },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const uids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users = uids.length ? await prisma.user.findMany({ where: { id: { in: uids } }, select: { id: true, name: true } }) : [];
    const umap = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      at: r.createdAt,
      user: r.userId ? umap.get(r.userId) ?? r.userEmail ?? '—' : (r.userEmail ?? 'Sistema'),
      activity: r.activity,
      area: r.area,
      reference: r.reference,
      detail: r.detail,
      shift: r.shift,
    }));
  },

  /** Renueva/extiende la pernocta: agrega otra duración de tarifa y suma su precio al adeudo. */
  /**
   * Renovación de pernocta: extiende la salida, registra el cargo (cobrado ahora o pendiente),
   * marca la estancia como RENOVADA y, si se pide, deja una limpieza de renovación pendiente
   * (que NO libera la habitación: el huésped sigue dentro).
   */
  async renew(scope: RequestScope, id: string, dto: RenewDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new ConflictError('Estancia no encontrada');
    if (stay.status !== 'OPEN') throw new ConflictError('La estancia ya está cerrada');

    // Nueva salida: por calendario (newCheckoutAt) o por +horas; debe ser posterior a la actual.
    const current = new Date(stay.plannedCheckoutAt);
    let newCheckout: Date;
    if (dto.newCheckoutAt) {
      newCheckout = new Date(dto.newCheckoutAt);
    } else if (dto.mode === 'HOURS' && dto.hours) {
      newCheckout = new Date(current.getTime() + dto.hours * 3_600_000);
    } else {
      newCheckout = new Date(current.getTime() + (dto.nights ?? 1) * stay.durationMinutes * 60_000);
    }
    if (newCheckout.getTime() <= current.getTime()) throw new ValidationError('La nueva salida debe ser posterior a la salida actual.');
    // R1-B2 · la extensión (salida actual → nueva salida + preparación) no puede invadir reservas.
    const stayRoom = await prisma.room.findUnique({ where: { id: stay.roomId }, select: { number: true } });
    await availabilityService.assertWalkInFits(branchId, { roomId: stay.roomId, roomNumber: stayRoom?.number ?? '', from: current, to: newCheckout, guestId: stay.guestId, reservationId: stay.reservationId ?? null });

    const price = round2(dto.amount);
    const payments = dto.payments.filter((p) => p.amount > 0);
    const paidNow = round2(payments.reduce((a, p) => a + p.amount, 0));
    if (paidNow > price) throw new ValidationError('Lo cobrado excede el monto de la renovación.');

    // Si hay cobro ahora, el pago se registra atado a un turno de caja abierto.
    // La renovación es una operación con dinero → requiere caja abierta (con o sin cobro inmediato).
    const session = await cashRepository.findOpen(branchId);
    if (!session) throw new ConflictError('Debes abrir caja para renovar. Sin caja abierta solo puedes verificar y visualizar.');
    const sessionId: string | null = session.id;
    const ref = dto.mode === 'HOURS' ? 'Tiempo extra (horas)' : 'Renovación de estadía';

    // La comisión POS (5% tarjeta) NO es ingreso del negocio (la retiene el proveedor): se registra el
    // pago NETO, congelando en cada pago el snapshot de comisión vigente al cobrar (auditoría histórica).
    const renewCfg = await operationsConfigService.get(scope);
    const adjPayments = payments;
    const saleTotal = round2(price);
    const paidWithComm = round2(adjPayments.reduce((a, p) => a + p.amount, 0));
    // Horas extras (extensión por tiempo) = PENALIDAD; la renovación por noches sigue siendo HOSPEDAJE.
    const saleItems: { description: string; quantity: number; unitPrice: number; subtotal: number; conceptKind?: string | null }[] = [
      { description: `${ref}${dto.notes ? ' — ' + dto.notes : ''}`, quantity: 1, unitPrice: price, subtotal: price, conceptKind: dto.mode === 'HOURS' ? 'PENALTY' : null },
    ];

    // Solicitud inmediata de limpieza al renovar: solo si YA hay una limpieza habilitada
    // (se alcanzó el checkout de una noche). Si aún no, la renovación procede sin solicitarla;
    // se podrá solicitar después desde el folio cuando la estadía avance a ese checkout.
    const canRequestNow =
      dto.requestCleaning &&
      stay.renewalCleaningStatus === 'NONE' &&
      renewalCleaningCounts({ checkInAt: stay.checkInAt, plannedCheckoutAt: newCheckout }).enabled > (stay.renewalCleaningDone ?? 0);

    // Beneficios del NUEVO período contratado (solo renovación por NOCHES; las horas extras NO generan
    // desayunos). Se congelan como StayBenefit nuevos (no se mezclan con los del período anterior).
    let renewBenefits: StayBenefitRow[] = [];
    if (dto.mode !== 'HOURS' && stay.rateId) {
      const r = await prisma.rate.findUnique({ where: { id: stay.rateId }, include: { includedServices: { orderBy: { sortOrder: 'asc' } } } });
      if (r && r.branchId === branchId && r.includedServices.length) {
        const ids = [...new Set(r.includedServices.map((s) => s.conceptId))];
        const concepts = await prisma.serviceConcept.findMany({ where: { id: { in: ids }, branchId }, select: { id: true, name: true } });
        const conceptNames = new Map(concepts.map((c) => [c.id, c.name]));
        renewBenefits = buildBenefitRows({
          branchId, rateId: r.id, included: r.includedServices, conceptNames,
          guests: (stay.adults ?? 1) + (stay.children ?? 0), nights: dto.nights ?? 1,
          checkInAt: current, periodEnd: newCheckout, period: (stay.renewalCount ?? 0) + 2,
        });
      }
    }

    let renewalId = '';
    await prisma.$transaction(async (tx) => {
      await tx.stay.update({
        where: { id },
        data: { plannedCheckoutAt: newCheckout, renewedAt: new Date(), renewalCount: { increment: 1 }, ...(canRequestNow ? { cleaningRequested: true, renewalCleaningStatus: 'SOLICITADA' } : {}) },
      });
      const rSale = await tx.sale.create({
        data: {
          branchId, stayId: id, guestId: stay.guestId, total: saleTotal,
          // PAID solo si se cubrió todo; parcial o diferido quedan OPEN (el saldo es deuda).
          status: saleTotal > 0 && paidWithComm >= saleTotal ? 'PAID' : 'OPEN', cashSessionId: sessionId, createdByUserId: scope.userId,
          items: { create: saleItems },
          ...(adjPayments.length ? { payments: { create: adjPayments.map((p) => { const amt = round2(p.amount); const snap = commissionSnapshot(renewCfg, p.method, amt); return { branchId, method: p.method, amount: amt, reference: p.reference || null, cashSessionId: sessionId, createdByUserId: scope.userId, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged }; }) } } : {}),
        },
      });
      // Enlaza los beneficios del nuevo período a la venta de renovación (para cancelarlos al anularla).
      if (renewBenefits.length) await tx.stayBenefit.createMany({ data: renewBenefits.map((b) => ({ ...b, stayId: id, saleId: rSale.id })) });
      // Registra la renovación (minutos añadidos) para poder recalcular la salida con solo las válidas.
      const ren = await tx.stayRenewal.create({
        data: {
          branchId, stayId: id, saleId: rSale.id,
          mode: dto.newCheckoutAt ? 'CALENDAR' : dto.mode === 'HOURS' ? 'HOURS' : 'NIGHTS',
          addedMinutes: Math.round((newCheckout.getTime() - current.getTime()) / 60_000),
          prevCheckoutAt: current, newCheckoutAt: newCheckout, status: 'ACTIVE', createdByUserId: scope.userId,
        },
      });
      renewalId = ren.id;
    });
    const updated = await staysRepository.findById(id);
    // Reasignación de WiFi al renovar: consume el voucher anterior y toma uno nuevo de la categoría.
    // Best-effort: si el pool está vacío se conserva el anterior (no rompe la renovación).
    const u = updated as StayWithRelations;
    const rGuest = `${u.guest?.firstName ?? ''} ${u.guest?.lastName ?? ''}`.trim();
    await wifiService.reassignOnRenewal(branchId, id, u.room?.number ?? null, rGuest || null).catch(() => undefined);
    const rMethods = adjPayments.map((p) => p.method).join(' + ');
    void recordActivity(scope, {
      activity: 'RENEWAL', area: 'HOSPEDAJE', roomId: u.room?.id ?? stay.roomId, entityId: id,
      reference: `Hab. ${u.room?.number ?? '?'}`,
      detail: paidNow >= price
        ? `${ref} · S/ ${price.toFixed(2)} · ${rMethods || 'pagado'}`
        : `${ref} · S/ ${price.toFixed(2)} ${paidNow > 0 ? `(pagó S/ ${paidNow.toFixed(2)}, resto a cuenta)` : 'cargados a cuenta'}`,
      meta: { room: u.room?.number ?? null, amount: price, paidNow, methods: rMethods || null, mode: dto.mode, concept: ref, stayId: id },
    });
    if (renewalId) waEvents.renewal({ branchId, stayId: id, renewalId, userId: scope.userId });
    return serialize(u);
  },

  /**
   * Cobra el pendiente de una estancia: abona el monto a sus ventas OPEN (más antiguas
   * primero), marcándolas PAID al cubrirlas; el sobrante reduce el adeudo (balanceDue).
   * Resuelve el caso de una renovación diferida (deuda en una venta OPEN) que antes no
   * se podía pagar.
   */
  async pay(scope: RequestScope, id: string, dto: PayStayDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new ConflictError('Estancia no encontrada');

    // Normaliza a una lista de pagos (mixto). La forma legada {method, amount} se convierte en 1 entrada.
    const entries = (dto.payments && dto.payments.length
      ? dto.payments
      : [{ method: dto.method as string, amount: dto.amount as number, reference: dto.reference }]
    )
      .filter((p) => p.amount > 0)
      .map((p) => ({ method: p.method, amount: round2(p.amount), reference: p.reference || null }));
    if (!entries.length) throw new ValidationError('El monto debe ser mayor a 0.');
    const amount = round2(entries.reduce((a, e) => a + e.amount, 0));
    if (amount <= 0) throw new ValidationError('El monto debe ser mayor a 0.');
    const session = await cashRepository.findOpen(branchId);
    if (!session) throw new ConflictError('Debe abrir un turno de caja antes de registrar el cobro.');

    const openSales = await prisma.sale.findMany({ where: { stayId: id, status: 'OPEN' }, include: { payments: true }, orderBy: { createdAt: 'asc' } });
    const bd = stay.balanceDue ? Number(stay.balanceDue) : 0;
    const salesPending = openSales.reduce((a, s) => a + Math.max(0, Number(s.total) - s.payments.reduce((x, p) => x + Number(p.amount), 0)), 0);
    const pending = round2(salesPending + bd);
    if (pending <= 0) throw new ValidationError('Esta estancia no tiene pendiente por cobrar.');
    if (amount > pending + 0.001) throw new ValidationError(`El cobro (S/ ${amount.toFixed(2)}) excede el pendiente (S/ ${pending.toFixed(2)}).`);

    // La comisión POS NO es ingreso del negocio: se registra el pago NETO, congelando el snapshot de
    // comisión vigente al cobrar en cada pago (auditoría histórica independiente de la tasa futura).
    const settleCfg = await operationsConfigService.get(scope);
    // "Baldes" de dinero por método: se van vaciando al abonar las ventas (más antiguas primero),
    // creando un Payment por porción (venta × método) para conservar el desglose del pago mixto.
    const buckets = entries.map((e) => ({ ...e, left: e.amount }));
    let bi = 0;
    await prisma.$transaction(async (tx) => {
      for (const s of openSales) {
        const paidBefore = s.payments.reduce((x, p) => x + Number(p.amount), 0);
        let saldo = round2(Number(s.total) - paidBefore);
        if (saldo <= 0) continue;
        let allocated = 0;
        while (saldo > 0.001 && bi < buckets.length) {
          const b = buckets[bi];
          if (b.left <= 0.001) { bi++; continue; }
          const pay = round2(Math.min(saldo, b.left));
          const snap = commissionSnapshot(settleCfg, b.method, pay);
          await tx.payment.create({ data: { branchId, saleId: s.id, method: b.method, amount: pay, reference: b.reference, cashSessionId: session.id, createdByUserId: scope.userId, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged } });
          b.left = round2(b.left - pay);
          saldo = round2(saldo - pay);
          allocated = round2(allocated + pay);
        }
        // La venta de deuda de estancia (frigobar/consumo/renovación) nace SIN turno; al cobrarla se
        // atribuye al turno donde se recauda para que figure con su concepto en Movimientos/Conciliación.
        const saleUpd: { status?: string; cashSessionId?: string } = {};
        if (paidBefore + allocated >= Number(s.total) - 0.001) saleUpd.status = 'PAID';
        if (!s.cashSessionId && allocated > 0) saleUpd.cashSessionId = session.id;
        if (Object.keys(saleUpd).length) await tx.sale.update({ where: { id: s.id }, data: saleUpd });
      }
      // Sobrante: cubre el adeudo legacy (early/late) guardado en balanceDue.
      const leftover = round2(buckets.reduce((a, b) => a + b.left, 0));
      if (leftover > 0.001 && bd > 0) {
        await tx.stay.update({ where: { id }, data: { balanceDue: round2(Math.max(0, bd - leftover)) } });
      }
    });
    const updated = await staysRepository.findById(id);
    const payGuest = `${stay.guest?.firstName ?? ''} ${stay.guest?.lastName ?? ''}`.trim();
    const methodsLabel = entries.map((e) => e.method).join(' + ');
    void recordActivity(scope, {
      activity: 'DEBT_PAYMENT', area: 'HOSPEDAJE', roomId: stay.roomId, entityId: id,
      reference: `Hab. ${(updated as StayWithRelations)?.room?.number ?? '?'}`,
      detail: `${payGuest || 'Huésped'} · S/ ${amount.toFixed(2)} cobrados · ${methodsLabel}`,
      meta: { amount, method: entries[0].method, methods: methodsLabel, reference: entries.find((e) => e.reference)?.reference ?? null, payments: entries, stayId: id },
    });
    // FASE 2 · si la estancia es de una reserva, el cobro del hospedaje actualiza su saldo («cobrado en estadía»).
    await refreshReservationStayMoney(stay.reservationId ?? null);
    return serialize(updated as StayWithRelations);
  },

  /**
   * Ciclo de la limpieza de renovación (NO libera la habitación; el huésped sigue dentro):
   *  start  → SOLICITADA → EN_CURSO
   *  finish → EN_CURSO → NONE (vuelve a OCUPADA)
   *  reject → SOLICITADA → NONE (cancela; solo si aún no inició). No afecta renovación/cobro/estadía.
   */
  async renewalCleaning(scope: RequestScope, id: string, action: 'start' | 'advance' | 'finish' | 'reject') {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    const st = stay.renewalCleaningStatus;
    const total = Math.max(1, await prisma.checklistItem.count({ where: { branchId, status: 'active' } }));
    if (action === 'start') {
      if (st !== 'SOLICITADA') throw new ConflictError('La limpieza no está en estado solicitada.');
      await prisma.stay.update({ where: { id }, data: { renewalCleaningStatus: 'EN_CURSO', renewalCleaningStep: 0 } });
    } else if (action === 'advance') {
      if (st !== 'EN_CURSO') throw new ConflictError('La limpieza no está en curso.');
      await prisma.stay.update({ where: { id }, data: { renewalCleaningStep: Math.min(total, stay.renewalCleaningStep + 1) } });
    } else if (action === 'reject') {
      if (st !== 'SOLICITADA') throw new ConflictError('Solo se puede rechazar mientras está solicitada (no iniciada).');
      await prisma.stay.update({ where: { id }, data: { renewalCleaningStatus: 'NONE', renewalCleaningStep: 0, cleaningRequested: false } });
    } else {
      // finish: requiere completar los pasos
      if (st !== 'EN_CURSO') throw new ConflictError('La limpieza no está en curso.');
      if (stay.renewalCleaningStep < total) throw new ConflictError(`Completa los pasos de la limpieza (${stay.renewalCleaningStep}/${total}).`);
      // Al finalizar, cuenta una limpieza de renovación como completada (avanza done/allowed).
      await prisma.stay.update({ where: { id }, data: { renewalCleaningStatus: 'NONE', renewalCleaningStep: 0, cleaningRequested: false, renewalCleaningDone: { increment: 1 } } });
    }
    if (action === 'finish' || action === 'reject') {
      // El huésped sigue dentro: la habitación vuelve a OCUPADA (no debe quedar "pendiente de limpieza"
      // y así no puede clasificarse luego como CHECK OUT ni liberarse por error).
      await prisma.room.updateMany({ where: { id: stay.roomId, status: { in: ['LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO'] } }, data: { status: 'OCCUPIED' } });
    }
    const updated = await staysRepository.findById(id);
    if (action !== 'advance') {
      const stateLbl = action === 'start' ? 'Iniciada' : action === 'finish' ? 'Finalizada' : 'Rechazada';
      void recordActivity(scope, {
        activity: 'CLEANING', area: 'LIMPIEZA', roomId: stay.roomId, entityId: id,
        reference: `Hab. ${stay.room?.number ?? '?'}`, detail: `${stateLbl} · Hab. ${stay.room?.number ?? '?'}`,
        meta: { room: stay.room?.number ?? null, state: stateLbl, stayId: id },
      });
    }
    return serialize(updated as StayWithRelations);
  },

  /**
   * Solicita una limpieza de RENOVACIÓN desde el folio: envía la habitación al personal de
   * limpieza (estado LIMPIEZA_SOLICITADA) sin liberar la estancia. Solo si hay una limpieza
   * programada pendiente (renovaciones > hechas) y no hay otra ya solicitada/en curso.
   */
  async requestRenewalCleaning(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    if (stay.status !== 'OPEN') throw new ConflictError('La estancia no está activa.');
    if (stay.renewalCleaningStatus !== 'NONE') throw new ConflictError('Ya hay una limpieza de renovación solicitada o en curso.');
    const { enabled: allowed } = renewalCleaningCounts(stay);
    const done = stay.renewalCleaningDone ?? 0;
    if (allowed <= done) throw new ConflictError('No hay una limpieza de renovación habilitada aún. Se habilita al llegar al checkout programado de cada noche mientras el huésped siga alojado.');
    const room = await prisma.room.findUnique({ where: { id: stay.roomId } });
    if (!room) throw new NotFoundError('Habitación no encontrada');
    if (room.status !== 'OCCUPIED') throw new ConflictError('La habitación debe estar Ocupada para solicitar una limpieza de renovación.');
    await prisma.room.update({ where: { id: stay.roomId }, data: { status: 'LIMPIEZA_SOLICITADA' } });
    await prisma.stay.update({ where: { id }, data: { renewalCleaningStatus: 'SOLICITADA', cleaningRequested: true } });
    const updated = await staysRepository.findById(id);
    void recordActivity(scope, {
      activity: 'CLEANING', area: 'LIMPIEZA', roomId: stay.roomId, entityId: id,
      reference: `Hab. ${room.number}`, detail: `Solicitada · Hab. ${room.number}`,
      meta: { room: room.number, state: 'Solicitada', stayId: id },
    });
    return serialize(updated as StayWithRelations);
  },

  /** Cambia de habitación a una estancia activa y deja la de origen sucia o libre. */
  async changeRoom(scope: RequestScope, id: string, dto: ChangeRoomDto) {
    await requireReceptionFlag(scope, 'roomChange', 'El cambio de habitación requiere autorización de administración.');
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
    if (stay.status !== 'OPEN') throw new ConflictError('La estancia ya está cerrada');
    if (dto.destRoomId === stay.roomId) throw new ValidationError('La habitación de destino es la misma');
    const dest = await prisma.room.findUnique({ where: { id: dto.destRoomId } });
    if (!dest || dest.branchId !== branchId) throw new NotFoundError('Habitación de destino no encontrada');
    if (dest.status !== 'FREE') throw new ConflictError('La habitación de destino no está disponible');
    const result = await staysRepository.changeRoom(id, stay.roomId, dto.destRoomId, dto.originStatus);
    const chGuest = `${stay.guest?.firstName ?? ''} ${stay.guest?.lastName ?? ''}`.trim();
    void recordActivity(scope, {
      activity: 'ROOM_CHANGE', area: 'HOSPEDAJE', roomId: dto.destRoomId, entityId: id,
      reference: `Hab. ${stay.room?.number ?? '?'} → ${dest.number}`,
      detail: `${chGuest || 'Huésped'} · Hab. ${stay.room?.number ?? '?'} → ${dest.number} · Origen queda ${dto.originStatus === 'FREE' ? 'disponible' : 'en limpieza'}`,
      meta: { from: stay.room?.number ?? null, to: dest.number, originStatus: dto.originStatus, stayId: id },
    });
    waEvents.roomChange({ branchId, stayId: id, previousRoom: stay.room?.number ?? '?', userId: scope.userId });
    return serialize(result as StayWithRelations);
  },

  /** Envía ya la bienvenida / nuevo alquiler (si no, salen solos a los 60 s). */
  async notifyCheckIn(scope: RequestScope, id: string) {
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Estancia no encontrada');
    waEvents.flushCheckIn(id);
    return { queued: true };
  },

  async getById(scope: RequestScope, id: string) {
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== requireActiveBranch(scope)) {
      throw new NotFoundError('Estancia no encontrada');
    }
    return serialize(stay);
  },

  /**
   * Edición rápida de la estancia desde recepción: teléfono del titular, placa y
   * acompañantes (se registran con su documento; se crea el huésped si no existe).
   */
  async updateDetails(scope: RequestScope, id: string, dto: UpdateStayDetailsDto) {
    const branchId = requireActiveBranch(scope);
    const stay = await staysRepository.findById(id);
    if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');

    if (dto.vehiclePlate !== undefined) {
      await prisma.stay.update({ where: { id }, data: { vehiclePlate: dto.vehiclePlate.trim().toUpperCase() || null } });
    }
    if (dto.phone !== undefined) {
      await prisma.guest.update({ where: { id: stay.guestId }, data: { phone: dto.phone.trim() || null } });
    }
    for (const g of dto.addGuests ?? []) {
      let guest = await guestsRepository.findByDocument(g.documentType, g.documentNumber);
      if (!guest) {
        guest = await guestsRepository.create({
          documentType: g.documentType,
          documentNumber: g.documentNumber,
          firstName: g.firstName,
          lastName: g.lastName || null,
          phone: g.phone || null,
        });
      }
      if (guest.id !== stay.guestId) {
        await prisma.stayGuest.upsert({
          where: { stayId_guestId: { stayId: id, guestId: guest.id } },
          update: {},
          create: { stayId: id, guestId: guest.id },
        });
      }
    }
    for (const gid of dto.removeGuestIds ?? []) {
      await prisma.stayGuest.deleteMany({ where: { stayId: id, guestId: gid } });
    }
    const updated = await staysRepository.findById(id);
    return serialize(updated as StayWithRelations);
  },

  async list(
    scope: RequestScope,
    params: PaginationParams,
    filters: { status?: string; roomId?: string },
  ) {
    const branchId = requireActiveBranch(scope);
    const where: Prisma.StayWhereInput = { branchId };
    if (filters.status) where.status = filters.status;
    if (filters.roomId) where.roomId = filters.roomId;
    if (params.search) {
      where.guest = {
        OR: [
          { firstName: { contains: params.search } },
          { lastName: { contains: params.search } },
          { documentNumber: { contains: params.search } },
        ],
      };
    }
    const { skip, take } = toPrismaPaging(params);
    const [rows, total] = await Promise.all([
      staysRepository.list({ where, skip, take, orderBy: buildOrderBy(params, SORTABLE, 'checkInAt') }),
      staysRepository.count(where),
    ]);
    return { items: rows.map(serialize), meta: pageMeta(params, total) };
  },

  /**
   * FOLIOS (Etapa 2): búsqueda histórica de estancias como folios económicos. Solo lectura,
   * reutiliza el listado de estancias. Añade a cada fila el total pagado y un indicador de
   * facturación (FACTURADO si la estancia tiene algún comprobante emitido; PENDIENTE si no).
   */
  async searchFolios(
    scope: RequestScope,
    params: PaginationParams,
    filters: { status?: string; folioCode?: string; doc?: string; reservationId?: string; roomId?: string; checkInFrom?: Date; checkInTo?: Date; q?: string },
  ) {
    const branchId = requireActiveBranch(scope);
    const where: Prisma.StayWhereInput = { branchId };
    if (filters.status) where.status = filters.status;
    if (filters.folioCode) where.folioCode = { contains: filters.folioCode };
    if (filters.reservationId) where.reservationId = filters.reservationId;
    if (filters.roomId) where.roomId = filters.roomId;
    if (filters.checkInFrom || filters.checkInTo) {
      where.checkInAt = {
        ...(filters.checkInFrom ? { gte: filters.checkInFrom } : {}),
        ...(filters.checkInTo ? { lte: filters.checkInTo } : {}),
      };
    }
    if (filters.doc) where.guest = { documentNumber: { contains: filters.doc } };
    if (filters.q) {
      const q = filters.q;
      where.OR = [
        { folioCode: { contains: q } },
        { guest: { OR: [{ firstName: { contains: q } }, { lastName: { contains: q } }, { documentNumber: { contains: q } }] } },
      ];
    }
    const { skip, take } = toPrismaPaging(params);
    const [rows, total] = await Promise.all([
      staysRepository.list({ where, skip, take, orderBy: buildOrderBy(params, SORTABLE, 'checkInAt') }),
      staysRepository.count(where),
    ]);

    // Batch (sin N+1): pagos e indicador de facturación por estancia.
    const stayIds = rows.map((r) => r.id);
    const sales = stayIds.length
      ? await prisma.sale.findMany({
          where: { stayId: { in: stayIds }, status: { not: 'CANCELLED' } },
          select: { id: true, stayId: true, payments: { select: { amount: true } } },
        })
      : [];
    const invoices = sales.length
      ? await prisma.invoice.findMany({ where: { saleId: { in: sales.map((s) => s.id) }, status: 'ISSUED' }, select: { saleId: true } })
      : [];
    const invoicedSaleIds = new Set(invoices.map((i) => i.saleId));
    const paidByStay = new Map<string, number>();
    const invoicedByStay = new Map<string, boolean>();
    for (const s of sales) {
      if (!s.stayId) continue;
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      paidByStay.set(s.stayId, round2((paidByStay.get(s.stayId) ?? 0) + paid));
      if (invoicedSaleIds.has(s.id)) invoicedByStay.set(s.stayId, true);
    }

    const items = rows.map((r) => ({
      ...serialize(r),
      paid: paidByStay.get(r.id) ?? 0,
      billingStatus: invoicedByStay.get(r.id) ? 'FACTURADO' : 'PENDIENTE',
    }));
    return { items, meta: pageMeta(params, total) };
  },

  /**
   * Resumen económico por estancia para un conjunto de folios (usado por el Folio Maestro).
   * total = hospedaje (priceAgreed) + renovaciones + consumos, con la misma regla que folio().
   */
  async folioSummaries(scope: RequestScope, stayIds: string[]) {
    const branchId = requireActiveBranch(scope);
    const ids = [...new Set(stayIds)];
    if (!ids.length) return [] as ReturnType<typeof buildSummary>[];
    const [stays, sales] = await Promise.all([
      prisma.stay.findMany({
        where: { id: { in: ids }, branchId },
        include: { room: { select: { number: true } }, guest: { select: { firstName: true, lastName: true, documentNumber: true } } },
      }),
      prisma.sale.findMany({ where: { stayId: { in: ids }, status: { not: 'CANCELLED' } }, include: { items: true, payments: { select: { amount: true } } } }),
    ]);
    const invoices = await prisma.invoice.findMany({
      where: { branchId, status: 'ISSUED', OR: [{ stayId: { in: ids } }, ...(sales.length ? [{ saleId: { in: sales.map((s) => s.id) } }] : [])] },
      select: { stayId: true, saleId: true, total: true },
    });
    const saleStay = new Map(sales.map((s) => [s.id, s.stayId]));
    const isRoomLine = (d: string) => /^tarifa[:\s]/i.test(d) || /pernocta|renovaci|tiempo extra|extensi/i.test(d);
    const isRenewal = (d: string) => /renovaci|tiempo extra|extensi/i.test(d);

    const extraByStay = new Map<string, number>(); // renovaciones + consumos (líneas no-tarifa)
    const paidByStay = new Map<string, number>();
    for (const s of sales) {
      if (!s.stayId) continue;
      let extra = 0;
      for (const it of s.items) {
        if (isRenewal(it.description) || !isRoomLine(it.description)) extra += Number(it.subtotal);
      }
      extraByStay.set(s.stayId, round2((extraByStay.get(s.stayId) ?? 0) + extra));
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      paidByStay.set(s.stayId, round2((paidByStay.get(s.stayId) ?? 0) + paid));
    }
    const invoicedByStay = new Map<string, number>();
    for (const inv of invoices) {
      const sid = inv.stayId ?? (inv.saleId ? saleStay.get(inv.saleId) ?? null : null);
      if (!sid) continue;
      invoicedByStay.set(sid, round2((invoicedByStay.get(sid) ?? 0) + Number(inv.total)));
    }

    function buildSummary(st: (typeof stays)[number]) {
      const habitacion = round2(Number(st.priceAgreed));
      const extra = extraByStay.get(st.id) ?? round2(st.balanceDue ? Number(st.balanceDue) : 0);
      const total = round2(habitacion + extra);
      const paid = paidByStay.get(st.id) ?? 0;
      const invoiced = invoicedByStay.get(st.id) ?? 0;
      const billingStatus = invoiced <= 0 ? 'PENDIENTE' : invoiced + 0.01 >= total ? 'FACTURADO' : 'PARCIAL';
      return {
        id: st.id,
        folioCode: st.folioCode ?? null,
        status: st.status,
        checkInAt: st.checkInAt,
        checkOutAt: st.checkOutAt,
        room: st.room?.number ?? null,
        guest: `${st.guest.firstName} ${st.guest.lastName ?? ''}`.trim(),
        documentNumber: st.guest.documentNumber,
        total,
        paid,
        pending: round2(Math.max(0, total - paid)),
        billingStatus,
        invoiced,
      };
    }
    // Orden estable por fecha de ingreso.
    return stays.sort((a, b) => a.checkInAt.getTime() - b.checkInAt.getTime()).map(buildSummary);
  },

  /**
   * Backfill (una sola vez, superadmin): reconstruye el `lateCharge` de las estancias día-hotelero
   * ya cerradas con demora (el cargo que históricamente se sumaba al adeudo pero no se guardaba
   * por separado). El colaborador no es recuperable → permanece en NULL ("—" en el historial).
   */
  async backfillCheckoutCharges(scope: RequestScope) {
    if (!scope.isSuperAdmin) throw new ConflictError('Solo el superadministrador puede ejecutar el backfill.');
    const branches = await prisma.branch.findMany({ select: { id: true } });
    let scanned = 0;
    let updated = 0;
    for (const b of branches) {
      const rateSetting = await prisma.setting.findUnique({ where: { branchId_key: { branchId: b.id, key: 'pernocta.lateRatePerHour' } } });
      const rate = rateSetting?.value != null ? Number(rateSetting.value) : 0;
      if (!(rate > 0)) continue; // sin tarifa de demora configurada no hay cargo que reconstruir
      const stays = await prisma.stay.findMany({
        where: { branchId: b.id, status: 'CLOSED', checkOutAt: { not: null }, durationMinutes: { gte: 1440 }, lateCharge: null },
        select: { id: true, plannedCheckoutAt: true, checkOutAt: true },
      });
      for (const s of stays) {
        scanned++;
        const real = s.checkOutAt as Date;
        const diffMs = real.getTime() - s.plannedCheckoutAt.getTime();
        if (diffMs <= 0) continue;
        const lateHours = Math.ceil(diffMs / 3_600_000);
        const lateCharge = round2(lateHours * rate);
        if (lateCharge > 0) {
          await prisma.stay.update({ where: { id: s.id }, data: { lateCharge } });
          updated++;
        }
      }
    }
    return { branches: branches.length, scanned, updated };
  },

  /**
   * Historial de check-outs realizados (pestaña "Finalizados"), con filtros e indicadores.
   * Estado "cobro": para salidas con demora, se considera COBRADO cuando la estancia no
   * conserva adeudo pendiente (balanceDue <= 0); NO COBRADO si aún hay saldo.
   */
  async checkoutHistory(
    scope: RequestScope,
    params: PaginationParams,
    filters: { from?: Date; to?: Date; shift?: string; estado?: string; cobro?: string; collaboratorId?: string; roomId?: string; guest?: string },
  ) {
    const branchId = requireActiveBranch(scope);
    const where: Prisma.StayWhereInput = { branchId, status: 'CLOSED' };
    where.checkOutAt = filters.from || filters.to
      ? { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) }
      : { not: null };
    if (filters.roomId) where.roomId = filters.roomId;
    if (filters.collaboratorId) where.closedByUserId = filters.collaboratorId;
    if (filters.guest) {
      const g = filters.guest;
      where.guest = { OR: [{ firstName: { contains: g } }, { lastName: { contains: g } }, { documentNumber: { contains: g } }] };
    }

    const rows = await prisma.stay.findMany({
      where,
      include: { room: { select: { id: true, number: true } }, guest: { select: { firstName: true, lastName: true, documentNumber: true } } },
      orderBy: { checkOutAt: 'desc' },
    });
    const userIds = [...new Set(rows.map((r) => r.closedByUserId).filter((x): x is string => !!x))];
    const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const uMap = new Map(users.map((u) => [u.id, u.name]));
    const shiftOf = (d: Date): string => {
      const h = d.getHours() + d.getMinutes() / 60;
      if (h >= 6.5 && h < 14.5) return 'MANANA';
      if (h >= 14.5 && h < 22.5) return 'TARDE';
      return 'NOCHE';
    };

    const mapped = rows.map((r) => {
      const planned = r.plannedCheckoutAt;
      const real = r.checkOutAt as Date;
      const late = real.getTime() > planned.getTime();
      const lateCharge = r.lateCharge != null ? Number(r.lateCharge) : 0;
      const hasCharge = lateCharge > 0;
      const balance = r.balanceDue != null ? Number(r.balanceDue) : 0;
      const chargePaid = hasCharge ? balance <= 0.001 : null;
      const lateMinutes = late ? Math.round((real.getTime() - planned.getTime()) / 60000) : 0;
      return {
        id: r.id,
        folioCode: r.folioCode ?? null,
        room: r.room?.number ?? null,
        roomId: r.roomId,
        guest: `${r.guest.firstName} ${r.guest.lastName ?? ''}`.trim(),
        documentNumber: r.guest.documentNumber,
        plannedCheckoutAt: planned,
        checkOutAt: real,
        late,
        lateMinutes,
        lateCharge,
        hasCharge,
        chargePaid,
        closedBy: r.closedByUserId ? (uMap.get(r.closedByUserId) ?? '—') : '—',
        closedByUserId: r.closedByUserId ?? null,
        shift: shiftOf(real),
      };
    });

    // Opciones de filtro (colaboradores/habitaciones presentes en el rango).
    const collaborators = [...new Map(mapped.filter((m) => m.closedByUserId).map((m) => [m.closedByUserId!, { id: m.closedByUserId!, name: m.closedBy }])).values()];
    const rooms = [...new Map(mapped.filter((m) => m.roomId).map((m) => [m.roomId, { id: m.roomId, number: m.room ?? '' }])).values()];

    // Filtros en memoria (turno / estado / cobro) e indicadores sobre el conjunto filtrado.
    let filtered = mapped;
    if (filters.shift) filtered = filtered.filter((m) => m.shift === filters.shift);
    if (filters.estado === 'ONTIME') filtered = filtered.filter((m) => !m.late);
    if (filters.estado === 'LATE') filtered = filtered.filter((m) => m.late);
    if (filters.cobro === 'PAID') filtered = filtered.filter((m) => m.hasCharge && m.chargePaid);
    if (filters.cobro === 'UNPAID') filtered = filtered.filter((m) => m.hasCharge && !m.chargePaid);

    const indicators = {
      total: filtered.length,
      onTime: filtered.filter((m) => !m.late).length,
      late: filtered.filter((m) => m.late).length,
      charged: filtered.filter((m) => m.hasCharge && m.chargePaid).length,
      notCharged: filtered.filter((m) => m.hasCharge && !m.chargePaid).length,
    };

    const { skip, take } = toPrismaPaging(params);
    const items = filtered.slice(skip, skip + take);
    // Marca si la limpieza de la habitación ya inició tras el check-out (habilita "Revertir check-out").
    const pageRoomIds = [...new Set(items.map((i) => i.roomId).filter((x): x is string => !!x))];
    const tasks = pageRoomIds.length
      ? await prisma.housekeepingTask.findMany({ where: { branchId, roomId: { in: pageRoomIds } }, select: { roomId: true, createdAt: true } })
      : [];
    const withFlags = items.map((i) => ({
      ...i,
      cleaningStarted: tasks.some((t) => t.roomId === i.roomId && t.createdAt.getTime() >= (i.checkOutAt as Date).getTime()),
    }));
    return { items: withFlags, meta: pageMeta(params, filtered.length), indicators, collaborators, rooms };
  },

  /**
   * Historial de estancias enriquecido (paginado por turno en el frontend): tipo,
   * duración, monto, método/estado de pago, DNI, cliente, placa, observaciones y
   * el turno de recepción por la hora de ingreso.
   */
  async history(scope: RequestScope, filters: { from?: Date; to?: Date; search?: string }) {
    const branchId = requireActiveBranch(scope);
    const shifts = await prisma.roleShift.findMany({ where: { branchId, role: 'RECEPCION' } });
    const where: Prisma.StayWhereInput = { branchId };
    if (filters.from || filters.to) {
      where.checkInAt = { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) };
    }
    if (filters.search) {
      where.guest = {
        OR: [
          { firstName: { contains: filters.search } },
          { lastName: { contains: filters.search } },
          { documentNumber: { contains: filters.search } },
        ],
      };
    }
    const stays = await staysRepository.list({ where, skip: 0, take: 500, orderBy: { checkInAt: 'desc' } });

    const stayIds = stays.map((s) => s.id);
    const sales = stayIds.length
      ? await prisma.sale.findMany({ where: { stayId: { in: stayIds }, status: { not: 'CANCELLED' } }, include: { payments: true } })
      : [];
    const pay = new Map<string, { charged: number; paid: number; prepaid: number; methods: Set<string> }>();
    for (const sale of sales) {
      if (!sale.stayId) continue;
      const e = pay.get(sale.stayId) ?? { charged: 0, paid: 0, prepaid: 0, methods: new Set<string>() };
      e.charged = round2(e.charged + Number(sale.total));
      // FASE 2 · el prepago de la reserva (método RESERVA, fuera de caja) no es un medio de pago real del
      // huésped: se muestra aparte (prepaid) y no convierte el método en «MIXTO».
      for (const p of sale.payments) {
        if (p.method === 'RESERVA') { e.prepaid = round2(e.prepaid + Number(p.amount)); continue; }
        e.paid = round2(e.paid + Number(p.amount)); e.methods.add(p.method);
      }
      pay.set(sale.stayId, e);
    }

    const toMin = (h: string): number => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
    const ymdLocal = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const shiftFor = (at: Date): { shift: string; start: string; end: string; businessDate: string } => {
      const nowMin = at.getHours() * 60 + at.getMinutes();
      for (const s of shifts) {
        if (s.status !== 'active') continue;
        const start = toMin(s.startTime); const end = toMin(s.endTime); const overnight = end <= start;
        const inR = overnight ? nowMin >= start || nowMin < end : nowMin >= start && nowMin < end;
        if (!inR) continue;
        const d = new Date(at);
        if (overnight && nowMin < start) d.setDate(d.getDate() - 1);
        return { shift: s.shift, start: s.startTime, end: s.endTime, businessDate: ymdLocal(d) };
      }
      return { shift: 'MANANA', start: '', end: '', businessDate: ymdLocal(at) };
    };

    const now = new Date();
    const items = stays.map((s) => {
      const tipo = s.renewalCount > 0 ? 'RENOVACION' : s.rate?.pernocta || s.durationMinutes >= 1440 ? 'PERNOCTA' : 'ESTADIA_CORTA';
      const p = pay.get(s.id) ?? { charged: Number(s.priceAgreed), paid: 0, prepaid: 0, methods: new Set<string>() };
      const charged = p.charged > 0 ? p.charged : Number(s.priceAgreed);
      const owed = round2(charged - p.paid - p.prepaid);
      const method = p.methods.size === 0 ? (p.prepaid > 0 ? 'RESERVA' : '') : p.methods.size === 1 ? [...p.methods][0] : 'MIXTO';
      const end = s.checkOutAt ?? now;
      const mins = Math.max(0, Math.round((end.getTime() - s.checkInAt.getTime()) / 60000));
      const h = Math.floor(mins / 60); const m = mins % 60;
      const duration = s.checkOutAt ? `${h}h ${m}min` : mins < 60 ? 'En curso' : `${h}h ${m}min en curso`;
      const sh = shiftFor(s.checkInAt);
      return {
        id: s.id,
        tipo,
        status: s.status,
        checkInAt: s.checkInAt,
        checkOutAt: s.checkOutAt,
        roomNumber: s.room?.number ?? null,
        duration,
        active: s.status === 'OPEN',
        amount: Number(s.priceAgreed),
        paid: p.paid,
        prepaid: p.prepaid, // FASE 2 · prepago de la reserva acreditado (no es cobro de caja)
        owed,
        method,
        paymentState: owed > 0.005 ? 'PENDIENTE' : 'PAGADO',
        dni: s.guest?.documentNumber ?? '',
        customer: `${s.guest?.firstName ?? ''} ${s.guest?.lastName ?? ''}`.trim(),
        plate: s.vehiclePlate ?? null,
        notes: s.notes ?? null,
        cleaningOk: s.renewalCleaningStatus === 'NONE' && s.renewalCount > 0,
        shift: sh.shift,
        shiftStart: sh.start,
        shiftEnd: sh.end,
        businessDate: sh.businessDate,
      };
    });
    return { items };
  },
};
