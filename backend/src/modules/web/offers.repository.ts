import { prisma } from '../../config/prisma';

/**
 * WEB · FASE 05 — read-only access to what «Promociones y servicios» reuses: the promotions engine
 * (Fidelización › Promociones), the services catalog (Servicios/Penalidades, tipo SERVICIO) and the
 * room attributes. Nothing here writes to those tables.
 */
export const offersRepository = {
  /** Promotions of the branch and global ones (any status; the web rule decides what is shown). */
  promotions(branchId: string) {
    return prisma.promotion.findMany({
      where: { OR: [{ branchId }, { branchId: null }] },
      select: {
        id: true, branchId: true, name: true, description: true, code: true, status: true, channelsJson: true, audience: true,
        conditionsJson: true, benefitsJson: true, startsAt: true, endsAt: true, excludedDatesJson: true, scheduleJson: true,
        usageLimitTotal: true, usageCount: true, priority: true,
      },
      orderBy: [{ priority: 'desc' }, { name: 'asc' }],
    });
  },

  /** Names used by the promotion texts (courtesy products/services and room types of the conditions). */
  async names(branchId: string, productIds: string[], conceptIds: string[]) {
    const [products, concepts, types] = await Promise.all([
      productIds.length ? prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true } }) : [],
      conceptIds.length ? prisma.serviceConcept.findMany({ where: { id: { in: conceptIds } }, select: { id: true, name: true } }) : [],
      prisma.roomType.findMany({ where: { branchId }, select: { id: true, name: true, status: true } }),
    ]);
    return {
      products: new Map(products.map((p) => [p.id, p.name])),
      concepts: new Map(concepts.map((c) => [c.id, c.name])),
      types,
    };
  },

  /** Services catalog entries of type SERVICIO (penalties are never offered on the web). */
  serviceConcepts(branchId: string) {
    return prisma.serviceConcept.findMany({
      where: { branchId, group: { category: { tipo: 'SERVICIO' } } },
      select: {
        id: true, name: true, description: true, price: true, unit: true, status: true, sortOrder: true,
        group: { select: { id: true, name: true, status: true, sortOrder: true, category: { select: { id: true, name: true, status: true, sortOrder: true } } } },
      },
    });
  },

  /** Room attributes of the branch and how many active room types use each one. */
  attributes(branchId: string) {
    return prisma.roomAttribute.findMany({
      where: { branchId },
      select: { id: true, name: true, icon: true, status: true, roomTypes: { where: { roomType: { status: 'active' } }, select: { roomTypeId: true } } },
      orderBy: { name: 'asc' },
    });
  },

  currency(branchId: string) {
    return prisma.branch.findUnique({ where: { id: branchId }, select: { currency: true } });
  },
};
