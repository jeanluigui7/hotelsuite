/**
 * BANDEJA DE CONVERSACIONES (atención bidireccional con huéspedes y clientes potenciales).
 *
 * - Una conversación por contacto (número) y sucursal: un cambio de habitación o una nueva estadía
 *   del mismo número NO crea otra conversación; la estadía ACTUAL se calcula al vuelo cruzando el
 *   número con las estadías abiertas (nunca se muestra una habitación anterior como actual).
 * - El contador de no leídos solo cuenta ENTRANTES no vistos en el PMS (lo mantiene el webhook).
 * - Los envíos manuales usan el servicio central de mensajería (historial, idempotencia, proveedor).
 */
import type { WaConversation, WaContact, WaMessage } from '@prisma/client';
import type { RequestScope } from '../../../shared/context';
import { NotFoundError, ValidationError } from '../../../shared/errors';
import { requireActiveBranch } from '../../../shared/scope';
import { recordActivity } from '../../activity-log/activity.emitter';
import { normalizePhone, formatPhone } from '../wa-phone';
import { waMessagingService } from '../wa-messaging.service';
import { waRepository } from '../wa.repository';
import { providerFor, type MessageType } from '../providers';
import { waConversationsRepository as repo } from './wa-conversations.repository';
import type { ListConversationsDto, SendConversationDto } from './wa-conversations.schema';

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME: Record<string, MessageType> = {
  'image/jpeg': 'IMAGE',
  'image/png': 'IMAGE',
  'image/webp': 'IMAGE',
  'application/pdf': 'DOCUMENT',
};

type OpenStay = Awaited<ReturnType<typeof repo.openStays>>[number];

export interface StayInfo {
  stayId: string;
  roomId: string;
  roomNumber: string;
  guestName: string;
  stayType: string;
  checkInAt: Date;
  checkoutAt: Date;
}

function guestFullName(g: { firstName: string; lastName: string | null } | null | undefined): string {
  return [g?.firstName, g?.lastName].filter(Boolean).join(' ').trim();
}

function stayTypeOf(s: OpenStay): string {
  if (!s.rateId) return 'Estadía personalizada';
  const overnight = s.rate ? s.rate.pernocta || /hotelero|pernocta/i.test(s.rate.label) || s.rate.durationMinutes >= 1440 : false;
  return overnight ? 'Pernoctación' : 'Estadía corta';
}

function stayInfo(s: OpenStay): StayInfo {
  return {
    stayId: s.id,
    roomId: s.room.id,
    roomNumber: s.room.number,
    guestName: guestFullName(s.guest),
    stayType: stayTypeOf(s),
    checkInAt: s.checkInAt,
    checkoutAt: s.plannedCheckoutAt,
  };
}

/** Índice número → estadías abiertas del titular (un número puede tener 2 habitaciones). */
async function staysByPhone(branchId: string): Promise<Map<string, OpenStay[]>> {
  const map = new Map<string, OpenStay[]>();
  for (const s of await repo.openStays(branchId)) {
    const p = normalizePhone(s.guest.phone ?? '');
    if (!p) continue;
    map.set(p, [...(map.get(p) ?? []), s]);
  }
  return map;
}

async function reservationsByPhone(branchId: string): Promise<Map<string, { code: string | null; expectedCheckInAt: Date }>> {
  const from = new Date(Date.now() - 24 * 3600_000);
  const map = new Map<string, { code: string | null; expectedCheckInAt: Date }>();
  for (const r of await repo.activeReservations(branchId, from)) {
    for (const raw of [r.contactPhone, r.phone, r.contactPhoneAlt]) {
      const p = normalizePhone(raw ?? '');
      if (p && !map.has(p)) map.set(p, { code: r.code, expectedCheckInAt: r.expectedCheckInAt });
    }
  }
  return map;
}

type ConvWithContact = WaConversation & { contact: WaContact };

function convDto(
  c: ConvWithContact,
  stays: OpenStay[] | undefined,
  reservation: { code: string | null; expectedCheckInAt: Date } | undefined,
  guest: { firstName: string; lastName: string | null; documentType: string; documentNumber: string } | undefined,
) {
  const current = stays?.[0];
  return {
    id: c.id,
    phone: c.contact.phone,
    phoneDisplay: formatPhone(c.contact.phone),
    name: (current ? guestFullName(current.guest) : '') || guestFullName(guest) || c.contact.name || '',
    guestId: current?.guest.id ?? c.contact.guestId ?? null,
    document: current ? `${current.guest.documentType} ${current.guest.documentNumber}` : guest ? `${guest.documentType} ${guest.documentNumber}` : null,
    status: c.status,
    unreadCount: c.unreadCount,
    lastMessageAt: c.lastMessageAt,
    lastMessagePreview: c.lastMessagePreview,
    lastDirection: c.lastDirection,
    stays: (stays ?? []).map(stayInfo),
    reservation: reservation ?? null,
  };
}

type MessageRow = Awaited<ReturnType<typeof repo.messagesPage>>[number];

async function messageDtos(rows: MessageRow[]) {
  const ids = [...new Set(rows.map((r) => r.sentByUserId).filter((x): x is string => !!x))];
  const names = new Map((await repo.userNames(ids)).map((u) => [u.id, u.name]));
  return rows.map((m) => ({
    ...m,
    hasMedia: m.type === 'IMAGE' || m.type === 'DOCUMENT' || m.type === 'AUDIO',
    sentByName: m.sentByUserId ? (names.get(m.sentByUserId) ?? null) : null,
  }));
}

function stripDataUrl(data: string): string {
  const i = data.indexOf('base64,');
  return i >= 0 ? data.slice(i + 7) : data;
}

export const waConversationsService = {
  async list(scope: RequestScope, dto: ListConversationsDto) {
    const branchId = requireActiveBranch(scope);
    const where =
      dto.filter === 'archived'
        ? { status: 'ARCHIVED' }
        : dto.filter === 'pending'
          ? { status: 'PENDING' }
          : dto.filter === 'unread'
            ? { status: { not: 'ARCHIVED' }, unreadCount: { gt: 0 } }
            : { status: { not: 'ARCHIVED' } };
    const [convs, stays, reservations] = await Promise.all([
      repo.listConversations(branchId, where, 1000),
      staysByPhone(branchId),
      reservationsByPhone(branchId),
    ]);
    const guests = new Map(
      (await repo.guestsByIds([...new Set(convs.map((c) => c.contact.guestId).filter((x): x is string => !!x))])).map((g) => [g.id, g]),
    );
    let items = convs.map((c) =>
      convDto(c, stays.get(c.contact.phone), reservations.get(c.contact.phone), c.contact.guestId ? guests.get(c.contact.guestId) : undefined),
    );
    if (dto.filter === 'staying') items = items.filter((i) => i.stays.length);
    else if (dto.filter === 'nostay') items = items.filter((i) => !i.stays.length);
    else if (dto.filter === 'reservations') items = items.filter((i) => i.reservation);

    const q = (dto.q ?? '').trim().toLowerCase();
    if (q) {
      const digits = q.replace(/\D/g, '');
      items = items.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          (digits.length >= 3 && i.phone.includes(digits)) ||
          i.stays.some((s) => s.roomNumber.toLowerCase() === q) ||
          (i.document ?? '').toLowerCase().includes(q),
      );
    }
    const total = items.length;
    const start = (dto.page - 1) * dto.pageSize;
    return { items: items.slice(start, start + dto.pageSize), meta: { total, page: dto.page, pageSize: dto.pageSize } };
  },

  /** Contadores de no leídos: total de la sucursal y por estadía abierta (para las cards). */
  async unreadSummary(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [convs, stays] = await Promise.all([repo.unreadConversations(branchId), staysByPhone(branchId)]);
    const byStay: Record<string, number> = {};
    let total = 0;
    for (const c of convs) {
      total += c.unreadCount;
      for (const s of stays.get(c.contact.phone) ?? []) byStay[s.id] = c.unreadCount;
    }
    return { total, conversations: convs.length, byStay };
  },

  /** Abre la conversación de un número (sin crearla: se crea con el primer mensaje). */
  async resolve(scope: RequestScope, phoneRaw: string, countryCode?: string) {
    const branchId = requireActiveBranch(scope);
    const phone = normalizePhone(phoneRaw, countryCode);
    if (!phone) throw new ValidationError('El número de WhatsApp no es válido.');
    const contact = await repo.findContactByPhone(branchId, phone);
    const conv = contact?.conversations[0];
    if (conv) return this.get(scope, conv.id);
    const stays = (await staysByPhone(branchId)).get(phone);
    const reservation = (await reservationsByPhone(branchId)).get(phone);
    return {
      id: null,
      phone,
      phoneDisplay: formatPhone(phone),
      name: (stays?.[0] ? guestFullName(stays[0].guest) : '') || contact?.name || '',
      guestId: stays?.[0]?.guest.id ?? contact?.guestId ?? null,
      document: stays?.[0] ? `${stays[0].guest.documentType} ${stays[0].guest.documentNumber}` : null,
      status: 'OPEN',
      unreadCount: 0,
      lastMessageAt: null,
      lastMessagePreview: null,
      lastDirection: null,
      stays: (stays ?? []).map(stayInfo),
      reservation: reservation ?? null,
    };
  },

  async owned(scope: RequestScope, id: string): Promise<ConvWithContact> {
    const c = await repo.findConversation(id);
    if (!c || c.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Conversación no encontrada');
    return c;
  },

  async get(scope: RequestScope, id: string) {
    const c = await this.owned(scope, id);
    const branchId = c.branchId;
    const [stays, reservations, guests] = await Promise.all([
      staysByPhone(branchId),
      reservationsByPhone(branchId),
      repo.guestsByIds(c.contact.guestId ? [c.contact.guestId] : []),
    ]);
    return convDto(c, stays.get(c.contact.phone), reservations.get(c.contact.phone), guests[0]);
  },

  async messages(scope: RequestScope, id: string, before: Date | null, take: number) {
    await this.owned(scope, id);
    const rows = await repo.messagesPage(id, before, take + 1);
    const hasMore = rows.length > take;
    return { items: await messageDtos(rows.slice(0, take).reverse()), hasMore };
  },

  async messagesSince(scope: RequestScope, id: string, since: Date) {
    await this.owned(scope, id);
    return messageDtos(await repo.messagesSince(id, since));
  },

  async markRead(scope: RequestScope, id: string) {
    const c = await this.owned(scope, id);
    if (c.unreadCount > 0) await repo.markRead(id, scope.userId);
    return { ok: true };
  },

  async setStatus(scope: RequestScope, id: string, status: 'OPEN' | 'PENDING' | 'ATTENDED' | 'ARCHIVED') {
    const c = await this.owned(scope, id);
    await repo.updateConversation(id, { status });
    const LABEL = { OPEN: 'reabrió', PENDING: 'marcó como pendiente', ATTENDED: 'marcó como atendida', ARCHIVED: 'archivó' };
    void recordActivity(scope, {
      activity: 'WA_CONVERSATION_STATUS',
      area: 'WHATSAPP',
      detail: `${LABEL[status]} la conversación con ${formatPhone(c.contact.phone)}.`,
      entityId: id,
    });
    return this.get(scope, id);
  },

  /** Envío manual desde el chat (texto o adjunto). Espera el resultado para informarlo en el momento. */
  async send(scope: RequestScope, dto: SendConversationDto) {
    const branchId = requireActiveBranch(scope);
    let phone: string | null;
    if (dto.conversationId) phone = (await this.owned(scope, dto.conversationId)).contact.phone;
    else phone = normalizePhone(dto.phone ?? '', dto.countryCode);
    if (!phone) throw new ValidationError('El número de WhatsApp no es válido.');

    let type: MessageType = 'TEXT';
    let media: { mime: string; name: string | null; data: Buffer } | null = null;
    if (dto.attachment) {
      const t = ALLOWED_MIME[dto.attachment.mime];
      if (!t) throw new ValidationError('Solo se pueden adjuntar imágenes (JPG, PNG, WEBP) o PDF.');
      const data = Buffer.from(stripDataUrl(dto.attachment.data), 'base64');
      if (!data.length) throw new ValidationError('El archivo está vacío.');
      if (data.length > MAX_MEDIA_BYTES) throw new ValidationError('El archivo supera el máximo de 5 MB.');
      type = t;
      media = { mime: dto.attachment.mime, name: dto.attachment.name?.slice(0, 180) || null, data };
    } else if (!(dto.body ?? '').trim()) {
      throw new ValidationError('Escribe un mensaje.');
    }

    // Referencia a la estadía ACTUAL del número (para el historial de la estadía).
    const stay = (await staysByPhone(branchId)).get(phone)?.[0];
    const msg: WaMessage = await waMessagingService.enqueue(
      {
        branchId,
        to: phone,
        body: (dto.body ?? '').trim() || null,
        type,
        media,
        origin: 'MANUAL',
        userId: scope.userId,
        roomId: stay?.room.id ?? null,
        stayId: stay?.id ?? null,
        contactName: dto.name?.trim() || (stay ? guestFullName(stay.guest) : null),
        guestId: dto.guestId ?? stay?.guest.id ?? null,
      },
      { waitForDispatch: true },
    );
    const row = await repo.messageRow(msg.id);
    const [dtoMsg] = await messageDtos(row ? [row] : []);
    return { conversationId: msg.conversationId, message: dtoMsg ?? null };
  },

  /** Archivo de un mensaje: guardado en WaMedia o descargado del proveedor (y guardado como copia). */
  async media(scope: RequestScope, messageId: string): Promise<{ mime: string; name: string | null; data: Buffer }> {
    const msg = await repo.findMessage(messageId);
    if (!msg || msg.branchId !== requireActiveBranch(scope) || !msg.conversationId) throw new NotFoundError('Archivo no encontrado');
    const stored = await waRepository.findMediaByMessage(msg.id);
    if (stored) return { mime: stored.mime, name: stored.name, data: Buffer.from(stored.data) };
    if (msg.direction !== 'IN' || !msg.externalId || !msg.instanceId) throw new NotFoundError('El archivo ya no está disponible.');
    const instance = await repo.findInstance(msg.instanceId);
    const provider = instance ? providerFor(instance.provider) : null;
    if (!instance || !provider?.fetchMedia) throw new NotFoundError('El archivo no se puede descargar con este proveedor.');
    let fetched: { base64: string; mime: string | null; name: string | null };
    try {
      fetched = await provider.fetchMedia(instance, msg.externalId);
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'No se pudo descargar el archivo.');
    }
    const data = Buffer.from(stripDataUrl(fetched.base64), 'base64');
    const mime = (fetched.mime ?? msg.mediaMime ?? 'application/octet-stream').split(';')[0];
    const name = msg.mediaName ?? fetched.name ?? null;
    if (data.length <= MAX_MEDIA_BYTES) {
      await waRepository.createMedia({ branchId: msg.branchId, messageId: msg.id, mime, name, data }).catch(() => undefined);
    }
    return { mime, name, data };
  },
};
