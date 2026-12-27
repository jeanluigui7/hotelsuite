import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

export const guestsRepository = {
  list(args: {
    where: Prisma.GuestWhereInput;
    skip: number;
    take: number;
    orderBy: Prisma.GuestOrderByWithRelationInput;
  }) {
    return prisma.guest.findMany(args);
  },

  count(where: Prisma.GuestWhereInput) {
    return prisma.guest.count({ where });
  },

  findById(id: string) {
    return prisma.guest.findUnique({ where: { id } });
  },

  findByDocument(documentType: string, documentNumber: string) {
    return prisma.guest.findUnique({
      where: { documentType_documentNumber: { documentType, documentNumber } },
    });
  },

  create(data: Prisma.GuestUncheckedCreateInput) {
    return prisma.guest.create({ data });
  },

  update(id: string, data: Prisma.GuestUpdateInput) {
    return prisma.guest.update({ where: { id }, data });
  },

  delete(id: string) {
    return prisma.guest.delete({ where: { id } });
  },

  /** Indicadores de Clientes: total, con estadías, activos desde `since` e ingresos de hospedaje. */
  async statsAggregates(since: Date): Promise<{ totalClientes: number; conEstadias: number; activosMes: number; ingresos: number }> {
    const valid = { status: { not: 'CANCELLED' } };
    const [totalClientes, agg, withStays, active] = await Promise.all([
      prisma.guest.count(),
      prisma.stay.aggregate({ where: valid, _sum: { priceAgreed: true } }),
      prisma.stay.groupBy({ by: ['guestId'], where: valid }),
      prisma.stay.groupBy({ by: ['guestId'], where: { ...valid, checkInAt: { gte: since } } }),
    ]);
    return { totalClientes, conEstadias: withStays.length, activosMes: active.length, ingresos: Number(agg._sum.priceAgreed ?? 0) };
  },

  /** Ficha del cliente: sus estadías (titular o acompañante) con sucursal, habitación y folio. */
  staysOfGuest(guestId: string, take: number) {
    return prisma.stay.findMany({
      where: { OR: [{ guestId }, { additionalGuests: { some: { guestId } } }] },
      orderBy: { checkInAt: 'desc' },
      take,
      select: {
        id: true, guestId: true, status: true, checkInAt: true, checkOutAt: true, plannedCheckoutAt: true,
        durationMinutes: true, priceAgreed: true, folioCode: true, renewalCount: true,
        branch: { select: { name: true } },
        room: { select: { number: true } },
        rate: { select: { label: true } },
      },
    });
  },
};
