import { z } from 'zod';

/**
 * WEB Y RESERVAS ONLINE · FASE 02 — shape of the public web configuration (draft and published copies).
 * Dynamic content (rooms, services, promotions, availability, contact data, social links) is NOT stored
 * here: it is read from its own module at render time. This config only holds presentation and texts.
 */

export const SECTION_KEYS = [
  'hero', 'about', 'rooms', 'availability', 'experiences', 'services', 'promotions',
  'club', 'testimonials', 'location', 'contact', 'social', 'footer',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_LABELS: Record<SectionKey, string> = {
  hero: 'Portada', about: 'Nosotros', rooms: 'Habitaciones', availability: 'Disponibilidad',
  experiences: 'Experiencias', services: 'Servicios', promotions: 'Promociones', club: 'Club RIZZOS',
  testimonials: 'Testimonios', location: 'Ubicación', contact: 'Contacto', social: 'Redes sociales',
  footer: 'Pie de página',
};

/** Curated Google Fonts families (the public page already loads Google Fonts). */
export const FONT_FAMILIES = [
  'Playfair Display', 'Cormorant Garamond', 'Fraunces', 'DM Serif Display', 'Marcellus', 'Libre Baskerville',
  'Poppins', 'Montserrat', 'Inter', 'Manrope', 'Lato', 'Nunito Sans', 'Jost', 'Source Sans 3',
] as const;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color inválido (use #RRGGBB)');
const assetId = z.string().uuid();
const optAsset = assetId.nullable().default(null);
const text = (max: number) => z.string().trim().max(max).default('');
/** Internal anchor/path or http(s) URL — never javascript:/data: schemes. */
const safeUrl = z.string().trim().max(500).refine((v) => v === '' || /^(https?:\/\/|\/|#)/i.test(v), 'Enlace inválido (use https://… o una ruta interna)');

const linkTarget = z.object({
  type: z.enum(['SECTION', 'URL', 'WHATSAPP']),
  value: z.string().trim().max(500).default(''),
}).superRefine((t, ctx) => {
  if (t.type === 'SECTION' && !(SECTION_KEYS as readonly string[]).includes(t.value)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Sección de destino inválida', path: ['value'] });
  }
  if (t.type === 'URL' && !safeUrl.safeParse(t.value).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enlace inválido (use https://… o una ruta interna)', path: ['value'] });
  }
});

const identitySchema = z.object({
  displayName: text(80), // '' = nombre comercial de Configuraciones › Hotel
  logoMode: z.enum(['HOTEL', 'ASSET', 'NONE']).default('HOTEL'),
  logoAssetId: optAsset,
  faviconAssetId: optAsset,
  colors: z.object({
    primary: hex, secondary: hex, background: hex, surface: hex, text: hex, button: hex, buttonText: hex,
  }),
  fonts: z.object({ heading: z.enum(FONT_FAMILIES), body: z.enum(FONT_FAMILIES) }),
  appearance: z.enum(['ELEGANTE', 'MODERNO', 'MINIMAL']).default('ELEGANTE'),
  radius: z.enum(['RECTO', 'SUAVE', 'REDONDEADO']).default('SUAVE'),
  buttonShape: z.enum(['PILL', 'REDONDEADO', 'RECTO']).default('PILL'),
});

const heroSchema = z.object({
  mediaType: z.enum(['NONE', 'IMAGE', 'VIDEO', 'CAROUSEL']).default('NONE'),
  imageAssetId: optAsset,
  videoAssetId: optAsset,
  fallbackAssetId: optAsset, // imagen alternativa cuando el video no puede reproducirse
  carouselAssetIds: z.array(assetId).max(8).default([]),
  carouselIntervalSec: z.number().int().min(3).max(15).default(6),
  overlay: z.number().int().min(0).max(85).default(45), // oscurecido sobre la imagen/video (%)
  title: text(120),
  subtitle: text(200),
  welcome: text(1000), // texto de bienvenida (migrado de la Landing anterior)
  ctaEnabled: z.boolean().default(true),
  ctaLabel: text(40),
  ctaTarget: linkTarget.default({ type: 'SECTION', value: 'rooms' }),
});

const itemSchema = z.object({
  id: z.string().trim().min(1).max(40),
  title: text(120),
  text: text(1000),
  assetId: optAsset,
  author: text(80), // testimonios: autor real
  source: text(80), // testimonios: dónde se obtuvo (Google, Booking, libro de reclamaciones…)
  date: text(20),
  rating: z.number().int().min(1).max(5).nullable().default(null),
});

const sectionSchema = z.object({
  key: z.enum(SECTION_KEYS),
  enabled: z.boolean(),
  eyebrow: text(60),
  title: text(120),
  subtitle: text(300),
  description: text(2000),
  mediaAssetIds: z.array(assetId).max(12).default([]),
  items: z.array(itemSchema).max(20).default([]),
  embedInHero: z.boolean().default(false), // disponibilidad: buscador dentro de la portada
  showMap: z.boolean().default(true), // ubicación: mapa embebido
  roomsMode: z.enum(['CATEGORIES', 'ROOMS', 'BOTH']).default('CATEGORIES'), // habitaciones: cómo se muestra el catálogo
});

const navItemSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1, 'Cada opción del menú necesita un nombre').max(40),
  visible: z.boolean(),
  type: z.enum(['SECTION', 'URL']),
  target: z.string().trim().max(500),
  newTab: z.boolean().default(false),
}).superRefine((n, ctx) => {
  if (n.type === 'SECTION' && !(SECTION_KEYS as readonly string[]).includes(n.target)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Destino inválido en «${n.label}»`, path: ['target'] });
  }
  if (n.type === 'URL' && (!n.target || !safeUrl.safeParse(n.target).success)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Enlace inválido en «${n.label}»`, path: ['target'] });
  }
});

const navigationSchema = z.object({
  items: z.array(navItemSchema).max(12).default([]),
  whatsapp: z.object({
    enabled: z.boolean().default(true),
    message: text(300),
    position: z.enum(['RIGHT', 'LEFT']).default('RIGHT'),
  }),
  social: z.object({ inHeader: z.boolean().default(false), inFooter: z.boolean().default(true) }),
  // FASE 03: background music. It NEVER starts by itself: the visitor has to press the button.
  music: z.object({
    enabled: z.boolean().default(false),
    assetId: optAsset,
    label: text(40),
    position: z.enum(['LEFT', 'RIGHT']).default('LEFT'),
    volume: z.number().int().min(5).max(100).default(50),
    loop: z.boolean().default(true),
  }).default({}),
});

// ── FASE 03 · Catálogo web ──────────────────────────────────────────────────────────────────────
// Only web decisions are stored here. Names, capacity, attributes, rates and prices are read LIVE from
// the PMS (Tipos de habitación, Tarifas, Atributos, Panel Operativo) and never copied.
// PMS ids are plain strings: most are UUIDs, but some branches were seeded with readable ids (rz-rt-doble).
const pmsId = z.string().trim().min(1).max(64);

const catalogTypeSchema = z.object({
  roomTypeId: pmsId,
  published: z.boolean().default(false),
  featured: z.boolean().default(false),
  name: text(80), // '' = nombre de la categoría en el PMS
  summary: text(300),
  description: text(3000), // '' = descripción del PMS
  coverAssetId: optAsset,
  galleryAssetIds: z.array(assetId).max(24).default([]), // fotos y videos
  hiddenAttributeIds: z.array(pmsId).max(200).default([]),
  rateIds: z.array(pmsId).max(40).default([]), // tarifas del PMS elegidas para la web
});

const catalogRoomSchema = z.object({
  roomId: pmsId,
  published: z.boolean().default(true), // hereda la publicación de su categoría; false = oculta
  featured: z.boolean().default(false),
  name: text(80),
  description: text(2000),
  galleryAssetIds: z.array(assetId).max(12).default([]),
});

export const catalogSchema = z.object({
  // false = catálogo sin configurar → la web muestra lo de siempre (todo lo activo del PMS).
  initialized: z.boolean().default(false),
  types: z.array(catalogTypeSchema).max(200).default([]), // orden = orden de aparición
  rooms: z.array(catalogRoomSchema).max(1000).default([]), // orden = orden de aparición
}).superRefine((c, ctx) => {
  if (new Set(c.types.map((t) => t.roomTypeId)).size !== c.types.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Categoría repetida en el catálogo' });
  if (new Set(c.rooms.map((r) => r.roomId)).size !== c.rooms.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Habitación repetida en el catálogo' });
});
export type CatalogConfig = z.infer<typeof catalogSchema>;
export const EMPTY_CATALOG: CatalogConfig = { initialized: false, types: [], rooms: [] };

// ── FASE 04 · Reservas online ───────────────────────────────────────────────────────────────────
// Rules for requesting a reservation from the web. A web request always enters the existing Reservas
// module as a TENTATIVE reservation (origin WEB, no room assigned); reception confirms it. No online
// payments. Commercial rules (advances, conditions, tolerance) are read from Políticas de reservas.
const bookingTypeSchema = z.object({
  roomTypeId: pmsId,
  rateIds: z.array(pmsId).max(40).default([]), // rates bookable online (subset of the ones published in the catalog)
});

const fieldRule = z.enum(['HIDDEN', 'OPTIONAL', 'REQUIRED']);

export const bookingSchema = z.object({
  enabled: z.boolean().default(false),
  // WHATSAPP = today's behavior (the web only sends a WhatsApp message); REQUEST = reservation request form.
  mode: z.enum(['WHATSAPP', 'REQUEST']).default('WHATSAPP'),
  types: z.array(bookingTypeSchema).max(200).default([]), // categories bookable online
  allowNights: z.boolean().default(true),
  allowHours: z.boolean().default(false),
  minAdvanceHours: z.number().int().min(0).max(720).default(2),
  maxAdvanceDays: z.number().int().min(1).max(730).default(90),
  minNights: z.number().int().min(1).max(60).default(1),
  maxNights: z.number().int().min(1).max(60).default(14),
  maxRooms: z.number().int().min(1).max(5).default(2),
  documentField: fieldRule.default('OPTIONAL'),
  emailField: fieldRule.default('OPTIONAL'),
  allowParking: z.boolean().default(false),
  requireTerms: z.boolean().default(true),
  successMessage: text(600),
  responseTime: text(120),
  perPhonePerDay: z.number().int().min(1).max(20).default(3),
  perIpPerHour: z.number().int().min(1).max(50).default(5),
}).superRefine((b, ctx) => {
  if (b.minNights > b.maxNights) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Las noches mínimas no pueden superar a las máximas', path: ['minNights'] });
  if (new Set(b.types.map((t) => t.roomTypeId)).size !== b.types.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Categoría repetida en reservas online' });
  if (b.enabled && b.mode === 'REQUEST' && !b.allowNights && !b.allowHours) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Reservas online: permite al menos una modalidad (por noches o por horas)', path: ['allowNights'] });
  }
});
export type BookingConfig = z.infer<typeof bookingSchema>;
export const DEFAULT_BOOKING: BookingConfig = bookingSchema.parse({});

// ── FASE 05 · Promociones y servicios ───────────────────────────────────────────────────────────
// Only web decisions. Promotions are defined (and edited) in the single promotions engine
// (Fidelización › Promociones); services come from Servicios/Penalidades (tipo SERVICIO) and the room
// attributes, plus informative services that do not exist in the PMS. Live PMS state always wins:
// a promotion is shown only if it is ACTIVE, has the Landing Page channel and is within its dates.
const offerPromotionSchema = z.object({
  promotionId: pmsId,
  published: z.boolean().default(false),
  featured: z.boolean().default(false),
  title: text(120), // '' = nombre de la promoción en el motor
  text: text(600), // '' = descripción de la promoción en el motor
  imageAssetId: optAsset,
  cta: z.enum(['NONE', 'BOOKING', 'WHATSAPP']).default('NONE'),
  roomTypeId: pmsId.nullable().default(null), // categoría preseleccionada al solicitar reserva
});

const iconClass = z.string().trim().max(40).refine((v) => v === '' || /^pi pi-[a-z0-9-]+$/.test(v), 'Ícono inválido').default('');

const offerServiceSchema = z.object({
  id: z.string().trim().min(1).max(80),
  source: z.enum(['CONCEPT', 'ATTRIBUTE', 'CUSTOM']), // servicio del PMS · comodidad (atributo) · informativo
  refId: pmsId.nullable().default(null),
  visible: z.boolean().default(true),
  featured: z.boolean().default(false),
  name: text(80), // '' = nombre en el PMS (obligatorio en los informativos)
  description: text(400),
  icon: iconClass,
  imageAssetId: optAsset,
  showPrice: z.boolean().default(false), // precio de referencia del PMS (solo servicios del catálogo)
  group: text(60), // '' = categoría del PMS / «Comodidades» / «Servicios»
});

export const offersSchema = z.object({
  // initialized=false → la web muestra lo de siempre (todas las promociones Landing vigentes / todos los servicios).
  promotions: z.object({
    initialized: z.boolean().default(false),
    items: z.array(offerPromotionSchema).max(100).default([]),
  }).default({}),
  services: z.object({
    initialized: z.boolean().default(false),
    items: z.array(offerServiceSchema).max(300).default([]),
  }).default({}),
}).superRefine((o, ctx) => {
  if (new Set(o.promotions.items.map((p) => p.promotionId)).size !== o.promotions.items.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Promoción repetida en la web' });
  }
  if (new Set(o.services.items.map((s) => s.id)).size !== o.services.items.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Servicio repetido en la web' });
  }
  const refs = o.services.items.filter((s) => s.source !== 'CUSTOM').map((s) => `${s.source}:${s.refId}`);
  if (new Set(refs).size !== refs.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Servicio del PMS repetido en la web' });
  o.services.items.forEach((s, i) => {
    if (s.source === 'CUSTOM' && !s.name) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cada servicio informativo necesita un nombre', path: ['services', 'items', i, 'name'] });
    if (s.source !== 'CUSTOM' && !s.refId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Servicio del PMS sin referencia', path: ['services', 'items', i, 'refId'] });
    if (s.source === 'CUSTOM' && s.showPrice) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Los servicios informativos no muestran precio', path: ['services', 'items', i, 'showPrice'] });
  });
  o.promotions.items.forEach((p, i) => {
    if (p.roomTypeId && p.cta !== 'BOOKING') ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'La categoría preseleccionada solo aplica al botón «Solicitar reserva»', path: ['promotions', 'items', i, 'roomTypeId'] });
  });
});
export type OffersConfig = z.infer<typeof offersSchema>;
export const EMPTY_OFFERS: OffersConfig = offersSchema.parse({});

/** FASE 07 · how the web appears in search engines and when its link is shared (WhatsApp, Facebook). */
const seoSchema = z.object({
  title: text(70), // '' = nombre comercial
  description: text(170), // '' = subtítulo de la portada
  imageAssetId: optAsset, // null = imagen de la portada o logotipo
  allowIndexing: z.boolean().default(true),
});
export type SeoConfig = z.infer<typeof seoSchema>;
export const DEFAULT_SEO: SeoConfig = { title: '', description: '', imageAssetId: null, allowIndexing: true };

export const siteConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  identity: identitySchema,
  hero: heroSchema,
  sections: z.array(sectionSchema).superRefine((list, ctx) => {
    const seen = new Set<string>();
    for (const s of list) {
      if (seen.has(s.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Sección repetida: ${SECTION_LABELS[s.key]}` });
      seen.add(s.key);
    }
    for (const k of SECTION_KEYS) if (!seen.has(k)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Falta la sección ${SECTION_LABELS[k]}` });
  }),
  navigation: navigationSchema,
  catalog: catalogSchema.default(EMPTY_CATALOG),
  booking: bookingSchema.default(DEFAULT_BOOKING),
  offers: offersSchema.default(EMPTY_OFFERS),
  seo: seoSchema.default(DEFAULT_SEO),
});
export type SiteConfig = z.infer<typeof siteConfigSchema>;
export type SectionConfig = SiteConfig['sections'][number];

export const saveDraftSchema = z.object({ config: siteConfigSchema, revision: z.number().int().min(1) });
export const publishSchema = z.object({ revision: z.number().int().min(1), note: z.string().trim().max(300).optional() });

/**
 * Normalizes section order: Portada always first and Pie de página always last (both can still be
 * turned off); the rest keep the order chosen by the user.
 */
export function normalizeConfig(cfg: SiteConfig): SiteConfig {
  const middle = cfg.sections.filter((s) => s.key !== 'hero' && s.key !== 'footer');
  const hero = cfg.sections.find((s) => s.key === 'hero');
  const footer = cfg.sections.find((s) => s.key === 'footer');
  return { ...cfg, sections: [...(hero ? [hero] : []), ...middle, ...(footer ? [footer] : [])] };
}

// ── Asset references (usage tracking, delete and replace) ───────────────────────────────────────

/** Kind of file each slot accepts. MEDIA = image or video (galleries). */
export type SlotKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'MEDIA';
type RefFn = (id: string, where: string, accept: SlotKind) => string | null;

/**
 * Labels of the catalog slots. Callers may pass PMS names so the library shows «Catálogo · Suite»;
 * without them the slot still works (generic label).
 */
export interface CatalogLabels {
  types?: Map<string, string>;
  rooms?: Map<string, string>;
  promotions?: Map<string, string>;
}

/** Visits every asset slot. `fn` returns the id to keep (same or new) or null to remove it. */
export function mapAssetRefs(cfg: SiteConfig, fn: RefFn, labels: CatalogLabels = {}): SiteConfig {
  const one = (id: string | null, where: string, accept: SlotKind = 'IMAGE'): string | null => (id ? fn(id, where, accept) : null);
  const many = (ids: string[], where: string, accept: SlotKind = 'IMAGE'): string[] =>
    ids.map((id) => fn(id, where, accept)).filter((x): x is string => !!x);
  const typeLabel = (t: CatalogConfig['types'][number]): string => t.name || labels.types?.get(t.roomTypeId) || 'categoría';
  const roomLabel = (r: CatalogConfig['rooms'][number]): string => r.name || (labels.rooms?.get(r.roomId) ? `Hab. ${labels.rooms.get(r.roomId)}` : 'habitación');
  return {
    ...cfg,
    identity: {
      ...cfg.identity,
      logoAssetId: one(cfg.identity.logoAssetId, 'Identidad · Logotipo'),
      faviconAssetId: one(cfg.identity.faviconAssetId, 'Identidad · Favicon'),
    },
    hero: {
      ...cfg.hero,
      imageAssetId: one(cfg.hero.imageAssetId, 'Portada · Imagen'),
      videoAssetId: one(cfg.hero.videoAssetId, 'Portada · Video', 'VIDEO'),
      fallbackAssetId: one(cfg.hero.fallbackAssetId, 'Portada · Imagen alternativa'),
      carouselAssetIds: many(cfg.hero.carouselAssetIds, 'Portada · Carrusel'),
    },
    sections: cfg.sections.map((s) => ({
      ...s,
      mediaAssetIds: many(s.mediaAssetIds, `Sección ${SECTION_LABELS[s.key]}`),
      items: s.items.map((it) => ({
        ...it,
        assetId: one(it.assetId, `Sección ${SECTION_LABELS[s.key]} · ${it.title || it.author || 'elemento'}`),
      })),
    })),
    navigation: {
      ...cfg.navigation,
      music: { ...cfg.navigation.music, assetId: one(cfg.navigation.music.assetId, 'Música de ambiente', 'AUDIO') },
    },
    catalog: {
      ...cfg.catalog,
      types: cfg.catalog.types.map((t) => ({
        ...t,
        coverAssetId: one(t.coverAssetId, `Catálogo · ${typeLabel(t)} · portada`),
        galleryAssetIds: many(t.galleryAssetIds, `Catálogo · ${typeLabel(t)} · galería`, 'MEDIA'),
      })),
      rooms: cfg.catalog.rooms.map((r) => ({
        ...r,
        galleryAssetIds: many(r.galleryAssetIds, `Catálogo · ${roomLabel(r)} · galería`, 'MEDIA'),
      })),
    },
    seo: { ...cfg.seo, imageAssetId: one(cfg.seo.imageAssetId, 'Buscadores y redes · Imagen para compartir') },
    offers: {
      promotions: {
        ...cfg.offers.promotions,
        items: cfg.offers.promotions.items.map((p) => ({
          ...p,
          imageAssetId: one(p.imageAssetId, `Promociones · ${p.title || labels.promotions?.get(p.promotionId) || 'promoción'}`),
        })),
      },
      services: {
        ...cfg.offers.services,
        items: cfg.offers.services.items.map((s) => ({
          ...s,
          imageAssetId: one(s.imageAssetId, `Servicios · ${s.name || 'servicio'}`),
        })),
      },
    },
  };
}

/** assetId → places where it is used (labels for the media library). */
export function collectAssetRefs(cfg: SiteConfig, labels: CatalogLabels = {}): Map<string, string[]> {
  const out = new Map<string, string[]>();
  mapAssetRefs(cfg, (id, where) => {
    const list = out.get(id) ?? [];
    if (!list.includes(where)) list.push(where);
    out.set(id, list);
    return id;
  }, labels);
  return out;
}

/** Every (asset, place, accepted kind) triple, for validation. */
export function collectSlots(cfg: SiteConfig): { id: string; where: string; accept: SlotKind }[] {
  const out: { id: string; where: string; accept: SlotKind }[] = [];
  mapAssetRefs(cfg, (id, where, accept) => { out.push({ id, where, accept }); return id; });
  return out;
}
