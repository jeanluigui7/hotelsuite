import { Routes } from '@angular/router';

/**
 * Módulo «Clientes y Fidelización». Clientes vive en /clientes (compartido con recepción).
 * Niveles reutiliza la pantalla existente de Tiers de Clientes (se amplía en la T3).
 * El resto de submenús se construye por tandas (T4–T7).
 */
const pending = () => import('./fidelizacion-pendiente.component').then((m) => m.FidelizacionPendienteComponent);

const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'niveles' },
  {
    path: 'niveles',
    loadComponent: () => import('../settings/tiers/client-tiers.component').then((m) => m.ClientTiersComponent),
  },
  {
    path: 'movimientos',
    loadComponent: pending,
    data: {
      title: 'Movimientos de puntos', icon: 'pi-history', tanda: 'T4',
      description: 'Registro centralizado y auditable de todos los movimientos del programa de fidelización.',
      items: [
        'Acumulación, canje, bonificación, vencimiento, reversión, ajuste manual y reinicio administrativo.',
        'Filtros por cliente, DNI, identificador, referencia, periodo, tipo, origen, estado y usuario.',
        'Detalle con regla, multiplicador y nivel congelados al momento de la operación.',
        'Sin edición ni borrado: las correcciones se hacen con movimientos compensatorios autorizados.',
        'Exportación a Excel respetando filtros y permisos.',
      ],
    },
  },
  {
    path: 'recompensas',
    loadComponent: pending,
    data: {
      title: 'Recompensas y canjes', icon: 'pi-gift', tanda: 'T5',
      description: 'Catálogo configurable de recompensas y el historial de canjes.',
      items: [
        'Conversión a soles, descuentos fijos/porcentuales, productos y estadías de cortesía, tiempo adicional y otros.',
        'Puntos necesarios, niveles participantes, vigencia, límites de uso, restricciones y compatibilidad.',
        'Historial de canjes relacionado con los movimientos de puntos.',
      ],
    },
  },
  {
    path: 'promociones',
    loadComponent: pending,
    data: {
      title: 'Promociones y campañas', icon: 'pi-megaphone', tanda: 'T6',
      description: 'Motor centralizado de promociones, independiente del sistema de puntos.',
      items: [
        'Canales: Landing Page, Recepción y Reservas por WhatsApp.',
        'Condiciones combinables (todas o alguna) y beneficios configurables.',
        'Restricciones de fechas, horarios, límites de uso, compatibilidad y prioridad.',
        'Resumen de condiciones y beneficios antes de guardar.',
      ],
    },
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
