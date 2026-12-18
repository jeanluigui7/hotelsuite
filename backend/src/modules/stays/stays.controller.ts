import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { paginationSchema } from '../../shared/pagination';
import { UnauthorizedError } from '../../shared/errors';
import { staysService } from './stays.service';
import { cancelCheckInSchema, cancelRenewalSchema, changeRoomSchema, checkInSchema, checkOutSchema, revertCheckOutSchema, payStaySchema, renewSchema, updateStayDetailsSchema } from './stays.schema';

export const staysController = {
  async checkIn(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = checkInSchema.parse(req.body);
    res.status(201).json(ok(await staysService.checkIn(req.scope, dto)));
  },

  /** Recepción terminó el check-in (cobro + vuelto): dispara ya los WhatsApp del check-in. */
  async notifyCheckIn(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.notifyCheckIn(req.scope, req.params.id)));
  },

  async checkOut(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = checkOutSchema.parse(req.body);
    res.status(200).json(ok(await staysService.checkOut(req.scope, req.params.id, dto)));
  },

  async revertCheckOut(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = revertCheckOutSchema.parse(req.body);
    res.status(200).json(ok(await staysService.revertCheckOut(req.scope, req.params.id, dto)));
  },

  async folio(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.folio(req.scope, req.params.id)));
  },
  async activity(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.activity(req.scope, req.params.id)));
  },

  async updateDetails(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = updateStayDetailsSchema.parse(req.body);
    res.status(200).json(ok(await staysService.updateDetails(req.scope, req.params.id, dto)));
  },
  async history(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = req.query;
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
    res.status(200).json(
      ok(
        await staysService.history(req.scope, {
          from: str(q.from) ? new Date(q.from as string) : undefined,
          to: str(q.to) ? new Date(q.to as string) : undefined,
          search: str(q.search),
        }),
      ),
    );
  },

  async renew(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = renewSchema.parse(req.body ?? {});
    res.status(200).json(ok(await staysService.renew(req.scope, req.params.id, dto)));
  },

  async pay(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = payStaySchema.parse(req.body ?? {});
    res.status(200).json(ok(await staysService.pay(req.scope, req.params.id, dto)));
  },

  async cancelCheckIn(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = cancelCheckInSchema.parse(req.body ?? {});
    res.status(200).json(ok(await staysService.cancelCheckIn(req.scope, req.params.id, dto)));
  },
  async cancelRenewal(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = cancelRenewalSchema.parse(req.body ?? {});
    res.status(200).json(ok(await staysService.cancelRenewal(req.scope, req.params.id, dto)));
  },

  async renewalCleaning(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const action = req.params.action as 'start' | 'finish' | 'reject';
    res.status(200).json(ok(await staysService.renewalCleaning(req.scope, req.params.id, action)));
  },

  async requestRenewalCleaning(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.requestRenewalCleaning(req.scope, req.params.id)));
  },

  async changeRoom(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = changeRoomSchema.parse(req.body);
    res.status(200).json(ok(await staysService.changeRoom(req.scope, req.params.id, dto)));
  },

  async getById(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.getById(req.scope, req.params.id)));
  },

  async checkoutSummary(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.checkoutSummary(req.scope, req.params.id)));
  },

  async list(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const params = paginationSchema.parse(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : undefined;
    const { items, meta } = await staysService.list(req.scope, params, { status, roomId });
    res.status(200).json(ok(items, meta));
  },

  async checkoutBackfill(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await staysService.backfillCheckoutCharges(req.scope)));
  },

  async checkoutHistory(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const params = paginationSchema.parse(req.query);
    const q = req.query;
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const { items, meta, indicators, collaborators, rooms } = await staysService.checkoutHistory(req.scope, params, {
      from: str(q.from) ? new Date(q.from as string) : undefined,
      to: str(q.to) ? new Date(q.to as string) : undefined,
      shift: str(q.shift),
      estado: str(q.estado),
      cobro: str(q.cobro),
      collaboratorId: str(q.collaboratorId),
      roomId: str(q.roomId),
      guest: str(q.guest),
    });
    res.status(200).json(ok({ items, indicators, collaborators, rooms }, meta));
  },

  async folios(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const params = paginationSchema.parse(req.query);
    const q = req.query;
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const { items, meta } = await staysService.searchFolios(req.scope, params, {
      status: str(q.status),
      folioCode: str(q.folioCode),
      doc: str(q.doc),
      reservationId: str(q.reservationId),
      roomId: str(q.roomId),
      checkInFrom: str(q.checkInFrom) ? new Date(q.checkInFrom as string) : undefined,
      checkInTo: str(q.checkInTo) ? new Date(q.checkInTo as string) : undefined,
      q: str(q.q),
    });
    res.status(200).json(ok(items, meta));
  },
};
