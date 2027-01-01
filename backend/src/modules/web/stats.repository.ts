import { prisma } from '../../config/prisma';

/** Safety cap of events read for one period (aggregation happens in memory). */
const MAX_EVENTS = 250_000;
/** SQL Server accepts ~2100 parameters per statement: big IN lists go in chunks. */
const CHUNK = 1000;

/** WEB · FASE 06 — read-only queries for «Estadísticas». Only reads; filtered by branch. */
export const statsRepository = {
  events(branchId: string, from: Date, to: Date) {
    return prisma.webEvent.findMany({
      where: { branchId, createdAt: { gte: from, lt: to } },
      select: {
        type: true, visitorId: true, sessionId: true, device: true, source: true, campaign: true,
        roomTypeId: true, promotionId: true, reservationId: true, createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_EVENTS,
    });
  },

  /** Submit events of some reservations (their source and promotion), whatever the period. */
  async submitsOf(branchId: string, reservationIds: string[]) {
    const out: Array<{ reservationId: string | null; source: string; campaign: string | null; promotionId: string | null }> = [];
    for (let i = 0; i < reservationIds.length; i += CHUNK) {
      const ids = reservationIds.slice(i, i + CHUNK);
      out.push(...(await prisma.webEvent.findMany({
        where: { branchId, type: 'BOOKING_SUBMIT', reservationId: { in: ids } },
        select: { reservationId: true, source: true, campaign: true, promotionId: true },
      })));
    }
    return out;
  },

  async firstEventAt(branchId: string): Promise<Date | null> {
    const r = await prisma.webEvent.findFirst({ where: { branchId }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return r?.createdAt ?? null;
  },

  /** Reservations that came from the web, created in the period. */
  webReservations(branchId: string, from: Date, to: Date) {
    return prisma.reservation.findMany({
      where: { branchId, origin: 'WEB', createdAt: { gte: from, lt: to } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, code: true, status: true, contactName: true, total: true, createdAt: true,
        expectedCheckInAt: true, roomTypeId: true, internalNote: true,
        rooms: { select: { roomTypeName: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
      },
    });
  },

  /** First action of a PMS user on each reservation (audit log), to measure the attention time. */
  async firstStaffActions(branchId: string, reservationIds: string[]): Promise<Map<string, Date>> {
    const out = new Map<string, Date>();
    for (let i = 0; i < reservationIds.length; i += CHUNK) {
      const ids = reservationIds.slice(i, i + CHUNK);
      const rows = await prisma.activityLog.groupBy({
        by: ['entityId'],
        where: { branchId, entityId: { in: ids }, userId: { not: null } },
        _min: { createdAt: true },
      });
      for (const r of rows) if (r.entityId && r._min.createdAt) out.set(r.entityId, r._min.createdAt);
    }
    return out;
  },

  roomTypes(branchId: string) {
    return prisma.roomType.findMany({ where: { branchId }, select: { id: true, name: true } });
  },

  async promotionNames(ids: string[]) {
    if (!ids.length) return [];
    return prisma.promotion.findMany({ where: { id: { in: ids.slice(0, CHUNK) } }, select: { id: true, name: true } });
  },
};
