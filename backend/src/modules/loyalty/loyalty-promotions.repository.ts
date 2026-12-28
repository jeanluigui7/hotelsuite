import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

const promotionInclude = { _count: { select: { usages: true } } } satisfies Prisma.PromotionInclude;
export type PromotionRecord = Prisma.PromotionGetPayload<{ include: typeof promotionInclude }>;

/** Único acceso a Prisma de Promociones y campañas (T6). Los catálogos se reutilizan de Recompensas. */
export const loyaltyPromotionsRepository = {
  list(where: Prisma.PromotionWhereInput, skip: number, take: number, orderBy: Prisma.PromotionOrderByWithRelationInput[]) {
    return Promise.all([
      prisma.promotion.findMany({ where, skip, take, orderBy, include: promotionInclude }),
      prisma.promotion.count({ where }),
    ]);
  },
  /** Todas las del alcance (indicadores y simulador; volumen bajo por diseño). */
  all(where: Prisma.PromotionWhereInput): Promise<PromotionRecord[]> {
    return prisma.promotion.findMany({ where, include: promotionInclude, orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }], take: 2000 });
  },
  byId(id: string): Promise<PromotionRecord | null> {
    return prisma.promotion.findUnique({ where: { id }, include: promotionInclude });
  },
  create(data: Prisma.PromotionUncheckedCreateInput): Promise<PromotionRecord> {
    return prisma.promotion.create({ data, include: promotionInclude });
  },
  update(id: string, data: Prisma.PromotionUncheckedUpdateInput): Promise<PromotionRecord> {
    return prisma.promotion.update({ where: { id }, data, include: promotionInclude });
  },
  remove(id: string) {
    return prisma.promotion.delete({ where: { id } });
  },
  /** Código promocional ya usado por otra promoción (se guardan en mayúsculas). */
  codeTaken(code: string, exceptId?: string) {
    return prisma.promotion.findFirst({ where: { code, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true, name: true } });
  },
  usageCount(where: Prisma.PromotionUsageWhereInput) {
    return prisma.promotionUsage.count({ where });
  },
};
