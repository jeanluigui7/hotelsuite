import type { Request, Response } from 'express';
import { ok } from '../../shared/response';
import { UnauthorizedError } from '../../shared/errors';
import { whatsappService } from './whatsapp.service';
import { waWebhookService } from './wa-webhook.service';
import {
  createInstanceSchema,
  createTemplateSchema,
  notifyConfigSchema,
  sendSchema,
  setActiveSchema,
  syncInstanceSchema,
  testMessageSchema,
  updateInstanceSchema,
  updateTemplateSchema,
} from './whatsapp.schema';

function scopeOf(req: Request) {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

export const whatsappController = {
  // Instances
  async providers(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(whatsappService.providers()));
  },
  async listInstances(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.listInstances(scopeOf(req))));
  },
  async getInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.getInstance(scopeOf(req), req.params.id)));
  },
  async createInstance(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await whatsappService.createInstance(scopeOf(req), createInstanceSchema.parse(req.body))));
  },
  async updateInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.updateInstance(scopeOf(req), req.params.id, updateInstanceSchema.parse(req.body))));
  },
  async linkInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.linkInstance(scopeOf(req), req.params.id)));
  },
  async simulateLink(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.simulateLink(scopeOf(req), req.params.id)));
  },
  async refreshInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.refreshInstance(scopeOf(req), req.params.id)));
  },
  async syncInstance(req: Request, res: Response): Promise<void> {
    const { hours } = syncInstanceSchema.parse(req.body ?? {});
    res.status(200).json(ok(await waWebhookService.syncForUser(scopeOf(req), req.params.id, hours)));
  },
  async reconnectInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.reconnectInstance(scopeOf(req), req.params.id)));
  },
  async disconnectInstance(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.disconnectInstance(scopeOf(req), req.params.id)));
  },
  async setActive(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.setActive(scopeOf(req), req.params.id, setActiveSchema.parse(req.body).active)));
  },
  async removeInstance(req: Request, res: Response): Promise<void> {
    await whatsappService.removeInstance(scopeOf(req), req.params.id);
    res.status(200).json(ok({ success: true }));
  },
  async sendTest(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.sendTest(scopeOf(req), req.params.id, testMessageSchema.parse(req.body))));
  },

  // Templates
  async listTemplates(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.listTemplates(scopeOf(req))));
  },
  async createTemplate(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await whatsappService.createTemplate(scopeOf(req), createTemplateSchema.parse(req.body))));
  },
  async updateTemplate(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.updateTemplate(scopeOf(req), req.params.id, updateTemplateSchema.parse(req.body))));
  },
  async removeTemplate(req: Request, res: Response): Promise<void> {
    await whatsappService.removeTemplate(scopeOf(req), req.params.id);
    res.status(200).json(ok({ success: true }));
  },

  // Send / historial
  async send(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await whatsappService.send(scopeOf(req), sendSchema.parse(req.body))));
  },
  async listLogs(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.listLogs(scopeOf(req))));
  },
  async retryMessage(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.retryMessage(scopeOf(req), req.params.id)));
  },

  // Notify config
  async getNotifyConfig(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await whatsappService.getNotifyConfig(scopeOf(req))));
  },
  async setNotifyConfig(req: Request, res: Response): Promise<void> {
    const dto = notifyConfigSchema.parse(req.body);
    res.status(200).json(ok(await whatsappService.setNotifyConfig(scopeOf(req), dto.adminPhone)));
  },
};
