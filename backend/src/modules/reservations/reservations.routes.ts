import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { reservationsController } from './reservations.controller';
import { reservationCashController } from './reservation-cash.controller';

export const reservationsRouter = Router();

reservationsRouter.use(authenticate(), tenant());

// R1-B4 · bandeja «Por conciliar» (pagos de reserva y anticipos). Anular exige aprobación.
reservationsRouter.get('/payment-reconciliation', requirePermission('operations', 'view'), asyncHandler(reservationsController.reconciliationList));
reservationsRouter.get('/payment-reconciliation/count', requirePermission('operations', 'view'), asyncHandler(reservationsController.reconciliationCount));
reservationsRouter.post('/payment-reconciliation/:source/:id/verify', requirePermission('operations', 'edit'), asyncHandler(reservationsController.reconciliationVerify));
reservationsRouter.post('/payment-reconciliation/:source/:id/conciliate', requirePermission('operations', 'edit'), asyncHandler(reservationsController.reconciliationConciliate));
reservationsRouter.post('/payment-reconciliation/:source/:id/void', requirePermission('operations', 'approve'), asyncHandler(reservationsController.reconciliationVoid));
// FASE 2 · Bloque A · regularización (vincular / caja cerrada original) y anular/corregir dinero recibido.
reservationsRouter.get('/payment-reconciliation/:source/:id/regularize-options', requirePermission('operations', 'edit'), asyncHandler(reservationCashController.regularizeOptions));
reservationsRouter.post('/payment-reconciliation/:source/:id/link', requirePermission('operations', 'edit'), asyncHandler(reservationCashController.linkMovement));
reservationsRouter.post('/payment-reconciliation/:source/:id/regularize-closed', requirePermission('operations', 'approve'), asyncHandler(reservationCashController.regularizeClosed));
reservationsRouter.post('/payment-reconciliation/:source/:id/void-registered', requirePermission('operations', 'approve'), asyncHandler(reservationCashController.voidRegistered));
reservationsRouter.post('/payment-reconciliation/:source/:id/correct', requirePermission('operations', 'approve'), asyncHandler(reservationCashController.correctRegistered));
reservationsRouter.get('/reservations/cash-context', requirePermission('operations', 'view'), asyncHandler(reservationCashController.cashContext));

// R2-A · devoluciones pendientes (misma bandeja) y resumen financiero de reservas.
reservationsRouter.post('/payment-reconciliation/refunds/:id/execute', requirePermission('operations', 'edit'), asyncHandler(reservationsController.executeRefund));
reservationsRouter.get('/reservations/money-summary', requirePermission('operations', 'view'), asyncHandler(reservationsController.moneySummary));

reservationsRouter.get('/reservations', requirePermission('operations', 'view'), asyncHandler(reservationsController.list));
reservationsRouter.get('/reservations/availability', requirePermission('operations', 'view'), asyncHandler(reservationsController.availability));
reservationsRouter.get('/reservations/:id', requirePermission('operations', 'view'), asyncHandler(reservationsController.getById));
reservationsRouter.get('/reservations/:id/history', requirePermission('operations', 'view'), asyncHandler(reservationsController.history));
reservationsRouter.get('/reservations/:id/documents/:docId', requirePermission('operations', 'view'), asyncHandler(reservationsController.getDocument));
reservationsRouter.post('/reservations', requirePermission('operations', 'create'), asyncHandler(reservationsController.create));
reservationsRouter.put('/reservations/:id', requirePermission('operations', 'edit'), asyncHandler(reservationsController.update));
reservationsRouter.post('/reservations/:id/status', requirePermission('operations', 'edit'), asyncHandler(reservationsController.changeStatus));
reservationsRouter.post('/reservations/:id/payments', requirePermission('operations', 'edit'), asyncHandler(reservationsController.addPayment));
reservationsRouter.post('/reservations/:id/rooms/:unitId/assign', requirePermission('operations', 'edit'), asyncHandler(reservationsController.assignRoom));
reservationsRouter.get('/reservations/:id/settlement-preview', requirePermission('operations', 'edit'), asyncHandler(reservationsController.settlementPreview));
reservationsRouter.post('/reservations/:id/settle', requirePermission('operations', 'edit'), asyncHandler(reservationsController.settle));
reservationsRouter.get('/reservations/:id/reschedule-preview', requirePermission('operations', 'edit'), asyncHandler(reservationsController.reschedulePreview));
reservationsRouter.post('/reservations/:id/reschedule', requirePermission('operations', 'edit'), asyncHandler(reservationsController.reschedule));
reservationsRouter.get('/reservations/:id/reschedule-open-preview', requirePermission('operations', 'edit'), asyncHandler(reservationsController.rescheduleOpenPreview));
reservationsRouter.post('/reservations/:id/reschedule-open', requirePermission('operations', 'edit'), asyncHandler(reservationsController.rescheduleOpen));
reservationsRouter.post('/reservations/:id/cancel', requirePermission('operations', 'edit'), asyncHandler(reservationsController.cancel));
reservationsRouter.post('/reservations/:id/notify', requirePermission('operations', 'edit'), asyncHandler(reservationsController.notify));
reservationsRouter.post('/reservations/:id/share', requirePermission('operations', 'view'), asyncHandler(reservationsController.share));
reservationsRouter.delete('/reservations/:id', requirePermission('operations', 'delete'), asyncHandler(reservationsController.remove));
