import { prisma } from '../../config/prisma';

export const WEB_CONFIG_KEY = 'web.config';

/** WEB · FASE 07 — «Configuración» of the web: one Setting row (JSON) per branch. Only place that touches Prisma. */
export const webConfigRepository = {
  find(branchId: string) {
    return prisma.setting.findUnique({ where: { branchId_key: { branchId, key: WEB_CONFIG_KEY } }, select: { value: true, updatedAt: true } });
  },

  save(branchId: string, value: string) {
    return prisma.setting.upsert({
      where: { branchId_key: { branchId, key: WEB_CONFIG_KEY } },
      create: { branchId, key: WEB_CONFIG_KEY, value },
      update: { value },
      select: { updatedAt: true },
    });
  },

  /** Every branch's config (slug uniqueness, home of the main address, short-link resolution). */
  all() {
    return prisma.setting.findMany({
      where: { key: WEB_CONFIG_KEY, branchId: { not: null } },
      select: { branchId: true, value: true, branch: { select: { name: true, status: true } } },
    });
  },

  branch(branchId: string) {
    return prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true, name: true, legalName: true, status: true, address: true, email: true, logoUrl: true, phone: true,
        landline: true, mobile: true, whatsapp: true, whatsappSameAsMobile: true, mapsUrl: true, website: true,
        facebook: true, instagram: true, tiktok: true,
      },
    });
  },

  history(branchId: string, activities: string[], take = 20) {
    return prisma.activityLog.findMany({
      where: { branchId, area: 'WEB', activity: { in: activities } },
      orderBy: { createdAt: 'desc' },
      take,
      select: { id: true, activity: true, detail: true, userId: true, userEmail: true, createdAt: true },
    });
  },

  userNames(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  },
};
