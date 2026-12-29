import { prisma } from '../../config/prisma';

/**
 * WEB Y RESERVAS ONLINE · FASE 01 — read-only access to the data the web summary needs.
 * Only place of the module that touches Prisma.
 */
export const webRepository = {
  branch(branchId: string) {
    return prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true, name: true, status: true, address: true, email: true, logoUrl: true,
        phone: true, landline: true, mobile: true, whatsapp: true, whatsappSameAsMobile: true,
      },
    });
  },

  roomTypes(branchId: string) {
    return prisma.roomType.findMany({
      where: { branchId },
      select: {
        id: true, name: true, description: true, status: true,
        rates: { where: { status: 'active' }, select: { id: true, label: true, price: true, durationMinutes: true } },
        _count: { select: { rooms: true } },
      },
      orderBy: { name: 'asc' },
    });
  },

  rooms(branchId: string) {
    return prisma.room.findMany({
      where: { branchId },
      select: { id: true, number: true, imageUrl: true, roomType: { select: { id: true, name: true, status: true } } },
      orderBy: [{ floor: 'asc' }, { number: 'asc' }],
    });
  },

  settings(branchId: string, keys: string[]) {
    return prisma.setting.findMany({ where: { branchId, key: { in: keys } }, select: { key: true, value: true } });
  },

  whatsappInstances(branchId: string) {
    return prisma.whatsAppInstance.findMany({ where: { branchId }, select: { provider: true, status: true } });
  },

  activePromotionsChannels(branchId: string, now: Date) {
    return prisma.promotion.findMany({
      where: {
        OR: [{ branchId }, { branchId: null }],
        status: 'ACTIVE',
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      select: { channelsJson: true },
    });
  },
};
