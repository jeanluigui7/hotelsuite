import type { offersRepository } from './offers.repository';
import type { OffersConfig } from './site.schema';

/**
 * WEB · FASE 05 — «Promociones y servicios». Pure functions: web decisions + live PMS data → what the
 * public page shows. Nothing here reads the database.
 *
 * Promotions: shown only if the web publishes them AND, in the engine, they are ACTIVE, have the
 * Landing Page channel, are within their dates and have not reached their usage limit. Club-only
 * promotions (audience = levels) and points benefits stay hidden until the Club is launched. The
 * discount is never applied by the web: reception confirms it.
 *
 * Services: catalog services (tipo SERVICIO, active at every level), room attributes (active) and
 * informative services typed in the web. Penalties never appear.
 */

export type PromoRow = Awaited<ReturnType<typeof offersRepository.promotions>>[number];
export type PromoNames = Awaited<ReturnType<typeof offersRepository.names>>;
export type ConceptRow = Awaited<ReturnType<typeof offersRepository.serviceConcepts>>[number];
export type AttributeRow = Awaited<ReturnType<typeof offersRepository.attributes>>[number];

export interface PublicPromotion {
  id: string;
  name: string;
  description: string;
  startsAt: Date | null;
  endsAt: Date | null;
  imageAssetId: string | null;
  featured: boolean;
  benefits: string[];
  conditions: string[];
  schedule: string | null;
  code: string | null;
  cta: 'NONE' | 'BOOKING' | 'WHATSAPP';
  roomTypeId: string | null;
}

export interface PublicServiceItem {
  id: string;
  name: string;
  description: string;
  icon: string;
  imageAssetId: string | null;
  price: number | null;
  unit: string | null;
  featured: boolean;
}
export interface PublicServices { groups: { name: string; items: PublicServiceItem[] }[] }

const DAY = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const UNIT: Record<string, string> = { UNIDAD: 'unidad', SERVICIO: 'servicio', KILOGRAMO: 'kg' };
const POINTS = new Set(['EXTRA_POINTS', 'POINTS_MULTIPLIER']);

function parse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    const v: unknown = JSON.parse(json);
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export const moneyLabel = (currency: string, n: number): string =>
  `${currency === 'PEN' ? 'S/' : currency === 'USD' ? 'US$' : currency} ${n.toFixed(2)}`;
/** The promotion has the Landing Page channel in the engine. */
export function hasLanding(channelsJson: string | null): boolean {
  const v = parse<unknown>(channelsJson, []);
  return Array.isArray(v) && v.some((c) => String(c).toUpperCase() === 'LANDING');
}

const limaDay = (d: Date): string => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
const ddmm = (iso: string): string => iso.slice(8, 10) + '/' + iso.slice(5, 7);

interface Benefit { type: string; value?: number | null; productId?: string | null; serviceConceptId?: string | null; description?: string | null }
interface Conditions {
  reservationOnly?: boolean; advance?: { value: number; unit: 'HOURS' | 'DAYS' } | null;
  minDeposit?: { value: number; unit: 'PERCENT' | 'AMOUNT' } | null; fullPrepayment?: boolean; minRooms?: number | null;
  minStay?: { value: number; unit: 'NIGHTS' | 'HOURS' } | null; minAmount?: number | null; roomTypeIds?: string[];
}
interface Schedule { days?: number[]; from?: string | null; to?: string | null }

export interface PromotionFacts {
  landing: boolean;
  /** In the engine: ACTIVE, within dates and with uses left (the channel is checked apart). */
  live: boolean;
  phase: string;
  pointsOnly: boolean;
  clubOnly: boolean;
  benefits: string[];
  conditions: string[];
  schedule: string | null;
}

const STATUS_LABEL: Record<string, string> = { DRAFT: 'Borrador', ACTIVE: 'Activa', PAUSED: 'Pausada', ENDED: 'Finalizada' };

/** What the web can say about one promotion of the engine (texts in Spanish for the client). */
export function promotionFacts(p: PromoRow, names: PromoNames, currency: string, now: Date): PromotionFacts {
  const landing = hasLanding(p.channelsJson);
  const exhausted = p.usageLimitTotal !== null && p.usageCount >= p.usageLimitTotal;
  const phase = p.status !== 'ACTIVE' ? STATUS_LABEL[p.status] ?? p.status
    : p.startsAt && p.startsAt > now ? 'Programada'
      : p.endsAt && p.endsAt < now ? 'Vencida'
        : exhausted ? 'Límite de usos alcanzado' : 'En curso';

  const raw = parse<Benefit[]>(p.benefitsJson, []);
  const list = Array.isArray(raw) ? raw : [];
  const benefits: string[] = [];
  for (const b of list) {
    const v = Number(b.value ?? 0);
    switch (b.type) {
      case 'PERCENT_DISCOUNT': benefits.push(`${v} % de descuento`); break;
      case 'FIXED_DISCOUNT': benefits.push(`${moneyLabel(currency, v)} de descuento`); break;
      case 'EXTRA_TIME': benefits.push(v % 60 === 0 ? `${v / 60} hora(s) adicional(es)` : `${v} minutos adicionales`); break;
      case 'FREE_PRODUCT': {
        const what = (b.serviceConceptId && names.concepts.get(b.serviceConceptId)) || (b.productId && names.products.get(b.productId)) || '';
        benefits.push(what ? `Cortesía: ${what}` : 'Cortesía incluida');
        break;
      }
      case 'OTHER': if (b.description?.trim()) benefits.push(b.description.trim()); break;
      default: break; // points benefits: hidden until the Club is launched
    }
  }
  const pointsOnly = list.length > 0 && list.every((b) => POINTS.has(b.type));

  const c = parse<Conditions>(p.conditionsJson, {});
  const conditions: string[] = [];
  if (p.audience === 'NEW') conditions.push('Solo para clientes nuevos');
  if (p.audience === 'RECURRENT') conditions.push('Para clientes que ya nos visitaron');
  if (c.reservationOnly) conditions.push('Solo con reserva anticipada');
  if (c.advance) conditions.push(`Reservando con ${c.advance.value} ${c.advance.unit === 'DAYS' ? 'día(s)' : 'hora(s)'} de anticipación`);
  if (c.minStay) conditions.push(`Estadía mínima de ${c.minStay.value} ${c.minStay.unit === 'NIGHTS' ? 'noche(s)' : 'hora(s)'}`);
  if (c.minRooms && c.minRooms > 1) conditions.push(`Desde ${c.minRooms} habitaciones`);
  if (c.minAmount) conditions.push(`Consumo mínimo de ${moneyLabel(currency, c.minAmount)}`);
  if (c.fullPrepayment) conditions.push('Pago total por adelantado');
  else if (c.minDeposit) conditions.push(`Adelanto mínimo de ${c.minDeposit.unit === 'PERCENT' ? `${c.minDeposit.value} %` : moneyLabel(currency, c.minDeposit.value)}`);
  const typeNames = (c.roomTypeIds ?? []).map((id) => names.types.find((t) => t.id === id)?.name).filter((n): n is string => !!n);
  if (typeNames.length) conditions.push(`Válida en: ${typeNames.join(', ')}`);
  const excluded = parse<string[]>(p.excludedDatesJson, []).filter((d) => typeof d === 'string' && d >= limaDay(now)).sort();
  if (excluded.length) conditions.push(`No aplica el ${excluded.slice(0, 4).map(ddmm).join(', ')}${excluded.length > 4 ? ' y otras fechas' : ''}`);

  const s = parse<Schedule>(p.scheduleJson, {});
  const days = (s.days ?? []).filter((d) => d >= 0 && d <= 6);
  const dayText = days.length && days.length < 7 ? [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY[d]).join(', ') : '';
  const hours = s.from && s.to ? `${s.from} a ${s.to}` : '';
  const schedule = dayText || hours ? [dayText, hours].filter(Boolean).join(' · ') : null;

  return {
    landing, live: phase === 'En curso', phase, pointsOnly, clubOnly: p.audience === 'TIERS',
    benefits, conditions, schedule,
  };
}

/** Why a promotion the web wants to publish is not visible now ('' = it is visible). */
export function hiddenReason(f: PromotionFacts): string {
  if (!f.landing) return 'No tiene el canal Landing Page en el motor de promociones';
  if (!f.live) return `En el motor: ${f.phase}`;
  if (f.clubOnly) return 'Es exclusiva para niveles del Club (no se publica hasta lanzar el Club)';
  if (f.pointsOnly) return 'Solo tiene beneficios de puntos del Club (no se publica hasta lanzar el Club)';
  return '';
}

// ── Starting proposal (= what the web shows today) ──────────────────────────────────────────────

const norm = (s: string): string => s.trim().toLowerCase();
const conceptActive = (c: ConceptRow): boolean => c.status === 'active' && c.group.status === 'active' && c.group.category.status === 'active';
const sortConcepts = (a: ConceptRow, b: ConceptRow): number =>
  a.group.category.sortOrder - b.group.category.sortOrder || a.group.category.name.localeCompare(b.group.category.name, 'es')
  || a.group.sortOrder - b.group.sortOrder || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'es');

export function seedOffers(promos: PromoRow[], concepts: ConceptRow[], attributes: AttributeRow[], now: Date): OffersConfig {
  const seen = new Set<string>();
  const attrItems = attributes.filter((a) => a.status === 'active' && a.roomTypes.length).map((a) => {
    seen.add(norm(a.name));
    return serviceItem('ATTRIBUTE', a.id, true);
  });
  const conceptItems = [...concepts].filter(conceptActive).sort(sortConcepts).map((c) => {
    const dup = seen.has(norm(c.name));
    seen.add(norm(c.name));
    return serviceItem('CONCEPT', c.id, !dup);
  });
  return {
    promotions: {
      initialized: true,
      items: promos
        .filter((p) => hasLanding(p.channelsJson))
        .map((p) => ({
          promotionId: p.id,
          // today the web shows every ACTIVE Landing promotion that has not ended
          published: p.status === 'ACTIVE' && (!p.endsAt || p.endsAt >= now),
          featured: false, title: '', text: '', imageAssetId: null, cta: 'NONE' as const, roomTypeId: null })),
    },
    services: { initialized: true, items: [...attrItems, ...conceptItems] },
  };
}

function serviceItem(source: 'CONCEPT' | 'ATTRIBUTE', refId: string, visible: boolean): OffersConfig['services']['items'][number] {
  return {
    id: `${source === 'CONCEPT' ? 'C' : 'A'}:${refId}`, source, refId, visible, featured: false,
    name: '', description: '', icon: '', imageAssetId: null, showPrice: false, group: '',
  };
}

// ── Resolution (public page and preview) ────────────────────────────────────────────────────────

/**
 * Promotions shown on the web. Not configured → exactly today's behavior (every ACTIVE Landing
 * promotion within its dates, name + description + end date only).
 */
export function resolvePromotions(cfg: OffersConfig['promotions'], promos: PromoRow[], names: PromoNames, currency: string, now: Date): PublicPromotion[] {
  const base = (p: PromoRow): PublicPromotion => ({
    id: p.id, name: p.name, description: p.description ?? '', startsAt: p.startsAt, endsAt: p.endsAt, imageAssetId: null,
    featured: false, benefits: [], conditions: [], schedule: null, code: null, cta: 'NONE', roomTypeId: null,
  });
  if (!cfg.initialized) {
    return promos
      .filter((p) => p.status === 'ACTIVE' && (!p.startsAt || p.startsAt <= now) && (!p.endsAt || p.endsAt >= now))
      .filter((p) => hasLanding(p.channelsJson))
      .map(base);
  }
  const byId = new Map(promos.map((p) => [p.id, p]));
  const activeTypes = new Set(names.types.filter((t) => t.status === 'active').map((t) => t.id));
  const out: (PublicPromotion & { idx: number })[] = [];
  cfg.items.forEach((item, idx) => {
    const p = byId.get(item.promotionId);
    if (!item.published || !p) return;
    const f = promotionFacts(p, names, currency, now);
    if (hiddenReason(f)) return;
    out.push({
      ...base(p),
      name: item.title || p.name,
      description: item.text || p.description || '',
      imageAssetId: item.imageAssetId,
      featured: item.featured,
      benefits: f.benefits,
      conditions: f.conditions,
      schedule: f.schedule,
      code: p.code,
      cta: item.cta,
      roomTypeId: item.cta === 'BOOKING' && item.roomTypeId && activeTypes.has(item.roomTypeId) ? item.roomTypeId : null,
      idx,
    });
  });
  out.sort((a, b) => Number(b.featured) - Number(a.featured) || a.idx - b.idx);
  return out.map(({ idx: _i, ...p }) => p);
}

/** Services shown on the web, grouped. Not configured → null (the page keeps today's list). */
export function resolveServices(cfg: OffersConfig['services'], concepts: ConceptRow[], attributes: AttributeRow[]): PublicServices | null {
  if (!cfg.initialized) return null;
  const conceptById = new Map(concepts.map((c) => [c.id, c]));
  const attrById = new Map(attributes.map((a) => [a.id, a]));
  const groups = new Map<string, PublicServiceItem[]>();
  const push = (group: string, item: PublicServiceItem): void => {
    const list = groups.get(group) ?? [];
    list.push(item);
    groups.set(group, list);
  };
  for (const s of cfg.items) {
    if (!s.visible) continue;
    if (s.source === 'CONCEPT') {
      const c = s.refId ? conceptById.get(s.refId) : undefined;
      if (!c || !conceptActive(c)) continue;
      const price = Number(c.price);
      push(s.group || c.group.category.name, {
        id: s.id, name: s.name || c.name, description: s.description || c.description || '', icon: s.icon || 'pi pi-check-circle',
        imageAssetId: s.imageAssetId, price: s.showPrice && price > 0 ? price : null, unit: s.showPrice && price > 0 ? UNIT[c.unit] ?? null : null,
        featured: s.featured,
      });
    } else if (s.source === 'ATTRIBUTE') {
      const a = s.refId ? attrById.get(s.refId) : undefined;
      if (!a || a.status !== 'active') continue;
      push(s.group || 'Comodidades', {
        id: s.id, name: s.name || a.name, description: s.description, icon: s.icon || a.icon || 'pi pi-check-circle',
        imageAssetId: s.imageAssetId, price: null, unit: null, featured: s.featured,
      });
    } else {
      push(s.group || 'Servicios', {
        id: s.id, name: s.name, description: s.description, icon: s.icon || 'pi pi-check-circle',
        imageAssetId: s.imageAssetId, price: null, unit: null, featured: s.featured,
      });
    }
  }
  return {
    groups: [...groups.entries()].map(([name, items]) => ({
      name,
      items: [...items].sort((a, b) => Number(b.featured) - Number(a.featured)),
    })),
  };
}

/** Library files referenced by resolved promotions/services. */
export function offersAssetIds(promotions: PublicPromotion[], services: PublicServices | null): string[] {
  const ids = new Set<string>();
  promotions.forEach((p) => p.imageAssetId && ids.add(p.imageAssetId));
  services?.groups.forEach((g) => g.items.forEach((i) => i.imageAssetId && ids.add(i.imageAssetId)));
  return [...ids];
}
