import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { printQueueService } from './print-queue.service';
import {
  ackSchema, createAgentSchema, heartbeatSchema, listJobsQuerySchema, pullQuerySchema, testPrintSchema, updateAgentSchema,
} from './print-queue.schema';

function agentToken(req: Request): string {
  return String(req.header('x-print-agent-token') ?? '').trim();
}

/** Admin panel (Configuración › Tickets › Impresión). */
export const printQueueController = {
  async listAgents(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.listAgents(req.scope)));
  },
  async createAgent(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(201).json(ok(await printQueueService.createAgent(req.scope, createAgentSchema.parse(req.body))));
  },
  async updateAgent(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.updateAgent(req.scope, req.params.id, updateAgentSchema.parse(req.body))));
  },
  async rotateToken(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.rotateToken(req.scope, req.params.id)));
  },
  async removeAgent(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.removeAgent(req.scope, req.params.id)));
  },
  async listJobs(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const r = await printQueueService.listJobs(req.scope, listJobsQuerySchema.parse(req.query));
    res.status(200).json(ok(r.items, { page: r.page, pageSize: r.pageSize, total: r.total, byStatus: r.byStatus }));
  },
  async testPrint(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(201).json(ok(await printQueueService.testPrint(req.scope, testPrintSchema.parse(req.body))));
  },
  async retryJob(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.retryJob(req.scope, req.params.id)));
  },
  async cancelJob(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await printQueueService.cancelJob(req.scope, req.params.id)));
  },
};

/** Print bridge (local agent): authenticated by its own token, no user JWT. */
export const printAgentController = {
  async heartbeat(req: Request, res: Response): Promise<void> {
    const agent = await printQueueService.authAgent(agentToken(req));
    res.status(200).json(ok(await printQueueService.heartbeat(agent, heartbeatSchema.parse(req.body))));
  },
  async pull(req: Request, res: Response): Promise<void> {
    const agent = await printQueueService.authAgent(agentToken(req));
    const { wait, resume } = pullQuerySchema.parse(req.query);
    // Agent gone (closed connection) before we answer → stop waiting and claim nothing.
    const ctrl = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ctrl.abort();
    });
    const jobs = await printQueueService.pullJobs(agent, wait, { resume: resume === '1', signal: ctrl.signal });
    if (!ctrl.signal.aborted) res.status(200).json(ok(jobs));
  },
  async ack(req: Request, res: Response): Promise<void> {
    const agent = await printQueueService.authAgent(agentToken(req));
    res.status(200).json(ok(await printQueueService.ack(agent, req.params.id, ackSchema.parse(req.body))));
  },
};
