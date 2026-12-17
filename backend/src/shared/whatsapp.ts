/**
 * Utilidades de plantillas de WhatsApp. El ENVÍO vive en el servicio central
 * (modules/whatsapp/wa-messaging.service.ts) detrás de la interfaz de proveedor.
 */

/** Variables disponibles para las plantillas. */
export const TEMPLATE_VARIABLES = ['cliente', 'habitacion', 'fecha', 'hotel', 'total'] as const;

/** Replaces {key} placeholders in the body with the provided values. */
export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{(\w+)\}/g, (_match, key: string) => vars[key] ?? '');
}
