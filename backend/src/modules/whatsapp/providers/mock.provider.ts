/**
 * Proveedor MOCK: simula WhatsApp para probar el módulo sin enviar NADA real.
 * - La vinculación es una simulación explícita (no hay QR): el usuario confirma «Simular vinculación».
 * - Los envíos quedan en estado SIMULATED (nunca SENT/DELIVERED reales).
 * - Gancho de prueba de errores: un destino que termina en 0000 falla (reintentable), para probar
 *   reintentos y el historial de errores sin depender de un proveedor real.
 */
import { randomUUID } from 'crypto';
import type { WhatsAppInstance } from '@prisma/client';
import { ProviderError, type LinkResult, type OutgoingMessage, type SendResult, type StateResult, type WaProvider, type InstanceState } from './wa-provider';

/** Número de prueba que se asigna al confirmar la vinculación simulada si la instancia no definió uno. */
export const MOCK_DEFAULT_PHONE = '51900000000';
/** Sufijo de destino que provoca un fallo simulado. */
export const MOCK_FAIL_SUFFIX = '0000';

export class MockProvider implements WaProvider {
  readonly kind = 'mock' as const;
  readonly label = 'Mock (local)';

  async link(): Promise<LinkResult> {
    return { state: 'PENDING_LINK', qr: null, qrExpiresInSec: null, simulated: true };
  }

  async getState(instance: WhatsAppInstance): Promise<StateResult> {
    return { state: instance.status as InstanceState, phoneNumber: instance.phoneNumber, simulated: true };
  }

  async reconnect(instance: WhatsAppInstance): Promise<StateResult> {
    // Solo reconecta una sesión que ya fue vinculada alguna vez; si no, hay que vincular.
    const linked = !!instance.lastConnectedAt;
    return { state: linked ? 'CONNECTED' : 'PENDING_LINK', phoneNumber: instance.phoneNumber, simulated: true };
  }

  async disconnect(): Promise<void> {
    /* nada que cerrar en la simulación */
  }

  async send(_instance: WhatsAppInstance, message: OutgoingMessage): Promise<SendResult> {
    if (message.to.endsWith(MOCK_FAIL_SUFFIX)) {
      throw new ProviderError(`Fallo simulado: los destinos que terminan en ${MOCK_FAIL_SUFFIX} fallan a propósito en Mock.`, true);
    }
    return { status: 'SIMULATED', externalId: `mock-${randomUUID()}`, simulated: true };
  }

  /** Confirma la vinculación simulada (solo Mock). */
  confirmSimulatedLink(instance: WhatsAppInstance): StateResult {
    return { state: 'CONNECTED', phoneNumber: instance.phoneNumber || MOCK_DEFAULT_PHONE, simulated: true };
  }
}
