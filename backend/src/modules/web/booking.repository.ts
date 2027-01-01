import { prisma } from '../../config/prisma';

/**
 * WEB · FASE 04 — read-only queries for online reservation requests. Reservations themselves are
 * created by the existing Reservas module (reservationsService.create); nothing here writes.
 */
export const bookingRepository = {
  findBranch(branchId: string) {
    return prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, name: true, status: true, currency: true } });
  },

  /** Web requests sent from one phone since a date (anti-abuse limit per phone). */
  countWebRequestsByPhone(branchId: string, phone: string, since: Date) {
    return prisma.reservation.count({ where: { branchId, origin: 'WEB', contactPhone: phone, createdAt: { gte: since } } });
  },

  /** Web requests still tentative (waiting for reception). */
  countPendingWebRequests(branchId: string) {
    return prisma.reservation.count({ where: { branchId, origin: 'WEB', status: 'PENDING' } });
  },

  /** Latest web requests (Reservas online screen). */
  latestWebRequests(branchId: string, take = 8) {
    return prisma.reservation.findMany({
      where: { branchId, origin: 'WEB' },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true, code: true, status: true, contactName: true, expectedCheckInAt: true, expectedCheckOutAt: true,
        total: true, createdAt: true, rooms: { select: { roomTypeName: true } },
      },
    });
  },
};
