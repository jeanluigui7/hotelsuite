// FASE 2 · Differentiated reservation WhatsApp events (contract shared by the money and WhatsApp blocks).
// Every method is fire-and-forget safe: it must NEVER throw into the caller's business operation.
//
// - Seven guest messages live in the existing template system (WhatsApp › Mensajes): TENTATIVE,
//   INSUFFICIENT, CONFIRMED (with advance), PAID, RESCHEDULED, CANCELLED and NOSHOW.
// - They are emitted server-side once the operation is committed, always ENQUEUED (WaMessage): if WhatsApp
//   is disconnected the message stays PENDING (automatic retries) and then FAILED, retryable from the
//   WhatsApp history or from the reservation detail — the same record, never a duplicate.
// - Stable idempotency keys: one message per reservation for the payment-state messages and one per
//   operation (settlement / reschedule) for the others. Re-saving a reservation never resends.
// - The body is rendered right before sending (deferred render): each event re-validates its own
//   condition (e.g. a TENTATIVE that got paid meanwhile is cancelled instead of sent).
import type { WaMessage } from '@prisma/client';
import { logger } from '../../config/logger';
import { normalizePhone } from '../whatsapp/wa-phone';
import { waMessagingService } from '../whatsapp/wa-messaging.service';
import { waRepository } from '../whatsapp/wa.repository';
import { waEventsConfig, type EventsConfig } from '../whatsapp/events/wa-events.config';
import { waEventsRepository } from '../whatsapp/events/wa-events.repository';
import { eventDef, renderEventTemplate, stripLoyaltyLines, type ReservationEventKey } from '../whatsapp/events/wa-events.catalog';
import { dateTimeText, durationText, money, readableDateTime, timeText } from '../whatsapp/events/wa-format';
import { pctOf, reservationsConfigService, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { reservationsRepository, type ReservationFull } from './reservations.repository';
import { reservationSettlementRepository } from './reservation-settlement.repository';
import { reservationRescheduleRepository } from './reservation-reschedule.repository';
import { toleranceOf } from './reservation-notices';

const EPS = 0.009;
const MIN = 60_000;
const ACTIVE = ['PENDING', 'CONFIRMED'];
const CANCEL_KINDS = ['CANCELACION_CLIENTE', 'CANCELACION_HOSPEDAJE', 'TENTATIVA_VENCIDA'];
const ID_REMINDER = '🪪 Recuerde presentar su documento de identidad al ingresar.';

/** Interruptor de Políticas de reservas › Notificaciones que habilita cada mensaje. */
const POLICY_FLAG: Record<ReservationEventKey, 'confirmacion' | 'cancelacion' | 'reprogramacion'> = {
  RESERVATION_TENTATIVE: 'confirmacion',
  RESERVATION_INSUFFICIENT: 'confirmacion',
  RESERVATION_CONFIRMED: 'confirmacion',
  RESERVATION_PAID: 'confirmacion',
  RESERVATION_RESCHEDULED: 'reprogramacion',
  RESERVATION_CANCELLED: 'cancelacion',
  RESERVATION_NOSHOW: 'cancelacion',
};

/** Operation that originated the message (part of sourceRef and of the idempotency key). */
export interface ReservationOp {
  settlement?: string;
  reschedule?: string;
}

/** Send status returned to the UI (same shape as the manual notify result). */
export interface ReservationWaStatus {
  estado: 'ENVIADO' | 'EN_COLA' | 'FALLIDO' | 'DESACTIVADO' | 'SIN_TELEFONO';
  via: 'EVOLUTION' | null;
  detalle: string | null;
  texto: string;
  /** Manual fallback only (wa.me): it is NEVER evidence of sending. */
  waLink: string | null;
  messageId: string | null;
}

export const reservationSourceRef = (id: string, op: ReservationOp = {}): string =>
  `reservation:${id}${op.settlement ? `|settlement:${op.settlement}` : ''}${op.reschedule ? `|reschedule:${op.reschedule}` : ''}`;

/** Stable idempotency key: per reservation (payment-state messages) or per operation. */
export const reservationEventKey = (key: ReservationEventKey, id: string, op: ReservationOp = {}): string =>
  `EV:${key}:${op.settlement ?? op.reschedule ?? id}`;

const firstName = (full: string): string => full.trim().split(/\s+/)[0] ?? '';
const shortText = (t: string | null | undefined, max = 280): string => {
  const s = (t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

/** Frozen terms that apply to each message (short; empty when the reservation has none). */
function conditionsOf(key: ReservationEventKey, r: ReservationFull): string {
  const text =
    key === 'RESERVATION_TENTATIVE' || key === 'RESERVATION_INSUFFICIENT' ? r.paymentTerms
      : key === 'RESERVATION_RESCHEDULED' ? r.rescheduleTerms
        : key === 'RESERVATION_NOSHOW' ? r.noShowTerms
          : r.cancellationTerms;
  const s = shortText(text);
  return s ? `📋 Condiciones: ${s}` : '';
}

/** "Doble (2), Matrimonial" — every room type of the given units. */
function roomTypesOf(units: ReservationFull['rooms']): string {
  const counts = new Map<string, number>();
  for (const u of units) {
    const name = u.roomTypeName?.trim() || 'Habitación';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', ');
}

/** Base variables shared by the seven reservation messages. */
function baseVars(key: ReservationEventKey, r: ReservationFull, cfg: ReservasConfigDto, hotel: string, units: ReservationFull['rooms']): Record<string, string> {
  const responsible = r.contactName || r.guestName || 'Cliente';
  const guests = [...new Set(units.flatMap((u) => u.guests.map((g) => [g.firstName, g.lastName].filter(Boolean).join(' ').trim())).filter(Boolean))];
  const entry = r.expectedCheckInAt;
  const exit = r.expectedCheckOutAt ?? new Date(entry.getTime() + (r.durationMinutes || 1440) * MIN);
  const minutes = Math.max(0, Math.round((exit.getTime() - entry.getTime()) / MIN));
  const nights = Math.max(0, ...units.map((u) => u.nights ?? 0));
  const duration = r.modalidad === 'PERNOCTE'
    ? nights > 0 ? `${nights} ${nights === 1 ? 'noche' : 'noches'}` : durationText(minutes, true)
    : durationText(minutes);
  const total = Number(r.total ?? 0);
  const paid = Number(r.paid ?? 0);
  const balance = r.balance != null ? Number(r.balance) : Math.max(0, total - paid);
  const minimum = pctOf(total, cfg.adelantos.minimoPct);
  const tol = toleranceOf(r, cfg).min;
  const people = units.reduce((a, u) => a + u.adults + u.children, 0) || r.adults + r.children;
  return {
    hotel_name: hotel,
    guest_name: responsible,
    guest_first_name: firstName(responsible) || 'Cliente',
    responsible_name: responsible,
    guest_names: guests.length ? guests.join(', ') : 'Por confirmar al ingreso',
    guest_count: String(people),
    reservation_code: r.code ?? `R-${r.id.slice(0, 6)}`,
    checkin_date: dateTimeText(entry),
    checkin_time: timeText(entry),
    checkin_readable: readableDateTime(entry),
    checkout_date: dateTimeText(exit),
    checkout_time: timeText(exit),
    duration,
    room_type: roomTypesOf(units) || 'Por asignar',
    total_price: money(total),
    paid_amount: money(paid),
    balance_amount: money(balance),
    minimum_amount: money(minimum),
    missing_amount: money(Math.max(0, minimum - paid)),
    tolerance_info: tol > 0 ? `⏰ Tolerancia de llegada: ${tol} min (hasta las ${timeText(new Date(entry.getTime() + tol * MIN), false)})` : '',
    id_reminder: ID_REMINDER,
    conditions: conditionsOf(key, r),
  };
}

/** Refunded / retained / pending / transferred amounts of a settlement (never invents penalties). */
async function refundInfo(reservationId: string, settlementId: string): Promise<{ s: Awaited<ReturnType<typeof reservationSettlementRepository.findSettlement>>; info: string }> {
  const [sets, refunds] = await reservationSettlementRepository.listByReservation(reservationId);
  const s = sets.find((x) => x.id === settlementId) ?? null;
  if (!s) return { s: null, info: '' };
  const lines: string[] = [];
  const refund = Number(s.refund);
  if (refund > EPS) {
    const rf = refunds.filter((x) => x.settlementId === s.id);
    const done = rf.length > 0 && rf.every((x) => x.status === 'REALIZADA');
    lines.push(done ? `💵 Devolución realizada: S/ ${money(refund)}.` : `💵 Devolución registrada: S/ ${money(refund)} (pendiente; le avisaremos cuando se realice).`);
  }
  if (Number(s.retained) > EPS) lines.push(`📌 Retenido según las condiciones de la reserva: S/ ${money(s.retained)}.`);
  if (Number(s.transferred) > EPS) lines.push(`💳 Saldo a favor para una próxima reserva: S/ ${money(s.transferred)}.`);
  return { s, info: lines.join('\n') };
}

function cancellationText(kind: string, scope: string, unitsJson: string | null): string {
  if (scope === 'PARCIAL') {
    let labels = '';
    try { labels = (JSON.parse(unitsJson ?? '[]') as { label: string }[]).map((u) => u.label).join(', '); } catch { labels = ''; }
    return `Se cancelaron las siguientes habitaciones de tu reserva: ${labels || 'las indicadas'}. Las demás habitaciones se mantienen.`;
  }
  if (kind === 'CANCELACION_HOSPEDAJE') return 'Lamentamos informarte que tu reserva quedó cancelada por motivos del hospedaje.';
  if (kind === 'TENTATIVA_VENCIDA') return 'Tu reserva tentativa quedó sin efecto al no registrarse el adelanto.';
  return 'Tu reserva quedó cancelada según tu solicitud.';
}

/**
 * Variables of a reservation message, validating that its condition still holds (null → do not send).
 * Used by the deferred render of the WhatsApp dispatcher and by the manual send / preview.
 */
async function varsOf(key: ReservationEventKey, r: ReservationFull, op: ReservationOp): Promise<Record<string, string> | null> {
  const [cfg, branch] = await Promise.all([reservationsConfigService.getForBranch(r.branchId), waEventsRepository.branchName(r.branchId)]);
  const hotel = branch?.name ?? 'RIZZOS HOSPEDAJE';
  const live = r.rooms.filter((u) => u.unitStatus !== 'CANCELADA');
  const total = Number(r.total ?? 0);
  const paid = Number(r.paid ?? 0);
  const balance = r.balance != null ? Number(r.balance) : Math.max(0, total - paid);
  const arrived = r.rooms.some((u) => u.unitStatus === 'EN_ESTADIA');

  switch (key) {
    case 'RESERVATION_TENTATIVE':
      if (r.status !== 'PENDING' || r.paymentStatus !== 'SIN_PAGO' || arrived) return null;
      return baseVars(key, r, cfg, hotel, live);
    case 'RESERVATION_INSUFFICIENT':
      if (r.status !== 'PENDING' || r.paymentStatus !== 'ABONO_INSUFICIENTE' || arrived) return null;
      return baseVars(key, r, cfg, hotel, live);
    case 'RESERVATION_CONFIRMED':
      // Fully paid meanwhile → the PAID message covers it.
      if (r.status !== 'CONFIRMED' || r.paymentStatus === 'PAGADO' || arrived) return null;
      return baseVars(key, r, cfg, hotel, live);
    case 'RESERVATION_PAID':
      if (r.status !== 'CONFIRMED' || balance > EPS || paid <= EPS || arrived) return null;
      return baseVars(key, r, cfg, hotel, live);
    case 'RESERVATION_RESCHEDULED': {
      const x = op.reschedule ? await reservationRescheduleRepository.findReschedule(op.reschedule) : null;
      if (!x || x.reservationId !== r.id) return null;
      const code = x.advanceId ? (await reservationRescheduleRepository.findAdvanceCodes([x.advanceId]))[0]?.code ?? null : null;
      const favor = Number(x.toAdvance);
      const v = baseVars(key, r, cfg, hotel, live.length ? live : r.rooms);
      v.previous_checkin = dateTimeText(x.fromCheckIn);
      if (x.mode === 'SIN_FECHA' || !x.toCheckIn) {
        v.checkin_date = v.checkin_time = v.checkin_readable = 'Por definir';
        v.checkout_date = v.checkout_time = 'Por definir';
        v.tolerance_info = '';
        v.reschedule_info = favor > EPS ? `💳 Tu abono de S/ ${money(favor)} queda como saldo a favor${code ? ` (${code})` : ''}; lo aplicaremos cuando elijas la nueva fecha.` : '';
        return v;
      }
      // Stale: rescheduled again (or no longer active) → this message no longer applies.
      if (!ACTIVE.includes(r.status) || r.expectedCheckInAt.getTime() !== x.toCheckIn.getTime()) return null;
      v.reschedule_info = favor > EPS ? `💳 S/ ${money(favor)} quedan como saldo a favor${code ? ` (${code})` : ''} para una próxima reserva.` : '';
      return v;
    }
    case 'RESERVATION_CANCELLED':
    case 'RESERVATION_NOSHOW': {
      if (!op.settlement) return null;
      const { s, info } = await refundInfo(r.id, op.settlement);
      if (!s || s.reservationId !== r.id) return null;
      if (key === 'RESERVATION_NOSHOW' ? s.kind !== 'NO_SHOW' : !CANCEL_KINDS.includes(s.kind)) return null;
      let units = r.rooms;
      if (s.scope === 'PARCIAL') {
        try {
          const ids = new Set((JSON.parse(s.units ?? '[]') as { id: string }[]).map((u) => u.id));
          units = r.rooms.filter((u) => ids.has(u.id));
        } catch { units = r.rooms; }
      }
      const v = baseVars(key, r, cfg, hotel, units.length ? units : r.rooms);
      v.refund_info = info;
      if (key === 'RESERVATION_CANCELLED') v.cancellation_info = cancellationText(s.kind, s.scope, s.units);
      return v;
    }
    default:
      return null;
  }
}

const isReservationKey = (key: string): key is ReservationEventKey =>
  !!eventDef(key) && key.startsWith('RESERVATION_');

/** Deferred render hook (called from waEvents.renderDeferred through varsFor). */
export async function reservationEventVars(key: string, ref: Record<string, string>): Promise<Record<string, string> | null> {
  if (!isReservationKey(key) || !ref.reservation) return null;
  const r = await reservationsRepository.findById(ref.reservation);
  if (!r) return null;
  return varsOf(key, r, { settlement: ref.settlement, reschedule: ref.reschedule });
}

/** Destination: responsible's phone; otherwise the WhatsApp identity linked to the guest record. */
async function recipientOf(r: ReservationFull): Promise<{ to: string | null; phone: string | null }> {
  const phone = normalizePhone(r.contactPhone || r.phone || '');
  if (phone) return { to: phone, phone };
  const linked = r.guestId ? await waRepository.linkedAddressForGuest(r.branchId, r.guestId) : null;
  return { to: linked, phone: null };
}

const waLinkOf = (phone: string | null, texto: string): string | null =>
  phone && texto ? `https://wa.me/${phone}?text=${encodeURIComponent(texto)}` : null;

/** Maps a WaMessage to the UI status (wa.me stays available only as a manual fallback). */
export function waStatusOf(msg: WaMessage, connected: boolean, texto: string, waLink: string | null): ReservationWaStatus {
  const base = { via: 'EVOLUTION' as const, texto: msg.body || texto, messageId: msg.id };
  if (msg.status === 'SENT' || msg.status === 'DELIVERED' || msg.status === 'READ') return { ...base, estado: 'ENVIADO', detalle: null, waLink: null };
  if (msg.status === 'SIMULATED') return { ...base, estado: 'ENVIADO', detalle: 'Simulado (instancia de prueba): no llegó a un WhatsApp real.', waLink };
  if (msg.status === 'FAILED') return { ...base, estado: 'FALLIDO', detalle: `${msg.lastError ?? 'El envío falló.'} Puede reintentarse sin duplicar (WhatsApp › historial o «Avisar» en el detalle de la reserva).`, waLink };
  if (msg.status === 'CANCELLED') return { ...base, estado: 'FALLIDO', detalle: msg.lastError ?? 'El mensaje se canceló antes de enviarse.', waLink };
  return {
    ...base,
    estado: 'EN_COLA',
    detalle: connected ? 'En cola de envío.' : 'Pendiente (sin conexión): se enviará automáticamente al reconectar WhatsApp; si agota los reintentos queda como fallido y puede reintentarse.',
    waLink,
  };
}

const guestOn = (cfg: EventsConfig, key: ReservationEventKey): boolean => cfg.autoSend && !!cfg.guest[key]?.enabled;

/** Enqueue one reservation message (gated by Políticas + WhatsApp › Mensajes). Never throws. */
async function emit(key: ReservationEventKey, reservationId: string, op: ReservationOp, userId: string | null, wait = false): Promise<ReservationWaStatus | null> {
  try {
    const r = await reservationsRepository.findById(reservationId);
    if (!r) return null;
    const vars = await varsOf(key, r, op);
    if (!vars) return null; // the operation does not correspond to this message
    const [cfg, rcfg] = await Promise.all([waEventsConfig.get(r.branchId), reservationsConfigService.getForBranch(r.branchId)]);
    const def = eventDef(key);
    const texto = renderEventTemplate(stripLoyaltyLines(cfg.guest[key]?.template ?? def?.template ?? ''), vars);
    const { to, phone } = await recipientOf(r);
    const waLink = waLinkOf(phone, texto);
    if (!to) return { estado: 'SIN_TELEFONO', via: null, detalle: 'La reserva no tiene un número de WhatsApp válido.', texto, waLink: null, messageId: null };
    if (!rcfg.notificaciones[POLICY_FLAG[key]] || !guestOn(cfg, key)) {
      return {
        estado: 'DESACTIVADO', via: null, texto, waLink, messageId: null,
        detalle: `El mensaje automático «${cfg.guest[key]?.title ?? def?.title ?? key}» está desactivado (WhatsApp › Mensajes o Políticas de reservas › Notificaciones).`,
      };
    }
    const msg = await waMessagingService.enqueue(
      {
        branchId: r.branchId,
        to,
        body: null,
        origin: 'AUTO',
        eventKey: key,
        sourceRef: reservationSourceRef(r.id, op),
        idempotencyKey: reservationEventKey(key, r.id, op),
        instanceId: cfg.defaultInstanceId,
        userId,
        contactName: r.contactName || r.guestName,
        guestId: r.guestId,
      },
      { deferRenderMs: 0, waitForDispatch: wait },
    );
    const connected = !!(await waRepository.findDefaultConnectedInstance(r.branchId));
    return waStatusOf(msg, connected, texto, waLink);
  } catch (err) {
    logger.warn({ err, key, reservationId }, 'wa/reservations: mensaje de reserva no registrado');
    return null;
  }
}

const MONEY_EVENT: Record<string, ReservationEventKey> = {
  SIN_PAGO: 'RESERVATION_TENTATIVE',
  ABONO_INSUFICIENTE: 'RESERVATION_INSUFFICIENT',
  PARCIAL: 'RESERVATION_CONFIRMED',
  PAGADO: 'RESERVATION_PAID',
};

export const reservationWaEvents = {
  /** A reservation was created (tentativa / abono insuficiente / confirmada con anticipo / pagada). */
  async onCreated(reservationId: string, userId: string | null = null): Promise<void> {
    try {
      const r = await reservationsRepository.findById(reservationId);
      if (!r || !ACTIVE.includes(r.status)) return;
      const key = MONEY_EVENT[r.paymentStatus];
      if (key) await emit(key, reservationId, {}, userId ?? r.createdByUserId ?? null);
    } catch (err) {
      logger.warn({ err, reservationId }, 'wa/reservations: onCreated falló');
    }
  },

  /** The derived payment state changed after a payment / void / correction (prev → next, e.g. SIN_PAGO → PARCIAL). */
  async onMoneyStateChanged(reservationId: string, prev: string | null, next: string, userId: string | null = null): Promise<void> {
    try {
      if (prev === next) return;
      let key: ReservationEventKey | null = null;
      if (next === 'ABONO_INSUFICIENTE') key = 'RESERVATION_INSUFFICIENT';
      else if (next === 'PARCIAL' && (prev == null || prev === 'SIN_PAGO' || prev === 'ABONO_INSUFICIENTE')) key = 'RESERVATION_CONFIRMED';
      else if (next === 'PAGADO') key = 'RESERVATION_PAID';
      if (key) await emit(key, reservationId, {}, userId);
    } catch (err) {
      logger.warn({ err, reservationId }, 'wa/reservations: onMoneyStateChanged falló');
    }
  },

  /** Legacy «reserva confirmada» trigger: confirmed with advance, or paid when the balance is zero. */
  async onConfirmed(reservationId: string, userId: string | null = null): Promise<void> {
    try {
      const r = await reservationsRepository.findById(reservationId);
      if (!r || r.status !== 'CONFIRMED') return;
      await emit(r.paymentStatus === 'PAGADO' ? 'RESERVATION_PAID' : 'RESERVATION_CONFIRMED', reservationId, {}, userId);
    } catch (err) {
      logger.warn({ err, reservationId }, 'wa/reservations: onConfirmed falló');
    }
  },

  /**
   * Cancellation (total/partial, tentativa vencida) or the MANUAL definitive No show was registered.
   * Waits for the first dispatch attempt so the dialog can show the real status. Never throws.
   */
  async onSettled(reservationId: string, settlementId: string, kind: string, userId: string | null): Promise<ReservationWaStatus | null> {
    const key: ReservationEventKey | null = kind === 'NO_SHOW' ? 'RESERVATION_NOSHOW' : CANCEL_KINDS.includes(kind) ? 'RESERVATION_CANCELLED' : null;
    if (!key) return null;
    return emit(key, reservationId, { settlement: settlementId }, userId, true);
  },

  /** Reservation rescheduled (with a new date or pending a date). Never throws. */
  async onRescheduled(reservationId: string, rescheduleId: string, userId: string | null): Promise<ReservationWaStatus | null> {
    return emit('RESERVATION_RESCHEDULED', reservationId, { reschedule: rescheduleId }, userId, true);
  },

  /**
   * Text of a message for a MANUAL send from the reservation detail (ignores the automatic switches:
   * recepción asked for it explicitly). null when the operation no longer matches the message.
   */
  async render(key: ReservationEventKey, reservationId: string, op: ReservationOp = {}): Promise<{ texto: string; branchId: string } | null> {
    try {
      const r = await reservationsRepository.findById(reservationId);
      if (!r) return null;
      const vars = await varsOf(key, r, op);
      if (!vars) return null;
      const cfg = await waEventsConfig.get(r.branchId);
      const texto = renderEventTemplate(stripLoyaltyLines(cfg.guest[key]?.template ?? eventDef(key)?.template ?? ''), vars);
      return texto ? { texto, branchId: r.branchId } : null;
    } catch (err) {
      logger.warn({ err, key, reservationId }, 'wa/reservations: no se pudo armar el mensaje');
      return null;
    }
  },
};
