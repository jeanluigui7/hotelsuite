import { z } from 'zod';

/** FASE 2 · Bloque A — DTOs de custodia del efectivo, regularización y anulación/corrección de pagos de reserva. */
const motivo = (label: string) => z.string().trim().min(5, `Indica el motivo ${label} (mínimo 5 caracteres).`).max(300);
const methodEnum = z.enum(['CASH', 'CARD', 'TRANSFER', 'YAPE', 'PLIN', 'OTHER', 'WALLET']);

export const rejectReceiptSchema = z.object({ motivo: motivo('del rechazo') });
export type RejectReceiptDto = z.infer<typeof rejectReceiptSchema>;

export const linkMovementSchema = z.object({ movementId: z.string().min(1), motivo: motivo('de la vinculación') });
export type LinkMovementDto = z.infer<typeof linkMovementSchema>;

export const regularizeClosedSchema = z.object({ cashSessionId: z.string().min(1), motivo: motivo('de la regularización') });
export type RegularizeClosedDto = z.infer<typeof regularizeClosedSchema>;

export const voidRegisteredSchema = z.object({ motivo: motivo('de la anulación') });
export type VoidRegisteredDto = z.infer<typeof voidRegisteredSchema>;

export const correctRegisteredSchema = z.object({
  importe: z.coerce.number().positive(),
  medio: methodEnum,
  operacion: z.string().trim().max(120).optional().nullable(),
  motivo: motivo('de la corrección'),
});
export type CorrectRegisteredDto = z.infer<typeof correctRegisteredSchema>;

export const closedSessionsQuerySchema = z.object({ q: z.string().trim().max(20).optional() });
