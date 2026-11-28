import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { linenAdminController } from './linen-admin.controller';

export const linenAdminRouter = Router();

linenAdminRouter.use(authenticate(), tenant());

linenAdminRouter.get('/admin/linen/requests', requirePermission('inventory', 'view'), asyncHandler(linenAdminController.requests));
linenAdminRouter.get('/admin/linen/central', requirePermission('inventory', 'view'), asyncHandler(linenAdminController.central));
linenAdminRouter.get('/admin/linen/warehouse', requireAnyPermission(['inventory', 'view'], ['operations', 'view']), asyncHandler(linenAdminController.warehouse));
linenAdminRouter.get('/admin/linen/laundry-pending', requireAnyPermission(['inventory', 'view'], ['operations', 'view']), asyncHandler(linenAdminController.laundryPending));
linenAdminRouter.post('/admin/linen/receive-clean', requireAnyPermission(['operations', 'edit'], ['inventory', 'edit']), asyncHandler(linenAdminController.receiveClean));
linenAdminRouter.get('/admin/linen/losses', requireAnyPermission(['inventory', 'view'], ['operations', 'view']), asyncHandler(linenAdminController.losses));
// Seteo (nuevo trazado): ajuste directo del inventario → solo nivel administrativo (Gerente/SuperAdmin).
linenAdminRouter.post('/admin/linen/setear', requirePermission('settings', 'edit'), asyncHandler(linenAdminController.setear));
linenAdminRouter.post('/admin/linen/requests/:id/fulfill', requirePermission('inventory', 'edit'), asyncHandler(linenAdminController.fulfill));
linenAdminRouter.post('/admin/linen/requests/:id/reject', requireAnyPermission(['operations', 'edit'], ['inventory', 'edit']), asyncHandler(linenAdminController.reject));
linenAdminRouter.post('/admin/linen/transfer', requirePermission('inventory', 'edit'), asyncHandler(linenAdminController.transfer));
linenAdminRouter.post('/admin/linen/transfer-bulk', requireAnyPermission(['inventory', 'edit'], ['operations', 'edit']), asyncHandler(linenAdminController.transferBulk));
// Transferencia entre pisos: la ejecuta limpieza (operations:edit) sin aprobación del admin.
linenAdminRouter.post('/admin/linen/transfer-floors', requireAnyPermission(['operations', 'edit'], ['inventory', 'edit']), asyncHandler(linenAdminController.transferBetweenFloors));
linenAdminRouter.post('/admin/linen/replenish', requirePermission('inventory', 'edit'), asyncHandler(linenAdminController.replenish));
linenAdminRouter.post('/admin/linen/close-shift', requireAnyPermission(['operations', 'edit'], ['inventory', 'edit']), asyncHandler(linenAdminController.closeShift));
linenAdminRouter.post('/admin/linen/writeoff', requireAnyPermission(['operations', 'edit'], ['inventory', 'edit']), asyncHandler(linenAdminController.writeoff));
linenAdminRouter.get('/admin/linen/writeoffs', requireAnyPermission(['operations', 'view'], ['inventory', 'view']), asyncHandler(linenAdminController.writeoffs));
linenAdminRouter.post('/admin/linen/items', requirePermission('inventory', 'create'), asyncHandler(linenAdminController.createItem));
linenAdminRouter.put('/admin/linen/items/:id', requirePermission('inventory', 'edit'), asyncHandler(linenAdminController.updateItem));
linenAdminRouter.delete('/admin/linen/items/:id', requirePermission('inventory', 'delete'), asyncHandler(linenAdminController.deactivateItem));
