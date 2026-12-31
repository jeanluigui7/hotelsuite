import type { MediaAsset } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { siteRepository } from './site.repository';
import { initialSiteConfig } from './site.defaults';
import {
  collectAssetRefs, mapAssetRefs, normalizeConfig, siteConfigSchema,
  type SiteConfig,
} from './site.schema';
import { mediaPath, type Variants } from './media.storage';

/** Public shape of one library file, resolved to URLs (relative to the API root). */
export interface PublicAsset {
  id: string;
  kind: 'IMAGE' | 'VIDEO';
  name: string;
  mime: string;
  width: number | null;
  height: number | null;
  lg: string | null;
  md: string | null;
  sm: string | null;
  video: string | null;
  poster: { lg: string; md: string; sm: string } | null;
}

export function toPublicAsset(a: MediaAsset): PublicAsset {
  const v = parseVariants(a.variantsJson);
  const p = (f?: string): string | null => (f ? mediaPath(a.branchId, a.id, f) : null);
  return {
    id: a.id,
    kind: a.kind === 'VIDEO' ? 'VIDEO' : 'IMAGE',
    name: a.name,
    mime: a.mimeType,
    width: a.width,
    height: a.height,
    lg: p(v.lg), md: p(v.md), sm: p(v.sm), video: p(v.video),
    poster: v.poster ? { lg: p(v.poster.lg)!, md: p(v.poster.md)!, sm: p(v.poster.sm)! } : null,
  };
}

export function parseVariants(json: string): Variants {
  try {
    return JSON.parse(json) as Variants;
  } catch {
    return {};
  }
}

/** Parses a stored config; invalid/legacy JSON → null (callers fall back safely). */
function parseConfig(json: string | null | undefined): SiteConfig | null {
  if (!json) return null;
  try {
    const r = siteConfigSchema.safeParse(JSON.parse(json));
    return r.success ? normalizeConfig(r.data) : null;
  } catch {
    return null;
  }
}

const canonical = (cfg: SiteConfig): string => JSON.stringify(normalizeConfig(cfg));

function landingChannel(channelsJson: string | null): boolean {
  if (!channelsJson) return false;
  try {
    const v: unknown = JSON.parse(channelsJson);
    return Array.isArray(v) && v.some((c) => String(c).toUpperCase() === 'LANDING');
  } catch {
    return false;
  }
}

async function initialFor(branchId: string): Promise<SiteConfig> {
  const [branch, welcome] = await Promise.all([
    siteRepository.findBranch(branchId), siteRepository.getSetting(branchId, 'landing.welcome'),
  ]);
  return initialSiteConfig({ branchName: branch?.name ?? '', hasLogo: !!branch?.logoUrl, welcome: welcome ?? '' });
}

/** Loads the branch web row, creating it with the initial draft the first time. */
async function ensureSite(branchId: string) {
  const site = await siteRepository.findSite(branchId);
  if (site) return site;
  try {
    return await siteRepository.createSite(branchId, canonical(await initialFor(branchId)));
  } catch {
    // Concurrent first access: the other request created it.
    const again = await siteRepository.findSite(branchId);
    if (!again) throw new ConflictError('No se pudo preparar la configuración web; reintente.');
    return again;
  }
}

/**
 * Every referenced file must exist in THIS branch library, and each slot must get the right kind:
 * the hero video slot only accepts videos; every other slot only images.
 */
async function validateRefs(branchId: string, cfg: SiteConfig): Promise<void> {
  const refs = collectAssetRefs(cfg);
  const assets = await siteRepository.findAssetsByIds(branchId, [...refs.keys()]);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const problems: string[] = [];
  for (const [id, places] of refs) {
    const a = byId.get(id);
    if (!a) { problems.push(`${places[0]}: el archivo ya no existe en la biblioteca`); continue; }
    for (const where of places) {
      const wantsVideo = where === 'Portada · Video';
      if (wantsVideo && a.kind !== 'VIDEO') problems.push(`${where}: «${a.name}» no es un video`);
      if (!wantsVideo && a.kind !== 'IMAGE') problems.push(`${where}: «${a.name}» no es una imagen`);
    }
  }
  if (problems.length) throw new ValidationError(problems.slice(0, 6).join(' · '), { problems });
}

async function stateFor(branchId: string) {
  const site = await ensureSite(branchId);
  const draft = parseConfig(site.draftJson) ?? (await initialFor(branchId));
  const published = parseConfig(site.publishedJson);
  const [names, branch, clubRaw, promos] = await Promise.all([
    siteRepository.userNames([site.draftUpdatedById, site.publishedById]),
    siteRepository.findBranch(branchId),
    siteRepository.getSetting(branchId, 'landing.club'),
    siteRepository.activeLandingPromotions(branchId, new Date()),
  ]);
  return {
    branchId,
    draft,
    revision: site.draftRevision,
    draftUpdatedAt: site.draftUpdatedAt,
    draftUpdatedBy: site.draftUpdatedById ? names.get(site.draftUpdatedById) ?? null : null,
    published: published
      ? { version: site.publishedVersion, at: site.publishedAt, by: site.publishedById ? names.get(site.publishedById) ?? null : null }
      : null,
    hasUnpublishedChanges: !published || canonical(draft) !== canonical(published),
    // Data reused from Configuraciones › Hotel (edited there, never duplicated here).
    hotel: branch
      ? {
          name: branch.name, legalName: branch.legalName, logoUrl: branch.logoUrl, address: branch.address,
          mapsUrl: branch.mapsUrl, email: branch.email, landline: branch.landline ?? branch.phone, mobile: branch.mobile,
          whatsapp: branch.whatsappSameAsMobile ? branch.mobile : branch.whatsapp,
          website: branch.website, facebook: branch.facebook, instagram: branch.instagram, tiktok: branch.tiktok,
          currency: branch.currency,
        }
      : null,
    clubConfigured: !!clubRaw,
    promotions: promos.filter((p) => landingChannel(p.channelsJson)).map((p) => ({
      id: p.id, name: p.name, description: p.description, startsAt: p.startsAt, endsAt: p.endsAt,
    })),
  };
}

export const siteService = {
  async state(scope: RequestScope) {
    return stateFor(requireActiveBranch(scope));
  },

  async saveDraft(scope: RequestScope, config: SiteConfig, revision: number) {
    const branchId = requireActiveBranch(scope);
    await ensureSite(branchId);
    const cfg = normalizeConfig(config);
    await validateRefs(branchId, cfg);
    const updated = await siteRepository.updateDraft(branchId, revision, canonical(cfg), scope.userId);
    if (!updated) {
      throw new ConflictError('Otra persona guardó cambios en el borrador mientras editabas. Recarga para ver la última versión.');
    }
    return stateFor(branchId);
  },

  async publish(scope: RequestScope, revision: number, note?: string) {
    const branchId = requireActiveBranch(scope);
    const site = await ensureSite(branchId);
    if (site.draftRevision !== revision) {
      throw new ConflictError('El borrador cambió desde que lo abriste. Recarga y revisa antes de publicar.');
    }
    const draft = parseConfig(site.draftJson);
    if (!draft) throw new ValidationError('El borrador no es válido; revísalo y guárdalo de nuevo.');
    await validateRefs(branchId, draft);
    const pub = await siteRepository.publish(branchId, revision, canonical(draft), scope.userId, note?.trim() || null);
    if (!pub) throw new ConflictError('El borrador cambió desde que lo abriste. Recarga y revisa antes de publicar.');
    void recordActivity(scope, {
      activity: 'WEB_PUBLISHED', area: 'WEB', reference: `Web v${pub.version}`, entityId: pub.id,
      detail: `Publicó la página web (versión ${pub.version})${pub.note ? ` · ${pub.note}` : ''}`,
    });
    return stateFor(branchId);
  },

  /** Draft ← current published config (or the initial proposal when nothing was ever published). */
  async discard(scope: RequestScope, revision: number) {
    const branchId = requireActiveBranch(scope);
    const site = await ensureSite(branchId);
    const base = parseConfig(site.publishedJson) ?? (await initialFor(branchId));
    const updated = await siteRepository.updateDraft(branchId, revision, canonical(base), scope.userId);
    if (!updated) throw new ConflictError('El borrador cambió desde que lo abriste. Recarga antes de descartar.');
    void recordActivity(scope, {
      activity: 'WEB_DRAFT_DISCARDED', area: 'WEB', reference: 'Web · borrador',
      detail: site.publishedJson ? 'Descartó los cambios del borrador y volvió a la versión publicada' : 'Reinició el borrador a la propuesta inicial',
    });
    return stateFor(branchId);
  },

  async publications(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const rows = await siteRepository.listPublications(branchId);
    const names = await siteRepository.userNames(rows.map((r) => r.publishedById));
    return rows.map((r) => ({ ...r, publishedBy: r.publishedById ? names.get(r.publishedById) ?? null : null }));
  },

  /**
   * Loads an earlier publication into the DRAFT (it never touches the public page directly).
   * Files deleted since then are dropped from the restored copy.
   */
  async restore(scope: RequestScope, publicationId: string, revision: number) {
    const branchId = requireActiveBranch(scope);
    const pub = await siteRepository.findPublication(branchId, publicationId);
    if (!pub) throw new NotFoundError('Publicación no encontrada');
    const cfg = parseConfig(pub.json);
    if (!cfg) throw new ValidationError('Esa publicación no se puede restaurar (formato antiguo).');
    const existing = new Set((await siteRepository.findAssetsByIds(branchId, [...collectAssetRefs(cfg).keys()])).map((a) => a.id));
    const cleaned = mapAssetRefs(cfg, (id) => (existing.has(id) ? id : null));
    await ensureSite(branchId);
    const updated = await siteRepository.updateDraft(branchId, revision, canonical(cleaned), scope.userId);
    if (!updated) throw new ConflictError('El borrador cambió desde que lo abriste. Recarga antes de restaurar.');
    void recordActivity(scope, {
      activity: 'WEB_RESTORED', area: 'WEB', reference: `Web v${pub.version}`, entityId: pub.id,
      detail: `Cargó en el borrador la publicación versión ${pub.version} (falta publicar)`,
    });
    return stateFor(branchId);
  },

  // ── Used by the media library ──

  /** assetId → where it is used in the draft and in the published page. */
  async usage(branchId: string): Promise<{ draft: Map<string, string[]>; published: Map<string, string[]> }> {
    const site = await siteRepository.findSite(branchId);
    const draft = parseConfig(site?.draftJson);
    const published = parseConfig(site?.publishedJson);
    return {
      draft: draft ? collectAssetRefs(draft) : new Map(),
      published: published ? collectAssetRefs(published) : new Map(),
    };
  },

  /** Rewrites asset references inside the DRAFT only (replace → new id, delete → removed). */
  async rewriteDraftRefs(branchId: string, userId: string | null, fn: (id: string) => string | null): Promise<void> {
    const site = await siteRepository.findSite(branchId);
    const draft = parseConfig(site?.draftJson);
    if (!site || !draft) return;
    const next = canonical(mapAssetRefs(draft, (id) => fn(id)));
    if (next === canonical(draft)) return;
    const ok = await siteRepository.updateDraft(branchId, site.draftRevision, next, userId);
    if (!ok) throw new ConflictError('El borrador cambió mientras se actualizaba; reintente.');
  },

  // ── Public page ──

  /** Published config + only the files it references + LANDING promotions when that section is on. */
  async publicSite(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    const published = parseConfig(site?.publishedJson);
    if (!published) return { site: null, version: 0, assets: {}, promotions: [] };
    const refs = [...collectAssetRefs(published).keys()];
    const assets = await siteRepository.findAssetsByIds(branchId, refs);
    const promotionsOn = published.sections.some((s) => s.key === 'promotions' && s.enabled);
    const promos = promotionsOn ? await siteRepository.activeLandingPromotions(branchId, new Date()) : [];
    return {
      site: published,
      version: site?.publishedVersion ?? 0,
      assets: Object.fromEntries(assets.map((a) => [a.id, toPublicAsset(a)])),
      promotions: promos.filter((p) => landingChannel(p.channelsJson)).map((p) => ({
        id: p.id, name: p.name, description: p.description, endsAt: p.endsAt,
      })),
    };
  },

  /** For the FASE 01 summary: welcome text and publication status. */
  async summaryInfo(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    const draft = parseConfig(site?.draftJson);
    const published = parseConfig(site?.publishedJson);
    return {
      exists: !!site,
      welcome: draft?.hero.welcome ?? null,
      publishedVersion: site?.publishedVersion ?? 0,
      publishedAt: site?.publishedAt ?? null,
      hasUnpublishedChanges: !!draft && (!published || canonical(draft) !== canonical(published)),
    };
  },
};
