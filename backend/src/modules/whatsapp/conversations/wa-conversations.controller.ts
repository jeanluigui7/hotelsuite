import type { Request, Response } from 'express';
import { ok } from '../../../shared/response';
import { UnauthorizedError } from '../../../shared/errors';
import { waConversationsService as svc } from './wa-conversations.service';
import { listConversationsSchema, messagesQuerySchema, resolveSchema, sendConversationSchema, statusSchema, guestSearchSchema, linkGuestSchema } from './wa-conversations.schema';

function scopeOf(req: Request) {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

export const waConversationsController = {
  async list(req: Request, res: Response): Promise<void> {
    const r = await svc.list(scopeOf(req), listConversationsSchema.parse(req.query));
    res.json(ok(r.items, r.meta));
  },
  async unread(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.unreadSummary(scopeOf(req))));
  },
  async resolve(req: Request, res: Response): Promise<void> {
    const dto = resolveSchema.parse(req.query);
    res.json(ok(await svc.resolve(scopeOf(req), dto.phone, dto.countryCode)));
  },
  async get(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.get(scopeOf(req), req.params.id)));
  },
  async messages(req: Request, res: Response): Promise<void> {
    const q = messagesQuerySchema.parse(req.query);
    const scope = scopeOf(req);
    if (q.since) res.json(ok(await svc.messagesSince(scope, req.params.id, q.since)));
    else {
      const r = await svc.messages(scope, req.params.id, q.before ?? null, q.take);
      res.json(ok(r.items, { hasMore: r.hasMore }));
    }
  },
  async read(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.markRead(scopeOf(req), req.params.id)));
  },
  async status(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.setStatus(scopeOf(req), req.params.id, statusSchema.parse(req.body).status)));
  },
  async send(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.send(scopeOf(req), sendConversationSchema.parse(req.body))));
  },
  /** Archivo binario de un mensaje (imagen / PDF / audio). */
  async searchGuests(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.searchGuests(scopeOf(req), guestSearchSchema.parse(req.query).q)));
  },
  async link(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.link(scopeOf(req), req.params.id, linkGuestSchema.parse(req.body).guestId)));
  },
  async unlink(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.unlink(scopeOf(req), req.params.id)));
  },
  async media(req: Request, res: Response): Promise<void> {
    const f = await svc.media(scopeOf(req), req.params.id);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    if (f.name) res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.send(f.data);
  },
};
