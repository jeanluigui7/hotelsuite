import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission, requireAnyPermission } from '../../middlewares/rbac.middleware';
import { loyaltyController } from './loyalty.controller';
import { loyaltyLevelsController } from './loyalty-levels.controller';
import { loyaltyRewardsController } from './loyalty-rewards.controller';
import { loyaltyPromotionsController } from './loyalty-promotions.controller';
import { loyaltyAdminController } from './loyalty-admin.controller';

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

// ── Recompensas y canjes (T5): catálogo configurable. NO hay endpoint de canje (no se ejecutan canjes reales). ──
loyaltyRouter.get('/loyalty/rewards', requirePermission('loyalty', 'view'), asyncHandler(loyaltyRewardsController.list));
loyaltyRouter.get('/loyalty/rewards/overview', requirePermission('loyalty', 'view'), asyncHandler(loyaltyRewardsController.overview));
loyaltyRouter.get('/loyalty/rewards/catalogs', requirePermission('loyalty', 'view'), asyncHandler(loyaltyRewardsController.catalogs));
loyaltyRouter.get('/loyalty/rewards/:id', requirePermission('loyalty', 'view'), asyncHandler(loyaltyRewardsController.getById));
loyaltyRouter.post('/loyalty/rewards', requirePermission('loyalty', 'create'), asyncHandler(loyaltyRewardsController.create));
loyaltyRouter.put('/loyalty/rewards/:id', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyRewardsController.update));
loyaltyRouter.patch('/loyalty/rewards/:id/status', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyRewardsController.setStatus));
loyaltyRouter.delete('/loyalty/rewards/:id', requirePermission('loyalty', 'delete'), asyncHandler(loyaltyRewardsController.remove));
loyaltyRouter.get('/loyalty/redemptions', requirePermission('loyalty', 'view'), asyncHandler(loyaltyRewardsController.listRedemptions));
// Canjes en la ficha del cliente (mismos permisos de lectura que Clientes; misma fuente).
loyaltyRouter.get('/guests/:id/loyalty-redemptions', anyRead, asyncHandler(loyaltyRewardsController.guestRedemptions));

// ── Promociones y campañas (T6): motor centralizado; aún no se aplica en reservas, alquileres ni cobros ──
loyaltyRouter.get('/loyalty/promotions', requirePermission('loyalty', 'view'), asyncHandler(loyaltyPromotionsController.list));
loyaltyRouter.get('/loyalty/promotions/overview', requirePermission('loyalty', 'view'), asyncHandler(loyaltyPromotionsController.overview));
// Simulador de solo lectura (POST por el cuerpo del escenario; no escribe nada).
loyaltyRouter.post('/loyalty/promotions/simulate', requirePermission('loyalty', 'view'), asyncHandler(loyaltyPromotionsController.simulate));
loyaltyRouter.get('/loyalty/promotions/:id', requirePermission('loyalty', 'view'), asyncHandler(loyaltyPromotionsController.getById));
loyaltyRouter.post('/loyalty/promotions', requirePermission('loyalty', 'create'), asyncHandler(loyaltyPromotionsController.create));
loyaltyRouter.put('/loyalty/promotions/:id', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyPromotionsController.update));
loyaltyRouter.patch('/loyalty/promotions/:id/status', requirePermission('loyalty', 'edit'), asyncHandler(loyaltyPromotionsController.setStatus));
loyaltyRouter.delete('/loyalty/promotions/:id', requirePermission('loyalty', 'delete'), asyncHandler(loyaltyPromotionsController.remove));

// ── Configuración y administración avanzada (T7). Inicio/suspensión, reinicios y ajustes: SOLO vista previa ──
const view = requirePermission('loyalty', 'view');
const edit = requirePermission('loyalty', 'edit');
loyaltyRouter.get('/loyalty/admin/config', view, asyncHandler(loyaltyAdminController.getConfig));
loyaltyRouter.put('/loyalty/admin/config/general', edit, asyncHandler(loyaltyAdminController.updateGeneral));
loyaltyRouter.put('/loyalty/admin/config/redemption', edit, asyncHandler(loyaltyAdminController.updateRedemption));
loyaltyRouter.put('/loyalty/admin/config/expiration', edit, asyncHandler(loyaltyAdminController.updateExpiration));
loyaltyRouter.put('/loyalty/admin/config/branches/:branchId', edit, asyncHandler(loyaltyAdminController.updateBranch));
loyaltyRouter.get('/loyalty/admin/master-key', view, asyncHandler(loyaltyAdminController.masterKeyStatus));
// Clave maestra: además del permiso, el servicio exige Super Admin.
loyaltyRouter.put('/loyalty/admin/master-key', edit, asyncHandler(loyaltyAdminController.setMasterKey));
loyaltyRouter.post('/loyalty/admin/master-key/verify', edit, asyncHandler(loyaltyAdminController.verifyMasterKey));
loyaltyRouter.post('/loyalty/admin/reset-preview', view, asyncHandler(loyaltyAdminController.resetPreview));
loyaltyRouter.post('/loyalty/admin/adjustment-preview', view, asyncHandler(loyaltyAdminController.adjustmentPreview));
loyaltyRouter.get('/loyalty/admin/history', view, asyncHandler(loyaltyAdminController.history));
