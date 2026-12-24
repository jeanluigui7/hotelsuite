import { z } from 'zod';

export const createAgentSchema = z.object({ name: z.string().trim().min(1).max(60) });
export type CreateAgentDto = z.infer<typeof createAgentSchema>;

export const updateAgentSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  defaultPrinter: z.string().trim().max(200).nullable().optional(),
  active: z.boolean().optional(),
});
export type UpdateAgentDto = z.infer<typeof updateAgentSchema>;

export const testPrintSchema = z.object({
  agentId: z.string().min(1).optional(),
  printer: z.string().trim().max(200).optional(),
});
export type TestPrintDto = z.infer<typeof testPrintSchema>;

export const JOB_STATUSES = ['PENDING', 'SENT', 'PRINTED', 'FAILED', 'CANCELLED'] as const;

export const listJobsQuerySchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListJobsQuery = z.infer<typeof listJobsQuerySchema>;

// ── Agent (bridge) payloads ──
export const heartbeatSchema = z.object({
  version: z.string().max(40).optional(),
  hostname: z.string().max(120).optional(),
  printers: z
    .array(
      z.object({
        name: z.string().max(200),
        port: z.string().max(200).optional(),
        driver: z.string().max(200).optional(),
        status: z.string().max(60).optional(),
      }),
    )
    .max(50)
    .default([]),
});
export type HeartbeatDto = z.infer<typeof heartbeatSchema>;

export const pullQuerySchema = z.object({
  wait: z.coerce.number().int().min(0).max(30).default(25),
  resume: z.enum(['0', '1']).optional(),
});

export const ackSchema = z.object({ ok: z.boolean(), error: z.string().max(500).optional() });
export type AckDto = z.infer<typeof ackSchema>;
