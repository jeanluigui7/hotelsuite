import { z } from 'zod';

/**
 * Configuración del programa de fidelización.
 *
 * GLOBAL (`loyalty.config`, una sola fila con branchId NULL) — decisión del usuario 2026-12-27:
 *   estado/activación del programa, equivalencia de puntos a soles, niveles y caducidad.
 * POR SUCURSAL (`loyalty.branch`): reglas de acumulación, tarifas/productos/servicios participantes y
 *   disponibilidad de beneficios (recompensas y promociones llevan su propio branchId).
 *
 * El programa nace DESACTIVADO. Los valores que el usuario debe aprobar (equivalencia, puntos por sol,
 * vigencia) quedan en `null` = «pendiente de aprobación» en vez de inventar cifras.
 */

const intOrNull = (min: number, max: number) => z.number().int().min(min).max(max).nullable();

export const loyaltyGlobalSchema = z.object({
  general: z.object({
    /** NOT_STARTED = estructura lista, sin inicio formal · ACTIVE · SUSPENDED. Solo cambia por clave maestra (T7). */
    programStatus: z.enum(['NOT_STARTED', 'ACTIVE', 'SUSPENDED']),
    startAt: z.string().datetime().nullable(),
    accrualEnabled: z.boolean(),
    redemptionEnabled: z.boolean(),
    levelsEnabled: z.boolean(),
    tierDiscountsEnabled: z.boolean(),
    showBadges: z.boolean(),
  }),
  redemption: z.object({
    /** Equivalencia: cuántos puntos equivalen a S/ 1. null = pendiente de aprobación. */
    pointsPerSol: intOrNull(1, 1_000_000),
    minPoints: z.number().int().min(0).max(10_000_000),
    maxPointsPerOperation: intOrNull(1, 10_000_000),
    /** % máximo del importe que puede cubrirse con puntos. */
    maxPercentOfAmount: z.number().min(0).max(100),
    combinableWithDiscounts: z.boolean(),
    combinableWithPromotions: z.boolean(),
  }),
  expiration: z.object({
    mode: z.enum(['NONE', 'FROM_ACCRUAL', 'INACTIVITY', 'FIXED_DATE', 'CALENDAR_YEAR_END']),
    validityMonths: intOrNull(1, 120),
    inactivityMonths: intOrNull(1, 120),
    /** Fecha fija de vencimiento (AAAA-MM-DD) para el modo FIXED_DATE. */
    fixedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    warnDaysBefore: z.number().int().min(0).max(365),
  }),
  levels: z.object({
    /** Los niveles se evalúan por PUNTOS DE CATEGORÍA (canjear no hace perder el nivel). */
    upgrade: z.enum(['IMMEDIATE', 'ON_REEVALUATION']),
    downgrade: z.enum(['NEVER', 'ON_REEVALUATION']),
    retentionMonths: intOrNull(1, 120),
    reevaluation: z.enum(['NONE', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL']),
  }),
});
export type LoyaltyGlobalConfig = z.infer<typeof loyaltyGlobalSchema>;

export const ACCRUAL_OPERATIONS = ['RENTAL', 'RENEWAL', 'RESERVATION', 'PRODUCT_SALE', 'SERVICE'] as const;

export const loyaltyBranchSchema = z.object({
  accrual: z.object({
    /** Puntos por cada S/ 1 elegible. null = pendiente de aprobación. */
    pointsPerSol: z.number().min(0).max(1000).nullable(),
    operations: z.record(z.enum(ACCRUAL_OPERATIONS), z.boolean()),
    applyTierMultiplier: z.boolean(),
    rounding: z.enum(['FLOOR', 'ROUND', 'CEIL']),
    maxPointsPerOperation: intOrNull(1, 10_000_000),
    maxPointsPerDay: intOrNull(1, 10_000_000),
    /** Base de cálculo: importe pagado neto o precio de lista (definición final pendiente). */
    baseAmount: z.enum(['NET_PAID', 'LIST_PRICE']),
    excludeDiscountedAmount: z.boolean(),
    excludePromotionAmount: z.boolean(),
    excludeRedeemedAmount: z.boolean(),
    participatingRateIds: z.array(z.string()).max(500),
    participatingProductIds: z.array(z.string()).max(2000),
    participatingServiceIds: z.array(z.string()).max(2000),
  }),
  /** Restricciones de canje en la sucursal: tarifas, productos y servicios donde NO se podrán usar puntos. */
  redemption: z.object({
    excludedRateIds: z.array(z.string()).max(500),
    excludedProductIds: z.array(z.string()).max(2000),
    excludedServiceIds: z.array(z.string()).max(2000),
  }),
  benefits: z.object({
    rewardsAvailable: z.boolean(),
    promotionsAvailable: z.boolean(),
  }),
});
export type LoyaltyBranchConfig = z.infer<typeof loyaltyBranchSchema>;

export const DEFAULT_GLOBAL_CONFIG: LoyaltyGlobalConfig = {
  general: {
    programStatus: 'NOT_STARTED', startAt: null, accrualEnabled: false, redemptionEnabled: false,
    levelsEnabled: false, tierDiscountsEnabled: false, showBadges: false,
  },
  redemption: { pointsPerSol: null, minPoints: 0, maxPointsPerOperation: null, maxPercentOfAmount: 100, combinableWithDiscounts: false, combinableWithPromotions: false },
  expiration: { mode: 'NONE', validityMonths: null, inactivityMonths: null, fixedDate: null, warnDaysBefore: 30 },
  levels: { upgrade: 'IMMEDIATE', downgrade: 'NEVER', retentionMonths: null, reevaluation: 'NONE' },
};

export const DEFAULT_BRANCH_CONFIG: LoyaltyBranchConfig = {
  accrual: {
    pointsPerSol: null,
    operations: { RENTAL: false, RENEWAL: false, RESERVATION: false, PRODUCT_SALE: false, SERVICE: false },
    applyTierMultiplier: true, rounding: 'FLOOR', maxPointsPerOperation: null, maxPointsPerDay: null,
    baseAmount: 'NET_PAID', excludeDiscountedAmount: false, excludePromotionAmount: false, excludeRedeemedAmount: false,
    participatingRateIds: [], participatingProductIds: [], participatingServiceIds: [],
  },
  redemption: { excludedRateIds: [], excludedProductIds: [], excludedServiceIds: [] },
  benefits: { rewardsAvailable: false, promotionsAvailable: false },
};

/** Fusiona lo guardado con los defaults por sección (campos nuevos toman su default); inválido → defaults. */
export function mergeSections<T extends Record<string, unknown>>(raw: string | null, defaults: T, schema: z.ZodType<T>): T {
  if (!raw) return defaults;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const merged: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(defaults)) {
      const v = obj[k];
      merged[k] = { ...(def as object), ...(v && typeof v === 'object' && !Array.isArray(v) ? (v as object) : {}) };
    }
    const parsed = schema.safeParse(merged);
    return parsed.success ? parsed.data : defaults;
  } catch {
    return defaults;
  }
}

/** ¿El programa está formalmente iniciado y activo? (no basta con tener la estructura). */
export function programActive(cfg: LoyaltyGlobalConfig): boolean {
  return cfg.general.programStatus === 'ACTIVE';
}
