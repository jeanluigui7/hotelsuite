import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

/** WEB · FASE 02 — persistence of the web configuration and the media library (only place touching Prisma). */
export const siteRepository = {
  findSite(branchId: string) {
    return prisma.webSite.findUnique({ where: { branchId } });
  },
  createSite(branchId: string, draftJson: string) {
    return prisma.webSite.create({ data: { branchId, draftJson } });
  },
  /** Optimistic update of the draft: only succeeds if the revision still matches. Returns rows updated. */
  async updateDraft(branchId: string, expectedRevision: number, draftJson: string, userId: string | null): Promise<number> {
    const r = await prisma.webSite.updateMany({
      where: { branchId, draftRevision: expectedRevision },
      data: { draftJson, draftRevision: { increment: 1 }, draftUpdatedAt: new Date(), draftUpdatedById: userId },
    });
    return r.count;
  },
  /** Publishes the stored draft and records the immutable history row, atomically. */
  async publish(branchId: string, expectedRevision: number, json: string, userId: string | null, note: string | null) {
    return prisma.$transaction(async (tx) => {
      const site = await tx.webSite.findUnique({ where: { branchId } });
      if (!site || site.draftRevision !== expectedRevision) return null;
      const version = site.publishedVersion + 1;
      const now = new Date();
      await tx.webSite.update({
        where: { branchId },
        data: { publishedJson: json, publishedVersion: version, publishedAt: now, publishedById: userId },
      });
      return tx.webSitePublication.create({ data: { branchId, version, json, publishedById: userId, publishedAt: now, note } });
    });
  },
  listPublications(branchId: string, take = 30) {
    return prisma.webSitePublication.findMany({
      where: { branchId }, orderBy: { publishedAt: 'desc' }, take,
      select: { id: true, version: true, publishedAt: true, publishedById: true, note: true },
    });
  },
  findPublication(branchId: string, id: string) {
    return prisma.webSitePublication.findFirst({ where: { id, branchId } });
  },

  // ── Data reused from other modules (read-only) ──
  findBranch(branchId: string) {
    return prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true, name: true, legalName: true, status: true, address: true, mapsUrl: true, email: true, logoUrl: true,
        phone: true, landline: true, mobile: true, whatsapp: true, whatsappSameAsMobile: true,
        website: true, facebook: true, instagram: true, tiktok: true, currency: true,
      },
    });
  },
  async getSetting(branchId: string, key: string): Promise<string | null> {
    const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
    return s?.value ?? null;
  },
  /** Active promotions published on the LANDING channel (branch-specific or global), from the central engine. */
  activeLandingPromotions(branchId: string, now: Date) {
    return prisma.promotion.findMany({
      where: {
        status: 'ACTIVE',
        OR: [{ branchId }, { branchId: null }],
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      select: { id: true, name: true, description: true, channelsJson: true, startsAt: true, endsAt: true, priority: true },
      orderBy: [{ priority: 'desc' }, { name: 'asc' }],
    });
  },
  async userNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  },

  // ── Media library ──
  listAssets(branchId: string, where: Prisma.MediaAssetWhereInput = {}) {
    return prisma.mediaAsset.findMany({ where: { branchId, deletedAt: null, ...where }, orderBy: { createdAt: 'desc' } });
  },
  findAsset(branchId: string, id: string) {
    return prisma.mediaAsset.findFirst({ where: { id, branchId, deletedAt: null } });
  },
  findAssetsByIds(branchId: string, ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.mediaAsset.findMany({ where: { branchId, deletedAt: null, id: { in: ids } } });
  },
  async usedBytes(branchId: string): Promise<number> {
    const r = await prisma.mediaAsset.aggregate({ where: { branchId, deletedAt: null }, _sum: { sizeBytes: true } });
    return r._sum.sizeBytes ?? 0;
  },
  createAsset(data: Prisma.MediaAssetUncheckedCreateInput) {
    return prisma.mediaAsset.create({ data });
  },
  updateAsset(id: string, data: Prisma.MediaAssetUncheckedUpdateInput) {
    return prisma.mediaAsset.update({ where: { id }, data });
  },
  softDeleteAsset(id: string, userId: string | null) {
    return prisma.mediaAsset.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } });
  },
};
