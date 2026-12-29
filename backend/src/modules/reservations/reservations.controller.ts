import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { paginationSchema } from '../../shared/pagination';
import { UnauthorizedError } from '../../shared/errors';
import { reservationsService } from './reservations.service';
import { availabilityService } from './availability.service';
import { reservationNotifyService } from './reservation-notify.service';
import { paymentReconciliationService } from './payment-reconciliation.service';
import { reservationSettlementService } from './reservation-settlement.service';
import { reservationRescheduleService } from './reservation-reschedule.service';
import { reservationHistoryService } from './reservation-history.service';
import { rescheduleDatedSchema, rescheduleOpenSchema, reschedulePreviewSchema } from './reservations.schema';
import { executeRefundSchema, moneySummaryQuerySchema, settleReservationSchema, settlementPreviewSchema } from './reservations.schema';
import { addPaymentSchema, assignRoomSchema, availabilityQuerySchema, cancelReservationSchema, changeStatusSchema, conciliatePaymentSchema, voidPaymentSchema, createReservationSchema, notifyReservationSchema, shareReservationSchema, updateReservationSchema } from './reservations.schema';

export const reservationsController = {
  async list(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const params = paginationSchema.parse(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const { items, meta } = await reservationsService.list(req.scope, params, status);
    res.status(200).json(ok(items, meta));
  },
  async availability(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = availabilityQuerySchema.parse(req.query);
    res.status(200).json(ok(await availabilityService.check(req.scope, q)));
  },
  async getById(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationsService.getById(req.scope, req.params.id)));
  },
  /** FASE 2 · historial real de la reserva (bitácora + documentos + WhatsApp + avisos). */
  async history(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationHistoryService.history(req.scope, req.params.id)));
  },
  async getDocument(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationsService.getDocumentSnapshot(req.scope, req.params.id, req.params.docId)));
  },
  async create(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = createReservationSchema.parse(req.body);
    res.status(201).json(ok(await reservationsService.create(req.scope, dto)));
  },
  async update(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = updateReservationSchema.parse(req.body);
    res.status(200).json(ok(await reservationsService.update(req.scope, req.params.id, dto)));
  },
  async addPayment(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = addPaymentSchema.parse(req.body);
    res.status(201).json(ok(await reservationsService.addPayment(req.scope, req.params.id, dto)));
  },
  async changeStatus(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = changeStatusSchema.parse(req.body);
    res.status(200).json(ok(await reservationsService.changeStatus(req.scope, req.params.id, dto)));
  },
  async assignRoom(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = assignRoomSchema.parse(req.body);
    res.status(200).json(ok(await reservationsService.assignRoom(req.scope, req.params.id, req.params.unitId, dto)));
  },
  async cancel(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = cancelReservationSchema.parse(req.body);
    res.status(200).json(ok(await reservationsService.cancel(req.scope, req.params.id, dto)));
  },
  // ── R1-B4 · bandeja «Por conciliar» ──
  async reconciliationList(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await paymentReconciliationService.list(req.scope)));
  },
  async reconciliationCount(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await paymentReconciliationService.count(req.scope)));
  },
  async reconciliationVerify(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await paymentReconciliationService.verify(req.scope, req.params.source, req.params.id)));
  },
  async reconciliationConciliate(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = conciliatePaymentSchema.parse(req.body ?? {});
    res.status(200).json(ok(await paymentReconciliationService.conciliate(req.scope, req.params.source, req.params.id, dto)));
  },
  async reconciliationVoid(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = voidPaymentSchema.parse(req.body ?? {});
    res.status(200).json(ok(await paymentReconciliationService.voidPayment(req.scope, req.params.source, req.params.id, dto)));
  },

  // ── R2-A · gestión del dinero (cancelación / No show / tentativa vencida) y devoluciones ──
  async settlementPreview(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = settlementPreviewSchema.parse(req.query);
    res.status(200).json(ok(await reservationSettlementService.preview(req.scope, req.params.id, q)));
  },
  async settle(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = settleReservationSchema.parse(req.body);
    res.status(200).json(ok(await reservationSettlementService.settle(req.scope, req.params.id, dto)));
  },
  async executeRefund(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = executeRefundSchema.parse(req.body ?? {});
    res.status(200).json(ok(await reservationSettlementService.executeRefund(req.scope, req.params.id, dto)));
  },
  async moneySummary(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = moneySummaryQuerySchema.parse(req.query);
    res.status(200).json(ok(await reservationSettlementService.moneySummary(req.scope, q)));
  },

  // ── R2-B · reprogramación ──
  async reschedulePreview(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const q = reschedulePreviewSchema.parse(req.query);
    res.status(200).json(ok(await reservationRescheduleService.previewDated(req.scope, req.params.id, q)));
  },
  async reschedule(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = rescheduleDatedSchema.parse(req.body);
    res.status(200).json(ok(await reservationRescheduleService.rescheduleDated(req.scope, req.params.id, dto)));
  },
  async rescheduleOpenPreview(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await reservationRescheduleService.previewOpen(req.scope, req.params.id)));
  },
  async rescheduleOpen(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = rescheduleOpenSchema.parse(req.body);
    res.status(200).json(ok(await reservationRescheduleService.rescheduleOpen(req.scope, req.params.id, dto)));
  },

  async notify(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = notifyReservationSchema.parse(req.body);
    res.status(200).json(ok(await reservationNotifyService.notify(req.scope, req.params.id, dto)));
  },

  async share(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = shareReservationSchema.parse(req.body);
    res.status(200).json(ok(await reservationsService.share(req.scope, req.params.id, dto)));
  },
  async remove(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    await reservationsService.remove(req.scope, req.params.id);
    res.status(200).json(ok({ success: true }));
  },
};
