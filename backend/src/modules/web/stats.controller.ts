import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { statsQuerySchema, statsService } from './stats.service';
import { eventsService, trackSchema } from './events.service';

const branchParam = z.object({ id: z.string().trim().min(1, 'Hotel no encontrado').max(64) });

/** WEB · FASE 06 — «Estadísticas» (admin) and the anonymous event endpoint of the public page. */
export const statsController = {
  async stats(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await statsService.stats(req.scope, statsQuerySchema.parse(req.query))));
  },
  /** Public: always 204 once the body is valid (ignored events — bots, unknown branch — are silent). */
  async track(req: Request, res: Response): Promise<void> {
    const { id } = branchParam.parse(req.params);
    const dto = trackSchema.parse(req.body);
    await eventsService.track(id, dto, req.get('user-agent'));
    res.status(204).end();
  },
};
