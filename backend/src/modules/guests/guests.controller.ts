import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { guestsService } from './guests.service';
import { documentLookupQuerySchema, createGuestSchema, updateGuestSchema, blacklistGuestSchema, blacklistModeSchema, listGuestsQuerySchema } from './guests.schema';

export const guestsController = {
  async list(req: Request, res: Response): Promise<void> {
    const params = listGuestsQuerySchema.parse(req.query);
    const { items, meta } = await guestsService.list(params);
    res.status(200).json(ok(items, meta));
  },

  async stats(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await guestsService.stats(req.scope)));
  },

  async blacklist(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await guestsService.blacklist()));
  },

  async addToBlacklist(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = blacklistGuestSchema.parse(req.body);
    res.status(200).json(ok(await guestsService.addToBlacklist(req.scope, req.params.id, dto)));
  },

  async removeFromBlacklist(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await guestsService.removeFromBlacklist(req.params.id)));
  },

  async setBlacklistMode(req: Request, res: Response): Promise<void> {
    const dto = blacklistModeSchema.parse(req.body);
    res.status(200).json(ok(await guestsService.setBlacklistMode(req.params.id, dto.mode)));
  },

  async exportRows(req: Request, res: Response): Promise<void> {
    const params = listGuestsQuerySchema.parse(req.query);
    res.status(200).json(ok(await guestsService.enrichedRows(params)));
  },

  async lookup(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const documentNumber = typeof req.query.documentNumber === 'string' ? req.query.documentNumber.trim() : '';
    if (!documentNumber) { res.status(200).json(ok({ guest: null, debts: { items: [], total: 0 } })); return; }
    res.status(200).json(ok(await guestsService.lookup(req.scope, documentNumber)));
  },

  async documentLookup(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = documentLookupQuerySchema.parse(req.query);
    res.status(200).json(ok(await guestsService.documentLookup(q.documentType, q.documentNumber)));
  },

  async profile(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await guestsService.profile(req.params.id)));
  },

  async getById(req: Request, res: Response): Promise<void> {
    const guest = await guestsService.getById(req.params.id);
    res.status(200).json(ok(guest));
  },

  async create(req: Request, res: Response): Promise<void> {
    const dto = createGuestSchema.parse(req.body);
    const guest = await guestsService.create(dto);
    res.status(201).json(ok(guest));
  },

  async update(req: Request, res: Response): Promise<void> {
    const dto = updateGuestSchema.parse(req.body);
    const guest = await guestsService.update(req.params.id, dto);
    res.status(200).json(ok(guest));
  },

  async remove(req: Request, res: Response): Promise<void> {
    await guestsService.remove(req.params.id);
    res.status(200).json(ok({ success: true }));
  },
};
