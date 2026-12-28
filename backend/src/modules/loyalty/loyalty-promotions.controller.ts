import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import type { RequestScope } from '../../shared/context';
import { loyaltyPromotionsService } from './loyalty-promotions.service';
import { listPromotionsQuerySchema, promotionInputSchema, promotionStatusSchema, simulateSchema } from './loyalty-promotions.schema';

function scopeOf(req: Request): RequestScope {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

/** Promociones y campañas (T6): solo req/res; la lógica vive en el servicio. */
export const loyaltyPromotionsController = {
  async list(req: Request, res: Response): Promise<void> {
    const { items, meta } = await loyaltyPromotionsService.list(scopeOf(req), listPromotionsQuerySchema.parse(req.query));
    res.status(200).json(ok(items, meta));
  },
  async overview(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyPromotionsService.overview(scopeOf(req))));
  },
  async getById(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyPromotionsService.getById(scopeOf(req), req.params.id)));
  },
  async create(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await loyaltyPromotionsService.create(scopeOf(req), promotionInputSchema.parse(req.body))));
  },
  async update(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyPromotionsService.update(scopeOf(req), req.params.id, promotionInputSchema.parse(req.body))));
  },
  async setStatus(req: Request, res: Response): Promise<void> {
    const { status } = promotionStatusSchema.parse(req.body);
    res.status(200).json(ok(await loyaltyPromotionsService.setStatus(scopeOf(req), req.params.id, status)));
  },
  async remove(req: Request, res: Response): Promise<void> {
    await loyaltyPromotionsService.remove(scopeOf(req), req.params.id);
    res.status(200).json(ok({ deleted: true }));
  },
  async simulate(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyPromotionsService.simulate(scopeOf(req), simulateSchema.parse(req.body))));
  },
};
