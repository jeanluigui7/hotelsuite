import { DEFAULT_BOOKING, DEFAULT_SEO, EMPTY_CATALOG, EMPTY_OFFERS, type SectionConfig, type SectionKey, type SiteConfig } from './site.schema';

/**
 * Initial draft for a branch that has never edited its web. It proposes an original RIZZOS identity
 * (ink night + brass, Fraunces/Manrope) and keeps the content the public page shows today: same
 * sections, same texts and the existing welcome text. It is only a DRAFT: the public page keeps its
 * current look until someone publishes.
 */
export function initialSiteConfig(input: { branchName: string; hasLogo: boolean; welcome: string }): SiteConfig {
  const name = input.branchName.trim() || 'nuestro hotel';
  const sec = (key: SectionKey, enabled: boolean, eyebrow: string, title: string, subtitle = '', extra: Partial<SectionConfig> = {}): SectionConfig => ({
    key, enabled, eyebrow, title, subtitle, description: '', mediaAssetIds: [], items: [], embedInHero: false, showMap: true, roomsMode: 'CATEGORIES', ...extra,
  });
  return {
    schemaVersion: 1,
    identity: {
      displayName: '',
      logoMode: input.hasLogo ? 'HOTEL' : 'NONE',
      logoAssetId: null,
      faviconAssetId: null,
      colors: {
        primary: '#C8A15A', secondary: '#5E8C88', background: '#0F1419', surface: '#182029',
        text: '#EDE8E0', button: '#C8A15A', buttonText: '#14110B',
      },
      fonts: { heading: 'Fraunces', body: 'Manrope' },
      appearance: 'ELEGANTE',
      radius: 'SUAVE',
      buttonShape: 'REDONDEADO',
    },
    hero: {
      mediaType: 'NONE', imageAssetId: null, videoAssetId: null, fallbackAssetId: null, carouselAssetIds: [],
      carouselIntervalSec: 6, overlay: 45,
      title: `Bienvenido a ${name}`, subtitle: '', welcome: input.welcome,
      ctaEnabled: true, ctaLabel: 'Ver habitaciones', ctaTarget: { type: 'SECTION', value: 'rooms' },
    },
    sections: [
      sec('hero', true, '', ''),
      sec('about', false, 'NOSOTROS', `Conoce ${name}`),
      sec('services', true, 'COMODIDADES', 'Servicios del Hotel'),
      sec('rooms', true, 'ALOJAMIENTO', 'Nuestras Habitaciones', 'Encuentra el espacio perfecto para tu estadía. Diseñadas para tu máximo confort.'),
      sec('availability', true, 'RESERVA', 'Consulta disponibilidad', 'Te respondemos por WhatsApp.', { embedInHero: true }),
      sec('experiences', false, 'EXPERIENCIAS', 'Vive la experiencia'),
      sec('promotions', false, 'PROMOCIONES', 'Promociones vigentes'),
      sec('club', false, 'CLUB RIZZOS', 'Club RIZZOS'),
      sec('testimonials', false, 'OPINIONES', 'Lo que dicen nuestros huéspedes'),
      sec('location', true, 'CÓMO LLEGAR', 'Ubicación'),
      sec('contact', true, 'ESTAMOS PARA AYUDARTE', 'Contáctanos'),
      sec('social', false, 'SÍGUENOS', 'Redes sociales'),
      sec('footer', true, '', ''),
    ],
    navigation: {
      items: [
        { id: 'nav-rooms', label: 'Habitaciones', visible: true, type: 'SECTION', target: 'rooms', newTab: false },
        { id: 'nav-services', label: 'Servicios', visible: true, type: 'SECTION', target: 'services', newTab: false },
        { id: 'nav-location', label: 'Ubicación', visible: true, type: 'SECTION', target: 'location', newTab: false },
        { id: 'nav-contact', label: 'Contacto', visible: true, type: 'SECTION', target: 'contact', newTab: false },
      ],
      whatsapp: { enabled: true, message: 'Hola, quisiera información sobre disponibilidad.', position: 'RIGHT' },
      social: { inHeader: false, inFooter: true },
      music: { enabled: false, assetId: null, label: '', position: 'LEFT', volume: 50, loop: true },
    },
    // Catálogo sin configurar: la web muestra lo de siempre hasta que se publique un catálogo.
    catalog: EMPTY_CATALOG,
    booking: DEFAULT_BOOKING,
    offers: EMPTY_OFFERS,
    seo: DEFAULT_SEO,
  };
}
