/**
 * Métodos de pago (catálogo único del PMS). YAPE y PLIN son billeteras separadas (para rastrear el
 * destino del pago por banco). OTHER = «Otros» (medio distinto a los anteriores).
 *
 * WALLET es HISTÓRICO: hasta el 11/08/2026 registraba los cobros por Yape/Plin (antes de separar
 * YAPE y PLIN). Se conserva para leer esos registros y ya no se ofrece al cobrar.
 */
// VUELTO = pago con el saldo de vuelto pendiente de la estancia (no ingresa efectivo nuevo; el dinero
// ya estaba en el cajón). Se excluye del efectivo esperado (el arqueo solo cuenta CASH) pero cuenta
// como ingreso por concepto.
export const PAYMENT_METHODS = ['CASH', 'CARD', 'TRANSFER', 'YAPE', 'PLIN', 'OTHER', 'WALLET', 'VUELTO'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Medios que se pueden elegir al cobrar (Caja, Reservas, Recepción, Check-in). Sin WALLET ni VUELTO. */
export const SELECTABLE_PAYMENT_METHODS = ['CASH', 'YAPE', 'CARD', 'TRANSFER', 'PLIN', 'OTHER'] as const;
export type SelectablePaymentMethod = (typeof SELECTABLE_PAYMENT_METHODS)[number];

/** Medios que no son efectivo (se concilian contra el banco/proveedor). */
export const VIRTUAL_PAYMENT_METHODS = ['CARD', 'TRANSFER', 'YAPE', 'PLIN', 'OTHER', 'WALLET'] as const;

/** Etiquetas visibles de cada método (incluye el histórico WALLET). */
export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Efectivo', CARD: 'Tarjeta', TRANSFER: 'Transferencia', YAPE: 'Yape', PLIN: 'Plin', OTHER: 'Otros',
  WALLET: 'Yape/Plin (hasta ago-2026)', VUELTO: 'Vuelto', RESERVA: 'Prepago de reserva',
};

/** Métodos que exigen código de operación/verificación (todos menos efectivo y vuelto). */
export function requiresReference(method: string): boolean {
  return method !== 'CASH' && method !== 'VUELTO';
}

/** Mensaje único para el código de operación obligatorio. */
export const PAYMENT_REFERENCE_REQUIRED = 'El código de operación es obligatorio para pagos con Yape, Plin, Transferencia, Tarjeta u Otros.';

/** Refinamiento Zod para un pago { method, reference? }: exige referencia si el método no es efectivo. */
export function hasRequiredReference(p: { method: string; reference?: string | null }): boolean {
  return !requiresReference(p.method) || !!(p.reference && p.reference.trim());
}
