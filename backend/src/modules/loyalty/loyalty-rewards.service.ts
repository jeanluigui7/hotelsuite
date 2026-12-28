import type { Prisma } from '@prisma/client';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { pageMeta } from '../../shared/pagination';
import type { RequestScope } from '../../shared/context';
import { recordActivity } from '../activity-log/activity.emitter';
import { loyaltyRewardsRepository, type RedemptionRecord, type RewardRecord } from './loyalty-rewards.repository';
import type { ListRedemptionsQuery, ListRewardsQuery, RewardCompatibility, RewardInput } from './loyalty-rewards.schema';
import { REWARD_TYPES, type RewardType } from './loyalty.constants';
import { loyaltyService } from './loyalty.service';
import { programActive } from './loyalty-config';

/**
 * RECOMPENSAS Y CANJES (T5) — catálogo configurable por sucursal (o para todas: branchId NULL).
 *
 * - Definir/activar una recompensa NO ejecuta canjes: no hay endpoint de canje en esta fase. El canje real
 *   (movimiento REDEMPTION + LoyaltyRedemption en una transacción) se conecta al activar el programa.
 * - Reutiliza los catálogos existentes (productos, tarifas, servicios, tipos de habitación) de la sucursal.
 * - El historial de canjes se lee de LoyaltyRedemption, atado 1:1 a su movimiento del historial de puntos.
 */

export const REWARD_TYPE_LABEL: Record<RewardType, string> = {
  POINTS_TO_CASH: 'Conversión de puntos a soles',
  FIXED_DISCOUNT: 'Descuento fijo',
  PERCENT_DISCOUNT: 'Descuento porcentual',
  FREE_PRODUCT: 'Producto o servicio de cortesía',
  EXTRA_TIME: 'Tiempo adicional',
  FREE_STAY: 'Estadía de cortesía',
  OTHER: 'Otro beneficio',
};
/** Unidad del valor según el tipo (se guarda para leer el valor sin ambigüedad). */
const VALUE_UNIT: Record<RewardType, string | null> = {
  POINTS_TO_CASH: 'SOLES', FIXED_DISCOUNT: 'SOLES', PERCENT_DISCOUNT: 'PERCENT', FREE_PRODUCT: 'UNITS',
  EXTRA_TIME: 'MINUTES', FREE_STAY: 'UNITS', OTHER: null,
};
const REDEMPTION_STATUS_LABEL: Record<string, string> = { REGISTERED: 'Registrado', APPLIED: 'Aplicado', REVERSED: 'Revertido' };

const parseArr = (s: string | null): string[] => { try { const v = s ? JSON.parse(s) as unknown : []; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };
const parseCompat = (s: string | null): RewardCompatibility => {
  const d = { withPromotions: false, withTierDiscount: false, withOtherRewards: false };
  try { return { ...d, ...(s ? JSON.parse(s) as Partial<RewardCompatibility> : {}) }; } catch { return d; }
};
/** Fecha local de Perú (UTC−5): validTo se guarda 23:59:59 Perú = 04:59 UTC del día siguiente. */
const dateOnly = (d: Date | null) => (d ? new Date(d.getTime() - 5 * 3600_000).toISOString().slice(0, 10) : null);
/** Fechas de vigencia: día completo en hora de Perú (UTC−5). */
const startOfDay = (s: string) => new Date(`${s}T00:00:00-05:00`);
const endOfDay = (s: string) => new Date(`${s}T23:59:59.999-05:00`);

function canSee(scope: RequestScope, branchId: string | null): boolean {
  return branchId === null || scope.isSuperAdmin || scope.branchIds.includes(branchId);
}

/** Texto legible del beneficio («S/ 20», «10 %», «60 min»…). */
function benefitText(type: RewardType, value: number | null): string {
  if (value === null) return '—';
  switch (type) {
    case 'POINTS_TO_CASH': case 'FIXED_DISCOUNT': return `S/ ${value.toFixed(2)}`;
    case 'PERCENT_DISCOUNT': return `${value} %`;
    case 'EXTRA_TIME': return `${value} min`;
    case 'FREE_PRODUCT': case 'FREE_STAY': return `${value} und.`;
    default: return String(value);
  }
}

type Names = Awaited<ReturnType<typeof loyaltyRewardsRepository.linkNames>>;

function serialize(r: RewardRecord, names: Names, now: Date) {
  const [products, rates, services, roomTypes, branches, tiers] = names;
  const type = r.type as RewardType;
  const value = r.value !== null ? Number(r.value) : null;
  const tierIds = parseArr(r.tierIdsJson);
  const rate = r.rateId ? rates.find((x) => x.id === r.rateId) : null;
  const inWindow = (!r.validFrom || r.validFrom <= now) && (!r.validTo || r.validTo >= now);
  const exhausted = r.usageLimitTotal !== null && r.usageCount >= r.usageLimitTotal;
  return {
    id: r.id, name: r.name, description: r.description, type, typeLabel: REWARD_TYPE_LABEL[type] ?? r.type,
    pointsCost: r.pointsCost, value, valueUnit: r.valueUnit, benefit: benefitText(type, value),
    branchId: r.branchId, branchName: r.branchId ? (branches.find((b) => b.id === r.branchId)?.name ?? null) : null,
    productId: r.productId, productName: r.productId ? (products.find((x) => x.id === r.productId)?.name ?? null) : null,
    rateId: r.rateId, rateName: rate ? `${rate.roomType.name} · ${rate.label}` : null,
    serviceConceptId: r.serviceConceptId, serviceName: r.serviceConceptId ? (services.find((x) => x.id === r.serviceConceptId)?.name ?? null) : null,
    roomTypeId: r.roomTypeId, roomTypeName: r.roomTypeId ? (roomTypes.find((x) => x.id === r.roomTypeId)?.name ?? null) : null,
    tierIds, tiers: tierIds.map((id) => tiers.find((t) => t.id === id)).filter((t): t is { id: string; name: string; color: string | null } => !!t),
    validFrom: dateOnly(r.validFrom), validTo: dateOnly(r.validTo), available: r.available,
    usageLimitTotal: r.usageLimitTotal, usageLimitPerGuest: r.usageLimitPerGuest, usageCount: r.usageCount,
    restrictions: r.restrictions, compatibility: parseCompat(r.compatibilityJson), combinable: r.combinable,
    status: r.status, redemptions: r._count.redemptions,
    /** Disponible HOY según su propia configuración (el canje real además exige el programa activo). */
    availableNow: r.status === 'active' && r.available && inWindow && !exhausted,
    availability: r.status !== 'active' ? 'Inactiva' : !r.available ? 'No disponible' : !inWindow ? (r.validFrom && r.validFrom > now ? 'Aún no vigente' : 'Vencida') : exhausted ? 'Límite de usos alcanzado' : 'Disponible',
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}
export type RewardDto = ReturnType<typeof serialize>;

async function namesFor(rows: RewardRecord[]): Promise<Names> {
  const pick = (f: (r: RewardRecord) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
  return loyaltyRewardsRepository.linkNames({
    products: pick((r) => r.productId), rates: pick((r) => r.rateId), services: pick((r) => r.serviceConceptId),
    roomTypes: pick((r) => r.roomTypeId), branches: pick((r) => r.branchId),
    tiers: [...new Set(rows.flatMap((r) => parseArr(r.tierIdsJson)))],
  });
}

function scopeWhere(scope: RequestScope, which?: 'BRANCH' | 'GLOBAL'): Prisma.LoyaltyRewardWhereInput {
  const branch = scope.activeBranchId;
  if (which === 'GLOBAL') return { branchId: null };
  if (which === 'BRANCH') return branch ? { branchId: branch } : { id: '__none__' };
  return { OR: [{ branchId: null }, ...(branch ? [{ branchId: branch }] : [])] };
}

export const loyaltyRewardsService = {
  async list(scope: RequestScope, q: ListRewardsQuery) {
    const and: Prisma.LoyaltyRewardWhereInput[] = [scopeWhere(scope, q.scope)];
    if (q.type) and.push({ type: q.type });
    if (q.status) and.push({ status: q.status });
    if (q.search) and.push({ OR: [{ name: { contains: q.search } }, { description: { contains: q.search } }] });
    const where = { AND: and };
    const sortable = ['name', 'pointsCost', 'createdAt', 'type'];
    const field = sortable.includes(q.sortBy ?? '') ? (q.sortBy as string) : 'pointsCost';
    const [rows, total] = await loyaltyRewardsRepository.list(where, (q.page - 1) * q.pageSize, q.pageSize, { [field]: q.sortBy ? q.sortDir : 'asc' });
    const now = new Date();
    const names = await namesFor(rows);
    return { items: rows.map((r) => serialize(r, names, now)), meta: pageMeta(q, total) };
  },

  async overview(scope: RequestScope) {
    const now = new Date();
    const [[total, active, availableNow], red, cfg] = await Promise.all([
      loyaltyRewardsRepository.stats(scopeWhere(scope), now), loyaltyRewardsRepository.redemptionTotals(), loyaltyService.globalConfig(),
    ]);
    return {
      total, active, availableNow, redemptions: red._count._all, pointsRedeemed: red._sum.pointsUsed ?? 0,
      // Canje «habilitado» solo si además el programa está formalmente iniciado.
      programStatus: cfg.general.programStatus, redemptionEnabled: cfg.general.redemptionEnabled && programActive(cfg),
      types: REWARD_TYPES.map((v) => ({ value: v, label: REWARD_TYPE_LABEL[v] })),
    };
  },

  async getById(scope: RequestScope, id: string) {
    const r = await loyaltyRewardsRepository.byId(id);
    if (!r || !canSee(scope, r.branchId)) throw new NotFoundError('Recompensa no encontrada');
    return serialize(r, await namesFor([r]), new Date());
  },

  /** Catálogos de la sucursal para vincular la recompensa (productos, tarifas, servicios, tipos). */
  async catalogs(scope: RequestScope, branchId: string | undefined) {
    const b = branchId || scope.activeBranchId;
    if (!b) return { products: [], rates: [], services: [], roomTypes: [] };
    if (!canSee(scope, b)) throw new ForbiddenError('No tienes acceso a esa sucursal');
    const [products, rates, services, roomTypes] = await loyaltyRewardsRepository.catalogs(b);
    return {
      products: products.map((p) => ({ value: p.id, label: p.name })),
      rates: rates.map((r) => ({ value: r.id, label: `${r.roomType.name} · ${r.label}` })),
      services: services.map((s) => ({ value: s.id, label: s.name })),
      roomTypes: roomTypes.map((t) => ({ value: t.id, label: t.name })),
    };
  },

  /** Valida sucursal, vínculos a catálogos de ESA sucursal y niveles globales; devuelve los datos a guardar. */
  async toData(scope: RequestScope, i: RewardInput) {
    const branchId = i.branchId ?? null;
    if (branchId && !canSee(scope, branchId)) throw new ForbiddenError('No tienes acceso a esa sucursal');
    if (branchId) {
      const checks: [string | null | undefined, (id: string, b: string) => Promise<unknown>, string][] = [
        [i.productId, loyaltyRewardsRepository.productInBranch, 'El producto no pertenece a la sucursal de la recompensa'],
        [i.rateId, loyaltyRewardsRepository.rateInBranch, 'La tarifa no pertenece a la sucursal de la recompensa'],
        [i.serviceConceptId, loyaltyRewardsRepository.serviceInBranch, 'El servicio no pertenece a la sucursal de la recompensa'],
        [i.roomTypeId, loyaltyRewardsRepository.roomTypeInBranch, 'El tipo de habitación no pertenece a la sucursal de la recompensa'],
      ];
      for (const [ref, find, msg] of checks) if (ref && !(await find(ref, branchId))) throw new ValidationError(msg);
    }
    const tierIds = [...new Set(i.tierIds)];
    if (tierIds.length && (await loyaltyRewardsRepository.globalLevels(tierIds)).length !== tierIds.length) {
      throw new ValidationError('Alguno de los niveles participantes no existe');
    }
    const c = i.compatibility;
    return {
      branchId, name: i.name, description: i.description?.trim() || null, type: i.type, pointsCost: i.pointsCost,
      value: i.value ?? null, valueUnit: VALUE_UNIT[i.type],
      productId: i.productId || null, rateId: i.rateId || null, serviceConceptId: i.serviceConceptId || null, roomTypeId: i.roomTypeId || null,
      tierIdsJson: JSON.stringify(tierIds),
      validFrom: i.validFrom ? startOfDay(i.validFrom) : null, validTo: i.validTo ? endOfDay(i.validTo) : null,
      available: i.available, usageLimitTotal: i.usageLimitTotal ?? null, usageLimitPerGuest: i.usageLimitPerGuest ?? null,
      restrictions: i.restrictions?.trim() || null,
      combinable: c.withPromotions || c.withTierDiscount || c.withOtherRewards, compatibilityJson: JSON.stringify(c),
      status: i.status,
    };
  },

  async create(scope: RequestScope, input: RewardInput) {
    const data = await this.toData(scope, input);
    const created = await loyaltyRewardsRepository.create({ ...data, createdByUserId: scope.userId });
    const dto = serialize(created, await namesFor([created]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_REWARD_CREATE', area: 'FIDELIZACION', entityId: dto.id, reference: `Recompensa ${dto.name}`,
      detail: `Recompensa creada: ${dto.name} (${dto.typeLabel}, ${dto.pointsCost} pts)`, meta: { nuevo: summary(dto) },
    });
    return dto;
  },

  async update(scope: RequestScope, id: string, input: RewardInput) {
    const before = await this.getById(scope, id);
    const data = await this.toData(scope, input);
    const updated = await loyaltyRewardsRepository.update(id, data);
    const dto = serialize(updated, await namesFor([updated]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_REWARD_UPDATE', area: 'FIDELIZACION', entityId: id, reference: `Recompensa ${dto.name}`,
      detail: `Recompensa modificada: ${dto.name}`, meta: { anterior: summary(before), nuevo: summary(dto) },
    });
    return dto;
  },

  async setStatus(scope: RequestScope, id: string, status: 'active' | 'inactive') {
    const before = await this.getById(scope, id);
    if (before.status === status) return before;
    const updated = await loyaltyRewardsRepository.update(id, { status });
    const dto = serialize(updated, await namesFor([updated]), new Date());
    void recordActivity(scope, {
      activity: 'LOYALTY_REWARD_STATUS', area: 'FIDELIZACION', entityId: id, reference: `Recompensa ${dto.name}`,
      detail: `Recompensa ${status === 'active' ? 'activada' : 'desactivada'}: ${dto.name}`, meta: { anterior: before.status, nuevo: status },
    });
    return dto;
  },

  async remove(scope: RequestScope, id: string) {
    const r = await this.getById(scope, id);
    if (r.redemptions > 0) throw new ConflictError(`«${r.name}» tiene ${r.redemptions} canje(s) registrado(s). Desactívala en lugar de eliminarla.`);
    await loyaltyRewardsRepository.remove(id);
    void recordActivity(scope, {
      activity: 'LOYALTY_REWARD_DELETE', area: 'FIDELIZACION', entityId: id, reference: `Recompensa ${r.name}`,
      detail: `Recompensa eliminada: ${r.name}`, meta: { anterior: summary(r) },
    });
  },

  // ── Historial de canjes (misma fuente para el submenú y la ficha del cliente) ──
  /** Global (el saldo es global): un canje puede venir de cualquier sucursal del cliente. */
  async listRedemptions(_scope: RequestScope, q: ListRedemptionsQuery) {
    const and: Prisma.LoyaltyRedemptionWhereInput[] = [];
    if (q.guestId) and.push({ guestId: q.guestId });
    if (q.rewardId) and.push({ rewardId: q.rewardId });
    if (q.status) and.push({ status: q.status });
    if (q.from || q.to) and.push({ createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } });
    if (q.search) {
      const s = q.search.trim();
      const tokens = s.split(/\s+/).filter(Boolean).slice(0, 5);
      and.push({ OR: [
        { reward: { name: { contains: s } } }, { movement: { code: { contains: s } } }, { operationRef: { contains: s } },
        { account: { guest: { documentNumber: { contains: s } } } },
        { account: { guest: { AND: tokens.map((t) => ({ OR: [{ firstName: { contains: t } }, { lastName: { contains: t } }] })) } } },
      ] });
    }
    const where = and.length ? { AND: and } : {};
    const [rows, total, sum] = await loyaltyRewardsRepository.listRedemptions(where, (q.page - 1) * q.pageSize, q.pageSize);
    return { items: rows.map(serializeRedemption), meta: { ...pageMeta(q, total), pointsUsed: sum._sum.pointsUsed ?? 0 } };
  },
};

function serializeRedemption(r: RedemptionRecord) {
  const g = r.account.guest;
  return {
    id: r.id, createdAt: r.createdAt, guestId: r.guestId, guestName: `${g.firstName} ${g.lastName ?? ''}`.trim(),
    document: `${g.documentType} ${g.documentNumber}`, rewardId: r.rewardId, rewardName: r.reward.name,
    rewardType: r.reward.type, rewardTypeLabel: REWARD_TYPE_LABEL[r.reward.type as RewardType] ?? r.reward.type,
    pointsUsed: r.pointsUsed, valueGranted: r.valueGranted !== null ? Number(r.valueGranted) : null,
    status: r.status, statusLabel: REDEMPTION_STATUS_LABEL[r.status] ?? r.status, operationRef: r.operationRef,
    movementId: r.movement.id, movementCode: r.movement.code, movementStatus: r.movement.status,
    responsible: r.movement.isSystem ? 'Sistema' : (r.movement.userName ?? '—'),
  };
}

function summary(d: RewardDto) {
  return {
    nombre: d.name, tipo: d.typeLabel, puntos: d.pointsCost, beneficio: d.benefit, sucursal: d.branchName ?? 'Todas',
    niveles: d.tiers.map((t) => t.name), vigencia: `${d.validFrom ?? '—'} → ${d.validTo ?? '—'}`,
    disponible: d.available, limiteTotal: d.usageLimitTotal, limitePorCliente: d.usageLimitPerGuest, estado: d.status,
  };
}
