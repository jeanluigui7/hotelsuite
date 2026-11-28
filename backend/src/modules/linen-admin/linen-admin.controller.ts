import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { linenAdminService, transferSchema, transferBulkSchema, transferBetweenFloorsSchema, replenishSchema, writeoffSchema, createItemSchema, updateItemSchema, receiveCleanSchema, seteoSchema } from './linen-admin.service';

export const linenAdminController = {
  async requests(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.requests(req.scope)));
  },
  async fulfill(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.fulfill(req.scope, req.params.id)));
  },
  async reject(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.reject(req.scope, req.params.id)));
  },
  async transfer(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = transferSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.transfer(req.scope, dto)));
  },
  async transferBulk(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = transferBulkSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.transferBulk(req.scope, dto)));
  },
  async transferBetweenFloors(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = transferBetweenFloorsSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.transferBetweenFloors(req.scope, dto)));
  },
  async central(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.central(req.scope)));
  },
  async laundryPending(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.laundryPending(req.scope)));
  },
  async receiveClean(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = receiveCleanSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.receiveClean(req.scope, dto)));
  },
  async losses(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const linenItemId = typeof req.query.linenItemId === 'string' ? req.query.linenItemId : undefined;
    res.status(200).json(ok(await linenAdminService.losses(req.scope, linenItemId)));
  },
  async setear(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = seteoSchema.parse(req.body);
    res.status(200).json(ok(await linenAdminService.setear(req.scope, dto)));
  },
  async warehouse(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.warehouse(req.scope)));
  },
  async createItem(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(201).json(ok(await linenAdminService.createItem(req.scope, createItemSchema.parse(req.body))));
  },
  async updateItem(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.updateItem(req.scope, req.params.id, updateItemSchema.parse(req.body))));
  },
  async deactivateItem(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.deactivateItem(req.scope, req.params.id)));
  },
  async replenish(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = replenishSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.replenish(req.scope, dto)));
  },
  async closeShift(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await linenAdminService.closeShift(req.scope)));
  },
  async writeoff(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = writeoffSchema.parse(req.body);
    res.status(201).json(ok(await linenAdminService.writeoff(req.scope, dto)));
  },
  async writeoffs(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const limit = req.query.limit ? Number(req.query.limit) : 200;
    res.status(200).json(ok(await linenAdminService.writeoffHistory(req.scope, limit)));
  },
};
