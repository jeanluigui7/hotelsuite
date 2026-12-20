import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../../../shared/response';
import { UnauthorizedError } from '../../../shared/errors';
import { waTemplatesService as svc } from './wa-templates.service';
import {
  assetUploadSchema,
  assetsOrderSchema,
  categorySchema,
  sendTemplateSchema,
  shortcutOrderSchema,
  shortcutSchema,
  templateListSchema,
  templateSchema,
  testSendSchema,
} from './wa-templates.schema';

function scopeOf(req: Request) {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

const activeSchema = z.object({ active: z.boolean() });

export const waTemplatesController = {
  // Categorías
  async categories(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.listCategories(scopeOf(req))));
  },
  async createCategory(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.createCategory(scopeOf(req), categorySchema.parse(req.body))));
  },
  async updateCategory(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.updateCategory(scopeOf(req), req.params.id, categorySchema.parse(req.body))));
  },
  async removeCategory(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.removeCategory(scopeOf(req), req.params.id)));
  },

  // Plantillas
  async variables(_req: Request, res: Response): Promise<void> {
    res.json(ok(svc.variables()));
  },
  async list(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.listTemplates(scopeOf(req), templateListSchema.parse(req.query))));
  },
  async get(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.getTemplate(scopeOf(req), req.params.id)));
  },
  async create(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.createTemplate(scopeOf(req), templateSchema.parse(req.body))));
  },
  async update(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.updateTemplate(scopeOf(req), req.params.id, templateSchema.parse(req.body))));
  },
  async setActive(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.setTemplateActive(scopeOf(req), req.params.id, activeSchema.parse(req.body).active)));
  },
  async duplicate(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.duplicateTemplate(scopeOf(req), req.params.id)));
  },
  async remove(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.removeTemplate(scopeOf(req), req.params.id)));
  },
  async addAsset(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.addAsset(scopeOf(req), req.params.id, assetUploadSchema.parse(req.body))));
  },
  async setAssets(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.setAssets(scopeOf(req), req.params.id, assetsOrderSchema.parse(req.body).items)));
  },
  async test(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.testSend(scopeOf(req), req.params.id, testSendSchema.parse(req.body))));
  },
  /** Archivo binario de una plantilla (vista previa). */
  async asset(req: Request, res: Response): Promise<void> {
    const f = await svc.asset(scopeOf(req), req.params.id);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    if (f.name) res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.send(f.data);
  },

  // Atajos (configuración)
  async shortcuts(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.listShortcuts(scopeOf(req))));
  },
  async shortcutOptions(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.shortcutOptions(scopeOf(req))));
  },
  async createShortcut(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.createShortcut(scopeOf(req), shortcutSchema.parse(req.body))));
  },
  async updateShortcut(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.updateShortcut(scopeOf(req), req.params.id, shortcutSchema.parse(req.body))));
  },
  async removeShortcut(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.removeShortcut(scopeOf(req), req.params.id)));
  },
  async reorderShortcuts(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.reorderShortcuts(scopeOf(req), shortcutOrderSchema.parse(req.body).items)));
  },

  // Chat
  async bar(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.bar(scopeOf(req), req.params.id)));
  },
  async open(req: Request, res: Response): Promise<void> {
    res.json(ok(await svc.open(scopeOf(req), req.params.id, req.params.shortcutId)));
  },
  async send(req: Request, res: Response): Promise<void> {
    res.status(201).json(ok(await svc.send(scopeOf(req), req.params.id, sendTemplateSchema.parse(req.body))));
  },
};
