import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ok } from '../../shared/response';
import { UnauthorizedError, ValidationError } from '../../shared/errors';
import { publishSchema, saveDraftSchema } from './site.schema';
import { siteService } from './site.service';
import { listMediaSchema, mediaService, updateMediaSchema, uploadMetaSchema, type UploadedFile } from './media.service';
import { VIDEO_MAX_BYTES } from './media.storage';
import { catalogService, importPhotosSchema, previewCatalogSchema } from './catalog.service';

const revisionSchema = z.object({ revision: z.number().int().min(1) });
const idParam = z.object({ id: z.string().uuid() });

function scopeOf(req: Request) {
  if (!req.scope) throw new UnauthorizedError();
  return req.scope;
}

/** Multipart parser for the media library: memory only (files are validated and optimized before writing). */
const multipartParser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: VIDEO_MAX_BYTES, files: 2, fields: 10, fieldSize: 10_000 },
}).fields([{ name: 'file', maxCount: 1 }, { name: 'poster', maxCount: 1 }]);

/** Runs multer and turns its errors into readable validation errors. */
export const parseUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  multipartParser(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'El archivo supera el tamaño máximo permitido (fotos 10 MB, videos 40 MB).'
        : 'No se pudo recibir el archivo. Suba un solo archivo por vez.';
      return next(new ValidationError(msg));
    }
    return next(err);
  });
};

function filesOf(req: Request): { file?: UploadedFile; poster?: UploadedFile } {
  const f = (req.files ?? {}) as Record<string, UploadedFile[] | undefined>;
  return { file: f.file?.[0], poster: f.poster?.[0] };
}

export const siteController = {
  async state(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await siteService.state(scopeOf(req))));
  },
  async saveDraft(req: Request, res: Response): Promise<void> {
    const dto = saveDraftSchema.parse(req.body);
    res.status(200).json(ok(await siteService.saveDraft(scopeOf(req), dto.config, dto.revision)));
  },
  async publish(req: Request, res: Response): Promise<void> {
    const dto = publishSchema.parse(req.body);
    res.status(200).json(ok(await siteService.publish(scopeOf(req), dto.revision, dto.note)));
  },
  async discard(req: Request, res: Response): Promise<void> {
    const dto = revisionSchema.parse(req.body);
    res.status(200).json(ok(await siteService.discard(scopeOf(req), dto.revision)));
  },
  async publications(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await siteService.publications(scopeOf(req))));
  },
  async restore(req: Request, res: Response): Promise<void> {
    const { id } = idParam.parse(req.params);
    const dto = revisionSchema.parse(req.body);
    res.status(200).json(ok(await siteService.restore(scopeOf(req), id, dto.revision)));
  },
};

export const mediaController = {
  async list(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await mediaService.list(scopeOf(req), listMediaSchema.parse(req.query))));
  },
  async upload(req: Request, res: Response): Promise<void> {
    const { file, poster } = filesOf(req);
    const meta = uploadMetaSchema.parse(req.body ?? {});
    res.status(201).json(ok(await mediaService.upload(scopeOf(req), file, poster, meta)));
  },
  async replace(req: Request, res: Response): Promise<void> {
    const { id } = idParam.parse(req.params);
    const { file, poster } = filesOf(req);
    const meta = uploadMetaSchema.parse(req.body ?? {});
    res.status(200).json(ok(await mediaService.replace(scopeOf(req), id, file, poster, meta)));
  },
  async update(req: Request, res: Response): Promise<void> {
    const { id } = idParam.parse(req.params);
    res.status(200).json(ok(await mediaService.update(scopeOf(req), id, updateMediaSchema.parse(req.body))));
  },
  async remove(req: Request, res: Response): Promise<void> {
    const { id } = idParam.parse(req.params);
    const confirm = req.query.confirm === '1' || req.query.confirm === 'true';
    res.status(200).json(ok(await mediaService.remove(scopeOf(req), id, confirm)));
  },
};

/** FASE 03 — Catálogo web (PMS data, draft preview and import of the PMS room photos). */
export const catalogController = {
  async source(req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await catalogService.source(scopeOf(req))));
  },
  async preview(req: Request, res: Response): Promise<void> {
    const dto = previewCatalogSchema.parse(req.body);
    res.status(200).json(ok(await catalogService.preview(scopeOf(req), dto.catalog, dto.booking, dto.offers)));
  },
  async importPhotos(req: Request, res: Response): Promise<void> {
    const dto = importPhotosSchema.parse(req.body);
    res.status(200).json(ok(await catalogService.importRoomPhotos(scopeOf(req), dto.roomIds)));
  },
};
