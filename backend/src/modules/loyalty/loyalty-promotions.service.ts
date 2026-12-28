import type { Prisma } from '@prisma/client';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { pageMeta } from '../../shared/pagination';
import type { RequestScope } from '../../shared/context';
import { recordActivity } from '../activity-log/activity.emitter';
import { loyaltyPromotionsRepository, type PromotionRecord } from './loyalty-promotions.repository';
import { loyaltyRewardsRepository } from './loyalty-rewards.repository';
import {
  PROMOTION_BENEFIT_TYPES, conditionsSchema, scheduleSchema,
  type ListPromotionsQuery, type PromotionBenefit, type PromotionBenefitType, type PromotionConditions,
  type PromotionInput, type PromotionSchedule, type SimulateInput,
} from './loyalty-promotions.schema';
import { PROMOTION_CHANNELS, PROMOTION_STATUSES } from './loyalty.constants';

/**
 * PROMOCIONES Y CAMPAÑAS (T6) — motor CENTRALIZADO, independiente del sistema de puntos.
 *
 * - Lo consumirán Reservas, Recepción y Landing (un solo motor: no se crean motores paralelos).
 * - En esta fase NO se aplica: no hay integración con reservas, alquileres ni cobros, y nada registra usos.
 * - `evaluatePromotion` es el punto de integración futuro; hoy solo lo usa el simulador (solo lectura).
 * - Reutiliza los catálogos de la sucursal (tarifas, tipos de habitación, productos, servicios).
 */

type PromotionStatus = (typeof PROMOTION_STATUSES)[number];
type Channel = (typeof PROMOTION_CHANNELS)[number];

export const PROMOTION_STATUS_LABEL: Record<PromotionStatus, string> = { DRAFT: 'Borrador', ACTIVE: 'Activa', PAUSED: 'Pausada', ENDED: 'Finalizada' };
export const CHANNEL_LABEL: Record<Channel, string> = { LANDING: 'Landing Page', RECEPTION: 'Recepción', WHATSAPP: 'Reservas por WhatsApp' };
export const AUDIENCE_LABEL: Record<string, string> = { ALL: 'Todos los clientes', NEW: 'Clientes nuevos (primera visita)', RECURRENT: 'Clientes recurrentes', TIERS: 'Niveles de fidelización' };
export const BENEFIT_LABEL: Record<PromotionBenefitType, string> = {
  PERCENT_DISCOUNT: 'Descuento porcentual', FIXED_DISCOUNT: 'Descuento fijo', EXTRA_POINTS: 'Puntos adicionales',
  POINTS_MULTIPLIER: 'Multiplicador de puntos', EXTRA_TIME: 'Tiempo adicional', FREE_PRODUCT: 'Producto o servicio de cortesía', OTHER: 'Otro beneficio',
};
const DAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const TZ_OFFSET_MS = 5 * 3600_000; // Perú, UTC−5 sin horario de verano

const parse = <T>(s: string | null, fallback: T): T => { try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };
const strArr = (s: string | null): string[] => parse<unknown[]>(s, []).filter((x): x is string => typeof x === 'string');
const dateOnly = (d: Date | null) => (d ? new Date(d.getTime() - TZ_OFFSET_MS).toISOString().slice(0, 10) : null);
const startOfDay = (s: string) => new Date(`${s}T00:00:00-05:00`);
const endOfDay = (s: string) => new Date(`${s}T23:59:59.999-05:00`);
/** Fecha, día de la semana y hora local de Perú de un instante. */
function local(at: Date) {
  const l = new Date(at.getTime() - TZ_OFFSET_MS).toISOString();
  return { date: l.slice(0, 10), dow: new Date(l.slice(0, 10) + 'T12:00:00Z').getUTCDay(), hm: l.slice(11, 16) };
}
const money = (n: number) => `S/ ${n.toFixed(2)}`;

function canSee(scope: RequestScope, branchId: string | null): boolean {
  return branchId === null || scope.isSuperAdmin || scope.branchIds.includes(branchId);
}

type Names = Awaited<ReturnType<typeof loyaltyRewardsRepository.linkNames>>;

function serialize(p: PromotionRecord, names: Names, now: Date) {
  const [products, rates, services, roomTypes, branches, tiers] = names;
  const status = p.status as PromotionStatus;
  const conditions = conditionsSchema.parse(parse<object>(p.conditionsJson, {}));
  const schedule = scheduleSchema.parse(parse<object>(p.scheduleJson, {}));
  const benefits = parse<PromotionBenefit[]>(p.benefitsJson, []).map((b) => ({
    ...b,
    label: BENEFIT_LABEL[b.type] ?? b.type,
    productName: b.productId ? (products.find((x) => x.id === b.productId)?.name ?? null) : null,
    serviceName: b.serviceConceptId ? (services.find((x) => x.id === b.serviceConceptId)?.name ?? null) : null,
  }));
  const channels = strArr(p.channelsJson) as Channel[];
  const tierIds = strArr(p.tierIdsJson);
  const exhausted = p.usageLimitTotal !== null && p.usageCount >= p.usageLimitTotal;
  const phase = status !== 'ACTIVE' ? PROMOTION_STATUS_LABEL[status] ?? status
    : p.startsAt && p.startsAt > now ? 'Programada'
      : p.endsAt && p.endsAt < now ? 'Vencida'
        : exhausted ? 'Límite alcanzado' : 'En curso';
  return {
    id: p.id, name: p.name, description: p.description, code: p.code,
    status, statusLabel: PROMOTION_STATUS_LABEL[status] ?? status, phase, current: phase === 'En curso',
    branchId: p.branchId, branchName: p.branchId ? (branches.find((b) => b.id === p.branchId)?.name ?? null) : null,
    channels, channelLabels: channels.map((c) => CHANNEL_LABEL[c] ?? c),
    audience: p.audience, audienceLabel: AUDIENCE_LABEL[p.audience] ?? p.audience,
    tierIds, tiers: tierIds.map((id) => tiers.find((t) => t.id === id)).filter((t): t is { id: string; name: string; color: string | null } => !!t),
    conditionsMatch: p.conditionsMatch as 'ALL' | 'ANY', conditions,
    roomTypeNames: conditions.roomTypeIds.map((id) => roomTypes.find((t) => t.id === id)?.name ?? '(eliminado)'),
    rateNames: conditions.rateIds.map((id) => { const r = rates.find((x) => x.id === id); return r ? `${r.roomType.name} · ${r.label}` : '(eliminada)'; }),
    benefits,
    startsAt: dateOnly(p.startsAt), endsAt: dateOnly(p.endsAt),
    excludedDates: strArr(p.excludedDatesJson), schedule,
    usageLimitTotal: p.usageLimitTotal, usageLimitPerGuest: p.usageLimitPerGuest, usageCount: p.usageCount, usages: p._count.usages,
    combinableWithPromotions: p.combinableWithPromotions, combinableWithTierDiscount: p.combinableWithTierDiscount,
    combinableWithRedemptions: p.combinableWithRedemptions, priority: p.priority,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}
export type PromotionDto = ReturnType<typeof serialize>;

async function namesFor(rows: PromotionRecord[]): Promise<Names> {
  const benefits = rows.flatMap((r) => parse<PromotionBenefit[]>(r.benefitsJson, []));
  const conds = rows.map((r) => conditionsSchema.parse(parse<object>(r.conditionsJson, {})));
  const uniq = (a: (string | null | undefined)[]) => [...new Set(a.filter((x): x is string => !!x))];
  return loyaltyRewardsRepository.linkNames({
    products: uniq(benefits.map((b) => b.productId)), services: uniq(benefits.map((b) => b.serviceConceptId)),
    rates: uniq(conds.flatMap((c) => c.rateIds)), roomTypes: uniq(conds.flatMap((c) => c.roomTypeIds)),
    branches: uniq(rows.map((r) => r.branchId)), tiers: uniq(rows.flatMap((r) => strArr(r.tierIdsJson))),
  });
}

function scopeWhere(scope: RequestScope, which?: 'BRANCH' | 'GLOBAL'): Prisma.PromotionWhereInput {
  const branch = scope.activeBranchId;
  if (which === 'GLOBAL') return { branchId: null };
  if (which === 'BRANCH') return branch ? { branchId: branch } : { id: '__none__' };
  return { OR: [{ branchId: null }, ...(branch ? [{ branchId: branch }] : [])] };
}

/** Día y franja horaria participantes (la franja puede cruzar medianoche). */
function scheduleOk(s: PromotionSchedule, dow: number, hm: string): boolean {
  if (s.days.length && !s.days.includes(dow)) return false;
  if (!s.from || !s.to) return true;
  return s.from < s.to ? hm >= s.from && hm <= s.to : hm >= s.from || hm <= s.to;
}

export interface EvaluationContext extends Omit<SimulateInput, 'at' | 'includeDrafts'> { at: Date; branchId: string | null }

/**
 * Evalúa UNA promoción contra un escenario. Puro y de solo lectura: no registra usos ni aplica nada.
 * Requisitos fijos (siempre): estado, sucursal, canal, vigencia, fechas excluidas, horario, usos y público.
 * Condiciones: según `conditionsMatch` (todas / alguna). Sin condiciones activas = se cumple.
 */
export function evaluatePromotion(p: PromotionDto, ctx: EvaluationContext, allowDraft = false) {
  const failed: string[] = [];
  const met: string[] = [];
  const { date, dow, hm } = local(ctx.at);
  if (!(p.status === 'ACTIVE' || (allowDraft && p.status === 'DRAFT'))) failed.push(`Estado «${p.statusLabel}»`);
  if (p.branchId && p.branchId !== ctx.branchId) failed.push('Es de otra sucursal');
  if (!p.channels.includes(ctx.channel)) failed.push(`No participa en ${CHANNEL_LABEL[ctx.channel]}`);
  if (p.startsAt && date < p.startsAt) failed.push(`Empieza el ${p.startsAt.split('-').reverse().join('/')}`);
  if (p.endsAt && date > p.endsAt) failed.push(`Terminó el ${p.endsAt.split('-').reverse().join('/')}`);
  if (p.excludedDates.includes(date)) failed.push('Fecha excluida');
  if (!scheduleOk(p.schedule, dow, hm)) failed.push(`Fuera de los días u horarios participantes (${DAY[dow]} ${hm})`);
  if (p.usageLimitTotal !== null && p.usageCount >= p.usageLimitTotal) failed.push('Límite total de usos alcanzado');
  if (p.audience === 'NEW' && ctx.clientType !== 'NEW') failed.push('Solo para clientes nuevos');
  if (p.audience === 'RECURRENT' && ctx.clientType !== 'RECURRENT') failed.push('Solo para clientes recurrentes');
  if (p.audience === 'TIERS' && !(ctx.tierId && p.tierIds.includes(ctx.tierId))) failed.push('El nivel del cliente no participa');

  const c: PromotionConditions = p.conditions;
  const checks: [boolean, string][] = [];
  if (c.reservationOnly) checks.push([ctx.isReservation, 'Reserva anticipada']);
  if (c.advance) {
    const need = c.advance.unit === 'DAYS' ? c.advance.value * 24 : c.advance.value;
    checks.push([ctx.advanceHours >= need, `Anticipación mínima de ${c.advance.value} ${c.advance.unit === 'DAYS' ? 'día(s)' : 'hora(s)'}`]);
  }
  if (c.minDeposit) {
    const ok = c.minDeposit.unit === 'PERCENT'
      ? ctx.amount > 0 && (ctx.depositAmount / ctx.amount) * 100 >= c.minDeposit.value
      : ctx.depositAmount >= c.minDeposit.value;
    checks.push([ok, `Adelanto mínimo de ${c.minDeposit.unit === 'PERCENT' ? `${c.minDeposit.value} %` : money(c.minDeposit.value)}`]);
  }
  if (c.fullPrepayment) checks.push([ctx.fullPrepayment || (ctx.amount > 0 && ctx.depositAmount >= ctx.amount), 'Pago total anticipado']);
  if (c.minRooms) checks.push([ctx.rooms >= c.minRooms, `Mínimo ${c.minRooms} habitación(es)`]);
  if (c.minStay) {
    const ok = c.minStay.unit === 'NIGHTS' ? ctx.nights >= c.minStay.value : ctx.hours >= c.minStay.value;
    checks.push([ok, `Estadía mínima de ${c.minStay.value} ${c.minStay.unit === 'NIGHTS' ? 'noche(s)' : 'hora(s)'}`]);
  }
  if (c.minAmount) checks.push([ctx.amount >= c.minAmount, `Importe mínimo de ${money(c.minAmount)}`]);
  if (c.roomTypeIds.length) checks.push([!!ctx.roomTypeId && c.roomTypeIds.includes(ctx.roomTypeId), `Tipo de habitación: ${p.roomTypeNames.join(', ')}`]);
  if (c.rateIds.length) checks.push([!!ctx.rateId && c.rateIds.includes(ctx.rateId), `Tarifa: ${p.rateNames.join(', ')}`]);
  for (const [ok, label] of checks) if (ok) met.push(label);
  const unmet = checks.filter(([ok]) => !ok).map(([, l]) => l);
  if (checks.length) {
    if (p.conditionsMatch === 'ALL' && unmet.length) failed.push(...unmet.map((u) => `No cumple: ${u}`));
    if (p.conditionsMatch === 'ANY' && unmet.length === checks.length) failed.push(`No cumple ninguna condición (${unmet.join(' · ')})`);
  }
  return { eligible: failed.length === 0, failed, met };
}

/** Descuento estimado (informativo) de los beneficios monetarios sobre el importe del escenario. */
function estimateDiscount(promos: PromotionDto[], amount: number): number {
  let d = 0;
  for (const p of promos) for (const b of p.benefits) {
    if (b.type === 'PERCENT_DISCOUNT') d += (amount * (b.value ?? 0)) / 100;
    if (b.type === 'FIXED_DISCOUNT') d += b.value ?? 0;
  }
  return Math.round(Math.min(d, amount) * 100) / 100;
}

export const loyaltyPromotionsService = {
  async list(scope: RequestScope, q: ListPromotionsQuery) {
    const and: Prisma.PromotionWhereInput[] = [scopeWhere(scope, q.scope)];
    if (q.status) and.push({ status: q.status });
    if (q.channel) and.push({ channelsJson: { contains: `"${q.channel}"` } });
    if (q.search) and.push({ OR: [{ name: { contains: q.search } }, { code: { contains: q.search.toUpperCase() } }, { description: { contains: q.search } }] });
    const sortable = ['name', 'priority', 'createdAt', 'startsAt', 'status'];
    const field = sortable.includes(q.sortBy ?? '') ? (q.sortBy as string) : null;
    const orderBy: Prisma.PromotionOrderByWithRelationInput[] = field ? [{ [field]: q.sortDir }] : [{ priority: 'desc' }, { createdAt: 'desc' }];
    const [rows, total] = await loyaltyPromotionsRepository.list({ AND: and }, (q.page - 1) * q.pageSize, q.pageSize, orderBy);
    const names = await namesFor(rows);
    const now = new Date();
    return { items: rows.map((r) => serialize(r, names, now)), meta: pageMeta(q, total) };
  },

  async overview(scope: RequestScope) {
    const where = scopeWhere(scope);
    const [rows, usages] = await Promise.all([loyaltyPromotionsRepository.all(where), loyaltyPromotionsRepository.usageCount({ promotion: where })]);
    const now = new Date();
    const names = await namesFor(rows);
    const dtos = rows.map((r) => serialize(r, names, now));
    return {
      total: dtos.length, active: dtos.filter((d) => d.status === 'ACTIVE').length, current: dtos.filter((d) => d.current).length,
      scheduled: dtos.filter((d) => d.phase === 'Programada').length, drafts: dtos.filter((d) => d.status === 'DRAFT').length, usages,
      statuses: PROMOTION_STATUSES.map((v) => ({ value: v, label: PROMOTION_STATUS_LABEL[v] })),
      channels: PROMOTION_CHANNELS.map((v) => ({ value: v, label: CHANNEL_LABEL[v] })),
      audiences: Object.entries(AUDIENCE_LABEL).map(([value, label]) => ({ value, label })),
      benefitTypes: PROMOTION_BENEFIT_TYPES.map((v) => ({ value: v, label: BENEFIT_LABEL[v] })),
    };
  },

  async getById(scope: RequestScope, id: string) {
    const p = await loyaltyPromotionsRepository.byId(id);
    if (!p || !canSee(scope, p.branchId)) throw new NotFoundError('Promoción no encontrada');
    return serialize(p, await namesFor([p]), new Date());
  },

  /** Valida sucursal, código único, vínculos a catálogos de ESA sucursal y niveles globales. */
  async toData(scope: RequestScope, i: PromotionInput, exceptId?: string) {
    const branchId = i.branchId ?? null;
    if (branchId && !canSee(scope, branchId)) throw new ForbiddenError('No tienes acceso a esa sucursal');
    if (i.code) {
      const taken = await loyaltyPromotionsRepository.codeTaken(i.code, exceptId);
      if (taken) throw new ConflictError(`El código «${i.code}» ya lo usa la promoción «${taken.name}»`);
    }
    if (branchId) {
      const r = loyaltyRewardsRepository;
      for (const id of new Set(i.conditions.roomTypeIds)) if (!(await r.roomTypeInBranch(id, branchId))) throw new ValidationError('Algún tipo de habitación no pertenece a la sucursal de la promoción');
      for (const id of new Set(i.conditions.rateIds)) if (!(await r.rateInBranch(id, branchId))) throw new ValidationError('Alguna tarifa no pertenece a la sucursal de la promoción');
      for (const b of i.benefits) {
        if (b.productId && !(await r.productInBranch(b.productId, branchId))) throw new ValidationError('El producto de cortesía no pertenece a la sucursal de la promoción');
        if (b.serviceConceptId && !(await r.serviceInBranch(b.serviceConceptId, branchId))) throw new ValidationError('El servicio de cortesía no pertenece a la sucursal de la promoción');
      }
    }
    const tierIds = i.audience === 'TIERS' ? [...new Set(i.tierIds)] : [];
    if (tierIds.length && (await loyaltyRewardsRepository.globalLevels(tierIds)).length !== tierIds.length) {
      throw new ValidationError('Alguno de los niveles de fidelización no existe');
    }
    const benefits = i.benefits.map((b) => ({
      type: b.type,
      value: ['FREE_PRODUCT', 'OTHER'].includes(b.type) ? (b.value || null) : (b.value ?? null),
      productId: b.type === 'FREE_PRODUCT' ? (b.productId || null) : null,
      serviceConceptId: b.type === 'FREE_PRODUCT' ? (b.serviceConceptId || null) : null,
      description: b.description?.trim() || null,
    }));
    const c = i.conditions;
    const conditions: PromotionConditions = { ...c, roomTypeIds: [...new Set(c.roomTypeIds)], rateIds: [...new Set(c.rateIds)] };
    return {
      branchId, name: i.name, description: i.description?.trim() || null, code: i.code ?? null, status: i.status,
      channelsJson: JSON.stringify(i.channels), audience: i.audience, tierIdsJson: JSON.stringify(tierIds),
      conditionsMatch: i.conditionsMatch, conditionsJson: JSON.stringify(conditions), benefitsJson: JSON.stringify(benefits),
      startsAt: i.startsAt ? startOfDay(i.startsAt) : null, endsAt: i.endsAt ? endOfDay(i.endsAt) : null,
      excludedDatesJson: JSON.stringify([...i.excludedDates].sort()),
      scheduleJson: JSON.stringify({ ...i.schedule, days: [...i.schedule.days].sort() }),
      usageLimitTotal: i.usageLimitTotal ?? null, usageLimitPerGuest: i.usageLimitPerGuest ?? null,
      combinableWithPromotions: i.combinableWithPromotions, combinableWithTierDiscount: i.combinableWithTierDiscount,
      combinableWithRedemptions: i.combinableWithRedemptions, priority: i.priority,
    };
  },

  async create(scope: RequestScope, input: PromotionInput) {
    const data = await this.toData(scope, input);
    const created = await loyaltyPromotionsRepository.create({ ...data, createdByUserId: scope.userId });
    const dto = serialize(created, await namesFor([created]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_PROMOTION_CREATE', area: 'FIDELIZACION', entityId: dto.id, reference: `Promoción ${dto.name}`,
      detail: `Promoción creada: ${dto.name}${dto.code ? ` (código ${dto.code})` : ''} · ${dto.statusLabel}`, meta: { nuevo: summary(dto) },
    });
    return dto;
  },

  async update(scope: RequestScope, id: string, input: PromotionInput) {
    const before = await this.getById(scope, id);
    const data = await this.toData(scope, input, id);
    const updated = await loyaltyPromotionsRepository.update(id, data);
    const dto = serialize(updated, await namesFor([updated]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_PROMOTION_UPDATE', area: 'FIDELIZACION', entityId: id, reference: `Promoción ${dto.name}`,
      detail: `Promoción modificada: ${dto.name}`, meta: { anterior: summary(before), nuevo: summary(dto) },
    });
    return dto;
  },

  async setStatus(scope: RequestScope, id: string, status: PromotionStatus) {
    const before = await this.getById(scope, id);
    if (before.status === status) return before;
    const updated = await loyaltyPromotionsRepository.update(id, { status });
    const dto = serialize(updated, await namesFor([updated]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_PROMOTION_STATUS', area: 'FIDELIZACION', entityId: id, reference: `Promoción ${dto.name}`,
      detail: `Promoción «${dto.name}»: ${before.statusLabel} → ${dto.statusLabel}`, meta: { anterior: before.status, nuevo: status },
    });
    return dto;
  },

  async remove(scope: RequestScope, id: string) {
    const p = await this.getById(scope, id);
    if (p.usages > 0) throw new ConflictError(`«${p.name}» tiene ${p.usages} uso(s) registrado(s). Finalízala en lugar de eliminarla.`);
    await loyaltyPromotionsRepository.remove(id);
    void recordActivity(scope, {
      activity: 'LOYALTY_PROMOTION_DELETE', area: 'FIDELIZACION', entityId: id, reference: `Promoción ${p.name}`,
      detail: `Promoción eliminada: ${p.name}`, meta: { anterior: summary(p) },
    });
  },

  /**
   * Simulador (solo lectura): qué promociones aplicarían a un escenario hipotético de la sucursal activa,
   * cuál gana por prioridad y cuáles se suman por ser combinables. No registra usos ni aplica nada.
   */
  async simulate(scope: RequestScope, s: SimulateInput) {
    const rows = await loyaltyPromotionsRepository.all({ AND: [scopeWhere(scope), { status: { in: s.includeDrafts ? ['ACTIVE', 'DRAFT'] : ['ACTIVE'] } }] });
    const names = await namesFor(rows);
    const now = new Date();
    const ctx: EvaluationContext = { ...s, at: new Date(s.at), branchId: scope.activeBranchId };
    const results = rows.map((r) => serialize(r, names, now)).map((p) => ({ p, ...evaluatePromotion(p, ctx, s.includeDrafts) }));
    const eligible = results.filter((r) => r.eligible).map((r) => r.p); // ya vienen por prioridad desc
    const applied: PromotionDto[] = [];
    const displaced: { id: string; reason: string }[] = [];
    for (const p of eligible) {
      if (!applied.length) { applied.push(p); continue; }
      const blocker = applied.find((a) => !a.combinableWithPromotions) ?? (!p.combinableWithPromotions ? applied[0] : null);
      if (blocker) displaced.push({ id: p.id, reason: `No se combina con «${blocker.name}» (mayor prioridad)` });
      else applied.push(p);
    }
    const appliedIds = new Set(applied.map((a) => a.id));
    return {
      evaluated: results.length,
      applied: applied.map((p) => ({ id: p.id, name: p.name, code: p.code, priority: p.priority, benefits: p.benefits })),
      estimatedDiscount: estimateDiscount(applied, s.amount),
      results: results.map((r) => ({
        id: r.p.id, name: r.p.name, code: r.p.code, status: r.p.status, statusLabel: r.p.statusLabel, priority: r.p.priority,
        eligible: r.eligible, applied: appliedIds.has(r.p.id), met: r.met,
        failed: [...r.failed, ...displaced.filter((d) => d.id === r.p.id).map((d) => d.reason)],
      })),
    };
  },
};

function summary(d: PromotionDto) {
  return {
    nombre: d.name, codigo: d.code, estado: d.status, sucursal: d.branchName ?? 'Todas', canales: d.channels, publico: d.audience,
    condiciones: d.conditionsMatch, beneficios: d.benefits.map((b) => `${b.type}${b.value ? `:${b.value}` : ''}`),
    desde: d.startsAt, hasta: d.endsAt, prioridad: d.priority, limite: d.usageLimitTotal,
  };
}
