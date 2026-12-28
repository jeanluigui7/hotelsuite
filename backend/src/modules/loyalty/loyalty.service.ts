import type { Prisma } from '@prisma/client';
import { NotFoundError } from '../../shared/errors';
import { pageMeta } from '../../shared/pagination';
import type { RequestScope } from '../../shared/context';
import { loyaltyRepository } from './loyalty.repository';
import {
  DEFAULT_BRANCH_CONFIG, DEFAULT_GLOBAL_CONFIG, loyaltyBranchSchema, loyaltyGlobalSchema, mergeSections, programActive,
  type LoyaltyBranchConfig, type LoyaltyGlobalConfig,
} from './loyalty-config';
import {
  MOVEMENT_STATUSES, MOVEMENT_STATUS_LABEL, MOVEMENT_TYPES, MOVEMENT_TYPE_LABEL, ORIGIN_TYPES, ORIGIN_TYPE_LABEL,
  type MovementStatus, type MovementType, type OriginType,
} from './loyalty.constants';
import type { ListMovementsQuery, MovementFilters } from './loyalty.schema';

const parseJson = (s: string | null): unknown => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
const fullName = (g: { firstName: string; lastName: string | null } | null | undefined): string => (g ? `${g.firstName} ${g.lastName ?? ''}`.trim() : '—');

type MovementRow = Awaited<ReturnType<typeof loyaltyRepository.listMovements>>[0][number];

/** Responsable «Sistema» en el filtro de usuario (movimientos automáticos: vencimientos, procesos). */
export const SYSTEM_USER = 'SYSTEM';
const EXPORT_LIMIT = 10_000;

/** Filtros del historial (MISMA construcción para listado, indicadores y exportación). */
function buildMovementWhere(q: MovementFilters): Prisma.LoyaltyMovementWhereInput {
  const where: Prisma.LoyaltyMovementWhereInput = {};
  const and: Prisma.LoyaltyMovementWhereInput[] = [];
  if (q.guestId) where.guestId = q.guestId;
  if (q.type) where.type = q.type;
  if (q.originType) where.originType = q.originType;
  if (q.status) where.status = q.status;
  if (q.originBranchId) where.branchId = q.originBranchId;
  if (q.userId === SYSTEM_USER) where.isSystem = true;
  else if (q.userId) where.userId = q.userId;
  if (q.from || q.to) where.createdAt = { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) };
  if (q.search) {
    const s = q.search.trim();
    // Nombre completo: cada palabra debe aparecer en el nombre o el apellido («maria perez»).
    const tokens = s.split(/\s+/).filter(Boolean).slice(0, 5);
    and.push({ OR: [
      { code: { contains: s } }, { originRef: { contains: s } }, { originId: { contains: s } },
      { account: { guest: { documentNumber: { contains: s } } } },
      { account: { guest: { AND: tokens.map((t) => ({ OR: [{ firstName: { contains: t } }, { lastName: { contains: t } }] })) } } },
    ] });
  }
  if (and.length) where.AND = and;
  return where;
}

function serializeMovement(m: MovementRow, branchMap: Map<string, string>) {
  const g = m.account?.guest;
  return {
    id: m.id, code: m.code, createdAt: m.createdAt,
    guestId: m.guestId, guestName: fullName(g), document: g ? `${g.documentType} ${g.documentNumber}` : null,
    type: m.type, typeLabel: MOVEMENT_TYPE_LABEL[m.type as MovementType] ?? m.type,
    originType: m.originType, originLabel: ORIGIN_TYPE_LABEL[m.originType as OriginType] ?? m.originType,
    originId: m.originId, originRef: m.originRef,
    branchId: m.branchId, branchName: m.branchId ? (branchMap.get(m.branchId) ?? null) : null,
    points: m.points, redeemableDelta: m.redeemableDelta, categoryDelta: m.categoryDelta,
    redeemableBefore: m.redeemableBefore, redeemableAfter: m.redeemableAfter,
    categoryBefore: m.categoryBefore, categoryAfter: m.categoryAfter,
    expiresAt: m.expiresAt, remainingPoints: m.remainingPoints,
    status: m.status, statusLabel: MOVEMENT_STATUS_LABEL[m.status as MovementStatus] ?? m.status, responsible: m.isSystem ? 'Sistema' : (m.userName ?? '—'), isSystem: m.isSystem,
  };
}

export const loyaltyService = {
  // ── Configuración (lectura; la edición con auditoría llega en la T7) ──
  async globalConfig(): Promise<LoyaltyGlobalConfig> {
    return mergeSections(await loyaltyRepository.readGlobalConfig(), DEFAULT_GLOBAL_CONFIG, loyaltyGlobalSchema);
  },
  async branchConfig(branchId: string): Promise<LoyaltyBranchConfig> {
    return mergeSections(await loyaltyRepository.readBranchConfig(branchId), DEFAULT_BRANCH_CONFIG, loyaltyBranchSchema);
  },
  async config(scope: RequestScope) {
    const global = await this.globalConfig();
    const branch = scope.activeBranchId ? await this.branchConfig(scope.activeBranchId) : DEFAULT_BRANCH_CONFIG;
    return { global, branch, programActive: programActive(global) };
  },

  // ── Movimientos: listado único (ficha del cliente y submenú consultan esta misma función) ──
  async listMovements(q: ListMovementsQuery) {
    const where = buildMovementWhere(q);
    const sortable = ['createdAt', 'points', 'code', 'type'] as const;
    const field = (sortable as readonly string[]).includes(q.sortBy ?? '') ? (q.sortBy as string) : 'createdAt';
    const orderBy = { [field]: q.sortBy ? q.sortDir : 'desc' } as Prisma.LoyaltyMovementOrderByWithRelationInput;
    const [rows, total] = await loyaltyRepository.listMovements(where, (q.page - 1) * q.pageSize, q.pageSize, orderBy);
    const branches = await loyaltyRepository.branchNames([...new Set(rows.map((r) => r.branchId).filter((x): x is string => !!x))]);
    const branchMap = new Map(branches.map((b) => [b.id, b.name]));
    return { items: rows.map((r) => serializeMovement(r, branchMap)), meta: pageMeta(q, total) };
  },

  /** Indicadores del listado con los MISMOS filtros (entradas, salidas, revertidos, por tipo). */
  async movementsSummary(q: MovementFilters) {
    const where = buildMovementWhere(q);
    const [total, pin, pout, reversed, byType] = await loyaltyRepository.movementsSummary(where);
    return {
      total,
      pointsIn: pin._sum.points ?? 0,
      pointsOut: Math.abs(pout._sum.points ?? 0),
      reversed,
      byType: byType.map((t) => ({ type: t.type, label: MOVEMENT_TYPE_LABEL[t.type as MovementType] ?? t.type, count: t._count._all, points: t._sum.points ?? 0 })),
    };
  },

  /** Catálogos para los filtros: tipos, orígenes, estados, responsables y sucursales de origen. */
  async movementFilterOptions() {
    const [users, branchIds, hasSystem] = await loyaltyRepository.movementResponsibles();
    const branches = await loyaltyRepository.branchNames(branchIds);
    return {
      types: MOVEMENT_TYPES.map((v) => ({ value: v, label: MOVEMENT_TYPE_LABEL[v] })),
      origins: ORIGIN_TYPES.map((v) => ({ value: v, label: ORIGIN_TYPE_LABEL[v] })),
      statuses: MOVEMENT_STATUSES.map((v) => ({ value: v, label: MOVEMENT_STATUS_LABEL[v] })),
      users: [
        ...(hasSystem ? [{ value: SYSTEM_USER, label: 'Sistema' }] : []),
        ...users.map((u) => ({ value: u.userId, label: u.userName ?? 'Usuario' })),
      ],
      branches: branches.map((b) => ({ value: b.id, label: b.name })),
    };
  },

  /** Exportación (Excel/CSV) con los MISMOS filtros; tope de seguridad de filas. */
  async exportMovements(q: MovementFilters) {
    const where = buildMovementWhere(q);
    const [rows, total] = await loyaltyRepository.listMovements(where, 0, EXPORT_LIMIT, { createdAt: 'desc' });
    const branches = await loyaltyRepository.branchNames([...new Set(rows.map((r) => r.branchId).filter((x): x is string => !!x))]);
    const branchMap = new Map(branches.map((b) => [b.id, b.name]));
    return { items: rows.map((r) => serializeMovement(r, branchMap)), total, truncated: total > rows.length };
  },

  /** Detalle completo del movimiento (regla congelada, lotes consumidos, reversión). */
  async movementDetail(id: string) {
    const m = await loyaltyRepository.movementDetail(id);
    if (!m) throw new NotFoundError('Movimiento no encontrado');
    const branchMap = new Map((await loyaltyRepository.branchNames(m.branchId ? [m.branchId] : [])).map((b) => [b.id, b.name]));
    return {
      ...serializeMovement(m as unknown as MovementRow, branchMap),
      eligibleAmount: m.eligibleAmount != null ? Number(m.eligibleAmount) : null,
      multiplier: m.multiplier != null ? Number(m.multiplier) : null,
      rule: parseJson(m.ruleSnapshot),
      tierAtTime: m.tierNameAtTime, reason: m.reason, masterKeyUsed: m.masterKeyUsed, dedupeKey: m.dedupeKey,
      reversalOf: m.reversalOf, reversals: m.reversals,
      consumedFrom: m.consumptions.map((c) => ({ lotCode: c.lot.code, lotId: c.lot.id, points: c.points, lotDate: c.lot.createdAt, lotExpiresAt: c.lot.expiresAt })),
      consumedBy: m.lotUsages.map((u) => ({ code: u.consumer.code, id: u.consumer.id, type: u.consumer.type, points: u.points, at: u.createdAt })),
    };
  },

  /** Resumen de fidelización de un cliente para su ficha (saldos reales de su cuenta). */
  async guestSummary(guestId: string) {
    const [acc, cfg] = await Promise.all([loyaltyRepository.accountByGuest(guestId), this.globalConfig()]);
    const pointsPerSol = cfg.redemption.pointsPerSol;
    const points = acc?.redeemableBalance ?? 0;
    return {
      programActive: programActive(cfg),
      programStatus: cfg.general.programStatus,
      hasAccount: !!acc,
      points,
      categoryPoints: acc?.categoryPoints ?? 0,
      lifetimeEarned: acc?.lifetimeEarned ?? 0,
      lifetimeRedeemed: acc?.lifetimeRedeemed ?? 0,
      lifetimeExpired: acc?.lifetimeExpired ?? 0,
      tierId: acc?.tierId ?? null,
      tierName: acc?.tier?.name ?? null,
      tierColor: acc?.tier?.color ?? null,
      tierSince: acc?.tierSince ?? null,
      /** Equivalencia en soles (null si la equivalencia aún no está aprobada). */
      equivalenceSoles: pointsPerSol ? Math.floor((points / pointsPerSol) * 100) / 100 : null,
      pointsPerSol,
    };
  },

  /** Totales del programa para los indicadores de Clientes. */
  async totals() {
    const t = await loyaltyRepository.totals();
    return {
      distributed: t._sum.lifetimeEarned ?? 0,
      available: t._sum.redeemableBalance ?? 0,
      redeemed: t._sum.lifetimeRedeemed ?? 0,
      expired: t._sum.lifetimeExpired ?? 0,
    };
  },

  /** Saldos y niveles por cliente (para el listado de Clientes). */
  async accountsMap(guestIds: string[]) {
    const rows = await loyaltyRepository.accountsByGuests(guestIds);
    return new Map(rows.map((r) => [r.guestId, r]));
  },
};
