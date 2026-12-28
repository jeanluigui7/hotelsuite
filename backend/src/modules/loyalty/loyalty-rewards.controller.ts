import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import type { RequestScope } from '../../shared/context';
import { loyaltyRewardsService } from './loyalty-rewards.service';
import { listRedemptionsQuerySchema, listRewardsQuerySchema, rewardInputSchema, rewardStatusSchema } from './loyalty-rewards.schema';

function scopeOf(req: Request): RequestScope {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

export const loyaltyRewardsController = {
  async list(req: Request, res: Response): Promise<void> {
    const { items, meta } = await loyaltyRewardsService.list(scopeOf(req), listRewardsQuerySchema.parse(req.query));
    res.status(200).json(ok(items, meta));
  },
  async overview(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyRewardsService.overview(scopeOf(req))));
  },
  async catalogs(req: Request, res: Response): Promise<void> {
    const b = typeof req.query.rewardBranchId === 'string' ? req.query.rewardBranchId : undefined;
    res.status(200).json(ok(await loyaltyRewardsService.catalogs(scopeOf(req), b)));
  },
  async getById(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyRewardsService.getById(scopeOf(req), req.params.id)));
  },
  async create(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await loyaltyRewardsService.create(scopeOf(req), rewardInputSchema.parse(req.body))));
  },
  async update(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyRewardsService.update(scopeOf(req), req.params.id, rewardInputSchema.parse(req.body))));
  },
  async setStatus(req: Request, res: Response): Promise<void> {
    const { status } = rewardStatusSchema.parse(req.body);
    res.status(200).json(ok(await loyaltyRewardsService.setStatus(scopeOf(req), req.params.id, status)));
  },
  async remove(req: Request, res: Response): Promise<void> {
    await loyaltyRewardsService.remove(scopeOf(req), req.params.id);
    res.status(200).json(ok({ deleted: true }));
  },
  async listRedemptions(req: Request, res: Response): Promise<void> {
    const { items, meta } = await loyaltyRewardsService.listRedemptions(scopeOf(req), listRedemptionsQuerySchema.parse(req.query));
    res.status(200).json(ok(items, meta));
  },
  /** Canjes de un cliente (ficha): misma función que el historial general, fijando el cliente. */
  async guestRedemptions(req: Request, res: Response): Promise<void> {
    const q = listRedemptionsQuerySchema.parse({ ...req.query, guestId: req.params.id });
    const { items, meta } = await loyaltyRewardsService.listRedemptions(scopeOf(req), q);
    res.status(200).json(ok(items, meta));
  },
};
