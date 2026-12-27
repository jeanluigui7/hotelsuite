import { z } from 'zod';

export const createGuestSchema = z.object({
  documentType: z.enum(['DNI', 'CE', 'PASAPORTE', 'RUC']).default('DNI'),
  documentNumber: z.string().min(3).max(20),
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).optional().or(z.literal('')),
  phone: z.string().max(30).optional().or(z.literal('')),
  email: z.string().email().max(160).optional().or(z.literal('')),
  notes: z.string().max(500).optional().or(z.literal('')),
  status: z.enum(['active', 'inactive']).default('active'),
});

export const updateGuestSchema = createGuestSchema.partial();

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
