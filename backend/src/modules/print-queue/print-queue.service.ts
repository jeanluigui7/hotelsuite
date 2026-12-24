import { createHash, randomBytes, randomUUID } from 'crypto';
import type { PrintAgent, PrintQueueJob } from '@prisma/client';
import { logger } from '../../config/logger';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '../../shared/errors';
import { ticketsConfigService } from '../tickets-config/tickets-config.service';
import { renderEscPos, type TicketDoc } from './escpos';
import { printQueueRepository as repo } from './print-queue.repository';
import type { AckDto, CreateAgentDto, HeartbeatDto, ListJobsQuery, TestPrintDto, UpdateAgentDto } from './print-queue.schema';

/**
 * Centralized printing (PoC). The PMS backend keeps a queue of print jobs; a local "print bridge"
 * agent (e.g. the reception PC, running as a Windows service) connects OUTBOUND to this API,
 * long-polls for jobs, prints them as raw ESC/POS and confirms. Any device (PC, tablet) or any
 * server-side event only has to call `enqueue` / `enqueueSafe` — the single internal print interface.
 */

/** An agent counts as online if it reported within this window (it polls every ≤25 s). */
const ONLINE_MS = 75_000;
/** A job sent to an agent and not confirmed within this time goes back to the queue. */
const ACK_TIMEOUT_MS = 120_000;
/** Max deliveries of a job before it is marked FAILED. */
const MAX_ATTEMPTS = 3;

export interface EnqueueInput {
  branchId: string;
  kind: string;
  title?: string;
  doc: TicketDoc;
  /** Same key ⇒ same job (no duplicates even if the caller retries). */
  idempotencyKey?: string;
  agentId?: string | null;
  printer?: string | null;
  source?: string;
  createdByUserId?: string | null;
}

// ── Long-poll wake-ups: pollers waiting per branch are woken as soon as a job is enqueued. ──
const waiters = new Map<string, Set<() => void>>();

function wake(branchId: string): void {
  const set = waiters.get(branchId);
  if (!set) return;
  waiters.delete(branchId);
  set.forEach((fn) => fn());
}

function waitForWork(branchId: string, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let set = waiters.get(branchId);
    if (!set) {
      set = new Set();
      waiters.set(branchId, set);
    }
    const done = (): void => {
      clearTimeout(timer);
      waiters.get(branchId)?.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    set.add(done);
    signal?.addEventListener('abort', done, { once: true });
  });
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const newToken = (): string => `rpa_${randomBytes(32).toString('base64url')}`;

interface AgentPrinter { name: string; port?: string; driver?: string; status?: string }

function parsePrinters(raw: string | null): AgentPrinter[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as AgentPrinter[]) : [];
  } catch {
    return [];
  }
}

function serializeAgent(a: PrintAgent) {
  return {
    id: a.id,
    name: a.name,
    active: a.active,
    defaultPrinter: a.defaultPrinter,
    printers: parsePrinters(a.printers),
    version: a.version,
    hostname: a.hostname,
    lastSeenAt: a.lastSeenAt,
    online: a.active && !!a.lastSeenAt && Date.now() - a.lastSeenAt.getTime() < ONLINE_MS,
    createdAt: a.createdAt,
  };
}

function limaDateTime(d: Date): string {
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}

async function ownAgent(scope: RequestScope, id: string): Promise<PrintAgent> {
  const branchId = requireActiveBranch(scope);
  const agent = await repo.findAgent(id);
  if (!agent || agent.branchId !== branchId) throw new NotFoundError('Puente de impresión no encontrado');
  return agent;
}

async function ownJob(scope: RequestScope, id: string): Promise<PrintQueueJob> {
  const branchId = requireActiveBranch(scope);
  const job = await repo.findJob(id);
  if (!job || job.branchId !== branchId) throw new NotFoundError('Trabajo de impresión no encontrado');
  return job;
}

/** Jobs an agent took but never confirmed go back to the queue (or FAILED after MAX_ATTEMPTS). */
async function recoverStale(branchId: string): Promise<void> {
  const stale = await repo.staleSent(branchId, new Date(Date.now() - ACK_TIMEOUT_MS));
  for (const job of stale) {
    if (job.attempts >= MAX_ATTEMPTS) {
      await repo.transition(job.id, ['SENT'], { status: 'FAILED', error: 'El puente no confirmó la impresión' });
    } else {
      await repo.transition(job.id, ['SENT'], { status: 'PENDING', claimedAt: null });
    }
  }
}

export const printQueueService = {
  // ───────────────────────── Internal print interface ─────────────────────────

  /** Queues a document for printing. Idempotent by `idempotencyKey`. */
  async enqueue(input: EnqueueInput): Promise<PrintQueueJob> {
    const key = input.idempotencyKey ?? `job:${randomUUID()}`;
    const existing = await repo.findJobByKey(key);
    if (existing) return existing;
    const payload = renderEscPos(input.doc).toString('base64');
    let job: PrintQueueJob;
    try {
      job = await repo.createJob({
        branchId: input.branchId,
        agentId: input.agentId ?? null,
        printer: input.printer || null,
        kind: input.kind,
        title: input.title ?? null,
        format: 'ESCPOS',
        payload,
        status: 'PENDING',
        idempotencyKey: key,
        source: input.source ?? null,
        createdByUserId: input.createdByUserId ?? null,
      });
    } catch (err) {
      // Concurrent call with the same key won the race: return that job instead of duplicating.
      const again = await repo.findJobByKey(key);
      if (again) return again;
      throw err;
    }
    wake(input.branchId);
    return job;
  },

  /**
   * Same as `enqueue` but NEVER throws: a printing problem must not block a PMS operation
   * (check-in, payment, cash close…). Returns null and logs on failure.
   */
  async enqueueSafe(input: EnqueueInput): Promise<PrintQueueJob | null> {
    try {
      return await this.enqueue(input);
    } catch (err) {
      logger.warn({ err, kind: input.kind, branchId: input.branchId }, 'print-queue: enqueue failed');
      return null;
    }
  },

  // ───────────────────────── Admin panel ─────────────────────────

  async listAgents(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    return (await repo.listAgents(branchId)).map(serializeAgent);
  },

  /** Creates a bridge and returns its token ONCE (only the hash is stored). */
  async createAgent(scope: RequestScope, dto: CreateAgentDto) {
    const branchId = requireActiveBranch(scope);
    const token = newToken();
    const agent = await repo.createAgent({ branchId, name: dto.name, tokenHash: hashToken(token) });
    return { agent: serializeAgent(agent), token };
  },

  async updateAgent(scope: RequestScope, id: string, dto: UpdateAgentDto) {
    await ownAgent(scope, id);
    const agent = await repo.updateAgent(id, {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.defaultPrinter !== undefined ? { defaultPrinter: dto.defaultPrinter || null } : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
    });
    return serializeAgent(agent);
  },

  /** Issues a new token; the previous one stops working immediately. */
  async rotateToken(scope: RequestScope, id: string) {
    await ownAgent(scope, id);
    const token = newToken();
    const agent = await repo.updateAgent(id, { tokenHash: hashToken(token) });
    return { agent: serializeAgent(agent), token };
  },

  async removeAgent(scope: RequestScope, id: string) {
    await ownAgent(scope, id);
    await repo.deleteAgent(id);
    return { id };
  },

  async listJobs(scope: RequestScope, q: ListJobsQuery) {
    const branchId = requireActiveBranch(scope);
    await recoverStale(branchId);
    const { items, total } = await repo.listJobs(branchId, { status: q.status, skip: (q.page - 1) * q.pageSize, take: q.pageSize });
    const counts = await repo.countByStatus(branchId);
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
    return { items, total, page: q.page, pageSize: q.pageSize, byStatus };
  },

  /** Test ticket: proves the whole chain (queue → bridge → printer) end to end. */
  async testPrint(scope: RequestScope, dto: TestPrintDto) {
    const branchId = requireActiveBranch(scope);
    const agents = (await repo.listAgents(branchId)).filter((a) => a.active);
    if (!agents.length) throw new ValidationError('No hay un puente de impresión activo en esta sucursal');
    const agent = dto.agentId ? agents.find((a) => a.id === dto.agentId) : agents[0];
    if (!agent) throw new NotFoundError('Puente de impresión no encontrado');

    const [cfg, branch] = await Promise.all([ticketsConfigService.get(scope), repo.branchName(branchId)]);
    const printer = dto.printer || agent.defaultPrinter || '';
    const now = new Date();
    const doc: TicketDoc = {
      paper: cfg.print.paper,
      cut: cfg.print.autocut,
      lines: [
        { t: 'text', text: 'RIZZOS PMS', align: 'center', bold: true, size: 2 },
        { t: 'text', text: branch ?? '', align: 'center' },
        { t: 'sep' },
        { t: 'text', text: 'PRUEBA DE IMPRESIÓN AUTOMÁTICA', align: 'center', bold: true },
        { t: 'feed' },
        { t: 'kv', left: 'Puente', right: agent.name },
        { t: 'kv', left: 'Impresora', right: printer || 'Predeterminada' },
        { t: 'kv', left: 'Fecha', right: limaDateTime(now) },
        { t: 'sep' },
        { t: 'text', text: 'Acentos: á é í ó ú ü ñ Ñ ¿? ¡! °' },
        { t: 'kv', left: 'Habitación 101 · 1 noche', right: 'S/ 120.00' },
        { t: 'kv', left: 'TOTAL', right: 'S/ 120.00', bold: true },
        { t: 'sep' },
        { t: 'qr', data: 'https://rizzoshospedaje.com', size: 6 },
        { t: 'text', text: 'Si lee este ticket, la impresión automática funciona.', align: 'center' },
      ],
    };
    const job = await this.enqueue({
      branchId,
      kind: 'TEST',
      title: 'Prueba de impresión',
      doc,
      agentId: agent.id,
      printer: dto.printer || null,
      source: 'settings',
      createdByUserId: scope.userId,
    });
    return { id: job.id, status: job.status };
  },

  async retryJob(scope: RequestScope, id: string) {
    await ownJob(scope, id);
    const ok = await repo.transition(id, ['FAILED', 'CANCELLED'], { status: 'PENDING', attempts: 0, error: null, claimedAt: null });
    if (!ok) throw new ConflictError('Solo se puede reintentar un trabajo fallido o cancelado');
    wake(requireActiveBranch(scope));
    return { id, status: 'PENDING' };
  },

  async cancelJob(scope: RequestScope, id: string) {
    await ownJob(scope, id);
    const ok = await repo.transition(id, ['PENDING'], { status: 'CANCELLED' });
    if (!ok) throw new ConflictError('Solo se puede cancelar un trabajo pendiente');
    return { id, status: 'CANCELLED' };
  },

  // ───────────────────────── Bridge (agent) endpoints ─────────────────────────

  async authAgent(token: string): Promise<PrintAgent> {
    const agent = token ? await repo.findAgentByTokenHash(hashToken(token)) : null;
    if (!agent || !agent.active) throw new UnauthorizedError('Credenciales de puente inválidas');
    return agent;
  },

  async heartbeat(agent: PrintAgent, dto: HeartbeatDto) {
    const updated = await repo.updateAgent(agent.id, {
      lastSeenAt: new Date(),
      printers: JSON.stringify(dto.printers),
      ...(dto.version ? { version: dto.version } : {}),
      ...(dto.hostname ? { hostname: dto.hostname } : {}),
    });
    return { name: updated.name, defaultPrinter: updated.defaultPrinter };
  },

  /**
   * Long-poll: returns claimed jobs as soon as there are any, or [] after `waitSec`.
   * `resume`: first call of a (re)started agent → its unconfirmed jobs go back to the queue.
   * `signal`: aborted when the agent disconnects, so no job is claimed for a dead connection.
   */
  async pullJobs(agent: PrintAgent, waitSec: number, opts: { resume?: boolean; signal?: AbortSignal } = {}) {
    const deadline = Date.now() + waitSec * 1000;
    await repo.updateAgent(agent.id, { lastSeenAt: new Date() });
    if (opts.resume) await repo.requeueSentFor(agent.id);
    await recoverStale(agent.branchId);
    for (;;) {
      if (opts.signal?.aborted) return [];
      const claimed: PrintQueueJob[] = [];
      for (const job of await repo.pendingFor(agent, 10)) {
        if (await repo.claim(job.id, agent.id)) claimed.push(job);
      }
      if (claimed.length) {
        return claimed.map((j) => ({
          id: j.id,
          kind: j.kind,
          title: j.title,
          format: j.format,
          printer: j.printer || agent.defaultPrinter || null,
          payload: j.payload,
        }));
      }
      const left = deadline - Date.now();
      if (left <= 0) return [];
      // Wake up on enqueue, or re-check every 10 s at most (covers retries from another instance).
      await waitForWork(agent.branchId, Math.min(left, 10_000), opts.signal);
    }
  },

  /** Agent confirms a job. A late "ok" for a job that was re-queued still closes it (no reprint). */
  async ack(agent: PrintAgent, jobId: string, dto: AckDto) {
    const job = await repo.findJob(jobId);
    if (!job || job.branchId !== agent.branchId) throw new NotFoundError('Trabajo de impresión no encontrado');
    if (dto.ok) {
      await repo.transition(jobId, ['SENT', 'PENDING', 'FAILED'], { status: 'PRINTED', printedAt: new Date(), error: null, agentId: agent.id });
    } else {
      await repo.transition(jobId, ['SENT'], { status: 'FAILED', error: (dto.error ?? 'Error de impresión').slice(0, 500) });
    }
    const after = await repo.findJob(jobId);
    return { id: jobId, status: after?.status ?? job.status };
  },
};
