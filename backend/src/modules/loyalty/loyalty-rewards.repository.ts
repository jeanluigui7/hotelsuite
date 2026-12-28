import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

const rewardInclude = { _count: { select: { redemptions: true } } } satisfies Prisma.LoyaltyRewardInclude;
export type RewardRecord = Prisma.LoyaltyRewardGetPayload<{ include: typeof rewardInclude }>;

const redemptionInclude = {
  reward: { select: { id: true, name: true, type: true } },
  account: { select: { guest: { select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true } } } },
  movement: { select: { id: true, code: true, status: true, createdAt: true, userName: true, isSystem: true } },
} satisfies Prisma.LoyaltyRedemptionInclude;
export type RedemptionRecord = Prisma.LoyaltyRedemptionGetPayload<{ include: typeof redemptionInclude }>;

/** Único acceso a Prisma de Recompensas y canjes (T5). */
export const loyaltyRewardsRepository = {
  list(where: Prisma.LoyaltyRewardWhereInput, skip: number, take: number, orderBy: Prisma.LoyaltyRewardOrderByWithRelationInput) {
    return Promise.all([
      prisma.loyaltyReward.findMany({ where, skip, take, orderBy, include: rewardInclude }),
      prisma.loyaltyReward.count({ where }),
    ]);
  },
  byId(id: string): Promise<RewardRecord | null> {
    return prisma.loyaltyReward.findUnique({ where: { id }, include: rewardInclude });
  },
  create(data: Prisma.LoyaltyRewardUncheckedCreateInput): Promise<RewardRecord> {
    return prisma.loyaltyReward.create({ data, include: rewardInclude });
  },
  update(id: string, data: Prisma.LoyaltyRewardUncheckedUpdateInput): Promise<RewardRecord> {
    return prisma.loyaltyReward.update({ where: { id }, data, include: rewardInclude });
  },
  remove(id: string) {
    return prisma.loyaltyReward.delete({ where: { id } });
  },
  stats(where: Prisma.LoyaltyRewardWhereInput, now: Date) {
    return Promise.all([
      prisma.loyaltyReward.count({ where }),
      prisma.loyaltyReward.count({ where: { AND: [where, { status: 'active' }] } }),
      prisma.loyaltyReward.count({
        where: { AND: [where, { status: 'active', available: true },
          { OR: [{ validFrom: null }, { validFrom: { lte: now } }] }, { OR: [{ validTo: null }, { validTo: { gte: now } }] }] },
      }),
    ]);
  },

  // ── Catálogos existentes (reutilizados, por sucursal) ──
  catalogs(branchId: string) {
    return Promise.all([
      prisma.product.findMany({ where: { branchId, status: 'active' }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 2000 }),
      prisma.rate.findMany({ where: { branchId, status: 'active' }, select: { id: true, label: true, roomType: { select: { name: true } } }, orderBy: [{ roomTypeId: 'asc' }, { durationMinutes: 'asc' }], take: 1000 }),
      prisma.serviceConcept.findMany({ where: { branchId, status: 'active' }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 2000 }),
      prisma.roomType.findMany({ where: { branchId, status: 'active' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
  },
  productInBranch: (id: string, branchId: string) => prisma.product.findFirst({ where: { id, branchId }, select: { id: true, name: true } }),
  rateInBranch: (id: string, branchId: string) => prisma.rate.findFirst({ where: { id, branchId }, select: { id: true, label: true, roomType: { select: { name: true } } } }),
  serviceInBranch: (id: string, branchId: string) => prisma.serviceConcept.findFirst({ where: { id, branchId }, select: { id: true, name: true } }),
  roomTypeInBranch: (id: string, branchId: string) => prisma.roomType.findFirst({ where: { id, branchId }, select: { id: true, name: true } }),
  /** Nombres para mostrar los vínculos del listado (en bloque). */
  async linkNames(ids: { products: string[]; rates: string[]; services: string[]; roomTypes: string[]; branches: string[]; tiers: string[] }) {
    const q = <T>(arr: string[], fn: () => Promise<T[]>) => (arr.length ? fn() : Promise.resolve([] as T[]));
    return Promise.all([
      q(ids.products, () => prisma.product.findMany({ where: { id: { in: ids.products } }, select: { id: true, name: true } })),
      q(ids.rates, () => prisma.rate.findMany({ where: { id: { in: ids.rates } }, select: { id: true, label: true, roomType: { select: { name: true } } } })),
      q(ids.services, () => prisma.serviceConcept.findMany({ where: { id: { in: ids.services } }, select: { id: true, name: true } })),
      q(ids.roomTypes, () => prisma.roomType.findMany({ where: { id: { in: ids.roomTypes } }, select: { id: true, name: true } })),
      q(ids.branches, () => prisma.branch.findMany({ where: { id: { in: ids.branches } }, select: { id: true, name: true } })),
      q(ids.tiers, () => prisma.clientTier.findMany({ where: { id: { in: ids.tiers } }, select: { id: true, name: true, color: true } })),
    ]);
  },
  globalLevels(ids: string[]) {
    return prisma.clientTier.findMany({ where: { id: { in: ids }, branchId: null }, select: { id: true } });
  },

  // ── Historial de canjes (cada canje está atado a su movimiento REDEMPTION) ──
  listRedemptions(where: Prisma.LoyaltyRedemptionWhereInput, skip: number, take: number) {
    return Promise.all([
      prisma.loyaltyRedemption.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, include: redemptionInclude }),
      prisma.loyaltyRedemption.count({ where }),
      prisma.loyaltyRedemption.aggregate({ where, _sum: { pointsUsed: true } }),
    ]);
  },
  redemptionTotals() {
    return prisma.loyaltyRedemption.aggregate({ where: { status: { not: 'REVERSED' } }, _count: { _all: true }, _sum: { pointsUsed: true } });
  },
};
