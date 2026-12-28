import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { loyaltyService } from './loyalty.service';
import { listMovementsQuerySchema } from './loyalty.schema';

export const loyaltyController = {
  async config(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await loyaltyService.config(req.scope)));
  },

  async listMovements(req: Request, res: Response): Promise<void> {
    const q = listMovementsQuerySchema.parse(req.query);
    const { items, meta } = await loyaltyService.listMovements(q);
    res.status(200).json(ok(items, meta));
  },

  /** Historial de un cliente: la MISMA función/fuente que el submenú, fijando el cliente. */
  async guestMovements(req: Request, res: Response): Promise<void> {
    const q = listMovementsQuerySchema.parse({ ...req.query, guestId: req.params.id });
    const { items, meta } = await loyaltyService.listMovements(q);
    res.status(200).json(ok(items, meta));
  },

  async movementsSummary(req: Request, res: Response): Promise<void> {
    const q = listMovementsQuerySchema.parse(req.query);
    res.status(200).json(ok(await loyaltyService.movementsSummary(q)));
  },

  async movementFilterOptions(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyService.movementFilterOptions()));
  },

  async exportMovements(req: Request, res: Response): Promise<void> {
    const q = listMovementsQuerySchema.parse(req.query);
    const { items, total, truncated } = await loyaltyService.exportMovements(q);
    res.status(200).json(ok(items, { total, truncated }));
  },

  async movementDetail(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyService.movementDetail(req.params.id)));
  },
};
