import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { cashController } from './cash.controller';
import { reservationCashController } from '../reservations/reservation-cash.controller';

export const cashRouter = Router();

cashRouter.use(authenticate(), tenant());

cashRouter.get('/cash/current', requirePermission('finance', 'view'), asyncHandler(cashController.current));
cashRouter.get('/cash/sessions', requirePermission('finance', 'view'), asyncHandler(cashController.sessions));
cashRouter.post('/cash/open', requirePermission('finance', 'create'), asyncHandler(cashController.open));
cashRouter.post('/cash/close', requirePermission('finance', 'edit'), asyncHandler(cashController.close));
cashRouter.get('/cash/frequent-concepts', requirePermission('finance', 'view'), asyncHandler(cashController.frequentConcepts));
cashRouter.put('/cash/frequent-concepts', requirePermission('finance', 'create'), asyncHandler(cashController.saveFrequentConcepts));
cashRouter.post('/cash/movements', requirePermission('finance', 'create'), asyncHandler(cashController.addMovement));
cashRouter.put('/cash/movements/:id', requirePermission('finance', 'edit'), asyncHandler(cashController.updateMovement));
cashRouter.delete('/cash/movements/:id', requirePermission('finance', 'edit'), asyncHandler(cashController.deleteMovement));
cashRouter.post('/cash/sessions/:id/reopen', requirePermission('finance', 'edit'), asyncHandler(cashController.reopen));
cashRouter.post('/cash/sessions/:id/audit', requirePermission('finance', 'edit'), asyncHandler(cashController.auditAction));

// FASE 2 · efectivo de reservas/anticipos registrado por otro usuario: lo confirma (o rechaza) el dueño de la caja.
cashRouter.get('/cash/pending-receipts', requirePermission('finance', 'view'), asyncHandler(reservationCashController.pendingReceipts));
cashRouter.post('/cash/pending-receipts/:source/:id/confirm', requirePermission('finance', 'create'), asyncHandler(reservationCashController.confirmReceipt));
cashRouter.post('/cash/pending-receipts/:source/:id/reject', requirePermission('finance', 'create'), asyncHandler(reservationCashController.rejectReceipt));

// Detalle del turno para el modal de caja (Finanzas).
cashRouter.get('/cash/sessions/:id/detail', requirePermission('finance', 'view'), asyncHandler(cashController.detail));

// Detalle VER de un movimiento del feed (venta o movimiento de caja), con historial de intervenciones.
cashRouter.get('/cash/movement-detail', requirePermission('finance', 'view'), asyncHandler(cashController.movementDetail));

// Regularizar/cobrar una DEUDA desde los movimientos de una caja (aunque esté cerrada).
cashRouter.post('/cash/sessions/:id/regularize-debt', requirePermission('finance', 'edit'), asyncHandler(cashController.regularizeDebt));

// Cuadro de Turno (reporte) — bajo el módulo de reportes.
cashRouter.get('/cash/sessions/:id/report', requirePermission('reports', 'view'), asyncHandler(cashController.report));
// Auditoría de medios virtuales del turno (conciliación + verificación por código).
cashRouter.get('/cash/sessions/:id/virtual-audit', requirePermission('finance', 'view'), asyncHandler(cashController.virtualAudit));
cashRouter.post('/cash/sessions/:id/virtual-audit/verify', requirePermission('finance', 'edit'), asyncHandler(cashController.verifyVirtual));
