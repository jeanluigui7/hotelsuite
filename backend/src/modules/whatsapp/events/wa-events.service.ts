/**
 * EVENTOS DE WHATSAPP (mensajes automáticos al huésped + notificaciones internas).
 *
 * - Los módulos del PMS solo llaman `waEvents.*` DESPUÉS de confirmar su operación; nunca lanza,
 *   así WhatsApp jamás bloquea un check-in, un pago o un reporte de falla.
 * - Mensajes "de estadía" (bienvenida, nuevo alquiler, renovación…) se registran con el cuerpo vacío
 *   y se ARMAN justo antes de enviarse (render diferido): así incluyen el pago, el WiFi y el vuelto
 *   que la recepción registra unos segundos después del check-in. Si el evento se apagó o la
 *   estadía se anuló en ese lapso, el mensaje se cancela.
 * - Idempotencia: `EV:<evento>:<origen>[:<destinatario>]` → el mismo evento nunca se envía dos veces.
 */
import type { WaMessage } from '@prisma/client';
import { logger } from '../../../config/logger';
import { waMessagingService } from '../wa-messaging.service';
import { waRepository } from '../wa.repository';
import { normalizePhone } from '../wa-phone';
import { internalRecipients, waEventsConfig, type EventsConfig } from './wa-events.config';
import { waEventsRepository as repo } from './wa-events.repository';
import { eventDef, renderEventTemplate, stripLoyaltyLines, type EventKey, type GuestEventKey, type InternalEventKey, type WelcomeOption } from './wa-events.catalog';
import { dateTimeText, durationText, money, readableDateTime } from './wa-format';

/** Espera antes de armar los mensajes del check-in (el cobro y el vuelto llegan en un 2º paso). */
export const CHECKIN_RENDER_DELAY_MS = 60_000;
const RENEWAL_RENDER_DELAY_MS = 20_000; // la credencial WiFi se reasigna después de la renovación

const PAYMENT_LABEL: Record<string, string> = {
  CASH: 'Efectivo',
  CARD: 'Tarjeta',
  TRANSFER: 'Transferencia',
  YAPE: 'Yape',
  PLIN: 'Plin',
  OTHER: 'Otros',
  WALLET: 'Yape/Plin',
  VUELTO: 'Saldo de vuelto',
  RESERVA: 'Prepago de reserva',
};

/** Variable que controla cada interruptor de la bienvenida. */
const OPTION_VAR: Record<WelcomeOption, string> = {
  showStayType: 'stay_type_info',
  showCheckin: 'checkin_info',
  showAmount: 'amount_info',
  showPaymentMethod: 'payment_info',
  showWifi: 'wifi_info',
  showPendingChange: 'pending_change_info',
  showRoomService: 'room_service_info',
};

const ROOM_SERVICE_INFO =
  '🛎️ *ROOM SERVICE 24 HORAS*\nPara consultas, productos o asistencia, escríbenos por este medio o utiliza el intercomunicador de tu habitación.';

/** Origen del mensaje codificado en sourceRef: "stay:<id>", "stay:<id>|prev:204", "renewal:<id>", … */
function parseRef(ref: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (ref ?? '').split('|')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

function applyOptions(vars: Record<string, string>, options: Partial<Record<WelcomeOption, boolean>>): Record<string, string> {
  const v = { ...vars };
  for (const [opt, varName] of Object.entries(OPTION_VAR)) {
    if (options[opt as WelcomeOption] === false) v[varName] = '';
  }
  return v;
}

function firstName(full: string | null | undefined): string {
  return (full ?? '').trim().split(/\s+/)[0] ?? '';
}

export async function common(branchId: string, userId: string | null | undefined) {
  const [b, u] = await Promise.all([repo.branchName(branchId), repo.userName(userId)]);
  return { hotel_name: b?.name ?? 'RIZZOS HOSPEDAJE', staff_name: u?.name ?? '—', date: dateTimeText(new Date()) };
}

/** Variables de una estadía. null si no existe o fue anulada. */
export async function stayVars(stayId: string, userId: string | null | undefined): Promise<Record<string, string> | null> {
  const stay = await repo.stay(stayId);
  if (!stay || stay.status === 'CANCELLED') return null;
  const [base, payments, pending, wifi] = await Promise.all([
    common(stay.branchId, userId),
    repo.stayPayments(stayId),
    repo.pendingChange(stayId),
    repo.wifiForStay(stayId),
  ]);

  const overnight = stay.rate ? stay.rate.pernocta || /hotelero|pernocta/i.test(stay.rate.label) || stay.rate.durationMinutes >= 1440 : false;
  const kind = !stay.rateId ? 'PERSONALIZADA' : overnight ? 'PERNOCTACION' : 'ESTADIA_CORTA';
  const stayType = { PERNOCTACION: 'Pernoctación', ESTADIA_CORTA: 'Estadía corta', PERSONALIZADA: 'Estadía personalizada' }[kind];
  const nights = Math.max(1, Math.round(stay.durationMinutes / 1440));
  const stayTypeInfo =
    kind === 'PERNOCTACION'
      ? `🌙 *PERNOCTACIÓN*${nights > 1 ? ` · ${nights} noches` : ''}`
      : kind === 'ESTADIA_CORTA'
        ? `⏱️ *ESTADÍA CORTA* · ${durationText(stay.durationMinutes)}`
        : `🕒 *ESTADÍA PERSONALIZADA* · ${durationText(stay.durationMinutes)}`;

  const methods = [...new Set(payments.map((p) => PAYMENT_LABEL[p.method] ?? p.method))];
  const detail = payments.map((p) => `${PAYMENT_LABEL[p.method] ?? p.method} S/ ${money(p.amount)}`).join(' + ');
  const price = Number(stay.priceAgreed);
  let discount = '';
  if (price === 0) discount = '🎁 Cortesía (sin costo)';
  else if (stay.rate && stay.durationMinutes === stay.rate.durationMinutes && price < Number(stay.rate.price)) {
    discount = `🏷️ Descuento: S/ ${money(Number(stay.rate.price) - price)} (tarifa S/ ${money(stay.rate.price)})`;
  }

  const wifiCode = wifi ? (wifi.code || wifi.voucher || '') : '';
  const wifiInfo = wifi
    ? `📶 *WiFi gratuito*\nRed: ${wifi.ssid}\n${wifiCode ? `Código de acceso: ${wifiCode}` : `Contraseña: ${wifi.password}`}`
    : '';
  const guestName = [stay.guest.firstName, stay.guest.lastName].filter(Boolean).join(' ');
  const phone = normalizePhone(stay.guest.phone ?? '');

  return {
    ...base,
    guest_name: guestName,
    guest_first_name: firstName(stay.guest.firstName),
    guest_phone: phone ? `+${phone}` : '—',
    guest_document: `${stay.guest.documentType} ${stay.guest.documentNumber}`,
    guest_count: String(stay.adults + stay.children),
    room_number: stay.room.number,
    room_type: stay.room.roomType?.name ?? '',
    stay_type: stayType,
    stay_type_info: stayTypeInfo,
    checkin_date: dateTimeText(stay.checkInAt),
    checkin_info: `📅 Ingreso: ${dateTimeText(stay.checkInAt)}`,
    checkout_date: dateTimeText(stay.plannedCheckoutAt),
    checkout_readable: readableDateTime(stay.plannedCheckoutAt),
    total_price: money(price),
    amount_info: `💰 Importe: S/ ${money(price)}`,
    payment_method: methods.join(' + '),
    payment_info: methods.length ? `💳 Pago: ${methods.join(' + ')}` : '',
    payments_detail: detail || 'Sin pago registrado',
    wifi_info: wifiInfo,
    wifi_code: wifiCode,
    wifi_ssid: wifi?.ssid ?? '',
    pending_change_info:
      pending > 0 ? `💵 *VUELTO PENDIENTE: S/ ${money(pending)}*\nTienes un vuelto pendiente de entrega. Puedes solicitarlo en recepción.` : '',
    pending_change_amount: pending > 0 ? money(pending) : '',
    room_service_info: ROOM_SERVICE_INFO,
    discount_info: discount,
    folio_code: stay.folioCode ?? '',
  };
}

async function changeVars(changeId: string, userId: string | null | undefined): Promise<Record<string, string> | null> {
  const c = await repo.changeCredit(changeId);
  if (!c) return null;
  const [base, g] = await Promise.all([common(c.branchId, userId), repo.guest(c.guestId)]);
  const name = [g?.firstName, g?.lastName].filter(Boolean).join(' ');
  return { ...base, guest_name: name || 'Huésped', guest_first_name: firstName(g?.firstName) || 'Huésped', room_number: c.room ?? '—', change_amount: money(c.amount) };
}

async function reservationVars(id: string): Promise<Record<string, string> | null> {
  const r = await repo.reservation(id);
  if (!r || r.status !== 'CONFIRMED') return null;
  const [base, rt, g] = await Promise.all([common(r.branchId, null), repo.roomTypeName(r.roomTypeId), repo.guest(r.guestId)]);
  const name = r.contactName || r.guestName || [g?.firstName, g?.lastName].filter(Boolean).join(' ') || 'Huésped';
  const total = Number(r.total ?? 0);
  const paid = Number(r.paid ?? 0);
  return {
    ...base,
    guest_name: name,
    guest_first_name: firstName(name),
    reservation_code: r.code ?? '—',
    checkin_date: dateTimeText(r.expectedCheckInAt),
    checkout_date: r.expectedCheckOutAt ? dateTimeText(r.expectedCheckOutAt) : '—',
    room_type: rt?.name ?? '',
    guest_count: String(r.adults + r.children),
    total_price: money(total),
    paid_amount: money(paid),
    balance_amount: money(r.balance ?? Math.max(0, total - paid)),
  };
}

/** Variables según el origen del mensaje (render diferido). */
async function varsFor(key: EventKey, ref: Record<string, string>, userId: string | null): Promise<Record<string, string> | null> {
  if (ref.renewal) {
    const r = await repo.renewal(ref.renewal);
    if (!r || r.status !== 'ACTIVE') return null;
    const v = await stayVars(r.stayId, userId ?? r.createdByUserId);
    return v && { ...v, renewal_added: durationText(r.addedMinutes, r.mode === 'NIGHTS') };
  }
  if (ref.change) {
    const v = await changeVars(ref.change, userId);
    return v && ref.amt ? { ...v, change_amount: ref.amt } : v;
  }
  if (ref.reservation) return reservationVars(ref.reservation);
  if (ref.stay) {
    const v = await stayVars(ref.stay, userId);
    if (!v) return null;
    if (key === 'CHECKOUT_REMINDER' && ref.due) {
      // Si la salida cambió (renovación) o ya salió, este recordatorio quedó obsoleto.
      const stay = await repo.stay(ref.stay);
      if (!stay || stay.status !== 'OPEN' || stay.plannedCheckoutAt.toISOString() !== ref.due) return null;
    }
    if (key === 'CHECKOUT_CONFIRMED') return v;
    return ref.prev ? { ...v, previous_room: ref.prev } : v;
  }
  return null;
}

interface StayEmit {
  branchId: string;
  stayId: string;
  userId?: string | null;
  delayMs?: number;
  /** Datos extra del origen (p. ej. prev = habitación anterior). */
  extra?: Record<string, string>;
}

export const waEvents = {
  // ───────── Disparadores (llamar después de confirmar la operación) ─────────

  /** Check-in concretado: bienvenida al huésped + nuevo alquiler a la administración. */
  checkIn(i: StayEmit): void {
    const e = { ...i, delayMs: CHECKIN_RENDER_DELAY_MS };
    void this.emitStay('CHECKIN_WELCOME', e);
    void this.emitStay('NEW_RENTAL', e);
  },

  /**
   * Recepción terminó el check-in (cobro y vuelto registrados): envía YA la bienvenida y el aviso de
   * nuevo alquiler en vez de esperar el respaldo de 60 s. Nunca lanza.
   */
  flushCheckIn(stayId: string): void {
    const run = async (retry: boolean): Promise<void> => {
      const msgs = await waRepository.findDeferredForStay(stayId, ['CHECKIN_WELCOME', 'NEW_RENTAL']);
      // El registro del mensaje corre en paralelo al check-in: si aún no aparece, un reintento breve.
      if (!msgs.length && retry) return void setTimeout(() => void run(false).catch(() => undefined), 3000);
      for (const m of msgs) await waMessagingService.dispatch(m.id);
    };
    void run(true).catch((err) => logger.warn({ err, stayId }, 'wa/events: envío inmediato del check-in falló'));
  },

  renewal(i: { branchId: string; stayId: string; renewalId: string; userId?: string | null }): void {
    const ref = `renewal:${i.renewalId}`;
    void this.emitGuest('RENEWAL_CONFIRMED', i.branchId, i.stayId, ref, i.userId, RENEWAL_RENDER_DELAY_MS);
    void this.emitInternal('RENEWAL_NOTICE', i.branchId, ref, i.userId, RENEWAL_RENDER_DELAY_MS, { stayId: i.stayId });
  },

  roomChange(i: { branchId: string; stayId: string; previousRoom: string; userId?: string | null }): void {
    const extra = { prev: i.previousRoom };
    void this.emitStay('ROOM_CHANGE', { ...i, extra });
    void this.emitStay('ROOM_CHANGE_NOTICE', { ...i, extra });
  },

  checkOut(i: StayEmit): void {
    void this.emitStay('CHECKOUT_CONFIRMED', i);
  },

  changePending(i: { branchId: string; changeId: string; stayId: string; userId?: string | null }): void {
    void this.emitInternal('CHANGE_PENDING_NOTICE', i.branchId, `change:${i.changeId}`, i.userId, 0, { stayId: i.stayId });
  },

  changeDelivered(i: { branchId: string; changeId: string; stayId: string; amount: number; userId?: string | null }): void {
    void this.emitGuest('CHANGE_DELIVERED', i.branchId, i.stayId, `change:${i.changeId}|amt:${money(i.amount)}`, i.userId, 0);
  },

  reservationConfirmed(i: { branchId: string; reservationId: string; phone: string | null; name?: string | null; guestId?: string | null; userId?: string | null }): void {
    void (async () => {
      const cfg = await waEventsConfig.get(i.branchId);
      if (!this.guestEnabled(cfg, 'RESERVATION_CONFIRMED')) return;
      const to = normalizePhone(i.phone ?? '');
      if (!to) return;
      await waMessagingService.enqueue(
        {
          branchId: i.branchId,
          to,
          body: null,
          origin: 'AUTO',
          eventKey: 'RESERVATION_CONFIRMED',
          sourceRef: `reservation:${i.reservationId}`,
          idempotencyKey: `EV:RESERVATION_CONFIRMED:${i.reservationId}`,
          instanceId: cfg.defaultInstanceId,
          userId: i.userId ?? null,
          contactName: i.name ?? null,
          guestId: i.guestId ?? null,
        },
        { deferRenderMs: 0 },
      );
    })().catch((err) => logger.warn({ err }, 'wa/events: reserva no notificada'));
  },

  /**
   * Notificación interna con datos ya conocidos (solicitudes, bajas, fallas, mantenimiento).
   * `vars` no necesita hotel_name/date/staff_name: se completan solos.
   */
  notify(key: InternalEventKey, i: { branchId: string; sourceRef: string; userId?: string | null; vars: Record<string, string> }): void {
    void (async () => {
      const cfg = await waEventsConfig.get(i.branchId);
      const ev = cfg.internal[key];
      const recipients = internalRecipients(cfg, key);
      if (!ev?.enabled || !recipients.length) return;
      const vars = { ...(await common(i.branchId, i.userId)), ...i.vars };
      const body = renderEventTemplate(ev.template, vars);
      for (const r of recipients) {
        await waMessagingService
          .enqueue({
            branchId: i.branchId,
            to: r.phone,
            body,
            origin: 'NOTIFICATION',
            eventKey: key,
            sourceRef: i.sourceRef,
            idempotencyKey: `EV:${key}:${i.sourceRef}:${r.phone}`,
            instanceId: ev.instanceId ?? cfg.defaultInstanceId,
            userId: i.userId ?? null,
          })
          .catch((err) => logger.warn({ err, key }, 'wa/events: notificación no registrada'));
      }
    })().catch((err) => logger.warn({ err, key }, 'wa/events: notificación no enviada'));
  },

  /** Falla reportada (una notificación por falla; idempotente por mantenimiento). */
  faultReported(m: { id: string; branchId: string; title: string; faultLabel: string | null; category: string | null; categoryLabel: string | null; severity: string; description: string | null; status: string }, roomNumber: string | null, userId?: string | null): void {
    const SEV: Record<string, string> = { LEVE: 'Leve', INTERMEDIA: 'Intermedia', CRITICA: 'CRÍTICA' };
    const ST: Record<string, string> = { OPEN: 'Abierta', IN_PROGRESS: 'En proceso', DONE: 'Resuelta', CANCELLED: 'Anulada' };
    this.notify('FAULT_REPORTED', {
      branchId: m.branchId,
      sourceRef: `fault:${m.id}`,
      userId,
      vars: {
        room_number: roomNumber ?? '—',
        fault: m.faultLabel ?? m.title,
        category: m.categoryLabel ?? m.category ?? 'General',
        severity: SEV[m.severity] ?? m.severity,
        status: ST[m.status] ?? m.status,
        observation: m.description ? `📝 ${m.description}` : '',
      },
    });
  },

  /** La habitación quedó efectivamente bloqueada / en mantenimiento (distinto de reportar una falla). */
  roomMaintenance(i: { branchId: string; roomNumber: string; reason: string; ref: string; userId?: string | null }): void {
    this.notify('ROOM_MAINTENANCE', { branchId: i.branchId, sourceRef: `maint:${i.ref}`, userId: i.userId, vars: { room_number: i.roomNumber, reason: i.reason } });
  },

  // ───────── Internos ─────────

  guestEnabled(cfg: EventsConfig, key: GuestEventKey): boolean {
    return cfg.autoSend && !!cfg.guest[key]?.enabled && !eventDef(key)?.comingSoon;
  },

  async emitStay(key: EventKey, i: StayEmit): Promise<void> {
    const extra = Object.entries(i.extra ?? {}).map(([k, v]) => `|${k}:${v}`).join('');
    const ref = `stay:${i.stayId}${extra}`;
    const def = eventDef(key);
    if (!def) return;
    if (def.audience === 'GUEST') await this.emitGuest(key as GuestEventKey, i.branchId, i.stayId, ref, i.userId, i.delayMs ?? 0);
    else await this.emitInternal(key as InternalEventKey, i.branchId, ref, i.userId, i.delayMs ?? 0, { stayId: i.stayId });
  },

  async emitGuest(key: GuestEventKey, branchId: string, stayId: string, ref: string, userId: string | null | undefined, delayMs: number, idemSuffix = ''): Promise<void> {
    try {
      const cfg = await waEventsConfig.get(branchId);
      if (!this.guestEnabled(cfg, key)) return;
      const stay = await repo.stay(stayId);
      // Destino ÚNICO: el teléfono del huésped; si no lo registró, la identidad de WhatsApp vinculada
      // (confirmada) a su ficha — número o LID. Nunca a una identidad no vinculada.
      const to = normalizePhone(stay?.guest.phone ?? '') ?? (stay ? await waRepository.linkedAddressForGuest(branchId, stay.guest.id) : null);
      if (!stay || !to) return; // sin teléfono ni WhatsApp vinculado: no hay a quién escribir
      await waMessagingService.enqueue(
        {
          branchId,
          to,
          body: null,
          origin: 'AUTO',
          eventKey: key,
          sourceRef: ref,
          idempotencyKey: `EV:${key}:${ref}${idemSuffix}`,
          instanceId: cfg.defaultInstanceId,
          userId: userId ?? null,
          roomId: stay.roomId,
          stayId: stay.id,
          contactName: [stay.guest.firstName, stay.guest.lastName].filter(Boolean).join(' '),
          guestId: stay.guest.id,
        },
        { deferRenderMs: delayMs },
      );
    } catch (err) {
      logger.warn({ err, key }, 'wa/events: mensaje al huésped no registrado');
    }
  },

  async emitInternal(key: InternalEventKey, branchId: string, ref: string, userId: string | null | undefined, delayMs: number, link: { stayId?: string } = {}): Promise<void> {
    try {
      const cfg = await waEventsConfig.get(branchId);
      const ev = cfg.internal[key];
      const recipients = internalRecipients(cfg, key);
      if (!ev?.enabled || !recipients.length) return;
      for (const r of recipients) {
        await waMessagingService.enqueue(
          {
            branchId,
            to: r.phone,
            body: null,
            origin: 'NOTIFICATION',
            eventKey: key,
            sourceRef: ref,
            idempotencyKey: `EV:${key}:${ref}:${r.phone}`,
            instanceId: ev.instanceId ?? cfg.defaultInstanceId,
            userId: userId ?? null,
            stayId: link.stayId ?? null,
          },
          { deferRenderMs: delayMs },
        );
      }
    } catch (err) {
      logger.warn({ err, key }, 'wa/events: notificación interna no registrada');
    }
  },

  /**
   * Arma el texto de un mensaje diferido justo antes de enviarlo.
   * Devuelve null (→ CANCELADO) si el evento se apagó, el destinatario se quitó o el origen ya no aplica.
   */
  async renderDeferred(msg: WaMessage): Promise<{ body: string } | { cancel: string }> {
    const key = msg.eventKey as EventKey;
    const def = eventDef(key);
    if (!def) return { cancel: 'Evento desconocido.' };
    const cfg = await waEventsConfig.get(msg.branchId);
    let template: string;
    let options: Partial<Record<WelcomeOption, boolean>> = {};
    // Fidelización: eventos preparados sin disparador; nunca se envían aunque estén activos.
    if (def.comingSoon) return { cancel: 'Evento de fidelización aún no conectado: no se envía.' };
    if (def.audience === 'GUEST') {
      if (!this.guestEnabled(cfg, key as GuestEventKey)) return { cancel: 'El mensaje automático se desactivó antes del envío.' };
      // Las líneas con variables de fidelización se omiten hasta que el programa esté conectado.
      template = stripLoyaltyLines(cfg.guest[key].template);
      options = cfg.guest[key].options ?? {};
    } else {
      const ev = cfg.internal[key];
      if (!ev?.enabled) return { cancel: 'La notificación se desactivó antes del envío.' };
      if (!internalRecipients(cfg, key).some((r) => r.phone === msg.toPhone)) return { cancel: 'El destinatario ya no está autorizado.' };
      template = ev.template;
    }
    const vars = await varsFor(key, parseRef(msg.sourceRef), msg.sentByUserId);
    if (!vars) return { cancel: 'La operación de origen ya no está vigente (anulada o modificada).' };
    const body = renderEventTemplate(template, key === 'CHECKIN_WELCOME' ? applyOptions(vars, options) : vars);
    return body ? { body } : { cancel: 'El mensaje quedó vacío.' };
  },

  // ───────── Configuración: vista previa y prueba ─────────

  preview(key: EventKey, template: string, options: Partial<Record<WelcomeOption, boolean>> = {}): string {
    const def = eventDef(key);
    if (!def) return '';
    return renderEventTemplate(template, key === 'CHECKIN_WELCOME' ? applyOptions(def.sample, options) : def.sample);
  },

  /** Recordatorio de salida: una pasada (la llama el scheduler cada minuto). */
  async scanCheckoutReminders(): Promise<void> {
    const now = new Date();
    for (const s of await repo.branchesWithEventsConfig()) {
      if (!s.branchId) continue;
      const branchId = s.branchId;
      let cfg: EventsConfig;
      try {
        cfg = await waEventsConfig.get(branchId);
      } catch {
        continue;
      }
      if (!this.guestEnabled(cfg, 'CHECKOUT_REMINDER')) continue;
      const minutes = cfg.guest.CHECKOUT_REMINDER.minutesBefore ?? 30;
      const stays = await repo.staysCheckingOutBetween(branchId, now, new Date(now.getTime() + minutes * 60_000));
      for (const st of stays) {
        const due = st.plannedCheckoutAt.toISOString();
        // Una salida (y cada salida nueva tras renovar) recibe un solo recordatorio.
        await this.emitGuest('CHECKOUT_REMINDER', branchId, st.id, `stay:${st.id}|due:${due}`, null, 0);
      }
    }
  },
};
