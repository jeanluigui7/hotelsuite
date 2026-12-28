import { Routes } from '@angular/router';
import { PlaceholderPageComponent } from '../../shared/components/placeholder-page/placeholder-page.component';

const routes: Routes = [
  { path: '', component: PlaceholderPageComponent },
  {
    path: 'sucursales',
    loadComponent: () => import('./sucursales/branches.component').then((m) => m.BranchesComponent),
  },
  {
    path: 'hotel',
    loadComponent: () => import('./hotel/hotel.component').then((m) => m.HotelComponent),
  },
  {
    path: 'configuracion-operativa',
    loadComponent: () => import('./configuracion-operativa/operations-config.component').then((m) => m.OperationsConfigComponent),
  },
  {
    path: 'pernoctacion',
    loadComponent: () => import('./pernoctacion/pernocta.component').then((m) => m.PernoctaConfigComponent),
  },
  {
    path: 'permisos-recepcion',
    loadComponent: () => import('./permisos-recepcion/permisos-recepcion.component').then((m) => m.PermisosRecepcionComponent),
  },
  {
    path: 'tipos-habitacion',
    loadComponent: () => import('./tipos-habitacion/room-types.component').then((m) => m.RoomTypesComponent),
  },
  {
    path: 'atributos',
    loadComponent: () => import('./atributos/room-attributes.component').then((m) => m.RoomAttributesComponent),
  },
  {
    path: 'tiers',
    // Tiers POR SUCURSAL (descuento del check-in) con el permiso de Configuraciones de siempre. También se
    // muestran en Fidelización › Niveles › «Tiers por sucursal» para quien tenga el permiso de fidelización.
    loadComponent: () => import('./tiers/client-tiers.component').then((m) => m.ClientTiersComponent),
  },
  {
    path: 'clientes',
    // Reubicado en Clientes y Fidelización › Clientes (se conserva el enlace antiguo).
    redirectTo: '/clientes',
  },
  {
    path: 'tarifas-base',
    loadComponent: () => import('./tarifas/rates.component').then((m) => m.RatesComponent),
  },
  {
    path: 'tarifas',
    loadComponent: () => import('./tarifas/custom-rates.component').then((m) => m.CustomRatesComponent),
  },
  {
    path: 'bloqueo-tarifa',
    loadComponent: () => import('./tarifas/bloqueo-tarifa.component').then((m) => m.BloqueoTarifaComponent),
  },
  {
    path: 'items',
    loadComponent: () => import('./items/items.component').then((m) => m.ItemsComponent),
  },
  {
    path: 'items-mantenimiento',
    loadComponent: () =>
      import('./items-mantenimiento/maintenance-items.component').then((m) => m.MaintenanceItemsComponent),
  },
  {
    path: 'horarios',
    loadComponent: () => import('./horarios/role-shifts.component').then((m) => m.RoleShiftsComponent),
  },
  {
    path: 'inspeccion',
    loadComponent: () => import('./inspeccion/checklist.component').then((m) => m.ChecklistComponent),
  },
  {
    path: 'dotacion',
    loadComponent: () => import('./dotacion/dotacion.component').then((m) => m.DotacionComponent),
  },
  {
    path: 'frigobar',
    loadComponent: () => import('./frigobar/frigobar-config.component').then((m) => m.FrigobarConfigComponent),
  },
  {
    path: 'lavanderia',
    loadComponent: () => import('./lavanderia/laundry-machines.component').then((m) => m.LaundryMachinesComponent),
  },
  {
    path: 'huella',
    loadComponent: () => import('./huella/biometrics.component').then((m) => m.BiometricsComponent),
  },
  {
    path: 'recordatorios',
    loadComponent: () => import('./recordatorios/reminders.component').then((m) => m.RemindersComponent),
  },
  {
    path: 'landing',
    loadComponent: () => import('./landing/landing-config.component').then((m) => m.LandingConfigComponent),
  },
  {
    path: 'landing-habitaciones',
    loadComponent: () => import('./landing/landing-config.component').then((m) => m.LandingConfigComponent),
  },
  {
    path: 'roles',
    loadComponent: () => import('./roles/roles.component').then((m) => m.RolesComponent),
  },
  {
    path: 'tickets',
    loadComponent: () => import('./tickets/tickets-config.component').then((m) => m.TicketsConfigComponent),
  },
  {
    path: 'permisos',
    loadComponent: () =>
      import('./permisos/permissions-by-category.component').then((m) => m.PermissionsByCategoryComponent),
  },
  {
    path: 'acceso-dispositivo',
    loadComponent: () =>
      import('./acceso-dispositivo/device-access.component').then((m) => m.DeviceAccessComponent),
  },
  {
    path: 'reservas',
    loadComponent: () => import('./reservas/reservas-config.component').then((m) => m.ReservasConfigComponent),
  },
  { path: ':sub', component: PlaceholderPageComponent },
];

export default routes;
