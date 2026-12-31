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
});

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

/** Visits every asset slot. `fn` returns the id to keep (same or new) or null to remove it. */
export function mapAssetRefs(cfg: SiteConfig, fn: (id: string, where: string) => string | null): SiteConfig {
  const one = (id: string | null, where: string): string | null => (id ? fn(id, where) : null);
  const many = (ids: string[], where: string): string[] => ids.map((id) => fn(id, where)).filter((x): x is string => !!x);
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
      videoAssetId: one(cfg.hero.videoAssetId, 'Portada · Video'),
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
  };
}

/** assetId → places where it is used (labels for the media library). */
export function collectAssetRefs(cfg: SiteConfig): Map<string, string[]> {
  const out = new Map<string, string[]>();
  mapAssetRefs(cfg, (id, where) => {
    const list = out.get(id) ?? [];
    if (!list.includes(where)) list.push(where);
    out.set(id, list);
    return id;
  });
  return out;
}

/** Slots that only accept videos (everything else only accepts images). */
export function videoSlots(cfg: SiteConfig): Set<string> {
  return new Set(cfg.hero.videoAssetId ? [cfg.hero.videoAssetId] : []);
}
