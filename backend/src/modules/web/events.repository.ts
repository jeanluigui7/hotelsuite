import { prisma } from '../../config/prisma';

/** WEB · FASE 06 — writes of the anonymous public-web events (the only table this feature adds). */
export interface WebEventRow {
  branchId: string;
  type: string;
  visitorId: string | null;
  sessionId: string | null;
  device: string;
  source: string;
  campaign: string | null;
  roomTypeId: string | null;
  promotionId: string | null;
  reservationId: string | null;
}

export const eventsRepository = {
  findBranchStatus(branchId: string) {
    return prisma.branch.findUnique({ where: { id: branchId }, select: { status: true } });
  },

  create(row: WebEventRow) {
    return prisma.webEvent.create({ data: row, select: { id: true } });
  },

  /** Retention: removes events older than the given date (all branches). */
  purgeBefore(date: Date) {
    return prisma.webEvent.deleteMany({ where: { createdAt: { lt: date } } });
  },
};
