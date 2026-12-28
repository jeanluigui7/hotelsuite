import { z } from 'zod';
import { loyaltyGlobalSchema } from './loyalty-config';

/** Iconos de insignia permitidos (PrimeIcons). */
export const LEVEL_ICONS = ['pi-star', 'pi-star-fill', 'pi-crown', 'pi-trophy', 'pi-shield', 'pi-sparkles', 'pi-heart', 'pi-bolt', 'pi-gift', 'pi-flag'] as const;

const benefitSchema = z.object({
  id: z.string().trim().max(40).optional(),
  title: z.string().trim().min(1, 'Cada beneficio necesita un título').max(80),
  description: z.string().trim().max(300).optional().default(''),
});
export type LevelBenefit = z.infer<typeof benefitSchema>;

/** Nivel GLOBAL del Club RIZZOS (ClientTier con branchId NULL). */
export const levelInputSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre es obligatorio').max(60),
    sortOrder: z.number().int().min(1, 'La jerarquía empieza en 1').max(99),
    description: z.string().trim().max(500).nullable().optional(),
    color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Color inválido (#RRGGBB)').nullable().optional(),
    icon: z.enum(LEVEL_ICONS).nullable().optional(),
    minPoints: z.number().int().min(0).max(100_000_000),
    /** null = rango abierto («a más»). */
    maxPoints: z.number().int().min(0).max(100_000_000).nullable(),
    discountPercent: z.number().min(0).max(100),
    pointsMultiplier: z.number().min(0.1).max(10),
    benefits: z.array(benefitSchema).max(20).default([]),
    status: z.enum(['active', 'inactive']).default('active'),
  })
  .refine((v) => v.maxPoints === null || v.maxPoints >= v.minPoints, { message: 'Los puntos máximos no pueden ser menores que los mínimos', path: ['maxPoints'] });
export type LevelInput = z.infer<typeof levelInputSchema>;

export const levelStatusSchema = z.object({ status: z.enum(['active', 'inactive']) });

/** Reglas de ascenso/descenso/permanencia/reevaluación (sección `levels` de la config global). */
export const levelRulesSchema = loyaltyGlobalSchema.shape.levels.superRefine((v, ctx) => {
  if ((v.upgrade === 'ON_REEVALUATION' || v.downgrade === 'ON_REEVALUATION') && v.reevaluation === 'NONE') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reevaluation'], message: 'Si el ascenso o el descenso ocurre en la reevaluación, define su periodicidad' });
  }
  if (v.downgrade === 'NEVER' && v.retentionMonths !== null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['retentionMonths'], message: 'La permanencia mínima solo aplica cuando el nivel puede descender' });
  }
});
export type LevelRules = z.infer<typeof levelRulesSchema>;
