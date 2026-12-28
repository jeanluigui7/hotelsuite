import { Routes } from '@angular/router';

/**
 * Módulo «Clientes y Fidelización». Clientes vive en /clientes (compartido con recepción).
 * Niveles (T3): niveles globales del Club + pestaña con los tiers por sucursal de siempre.
 * Movimientos (T4): registro único y de solo lectura. Recompensas (T5): catálogo + historial de canjes.
 * Promociones (T6): motor centralizado (aún no se aplica en la operación). Configuración llega en T7.
 */
const pending = () => import('./fidelizacion-pendiente.component').then((m) => m.FidelizacionPendienteComponent);

const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'niveles' },
  {
    path: 'niveles',
    loadComponent: () => import('./niveles/niveles.component').then((m) => m.NivelesComponent),
  },
  {
    path: 'movimientos',
    loadComponent: () => import('./movimientos/movimientos.component').then((m) => m.MovimientosComponent),
  },
  {
    path: 'recompensas',
    loadComponent: () => import('./recompensas/recompensas.component').then((m) => m.RecompensasComponent),
  },
  {
    path: 'promociones',
    loadComponent: () => import('./promociones/promociones.component').then((m) => m.PromocionesComponent),
  },
  {
    path: 'configuracion',
    loadComponent: pending,
    data: {
      title: 'Configuración de fidelización', icon: 'pi-cog', tanda: 'T7',
      description: 'Parámetros del programa organizados por secciones.',
      items: [
        'General: activación del programa, acumulación, canje, niveles y descuentos por nivel.',
        'Acumulación, canje y caducidad de puntos.',
        'Administración avanzada protegida con clave maestra (inicio, suspensión, reinicios y ajustes).',
        'Bitácora de cambios con valores anteriores y nuevos.',
      ],
    },
  },
];

export default routes;
