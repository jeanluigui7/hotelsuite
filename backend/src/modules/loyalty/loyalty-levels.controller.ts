import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import type { RequestScope } from '../../shared/context';
import { loyaltyLevelsService } from './loyalty-levels.service';
import { levelInputSchema, levelRulesSchema, levelStatusSchema } from './loyalty-levels.schema';

function scopeOf(req: Request): RequestScope {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

export const loyaltyLevelsController = {
  async list(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyLevelsService.list()));
  },
  async options(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyLevelsService.options()));
  },
  async getById(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyLevelsService.getById(req.params.id)));
  },
  async create(req: Request, res: Response): Promise<void> {
    const input = levelInputSchema.parse(req.body);
    res.status(201).json(ok(await loyaltyLevelsService.create(scopeOf(req), input)));
  },
  async update(req: Request, res: Response): Promise<void> {
    const input = levelInputSchema.parse(req.body);
    res.status(200).json(ok(await loyaltyLevelsService.update(scopeOf(req), req.params.id, input)));
  },
  async setStatus(req: Request, res: Response): Promise<void> {
    const { status } = levelStatusSchema.parse(req.body);
    res.status(200).json(ok(await loyaltyLevelsService.setStatus(scopeOf(req), req.params.id, status)));
  },
  async remove(req: Request, res: Response): Promise<void> {
    await loyaltyLevelsService.remove(scopeOf(req), req.params.id);
    res.status(200).json(ok({ deleted: true }));
  },
  async loadReference(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await loyaltyLevelsService.loadReference(scopeOf(req))));
  },
  async updateRules(req: Request, res: Response): Promise<void> {
    const rules = levelRulesSchema.parse(req.body);
    res.status(200).json(ok(await loyaltyLevelsService.updateRules(scopeOf(req), rules)));
  },
};
