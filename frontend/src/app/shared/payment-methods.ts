/**
 * Catálogo único de medios de pago del PMS (mismo que el backend `shared/payments.ts`).
 * Se usa en Caja, Reservas, Recepción y Check-in.
 *
 * WALLET es HISTÓRICO: hasta el 11/08/2026 registraba los cobros por Yape/Plin (antes de separar
 * YAPE y PLIN). Se muestra al leer esos registros, pero ya no se ofrece al cobrar.
 */
export type SelectablePaymentMethod = 'CASH' | 'YAPE' | 'CARD' | 'TRANSFER' | 'PLIN' | 'OTHER';

/** Medios que se ofrecen al cobrar, en el orden de Caja. */
export const PAYMENT_METHOD_OPTIONS: { label: string; value: SelectablePaymentMethod }[] = [
  { label: 'Efectivo', value: 'CASH' },
  { label: 'Yape', value: 'YAPE' },
  { label: 'Tarjeta', value: 'CARD' },
  { label: 'Transferencia', value: 'TRANSFER' },
  { label: 'Plin', value: 'PLIN' },
  { label: 'Otros', value: 'OTHER' },
];

/** Etiquetas visibles (incluye históricos y métodos internos). */
export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Efectivo',
  CARD: 'Tarjeta',
  TRANSFER: 'Transferencia',
  YAPE: 'Yape',
  PLIN: 'Plin',
  OTHER: 'Otros',
  WALLET: 'Yape/Plin (hasta ago-2026)',
  VUELTO: 'Vuelto',
  RESERVA: 'Prepago de reserva',
};

export function paymentMethodLabel(method: string | null | undefined): string {
  if (!method) return '—';
  return PAYMENT_METHOD_LABELS[method] ?? method;
}

/** Todos los medios exigen código de operación salvo efectivo (y vuelto). */
export function paymentRequiresReference(method: string): boolean {
  return method !== 'CASH' && method !== 'VUELTO';
}
