import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { offersService } from './offers.service';

/** WEB · FASE 05 — «Promociones y servicios»: PMS data for the editor (promotions engine, services, attributes). */
export const offersController = {
  async source(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await offersService.source(req.scope)));
  },
};
