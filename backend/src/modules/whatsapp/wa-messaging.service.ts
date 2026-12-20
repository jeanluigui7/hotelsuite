/**
 * SERVICIO CENTRAL DE MENSAJERÍA WHATSAPP.
 *
 * Único punto por el que el PMS envía WhatsApp (manual, automático, notificaciones internas, pruebas).
 * - Registra cada mensaje en WaMessage (historial/auditoría) ANTES de enviarlo.
 * - Idempotente: el mismo `idempotencyKey` (p. ej. `CHECKIN_WELCOME:<stayId>`) nunca genera dos envíos.
 * - Asíncrono: `enqueue` responde enseguida y el envío ocurre fuera de la operación que lo originó;
 *   un fallo de WhatsApp NUNCA rompe un check-in, un pago, etc.
 * - Reintentos con espera creciente para errores reintentables; el scheduler recupera pendientes.
 * - No conoce endpoints de ningún proveedor: usa la interfaz WaProvider.
 */
import { randomUUID } from 'crypto';
import type { WaMessage, WhatsAppInstance } from '@prisma/client';
import { logger } from '../../config/logger';
import { ValidationError } from '../../shared/errors';
import { normalizePhone } from './wa-phone';
import { providerFor, ProviderError, type MessageType } from './providers';
import { waRepository } from './wa.repository';

export type MessageOrigin = 'MANUAL' | 'AUTO' | 'NOTIFICATION' | 'TEST';

export interface EnqueueInput {
  branchId: string;
  /** Teléfono tal como se ingresó; se normaliza a E.164. */
  to: string;
  countryCode?: string;
  body: string | null;
  type?: MessageType;
  mediaUrl?: string | null;
  mediaName?: string | null;
  mediaMime?: string | null;
  origin: MessageOrigin;
  eventKey?: string | null;
  sourceRef?: string | null;
  /** Clave de deduplicación. Por defecto, una nueva (mensaje único). */
  idempotencyKey?: string;
  /** Instancia a usar; por defecto la instancia conectada de la sucursal. */
  instanceId?: string | null;
  userId?: string | null;
  roomId?: string | null;
  stayId?: string | null;
  contactName?: string | null;
  guestId?: string | null;
  /** Adjunto (IMAGE/DOCUMENT): se guarda en WaMedia y se envía desde ahí. */
  media?: { mime: string; name: string | null; data: Buffer } | null;
}

/** Intentos máximos y espera entre ellos (ms) para errores reintentables. */
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];

/** Orígenes que forman parte de una conversación con el huésped (las notificaciones internas y pruebas no). */
const CONVERSATIONAL: ReadonlySet<MessageOrigin> = new Set(['MANUAL', 'AUTO']);

/** Referencia a un archivo de plantilla («wa-asset:<id>»): el mensaje lo usa sin copiarlo. */
export const ASSET_REF = 'wa-asset:';
export function isAssetRef(url: string | null | undefined): url is string {
  return !!url && url.startsWith(ASSET_REF);
}

/** Archivo de un mensaje: su copia en WaMedia o el archivo de plantilla al que apunta. */
export async function mediaOf(msg: Pick<WaMessage, 'id' | 'mediaUrl'>): Promise<{ mime: string; name: string | null; data: Uint8Array } | null> {
  const own = await waRepository.findMediaByMessage(msg.id);
  if (own) return own;
  if (isAssetRef(msg.mediaUrl)) return waRepository.findTemplateAsset(msg.mediaUrl.slice(ASSET_REF.length));
  return null;
}

function preview(body: string | null, type: MessageType): string {
  if (type !== 'TEXT') return { IMAGE: '📷 Imagen', DOCUMENT: '📄 Documento', AUDIO: '🎤 Audio', LOCATION: '📍 Ubicación', TEXT: '' }[type];
  return (body ?? '').replace(/\s+/g, ' ').slice(0, 280);
}

export const waMessagingService = {
  /**
   * Registra un mensaje saliente y lo programa para envío. Si ya existe un mensaje con el mismo
   * idempotencyKey, devuelve ese (no duplica). Con `waitForDispatch`, espera el resultado del envío.
   */
  async enqueue(input: EnqueueInput, opts: { waitForDispatch?: boolean; deferRenderMs?: number; holdDispatch?: boolean } = {}): Promise<WaMessage> {
    const to = normalizePhone(input.to, input.countryCode);
    if (!to) throw new ValidationError('El número de WhatsApp no es válido.');
    const type = input.type ?? 'TEXT';
    // Render diferido (eventos): el cuerpo se arma justo antes de enviar → aquí puede venir vacío.
    const deferred = opts.deferRenderMs !== undefined;
    if (deferred && !input.eventKey) throw new ValidationError('Un mensaje diferido necesita su evento.');
    if (!deferred && type === 'TEXT' && !(input.body ?? '').trim()) throw new ValidationError('El mensaje está vacío.');
    if ((type === 'IMAGE' || type === 'DOCUMENT') && !input.media && !isAssetRef(input.mediaUrl)) throw new ValidationError('Falta el archivo adjunto.');
    const idempotencyKey = input.idempotencyKey ?? randomUUID();

    const existing = await waRepository.findByIdempotencyKey(idempotencyKey);
    if (existing) return existing;

    let conversationId: string | null = null;
    if (CONVERSATIONAL.has(input.origin)) {
      const contact = await waRepository.upsertContact(input.branchId, to, { name: input.contactName, guestId: input.guestId });
      const conv = await waRepository.upsertConversation(input.branchId, contact.id);
      conversationId = conv.id;
    }

    let msg: WaMessage;
    try {
      msg = await waRepository.createMessage({
        branchId: input.branchId,
        conversationId,
        instanceId: input.instanceId ?? null,
        direction: 'OUT',
        type,
        toPhone: to,
        body: input.body,
        mediaUrl: input.mediaUrl ?? null,
        mediaName: input.media?.name ?? input.mediaName ?? null,
        mediaMime: input.media?.mime ?? input.mediaMime ?? null,
        origin: input.origin,
        eventKey: input.eventKey ?? null,
        sourceRef: input.sourceRef ?? null,
        idempotencyKey,
        status: 'PENDING',
        sentByUserId: input.userId ?? null,
        roomId: input.roomId ?? null,
        stayId: input.stayId ?? null,
        // holdDispatch: lo envía quien lo registró (dispatchInOrder); el scheduler solo lo rescata si quedó colgado.
        nextAttemptAt: opts.holdDispatch
          ? new Date(Date.now() + 5 * 60_000)
          : deferred && (opts.deferRenderMs ?? 0) > 0
            ? new Date(Date.now() + (opts.deferRenderMs ?? 0))
            : null,
      });
    } catch (err) {
      // Carrera con el mismo idempotencyKey: el otro proceso ganó → se devuelve ese mensaje.
      const dup = await waRepository.findByIdempotencyKey(idempotencyKey);
      if (dup) return dup;
      throw err;
    }

    if (input.media) {
      await waRepository.createMedia({ branchId: input.branchId, messageId: msg.id, mime: input.media.mime, name: input.media.name, data: input.media.data });
    }

    if (conversationId && !(deferred && !input.body)) {
      await waRepository.touchConversation(conversationId, {
        lastMessageAt: msg.createdAt,
        lastMessagePreview: preview(input.body, type),
        lastDirection: 'OUT',
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
      });
    }

    if (opts.holdDispatch) return msg;
    // Diferido con espera: lo despacha el scheduler cuando vence nextAttemptAt.
    if (deferred && (opts.deferRenderMs ?? 0) > 0) return msg;
    if (opts.waitForDispatch) {
      await this.dispatch(msg.id);
      return (await waRepository.findMessage(msg.id)) ?? msg;
    }
    setImmediate(() => {
      void this.dispatch(msg.id);
    });
    return msg;
  },

  /** Intenta enviar un mensaje PENDING. Nunca lanza. */
  async dispatch(messageId: string): Promise<void> {
    try {
      if (!(await waRepository.claimMessage(messageId))) return;
      let msg = await waRepository.findMessage(messageId);
      if (!msg) return;

      // Mensaje de evento con render diferido: se arma ahora con los datos vigentes.
      if (msg.body == null && msg.eventKey) {
        const { waEvents } = await import('./events/wa-events.service');
        const r = await waEvents.renderDeferred(msg);
        if ('cancel' in r) {
          await waRepository.updateMessage(msg.id, { status: 'CANCELLED', lastError: r.cancel, nextAttemptAt: null });
          return;
        }
        msg = await waRepository.updateMessage(msg.id, { body: r.body });
        if (msg.conversationId) {
          await waRepository.touchConversation(msg.conversationId, {
            lastMessageAt: new Date(),
            lastMessagePreview: preview(r.body, 'TEXT'),
            lastDirection: 'OUT',
          });
        }
      }

      const instance: WhatsAppInstance | null = msg.instanceId
        ? await waRepository.findInstance(msg.instanceId)
        : await waRepository.findDefaultConnectedInstance(msg.branchId);

      if (!instance) return void (await this.fail(msg, 'No hay una instancia de WhatsApp conectada en la sucursal.', true));
      if (!instance.active) return void (await this.fail(msg, `La instancia «${instance.name}» está desactivada.`, false, instance.id));
      if (instance.status !== 'CONNECTED') {
        return void (await this.fail(msg, `La instancia «${instance.name}» no está conectada.`, true, instance.id));
      }

      const provider = providerFor(instance.provider);
      const media = msg.type === 'IMAGE' || msg.type === 'DOCUMENT' ? await mediaOf(msg) : null;
      const result = await provider.send(instance, {
        mediaBase64: media ? Buffer.from(media.data).toString('base64') : null,
        to: msg.toPhone ?? '',
        type: msg.type as MessageType,
        body: msg.body,
        mediaUrl: msg.mediaUrl,
        mediaName: msg.mediaName,
        mediaMime: msg.mediaMime,
      });
      await waRepository.updateMessage(msg.id, {
        instanceId: instance.id,
        status: result.status,
        simulated: result.simulated,
        externalId: result.externalId,
        sentAt: new Date(),
        lastError: null,
        nextAttemptAt: null,
      });
    } catch (err) {
      const msg = await waRepository.findMessage(messageId).catch(() => null);
      if (!msg) return;
      const retryable = err instanceof ProviderError ? err.retryable : true;
      const text = err instanceof Error ? err.message : 'Error desconocido al enviar.';
      await this.fail(msg, text, retryable).catch((e) => logger.warn({ e }, 'wa: no se pudo registrar el fallo'));
    }
  },

  /** Registra un fallo: reprograma si es reintentable y quedan intentos; si no, FAILED. */
  async fail(msg: WaMessage, error: string, retryable: boolean, instanceId?: string): Promise<void> {
    const attempts = msg.attempts; // ya incrementado al reclamarlo
    // Un mensaje de PRUEBA informa el resultado en el momento: nunca se reintenta ni sale más tarde.
    // Tampoco un mensaje MANUAL del chat: la recepción ve el error y decide reenviarlo (no sale "solo" horas después).
    const willRetry = retryable && msg.origin !== 'TEST' && msg.origin !== 'MANUAL' && attempts < MAX_ATTEMPTS;
    await waRepository.updateMessage(msg.id, {
      ...(instanceId ? { instanceId } : {}),
      status: willRetry ? 'PENDING' : 'FAILED',
      lastError: error.slice(0, 1000),
      nextAttemptAt: willRetry ? new Date(Date.now() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]) : null,
    });
  },

  /**
   * Reintento manual de un mensaje FAILED (mismo registro → no duplica). Registra quién y cuándo.
   * Devuelve el mensaje tras el intento.
   */
  async retry(msg: WaMessage, userId: string): Promise<WaMessage> {
    if (msg.status !== 'FAILED') throw new ValidationError('Solo se pueden reintentar mensajes fallidos.');
    await waRepository.updateMessage(msg.id, {
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: null,
      retriedByUserId: userId,
      retriedAt: new Date(),
    });
    await this.dispatch(msg.id);
    return (await waRepository.findMessage(msg.id)) ?? msg;
  },

  /**
   * Despacha EN ORDEN varios mensajes ya registrados (plantilla con varios archivos). Cada uno se
   * envía recién cuando terminó el anterior; uno que falla no detiene a los demás (se reintenta aparte).
   */
  async dispatchInOrder(ids: string[]): Promise<void> {
    for (const id of ids) await this.dispatch(id);
  },

  /** Una pasada del despachador: recupera atascados y envía los pendientes vencidos. */
  async processDue(): Promise<void> {
    const now = new Date();
    await waRepository.releaseStuck(new Date(now.getTime() - 5 * 60_000));
    const due = await waRepository.findDueMessages(now, 25);
    for (const m of due) await this.dispatch(m.id);
  },
};
