import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { LOYALTY_CONFIG_KEY } from './loyalty.constants';

/** Niveles GLOBALES del programa = ClientTier con branchId NULL (los tiers por sucursal siguen en client-tiers). */
const GLOBAL = { branchId: null } as const;

const levelSelect = {
  id: true, name: true, sortOrder: true, description: true, color: true, icon: true,
  minPoints: true, maxPoints: true, discountPercent: true, pointsMultiplier: true, benefitsJson: true,
  status: true, createdAt: true, updatedAt: true,
  _count: { select: { loyaltyAccounts: true, stays: true, customRates: true } },
} satisfies Prisma.ClientTierSelect;

export type LevelRecord = Prisma.ClientTierGetPayload<{ select: typeof levelSelect }>;

export const loyaltyLevelsRepository = {
  list(): Promise<LevelRecord[]> {
    return prisma.clientTier.findMany({ where: GLOBAL, select: levelSelect, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  },
  byId(id: string): Promise<LevelRecord | null> {
    return prisma.clientTier.findFirst({ where: { id, ...GLOBAL }, select: levelSelect });
  },
  options() {
    return prisma.clientTier.findMany({
      where: GLOBAL, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, color: true, icon: true, status: true, sortOrder: true },
    });
  },
  nameTaken(name: string, exceptId?: string) {
    return prisma.clientTier.findFirst({ where: { ...GLOBAL, name, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true } });
  },
  orderTaken(sortOrder: number, exceptId?: string) {
    return prisma.clientTier.findFirst({ where: { ...GLOBAL, sortOrder, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true, name: true } });
  },
  count(): Promise<number> {
    return prisma.clientTier.count({ where: GLOBAL });
  },
  create(data: Omit<Prisma.ClientTierUncheckedCreateInput, 'branchId'>): Promise<LevelRecord> {
    return prisma.clientTier.create({ data: { ...data, branchId: null }, select: levelSelect });
  },
  createMany(rows: Omit<Prisma.ClientTierUncheckedCreateInput, 'branchId'>[]) {
    return prisma.$transaction(rows.map((data) => prisma.clientTier.create({ data: { ...data, branchId: null }, select: { id: true } })));
  },
  update(id: string, data: Prisma.ClientTierUncheckedUpdateInput): Promise<LevelRecord> {
    return prisma.clientTier.update({ where: { id }, data, select: levelSelect });
  },
  remove(id: string) {
    return prisma.clientTier.delete({ where: { id } });
  },

  // ── Indicadores ──
  guestsTotal(): Promise<number> {
    return prisma.guest.count();
  },
  accountsWithGlobalLevel(): Promise<number> {
    return prisma.loyaltyAccount.count({ where: { tier: { branchId: null } } });
  },

  // ── Config global (Setting `loyalty.config`, branchId NULL) ──
  async writeGlobalConfig(value: string): Promise<void> {
    const existing = await prisma.setting.findFirst({ where: { branchId: null, key: LOYALTY_CONFIG_KEY }, select: { id: true } });
    if (existing) await prisma.setting.update({ where: { id: existing.id }, data: { value } });
    else await prisma.setting.create({ data: { branchId: null, key: LOYALTY_CONFIG_KEY, value } });
  },
};
