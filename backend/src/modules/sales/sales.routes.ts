import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { salesController } from './sales.controller';

export const salesRouter = Router();

salesRouter.use(authenticate(), tenant());

salesRouter.get('/sales', requirePermission('finance', 'view'), asyncHandler(salesController.list));
// External customer debts (registered BEFORE /sales/:id so "guest-debts" is not taken as an id).
salesRouter.get('/sales/guest-debts', requirePermission('finance', 'create'), asyncHandler(salesController.guestDebts));
salesRouter.post('/sales/guest-debts/pay', requirePermission('finance', 'create'), asyncHandler(salesController.payGuestDebts));
salesRouter.get('/sales/:id', requirePermission('finance', 'view'), asyncHandler(salesController.getById));
salesRouter.post('/sales', requirePermission('finance', 'create'), asyncHandler(salesController.create));
salesRouter.post('/sales/:id/cancel', requirePermission('finance', 'edit'), asyncHandler(salesController.cancel));
salesRouter.post('/sales/:id/correct', requirePermission('finance', 'edit'), asyncHandler(salesController.correct));
salesRouter.post('/sales/:id/correct-payments', requirePermission('finance', 'edit'), asyncHandler(salesController.correctPayments));
salesRouter.post('/sales/:id/correct-lines', requirePermission('finance', 'edit'), asyncHandler(salesController.correctLines));
salesRouter.post('/sales/:id/void-line', requirePermission('finance', 'edit'), asyncHandler(salesController.voidLine));
