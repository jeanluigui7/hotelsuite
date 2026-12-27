import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { loyaltyController } from './loyalty.controller';

export const loyaltyRouter = Router();

loyaltyRouter.use(authenticate(), tenant());

// Clientes y Fidelización (T2: solo LECTURA; no hay endpoints que generen, canjeen ni reinicien puntos).
loyaltyRouter.get('/loyalty/config', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.config));
loyaltyRouter.get('/loyalty/movements', requirePermission('loyalty', 'view'), asyncHandler(loyaltyController.listMovements));
loyaltyRouter.get('/loyalty/movements/:id', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.movementDetail));
// Historial de puntos en la ficha del cliente (mismos permisos de lectura que Clientes; misma fuente).
loyaltyRouter.get('/guests/:id/loyalty-movements', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.guestMovements));
