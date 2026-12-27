import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

const listInclude = { roomType: { select: { id: true, name: true } } } satisfies Prisma.RoomInclude;

const mapInclude = {
  roomType: {
    select: {
      id: true,
      name: true,
      attributes: { include: { attribute: { select: { name: true, icon: true } } } },
    },
  },
  stays: {
    where: { status: 'OPEN' },
    take: 1,
    orderBy: { checkInAt: 'desc' },
    include: {
      guest: { select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true, nationality: true, phone: true } },
      _count: { select: { additionalGuests: true } },
    },
  },
} satisfies Prisma.RoomInclude;

export type RoomForMap = Prisma.RoomGetPayload<{ include: typeof mapInclude }>;

export const roomsRepository = {
  list(args: {
    where: Prisma.RoomWhereInput;
    skip: number;
    take: number;
    orderBy: Prisma.RoomOrderByWithRelationInput[];
  }) {
    return prisma.room.findMany({ ...args, include: listInclude });
  },
  count(where: Prisma.RoomWhereInput) {
    return prisma.room.count({ where });
  },
  map(branchId: string) {
    return prisma.room.findMany({
      where: { branchId },
      include: mapInclude,
      orderBy: [{ floor: 'asc' }, { number: 'asc' }],
    });
  },
  findById(id: string) {
    return prisma.room.findUnique({ where: { id }, include: listInclude });
  },
  create(data: Prisma.RoomUncheckedCreateInput) {
    return prisma.room.create({ data, include: listInclude });
  },
  update(id: string, data: Prisma.RoomUpdateInput) {
    return prisma.room.update({ where: { id }, data, include: listInclude });
  },
  updateStatus(id: string, status: string) {
    return prisma.room.update({ where: { id }, data: { status }, include: listInclude });
  },
  countStays(roomId: string) {
    return prisma.stay.count({ where: { roomId } });
  },
  async delete(id: string) {
    // Los ajustes de atributos son NoAction: se limpian antes de borrar la habitación.
    await prisma.roomAttributeOverride.deleteMany({ where: { roomId: id } });
    return prisma.room.delete({ where: { id } });
  },
  /** Atributos del catálogo de la sucursal con esos ids (para validar el guardado). */
  attributesInBranch(branchId: string, ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.roomAttribute.findMany({ where: { branchId, id: { in: ids } }, select: { id: true } });
  },
  typeAttributeIds(roomTypeId: string) {
    return prisma.roomTypeAttribute.findMany({ where: { roomTypeId }, select: { attributeId: true } });
  },
  overrides(roomId: string) {
    return prisma.roomAttributeOverride.findMany({ where: { roomId }, select: { attributeId: true, mode: true } });
  },
  /** Reemplaza los ajustes de atributos de UNA habitación (atómico; no toca el tipo ni otras). */
  replaceOverrides(roomId: string, rows: Array<{ attributeId: string; mode: 'ADD' | 'REMOVE' }>) {
    return prisma.$transaction([
      prisma.roomAttributeOverride.deleteMany({ where: { roomId } }),
      ...(rows.length ? [prisma.roomAttributeOverride.createMany({ data: rows.map((x) => ({ ...x, roomId })) })] : []),
    ]);
  },
};
