import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { reservationCashService } from './reservation-cash.service';
import { conciliatePaymentSchema } from './reservations.schema';
import { correctRegisteredSchema, linkMovementSchema, regularizeClosedSchema, rejectReceiptSchema, voidRegisteredSchema } from './reservation-cash.schema';

/** FASE 2 · Bloque A — custodia del efectivo de reservas/anticipos, regularización y anulación/corrección. */
export const reservationCashController = {
  async cashContext(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationCashService.cashContext(req.scope)));
  },
  async pendingReceipts(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationCashService.pendingReceipts(req.scope)));
  },
  async confirmReceipt(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationCashService.confirmReceipt(req.scope, req.params.source, req.params.id)));
  },
  async rejectReceipt(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = rejectReceiptSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.rejectReceipt(req.scope, req.params.source, req.params.id, dto)));
  },
  async regularizeOptions(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationCashService.regularizeOptions(req.scope, req.params.source, req.params.id)));
  },
  async linkMovement(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = linkMovementSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.linkMovement(req.scope, req.params.source, req.params.id, dto)));
  },
  async regularizeClosed(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = regularizeClosedSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.regularizeClosed(req.scope, req.params.source, req.params.id, dto)));
  },
  async conciliateOpen(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = conciliatePaymentSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.conciliateOpen(req.scope, req.params.source, req.params.id, dto)));
  },
  async voidRegistered(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = voidRegisteredSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.voidRegistered(req.scope, req.params.source, req.params.id, dto)));
  },
  async correctRegistered(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = correctRegisteredSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationCashService.correctRegistered(req.scope, req.params.source, req.params.id, dto)));
  },
};
