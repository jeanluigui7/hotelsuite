import { Routes } from '@angular/router';
import { ShellComponent } from './layout/shell/shell.component';
import { BlankComponent } from './core/blank.component';
import { authGuard, permissionGuard } from './core/auth/auth.guard';

/**
 * Rutas raíz. /login es pública; el resto vive bajo el ShellComponent y exige sesión.
 * Cada feature se carga de forma lazy (loadChildren) por dominio y, donde aplica,
 * se protege por permiso (module × action).
 */
export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login/login.component').then((m) => m.LoginComponent),
  },
  // Landing pública (sin login)
  {
    path: 'landing/:branchId',
    loadComponent: () => import('./features/public/landing.component').then((m) => m.LandingComponent),
  },
  // Vista previa del borrador web (FASE 02): recibe el borrador del editor por postMessage (mismo origen).
  {
    path: 'landing/:branchId/vista-previa',
    loadComponent: () => import('./features/public/landing.component').then((m) => m.LandingComponent),
    data: { preview: true },
  },
  // WEB · FASE 07: política de privacidad pública y enlace corto (/w/<slug>; en producción lo responde nginx).
  {
    path: 'landing/:branchId/privacidad',
    loadComponent: () => import('./features/public/privacy-page.component').then((m) => m.PrivacyPageComponent),
  },
  {
    path: 'w/:slug',
    loadComponent: () => import('./features/public/short-link.component').then((m) => m.ShortLinkComponent),
  },
  {
    path: 'landing/:branchId/habitaciones',
    loadComponent: () => import('./features/public/landing-rooms.component').then((m) => m.LandingRoomsComponent),
  },
  {
    path: '',
    component: ShellComponent,
    canActivate: [authGuard],
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      // Ruta interna vacía para reinstanciar la vista actual (cambio de sucursal).
      { path: '_reload', component: BlankComponent },
      // Configuración de perfil (cualquier usuario autenticado).
      {
        path: 'perfil',
        loadComponent: () => import('./features/profile/profile-settings.component').then((m) => m.ProfileSettingsComponent),
      },
      {
        path: 'dashboard',
        loadChildren: () => import('./features/dashboard/dashboard.routes'),
      },
      {
        path: 'operations',
        canActivate: [permissionGuard],
        data: { permission: { module: 'operations', action: 'view' } },
        loadChildren: () => import('./features/operations/operations.routes'),
      },
      {
        path: 'finance',
        canActivate: [permissionGuard],
        data: { permission: { module: 'finance', action: 'view' } },
        loadChildren: () => import('./features/finance/finance.routes'),
      },
      {
        path: 'inventory',
        canActivate: [permissionGuard],
        data: { permission: { module: 'inventory', action: 'view' } },
        loadChildren: () => import('./features/inventory/inventory.routes'),
      },
      {
        path: 'logistics',
        canActivate: [permissionGuard],
        data: { permission: { module: 'logistics', action: 'view' } },
        loadChildren: () => import('./features/logistics/logistics.routes'),
      },
      {
        path: 'hr',
        canActivate: [permissionGuard],
        data: { permission: { module: 'hr', action: 'view' } },
        loadChildren: () => import('./features/hr/hr.routes'),
      },
      {
        path: 'reports',
        canActivate: [permissionGuard],
        data: { permission: { module: 'reports', action: 'view' } },
        loadChildren: () => import('./features/reports/reports.routes'),
      },
      {
        path: 'whatsapp',
        canActivate: [permissionGuard],
        data: { permission: { module: 'whatsapp', action: 'view' } },
        loadChildren: () => import('./features/whatsapp/whatsapp.routes'),
      },
      {
        // WiFi: la vista operativa del Pool la usa recepción (operations) y administración (settings).
        // La sub-ruta de configuración queda restringida a administración dentro de wifi.routes.
        path: 'wifi',
        canActivate: [permissionGuard],
        data: { anyOf: [{ module: 'operations', action: 'view' }, { module: 'settings', action: 'view' }] },
        loadChildren: () => import('./features/wifi/wifi.routes'),
      },
      {
        // Clientes accesible por recepción (consulta + lista negra) y administración. El backend y la
        // UI restringen editar/eliminar/exportar/quitar-lista-negra a administración.
        path: 'clientes',
        canActivate: [permissionGuard],
        data: { anyOf: [{ module: 'operations', action: 'view' }, { module: 'settings', action: 'view' }] },
        loadComponent: () => import('./features/settings/clientes/guests.component').then((m) => m.GuestsComponent),
      },
      {
        // Clientes y Fidelización (niveles, movimientos, recompensas, promociones, configuración).
        // Permiso propio 'loyalty' (Clientes vive en /clientes con settings).
        path: 'fidelizacion',
        canActivate: [permissionGuard],
        data: { permission: { module: 'loyalty', action: 'view' } },
        loadChildren: () => import('./features/fidelizacion/fidelizacion.routes'),
      },
      {
        path: 'web',
        canActivate: [permissionGuard],
        data: { permission: { module: 'settings', action: 'view' } },
        loadChildren: () => import('./features/web/web.routes'),
      },
      {
        path: 'settings',
        canActivate: [permissionGuard],
        data: { permission: { module: 'settings', action: 'view' } },
        loadChildren: () => import('./features/settings/settings.routes'),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
