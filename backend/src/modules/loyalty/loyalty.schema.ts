import { z } from 'zod';
import { paginationSchema } from '../../shared/pagination';
import { MOVEMENT_STATUSES, MOVEMENT_TYPES, ORIGIN_TYPES } from './loyalty.constants';

/** Filtros del historial de puntos (mismo esquema para el submenú y la ficha del cliente). */
export const listMovementsQuerySchema = paginationSchema.extend({
  guestId: z.string().trim().min(1).max(60).optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  originType: z.enum(ORIGIN_TYPES).optional(),
  status: z.enum(MOVEMENT_STATUSES).optional(),
  // Sucursal de ORIGEN del movimiento. No se llama `branchId`: ese parámetro lo agrega el
  // interceptor del frontend a toda petición (sucursal activa) y filtraría el saldo global.
  originBranchId: z.string().trim().min(1).max(60).optional(),
  /** Usuario responsable; `SYSTEM` = movimientos automáticos del sistema. */
  userId: z.string().trim().min(1).max(60).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
export type ListMovementsQuery = z.infer<typeof listMovementsQuerySchema>;
/** Solo los filtros (indicadores y exportación no paginan). */
export type MovementFilters = Omit<ListMovementsQuery, 'page' | 'pageSize' | 'sortBy' | 'sortDir'>;
