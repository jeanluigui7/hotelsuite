import { Routes } from '@angular/router';

/**
 * WEB Y RESERVAS ONLINE. Resumen (F01), Diseño y contenido (F02), Catálogo web (F03) y Reservas online
 * (F04) funcionales; el resto preparado
 * (sin funcionalidad todavía) y enlazado a los módulos del PMS que ya gestionan esos datos.
 */
const pending = () => import('./web-pendiente.component').then((m) => m.WebPendienteComponent);

export default [
  { path: '', redirectTo: 'resumen', pathMatch: 'full' },
  {
    path: 'resumen',
    loadComponent: () => import('./resumen/web-resumen.component').then((m) => m.WebResumenComponent),
  },
  {
    path: 'diseno',
    loadComponent: () => import('./diseno/web-diseno.component').then((m) => m.WebDisenoComponent),
    // Warn before leaving the editor with unsaved draft edits.
    canDeactivate: [(c: { canLeave?: () => boolean }) => c.canLeave?.() ?? true],
  },
  {
    path: 'catalogo',
    loadComponent: () => import('./catalogo/web-catalogo.component').then((m) => m.WebCatalogoComponent),
    canDeactivate: [(c: { canLeave?: () => boolean }) => c.canLeave?.() ?? true],
  },
  {
    path: 'reservas-online',
    loadComponent: () => import('./reservas-online/web-reservas-online.component').then((m) => m.WebReservasOnlineComponent),
    canDeactivate: [(c: { canLeave?: () => boolean }) => c.canLeave?.() ?? true],
  },
  {
    path: 'promociones-servicios',
    loadComponent: pending,
    data: {
      title: 'Promociones y servicios',
      icon: 'pi-megaphone',
      description: 'Promociones y servicios que se mostrarán en la web.',
      items: [
        'Elegir qué promociones vigentes con canal Landing Page se publican.',
        'Elegir qué servicios del hotel se destacan en la web.',
      ],
      links: [
        { label: 'Promociones y campañas', route: '/fidelizacion/promociones', desc: 'Motor único de promociones.' },
        { label: 'Servicios/Penalidades', route: '/settings/items', desc: 'Catálogo de servicios del hotel.' },
      ],
    },
  },
  {
    path: 'estadisticas',
    loadComponent: pending,
    data: {
      title: 'Estadísticas',
      icon: 'pi-chart-line',
      description: 'Rendimiento de la web y de las reservas online.',
      items: ['Visitas a la web y al catálogo.', 'Solicitudes y reservas originadas en la web.', 'Conversión por categoría.'],
      links: [],
    },
  },
  {
    path: 'configuracion',
    loadComponent: pending,
    data: {
      title: 'Configuración',
      icon: 'pi-cog',
      description: 'Ajustes generales de la web de la sucursal.',
      items: ['Datos de contacto y redes que muestra la web.', 'Dominio y enlaces públicos.', 'Publicación general de la web.'],
      links: [{ label: 'Hotel', route: '/settings/hotel', desc: 'Nombre, logo, dirección y teléfonos.' }],
    },
  },
] satisfies Routes;
