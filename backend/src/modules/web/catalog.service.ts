import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { AppError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { catalogRepository } from './catalog.repository';
import { siteRepository } from './site.repository';
import { bookingSchema, catalogSchema, offersSchema, type BookingConfig, type CatalogConfig, type OffersConfig } from './site.schema';
import { offersService } from './offers.service';
import { offersAssetIds } from './offers.view';
import { BRANCH_QUOTA_BYTES, IMAGE_MAX_BYTES, removeAssetDir, storeImage } from './media.storage';
import { toPublicAsset, type PublicAsset } from './asset.view';
import { isPernoctaRate } from '../reservations/reservation-pricing';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';
import { resolveBooking } from './booking.view';

/**
 * WEB · FASE 03 — Catálogo web. The web config only stores web decisions (published, featured, order,
 * commercial texts, media, visible attributes, chosen rates). Everything else is read LIVE from the PMS.
 *
 * Visibility rule (public page): a category is sold on the web only if it is PUBLISHED in the catalog
 * AND ACTIVE in the PMS. A room additionally needs its category sold, must not be hidden in the catalog
 * and must not be blocked by critical maintenance. Availability comes live from the operation.
 */

// FASE 04: the draft booking rules travel with the catalog so the preview shows the request form too.
// FASE 05: and the draft promotions/services.
export const previewCatalogSchema = z.object({ catalog: catalogSchema, booking: bookingSchema.optional(), offers: offersSchema.optional() });
export const importPhotosSchema = z.object({ roomIds: z.array(z.string().trim().min(1).max(64)).min(1).max(300) });

type PmsTypes = Awaited<ReturnType<typeof catalogRepository.roomTypes>>;
type PmsRooms = Awaited<ReturnType<typeof catalogRepository.rooms>>;
interface Source {
  types: PmsTypes;
  rooms: PmsRooms;
}

export interface CatalogAttribute { id: string; name: string; icon: string | null }
/** `pernocta` = overnight rate (same rule as check-in and Reservas); the rest are by the hour. */
export interface CatalogRate { id: string; label: string; durationMinutes: number; price: number; pernocta: boolean }
export interface ResolvedCategory {
  id: string;
  name: string;
  summary: string;
  description: string;
  capacity: number;
  featured: boolean;
  coverAssetId: string | null;
  galleryAssetIds: string[];
  attributes: CatalogAttribute[];
  rates: CatalogRate[];
  priceFrom: { price: number; label: string } | null;
  roomsTotal: number;
  roomsAvailable: number;
}
export interface ResolvedRoom {
  id: string;
  number: string;
  floor: string | null;
  typeId: string;
  typeName: string;
  name: string;
  description: string;
  capacity: number;
  featured: boolean;
  galleryAssetIds: string[];
  attributes: CatalogAttribute[];
  rates: CatalogRate[];
  available: boolean;
}
export interface ResolvedCatalog {
  configured: boolean;
  categories: ResolvedCategory[];
  rooms: ResolvedRoom[];
}

const isActive = (s: string): boolean => s === 'active';
const byNumber = (a: string, b: string): number => a.localeCompare(b, 'es', { numeric: true });

async function loadSource(branchId: string): Promise<Source> {
  const [types, rooms] = await Promise.all([catalogRepository.roomTypes(branchId), catalogRepository.rooms(branchId)]);
  return { types, rooms };
}

/**
 * Starting point when the catalog was never configured: exactly what the web shows today — every
 * active category published with all its active rates, every room visible.
 */
export function seedCatalog(src: Pick<Source, 'types'>): CatalogConfig {
  return {
    initialized: true,
    types: src.types.filter((t) => isActive(t.status)).map((t) => ({
      roomTypeId: t.id, published: true, featured: false, name: '', summary: '', description: '',
      coverAssetId: null, galleryAssetIds: [], hiddenAttributeIds: [],
      rateIds: t.rates.filter((r) => isActive(r.status)).map((r) => r.id),
    })),
    rooms: [],
  };
}

function typeAttributes(t: PmsTypes[number]): CatalogAttribute[] {
  return t.attributes.map((x) => x.attribute).filter((a) => isActive(a.status)).map((a) => ({ id: a.id, name: a.name, icon: a.icon }));
}

/** Category attributes ± the per-room overrides already defined in the PMS (Panel Operativo). */
function roomAttributes(base: CatalogAttribute[], room: PmsRooms[number]): CatalogAttribute[] {
  const out = new Map(base.map((a) => [a.id, a]));
  for (const o of room.attributeOverrides) {
    if (o.mode === 'REMOVE') out.delete(o.attribute.id);
    else if (o.mode === 'ADD' && isActive(o.attribute.status)) out.set(o.attribute.id, { id: o.attribute.id, name: o.attribute.name, icon: o.attribute.icon });
  }
  return [...out.values()];
}

/** Applies the visibility rule and the web decisions to the live PMS data. */
export function resolveCatalog(config: CatalogConfig, src: Source): ResolvedCatalog {
  const cat = config.initialized ? config : seedCatalog(src);
  const typeById = new Map(src.types.map((t) => [t.id, t]));
  const roomCfg = new Map(cat.rooms.map((r, i) => [r.roomId, { ...r, idx: i }]));

  const categories: (ResolvedCategory & { idx: number })[] = [];
  const rooms: (ResolvedRoom & { catIdx: number; idx: number })[] = [];

  cat.types.forEach((c, catIdx) => {
    const t = typeById.get(c.roomTypeId);
    if (!t || !isActive(t.status) || !c.published) return;
    const hidden = new Set(c.hiddenAttributeIds);
    const baseAttrs = typeAttributes(t);
    const chosen = new Set(c.rateIds);
    const rates: CatalogRate[] = t.rates
      .filter((r) => isActive(r.status) && chosen.has(r.id))
      .map((r) => ({ id: r.id, label: r.label, durationMinutes: r.durationMinutes, price: Number(r.price), pernocta: isPernoctaRate(r) }));
    const cheapest = rates.reduce<CatalogRate | null>((m, r) => (!m || r.price < m.price ? r : m), null);

    const own = src.rooms
      .filter((r) => r.roomTypeId === t.id && !r.blocked && roomCfg.get(r.id)?.published !== false)
      .sort((a, b) => byNumber(a.floor ?? '', b.floor ?? '') || byNumber(a.number, b.number));
    for (const r of own) {
      const rc = roomCfg.get(r.id);
      rooms.push({
        id: r.id, number: r.number, floor: r.floor, typeId: t.id, typeName: c.name || t.name,
        name: rc?.name ?? '', description: rc?.description || c.summary || c.description || t.description || '',
        capacity: t.capacity, featured: rc?.featured ?? false, galleryAssetIds: rc?.galleryAssetIds ?? [],
        attributes: roomAttributes(baseAttrs, r).filter((a) => !hidden.has(a.id)),
        rates, available: r.status === 'FREE',
        catIdx, idx: rc?.idx ?? Number.MAX_SAFE_INTEGER,
      });
    }
    categories.push({
      id: t.id, name: c.name || t.name, summary: c.summary, description: c.description || t.description || '',
      capacity: t.capacity, featured: c.featured, coverAssetId: c.coverAssetId, galleryAssetIds: c.galleryAssetIds,
      attributes: baseAttrs.filter((a) => !hidden.has(a.id)), rates,
      priceFrom: cheapest ? { price: cheapest.price, label: cheapest.label } : null,
      roomsTotal: own.length, roomsAvailable: own.filter((r) => r.status === 'FREE').length,
      idx: catIdx,
    });
  });

  // Featured first; otherwise the order chosen in the catalog (rooms without an explicit position go
  // after, grouped by category).
  categories.sort((a, b) => Number(b.featured) - Number(a.featured) || a.idx - b.idx);
  rooms.sort((a, b) => Number(b.featured) - Number(a.featured) || a.idx - b.idx || a.catIdx - b.catIdx);
  return {
    configured: config.initialized,
    categories: categories.map(({ idx: _i, ...c }) => c),
    rooms: rooms.map(({ catIdx: _c, idx: _i, ...r }) => r),
  };
}

/** Library files referenced by a resolved catalog. */
export function resolvedAssetIds(c: ResolvedCatalog): string[] {
  const ids = new Set<string>();
  for (const k of c.categories) {
    if (k.coverAssetId) ids.add(k.coverAssetId);
    k.galleryAssetIds.forEach((id) => ids.add(id));
  }
  for (const r of c.rooms) r.galleryAssetIds.forEach((id) => ids.add(id));
  return [...ids];
}

async function assetsMap(branchId: string, ids: string[]): Promise<Record<string, PublicAsset>> {
  const rows = await siteRepository.findAssetsByIds(branchId, ids);
  return Object.fromEntries(rows.map((a) => [a.id, toPublicAsset(a)]));
}

const DATA_URL = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i;
const importName = (roomId: string): string => `pms-habitacion-${roomId}`;

export const catalogService = {
  /** PMS data the catalog editor needs + the starting proposal. */
  async source(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [src, withPhoto, branch] = await Promise.all([
      loadSource(branchId), catalogRepository.roomIdsWithPhoto(branchId), siteRepository.findBranch(branchId),
    ]);
    const typeById = new Map(src.types.map((t) => [t.id, t]));
    return {
      currency: branch?.currency ?? 'PEN',
      types: src.types.map((t) => ({
        id: t.id, name: t.name, description: t.description, capacity: t.capacity, status: t.status,
        attributes: t.attributes.map((x) => x.attribute),
        rates: t.rates.map((r) => ({ ...r, price: Number(r.price) })),
        roomsCount: src.rooms.filter((r) => r.roomTypeId === t.id).length,
      })),
      rooms: [...src.rooms]
        .sort((a, b) => byNumber(a.floor ?? '', b.floor ?? '') || byNumber(a.number, b.number))
        .map((r) => {
          const t = typeById.get(r.roomTypeId);
          return {
            id: r.id, number: r.number, floor: r.floor, typeId: r.roomTypeId, status: r.status, blocked: r.blocked,
            hasPmsPhoto: withPhoto.has(r.id),
            attributes: t ? roomAttributes(typeAttributes(t), r) : [],
          };
        }),
      seed: seedCatalog(src),
    };
  },

  /** Resolves a DRAFT catalog for the preview (same rule as the public page). */
  async preview(scope: RequestScope, catalog: CatalogConfig, booking?: BookingConfig, offers?: OffersConfig) {
    const branchId = requireActiveBranch(scope);
    const [src, politicas, resolvedOffers] = await Promise.all([
      loadSource(branchId), reservationsConfigService.getForBranch(branchId),
      offers ? offersService.resolve(branchId, offers) : Promise.resolve(null),
    ]);
    const resolved = resolveCatalog(catalog, src);
    const offerIds = resolvedOffers ? offersAssetIds(resolvedOffers.promotions, resolvedOffers.services) : [];
    return {
      catalog: resolved,
      assets: await assetsMap(branchId, [...new Set([...resolvedAssetIds(resolved), ...offerIds])]),
      booking: booking ? resolveBooking(booking, resolved, politicas) : null,
      promotions: resolvedOffers?.promotions ?? null,
      services: resolvedOffers?.services ?? null,
    };
  },

  /** Public page: resolution of the PUBLISHED catalog. */
  async publicCatalog(branchId: string, catalog: CatalogConfig): Promise<ResolvedCatalog> {
    return resolveCatalog(catalog, await loadSource(branchId));
  },

  /**
   * Copies the photo already loaded in the PMS for each room into the library (optimized WebP), so it
   * can be used in the catalog without uploading it again. The room itself is not modified. A photo
   * imported before is reused instead of duplicated.
   */
  async importRoomPhotos(scope: RequestScope, roomIds: string[]) {
    const branchId = requireActiveBranch(scope);
    const rooms = await catalogRepository.roomPhotos(branchId, roomIds);
    const previous = await catalogRepository.importedRoomPhotos(branchId, rooms.map((r) => importName(r.id)));
    const prevByName = new Map(previous.map((a) => [a.originalName, a]));
    let used = await siteRepository.usedBytes(branchId);
    const imported: { roomId: string; asset: ReturnType<typeof toPublicAsset>; reused: boolean }[] = [];
    const skipped: { roomId: string; number: string | null; reason: string }[] = [];
    for (const id of roomIds) {
      const room = rooms.find((r) => r.id === id);
      if (!room) { skipped.push({ roomId: id, number: null, reason: 'La habitación no pertenece a esta sucursal' }); continue; }
      const prev = prevByName.get(importName(room.id));
      if (prev) { imported.push({ roomId: room.id, asset: toPublicAsset(prev), reused: true }); continue; }
      const m = room.imageUrl ? DATA_URL.exec(room.imageUrl) : null;
      if (!m) {
        skipped.push({ roomId: room.id, number: room.number, reason: room.imageUrl ? 'La foto del PMS no es una imagen compatible' : 'No tiene foto en el PMS' });
        continue;
      }
      const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
      if (buf.length > IMAGE_MAX_BYTES) { skipped.push({ roomId: room.id, number: room.number, reason: 'La foto supera 10 MB' }); continue; }
      if (used + buf.length > BRANCH_QUOTA_BYTES) {
        throw new AppError('MEDIA_QUOTA', 'La biblioteca de esta sucursal alcanzó su espacio máximo (3 GB). Elimine archivos sin uso antes de importar.', 409);
      }
      const assetId = randomUUID();
      try {
        const img = await storeImage(branchId, assetId, buf, 1);
        const row = await siteRepository.createAsset({
          id: assetId, branchId, kind: 'IMAGE', folder: 'HABITACIONES', name: `Habitación ${room.number}`,
          originalName: importName(room.id), originalMime: `image/${m[1].toLowerCase().replace('jpg', 'jpeg')}`,
          originalSizeBytes: buf.length, mimeType: 'image/webp', sizeBytes: img.bytes, width: img.width, height: img.height,
          durationSec: null, version: 1, variantsJson: JSON.stringify(img.files), uploadedById: scope.userId,
        });
        used += img.bytes;
        imported.push({ roomId: room.id, asset: toPublicAsset(row), reused: false });
      } catch {
        await removeAssetDir(branchId, assetId).catch(() => undefined);
        skipped.push({ roomId: room.id, number: room.number, reason: 'La foto del PMS no se pudo procesar' });
      }
    }
    const created = imported.filter((i) => !i.reused).length;
    if (created) {
      void recordActivity(scope, {
        activity: 'WEB_MEDIA_UPLOADED', area: 'WEB', reference: 'Fotos del PMS',
        detail: `Importó ${created} foto(s) de habitaciones del PMS a la biblioteca web`,
      });
    }
    return { imported, skipped };
  },
};
