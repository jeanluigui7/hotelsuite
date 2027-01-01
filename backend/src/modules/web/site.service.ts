import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { siteRepository } from './site.repository';
import { initialSiteConfig } from './site.defaults';
import {
  DEFAULT_BOOKING, EMPTY_CATALOG, EMPTY_OFFERS, collectAssetRefs, collectSlots, mapAssetRefs, normalizeConfig, siteConfigSchema,
  type CatalogLabels, type SiteConfig,
} from './site.schema';
import { toPublicAsset } from './asset.view';
import { catalogRepository } from './catalog.repository';
import { catalogService, resolvedAssetIds } from './catalog.service';
import { resolveBooking } from './booking.view';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';
import { offersService } from './offers.service';
import { offersAssetIds } from './offers.view';

export { toPublicAsset, parseVariants, type PublicAsset } from './asset.view';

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

const KIND_LABEL: Record<string, string> = { IMAGE: 'una imagen', VIDEO: 'un video', AUDIO: 'un audio', MEDIA: 'una imagen ni un video' };

/**
 * Every referenced file must exist in THIS branch library, and each slot must get the right kind
 * (hero video → video, background music → audio, catalog galleries → image or video, rest → image).
 */
async function validateRefs(branchId: string, cfg: SiteConfig): Promise<void> {
  const slots = collectSlots(cfg);
  const assets = await siteRepository.findAssetsByIds(branchId, [...new Set(slots.map((s) => s.id))]);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const problems: string[] = [];
  for (const { id, where, accept } of slots) {
    const a = byId.get(id);
    if (!a) { problems.push(`${where}: el archivo ya no existe en la biblioteca`); continue; }
    const ok = accept === 'MEDIA' ? a.kind === 'IMAGE' || a.kind === 'VIDEO' : a.kind === accept;
    if (!ok) problems.push(`${where}: «${a.name}» no es ${KIND_LABEL[accept]}`);
  }
  if (problems.length) throw new ValidationError([...new Set(problems)].slice(0, 6).join(' · '), { problems });
}

/** PMS names for the catalog slots shown in the media library («Catálogo · Suite · galería»). */
async function catalogLabels(branchId: string): Promise<CatalogLabels> {
  const [types, rooms, promotions] = await Promise.all([
    catalogRepository.typeNames(branchId), catalogRepository.roomNumbers(branchId), offersService.promotionNames(branchId),
  ]);
  return { types: new Map(types.map((t) => [t.id, t.name])), rooms: new Map(rooms.map((r) => [r.id, r.number])), promotions };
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
    const labels = draft || published ? await catalogLabels(branchId) : {};
    return {
      draft: draft ? collectAssetRefs(draft, labels) : new Map(),
      published: published ? collectAssetRefs(published, labels) : new Map(),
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

  /**
   * Published config + only the files it shows + LANDING promotions when that section is on + the
   * published catalog resolved against the live PMS. The raw catalog decisions are not exposed: only
   * what is actually sold on the web.
   */
  async publicSite(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    const published = parseConfig(site?.publishedJson);
    if (!published) return { site: null, version: 0, assets: {}, promotions: [], services: null, catalog: null, booking: null };
    const promotionsOn = published.sections.some((s) => s.key === 'promotions' && s.enabled);
    const [catalog, politicas, offers] = await Promise.all([
      catalogService.publicCatalog(branchId, published.catalog), reservationsConfigService.getForBranch(branchId),
      offersService.resolve(branchId, published.offers, { promotions: promotionsOn }),
    ]);
    // Only files actually shown: page slots + resolved catalog + visible promotions/services.
    const pageRefs = [...collectAssetRefs({ ...published, catalog: EMPTY_CATALOG, offers: EMPTY_OFFERS }).keys()];
    const refs = [...new Set([...pageRefs, ...resolvedAssetIds(catalog), ...offersAssetIds(offers.promotions, offers.services)])];
    const assets = await siteRepository.findAssetsByIds(branchId, refs);
    return {
      // Raw web decisions (catalog, booking rules and limits, offers) stay private: only their public result goes out.
      site: { ...published, catalog: EMPTY_CATALOG, booking: DEFAULT_BOOKING, offers: EMPTY_OFFERS },
      catalog,
      booking: resolveBooking(published.booking, catalog, politicas),
      version: site?.publishedVersion ?? 0,
      assets: Object.fromEntries(assets.map((a) => [a.id, toPublicAsset(a)])),
      promotions: offers.promotions,
      services: offers.services,
    };
  },

  /**
   * FASE 07 · what the shared link shows (WhatsApp/Facebook preview) and whether search engines may
   * index the page. Built only from the PUBLISHED web; without it, from the hotel data.
   */
  async shareInfo(branchId: string, hotelName: string) {
    const site = await siteRepository.findSite(branchId);
    const published = parseConfig(site?.publishedJson);
    if (!published) return { title: hotelName, description: '', imagePath: null as string | null, allowIndexing: true, published: false };
    const { seo, hero, identity } = published;
    const imageIds = [seo.imageAssetId, hero.imageAssetId, hero.carouselAssetIds[0] ?? null, hero.fallbackAssetId, identity.logoAssetId]
      .filter((x): x is string => !!x);
    const assets = await siteRepository.findAssetsByIds(branchId, imageIds);
    const byId = new Map(assets.map((x) => [x.id, toPublicAsset(x)]));
    let imagePath: string | null = null;
    for (const id of imageIds) {
      const a = byId.get(id);
      const p = a ? (a.kind === 'VIDEO' ? a.poster?.lg ?? null : a.kind === 'IMAGE' ? a.lg : null) : null;
      if (p) { imagePath = p; break; }
    }
    const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);
    return {
      title: seo.title || identity.displayName || hotelName,
      description: clip(seo.description || hero.subtitle || hero.welcome || '', 170),
      imagePath,
      allowIndexing: seo.allowIndexing,
      published: true,
    };
  },

  /**
   * FASE 04 · booking rules of the PUBLISHED web resolved against the live PMS (null when nothing is
   * published or online booking is off). Used by the public quote/request endpoints.
   */
  async publishedBooking(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    const published = parseConfig(site?.publishedJson);
    if (!published) return null;
    const [catalog, politicas] = await Promise.all([
      catalogService.publicCatalog(branchId, published.catalog), reservationsConfigService.getForBranch(branchId),
    ]);
    const booking = resolveBooking(published.booking, catalog, politicas);
    return booking ? { booking, rules: published.booking, politicas } : null;
  },

  /**
   * FASE 05 · a promotion the PUBLISHED web currently shows (null if it is not visible). Used to tag a
   * web reservation request sent from a promotion (the discount is confirmed by reception).
   */
  async publishedPromotion(branchId: string, promotionId: string) {
    const site = await siteRepository.findSite(branchId);
    const published = parseConfig(site?.publishedJson);
    if (!published || !published.sections.some((s) => s.key === 'promotions' && s.enabled)) return null;
    const { promotions } = await offersService.resolve(branchId, published.offers);
    return promotions.find((p) => p.id === promotionId) ?? null;
  },

  /** FASE 05 · offers of the draft and of the published web (Resumen alerts). */
  async offersStates(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    return { draft: parseConfig(site?.draftJson)?.offers ?? null, published: parseConfig(site?.publishedJson)?.offers ?? null };
  },

  /** FASE 04 · booking rules of the draft and of the published web (Reservas online screen, Resumen). */
  async bookingStates(branchId: string) {
    const site = await siteRepository.findSite(branchId);
    const draft = parseConfig(site?.draftJson);
    const published = parseConfig(site?.publishedJson);
    return { draft: draft?.booking ?? null, published: published?.booking ?? null };
  },

  /** FASE 08 · the PUBLISHED configuration as stored (launch checklist of Resumen). null = never published. */
  async publishedConfig(branchId: string): Promise<SiteConfig | null> {
    const site = await siteRepository.findSite(branchId);
    return parseConfig(site?.publishedJson);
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
