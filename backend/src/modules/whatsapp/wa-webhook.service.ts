/**
 * Eventos entrantes de Evolution API (webhook por instancia, firmado con HMAC en la URL).
 *
 * - connection.update → estado real de la instancia (open/close). Única forma de enterarse de que
 *   se cerró la sesión desde el teléfono.
 * - messages.upsert   → mensajes ENTRANTES de cualquier número (y los escritos desde el propio teléfono
 *   o dispositivos vinculados), guardados en la conversación con contador de no leídos. Idempotente
 *   por id de WhatsApp. Un remitente que llega solo con su id anónimo (LID) NUNCA se descarta: se
 *   intenta resolver su número y, si aún no se conoce, se conversa con "<lid>@lid" hasta resolverlo.
 * - La misma ingesta sirve para RECUPERAR (sync) lo que no llegó por webhook (caída, red, LID).
 * - messages.update   → acuses (enviado / entregado / leído) de los mensajes salientes.
 *
 * Nunca lanza hacia Evolution: un evento malformado se ignora y se registra en el log.
 */
import type { WhatsAppInstance } from '@prisma/client';
import { logger } from '../../config/logger';
import type { RequestScope } from '../../shared/context';
import { ValidationError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { jidToPhone } from './providers/evolution.provider';
import { waRepository } from './wa.repository';
import { whatsappService } from './whatsapp.service';
import { isLidAddress, lidAddress } from './wa-phone';
import { providerFor, type MessageType } from './providers';

interface EvoEvent {
  event?: string;
  instance?: string;
  data?: unknown;
}

interface EvoKey {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
  fromMe?: boolean;
}

interface EvoMessage {
  key?: EvoKey;
  pushName?: string;
  messageType?: string;
  messageTimestamp?: number | string;
  message?: Record<string, unknown> | null;
}

/** Orden de avance de los acuses: nunca se retrocede (un READ no vuelve a DELIVERED). */
const STATUS_RANK: Record<string, number> = { PENDING: 0, PROCESSING: 0, SENT: 1, DELIVERED: 2, READ: 3 };
const ACK_MAP: Record<string, 'SENT' | 'DELIVERED' | 'READ'> = {
  SERVER_ACK: 'SENT',
  DELIVERY_ACK: 'DELIVERED',
  READ: 'READ',
  PLAYED: 'READ',
};

/** Mensajes técnicos de WhatsApp que no son contenido de la conversación. */
const SKIP_TYPES = new Set([
  'protocolMessage', 'reactionMessage', 'senderKeyDistributionMessage', 'pollUpdateMessage',
  'editedMessage', 'keepInChatMessage', 'pinInChatMessage', 'messageContextInfo', 'encReactionMessage',
]);

/** Contraparte de un chat individual: número real o, si aún no se conoce, su LID. */
interface Party {
  /** Número E.164 sin '+', o "<lid>@lid" mientras no se resuelve. */
  address: string;
  lid: string | null;
}

const lidDigits = (jid: string | undefined | null): string | null => (jid && jid.endsWith('@lid') ? jid.split('@')[0].split(':')[0].replace(/\D/g, '') || null : null);
const pnOf = (jid: string | undefined | null): string | null => (jid && jid.endsWith('@s.whatsapp.net') ? jidToPhone(jid) : null);

/** LIDs que el proveedor no supo resolver hace poco: no se le vuelve a preguntar en cada mensaje. */
const lidMisses = new Map<string, number>();
const LID_RETRY_MS = 2 * 60_000;

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

/** Tipo + texto legible de un mensaje de WhatsApp. */
function readContent(m: EvoMessage): { type: MessageType; body: string | null; mediaName: string | null; mediaMime: string | null } {
  const msg = (m.message ?? {}) as Record<string, Record<string, unknown> | string | undefined>;
  const sub = (k: string) => (typeof msg[k] === 'object' ? (msg[k] as Record<string, unknown>) : null);
  if (typeof msg.conversation === 'string') return { type: 'TEXT', body: msg.conversation, mediaName: null, mediaMime: null };
  const ext = sub('extendedTextMessage');
  if (ext) return { type: 'TEXT', body: str(ext.text), mediaName: null, mediaMime: null };
  const img = sub('imageMessage');
  if (img) return { type: 'IMAGE', body: str(img.caption), mediaName: null, mediaMime: str(img.mimetype) };
  const doc = sub('documentMessage') ?? (sub('documentWithCaptionMessage')?.message as Record<string, Record<string, unknown>> | undefined)?.documentMessage ?? null;
  if (doc) return { type: 'DOCUMENT', body: str(doc.caption), mediaName: str(doc.fileName), mediaMime: str(doc.mimetype) };
  const audio = sub('audioMessage');
  if (audio) return { type: 'AUDIO', body: null, mediaName: null, mediaMime: str(audio.mimetype) };
  const loc = sub('locationMessage');
  if (loc) return { type: 'LOCATION', body: str(loc.name) ?? str(loc.address), mediaName: null, mediaMime: null };
  const video = sub('videoMessage');
  if (video) return { type: 'DOCUMENT', body: str(video.caption) ?? '🎬 Video', mediaName: null, mediaMime: str(video.mimetype) };
  if (sub('stickerMessage')) return { type: 'TEXT', body: '[Sticker]', mediaName: null, mediaMime: null };
  return { type: 'TEXT', body: m.messageType ? `[${m.messageType}]` : '[Mensaje no compatible]', mediaName: null, mediaMime: null };
}

function previewOf(type: MessageType, body: string | null): string {
  const label: Record<MessageType, string> = { TEXT: '', IMAGE: '📷 Imagen', DOCUMENT: '📄 Documento', AUDIO: '🎤 Audio', LOCATION: '📍 Ubicación' };
  const text = (body ?? '').replace(/\s+/g, ' ').trim();
  return (type === 'TEXT' ? text : `${label[type]}${text ? ` · ${text}` : ''}`).slice(0, 280);
}

export const waWebhookService = {
  async handle(instanceId: string, payload: EvoEvent): Promise<void> {
    const instance = await waRepository.findInstance(instanceId);
    if (!instance || instance.provider !== 'evolution') return;
    const event = (payload.event ?? '').toLowerCase().replace(/_/g, '.');
    try {
      if (event === 'connection.update') await this.onConnection(instance, payload.data);
      else if (event === 'messages.upsert') await this.onMessages(instance, payload.data);
      else if (event === 'messages.update') await this.onAcks(instance, payload.data);
    } catch (err) {
      logger.warn({ err, event, instanceId }, 'wa/webhook: evento no procesado');
    }
  },

  async onConnection(instance: WhatsAppInstance, data: unknown): Promise<void> {
    const d = (data ?? {}) as { state?: string; wuid?: string; statusReason?: number };
    if (d.state === 'open') {
      if (instance.status === 'CONNECTED') return;
      await whatsappService.applyState(
        instance,
        { state: 'CONNECTED', phoneNumber: jidToPhone(d.wuid) ?? instance.phoneNumber, simulated: false },
        { connectedNow: true, error: null },
      );
    } else if (d.state === 'close') {
      if (instance.status === 'DISCONNECTED') return;
      const loggedOut = d.statusReason === 401;
      await whatsappService.applyState(
        instance,
        { state: 'DISCONNECTED', phoneNumber: instance.phoneNumber, simulated: false },
        { error: loggedOut ? 'La sesión se cerró desde el teléfono. Vuelve a vincular.' : null },
      );
    }
    // 'connecting' no cambia nada: la vinculación en curso ya figura como PENDING_LINK.
  },

  async onMessages(instance: WhatsAppInstance, data: unknown): Promise<void> {
    const list = (Array.isArray(data) ? data : [data]) as EvoMessage[];
    for (const m of list) await this.ingest(instance, m, { live: true });
  },

  /**
   * Número real (o LID provisional) de la contraparte del chat. Solo chats individuales: grupos,
   * estados, difusiones y canales devuelven null.
   */
  async resolveParty(instance: WhatsAppInstance, key: EvoKey | undefined): Promise<Party | null> {
    const jid = key?.remoteJid ?? '';
    if (!jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return null;
    const lid = lidDigits(jid) ?? lidDigits(key?.remoteJidAlt);
    const pn = pnOf(jid) ?? pnOf(key?.remoteJidAlt);
    if (pn) return { address: pn, lid };
    if (!lid) return null;

    // 1) Ya se conoce por un mensaje anterior.
    const known = await waRepository.findContactByLid(instance.branchId, lid);
    if (known && !isLidAddress(known.phone)) return { address: known.phone, lid };
    // 2) Se busca en el historial del proveedor (algún mensaje del chat trajo el número).
    const resolved = await this.lookupLid(instance, lid);
    return { address: resolved ?? lidAddress(lid), lid };
  },

  /**
   * Número y LID confirmados como la misma identidad: el contacto del número guarda el LID y la
   * conversación provisional del LID (si existe) se une a la del número.
   */
  async learnLid(instance: WhatsAppInstance, lid: string, phone: string): Promise<void> {
    const { branchId } = instance;
    const contact = await waRepository.findContact(branchId, phone);
    if (contact?.lid === lid && !(await waRepository.findContact(branchId, lidAddress(lid)))) return;
    const provisional = await waRepository.findContact(branchId, lidAddress(lid));
    if (provisional) {
      await waRepository.mergeLidContact(branchId, provisional.id, phone);
      logger.info({ branchId }, 'wa/webhook: LID confirmado por acuse de entrega y unificado');
    } else if (contact && contact.lid !== lid) {
      await waRepository.setContactLid(contact.id, lid);
    }
    lidMisses.delete(`${instance.id}:${lid}`);
  },

  /** `force` ignora la pausa tras un intento fallido (la tarea periódica ya está espaciada). */
  async lookupLid(instance: WhatsAppInstance, lid: string, force = false): Promise<string | null> {
    const missKey = `${instance.id}:${lid}`;
    const missAt = lidMisses.get(missKey);
    if (!force && missAt && Date.now() - missAt < LID_RETRY_MS) return null;
    const provider = providerFor(instance.provider);
    let phone = provider.resolveLid ? await provider.resolveLid(instance, lid).catch(() => null) : null;
    if (!phone && provider.lidReceiptIds) {
      // Acuses de entrega del LID ↔ mensajes que el PMS envió a un número: si todos apuntan a UN
      // mismo número, es ese (si hay más de uno, es ambiguo y no se adivina).
      const ids = await provider.lidReceiptIds(instance, lid).catch(() => [] as string[]);
      const phones = ids.length ? await waRepository.outPhonesByExternalIds(instance.branchId, ids) : [];
      if (phones.length === 1) phone = phones[0];
    }
    if (phone) lidMisses.delete(missKey);
    else lidMisses.set(missKey, Date.now());
    return phone;
  },

  /** Contacto de la contraparte; si el LID acaba de resolverse, fusiona el contacto provisional. */
  async contactFor(instance: WhatsAppInstance, party: Party, pushName: string | null) {
    const { branchId } = instance;
    if (party.lid && !isLidAddress(party.address)) {
      const provisional = await waRepository.findContact(branchId, lidAddress(party.lid));
      if (provisional) {
        await waRepository.mergeLidContact(branchId, provisional.id, party.address);
        logger.info({ branchId }, 'wa/webhook: contacto LID resuelto y fusionado con su número');
      }
    }
    const contact = await waRepository.upsertContact(branchId, party.address, { name: pushName, pushName });
    if (party.lid && contact.lid !== party.lid) await waRepository.setContactLid(contact.id, party.lid);
    return contact;
  },

  /**
   * Guarda UN mensaje de WhatsApp (webhook en vivo o recuperado). Idempotente: devuelve true solo si
   * lo agregó. `live`=false (recuperación) ignora los propios muy recientes: pueden ser envíos del PMS
   * cuyo id todavía no se registró.
   */
  async ingest(instance: WhatsAppInstance, m: EvoMessage, opts: { live: boolean }): Promise<boolean> {
    const keyId = m?.key?.id;
    if (!keyId || (m.messageType && SKIP_TYPES.has(m.messageType))) return false;
    const fromMe = !!m.key?.fromMe;
    const idempotencyKey = `wa:${instance.id}:${keyId}`;
    if (await waRepository.findByIdempotencyKey(idempotencyKey)) return false;
    // Mensajes enviados por el PMS también llegan aquí: ya existen por externalId.
    if (fromMe && (await waRepository.findByExternalId(keyId))) return false;

    const ts = Number(m.messageTimestamp);
    const at = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date();
    if (fromMe) {
      if (!opts.live && Date.now() - at.getTime() < 2 * 60_000) return false;
      if (opts.live) {
        // El acuse del envío del PMS puede llegar antes de que se guarde su id: se espera un instante.
        await new Promise((r) => setTimeout(r, 2500));
        if (await waRepository.findByExternalId(keyId)) return false;
      }
    }

    const party = await this.resolveParty(instance, m.key);
    if (!party) return false;
    const content = readContent(m);
    const contact = await this.contactFor(instance, party, fromMe ? null : str(m.pushName));
    const conv = await waRepository.upsertConversation(instance.branchId, contact.id);
    try {
      await waRepository.createMessage({
        branchId: instance.branchId,
        conversationId: conv.id,
        instanceId: instance.id,
        direction: fromMe ? 'OUT' : 'IN',
        type: content.type,
        toPhone: fromMe ? party.address : instance.phoneNumber,
        fromPhone: fromMe ? instance.phoneNumber : party.address,
        body: content.body,
        mediaName: content.mediaName,
        mediaMime: content.mediaMime,
        origin: fromMe ? 'PHONE' : 'INBOUND',
        idempotencyKey,
        externalId: keyId,
        status: fromMe ? 'SENT' : 'RECEIVED',
        simulated: false,
        sentAt: at,
        createdAt: at,
      });
    } catch {
      return false; // carrera con el mismo evento reenviado: ya se guardó
    }
    // Un mensaje recuperado más antiguo que el último no cambia la vista previa de la conversación.
    const newest = !conv.lastMessageAt || at >= conv.lastMessageAt;
    await waRepository.touchConversation(conv.id, {
      ...(newest
        ? { lastMessageAt: at, lastMessagePreview: previewOf(content.type, content.body), lastDirection: fromMe ? 'OUT' : 'IN', instanceId: instance.id }
        : {}),
      ...(fromMe
        ? {}
        : { unreadCount: { increment: 1 }, status: conv.status === 'ARCHIVED' || conv.status === 'ATTENDED' ? 'OPEN' : undefined }),
    });
    return true;
  },

  /**
   * RECUPERACIÓN: recorre los mensajes que Evolution guardó desde `since` y agrega los que faltan
   * (webhook perdido, servidor caído, remitentes LID descartados antes). Idempotente.
   */
  async sync(instance: WhatsAppInstance, since: Date): Promise<{ scanned: number; imported: number }> {
    const provider = providerFor(instance.provider);
    if (!provider.fetchRecentMessages) return { scanned: 0, imported: 0 };
    const records: EvoMessage[] = [];
    for (let page = 1, pages = 1; page <= pages && page <= 30; page++) {
      const r = await provider.fetchRecentMessages(instance, since, page);
      pages = r.pages;
      records.push(...(r.records as EvoMessage[]));
    }
    // Del más antiguo al más reciente, para que la vista previa quede con el último.
    records.sort((a, b) => Number(a.messageTimestamp ?? 0) - Number(b.messageTimestamp ?? 0));
    let imported = 0;
    for (const m of records) {
      try {
        if (await this.ingest(instance, m, { live: false })) imported++;
      } catch (err) {
        logger.warn({ err }, 'wa/sync: mensaje no recuperado');
      }
    }
    // Nombre de perfil de WhatsApp de contactos que ya existían (antes no se guardaba aparte).
    const names = new Map<string, string>();
    for (const m of records) {
      const phone = pnOf(m.key?.remoteJid) ?? pnOf(m.key?.remoteJidAlt);
      const name = str(m.pushName);
      if (!m.key?.fromMe && phone && name) names.set(phone, name);
    }
    for (const [phone, name] of names) {
      const c = await waRepository.findContact(instance.branchId, phone);
      if (c && !c.pushName) await waRepository.setContactPushName(c.id, name);
    }
    return { scanned: records.length, imported };
  },

  /** Recuperación manual (Instancias › Sincronizar mensajes): últimas `hours` horas. */
  async syncForUser(scope: RequestScope, instanceId: string, hours: number) {
    const instance = await whatsappService.findOwned(scope, instanceId);
    if (instance.provider !== 'evolution') throw new ValidationError('La sincronización solo aplica a instancias de WhatsApp real (Evolution).');
    if (instance.status !== 'CONNECTED') throw new ValidationError('La instancia debe estar conectada para sincronizar.');
    let result: { scanned: number; imported: number };
    try {
      result = await this.sync(instance, new Date(Date.now() - hours * 3600_000));
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'No se pudo sincronizar.');
    }
    const resolved = await this.resolvePendingLids();
    void recordActivity(scope, {
      activity: 'WA_INSTANCE_SYNC', area: 'WHATSAPP', entityId: instance.id,
      detail: `Sincronizó mensajes de «${instance.name}» (últimas ${hours} h): ${result.imported} recuperados de ${result.scanned} revisados.`,
    });
    return { ...result, resolved, hours };
  },

  /** Reintenta resolver los contactos que siguen con LID provisional y los fusiona con su número. */
  async resolvePendingLids(): Promise<number> {
    let resolved = 0;
    for (const c of await waRepository.unresolvedLidContacts()) {
      if (!c.lid) continue;
      const instance = await waRepository.findActiveEvolutionInstance(c.branchId);
      if (!instance) continue;
      const phone = await this.lookupLid(instance, c.lid, true);
      if (!phone) continue;
      await waRepository.mergeLidContact(c.branchId, c.id, phone);
      resolved++;
    }
    return resolved;
  },

  /**
   * Acuses de los salientes. Además, cuando WhatsApp confirma la entrega con el LID del destinatario
   * de un mensaje que el PMS envió a un NÚMERO, eso prueba técnicamente que número y LID son la misma
   * identidad: se aprende y, si había una conversación provisional del LID, se unifican.
   */
  async onAcks(instance: WhatsAppInstance, data: unknown): Promise<void> {
    const list = (Array.isArray(data) ? data : [data]) as { keyId?: string; status?: string; fromMe?: boolean; remoteJid?: string }[];
    for (const u of list) {
      const next = u?.status ? ACK_MAP[u.status] : undefined;
      if (!u?.keyId || !next || u.fromMe === false) continue;
      const msg = await waRepository.findByExternalId(u.keyId, 'OUT');
      const ackLid = lidDigits(u.remoteJid);
      if (msg && ackLid && msg.toPhone && !isLidAddress(msg.toPhone) && msg.branchId === instance.branchId) {
        await this.learnLid(instance, ackLid, msg.toPhone).catch((err) => logger.warn({ err }, 'wa/webhook: no se pudo aprender el LID'));
      }
      if (!msg || (STATUS_RANK[msg.status] ?? -1) >= STATUS_RANK[next] || msg.status === 'FAILED') continue;
      const now = new Date();
      await waRepository.updateMessage(msg.id, {
        status: next,
        ...(next === 'DELIVERED' ? { deliveredAt: now } : {}),
        ...(next === 'READ' ? { readAt: now, deliveredAt: msg.deliveredAt ?? now } : {}),
      });
    }
  },
};
