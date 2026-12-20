import { Routes } from '@angular/router';
import { PlaceholderPageComponent } from '../../shared/components/placeholder-page/placeholder-page.component';
import { permissionGuard } from '../../core/auth/auth.guard';

const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'conversaciones' },
  // Un solo motor de conversaciones con dos vistas: estadía/reserva vigente y «Sin estadía activa».
  {
    path: 'conversaciones',
    data: { scope: 'active' },
    loadComponent: () => import('./conversaciones/conversations.component').then((m) => m.WaConversationsComponent),
  },
  {
    path: 'sin-estadia',
    data: { scope: 'inactive' },
    loadComponent: () => import('./conversaciones/conversations.component').then((m) => m.WaConversationsComponent),
  },
  {
    path: 'instancias',
    loadComponent: () => import('./instancias/instances.component').then((m) => m.WaInstancesComponent),
  },
  {
    path: 'mensajes',
    loadComponent: () => import('./mensajes/message-config.component').then((m) => m.MessageConfigComponent),
  },
  {
    path: 'notificaciones',
    loadComponent: () =>
      import('./notificaciones/internal-notifications.component').then((m) => m.WaInternalNotificationsComponent),
  },
  {
    path: 'plantillas',
    canActivate: [permissionGuard],
    data: { permission: { module: 'whatsappadmin', action: 'view' } },
    loadComponent: () => import('./plantillas/library.component').then((m) => m.WaLibraryComponent),
  },
  { path: ':sub', component: PlaceholderPageComponent },
];

export default routes;
