import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { roomAttributesController } from './room-attributes.controller';

export const roomAttributesRouter = Router();

roomAttributesRouter.use(authenticate(), tenant());

// Lectura usada por settings (configuración) y operations (reservas): atributos/requisitos de habitación.
roomAttributesRouter.get('/room-attributes', requireAnyPermission(['settings', 'view'], ['operations', 'view']), asyncHandler(roomAttributesController.list));
roomAttributesRouter.get('/room-attributes/:id', requireAnyPermission(['settings', 'view'], ['operations', 'view']), asyncHandler(roomAttributesController.getById));
roomAttributesRouter.post('/room-attributes', requirePermission('settings', 'create'), asyncHandler(roomAttributesController.create));
roomAttributesRouter.put('/room-attributes/:id', requirePermission('settings', 'edit'), asyncHandler(roomAttributesController.update));
roomAttributesRouter.delete('/room-attributes/:id', requirePermission('settings', 'delete'), asyncHandler(roomAttributesController.remove));
