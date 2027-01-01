import { Routes } from '@angular/router';

/**
 * WEB Y RESERVAS ONLINE. Resumen (F01), Diseño y contenido (F02), Catálogo web (F03) y Reservas online
 * (F04), Promociones y servicios (F05) y Estadísticas (F06) funcionales; el resto preparado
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
    loadComponent: () => import('./promociones/web-promociones.component').then((m) => m.WebPromocionesComponent),
    canDeactivate: [(c: { canLeave?: () => boolean }) => c.canLeave?.() ?? true],
  },
  {
    path: 'estadisticas',
    loadComponent: () => import('./estadisticas/web-estadisticas.component').then((m) => m.WebEstadisticasComponent),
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
