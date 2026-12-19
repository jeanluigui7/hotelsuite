/**
 * Contrato ÚNICO de proveedor de WhatsApp. El resto del PMS nunca llama endpoints de un proveedor
 * concreto (Evolution API, etc.): solo usa esta interfaz a través del servicio central de mensajería.
 */
import type { WhatsAppInstance } from '@prisma/client';

export type ProviderKind = 'mock' | 'evolution';
export type InstanceState = 'DISCONNECTED' | 'CONNECTING' | 'PENDING_LINK' | 'CONNECTED' | 'ERROR';
export type MessageType = 'TEXT' | 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'LOCATION';

export interface LinkResult {
  state: InstanceState;
  /** QR real del proveedor (data URL / código). En Mock es null: la vinculación es una simulación explícita. */
  qr: string | null;
  /** Segundos de vigencia del QR, si el proveedor lo informa. */
  qrExpiresInSec: number | null;
  simulated: boolean;
}

export interface StateResult {
  state: InstanceState;
  phoneNumber: string | null;
  simulated: boolean;
}

export interface OutgoingMessage {
  to: string; // E.164 sin '+'
  type: MessageType;
  body: string | null;
  mediaUrl?: string | null;
  mediaName?: string | null;
  mediaMime?: string | null;
  /** Contenido del adjunto en base64 (sin prefijo data:). */
  mediaBase64?: string | null;
  location?: { latitude: number; longitude: number; name?: string; address?: string } | null;
}

export interface SendResult {
  /** SIMULATED = no salió a WhatsApp (Mock). SENT = aceptado por el proveedor real. */
  status: 'SIMULATED' | 'SENT';
  externalId: string;
  simulated: boolean;
}

/** Error de envío con indicación de si conviene reintentar. */
export class ProviderError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

export interface WaProvider {
  readonly kind: ProviderKind;
  /** Nombre visible del proveedor. */
  readonly label: string;
  /** Inicia la vinculación (QR real o simulación). */
  link(instance: WhatsAppInstance): Promise<LinkResult>;
  /** Estado de conexión según el proveedor (fuente de verdad: nunca se marca CONNECTED sin confirmación). */
  getState(instance: WhatsAppInstance): Promise<StateResult>;
  /** Reintenta la conexión de una sesión ya vinculada. */
  reconnect(instance: WhatsAppInstance): Promise<StateResult>;
  /** Cierra la sesión en el proveedor. */
  disconnect(instance: WhatsAppInstance): Promise<void>;
  send(instance: WhatsAppInstance, message: OutgoingMessage): Promise<SendResult>;
  /** Descarga el archivo de un mensaje RECIBIDO (imagen, documento, audio). Opcional. */
  fetchMedia?(instance: WhatsAppInstance, externalId: string): Promise<{ base64: string; mime: string | null; name: string | null }>;
  /**
   * Número real de un identificador anónimo (LID) de WhatsApp, buscándolo en los mensajes que el
   * proveedor guardó con ambos datos. null si todavía no se conoce. Opcional.
   */
  resolveLid?(instance: WhatsAppInstance, lid: string): Promise<string | null>;
  /** Ids de los mensajes propios cuyos acuses de entrega llegaron desde ese LID. Opcional. */
  lidReceiptIds?(instance: WhatsAppInstance, lid: string): Promise<string[]>;
  /**
   * Mensajes que el proveedor recibió/envió desde `since` (más recientes primero, por páginas), con el
   * mismo formato que el webhook. Sirve para recuperar lo que no llegó por webhook. Opcional.
   */
  fetchRecentMessages?(instance: WhatsAppInstance, since: Date, page: number): Promise<{ records: unknown[]; pages: number }>;
  /** Borra la sesión en el proveedor al eliminar la instancia (opcional). */
  remove?(instance: WhatsAppInstance): Promise<void>;
}
