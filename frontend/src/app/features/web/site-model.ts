/**
 * WEB · FASE 02 — shared model of the public web configuration (mirrors backend site.schema.ts).
 * Used by the admin editor (Diseño y contenido) and by the public page / preview.
 */
import { environment } from '../../../environments/environment';

export const SECTION_KEYS = [
  'hero', 'about', 'rooms', 'availability', 'experiences', 'services', 'promotions',
  'club', 'testimonials', 'location', 'contact', 'social', 'footer',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export interface SectionMeta {
  label: string;
  icon: string;
  /** What the section shows and where its content comes from (shown in the editor). */
  source: string;
  /** Content written in the editor (vs. read from another module). */
  fields: { description?: boolean; media?: boolean; items?: 'experiences' | 'testimonials' };
  /** Link to the module that owns the dynamic content. */
  link?: { label: string; route: string };
}

export const SECTION_META: Record<SectionKey, SectionMeta> = {
  hero: { label: 'Portada', icon: 'pi pi-image', source: 'Se configura en la pestaña Portada.', fields: {} },
  about: { label: 'Nosotros', icon: 'pi pi-building', source: 'Texto e imágenes escritos aquí.', fields: { description: true, media: true } },
  rooms: {
    label: 'Habitaciones', icon: 'pi pi-home', source: 'Catálogo web: categorías y habitaciones publicadas, con sus fotos y tarifas elegidas (los datos vienen del PMS).', fields: { description: true },
    link: { label: 'Catálogo web', route: '/web/catalogo' },
  },
  availability: {
    label: 'Disponibilidad', icon: 'pi pi-calendar', source: 'Buscador de fechas. Con «Reservas online» en modo solicitud abre el formulario de reserva; si no, consulta por WhatsApp.', fields: {},
    link: { label: 'Reservas online', route: '/web/reservas-online' },
  },
  experiences: { label: 'Experiencias', icon: 'pi pi-sparkles', source: 'Experiencias reales del hotel con su foto, escritas aquí.', fields: { description: true, items: 'experiences' } },
  services: {
    label: 'Servicios', icon: 'pi pi-check-circle', source: 'Atributos de las categorías y catálogo de Servicios del PMS.', fields: { description: true },
    link: { label: 'Servicios y penalidades', route: '/settings/items' },
  },
  promotions: {
    label: 'Promociones', icon: 'pi pi-megaphone', source: 'Promociones activas con el canal Landing Page del motor único de promociones.', fields: { description: true, media: true },
    link: { label: 'Promociones y campañas', route: '/fidelizacion/promociones' },
  },
  club: {
    label: 'Club RIZZOS', icon: 'pi pi-star', source: 'Secciones del Club preparadas; no se publican hasta autorizar la fidelización.', fields: { description: true },
    link: { label: 'Configuración del Club', route: '/fidelizacion/configuracion' },
  },
  testimonials: {
    label: 'Testimonios', icon: 'pi pi-comments', source: 'Solo opiniones reales con su autor y fuente. Sin testimonios, la sección no se muestra.', fields: { items: 'testimonials' },
  },
  location: {
    label: 'Ubicación', icon: 'pi pi-map-marker', source: 'Dirección y enlace de Google Maps de Configuraciones › Hotel.', fields: { description: true },
    link: { label: 'Hotel', route: '/settings/hotel' },
  },
  contact: {
    label: 'Contacto', icon: 'pi pi-phone', source: 'Teléfonos, WhatsApp y correo de Configuraciones › Hotel.', fields: { description: true },
    link: { label: 'Hotel', route: '/settings/hotel' },
  },
  social: {
    label: 'Redes sociales', icon: 'pi pi-share-alt', source: 'Facebook, Instagram, TikTok y sitio web de Configuraciones › Hotel.', fields: { description: true },
    link: { label: 'Hotel', route: '/settings/hotel' },
  },
  footer: { label: 'Pie de página', icon: 'pi pi-minus', source: 'Texto libre + razón social del Hotel.', fields: { description: true } },
};

export const FONT_FAMILIES = [
  'Playfair Display', 'Cormorant Garamond', 'Fraunces', 'DM Serif Display', 'Marcellus', 'Libre Baskerville',
  'Poppins', 'Montserrat', 'Inter', 'Manrope', 'Lato', 'Nunito Sans', 'Jost', 'Source Sans 3',
] as const;
export type FontFamily = (typeof FONT_FAMILIES)[number];
export const SERIF_FONTS: readonly FontFamily[] = ['Playfair Display', 'Cormorant Garamond', 'Fraunces', 'DM Serif Display', 'Marcellus', 'Libre Baskerville'];

export interface SiteColors { primary: string; secondary: string; background: string; surface: string; text: string; button: string; buttonText: string }
export interface LinkTarget { type: 'SECTION' | 'URL' | 'WHATSAPP'; value: string }
export interface SectionItem {
  id: string; title: string; text: string; assetId: string | null;
  author: string; source: string; date: string; rating: number | null;
}
export interface SectionConfig {
  key: SectionKey; enabled: boolean; eyebrow: string; title: string; subtitle: string; description: string;
  mediaAssetIds: string[]; items: SectionItem[]; embedInHero: boolean; showMap: boolean;
  roomsMode: 'CATEGORIES' | 'ROOMS' | 'BOTH';
}
export interface MusicConfig {
  enabled: boolean; assetId: string | null; label: string; position: 'LEFT' | 'RIGHT'; volume: number; loop: boolean;
}

/** FASE 03 — web decisions of one category (names/capacity/attributes/prices come live from the PMS). */
export interface CatalogType {
  roomTypeId: string; published: boolean; featured: boolean;
  name: string; summary: string; description: string;
  coverAssetId: string | null; galleryAssetIds: string[];
  hiddenAttributeIds: string[]; rateIds: string[];
}
export interface CatalogRoom {
  roomId: string; published: boolean; featured: boolean; name: string; description: string; galleryAssetIds: string[];
}
export interface CatalogConfig { initialized: boolean; types: CatalogType[]; rooms: CatalogRoom[] }
export const EMPTY_CATALOG: CatalogConfig = { initialized: false, types: [], rooms: [] };

/** Catalog as the public page receives it: only what is sold on the web (resolved on the server). */
export interface CatalogAttribute { id: string; name: string; icon: string | null }
export interface CatalogRate { id: string; label: string; durationMinutes: number; price: number; pernocta?: boolean }
export interface ResolvedCategory {
  id: string; name: string; summary: string; description: string; capacity: number; featured: boolean;
  coverAssetId: string | null; galleryAssetIds: string[]; attributes: CatalogAttribute[]; rates: CatalogRate[];
  priceFrom: { price: number; label: string } | null; roomsTotal: number; roomsAvailable: number;
}
export interface ResolvedRoom {
  id: string; number: string; floor: string | null; typeId: string; typeName: string; name: string; description: string;
  capacity: number; featured: boolean; galleryAssetIds: string[]; attributes: CatalogAttribute[]; rates: CatalogRate[]; available: boolean;
}
export interface ResolvedCatalog { configured: boolean; categories: ResolvedCategory[]; rooms: ResolvedRoom[] }

/** FASE 04 — reglas de las reservas online (se guardan en el mismo borrador; ver backend site.schema.ts). */
export type FieldRule = 'HIDDEN' | 'OPTIONAL' | 'REQUIRED';
export interface BookingType { roomTypeId: string; rateIds: string[] }
export interface BookingConfig {
  enabled: boolean; mode: 'WHATSAPP' | 'REQUEST'; types: BookingType[];
  allowNights: boolean; allowHours: boolean;
  minAdvanceHours: number; maxAdvanceDays: number; minNights: number; maxNights: number; maxRooms: number;
  documentField: FieldRule; emailField: FieldRule; allowParking: boolean; requireTerms: boolean;
  successMessage: string; responseTime: string; perPhonePerDay: number; perIpPerHour: number;
}
export const DEFAULT_BOOKING: BookingConfig = {
  enabled: false, mode: 'WHATSAPP', types: [], allowNights: true, allowHours: false,
  minAdvanceHours: 2, maxAdvanceDays: 90, minNights: 1, maxNights: 14, maxRooms: 2,
  documentField: 'OPTIONAL', emailField: 'OPTIONAL', allowParking: false, requireTerms: true,
  successMessage: '', responseTime: '', perPhonePerDay: 3, perIpPerHour: 5,
};

/** Reglas de reserva tal como las recibe la página pública (resueltas en el servidor). */
export interface BookingRate { id: string; label: string; durationMinutes: number; price: number; kind: 'NIGHT' | 'HOURS' }
export interface BookingCategory { id: string; name: string; capacity: number; rates: BookingRate[] }
export interface PublicBooking {
  mode: 'WHATSAPP' | 'REQUEST'; categories: BookingCategory[];
  allowNights: boolean; allowHours: boolean; minAdvanceHours: number; maxAdvanceDays: number;
  minNights: number; maxNights: number; maxRooms: number;
  documentField: FieldRule; emailField: FieldRule; allowParking: boolean; requireTerms: boolean;
  terms: { title: string; text: string }[]; advancePct: number;
  successMessage: string; responseTime: string; checkinTime: string; checkoutTime: string;
}

/** FASE 05 · Promociones y servicios: solo decisiones web (el motor y el PMS mandan). */
export type OfferCta = 'NONE' | 'BOOKING' | 'WHATSAPP';
export interface OfferPromotion {
  promotionId: string; published: boolean; featured: boolean; title: string; text: string;
  imageAssetId: string | null; cta: OfferCta; roomTypeId: string | null;
}
export type OfferServiceSource = 'CONCEPT' | 'ATTRIBUTE' | 'CUSTOM';
export interface OfferService {
  id: string; source: OfferServiceSource; refId: string | null; visible: boolean; featured: boolean;
  name: string; description: string; icon: string; imageAssetId: string | null; showPrice: boolean; group: string;
}
export interface OffersConfig {
  promotions: { initialized: boolean; items: OfferPromotion[] };
  services: { initialized: boolean; items: OfferService[] };
}
export const EMPTY_OFFERS: OffersConfig = { promotions: { initialized: false, items: [] }, services: { initialized: false, items: [] } };

/** Servicios tal como los recibe la página pública (resueltos en el servidor; null = lista de siempre). */
export interface PublicServiceItem {
  id: string; name: string; description: string; icon: string; imageAssetId: string | null;
  price: number | null; unit: string | null; featured: boolean;
}
export interface PublicServices { groups: { name: string; items: PublicServiceItem[] }[] }

export interface NavItem { id: string; label: string; visible: boolean; type: 'SECTION' | 'URL'; target: string; newTab: boolean }
export interface SiteConfig {
  schemaVersion: 1;
  identity: {
    displayName: string; logoMode: 'HOTEL' | 'ASSET' | 'NONE'; logoAssetId: string | null; faviconAssetId: string | null;
    colors: SiteColors; fonts: { heading: FontFamily; body: FontFamily };
    appearance: 'ELEGANTE' | 'MODERNO' | 'MINIMAL'; radius: 'RECTO' | 'SUAVE' | 'REDONDEADO'; buttonShape: 'PILL' | 'REDONDEADO' | 'RECTO';
  };
  hero: {
    mediaType: 'NONE' | 'IMAGE' | 'VIDEO' | 'CAROUSEL'; imageAssetId: string | null; videoAssetId: string | null; fallbackAssetId: string | null;
    carouselAssetIds: string[]; carouselIntervalSec: number; overlay: number;
    title: string; subtitle: string; welcome: string; ctaEnabled: boolean; ctaLabel: string; ctaTarget: LinkTarget;
  };
  sections: SectionConfig[];
  navigation: {
    items: NavItem[];
    whatsapp: { enabled: boolean; message: string; position: 'RIGHT' | 'LEFT' };
    social: { inHeader: boolean; inFooter: boolean };
    music: MusicConfig;
  };
  catalog: CatalogConfig;
  booking: BookingConfig;
  offers: OffersConfig;
  /** FASE 07 · search engines and link previews (optional in older drafts until the server fills it). */
  seo?: SeoConfig;
}
export interface SeoConfig { title: string; description: string; imageAssetId: string | null; allowIndexing: boolean }
export const DEFAULT_SEO: SeoConfig = { title: '', description: '', imageAssetId: null, allowIndexing: true };

/** Library file resolved to URLs (paths relative to the API root). */
export interface PublicAsset {
  id: string; kind: 'IMAGE' | 'VIDEO' | 'AUDIO'; name: string; mime: string; width: number | null; height: number | null;
  durationSec: number | null;
  lg: string | null; md: string | null; sm: string | null; video: string | null; audio: string | null;
  poster: { lg: string; md: string; sm: string } | null;
}
export interface PublicPromotion {
  id: string; name: string; description: string | null; endsAt?: string | null; startsAt?: string | null;
  /** FASE 05 (vacíos mientras la web no configura sus promociones). */
  imageAssetId?: string | null; featured?: boolean; benefits?: string[]; conditions?: string[]; schedule?: string | null;
  code?: string | null; cta?: OfferCta; roomTypeId?: string | null;
}

/** Absolute URL of a stored media path ("media/…"). */
export function mediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  return `${environment.apiUrl}/${path}`;
}

/** Google Fonts stylesheet URL for the chosen families. */
export function fontsHref(families: string[]): string {
  const uniq = [...new Set(families)];
  const q = uniq.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, '+')}:wght@400;500;600;700`).join('&');
  return `https://fonts.googleapis.com/css2?${q}&display=swap`;
}

/** Ready-made palettes (original RIZZOS proposals). Applying one only fills the color/font fields. */
export const PALETTES: { key: string; label: string; colors: SiteColors; heading: FontFamily; body: FontFamily }[] = [
  {
    key: 'noche', label: 'Noche RIZZOS',
    colors: { primary: '#C8A15A', secondary: '#5E8C88', background: '#0F1419', surface: '#182029', text: '#EDE8E0', button: '#C8A15A', buttonText: '#14110B' },
    heading: 'Fraunces', body: 'Manrope',
  },
  {
    key: 'arena', label: 'Arena y olivo',
    colors: { primary: '#6B7A4B', secondary: '#B9875A', background: '#F6F2EA', surface: '#FFFFFF', text: '#2A2620', button: '#2F3A26', buttonText: '#F6F2EA' },
    heading: 'Cormorant Garamond', body: 'Nunito Sans',
  },
  {
    key: 'grafito', label: 'Grafito moderno',
    colors: { primary: '#E0663E', secondary: '#7C8CA3', background: '#14161A', surface: '#1E2228', text: '#F1F3F5', button: '#E0663E', buttonText: '#FFFFFF' },
    heading: 'Jost', body: 'Inter',
  },
  {
    key: 'bruma', label: 'Bruma costera',
    colors: { primary: '#2C6E7F', secondary: '#C9A27E', background: '#EEF3F4', surface: '#FFFFFF', text: '#1D2B30', button: '#2C6E7F', buttonText: '#FFFFFF' },
    heading: 'Marcellus', body: 'Lato',
  },
];

const legacySection = (key: SectionKey, enabled: boolean, eyebrow: string, title: string, subtitle = '', extra: Partial<SectionConfig> = {}): SectionConfig => ({
  key, enabled, eyebrow, title, subtitle, description: '', mediaAssetIds: [], items: [], embedInHero: false, showMap: true, roomsMode: 'ROOMS', ...extra,
});

/**
 * Configuration equivalent to the page as it looked before FASE 02 (used while nothing is published):
 * same colors, fonts, texts and sections — minus the fictitious testimonials, which were removed.
 */
export function legacySiteConfig(hotelName: string, welcome: string | null | undefined): SiteConfig {
  return {
    schemaVersion: 1,
    identity: {
      displayName: '', logoMode: 'HOTEL', logoAssetId: null, faviconAssetId: null,
      colors: { primary: '#ec4899', secondary: '#db2777', background: '#0b0b12', surface: '#13131c', text: '#e8e8ee', button: '#ec4899', buttonText: '#ffffff' },
      fonts: { heading: 'Playfair Display', body: 'Inter' },
      appearance: 'ELEGANTE', radius: 'SUAVE', buttonShape: 'PILL',
    },
    hero: {
      mediaType: 'NONE', imageAssetId: null, videoAssetId: null, fallbackAssetId: null, carouselAssetIds: [], carouselIntervalSec: 6, overlay: 0,
      title: `Bienvenido a ${hotelName}`, subtitle: '', welcome: welcome || 'La mejor experiencia de hospedaje',
      ctaEnabled: false, ctaLabel: '', ctaTarget: { type: 'SECTION', value: 'rooms' },
    },
    sections: [
      legacySection('hero', true, '', ''),
      legacySection('availability', true, '', '', '', { embedInHero: true }),
      legacySection('services', true, 'COMODIDADES', 'Servicios del Hotel'),
      legacySection('rooms', true, 'ALOJAMIENTO', 'Nuestras Habitaciones', 'Encuentra el espacio perfecto para tu estadía. Diseñadas para tu máximo confort.'),
      legacySection('about', false, '', ''),
      legacySection('experiences', false, '', ''),
      legacySection('promotions', false, '', ''),
      legacySection('club', false, '', ''),
      legacySection('testimonials', false, '', ''),
      legacySection('location', true, 'CÓMO LLEGAR', 'Ubicación'),
      legacySection('contact', true, 'ESTAMOS PARA AYUDARTE', 'Contáctanos'),
      legacySection('social', false, '', ''),
      legacySection('footer', true, '', ''),
    ],
    navigation: {
      items: [
        { id: 'nav-rooms', label: 'Habitaciones', visible: true, type: 'SECTION', target: 'rooms', newTab: false },
        { id: 'nav-services', label: 'Servicios', visible: true, type: 'SECTION', target: 'services', newTab: false },
        { id: 'nav-location', label: 'Ubicación', visible: true, type: 'SECTION', target: 'location', newTab: false },
        { id: 'nav-contact', label: 'Contacto', visible: true, type: 'SECTION', target: 'contact', newTab: false },
      ],
      whatsapp: { enabled: true, message: 'Hola, quisiera información sobre disponibilidad.', position: 'RIGHT' },
      social: { inHeader: false, inFooter: false },
      music: { enabled: false, assetId: null, label: '', position: 'LEFT', volume: 50, loop: true },
    },
    catalog: EMPTY_CATALOG,
    booking: DEFAULT_BOOKING,
    offers: EMPTY_OFFERS,
  };
}

/** Message the editor posts to the preview iframe (same origin only). */
export interface PreviewMessage {
  type: 'rizzos-web-preview';
  site: SiteConfig;
  assets: Record<string, PublicAsset>;
  promotions: PublicPromotion[];
  /** Draft catalog resolved by the server with the same rule as the public page (null while loading). */
  catalog: ResolvedCatalog | null;
  /** FASE 04: draft booking rules resolved by the server (null = online booking off or loading). */
  booking: PublicBooking | null;
  /** FASE 05: draft services resolved by the server (null = the page keeps today's list). */
  services: PublicServices | null;
}

export const newId = (prefix: string): string => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
