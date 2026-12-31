import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MediaAsset } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { AppError, NotFoundError, ValidationError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { siteRepository } from './site.repository';
import { siteService } from './site.service';
import { parseVariants, toPublicAsset } from './asset.view';
import {
  AUDIO_MAX_BYTES, AUDIO_MAX_SECONDS, BRANCH_QUOTA_BYTES, IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, VIDEO_MAX_SECONDS,
  removeAssetDir, removeFiles, storeAudio, storeImage, storeVideo, variantFiles, type Variants,
} from './media.storage';

export const MEDIA_FOLDERS = ['FOTOS', 'HABITACIONES', 'VIDEOS', 'AUDIO', 'BANNERS', 'LOGOS', 'PROMOCIONES', 'GENERAL'] as const;
export type MediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO';
const KIND_NOUN: Record<MediaKind, string> = { IMAGE: 'la imagen', VIDEO: 'el video', AUDIO: 'el audio' };

export const listMediaSchema = z.object({
  kind: z.enum(['IMAGE', 'VIDEO', 'AUDIO']).optional(),
  folder: z.enum(MEDIA_FOLDERS).optional(),
  q: z.string().trim().max(100).optional(),
});
export const uploadMetaSchema = z.object({
  folder: z.enum(MEDIA_FOLDERS).default('GENERAL'),
  name: z.string().trim().max(200).optional(),
  durationSec: z.coerce.number().min(0).max(3600).optional(),
  width: z.coerce.number().int().min(1).max(10000).optional(),
  height: z.coerce.number().int().min(1).max(10000).optional(),
});
export const updateMediaSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  folder: z.enum(MEDIA_FOLDERS).optional(),
});
export type UploadMeta = z.infer<typeof uploadMetaSchema>;

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * Extension point for FASE 03: other modules (room categories, rooms) will register here the places
 * where they use library files, so "dónde se usa" and the delete guard cover them too.
 */
export type UsageProvider = (branchId: string) => Promise<Map<string, string[]>>;
const extraUsageProviders: UsageProvider[] = [];
export function registerMediaUsageProvider(p: UsageProvider): void {
  extraUsageProviders.push(p);
}

const baseName = (file: string): string => file.replace(/\.[^.]+$/, '').slice(0, 200) || 'archivo';

function kindOf(file: UploadedFile): MediaKind {
  if (file.mimetype.startsWith('video/')) return 'VIDEO';
  if (file.mimetype.startsWith('image/')) return 'IMAGE';
  if (file.mimetype.startsWith('audio/')) return 'AUDIO';
  throw new ValidationError('Solo se permiten fotografías (JPG, PNG, WebP), videos cortos (MP4, WebM) y audios (MP3, M4A, OGG, WAV).');
}

async function usageOf(branchId: string) {
  const { draft, published } = await siteService.usage(branchId);
  const other = new Map<string, string[]>();
  for (const p of extraUsageProviders) {
    for (const [id, places] of await p(branchId)) other.set(id, [...(other.get(id) ?? []), ...places]);
  }
  return { draft, published, other };
}

function view(a: MediaAsset, u: Awaited<ReturnType<typeof usageOf>>, names: Map<string, string>) {
  const draft = u.draft.get(a.id) ?? [];
  const published = u.published.get(a.id) ?? [];
  const other = u.other.get(a.id) ?? [];
  return {
    ...toPublicAsset(a),
    folder: a.folder,
    originalName: a.originalName,
    originalMime: a.originalMime,
    originalSizeBytes: a.originalSizeBytes,
    sizeBytes: a.sizeBytes,
    durationSec: a.durationSec,
    version: a.version,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    uploadedBy: a.uploadedById ? names.get(a.uploadedById) ?? null : null,
    usage: { draft, published, other, inUse: draft.length + published.length + other.length > 0 },
  };
}

interface StoredResult {
  kind: MediaKind;
  variants: Variants;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
}

/** Validates size/kind and writes the files of one upload (main file + optional video poster). */
async function storeUpload(branchId: string, assetId: string, version: number, file: UploadedFile, poster: UploadedFile | undefined, meta: UploadMeta): Promise<StoredResult> {
  const kind = kindOf(file);
  if (kind === 'IMAGE') {
    if (file.size > IMAGE_MAX_BYTES) throw new ValidationError('La imagen supera el máximo de 10 MB.');
    const img = await storeImage(branchId, assetId, file.buffer, version);
    return { kind, variants: { ...img.files }, mime: 'image/webp', bytes: img.bytes, width: img.width, height: img.height, durationSec: null };
  }
  if (kind === 'AUDIO') {
    if (file.size > AUDIO_MAX_BYTES) throw new ValidationError('El audio supera el máximo de 15 MB.');
    if (meta.durationSec !== undefined && meta.durationSec > AUDIO_MAX_SECONDS + 0.5) {
      throw new ValidationError(`El audio dura ${Math.round(meta.durationSec / 60)} min; el máximo es ${AUDIO_MAX_SECONDS / 60} min.`);
    }
    const aud = await storeAudio(branchId, assetId, file.buffer, version, meta.durationSec ?? null);
    return { kind, variants: { audio: aud.file }, mime: aud.mime, bytes: aud.bytes, width: null, height: null, durationSec: aud.durationSec };
  }
  if (file.size > VIDEO_MAX_BYTES) throw new ValidationError('El video supera el máximo de 40 MB.');
  if (meta.durationSec !== undefined && meta.durationSec > VIDEO_MAX_SECONDS + 0.5) {
    throw new ValidationError(`El video dura ${Math.round(meta.durationSec)} s; el máximo es ${VIDEO_MAX_SECONDS} s.`);
  }
  const vid = await storeVideo(branchId, assetId, file.buffer, version, meta.durationSec ?? null);
  let bytes = vid.bytes;
  const variants: Variants = { video: vid.file, poster: null };
  if (poster) {
    if (poster.size > IMAGE_MAX_BYTES) throw new ValidationError('La imagen de portada del video supera 10 MB.');
    const img = await storeImage(branchId, assetId, poster.buffer, version, 'poster-');
    variants.poster = img.files;
    bytes += img.bytes;
  }
  return { kind, variants, mime: vid.mime, bytes, width: meta.width ?? null, height: meta.height ?? null, durationSec: vid.durationSec };
}

async function checkQuota(branchId: string, incoming: number): Promise<void> {
  const used = await siteRepository.usedBytes(branchId);
  if (used + incoming > BRANCH_QUOTA_BYTES) {
    throw new AppError('MEDIA_QUOTA', 'La biblioteca de esta sucursal alcanzó su espacio máximo (3 GB). Elimine archivos sin uso antes de subir más.', 409);
  }
}

export const mediaService = {
  async list(scope: RequestScope, q: z.infer<typeof listMediaSchema>) {
    const branchId = requireActiveBranch(scope);
    const rows = await siteRepository.listAssets(branchId, {
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.folder ? { folder: q.folder } : {}),
      ...(q.q ? { name: { contains: q.q } } : {}),
    });
    const [u, names, used] = await Promise.all([
      usageOf(branchId), siteRepository.userNames(rows.map((r) => r.uploadedById)), siteRepository.usedBytes(branchId),
    ]);
    return {
      items: rows.map((r) => view(r, u, names)),
      storage: { usedBytes: used, quotaBytes: BRANCH_QUOTA_BYTES },
      limits: {
        imageMaxBytes: IMAGE_MAX_BYTES, videoMaxBytes: VIDEO_MAX_BYTES, videoMaxSeconds: VIDEO_MAX_SECONDS,
        audioMaxBytes: AUDIO_MAX_BYTES, audioMaxSeconds: AUDIO_MAX_SECONDS,
      },
    };
  },

  async upload(scope: RequestScope, file: UploadedFile | undefined, poster: UploadedFile | undefined, meta: UploadMeta) {
    const branchId = requireActiveBranch(scope);
    if (!file) throw new ValidationError('Seleccione un archivo para subir.');
    await checkQuota(branchId, file.size + (poster?.size ?? 0));
    const id = randomUUID();
    let stored: StoredResult;
    try {
      stored = await storeUpload(branchId, id, 1, file, poster, meta);
    } catch (e) {
      await removeAssetDir(branchId, id).catch(() => undefined);
      throw e;
    }
    const folder = meta.folder !== 'GENERAL' ? meta.folder : stored.kind === 'VIDEO' ? 'VIDEOS' : stored.kind === 'AUDIO' ? 'AUDIO' : 'GENERAL';
    const row = await siteRepository.createAsset({
      id, branchId, kind: stored.kind, folder,
      name: meta.name || baseName(file.originalname), originalName: file.originalname.slice(0, 300),
      originalMime: file.mimetype.slice(0, 100), originalSizeBytes: file.size,
      mimeType: stored.mime, sizeBytes: stored.bytes, width: stored.width, height: stored.height, durationSec: stored.durationSec,
      version: 1, variantsJson: JSON.stringify(stored.variants), uploadedById: scope.userId,
    });
    void recordActivity(scope, {
      activity: 'WEB_MEDIA_UPLOADED', area: 'WEB', reference: row.name, entityId: row.id,
      detail: `Subió ${KIND_NOUN[row.kind as MediaKind] ?? 'el archivo'} «${row.name}» a la biblioteca web`,
    });
    return this.one(branchId, row.id);
  },

  async one(branchId: string, id: string) {
    const row = await siteRepository.findAsset(branchId, id);
    if (!row) throw new NotFoundError('Archivo no encontrado');
    const [u, names] = await Promise.all([usageOf(branchId), siteRepository.userNames([row.uploadedById])]);
    return view(row, u, names);
  },

  async update(scope: RequestScope, id: string, dto: z.infer<typeof updateMediaSchema>) {
    const branchId = requireActiveBranch(scope);
    const row = await siteRepository.findAsset(branchId, id);
    if (!row) throw new NotFoundError('Archivo no encontrado');
    await siteRepository.updateAsset(id, { ...dto, updatedById: scope.userId });
    return this.one(branchId, id);
  },

  /**
   * Replaces the file keeping its usages. If the file is on the PUBLISHED page, the public page must
   * not change until someone publishes: a new library file is created and only the DRAFT points to it.
   */
  async replace(scope: RequestScope, id: string, file: UploadedFile | undefined, poster: UploadedFile | undefined, meta: UploadMeta) {
    const branchId = requireActiveBranch(scope);
    if (!file) throw new ValidationError('Seleccione el archivo nuevo.');
    const row = await siteRepository.findAsset(branchId, id);
    if (!row) throw new NotFoundError('Archivo no encontrado');
    if (kindOf(file) !== row.kind) {
      const same: Record<string, string> = { VIDEO: 'Este archivo es un video: reemplácelo por otro video.', AUDIO: 'Este archivo es un audio: reemplácelo por otro audio.' };
      throw new ValidationError(same[row.kind] ?? 'Este archivo es una imagen: reemplácelo por otra imagen.');
    }
    await checkQuota(branchId, file.size + (poster?.size ?? 0));
    const u = await usageOf(branchId);
    const onPublished = (u.published.get(id) ?? []).length > 0;

    if (onPublished) {
      const newId = randomUUID();
      let stored: StoredResult;
      try {
        stored = await storeUpload(branchId, newId, 1, file, poster, meta);
      } catch (e) {
        await removeAssetDir(branchId, newId).catch(() => undefined);
        throw e;
      }
      await siteRepository.createAsset({
        id: newId, branchId, kind: stored.kind, folder: row.folder, name: row.name,
        originalName: file.originalname.slice(0, 300), originalMime: file.mimetype.slice(0, 100), originalSizeBytes: file.size,
        mimeType: stored.mime, sizeBytes: stored.bytes, width: stored.width, height: stored.height, durationSec: stored.durationSec,
        version: 1, variantsJson: JSON.stringify(stored.variants), uploadedById: scope.userId,
      });
      await siteService.rewriteDraftRefs(branchId, scope.userId, (ref) => (ref === id ? newId : ref));
      void recordActivity(scope, {
        activity: 'WEB_MEDIA_REPLACED', area: 'WEB', reference: row.name, entityId: newId,
        detail: `Reemplazó «${row.name}» en el borrador (la página publicada conserva el archivo anterior hasta publicar)`,
      });
      return { ...(await this.one(branchId, newId)), replacedAsNew: true, previousId: id };
    }

    const version = row.version + 1;
    let stored: StoredResult;
    try {
      stored = await storeUpload(branchId, id, version, file, poster, meta);
    } catch (e) {
      // Leave the current files intact; drop anything half-written for the new version.
      const partial = ['lg', 'md', 'sm', 'poster-lg', 'poster-md', 'poster-sm'].map((v) => `${v}-v${version}.webp`)
        .concat([`video-v${version}.mp4`, `video-v${version}.webm`])
        .concat(['mp3', 'm4a', 'ogg', 'wav'].map((e) => `audio-v${version}.${e}`));
      await removeFiles(branchId, id, partial).catch(() => undefined);
      throw e;
    }
    const oldFiles = variantFiles(parseVariants(row.variantsJson));
    await siteRepository.updateAsset(id, {
      originalName: file.originalname.slice(0, 300), originalMime: file.mimetype.slice(0, 100), originalSizeBytes: file.size,
      mimeType: stored.mime, sizeBytes: stored.bytes, width: stored.width, height: stored.height, durationSec: stored.durationSec,
      version, variantsJson: JSON.stringify(stored.variants), updatedById: scope.userId,
    });
    await removeFiles(branchId, id, oldFiles);
    void recordActivity(scope, {
      activity: 'WEB_MEDIA_REPLACED', area: 'WEB', reference: row.name, entityId: id,
      detail: `Reemplazó el archivo «${row.name}» de la biblioteca web`,
    });
    return { ...(await this.one(branchId, id)), replacedAsNew: false, previousId: null };
  },

  /**
   * Never deletes a file the published page uses. A file used only by the draft needs explicit
   * confirmation; then it is removed from the draft as well.
   */
  async remove(scope: RequestScope, id: string, confirm: boolean) {
    const branchId = requireActiveBranch(scope);
    const row = await siteRepository.findAsset(branchId, id);
    if (!row) throw new NotFoundError('Archivo no encontrado');
    const u = await usageOf(branchId);
    const published = u.published.get(id) ?? [];
    const draft = u.draft.get(id) ?? [];
    const other = u.other.get(id) ?? [];
    if (published.length || other.length) {
      throw new AppError('MEDIA_IN_PUBLISHED', 'Este archivo se muestra en la página publicada. Quítalo del borrador y publica antes de eliminarlo.', 409, { published, other });
    }
    if (draft.length && !confirm) {
      throw new AppError('MEDIA_IN_USE', 'Este archivo se usa en el borrador. Si lo eliminas, se quitará de esas secciones.', 409, { draft });
    }
    if (draft.length) await siteService.rewriteDraftRefs(branchId, scope.userId, (ref) => (ref === id ? null : ref));
    await siteRepository.softDeleteAsset(id, scope.userId);
    await removeAssetDir(branchId, id);
    void recordActivity(scope, {
      activity: 'WEB_MEDIA_DELETED', area: 'WEB', reference: row.name, entityId: id,
      detail: `Eliminó «${row.name}» de la biblioteca web${draft.length ? ` (se quitó del borrador: ${draft.join(', ')})` : ''}`,
    });
    return { id, removedFromDraft: draft };
  },
};
