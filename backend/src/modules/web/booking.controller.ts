import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { bookingService, quoteSchema, requestSchema } from './booking.service';

// Branch ids are plain strings (some were seeded with readable ids such as rz-branch-…).
const branchParam = z.object({ id: z.string().trim().min(1, 'Hotel no encontrado').max(64) });

/** WEB · FASE 04 — Reservas online: public quote/request (no session) and the admin context. */
export const bookingController = {
  async quote(req: Request, res: Response): Promise<void> {
    const { id } = branchParam.parse(req.params);
    res.status(200).json(ok(await bookingService.quote(id, quoteSchema.parse(req.query))));
  },
  async request(req: Request, res: Response): Promise<void> {
    const { id } = branchParam.parse(req.params);
    const dto = requestSchema.parse(req.body);
    res.status(201).json(ok(await bookingService.request(id, dto, req.ip ?? 'unknown', req.get('user-agent'))));
  },
  async context(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await bookingService.context(req.scope)));
  },
};
