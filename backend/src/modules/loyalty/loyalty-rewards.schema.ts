import { z } from 'zod';
import { paginationSchema } from '../../shared/pagination';
import { REWARD_TYPES } from './loyalty.constants';

const id = z.string().trim().min(1).max(60);
const optId = id.nullable().optional();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');

/** Compatibilidad con otros beneficios (se guarda en compatibilityJson; combinable = alguna activa). */
export const compatibilitySchema = z.object({
  withPromotions: z.boolean().default(false),
  withTierDiscount: z.boolean().default(false),
  withOtherRewards: z.boolean().default(false),
});
export type RewardCompatibility = z.infer<typeof compatibilitySchema>;

/**
 * Recompensa del catálogo (T5). Definirla NO ejecuta canjes: el canje real se conecta al activar el programa.
 * `branchId` null = disponible en todas las sucursales (sin productos/tarifas/servicios, que son por sucursal).
 */
export const rewardInputSchema = z
  .object({
    branchId: optId,
    name: z.string().trim().min(1, 'El nombre es obligatorio').max(100),
    description: z.string().trim().max(1000).nullable().optional(),
    type: z.enum(REWARD_TYPES),
    pointsCost: z.number().int().min(1, 'Los puntos necesarios deben ser al menos 1').max(10_000_000),
    value: z.number().min(0).max(1_000_000).nullable().optional(),
    productId: optId,
    rateId: optId,
    serviceConceptId: optId,
    roomTypeId: optId,
    tierIds: z.array(id).max(50).default([]),
    validFrom: isoDate.nullable().optional(),
    validTo: isoDate.nullable().optional(),
    available: z.boolean().default(true),
    usageLimitTotal: z.number().int().min(1).max(10_000_000).nullable().optional(),
    usageLimitPerGuest: z.number().int().min(1).max(10_000).nullable().optional(),
    restrictions: z.string().trim().max(2000).nullable().optional(),
    compatibility: compatibilitySchema.default({}),
    status: z.enum(['active', 'inactive']).default('inactive'),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    const needValue = (msg: string) => { if (v.value === null || v.value === undefined || v.value <= 0) issue('value', msg); };
    switch (v.type) {
      case 'POINTS_TO_CASH': needValue('Indica cuántos soles equivale la recompensa'); break;
      case 'FIXED_DISCOUNT': needValue('Indica el monto del descuento en soles'); break;
      case 'PERCENT_DISCOUNT':
        needValue('Indica el porcentaje de descuento');
        if ((v.value ?? 0) > 100) issue('value', 'El descuento porcentual no puede superar 100 %');
        break;
      case 'FREE_PRODUCT': if (!v.productId && !v.serviceConceptId) issue('productId', 'Elige el producto o servicio de cortesía'); break;
      case 'EXTRA_TIME': needValue('Indica los minutos adicionales'); break;
      case 'FREE_STAY': if (!v.rateId && !v.roomTypeId) issue('rateId', 'Elige la tarifa o el tipo de habitación de la estadía de cortesía'); break;
      default: break;
    }
    if (v.validFrom && v.validTo && v.validTo < v.validFrom) issue('validTo', 'La vigencia «hasta» no puede ser anterior a «desde»');
    if (v.usageLimitTotal && v.usageLimitPerGuest && v.usageLimitPerGuest > v.usageLimitTotal) {
      issue('usageLimitPerGuest', 'El límite por cliente no puede superar el límite total');
    }
    if (!v.branchId && (v.productId || v.rateId || v.serviceConceptId || v.roomTypeId)) {
      issue('branchId', 'Los productos, tarifas, servicios y tipos de habitación son por sucursal: elige la sucursal de la recompensa');
    }
  });
export type RewardInput = z.infer<typeof rewardInputSchema>;

export const rewardStatusSchema = z.object({ status: z.enum(['active', 'inactive']) });

export const listRewardsQuerySchema = paginationSchema.extend({
  type: z.enum(REWARD_TYPES).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  /** Alcance: BRANCH = solo la sucursal activa · GLOBAL = todas las sucursales · vacío = ambas. */
  scope: z.enum(['BRANCH', 'GLOBAL']).optional(),
});
export type ListRewardsQuery = z.infer<typeof listRewardsQuerySchema>;

export const listRedemptionsQuerySchema = paginationSchema.extend({
  guestId: id.optional(),
  rewardId: id.optional(),
  status: z.enum(['REGISTERED', 'APPLIED', 'REVERSED']).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
export type ListRedemptionsQuery = z.infer<typeof listRedemptionsQuerySchema>;
