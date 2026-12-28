import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { loyaltyController } from './loyalty.controller';
import { loyaltyLevelsController } from './loyalty-levels.controller';

export const loyaltyRouter = Router();

loyaltyRouter.use(authenticate(), tenant());

// Clientes y Fidelización (T2: solo LECTURA; no hay endpoints que generen, canjeen ni reinicien puntos).
loyaltyRouter.get('/loyalty/config', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.config));
loyaltyRouter.get('/loyalty/movements', requirePermission('loyalty', 'view'), asyncHandler(loyaltyController.listMovements));
// T4: indicadores, catálogos de filtros y exportación (rutas fijas ANTES de /:id). Solo lectura.
loyaltyRouter.get('/loyalty/movements/summary', requirePermission('loyalty', 'view'), asyncHandler(loyaltyController.movementsSummary));
loyaltyRouter.get('/loyalty/movements/filters', requirePermission('loyalty', 'view'), asyncHandler(loyaltyController.movementFilterOptions));
loyaltyRouter.get('/loyalty/movements/export', requirePermission('loyalty', 'view'), asyncHandler(loyaltyController.exportMovements));
loyaltyRouter.get('/loyalty/movements/:id', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.movementDetail));
// Historial de puntos en la ficha del cliente (mismos permisos de lectura que Clientes; misma fuente).
loyaltyRouter.get('/guests/:id/loyalty-movements', requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']), asyncHandler(loyaltyController.guestMovements));

// ── Niveles de fidelización (T3): niveles GLOBALES del Club RIZZOS. Definirlos no asigna clientes ni aplica descuentos. ──
const anyRead = requireAnyPermission(['loyalty', 'view'], ['settings', 'view'], ['operations', 'view']);
loyaltyRouter.get('/loyalty/levels', requirePermission('loyalty', 'view'), asyncHandler(loyaltyLevelsController.list));
// Lista liviana para el filtro «Nivel» de Clientes (mismos permisos de lectura que Clientes).
loyaltyRouter.get('/loyalty/levels/options', anyRead, asyncHandler(loyaltyLevelsController.options));
loyaltyRouter.post('/loyalty/levels/reference', requirePermission('loyalty', 'create'), asyncHandler(loyaltyLevelsController.loadReference));
loyaltyRouter.put('/loyalty/level-rules', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyLevelsController.updateRules));
loyaltyRouter.get('/loyalty/levels/:id', requirePermission('loyalty', 'view'), asyncHandler(loyaltyLevelsController.getById));
loyaltyRouter.post('/loyalty/levels', requirePermission('loyalty', 'create'), asyncHandler(loyaltyLevelsController.create));
loyaltyRouter.put('/loyalty/levels/:id', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyLevelsController.update));
loyaltyRouter.patch('/loyalty/levels/:id/status', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyLevelsController.setStatus));
loyaltyRouter.delete('/loyalty/levels/:id', requirePermission('loyalty', 'delete'), asyncHandler(loyaltyLevelsController.remove));
