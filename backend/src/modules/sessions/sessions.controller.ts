import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { sessionsService } from './sessions.service';
import { forceCloseSchema } from './sessions.schema';

export const sessionsController = {
  /** Lista + clasificación de sesiones abiertas de la sucursal activa (solo lectura). */
  async active(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await sessionsService.active(req.scope)));
  },

  /** Cierre forzado de una sesión (Modo A: solo sesión · Modo B: sesión + turno operativo). */
  async close(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    const dto = forceCloseSchema.parse(req.body);
    res.status(200).json(ok(await sessionsService.close(req.scope, req.params.id, dto)));
  },
};
