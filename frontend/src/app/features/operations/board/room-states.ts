import type { RoomStatus } from '../services/operations.models';

/**
 * R0 — Sistema de diseño RIZZOS: configuración visual de los estados de habitación.
 * Los estados legacy (FREE/OCCUPIED/CLEANING/MAINTENANCE) se mapean a la nomenclatura
 * y colores del spec. A medida que se implementen los nuevos estados (LIMPIEZA_EN_ESPERA,
 * REQUIERE_REPASO, etc.) se agregan aquí.
 */
export interface RoomStateConfig {
  label: string;
  /** texto corto del badge superior (si difiere del label) */
  badge?: string;
  /** color base del estado (para badges y acentos) */
  color: string;
  /** degradado de fondo de la tarjeta */
  gradient: string;
  /** ícono del estado */
  icon: string;
  /** texto descriptivo dentro de la tarjeta */
  caption: string;
}

export const ROOM_STATES: Record<string, RoomStateConfig> = {
  FREE: {
    label: 'Disponible',
    color: '#10b981',
    gradient: 'linear-gradient(160deg, #0f9b6c 0%, #0b7551 100%)',
    icon: 'pi pi-check-circle',
    caption: 'Habitación disponible',
  },
  OCCUPIED: {
    label: 'Ocupada',
    color: '#6366f1',
    gradient: 'linear-gradient(160deg, #4f46e5 0%, #3730a3 100%)',
    icon: 'pi pi-user',
    caption: 'Habitación ocupada',
  },
  CLEANING: {
    label: 'Limpieza en espera',
    badge: 'Limpieza',
    color: '#f97316',
    gradient: 'linear-gradient(160deg, #ff7e1d 0%, #f4610a 100%)',
    icon: 'pi pi-users',
    caption: 'Limpieza en espera',
  },
  // Fase 1 · mantenimiento y falla crítica (bloqueo) = ROJO (antes morado).
  MAINTENANCE: {
    label: 'Mantenimiento',
    color: '#ef4444',
    gradient: 'linear-gradient(160deg, #dc2626 0%, #991b1b 100%)',
    icon: 'pi pi-wrench',
    caption: 'En mantenimiento',
  },
  // Adicionales (servicios/insumos extra solicitados) — turquesa.
  ADICIONALES: {
    label: 'Adicionales',
    color: '#14b8a6',
    gradient: 'linear-gradient(160deg, #0d9488 0%, #0f766e 100%)',
    icon: 'pi pi-plus-circle',
    caption: 'Servicios adicionales',
  },
  // Estados RIZZOS (se activan al construir sus flujos)
  // Fase 1 · RESERVADA = morado sobrio y uniforme (la condición de la reserva va en el recuadro interno).
  RESERVADA: {
    label: 'Reservada',
    color: '#8b5cf6',
    gradient: 'linear-gradient(160deg, #6d28d9 0%, #4c1d95 100%)',
    icon: 'pi pi-bookmark',
    caption: 'Reservada',
  },
  LIMPIEZA_EN_CURSO: {
    label: 'Limpieza en curso',
    color: '#facc15',
    gradient: 'linear-gradient(160deg, #eab308 0%, #ca8a04 100%)',
    icon: 'pi pi-spin pi-cog',
    caption: 'Limpieza en curso',
  },
  LIMPIEZA_SOLICITADA: {
    label: 'Limpieza solicitada',
    color: '#d946ef',
    gradient: 'linear-gradient(160deg, #c026d3 0%, #86198f 100%)',
    icon: 'pi pi-bell',
    caption: 'Limpieza solicitada',
  },
  REQUIERE_REPASO: {
    label: 'Requiere repaso',
    color: '#dc2626',
    gradient: 'linear-gradient(160deg, #991b1b 0%, #450a0a 100%)',
    icon: 'pi pi-exclamation-triangle',
    caption: 'No pasó inspección',
  },
  INSPECCIONANDO: {
    label: 'Inspeccionando',
    badge: 'Inspeccionando',
    color: '#94a3b8',
    gradient: 'linear-gradient(160deg, #5e6878 0%, #4c5563 100%)',
    icon: 'pi pi-check-square',
    caption: 'Inspección en curso',
  },
};

// Alias de estados con nomenclatura alterna que comparten diseño.
ROOM_STATES['LIMPIEZA_EN_ESPERA'] = ROOM_STATES['CLEANING'];

export function roomState(status: RoomStatus | string): RoomStateConfig {
  return ROOM_STATES[status] ?? ROOM_STATES['INSPECCIONANDO'];
}
