import { Router, type NextFunction, type Request, type Response } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { ForbiddenError } from '../../shared/errors';
import { roleRank } from '../../shared/rbac';
import { sessionsController } from './sessions.controller';

export const sessionsRouter = Router();

sessionsRouter.use(authenticate(), tenant());

/**
 * Gate de la herramienta administrativa USUARIOS: Super Admin, Gerente (80) y Encargado de
 * Operaciones (60). Se valida en el servidor además del frontend. Rango mínimo = 60.
 */
function requireSessionsManager(req: Request, _res: Response, next: NextFunction): void {
  const scope = req.scope;
  if (scope && (scope.isSuperAdmin || roleRank(scope.roleName) >= 60)) {
    next();
    return;
  }
  throw new ForbiddenError('No tienes acceso al control de sesiones.');
}

sessionsRouter.get('/sessions/active', requireSessionsManager, asyncHandler(sessionsController.active));
sessionsRouter.post('/sessions/:id/close', requireSessionsManager, asyncHandler(sessionsController.close));
