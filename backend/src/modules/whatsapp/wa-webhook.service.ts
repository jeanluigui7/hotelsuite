/**
 * Eventos entrantes de Evolution API (webhook por instancia, firmado con HMAC en la URL).
 *
 * - connection.update → estado real de la instancia (open/close). Única forma de enterarse de que
 *   se cerró la sesión desde el teléfono.
 * - messages.upsert   → mensajes ENTRANTES del huésped (y los escritos desde el propio teléfono),
 *   guardados en la conversación con contador de no leídos. Idempotente por id de WhatsApp.
 * - messages.update   → acuses (enviado / entregado / leído) de los mensajes salientes.
 *
 * Nunca lanza hacia Evolution: un evento malformado se ignora y se registra en el log.
 */
import type { WhatsAppInstance } from '@prisma/client';
import { logger } from '../../config/logger';
import { jidToPhone } from './providers/evolution.provider';
import { waRepository } from './wa.repository';
import { whatsappService } from './whatsapp.service';
import type { MessageType } from './providers';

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

/** Solo chats individuales: se ignoran grupos, estados y difusiones. */
function individualPhone(key: EvoKey | undefined): string | null {
  const jid = key?.remoteJid ?? '';
  if (!jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return null;
  // WhatsApp puede entregar un "LID" (id anónimo) en lugar del número: se usa el alternativo si viene.
  if (jid.endsWith('@lid')) return jidToPhone(key?.remoteJidAlt);
  return jidToPhone(jid);
}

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
      else if (event === 'messages.update') await this.onAcks(payload.data);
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
    for (const m of list) {
      const keyId = m?.key?.id;
      const phone = individualPhone(m?.key);
      if (!keyId || !phone) continue;
      const fromMe = !!m.key?.fromMe;

      // Mensajes enviados por el PMS también llegan aquí: ya existen por externalId.
      if (fromMe && (await waRepository.findByExternalId(keyId))) continue;

      const idempotencyKey = `wa:${instance.id}:${keyId}`;
      if (await waRepository.findByIdempotencyKey(idempotencyKey)) continue;

      const content = readContent(m);
      const ts = Number(m.messageTimestamp);
      const at = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date();
      const contact = await waRepository.upsertContact(instance.branchId, phone, fromMe ? null : str(m.pushName));
      const conv = await waRepository.upsertConversation(instance.branchId, contact.id);
      try {
        await waRepository.createMessage({
          branchId: instance.branchId,
          conversationId: conv.id,
          instanceId: instance.id,
          direction: fromMe ? 'OUT' : 'IN',
          type: content.type,
          toPhone: fromMe ? phone : instance.phoneNumber,
          fromPhone: fromMe ? instance.phoneNumber : phone,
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
        continue; // carrera con el mismo evento reenviado: ya se guardó
      }
      await waRepository.touchConversation(conv.id, {
        lastMessageAt: at,
        lastMessagePreview: previewOf(content.type, content.body),
        lastDirection: fromMe ? 'OUT' : 'IN',
        instanceId: instance.id,
        ...(fromMe ? {} : { unreadCount: { increment: 1 }, status: conv.status === 'ARCHIVED' || conv.status === 'ATTENDED' ? 'OPEN' : undefined }),
      });
    }
  },

  async onAcks(data: unknown): Promise<void> {
    const list = (Array.isArray(data) ? data : [data]) as { keyId?: string; status?: string; fromMe?: boolean }[];
    for (const u of list) {
      const next = u?.status ? ACK_MAP[u.status] : undefined;
      if (!u?.keyId || !next || u.fromMe === false) continue;
      const msg = await waRepository.findByExternalId(u.keyId, 'OUT');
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
