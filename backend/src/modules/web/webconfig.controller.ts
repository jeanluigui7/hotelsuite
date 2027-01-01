import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../../shared/response';
import { NotFoundError, UnauthorizedError } from '../../shared/errors';
import { env } from '../../config/env';
import { linksSchema, privacySchema, statusSchema, webConfigService } from './webconfig.service';
import { siteService } from './site.service';
import { notFoundHtml, shareCsp, shareHtml } from './share.view';

const branchParam = z.object({ id: z.string().trim().min(1, 'Hotel no encontrado').max(64) });
const slugParam = z.object({ slug: z.string().trim().min(1).max(60) });

/**
 * Public base address for absolute links (og:url, og:image). CORS_ORIGIN is the address of the web
 * app (https://… in production); if it is not a valid URL, the request's own host is used.
 */
function publicOrigin(req: Request): string {
  const first = env.CORS_ORIGIN.split(',')[0]?.trim() ?? '';
  try {
    const u = new URL(first);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
  } catch { /* fall back to the request */ }
  const proto = (req.get('x-forwarded-proto') ?? '').split(',')[0].trim() || req.protocol;
  return `${proto}://${req.get('host') ?? 'localhost'}`;
}

/** WEB · FASE 07 — «Configuración» (admin) and the public pieces it adds (short link, home, privacy). */
export const webConfigController = {
  async get(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await webConfigService.get(req.scope)));
  },
  async setStatus(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await webConfigService.setStatus(req.scope, statusSchema.parse(req.body))));
  },
  async setLinks(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await webConfigService.setLinks(req.scope, linksSchema.parse(req.body))));
  },
  async setPrivacy(req: Request, res: Response): Promise<void> {
    if (!req.scope) throw new UnauthorizedError();
    res.status(200).json(ok(await webConfigService.setPrivacy(req.scope, privacySchema.parse(req.body))));
  },

  // ── Public ──
  async resolve(req: Request, res: Response): Promise<void> {
    const { slug } = slugParam.parse(req.params);
    const hit = await webConfigService.resolveSlug(slug);
    if (!hit) throw new NotFoundError('Este enlace no existe o ya no está activo.');
    res.status(200).json(ok({ branchId: hit.branchId }));
  },
  async home(_req: Request, res: Response): Promise<void> {
    res.status(200).json(ok(await webConfigService.home()));
  },
  async privacy(req: Request, res: Response): Promise<void> {
    const { id } = branchParam.parse(req.params);
    res.status(200).json(ok(await webConfigService.privacy(id)));
  },
  /** HTML of /w/<slug> (nginx rewrites it here): preview meta tags + redirect to the real page. */
  async share(req: Request, res: Response): Promise<void> {
    const nonce = randomBytes(16).toString('base64');
    res.setHeader('Content-Security-Policy', shareCsp(nonce));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const parsed = slugParam.safeParse(req.params);
    const hit = parsed.success ? await webConfigService.resolveSlug(parsed.data.slug) : null;
    if (!hit) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).send(notFoundHtml());
      return;
    }
    const origin = publicOrigin(req);
    const info = await siteService.shareInfo(hit.branchId, hit.name);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).send(shareHtml({
      title: info.title,
      description: info.description || `Conoce ${info.title} y reserva en línea.`,
      imageUrl: info.imagePath ? `${origin}/api/${info.imagePath}` : null,
      shareUrl: `${origin}/w/${hit.cfg.slug}`,
      targetPath: `/landing/${encodeURIComponent(hit.branchId)}`,
      allowIndexing: info.allowIndexing && hit.cfg.status === 'ONLINE',
      nonce,
    }));
  },
};
