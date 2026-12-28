import { z } from 'zod';
import { paginationSchema } from '../../shared/pagination';
import { loyaltyBranchSchema, loyaltyGlobalSchema } from './loyalty-config';

/**
 * Configuración y administración avanzada (T7).
 * - El estado del programa (programStatus) NO se edita aquí: solo por la acción protegida de inicio/suspensión.
 * - Guardar configuración no conecta nada con la operación: las reglas quedan preparadas.
 */
export const generalInputSchema = loyaltyGlobalSchema.shape.general.omit({ programStatus: true }).extend({
  startAt: z.string().datetime({ offset: true }).nullable(),
});
export type GeneralInput = z.infer<typeof generalInputSchema>;

export const redemptionInputSchema = loyaltyGlobalSchema.shape.redemption.superRefine((v, ctx) => {
  if (v.maxPointsPerOperation !== null && v.maxPointsPerOperation < v.minPoints) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxPointsPerOperation'], message: 'El máximo por operación no puede ser menor que el mínimo para canjear' });
  }
});
export type RedemptionInput = z.infer<typeof redemptionInputSchema>;

export const expirationInputSchema = loyaltyGlobalSchema.shape.expiration.superRefine((v, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (v.mode === 'FROM_ACCRUAL' && !v.validityMonths) issue('validityMonths', 'Indica la vigencia en meses desde la acumulación');
  if (v.mode === 'INACTIVITY' && !v.inactivityMonths) issue('inactivityMonths', 'Indica los meses de inactividad');
  if (v.mode === 'FIXED_DATE' && !v.fixedDate) issue('fixedDate', 'Indica la fecha de vencimiento');
});
export type ExpirationInput = z.infer<typeof expirationInputSchema>;

/** Configuración por sucursal: acumulación, restricciones de canje y disponibilidad de beneficios. */
export const branchConfigInputSchema = loyaltyBranchSchema;
export type BranchConfigInput = z.infer<typeof branchConfigInputSchema>;

const masterKey = z
  .string()
  .min(8, 'La clave maestra debe tener al menos 8 caracteres')
  .max(64)
  .regex(/[A-Za-z]/, 'La clave maestra debe incluir letras')
  .regex(/\d/, 'La clave maestra debe incluir números');

export const masterKeySetSchema = z
  .object({ accountPassword: z.string().min(1, 'Escribe tu contraseña de acceso').max(200), newKey: masterKey, confirmKey: z.string().max(64) })
  .refine((v) => v.newKey === v.confirmKey, { path: ['confirmKey'], message: 'La confirmación no coincide con la nueva clave' });
export type MasterKeySetInput = z.infer<typeof masterKeySetSchema>;

export const masterKeyVerifySchema = z.object({ key: z.string().min(1, 'Escribe la clave maestra').max(64) });

/** Vista previa de un reinicio (no se ejecuta en esta fase). */
export const resetPreviewSchema = z
  .object({
    scope: z.enum(['ALL', 'GUEST', 'TIER']),
    guestId: z.string().trim().min(1).max(60).nullable().optional(),
    tierId: z.string().trim().min(1).max(60).nullable().optional(),
    target: z.enum(['REDEEMABLE', 'CATEGORY', 'BOTH']),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'GUEST' && !v.guestId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['guestId'], message: 'Elige el cliente' });
    if (v.scope === 'TIER' && !v.tierId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tierId'], message: 'Elige el nivel' });
  });
export type ResetPreviewInput = z.infer<typeof resetPreviewSchema>;

/** Vista previa de un ajuste manual (no se ejecuta en esta fase). */
export const adjustmentPreviewSchema = z.object({
  guestId: z.string().trim().min(1, 'Elige el cliente').max(60),
  points: z.number().int().min(-10_000_000).max(10_000_000).refine((n) => n !== 0, 'Los puntos del ajuste no pueden ser 0'),
  target: z.enum(['REDEEMABLE', 'CATEGORY']),
});
export type AdjustmentPreviewInput = z.infer<typeof adjustmentPreviewSchema>;

export const historyQuerySchema = paginationSchema;
export type HistoryQuery = z.infer<typeof historyQuerySchema>;
