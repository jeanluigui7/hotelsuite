import type { Prisma, PrintAgent, PrintQueueJob } from '@prisma/client';
import { prisma } from '../../config/prisma';

/** Every job column except the (large) payload, for listings. */
const JOB_SUMMARY = {
  id: true, branchId: true, agentId: true, printer: true, kind: true, title: true, format: true, status: true,
  attempts: true, idempotencyKey: true, error: true, source: true, createdByUserId: true, claimedAt: true,
  printedAt: true, createdAt: true, updatedAt: true,
} satisfies Prisma.PrintQueueJobSelect;

/** Data access for print agents (bridges) and the print job queue. Only file that touches Prisma. */
export const printQueueRepository = {
  async branchName(branchId: string): Promise<string | null> {
    const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
    return b?.name ?? null;
  },

  // ── Agents ──
  listAgents(branchId: string): Promise<PrintAgent[]> {
    return prisma.printAgent.findMany({ where: { branchId }, orderBy: { createdAt: 'asc' } });
  },
  findAgent(id: string): Promise<PrintAgent | null> {
    return prisma.printAgent.findUnique({ where: { id } });
  },
  findAgentByTokenHash(tokenHash: string): Promise<PrintAgent | null> {
    return prisma.printAgent.findUnique({ where: { tokenHash } });
  },
  createAgent(data: { branchId: string; name: string; tokenHash: string }): Promise<PrintAgent> {
    return prisma.printAgent.create({ data });
  },
  updateAgent(id: string, data: Prisma.PrintAgentUpdateInput): Promise<PrintAgent> {
    return prisma.printAgent.update({ where: { id }, data });
  },
  deleteAgent(id: string): Promise<PrintAgent> {
    return prisma.printAgent.delete({ where: { id } });
  },

  // ── Jobs ──
  findJob(id: string): Promise<PrintQueueJob | null> {
    return prisma.printQueueJob.findUnique({ where: { id } });
  },
  findJobByKey(idempotencyKey: string): Promise<PrintQueueJob | null> {
    return prisma.printQueueJob.findUnique({ where: { idempotencyKey } });
  },
  createJob(data: Prisma.PrintQueueJobUncheckedCreateInput): Promise<PrintQueueJob> {
    return prisma.printQueueJob.create({ data });
  },
  async listJobs(
    branchId: string,
    opts: { status?: string; skip: number; take: number },
  ): Promise<{ items: Omit<PrintQueueJob, 'payload'>[]; total: number }> {
    const where: Prisma.PrintQueueJobWhereInput = { branchId, ...(opts.status ? { status: opts.status } : {}) };
    const [items, total] = await Promise.all([
      prisma.printQueueJob.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: opts.skip,
        take: opts.take,
        select: JOB_SUMMARY,
      }),
      prisma.printQueueJob.count({ where }),
    ]);
    return { items, total };
  },
  countByStatus(branchId: string): Promise<{ status: string; _count: { _all: number } }[]> {
    return prisma.printQueueJob
      .groupBy({ by: ['status'], where: { branchId }, _count: { _all: true } })
      .then((rows) => rows.map((r) => ({ status: r.status, _count: { _all: r._count._all } })));
  },

  /** Pending jobs an agent may take: its branch, addressed to it or to any agent. Oldest first. */
  pendingFor(agent: PrintAgent, take: number): Promise<PrintQueueJob[]> {
    return prisma.printQueueJob.findMany({
      where: { branchId: agent.branchId, status: 'PENDING', OR: [{ agentId: null }, { agentId: agent.id }] },
      orderBy: { createdAt: 'asc' },
      take,
    });
  },
  /** Atomic claim: only succeeds if the job is still PENDING (two agents never get the same job). */
  async claim(jobId: string, agentId: string): Promise<boolean> {
    const r = await prisma.printQueueJob.updateMany({
      where: { id: jobId, status: 'PENDING' },
      data: { status: 'SENT', agentId, claimedAt: new Date(), attempts: { increment: 1 } },
    });
    return r.count === 1;
  },
  /** Jobs sent to an agent that never confirmed (agent crashed / lost network mid-job). */
  staleSent(branchId: string, olderThan: Date): Promise<PrintQueueJob[]> {
    return prisma.printQueueJob.findMany({ where: { branchId, status: 'SENT', claimedAt: { lt: olderThan } } });
  },
  /** A restarted agent gets back the jobs its previous process took but never confirmed. */
  async requeueSentFor(agentId: string): Promise<number> {
    const r = await prisma.printQueueJob.updateMany({ where: { agentId, status: 'SENT' }, data: { status: 'PENDING', claimedAt: null } });
    return r.count;
  },
  /** Conditional transition (guards against races: only applies if the job is still in `from`). */
  async transition(jobId: string, from: string[], data: Prisma.PrintQueueJobUpdateManyMutationInput): Promise<boolean> {
    const r = await prisma.printQueueJob.updateMany({ where: { id: jobId, status: { in: from } }, data });
    return r.count === 1;
  },
};
