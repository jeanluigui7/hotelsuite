import { prisma } from '../../config/prisma';

/**
 * WEB · FASE 03 — read-only access to the PMS catalogs the web catalog reuses (Tipos de habitación,
 * Atributos, Tarifas, Habitaciones). Nothing here writes to those tables.
 */
const attributeSelect = { id: true, name: true, icon: true, status: true } as const;

export const catalogRepository = {
  roomTypes(branchId: string) {
    return prisma.roomType.findMany({
      where: { branchId },
      select: {
        id: true, name: true, description: true, capacity: true, status: true,
        attributes: { select: { attribute: { select: attributeSelect } } },
        rates: {
          select: { id: true, label: true, durationMinutes: true, price: true, status: true, special: true, pernocta: true },
          orderBy: [{ durationMinutes: 'asc' }, { label: 'asc' }],
        },
      },
      orderBy: { name: 'asc' },
    });
  },

  rooms(branchId: string) {
    return prisma.room.findMany({
      where: { branchId },
      select: {
        id: true, number: true, floor: true, status: true, blocked: true, roomTypeId: true,
        attributeOverrides: { select: { mode: true, attribute: { select: attributeSelect } } },
      },
    });
  },

  typeNames(branchId: string) {
    return prisma.roomType.findMany({ where: { branchId }, select: { id: true, name: true } });
  },
  roomNumbers(branchId: string) {
    return prisma.room.findMany({ where: { branchId }, select: { id: true, number: true } });
  },

  /** Ids of the rooms that have a photo loaded in the PMS (the photo itself is not read here). */
  async roomIdsWithPhoto(branchId: string): Promise<Set<string>> {
    const rows = await prisma.room.findMany({
      where: { branchId, AND: [{ imageUrl: { not: null } }, { imageUrl: { not: '' } }] },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  },

  roomPhotos(branchId: string, roomIds: string[]) {
    return prisma.room.findMany({ where: { branchId, id: { in: roomIds } }, select: { id: true, number: true, imageUrl: true } });
  },

  /** Library files created by a previous import of a room photo (identified by their original name). */
  importedRoomPhotos(branchId: string, originalNames: string[]) {
    if (!originalNames.length) return Promise.resolve([]);
    return prisma.mediaAsset.findMany({ where: { branchId, deletedAt: null, originalName: { in: originalNames } } });
  },
};
