import { logger } from '../../config/logger';
import { waMessagingService } from './wa-messaging.service';
import { waEvents } from './events/wa-events.service';

/**
 * Despachador de WhatsApp: cada 30 s reintenta los mensajes pendientes vencidos y recupera los que
 * quedaron a medio procesar (p. ej. por un reinicio del backend). Los envíos normales salen al
 * instante desde `enqueue`; esto es la red de seguridad.
 */
export function startWaDispatcherScheduler(): void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await waMessagingService.processDue();
    } catch (err) {
      logger.warn({ err }, 'wa dispatcher tick failed');
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), 30_000).unref();

  // Recordatorio de salida: revisa cada minuto las estadías por vencer (idempotente por salida).
  let scanning = false;
  setInterval(() => {
    if (scanning) return;
    scanning = true;
    waEvents
      .scanCheckoutReminders()
      .catch((err) => logger.warn({ err }, 'wa checkout reminder scan failed'))
      .finally(() => {
        scanning = false;
      });
  }, 60_000).unref();
}
