import { Routes } from '@angular/router';
import { PlaceholderPageComponent } from '../../shared/components/placeholder-page/placeholder-page.component';

const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'conversaciones' },
  {
    path: 'conversaciones',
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
  { path: ':sub', component: PlaceholderPageComponent },
];

export default routes;
