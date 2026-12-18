/**
 * RIZZOS — Avisos al administrador (R5), LEGADO.
 *
 * El teléfono del administrador (`notify.adminPhone`) se migró a «Notificaciones Internas»
 * (modules/whatsapp/events): al leer la configuración de eventos por primera vez se agrega como
 * destinatario de «Solicitud de productos». Las solicitudes ahora notifican con `waEvents.notify`.
 */

/** Setting key (por sucursal) con el teléfono del administrador (legado; fuente de la migración). */
export const ADMIN_PHONE_KEY = 'notify.adminPhone';
