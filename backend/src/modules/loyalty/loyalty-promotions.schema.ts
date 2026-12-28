import { z } from 'zod';
import { paginationSchema } from '../../shared/pagination';
import { PROMOTION_CHANNELS, PROMOTION_STATUSES } from './loyalty.constants';

const id = z.string().trim().min(1).max(60);
const optId = id.nullable().optional();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida (HH:MM)');

export const PROMOTION_AUDIENCES = ['ALL', 'NEW', 'RECURRENT', 'TIERS'] as const;
export const PROMOTION_BENEFIT_TYPES = ['PERCENT_DISCOUNT', 'FIXED_DISCOUNT', 'EXTRA_POINTS', 'POINTS_MULTIPLIER', 'EXTRA_TIME', 'FREE_PRODUCT', 'OTHER'] as const;
export type PromotionBenefitType = (typeof PROMOTION_BENEFIT_TYPES)[number];

/**
 * Condiciones combinables (se evalúan con `conditionsMatch`: ALL = todas · ANY = alguna).
 * Una condición vacía (null / false / lista vacía) no participa.
 */
export const conditionsSchema = z.object({
  /** Solo reservas hechas con anticipación (no alquiler directo en recepción). */
  reservationOnly: z.boolean().default(false),
  advance: z.object({ value: z.number().int().min(1).max(8760), unit: z.enum(['HOURS', 'DAYS']) }).nullable().default(null),
  minDeposit: z.object({ value: z.number().positive().max(1_000_000), unit: z.enum(['PERCENT', 'AMOUNT']) }).nullable().default(null),
  fullPrepayment: z.boolean().default(false),
  minRooms: z.number().int().min(1).max(500).nullable().default(null),
  minStay: z.object({ value: z.number().int().min(1).max(10_000), unit: z.enum(['NIGHTS', 'HOURS']) }).nullable().default(null),
  minAmount: z.number().positive().max(10_000_000).nullable().default(null),
  roomTypeIds: z.array(id).max(100).default([]),
  rateIds: z.array(id).max(300).default([]),
});
export type PromotionConditions = z.infer<typeof conditionsSchema>;

export const benefitSchema = z.object({
  type: z.enum(PROMOTION_BENEFIT_TYPES),
  value: z.number().min(0).max(10_000_000).nullable().optional(),
  productId: optId,
  serviceConceptId: optId,
  description: z.string().trim().max(300).nullable().optional(),
});
export type PromotionBenefit = z.infer<typeof benefitSchema>;

/** Días (0 = domingo … 6 = sábado; vacío = todos) y franja horaria opcional (puede cruzar medianoche). */
export const scheduleSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  from: hhmm.nullable().default(null),
  to: hhmm.nullable().default(null),
});
export type PromotionSchedule = z.infer<typeof scheduleSchema>;

/**
 * Promoción / campaña (T6). Motor centralizado e INDEPENDIENTE de los puntos.
 * Definirla NO la aplica: todavía no se usa en reservas, alquileres ni cobros.
 * `branchId` null = todas las sucursales (sin tarifas, tipos ni productos, que son por sucursal).
 */
export const promotionInputSchema = z
  .object({
    branchId: optId,
    name: z.string().trim().min(1, 'El nombre es obligatorio').max(100),
    description: z.string().trim().max(1000).nullable().optional(),
    code: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v),
      z.string().regex(/^[A-Z0-9_-]{3,30}$/, 'El código debe tener de 3 a 30 caracteres: letras, números, guion o guion bajo').nullable().optional(),
    ),
    status: z.enum(PROMOTION_STATUSES).default('DRAFT'),
    channels: z.array(z.enum(PROMOTION_CHANNELS)).min(1, 'Elige al menos un canal participante').max(3),
    audience: z.enum(PROMOTION_AUDIENCES).default('ALL'),
    tierIds: z.array(id).max(50).default([]),
    conditionsMatch: z.enum(['ALL', 'ANY']).default('ALL'),
    conditions: conditionsSchema.default({}),
    benefits: z.array(benefitSchema).min(1, 'Agrega al menos un beneficio').max(10),
    startsAt: isoDate.nullable().optional(),
    endsAt: isoDate.nullable().optional(),
    excludedDates: z.array(isoDate).max(366).default([]),
    schedule: scheduleSchema.default({}),
    usageLimitTotal: z.number().int().min(1).max(10_000_000).nullable().optional(),
    usageLimitPerGuest: z.number().int().min(1).max(10_000).nullable().optional(),
    combinableWithPromotions: z.boolean().default(false),
    combinableWithTierDiscount: z.boolean().default(false),
    combinableWithRedemptions: z.boolean().default(false),
    priority: z.number().int().min(0).max(100).default(0),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (v.audience === 'TIERS' && v.tierIds.length === 0) issue(['tierIds'], 'Elige al menos un nivel de fidelización');
    if (new Set(v.channels).size !== v.channels.length) issue(['channels'], 'Canal repetido');

    const seen = new Set<string>();
    v.benefits.forEach((b, i) => {
      if (seen.has(b.type)) issue(['benefits', i, 'type'], 'Cada tipo de beneficio se agrega una sola vez');
      seen.add(b.type);
      const val = b.value ?? 0;
      switch (b.type) {
        case 'PERCENT_DISCOUNT':
          if (val <= 0 || val > 100) issue(['benefits', i, 'value'], 'El descuento porcentual debe estar entre 1 y 100 %');
          break;
        case 'FIXED_DISCOUNT': if (val <= 0) issue(['benefits', i, 'value'], 'Indica el monto del descuento fijo'); break;
        case 'EXTRA_POINTS': if (val < 1 || !Number.isInteger(val)) issue(['benefits', i, 'value'], 'Indica los puntos adicionales (número entero)'); break;
        case 'POINTS_MULTIPLIER': if (val <= 1 || val > 10) issue(['benefits', i, 'value'], 'El multiplicador de puntos debe ser mayor que 1 y hasta 10'); break;
        case 'EXTRA_TIME': if (val < 1 || !Number.isInteger(val)) issue(['benefits', i, 'value'], 'Indica los minutos adicionales'); break;
        case 'FREE_PRODUCT': if (!b.productId && !b.serviceConceptId) issue(['benefits', i, 'productId'], 'Elige el producto o servicio de cortesía'); break;
        case 'OTHER': if (!b.description?.trim()) issue(['benefits', i, 'description'], 'Describe el beneficio'); break;
      }
    });

    const c = v.conditions;
    if (c.minDeposit?.unit === 'PERCENT' && c.minDeposit.value > 100) issue(['conditions', 'minDeposit'], 'El adelanto mínimo no puede superar 100 %');
    if (v.startsAt && v.endsAt && v.endsAt < v.startsAt) issue(['endsAt'], 'La fecha de finalización no puede ser anterior a la de inicio');
    if (new Set(v.excludedDates).size !== v.excludedDates.length) issue(['excludedDates'], 'Fecha excluida repetida');
    const s = v.schedule;
    if (!!s.from !== !!s.to) issue(['schedule'], 'Indica la hora de inicio y la de fin del horario (o deja ambas vacías)');
    if (s.from && s.to && s.from === s.to) issue(['schedule'], 'La hora de inicio y la de fin no pueden ser iguales');
    if (new Set(s.days).size !== s.days.length) issue(['schedule'], 'Día repetido');
    if (v.usageLimitTotal && v.usageLimitPerGuest && v.usageLimitPerGuest > v.usageLimitTotal) {
      issue(['usageLimitPerGuest'], 'El límite por cliente no puede superar el límite total');
    }
    const usesCatalog = c.roomTypeIds.length > 0 || c.rateIds.length > 0 || v.benefits.some((b) => b.productId || b.serviceConceptId);
    if (!v.branchId && usesCatalog) {
      issue(['branchId'], 'Las tarifas, tipos de habitación, productos y servicios son por sucursal: elige la sucursal de la promoción');
    }
  });
export type PromotionInput = z.infer<typeof promotionInputSchema>;

export const promotionStatusSchema = z.object({ status: z.enum(PROMOTION_STATUSES) });

export const listPromotionsQuerySchema = paginationSchema.extend({
  status: z.enum(PROMOTION_STATUSES).optional(),
  channel: z.enum(PROMOTION_CHANNELS).optional(),
  /** Alcance: BRANCH = solo la sucursal activa · GLOBAL = todas las sucursales · vacío = ambas. */
  scope: z.enum(['BRANCH', 'GLOBAL']).optional(),
});
export type ListPromotionsQuery = z.infer<typeof listPromotionsQuerySchema>;

/** Escenario hipotético para el simulador (solo lectura: no registra usos ni aplica nada). */
export const simulateSchema = z.object({
  channel: z.enum(PROMOTION_CHANNELS),
  at: z.string().datetime({ offset: true }),
  isReservation: z.boolean().default(false),
  advanceHours: z.number().min(0).max(100_000).default(0),
  amount: z.number().min(0).max(10_000_000).default(0),
  depositAmount: z.number().min(0).max(10_000_000).default(0),
  fullPrepayment: z.boolean().default(false),
  rooms: z.number().int().min(1).max(500).default(1),
  nights: z.number().int().min(0).max(10_000).default(0),
  hours: z.number().min(0).max(100_000).default(0),
  roomTypeId: optId,
  rateId: optId,
  clientType: z.enum(['NEW', 'RECURRENT']).default('NEW'),
  tierId: optId,
  includeDrafts: z.boolean().default(false),
});
export type SimulateInput = z.infer<typeof simulateSchema>;
