/**
 * Proveedor EVOLUTION API (v2.3.x, self-hosted, open source).
 *
 * - Vive en la red interna de Docker (EVOLUTION_URL); nunca se expone a internet.
 * - Cada instancia del PMS = una instancia de Evolution llamada `externalName` (WHATSAPP-BAILEYS, QR).
 * - El estado real llega por webhook (connection.update) y se confirma consultando connectionState:
 *   nunca se marca CONNECTED sin que Evolution lo informe.
 * - La clave (EVOLUTION_API_KEY) solo se lee del entorno; nunca se guarda en BD ni se devuelve al cliente.
 */
import type { WhatsAppInstance } from '@prisma/client';
import { env } from '../../../config/env';
import { logger } from '../../../config/logger';
import { webhookUrlFor } from '../wa-webhook-token';
import {
  ProviderError,
  type InstanceState,
  type LinkResult,
  type OutgoingMessage,
  type SendResult,
  type StateResult,
  type WaProvider,
} from './wa-provider';

const TIMEOUT_MS = 20_000;
/** El QR de WhatsApp rota aprox. cada 20–40 s. */
const QR_TTL_SEC = 30;
export const EVOLUTION_EVENTS = ['CONNECTION_UPDATE', 'MESSAGES_UPSERT', 'MESSAGES_UPDATE'] as const;

interface HttpResult<T> {
  status: number;
  body: T | null;
}

/** "51987654321@s.whatsapp.net" / "51987654321:12@s.whatsapp.net" → "51987654321". */
export function jidToPhone(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const n = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
  return n.length >= 8 ? n : null;
}

/** Extrae el texto legible de un error de Evolution ({ response: { message } }). */
function errorText(body: unknown): string {
  const b = body as { response?: { message?: unknown }; message?: unknown; error?: unknown } | null;
  const m = b?.response?.message ?? b?.message ?? b?.error;
  if (Array.isArray(m)) return m.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; ');
  return typeof m === 'string' ? m : m ? JSON.stringify(m) : '';
}

export class EvolutionProvider implements WaProvider {
  readonly kind = 'evolution' as const;
  readonly label = 'Evolution API (WhatsApp real)';

  static isConfigured(): boolean {
    return !!(env.EVOLUTION_URL && env.EVOLUTION_API_KEY);
  }

  private async http<T>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> {
    if (!EvolutionProvider.isConfigured()) throw new ProviderError('Evolution API no está configurada en el servidor.', false);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${env.EVOLUTION_URL}${path}`, {
        method,
        headers: { apikey: env.EVOLUTION_API_KEY as string, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let parsed: T | null = null;
      try {
        parsed = text ? (JSON.parse(text) as T) : null;
      } catch {
        parsed = null;
      }
      if (res.status === 401 || res.status === 403) throw new ProviderError('Evolution API rechazó la clave de acceso (revisar configuración del servidor).', false);
      return { status: res.status, body: parsed };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const aborted = err instanceof Error && err.name === 'AbortError';
      throw new ProviderError(aborted ? 'Evolution API no respondió a tiempo.' : 'No se pudo contactar con Evolution API.', true);
    } finally {
      clearTimeout(timer);
    }
  }

  private name(instance: WhatsAppInstance): string {
    if (!instance.externalName) throw new ProviderError('La instancia no tiene nombre en Evolution.', false);
    return encodeURIComponent(instance.externalName);
  }

  private async exists(instance: WhatsAppInstance): Promise<boolean> {
    const r = await this.http<unknown[]>('GET', `/instance/fetchInstances?instanceName=${this.name(instance)}`);
    return r.status === 200 && Array.isArray(r.body) && r.body.length > 0;
  }

  /** Registra (o actualiza) el webhook firmado de la instancia. */
  private async ensureWebhook(instance: WhatsAppInstance): Promise<void> {
    const url = webhookUrlFor(instance.id);
    if (!url) {
      logger.warn('wa/evolution: WA_WEBHOOK_BASE/WA_WEBHOOK_SECRET sin configurar; no se recibirán eventos');
      return;
    }
    const r = await this.http('POST', `/webhook/set/${this.name(instance)}`, {
      webhook: { enabled: true, url, byEvents: false, base64: false, events: [...EVOLUTION_EVENTS] },
    });
    if (r.status >= 300) logger.warn({ status: r.status, err: errorText(r.body) }, 'wa/evolution: no se pudo registrar el webhook');
  }

  private mapState(state: string | undefined): InstanceState {
    if (state === 'open') return 'CONNECTED';
    if (state === 'connecting') return 'PENDING_LINK';
    return 'DISCONNECTED';
  }

  private async ownerPhone(instance: WhatsAppInstance): Promise<string | null> {
    const r = await this.http<{ ownerJid?: string | null; number?: string | null }[]>(
      'GET',
      `/instance/fetchInstances?instanceName=${this.name(instance)}`,
    );
    const row = Array.isArray(r.body) ? r.body[0] : null;
    return jidToPhone(row?.ownerJid) ?? (row?.number ? row.number.replace(/\D/g, '') : null);
  }

  async link(instance: WhatsAppInstance): Promise<LinkResult> {
    type QrBody = { base64?: string | null; code?: string | null; qrcode?: { base64?: string | null }; instance?: { state?: string } };
    let qr: string | null = null;
    if (!(await this.exists(instance))) {
      const r = await this.http<QrBody>('POST', '/instance/create', {
        instanceName: instance.externalName,
        integration: 'WHATSAPP-BAILEYS',
        qrcode: true,
        groupsIgnore: true,
        rejectCall: false,
        alwaysOnline: false,
        readMessages: false,
        syncFullHistory: false,
      });
      if (r.status >= 300) throw new ProviderError(`Evolution no pudo crear la instancia: ${errorText(r.body) || r.status}`, false);
      qr = r.body?.qrcode?.base64 ?? null;
    }
    await this.ensureWebhook(instance);
    if (!qr) {
      const c = await this.http<QrBody>('GET', `/instance/connect/${this.name(instance)}`);
      if (c.status >= 300) throw new ProviderError(`Evolution no entregó el código QR: ${errorText(c.body) || c.status}`, true);
      if (c.body?.instance?.state === 'open') {
        return { state: 'CONNECTED', qr: null, qrExpiresInSec: null, simulated: false };
      }
      qr = c.body?.base64 ?? null;
    }
    if (!qr) {
      // Sin QR puede significar que ya está conectada: se confirma con el estado real.
      const st = await this.getState(instance);
      if (st.state === 'CONNECTED') return { state: 'CONNECTED', qr: null, qrExpiresInSec: null, simulated: false };
      throw new ProviderError('Evolution todavía no generó el código QR. Intenta de nuevo en unos segundos.', true);
    }
    return { state: 'PENDING_LINK', qr, qrExpiresInSec: QR_TTL_SEC, simulated: false };
  }

  async getState(instance: WhatsAppInstance): Promise<StateResult> {
    if (!instance.externalName) return { state: 'DISCONNECTED', phoneNumber: instance.phoneNumber, simulated: false };
    const r = await this.http<{ instance?: { state?: string } }>('GET', `/instance/connectionState/${this.name(instance)}`);
    if (r.status === 404) return { state: 'DISCONNECTED', phoneNumber: instance.phoneNumber, simulated: false };
    if (r.status >= 300) throw new ProviderError(`Evolution no informó el estado: ${errorText(r.body) || r.status}`, true);
    const state = this.mapState(r.body?.instance?.state);
    // Un "connecting" sin vinculación en curso equivale a desconectada para el usuario.
    const effective: InstanceState = state === 'PENDING_LINK' && instance.status !== 'PENDING_LINK' && instance.status !== 'CONNECTED' ? 'DISCONNECTED' : state;
    const phone = effective === 'CONNECTED' ? ((await this.ownerPhone(instance).catch(() => null)) ?? instance.phoneNumber) : instance.phoneNumber;
    return { state: effective, phoneNumber: phone, simulated: false };
  }

  async reconnect(instance: WhatsAppInstance): Promise<StateResult> {
    if (!(await this.exists(instance))) return { state: 'DISCONNECTED', phoneNumber: instance.phoneNumber, simulated: false };
    await this.ensureWebhook(instance);
    await this.http('GET', `/instance/connect/${this.name(instance)}`);
    // Si la sesión sigue válida vuelve a "open" en segundos; si no, pide QR → hay que vincular de nuevo.
    await new Promise((r) => setTimeout(r, 3000));
    const st = await this.getState({ ...instance, status: 'CONNECTED' });
    return st.state === 'CONNECTED' ? st : { state: 'DISCONNECTED', phoneNumber: instance.phoneNumber, simulated: false };
  }

  async disconnect(instance: WhatsAppInstance): Promise<void> {
    if (!instance.externalName) return;
    const r = await this.http('DELETE', `/instance/logout/${this.name(instance)}`);
    // 400/404 = ya no estaba conectada: no es un error para el usuario.
    if (r.status >= 300 && r.status !== 400 && r.status !== 404) {
      throw new ProviderError(`Evolution no pudo cerrar la sesión: ${errorText(r.body) || r.status}`, true);
    }
  }

  async remove(instance: WhatsAppInstance): Promise<void> {
    if (!instance.externalName) return;
    await this.disconnect(instance).catch(() => undefined);
    await this.http('DELETE', `/instance/delete/${this.name(instance)}`);
  }

  async fetchMedia(instance: WhatsAppInstance, externalId: string): Promise<{ base64: string; mime: string | null; name: string | null }> {
    const r = await this.http<{ base64?: string; mimetype?: string; fileName?: string }>(
      'POST',
      `/chat/getBase64FromMediaMessage/${this.name(instance)}`,
      { message: { key: { id: externalId } }, convertToMp4: false },
    );
    if (r.status < 300 && r.body?.base64) return { base64: r.body.base64, mime: r.body.mimetype ?? null, name: r.body.fileName ?? null };
    throw new ProviderError(`No se pudo descargar el archivo${errorText(r.body) ? `: ${errorText(r.body)}` : '.'}`, r.status >= 500);
  }

  /**
   * Evolution guarda cada mensaje con su clave original: si alguno del chat "<lid>@lid" trajo el número
   * alternativo (remoteJidAlt), ese es el número real del contacto.
   */
  async resolveLid(instance: WhatsAppInstance, lid: string): Promise<string | null> {
    type Rec = { key?: { remoteJid?: string; remoteJidAlt?: string } };
    const r = await this.http<{ messages?: { records?: Rec[] } }>('POST', `/chat/findMessages/${this.name(instance)}`, {
      where: { key: { remoteJid: `${lid}@lid` } },
      offset: 100,
      page: 1,
    });
    if (r.status >= 300) return null;
    for (const rec of r.body?.messages?.records ?? []) {
      const alt = rec.key?.remoteJidAlt;
      if (alt && alt.endsWith('@s.whatsapp.net')) return jidToPhone(alt);
    }
    return null;
  }

  async lidReceiptIds(instance: WhatsAppInstance, lid: string): Promise<string[]> {
    const r = await this.http<{ keyId?: string; fromMe?: boolean }[]>('POST', `/chat/findStatusMessage/${this.name(instance)}`, {
      where: { remoteJid: `${lid}@lid` },
      offset: 200,
      page: 1,
    });
    if (r.status >= 300 || !Array.isArray(r.body)) return [];
    return [...new Set(r.body.filter((u) => u.fromMe !== false && u.keyId).map((u) => u.keyId as string))];
  }

  async fetchRecentMessages(instance: WhatsAppInstance, since: Date, page: number): Promise<{ records: unknown[]; pages: number }> {
    const r = await this.http<{ messages?: { records?: unknown[]; pages?: number } }>('POST', `/chat/findMessages/${this.name(instance)}`, {
      where: { messageTimestamp: { gte: since.toISOString(), lte: new Date(Date.now() + 60_000).toISOString() } },
      offset: 100,
      page,
    });
    if (r.status >= 300) throw new ProviderError(`Evolution no entregó el historial: ${errorText(r.body) || r.status}`, true);
    return { records: r.body?.messages?.records ?? [], pages: r.body?.messages?.pages ?? 1 };
  }

  async send(instance: WhatsAppInstance, message: OutgoingMessage): Promise<SendResult> {
    let r: HttpResult<{ key?: { id?: string } }>;
    if (message.type === 'TEXT') {
      r = await this.http('POST', `/message/sendText/${this.name(instance)}`, { number: message.to, text: message.body ?? '' });
    } else if (message.type === 'IMAGE' || message.type === 'DOCUMENT') {
      if (!message.mediaBase64) throw new ProviderError('El archivo adjunto ya no está disponible.', false);
      r = await this.http('POST', `/message/sendMedia/${this.name(instance)}`, {
        number: message.to,
        mediatype: message.type === 'IMAGE' ? 'image' : 'document',
        mimetype: message.mediaMime ?? (message.type === 'IMAGE' ? 'image/jpeg' : 'application/pdf'),
        caption: message.body ?? '',
        media: message.mediaBase64,
        fileName: message.mediaName ?? (message.type === 'IMAGE' ? 'imagen.jpg' : 'documento.pdf'),
      });
    } else {
      throw new ProviderError('Este tipo de mensaje aún no se puede enviar por Evolution.', false);
    }
    if (r.status < 300 && r.body?.key?.id) {
      return { status: 'SENT', externalId: r.body.key.id, simulated: false };
    }
    const detail = errorText(r.body);
    if (r.status === 400 && /"exists":\s*false/.test(detail)) {
      throw new ProviderError('El número de destino no tiene WhatsApp.', false);
    }
    if (r.status === 400 || r.status === 404) {
      throw new ProviderError(`Evolution rechazó el envío: ${detail || r.status}`, false);
    }
    // 5xx (p. ej. sesión reconectando): reintentable.
    throw new ProviderError(`Evolution no pudo enviar el mensaje${detail ? `: ${detail}` : ''}.`, true);
  }
}
