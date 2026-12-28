/**
 * Catálogos del programa de fidelización (Club RIZZOS). Los códigos son estables (se guardan en BD);
 * las etiquetas son solo para la UI.
 */
export const MOVEMENT_TYPES = ['ACCUMULATION', 'REDEMPTION', 'BONUS', 'EXPIRATION', 'REVERSAL', 'ADJUSTMENT', 'RESET'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MOVEMENT_TYPE_LABEL: Record<MovementType, string> = {
  ACCUMULATION: 'Acumulación',
  REDEMPTION: 'Canje',
  BONUS: 'Bonificación',
  EXPIRATION: 'Vencimiento',
  REVERSAL: 'Reversión',
  ADJUSTMENT: 'Ajuste manual',
  RESET: 'Reinicio administrativo',
};

/** Origen de la operación (5.3). Ninguno está conectado aún con las operaciones reales del PMS. */
export const ORIGIN_TYPES = [
  'RENTAL', 'RENEWAL', 'RESERVATION', 'PRODUCT_SALE', 'SERVICE', 'PROMOTION', 'REWARD', 'ADMIN_ADJUSTMENT', 'EXPIRATION', 'VOID', 'PROGRAM',
] as const;
export type OriginType = (typeof ORIGIN_TYPES)[number];

export const ORIGIN_TYPE_LABEL: Record<OriginType, string> = {
  RENTAL: 'Alquiler',
  RENEWAL: 'Renovación',
  RESERVATION: 'Reserva',
  PRODUCT_SALE: 'Venta de productos',
  SERVICE: 'Servicio adicional',
  PROMOTION: 'Promoción',
  REWARD: 'Recompensa',
  ADMIN_ADJUSTMENT: 'Ajuste administrativo',
  EXPIRATION: 'Vencimiento',
  VOID: 'Anulación',
  PROGRAM: 'Programa (administración)',
};

export const MOVEMENT_STATUSES = ['CONFIRMED', 'REVERSED'] as const;
export type MovementStatus = (typeof MOVEMENT_STATUSES)[number];
export const MOVEMENT_STATUS_LABEL: Record<MovementStatus, string> = { CONFIRMED: 'Confirmado', REVERSED: 'Revertido' };

/** Tipos que generan un LOTE de puntos (entradas con saldo restante y posible vencimiento). */
export const LOT_TYPES: readonly MovementType[] = ['ACCUMULATION', 'BONUS', 'ADJUSTMENT'];

export const REWARD_TYPES = ['POINTS_TO_CASH', 'FIXED_DISCOUNT', 'PERCENT_DISCOUNT', 'FREE_PRODUCT', 'EXTRA_TIME', 'FREE_STAY', 'OTHER'] as const;
export type RewardType = (typeof REWARD_TYPES)[number];

export const PROMOTION_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const;
export const PROMOTION_CHANNELS = ['LANDING', 'RECEPTION', 'WHATSAPP'] as const;

/** Claves de Setting. */
export const LOYALTY_CONFIG_KEY = 'loyalty.config'; // global (branchId NULL)
export const LOYALTY_BRANCH_KEY = 'loyalty.branch'; // por sucursal
export const LOYALTY_MASTER_KEY = 'loyalty.masterKey'; // global; solo el hash
