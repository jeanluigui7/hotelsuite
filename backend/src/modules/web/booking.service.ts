import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { logger } from '../../config/logger';
import { availabilityService } from '../reservations/availability.service';
import { reservationsService } from '../reservations/reservations.service';
import { createReservationSchema } from '../reservations/reservations.schema';
import { reservationNights } from '../reservations/reservation-pricing';
import { waEvents } from '../whatsapp/events/wa-events.service';
import { internalRecipients, waEventsConfig } from '../whatsapp/events/wa-events.config';
import { normalizePhone } from '../whatsapp/wa-phone';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';
import { bookingRepository } from './booking.repository';
import { bookingTerms, type BookingCategory, type BookingRate, type PublicBooking } from './booking.view';
import { siteService } from './site.service';
import { attributionSchema, eventsService } from './events.service';
import { webConfigService } from './webconfig.service';

/**
 * WEB · FASE 04 — Reservas online. The public page can quote and send a reservation REQUEST. Every
 * request is created through the existing Reservas module (same validations, prices from the PMS
 * rates, conditions frozen from Políticas) as a TENTATIVE reservation with origin WEB and no room
 * assigned. Reception confirms it when the advance is registered. There are no online payments.
 */

const WEB_REQUEST_EVENT = 'WEB_BOOKING_REQUEST' as const;
const MIN_FILL_MS = 2500; // a human needs more than this to fill the form (simple bot filter)
const LIMA = '-05:00';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida');

export const quoteSchema = z.object({
  typeId: z.string().trim().min(1, 'Categoría inválida').max(64),
  rateId: z.string().trim().min(1, 'Tarifa inválida').max(64),
  modalidad: z.enum(['PERNOCTE', 'HORAS']),
  from: dateStr,
  to: dateStr.optional(),
  time: hhmm.optional(),
  rooms: z.coerce.number().int().min(1).max(5).default(1),
});
export type QuoteDto = z.infer<typeof quoteSchema>;

export const requestSchema = quoteSchema.extend({
  adults: z.coerce.number().int().min(1, 'Indica al menos un adulto').max(30),
  children: z.coerce.number().int().min(0).max(30).default(0),
  contact: z.object({
    firstName: z.string().trim().min(2, 'Escribe tu nombre').max(80),
    lastName: z.string().trim().max(80).default(''),
    phone: z.string().trim().min(6, 'Escribe tu celular').max(30),
    email: z.string().trim().max(160).default(''),
    documentType: z.enum(['DNI', 'CE', 'PASAPORTE', 'RUC']).nullable().optional(),
    documentNumber: z.string().trim().max(20).default(''),
  }),
  parking: z.object({ required: z.boolean().default(false), vehicles: z.coerce.number().int().min(0).max(5).default(0) }).default({}),
  note: z.string().trim().max(500).default(''),
  acceptTerms: z.boolean().default(false),
  website: z.string().max(200).default(''), // honeypot: hidden field that people never fill
  elapsedMs: z.coerce.number().int().min(0).default(0),
  // FASE 05: promotion the client came from (only a note for reception; the web never applies discounts).
  promotionId: z.string().trim().max(64).nullable().optional(),
  // FASE 06: anonymous attribution of the visit (random ids + where it came from) for Estadísticas.
  tracking: attributionSchema.optional().catch(undefined),
});
export type RequestDto = z.infer<typeof requestSchema>;

/** Scope used to create the reservation: the branch, without a PMS user (stored as null). */
function webScope(branchId: string): RequestScope {
  return { userId: '', roleId: '', roleName: 'Web', isSuperAdmin: false, permissions: [], branchIds: [branchId], activeBranchId: branchId };
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const limaDate = (day: string, time: string): Date => new Date(`${day}T${time}:00${LIMA}`);
const limaDay = (d: Date): string => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
const fmt = (d: Date): string => d.toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' });

/**
 * Successful requests per connection in the last hour. In memory on purpose (the API runs as one
 * process): storing it in the database would mean keeping visitors' IP addresses, which the privacy
 * policy says we don't. A restart only resets the counters; the per-phone limit lives in the database.
 */
const ipHits = new Map<string, number[]>();
let lastSweepAt = 0;
/** Drops connections with no request in the last hour so the map doesn't grow with one-time visitors. */
function sweepIpHits(now: number): void {
  if (now - lastSweepAt < 600_000) return;
  lastSweepAt = now;
  for (const [key, hits] of ipHits) {
    if (!hits.some((t) => now - t < 3_600_000)) ipHits.delete(key);
  }
}
function ipCount(key: string, now: number): number {
  sweepIpHits(now);
  const recent = (ipHits.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length) ipHits.set(key, recent);
  else ipHits.delete(key);
  return recent.length;
}
function ipRecord(key: string, now: number): void {
  ipHits.set(key, [...(ipHits.get(key) ?? []), now]);
}

/** Phone as reception types it: Peruvian mobile → 9 digits; other countries → +digits. */
function storedPhone(raw: string): string | null {
  const n = normalizePhone(raw);
  if (!n || !/^\d{8,15}$/.test(n)) return null;
  return n.startsWith('51') && n.length === 11 ? n.slice(2) : `+${n}`;
}

interface Plan {
  booking: PublicBooking;
  category: BookingCategory;
  rate: BookingRate;
  entrada: Date;
  salida: Date;
  nights: number | null;
  perRoom: number;
  total: number;
  available: boolean;
}

async function loadBooking(branchId: string) {
  const branch = await bookingRepository.findBranch(branchId);
  if (!branch || branch.status !== 'active') throw new NotFoundError('Hotel no encontrado');
  // FASE 07: web in maintenance/off or requests paused from Configuración → no online requests.
  const state = await webConfigService.publicState(branchId);
  if (state.status !== 'ONLINE' || state.bookingPaused) {
    throw new AppError('BOOKING_OFF', state.bookingPausedMessage || 'Por ahora no recibimos solicitudes en línea. Escríbenos por WhatsApp y te ayudamos.', 409);
  }
  const pub = await siteService.publishedBooking(branchId);
  if (!pub || pub.booking.mode !== 'REQUEST') {
    throw new AppError('BOOKING_OFF', 'Las reservas en línea no están disponibles en este momento. Escríbenos por WhatsApp.', 409);
  }
  return { branch, ...pub };
}

/** Validates the chosen category/rate/dates against the published rules and checks live availability. */
async function plan(branchId: string, booking: PublicBooking, q: QuoteDto): Promise<Plan> {
  const category = booking.categories.find((c) => c.id === q.typeId);
  if (!category) throw new ValidationError('Esa categoría no se puede reservar en línea.');
  const rate = category.rates.find((r) => r.id === q.rateId);
  if (!rate) throw new ValidationError('Esa tarifa no está disponible para reservas en línea.');
  const nightsMode = q.modalidad === 'PERNOCTE';
  if (nightsMode !== (rate.kind === 'NIGHT')) throw new ValidationError('La tarifa elegida no corresponde a la modalidad.');
  if (nightsMode ? !booking.allowNights : !booking.allowHours) throw new ValidationError('Esa modalidad no se puede reservar en línea.');
  if (q.rooms > booking.maxRooms) throw new ValidationError(`Puedes solicitar hasta ${booking.maxRooms} habitación(es) por reserva.`);

  let entrada: Date;
  let salida: Date;
  let nights: number | null = null;
  if (nightsMode) {
    if (!q.to) throw new ValidationError('Indica la fecha de salida.');
    if (q.to <= q.from) throw new ValidationError('La salida debe ser posterior a la llegada.');
    entrada = limaDate(q.from, booking.checkinTime);
    salida = limaDate(q.to, booking.checkoutTime);
    // Tonight after the check-in hour (e.g. 21:00 for today): the night is still bookable; the arrival
    // becomes the earliest allowed time (now + minimum advance, rounded up to 15 minutes).
    const earliest = Math.ceil((Date.now() + booking.minAdvanceHours * 3_600_000) / 900_000) * 900_000;
    if (entrada.getTime() < earliest && q.from >= limaDay(new Date(earliest))) entrada = new Date(earliest);
    nights = reservationNights(entrada, salida, booking.checkoutTime);
    if (nights < booking.minNights) throw new ValidationError(`La estadía mínima en línea es de ${booking.minNights} noche(s).`);
    if (nights > booking.maxNights) throw new ValidationError(`La estadía máxima en línea es de ${booking.maxNights} noches. Para más noches escríbenos por WhatsApp.`);
  } else {
    if (!q.time) throw new ValidationError('Indica la hora de llegada.');
    entrada = limaDate(q.from, q.time);
    salida = new Date(entrada.getTime() + rate.durationMinutes * 60_000);
  }
  if (Number.isNaN(entrada.getTime()) || Number.isNaN(salida.getTime())) throw new ValidationError('Fecha inválida.');
  const now = Date.now();
  if (entrada.getTime() < now + booking.minAdvanceHours * 3_600_000) {
    throw new ValidationError(booking.minAdvanceHours
      ? `Las reservas en línea se solicitan con al menos ${booking.minAdvanceHours} hora(s) de anticipación.`
      : 'La llegada no puede ser en el pasado.');
  }
  if (entrada.getTime() > now + booking.maxAdvanceDays * 86_400_000) {
    throw new ValidationError(`Puedes reservar en línea hasta con ${booking.maxAdvanceDays} días de anticipación.`);
  }

  const perRoom = r2(nightsMode ? rate.price * (nights ?? 1) : rate.price);
  const check = await availabilityService.check(webScope(branchId), { from: entrada, to: salida, roomTypeId: category.id });
  const free = check.types.find((t) => t.roomTypeId === category.id)?.libres ?? 0;
  return { booking, category, rate, entrada, salida, nights, perRoom, total: r2(perRoom * q.rooms), available: free >= q.rooms };
}

function quoteView(p: Plan, rooms: number) {
  return {
    available: p.available,
    categoryName: p.category.name,
    rateLabel: p.rate.label,
    kind: p.rate.kind,
    entradaAt: p.entrada.toISOString(),
    salidaAt: p.salida.toISOString(),
    nights: p.nights,
    unitPrice: p.rate.price,
    perRoom: p.perRoom,
    rooms,
    total: p.total,
  };
}

export const bookingService = {
  // ── Public (no session) ──

  async quote(branchId: string, q: QuoteDto) {
    const { booking } = await loadBooking(branchId);
    return quoteView(await plan(branchId, booking, q), q.rooms);
  },

  async request(branchId: string, dto: RequestDto, ip: string, userAgent?: string) {
    // Bots: hidden field filled or form sent faster than a person can fill it.
    if (dto.website.trim() || dto.elapsedMs < MIN_FILL_MS) throw new ValidationError('No se pudo enviar la solicitud. Revisa los datos e inténtalo nuevamente.');
    const { branch, booking, rules } = await loadBooking(branchId);
    const p = await plan(branchId, booking, dto);
    const promo = dto.promotionId ? await siteService.publishedPromotion(branchId, dto.promotionId) : null;

    const c = dto.contact;
    const phone = storedPhone(c.phone);
    if (!phone) throw new ValidationError('Escribe un celular válido (por ejemplo 987 654 321).');
    const email = booking.emailField === 'HIDDEN' ? '' : c.email;
    if (booking.emailField === 'REQUIRED' && !email) throw new ValidationError('Escribe tu correo electrónico.');
    if (email && !z.string().email().safeParse(email).success) throw new ValidationError('El correo electrónico no es válido.');
    const docType = booking.documentField === 'HIDDEN' ? null : c.documentType ?? null;
    const docNumber = booking.documentField === 'HIDDEN' ? '' : c.documentNumber.replace(/\s/g, '');
    if (booking.documentField === 'REQUIRED' && (!docType || !docNumber)) throw new ValidationError('Indica tu tipo y número de documento.');
    if (docType === 'DNI' && docNumber && !/^\d{8}$/.test(docNumber)) throw new ValidationError('El DNI debe tener 8 dígitos.');
    if (docType === 'RUC' && docNumber && !/^\d{11}$/.test(docNumber)) throw new ValidationError('El RUC debe tener 11 dígitos.');
    if (booking.requireTerms && !dto.acceptTerms) throw new ValidationError('Debes aceptar las condiciones de la reserva.');

    // Capacity of the category (from the PMS) for the rooms requested.
    if (dto.adults < dto.rooms) throw new ValidationError('Cada habitación necesita al menos un adulto.');
    const guests = dto.adults + dto.children;
    if (p.category.capacity > 0 && guests > p.category.capacity * dto.rooms) {
      throw new ValidationError(`«${p.category.name}» admite hasta ${p.category.capacity} persona(s) por habitación. Agrega otra habitación o elige otra categoría.`);
    }

    // Anti-abuse limits (configured in Reservas online).
    const now = Date.now();
    const ipKey = `${branchId}|${ip}`;
    if (ipCount(ipKey, now) >= rules.perIpPerHour) {
      throw new AppError('BOOKING_LIMIT', 'Recibimos varias solicitudes desde esta conexión. Inténtalo más tarde o escríbenos por WhatsApp.', 429);
    }
    const sent = await bookingRepository.countWebRequestsByPhone(branchId, phone, new Date(now - 86_400_000));
    if (sent >= rules.perPhonePerDay) {
      throw new AppError('BOOKING_LIMIT', 'Ya recibimos varias solicitudes de este celular hoy. Te contactaremos pronto; si es urgente, escríbenos por WhatsApp.', 429);
    }
    if (!p.available) {
      throw new ConflictError(`Ya no hay disponibilidad de «${p.category.name}» para esas fechas. Prueba otras fechas u otra categoría, o escríbenos por WhatsApp.`);
    }

    // Rooms: adults/children spread over the requested rooms (each one with at least one adult).
    const rooms = Array.from({ length: dto.rooms }, (_, i) => ({
      adults: Math.floor(dto.adults / dto.rooms) + (i < dto.adults % dto.rooms ? 1 : 0),
      children: Math.floor(dto.children / dto.rooms) + (i < dto.children % dto.rooms ? 1 : 0),
    }));
    const nightsMode = dto.modalidad === 'PERNOCTE';
    const fullName = `${c.firstName} ${c.lastName}`.trim();
    const parking = booking.allowParking && dto.parking.required;
    const input = createReservationSchema.parse({
      modalidad: dto.modalidad,
      entradaAt: p.entrada,
      salidaAt: p.salida,
      origen: 'WEB',
      contacto: {
        tipo: docType === 'RUC' ? 'EMPRESA' : 'PERSONA',
        nombre: fullName, firstName: c.firstName, lastName: c.lastName || null,
        telefono: phone, email: email || null,
        documentType: docType, documentNumber: docNumber || null,
      },
      habitaciones: rooms.map((r) => ({
        roomTypeId: p.category.id, roomTypeName: p.category.name, rateId: p.rate.id,
        ...(nightsMode ? { precioNoche: p.rate.price } : { precio: p.rate.price }),
        adults: r.adults, children: r.children,
      })),
      cochera: parking ? { requiere: true, vehiculos: Math.max(1, dto.parking.vehicles), estado: 'SOLICITADA' } : undefined,
      condiciones: { aceptacion: booking.requireTerms && dto.acceptTerms ? 'REGISTRADA' : 'PENDIENTE' },
      observacionCliente: dto.note || null,
      notaInterna: `Solicitud recibida desde la página web el ${fmt(new Date(now))}. Confirmar disponibilidad con el cliente y coordinar el adelanto según las Políticas de reservas.`
        + (promo ? ` Promoción elegida en la web: «${promo.name}» (por validar; el descuento no se aplicó al precio).` : ''),
    });

    const created = await reservationsService.create(webScope(branchId), input, { linkPeople: false });
    ipRecord(ipKey, now);
    // FASE 06 · Estadísticas: the request joins its visit (source, promotion). Never blocks the answer.
    void eventsService.record(branchId, 'BOOKING_SUBMIT', dto.tracking ?? {}, userAgent, {
      roomTypeId: p.category.id, promotionId: promo?.id ?? null, reservationId: created.id, force: true,
    });

    waEvents.notify(WEB_REQUEST_EVENT, {
      branchId,
      sourceRef: `web-booking:${created.id}`,
      userId: null,
      vars: {
        reservation_code: created.codigo ?? '',
        guest_name: fullName,
        guest_phone: phone,
        room_type: p.category.name,
        rooms_count: String(dto.rooms),
        checkin_date: fmt(p.entrada),
        checkout_date: fmt(p.salida),
        guest_count: `${dto.adults} adulto(s)${dto.children ? ` y ${dto.children} niño(s)` : ''}`,
        total_price: p.total.toFixed(2),
        notes: [promo ? `🏷️ Promoción: ${promo.name} (por validar)` : '', dto.note ? `📝 ${dto.note}` : ''].filter(Boolean).join('\n'),
      },
    });
    logger.info({ branchId, reservationId: created.id }, 'web booking request created');

    return {
      code: created.codigo ?? null,
      hotel: branch.name,
      ...quoteView(p, dto.rooms),
      message: booking.successMessage,
      responseTime: booking.responseTime,
      advancePct: booking.advancePct,
      promotion: promo?.name ?? null,
    };
  },

  // ── Admin (Reservas online screen) ──

  /**
   * What the Reservas online screen needs besides the draft: Políticas data it reuses, the WhatsApp
   * notice status, the publication state of the booking rules and the latest web requests.
   */
  async context(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [{ published }, pub, waCfg, pending, latest] = await Promise.all([
      siteService.bookingStates(branchId),
      siteService.publishedBooking(branchId),
      waEventsConfig.get(branchId).catch(() => null),
      bookingRepository.countPendingWebRequests(branchId),
      bookingRepository.latestWebRequests(branchId),
    ]);
    const politicas = await reservationsConfigService.getForBranch(branchId);
    const ev = waCfg?.internal[WEB_REQUEST_EVENT];
    return {
      politicas: {
        checkinTime: politicas.horarios.checkinHora,
        checkoutTime: politicas.horarios.checkoutHora,
        advancePct: politicas.adelantos.minimoPct,
        optimalPct: politicas.adelantos.optimoPct,
        tentativesBlock: politicas.tentativas.bloqueaDisponibilidad,
        terms: bookingTerms(politicas),
      },
      whatsapp: {
        enabled: !!ev?.enabled,
        recipients: waCfg ? internalRecipients(waCfg, WEB_REQUEST_EVENT).length : 0,
        autoSend: !!waCfg?.autoSend,
        guestTentativeEnabled: !!waCfg?.guest?.RESERVATION_TENTATIVE?.enabled,
      },
      published: {
        enabled: !!published?.enabled,
        mode: published?.mode ?? 'WHATSAPP',
        /** What the public page really offers now (REQUEST only if something is bookable). */
        effectiveMode: pub?.booking.mode ?? null,
        categories: pub?.booking.categories.length ?? 0,
      },
      pendingRequests: pending,
      latestRequests: latest.map((r) => ({
        id: r.id, code: r.code, status: r.status, contactName: r.contactName,
        entradaAt: r.expectedCheckInAt, salidaAt: r.expectedCheckOutAt, total: r.total === null ? null : Number(r.total),
        createdAt: r.createdAt, roomTypes: [...new Set(r.rooms.map((x) => x.roomTypeName).filter(Boolean))],
      })),
    };
  },
};
