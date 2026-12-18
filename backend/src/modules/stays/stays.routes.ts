import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { staysController } from './stays.controller';

export const staysRouter = Router();

staysRouter.use(authenticate(), tenant());

staysRouter.get('/stays', requirePermission('operations', 'view'), asyncHandler(staysController.list));
staysRouter.get('/stays/history', requirePermission('operations', 'view'), asyncHandler(staysController.history));
staysRouter.get('/stays/folios', requirePermission('operations', 'view'), asyncHandler(staysController.folios));
staysRouter.get('/stays/checkout-history', requirePermission('operations', 'view'), asyncHandler(staysController.checkoutHistory));
staysRouter.post('/stays/checkout-backfill', requirePermission('settings', 'edit'), asyncHandler(staysController.checkoutBackfill));
staysRouter.get('/stays/:id', requirePermission('operations', 'view'), asyncHandler(staysController.getById));
staysRouter.get('/stays/:id/checkout-summary', requirePermission('operations', 'view'), asyncHandler(staysController.checkoutSummary));
staysRouter.post('/stays/check-in', requirePermission('operations', 'create'), asyncHandler(staysController.checkIn));
staysRouter.post('/stays/:id/notify-checkin', requirePermission('operations', 'create'), asyncHandler(staysController.notifyCheckIn));
staysRouter.post('/stays/:id/check-out', requirePermission('operations', 'edit'), asyncHandler(staysController.checkOut));
// Anular / revertir (check-out accidental, check-in, renovación): SOLO 'operations:approve'
// (Encargado de Operaciones, Gerente y Super Admin). Se le quita a Recepción/Caja: aunque tienen
// finance:edit (POS/caja), NO deben anular estadías (traza en movimientos pero presta a suspicacia).
const canCancel = requirePermission('operations', 'approve');
staysRouter.post('/stays/:id/revert-checkout', canCancel, asyncHandler(staysController.revertCheckOut));
staysRouter.post('/stays/:id/change-room', requirePermission('operations', 'edit'), asyncHandler(staysController.changeRoom));
staysRouter.post('/stays/:id/renew', requirePermission('operations', 'edit'), asyncHandler(staysController.renew));
staysRouter.post('/stays/:id/cancel-checkin', canCancel, asyncHandler(staysController.cancelCheckIn));
staysRouter.post('/stays/:id/cancel-renewal', canCancel, asyncHandler(staysController.cancelRenewal));
staysRouter.post('/stays/:id/pay', requireAnyPermission(['finance', 'create'], ['operations', 'edit']), asyncHandler(staysController.pay));
staysRouter.post('/stays/:id/renewal-cleaning/:action', requirePermission('operations', 'edit'), asyncHandler(staysController.renewalCleaning));
staysRouter.post('/stays/:id/request-renewal-cleaning', requirePermission('operations', 'edit'), asyncHandler(staysController.requestRenewalCleaning));
staysRouter.get('/stays/:id/folio', requirePermission('operations', 'view'), asyncHandler(staysController.folio));
staysRouter.get('/stays/:id/activity', requirePermission('operations', 'view'), asyncHandler(staysController.activity));
staysRouter.post('/stays/:id/details', requirePermission('operations', 'edit'), asyncHandler(staysController.updateDetails));
