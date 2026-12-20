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
import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors';
import { requireActiveBranch } from '../../../shared/scope';
import { recordActivity } from '../../activity-log/activity.emitter';
import { normalizePhone, formatPhone, isLidAddress } from '../wa-phone';
import { waWebhookService } from '../wa-webhook.service';
import { mediaOf, waMessagingService } from '../wa-messaging.service';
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

type ActiveReservation = Awaited<ReturnType<typeof repo.activeReservations>>[number];
type ReservationInfo = { code: string | null; expectedCheckInAt: Date };

/**
 * CONTEXTO de la sucursal para clasificar conversaciones: estadías abiertas y reservas vigentes,
 * indexadas por TELÉFONO normalizado y por HUÉSPED. Una conversación pertenece a «Conversaciones»
 * si su número o el huésped vinculado a su identidad de WhatsApp tiene estadía activa o reserva
 * vigente; si no, a «Sin estadía activa». La habitación nunca se guarda en el contacto.
 */
interface BranchContext {
  staysByPhone: Map<string, OpenStay[]>;
  staysByGuest: Map<string, OpenStay[]>;
  resByPhone: Map<string, ReservationInfo>;
  resByGuest: Map<string, ReservationInfo>;
}

function push<T>(map: Map<string, T[]>, key: string, v: T): void {
  map.set(key, [...(map.get(key) ?? []), v]);
}

async function loadContext(branchId: string): Promise<BranchContext> {
  const [stays, reservations] = await Promise.all([repo.openStays(branchId), repo.activeReservations(branchId, new Date(Date.now() - 24 * 3600_000))]);
  const ctx: BranchContext = { staysByPhone: new Map(), staysByGuest: new Map(), resByPhone: new Map(), resByGuest: new Map() };
  for (const s of stays) {
    const p = normalizePhone(s.guest.phone ?? '');
    if (p) push(ctx.staysByPhone, p, s);
    push(ctx.staysByGuest, s.guest.id, s);
  }
  for (const r of reservations as ActiveReservation[]) {
    const info = { code: r.code, expectedCheckInAt: r.expectedCheckInAt };
    for (const raw of [r.contactPhone, r.phone, r.contactPhoneAlt]) {
      const p = normalizePhone(raw ?? '');
      if (p && !ctx.resByPhone.has(p)) ctx.resByPhone.set(p, info);
    }
    if (r.guestId && !ctx.resByGuest.has(r.guestId)) ctx.resByGuest.set(r.guestId, info);
  }
  return ctx;
}

/** Estadías activas de una identidad de WhatsApp: por su número y por el huésped vinculado (sin repetir). */
function staysOf(ctx: BranchContext, contact: Pick<WaContact, 'phone' | 'guestId'>): OpenStay[] {
  const out = new Map<string, OpenStay>();
  for (const s of ctx.staysByPhone.get(contact.phone) ?? []) out.set(s.id, s);
  if (contact.guestId) for (const s of ctx.staysByGuest.get(contact.guestId) ?? []) out.set(s.id, s);
  return [...out.values()].sort((a, b) => a.room.number.localeCompare(b.room.number, 'es', { numeric: true }));
}

function reservationOf(ctx: BranchContext, contact: Pick<WaContact, 'phone' | 'guestId'>): ReservationInfo | null {
  return ctx.resByPhone.get(contact.phone) ?? (contact.guestId ? ctx.resByGuest.get(contact.guestId) : undefined) ?? null;
}

type ConvWithContact = WaConversation & { contact: WaContact };
type GuestLite = { id: string; firstName: string; lastName: string | null; documentType: string; documentNumber: string; phone: string | null };

/**
 * Vista de una conversación. Nombre visible = nombre de WhatsApp → nombre del huésped → nombre del
 * PMS → teléfono, con PREFIJO de habitación(es) activa(s) «108 | Carlos» o de reserva sin habitación
 * «Reserva R-12 | Carlos». El prefijo es solo visual: no altera ningún nombre guardado.
 */
function convDto(c: ConvWithContact, ctx: BranchContext, linked: GuestLite | undefined) {
  const stays = staysOf(ctx, c.contact);
  const reservation = stays.length ? null : reservationOf(ctx, c.contact);
  const current = stays[0];
  const legalName = (current ? guestFullName(current.guest) : '') || guestFullName(linked) || '';
  const baseName = c.contact.pushName || legalName || c.contact.name || formatPhone(c.contact.phone);
  const prefix = stays.length ? stays.map((s) => s.room.number).join(', ') : reservation ? `Reserva ${reservation.code ?? ''}`.trim() : null;
  const doc = current ? current.guest : linked;
  return {
    id: c.id,
    phone: c.contact.phone,
    phoneDisplay: formatPhone(c.contact.phone),
    lidOnly: isLidAddress(c.contact.phone),
    hasLid: !!c.contact.lid,
    /** Nombre con que se trata en la bandeja (sin prefijo). */
    name: baseName,
    /** Prefijo de habitación/reserva, o null. */
    prefix,
    displayName: prefix ? `${prefix} | ${baseName}` : baseName,
    waName: c.contact.pushName ?? null,
    /** Nombre legal del huésped, solo si difiere del visible. */
    legalName: legalName && legalName !== baseName ? legalName : null,
    guestId: current?.guest.id ?? c.contact.guestId ?? null,
    link: c.contact.guestId
      ? { guestId: c.contact.guestId, guestName: guestFullName(linked) || null, source: c.contact.linkSource, linkedAt: c.contact.linkedAt }
      : null,
    document: doc ? `${doc.documentType} ${doc.documentNumber}` : null,
    scope: stays.length || reservation ? ('active' as const) : ('inactive' as const),
    status: c.status,
    unreadCount: c.unreadCount,
    lastMessageAt: c.lastMessageAt,
    lastMessagePreview: c.lastMessagePreview,
    lastDirection: c.lastDirection,
    stays: stays.map(stayInfo),
    reservation,
  };
}

async function linkedGuests(convs: ConvWithContact[]): Promise<Map<string, GuestLite>> {
  const ids = [...new Set(convs.map((c) => c.contact.guestId).filter((x): x is string => !!x))];
  return new Map((await repo.guestsByIds(ids)).map((g) => [g.id, g]));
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
  /**
   * Bandeja. `scope`: active = «Conversaciones» (estadía activa o reserva vigente), inactive = «Sin
   * estadía activa» (desconocidos, LID sin vincular, huéspedes sin estadía, personal, proveedores).
   */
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
    const [convs, ctx] = await Promise.all([repo.listConversations(branchId, where, 1000), loadContext(branchId)]);
    const guests = await linkedGuests(convs);
    let items = convs.map((c) => convDto(c, ctx, c.contact.guestId ? guests.get(c.contact.guestId) : undefined));
    if (dto.scope !== 'all') items = items.filter((i) => i.scope === dto.scope);
    if (dto.filter === 'staying') items = items.filter((i) => i.stays.length);
    else if (dto.filter === 'reservations') items = items.filter((i) => i.reservation);
    else if (dto.filter === 'lid') items = items.filter((i) => i.lidOnly && !i.link);

    const q = (dto.q ?? '').trim().toLowerCase();
    if (q) {
      const digits = q.replace(/\D/g, '');
      items = items.filter(
        (i) =>
          i.displayName.toLowerCase().includes(q) ||
          (i.legalName ?? '').toLowerCase().includes(q) ||
          (i.waName ?? '').toLowerCase().includes(q) ||
          (digits.length >= 3 && !i.lidOnly && i.phone.includes(digits)) ||
          i.stays.some((s) => s.roomNumber.toLowerCase() === q || s.guestName.toLowerCase().includes(q)) ||
          (i.document ?? '').toLowerCase().includes(q),
      );
    }
    const total = items.length;
    const start = (dto.page - 1) * dto.pageSize;
    return { items: items.slice(start, start + dto.pageSize), meta: { total, page: dto.page, pageSize: dto.pageSize } };
  },

  /**
   * Contadores de no leídos (ícono superior, menú, submenús, cards) y mensajes recientes del panel.
   * total = active + inactive. byStay = no leídos por estadía (card de habitación).
   */
  async unreadSummary(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [convs, ctx, recentRows] = await Promise.all([repo.unreadConversations(branchId), loadContext(branchId), repo.recentInbound(branchId, 8)]);
    const byStay: Record<string, number> = {};
    /** Conversación con no leídos de cada estadía: la card abre ESA (puede ser la del LID vinculado). */
    const convByStay: Record<string, string> = {};
    let total = 0;
    let active = 0;
    for (const c of convs) {
      total += c.unreadCount;
      const stays = staysOf(ctx, c.contact);
      if (stays.length || reservationOf(ctx, c.contact)) active += c.unreadCount;
      for (const s of stays) {
        byStay[s.id] = (byStay[s.id] ?? 0) + c.unreadCount;
        convByStay[s.id] ??= c.id;
      }
    }
    const guests = await linkedGuests(recentRows);
    const recent = recentRows.map((c) => {
      const d = convDto(c, ctx, c.contact.guestId ? guests.get(c.contact.guestId) : undefined);
      return { id: d.id, displayName: d.displayName, prefix: d.prefix, name: d.name, scope: d.scope, unreadCount: d.unreadCount, preview: d.lastMessagePreview, at: d.lastMessageAt };
    });
    return { total, active, inactive: total - active, conversations: convs.length, byStay, convByStay, recent };
  },

  /** Abre la conversación de un número (sin crearla: se crea con el primer mensaje). */
  async resolve(scope: RequestScope, phoneRaw: string, countryCode?: string) {
    const branchId = requireActiveBranch(scope);
    const phone = normalizePhone(phoneRaw, countryCode);
    if (!phone) throw new ValidationError('El número de WhatsApp no es válido.');
    const contact = await repo.findContactByPhone(branchId, phone);
    const conv = contact?.conversations[0];
    if (conv) return this.get(scope, conv.id);
    // Todavía sin mensajes: vista provisional sobre un contacto "virtual" del número.
    const ctx = await loadContext(branchId);
    const now = new Date();
    const virtual = {
      id: null as unknown as string, branchId, contactId: '', instanceId: null, status: 'OPEN', unreadCount: 0,
      lastMessageAt: null, lastMessagePreview: null, lastDirection: null, createdAt: now, updatedAt: now,
      contact: contact ?? { id: '', branchId, phone, name: null, guestId: null, lid: null, pushName: null, linkSource: null, linkedAt: null, linkedByUserId: null, createdAt: now, updatedAt: now },
    } as ConvWithContact;
    const guests = await linkedGuests([virtual]);
    return { ...convDto(virtual, ctx, virtual.contact.guestId ? guests.get(virtual.contact.guestId) : undefined), id: null };
  },

  async owned(scope: RequestScope, id: string): Promise<ConvWithContact> {
    const c = await repo.findConversation(id);
    if (!c || c.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Conversación no encontrada');
    return c;
  },

  /**
   * Contexto de un chat para plantillas y atajos: estadías activas (número o huésped vinculado),
   * reserva vigente y nombre con que se saluda. La estadía se consulta en el momento (datos vigentes).
   */
  async chatContext(scope: RequestScope, id: string) {
    const c = await this.owned(scope, id);
    const ctx = await loadContext(c.branchId);
    const stays = staysOf(ctx, c.contact);
    const reservation = stays.length ? null : reservationOf(ctx, c.contact);
    const linked = c.contact.guestId ? (await linkedGuests([c])).get(c.contact.guestId) : undefined;
    const name = guestFullName(stays[0]?.guest) || guestFullName(linked) || c.contact.pushName || c.contact.name || '';
    return {
      conversation: c,
      stays: stays.map(stayInfo),
      guestId: stays[0]?.guest.id ?? null,
      reservation,
      guestName: name,
    };
  },

  async get(scope: RequestScope, id: string) {
    const c = await this.owned(scope, id);
    const [ctx, guests] = await Promise.all([loadContext(c.branchId), linkedGuests([c])]);
    return convDto(c, ctx, c.contact.guestId ? guests.get(c.contact.guestId) : undefined);
  },

  /** Buscador de «Vincular con huésped»: documento, nombres, teléfono o habitación con estadía activa. */
  async searchGuests(scope: RequestScope, qRaw: string) {
    const branchId = requireActiveBranch(scope);
    const q = qRaw.trim();
    if (q.length < 2) return [];
    const ctx = await loadContext(branchId);
    const roomGuests = [...ctx.staysByGuest.values()].flat().filter((s) => s.room.number.toLowerCase() === q.toLowerCase()).map((s) => s.guest.id);
    const [found, byRoom] = await Promise.all([repo.searchGuests(q), repo.guestsByIds(roomGuests)]);
    const seen = new Set<string>();
    return [...byRoom, ...found]
      .filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true)))
      .slice(0, 20)
      .map((g) => {
        const phone = normalizePhone(g.phone ?? '');
        return {
          id: g.id,
          fullName: guestFullName(g),
          document: `${g.documentType} ${g.documentNumber}`,
          phone: phone ? formatPhone(phone) : (g.phone ?? null),
          activeRooms: (ctx.staysByGuest.get(g.id) ?? []).map((s) => s.room.number),
          blacklisted: 'blacklisted' in g ? !!g.blacklisted : false,
        };
      });
  },

  /**
   * VINCULAR CON HUÉSPED: asocia de forma PERMANENTE la identidad de WhatsApp (número y/o LID) al
   * huésped existente. La habitación no se guarda: sale de su estadía activa. Cambiar un vínculo ya
   * hecho es corrección (solo administración). Si la conversación es solo LID y el huésped tiene
   * teléfono, se intenta CONFIRMAR técnicamente que es el mismo WhatsApp y unificar; si no se puede
   * confirmar, quedan dos conversaciones del mismo huésped hasta que un acuse lo pruebe.
   */
  async link(scope: RequestScope, id: string, guestId: string) {
    const c = await this.owned(scope, id);
    const guest = await repo.findGuest(guestId);
    if (!guest) throw new NotFoundError('Huésped no encontrado');
    const prev = c.contact.guestId;
    if (prev === guestId) return { conversation: await this.get(scope, id), unified: false };
    const canCorrect = scope.isSuperAdmin || scope.permissions.includes('whatsappadmin:edit');
    if (prev && !canCorrect) throw new ForbiddenError('Esta conversación ya está vinculada a un huésped. Solo administración puede corregir el vínculo.');
    const prevGuest = prev ? await repo.findGuest(prev) : null;
    await repo.setContactLink(c.contact.id, { guestId, linkSource: 'MANUAL', linkedAt: new Date(), linkedByUserId: scope.userId });
    const who = c.contact.pushName || c.contact.name || formatPhone(c.contact.phone);
    void recordActivity(scope, {
      activity: prev ? 'WA_CONTACT_RELINK' : 'WA_CONTACT_LINK',
      area: 'WHATSAPP',
      entityId: c.contact.id,
      detail: prev
        ? `Corrigió el vínculo de WhatsApp «${who}»: de ${guestFullName(prevGuest)} a ${guestFullName(guest)} (${guest.documentType} ${guest.documentNumber}).`
        : `Vinculó la conversación de WhatsApp «${who}» con el huésped ${guestFullName(guest)} (${guest.documentType} ${guest.documentNumber}).`,
      meta: { contactId: c.contact.id, phone: c.contact.phone, lid: c.contact.lid, before: prev, after: guestId },
    });

    // Unificación solo con PRUEBA técnica (nunca por nombre).
    let unified = false;
    const guestPhone = normalizePhone(guest.phone ?? '');
    if (isLidAddress(c.contact.phone) && c.contact.lid && guestPhone) {
      const instance = await waRepository.findActiveEvolutionInstance(c.branchId);
      const confirmed = instance ? await waWebhookService.lookupLid(instance, c.contact.lid, true) : null;
      if (instance && confirmed === guestPhone) {
        await waWebhookService.learnLid(instance, c.contact.lid, guestPhone);
        unified = true;
      }
    }
    if (unified) {
      const merged = await repo.findContactByPhone(c.branchId, guestPhone as string);
      const convId = merged?.conversations[0]?.id;
      if (convId) return { conversation: await this.get(scope, convId), unified };
    }
    return { conversation: await this.get(scope, id), unified };
  },

  /** Desvincular (corrección de un vínculo equivocado; solo administración). Queda en la bitácora. */
  async unlink(scope: RequestScope, id: string) {
    const c = await this.owned(scope, id);
    if (!c.contact.guestId) return this.get(scope, id);
    const prevGuest = await repo.findGuest(c.contact.guestId);
    await repo.setContactLink(c.contact.id, { guestId: null, linkSource: null, linkedAt: null, linkedByUserId: null });
    const who = c.contact.pushName || c.contact.name || formatPhone(c.contact.phone);
    void recordActivity(scope, {
      activity: 'WA_CONTACT_UNLINK',
      area: 'WHATSAPP',
      entityId: c.contact.id,
      detail: `Desvinculó la conversación de WhatsApp «${who}» del huésped ${guestFullName(prevGuest)}.`,
      meta: { contactId: c.contact.id, phone: c.contact.phone, lid: c.contact.lid, before: c.contact.guestId, after: null },
    });
    return this.get(scope, id);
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

    // Referencia a la estadía ACTUAL de la identidad (número o huésped vinculado).
    const contact = await repo.findContactByPhone(branchId, phone);
    const stay = staysOf(await loadContext(branchId), contact ?? { phone, guestId: null })[0];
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
    const stored = await mediaOf(msg);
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
