import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import type { RequestScope } from '../../shared/context';
import { loyaltyAdminService } from './loyalty-admin.service';
import {
  adjustmentPreviewSchema, branchConfigInputSchema, expirationInputSchema, generalInputSchema, historyQuerySchema,
  masterKeySetSchema, masterKeyVerifySchema, redemptionInputSchema, resetPreviewSchema,
} from './loyalty-admin.schema';

function scopeOf(req: Request): RequestScope {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

/** Configuración y administración avanzada (T7): solo req/res. */
export const loyaltyAdminController = {
  async getConfig(req: Request, res: Response): Promise<void> {
    // `configBranchId` (no `branchId`: ese lo agrega el interceptor con la sucursal activa).
    const b = typeof req.query.configBranchId === 'string' ? req.query.configBranchId : undefined;
    res.status(200).json(ok(await loyaltyAdminService.getConfig(scopeOf(req), b)));
  },
  async updateGeneral(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.updateGeneral(scopeOf(req), generalInputSchema.parse(req.body))));
  },
  async updateRedemption(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.updateRedemption(scopeOf(req), redemptionInputSchema.parse(req.body))));
  },
  async updateExpiration(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.updateExpiration(scopeOf(req), expirationInputSchema.parse(req.body))));
  },
  async updateBranch(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.updateBranch(scopeOf(req), req.params.branchId, branchConfigInputSchema.parse(req.body))));
  },
  async masterKeyStatus(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.masterKeyStatus()));
  },
  async setMasterKey(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.setMasterKey(scopeOf(req), masterKeySetSchema.parse(req.body))));
  },
  async verifyMasterKey(req: Request, res: Response): Promise<void> {
    const { key } = masterKeyVerifySchema.parse(req.body);
    res.status(200).json(ok(await loyaltyAdminService.verifyMasterKey(scopeOf(req), key, 'prueba de clave')));
  },
  async resetPreview(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.resetPreview(resetPreviewSchema.parse(req.body))));
  },
  async adjustmentPreview(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await loyaltyAdminService.adjustmentPreview(adjustmentPreviewSchema.parse(req.body))));
  },
  async history(req: Request, res: Response): Promise<void> {
    const { items, meta } = await loyaltyAdminService.history(historyQuerySchema.parse(req.query));
    res.status(200).json(ok(items, meta));
  },
};
