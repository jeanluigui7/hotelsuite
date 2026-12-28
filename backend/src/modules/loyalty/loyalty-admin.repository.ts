import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { LOYALTY_BRANCH_KEY, LOYALTY_MASTER_KEY } from './loyalty.constants';

/** Eventos de bitácora que forman el historial de cambios de configuración (T7). */
export const CONFIG_HISTORY_ACTIVITIES = [
  'LOYALTY_CONFIG_UPDATE', 'LOYALTY_LEVEL_RULES', 'LOYALTY_MASTER_KEY_SET', 'LOYALTY_MASTER_KEY_USE', 'LOYALTY_MASTER_KEY_FAIL',
] as const;

/** Único acceso a Prisma de Configuración y administración avanzada (T7). */
export const loyaltyAdminRepository = {
  // ── Configuración por sucursal (Setting `loyalty.branch`) ──
  async writeBranchConfig(branchId: string, value: string): Promise<void> {
    await prisma.setting.upsert({
      where: { branchId_key: { branchId, key: LOYALTY_BRANCH_KEY } },
      update: { value },
      create: { branchId, key: LOYALTY_BRANCH_KEY, value },
    });
  },
  /** Cuántos de los ids pertenecen a la sucursal (valida los participantes / excluidos). */
  async countInBranch(kind: 'rate' | 'product' | 'service', ids: string[], branchId: string): Promise<number> {
    if (!ids.length) return 0;
    const where = { id: { in: ids }, branchId };
    if (kind === 'rate') return prisma.rate.count({ where });
    if (kind === 'product') return prisma.product.count({ where });
    return prisma.serviceConcept.count({ where });
  },
  branches() {
    return prisma.branch.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
  },
  branchSettings() {
    return prisma.setting.findMany({ where: { key: LOYALTY_BRANCH_KEY, branchId: { not: null } }, select: { branchId: true, value: true } });
  },
  activeGlobalLevels(): Promise<number> {
    return prisma.clientTier.count({ where: { branchId: null, status: 'active' } });
  },

  // ── Clave maestra (Setting global `loyalty.masterKey`; solo el hash y metadatos) ──
  async readMasterKey(): Promise<string | null> {
    const s = await prisma.setting.findFirst({ where: { branchId: null, key: LOYALTY_MASTER_KEY }, select: { value: true } });
    return s?.value ?? null;
  },
  async writeMasterKey(value: string): Promise<void> {
    const existing = await prisma.setting.findFirst({ where: { branchId: null, key: LOYALTY_MASTER_KEY }, select: { id: true } });
    if (existing) await prisma.setting.update({ where: { id: existing.id }, data: { value } });
    else await prisma.setting.create({ data: { branchId: null, key: LOYALTY_MASTER_KEY, value } });
  },
  userAuth(userId: string) {
    return prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, passwordHash: true } });
  },
  userNames(ids: string[]) {
    return ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : Promise.resolve([]);
  },

  // ── Vistas previas (solo lectura) ──
  accountsAggregate(where: Prisma.LoyaltyAccountWhereInput) {
    return prisma.loyaltyAccount.aggregate({ where, _count: { _all: true }, _sum: { redeemableBalance: true, categoryPoints: true } });
  },
  accountsByTier(where: Prisma.LoyaltyAccountWhereInput) {
    return prisma.loyaltyAccount.groupBy({ by: ['tierId'], where, _count: { _all: true }, _sum: { redeemableBalance: true, categoryPoints: true } });
  },
  topAccounts(where: Prisma.LoyaltyAccountWhereInput, orderBy: Prisma.LoyaltyAccountOrderByWithRelationInput, take: number) {
    return prisma.loyaltyAccount.findMany({
      where, orderBy, take,
      select: {
        redeemableBalance: true, categoryPoints: true, tier: { select: { name: true } },
        guest: { select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true } },
      },
    });
  },
  tierNames(ids: string[]) {
    return ids.length ? prisma.clientTier.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : Promise.resolve([]);
  },
  tier(id: string) {
    return prisma.clientTier.findFirst({ where: { id, branchId: null }, select: { id: true, name: true } });
  },
  guestWithAccount(guestId: string) {
    return prisma.guest.findUnique({
      where: { id: guestId },
      select: {
        id: true, firstName: true, lastName: true, documentType: true, documentNumber: true,
        loyaltyAccount: { select: { redeemableBalance: true, categoryPoints: true, tier: { select: { name: true } } } },
      },
    });
  },

  // ── Historial de cambios (bitácora) ──
  history(skip: number, take: number) {
    const where = { activity: { in: [...CONFIG_HISTORY_ACTIVITIES] } };
    return Promise.all([
      prisma.activityLog.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true, userId: true, activity: true, reference: true, detail: true, metaJson: true },
      }),
      prisma.activityLog.count({ where }),
    ]);
  },
};
