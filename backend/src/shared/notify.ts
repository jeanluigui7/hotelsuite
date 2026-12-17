/**
 * RIZZOS — Avisos al administrador (R5).
 *
 * Notificación best-effort por WhatsApp cuando ocurren solicitudes operativas
 * (pedido de ropa de Limpieza, pedido de productos de Recepción). Pasa por el SERVICIO CENTRAL
 * de mensajería (historial, instancia conectada, reintentos); con el proveedor Mock queda SIMULADO.
 *
 * Nunca lanza: si no hay teléfono configurado o el envío falla, la operación principal continúa.
 */
import { prisma } from '../config/prisma';
import { logger } from '../config/logger';

/** Setting key (por sucursal) con el teléfono del administrador a notificar. */
export const ADMIN_PHONE_KEY = 'notify.adminPhone';

async function adminPhone(branchId: string): Promise<string | null> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key: ADMIN_PHONE_KEY } } });
  const v = (s?.value ?? '').trim();
  return v || null;
}

/** Envía un aviso al administrador de la sucursal. Best-effort: cualquier error se registra y se ignora. */
export async function notifyAdmin(branchId: string, body: string, eventKey = 'ADMIN_NOTICE'): Promise<void> {
  try {
    const to = await adminPhone(branchId);
    if (!to) return; // sin teléfono configurado → no se notifica
    // Import diferido: evita un ciclo shared ↔ módulo whatsapp.
    const { waMessagingService } = await import('../modules/whatsapp/wa-messaging.service');
    await waMessagingService.enqueue({ branchId, to, body, origin: 'NOTIFICATION', eventKey });
  } catch (err) {
    logger.warn({ err }, 'notifyAdmin: aviso no enviado');
  }
}
