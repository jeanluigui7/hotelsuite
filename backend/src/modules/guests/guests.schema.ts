import { z } from 'zod';
import { paginationSchema } from '../../shared/pagination';

export const createGuestSchema = z.object({
  documentType: z.enum(['DNI', 'CE', 'PASAPORTE', 'RUC']).default('DNI'),
  documentNumber: z.string().min(3).max(20),
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).optional().or(z.literal('')),
  phone: z.string().max(30).optional().or(z.literal('')),
  email: z.string().email().max(160).optional().or(z.literal('')),
  nationality: z.string().max(80).optional().or(z.literal('')),
  notes: z.string().max(500).optional().or(z.literal('')),
  status: z.enum(['active', 'inactive']).default('active'),
});

export const updateGuestSchema = createGuestSchema.partial();

/** Listado de Clientes: paginación + filtros (estado, nivel de fidelización, disponibilidad de puntos). */
export const listGuestsQuerySchema = paginationSchema.extend({
  status: z.enum(['active', 'inactive', 'blacklisted']).optional(),
  tierId: z.string().trim().min(1).max(60).optional(),
  hasPoints: z.enum(['yes', 'no']).optional(),
});
export type ListGuestsQuery = z.infer<typeof listGuestsQuerySchema>;

/** Agregar a Lista Negra: motivo obligatorio. Modo opcional (por defecto AVISO). */
export const blacklistGuestSchema = z.object({
  reason: z.string().min(3, 'Indica el motivo del bloqueo').max(500),
  mode: z.enum(['AVISO', 'BLOQUEO']).default('AVISO'),
});

/** Cambiar solo el modo de la lista negra de un cliente (administración). */
export const blacklistModeSchema = z.object({
  mode: z.enum(['AVISO', 'BLOQUEO']),
});

export type CreateGuestDto = z.infer<typeof createGuestSchema>;
export type UpdateGuestDto = z.infer<typeof updateGuestSchema>;
export type BlacklistGuestDto = z.infer<typeof blacklistGuestSchema>;
export type BlacklistModeDto = z.infer<typeof blacklistModeSchema>;

/** Búsqueda por documento (PMS → RENIEC/SUNAT) para el asistente de reservas. */
export const documentLookupQuerySchema = z.object({
  documentType: z.string().trim().min(1).max(20),
  documentNumber: z.string().trim().min(4).max(40),
});
