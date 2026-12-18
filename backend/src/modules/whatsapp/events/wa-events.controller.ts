import type { Request, Response } from 'express';
import { ok } from '../../../shared/response';
import { UnauthorizedError } from '../../../shared/errors';
import { eventsConfigSchema } from './wa-events.config';
import { eventTestSchema, previewSchema, waEventsAdminService as svc } from './wa-events.admin.service';

function scopeOf(req: Request) {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

export const waEventsController = {
  async get(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await svc.get(scopeOf(req))));
  },
  async update(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await svc.update(scopeOf(req), eventsConfigSchema.parse(req.body))));
  },
  async preview(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(svc.preview(previewSchema.parse(req.body))));
  },
  async test(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await svc.test(scopeOf(req), eventTestSchema.parse(req.body))));
  },
};
