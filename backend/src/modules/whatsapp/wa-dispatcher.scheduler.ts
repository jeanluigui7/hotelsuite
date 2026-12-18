import { logger } from '../../config/logger';
import { waMessagingService } from './wa-messaging.service';
import { waEvents } from './events/wa-events.service';
import { waRepository } from './wa.repository';
import { waWebhookService } from './wa-webhook.service';

/** Ventana de la recuperación periódica y de la primera pasada al arrancar el backend. */
const SYNC_EVERY_MS = 10 * 60_000;
const SYNC_WINDOW_MS = 6 * 3600_000;
const SYNC_STARTUP_WINDOW_MS = 7 * 24 * 3600_000;

/** Recupera mensajes que no llegaron por webhook y resuelve contactos LID pendientes. */
async function syncAll(windowMs: number): Promise<void> {
  const since = new Date(Date.now() - windowMs);
  for (const instance of await waRepository.connectedEvolutionInstances()) {
    try {
      const r = await waWebhookService.sync(instance, since);
      if (r.imported > 0) logger.info({ instanceId: instance.id, ...r }, 'wa/sync: mensajes recuperados');
    } catch (err) {
      logger.warn({ err, instanceId: instance.id }, 'wa/sync: recuperación fallida');
    }
  }
  const resolved = await waWebhookService.resolvePendingLids();
  if (resolved > 0) logger.info({ resolved }, 'wa/sync: contactos LID resueltos');
}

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

  // Recuperación de mensajes (webhook perdido, caída del servidor, remitentes LID).
  let syncing = false;
  const runSync = (windowMs: number): void => {
    if (syncing) return;
    syncing = true;
    syncAll(windowMs)
      .catch((err) => logger.warn({ err }, 'wa sync failed'))
      .finally(() => {
        syncing = false;
      });
  };
  setTimeout(() => runSync(SYNC_STARTUP_WINDOW_MS), 30_000).unref();
  setInterval(() => runSync(SYNC_WINDOW_MS), SYNC_EVERY_MS).unref();
}
