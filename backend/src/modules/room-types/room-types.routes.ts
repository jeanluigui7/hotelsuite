import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { roomTypesController } from './room-types.controller';

export const roomTypesRouter = Router();

roomTypesRouter.use(authenticate(), tenant());

// La LECTURA del catálogo la usan settings (configuración) y operations (reservas/check-in):
// Recepción y Encargado de Operaciones NO tienen 'settings' pero necesitan ver los tipos de
// habitación para armar una reserva. La escritura sigue restringida a settings/roomtypes.
roomTypesRouter.get('/room-types', requireAnyPermission(['settings', 'view'], ['operations', 'view']), asyncHandler(roomTypesController.list));
roomTypesRouter.get('/room-types/:id', requireAnyPermission(['settings', 'view'], ['operations', 'view']), asyncHandler(roomTypesController.getById));
// Crear/eliminar tipos de habitación usa permisos dedicados (el Gerente no los tiene);
// editar/ver se mantiene en 'settings'.
roomTypesRouter.post('/room-types', requirePermission('roomtypes', 'create'), asyncHandler(roomTypesController.create));
roomTypesRouter.put('/room-types/:id', requirePermission('settings', 'edit'), asyncHandler(roomTypesController.update));
roomTypesRouter.delete('/room-types/:id', requirePermission('roomtypes', 'delete'), asyncHandler(roomTypesController.remove));
