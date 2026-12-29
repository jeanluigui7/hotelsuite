import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { webController } from './web.controller';

/** WEB Y RESERVAS ONLINE · FASE 01 (read-only). Same permission as the web content config (settings). */
export const webRouter = Router();

webRouter.use('/web', authenticate(), tenant());

webRouter.get('/web/summary', requirePermission('settings', 'view'), asyncHandler(webController.summary));
