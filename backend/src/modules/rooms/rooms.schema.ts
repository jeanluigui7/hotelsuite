import { z } from 'zod';

export const createRoomSchema = z.object({
  roomTypeId: z.string().min(1),
  number: z.string().min(1).max(20),
  floor: z.string().max(20).optional().or(z.literal('')),
  tower: z.string().max(40).optional().or(z.literal('')),
  notes: z.string().max(300).optional().or(z.literal('')),
  imageUrl: z.string().max(500_000).optional().or(z.literal('')),
  frigobarEnabled: z.coerce.boolean().optional(),
  // Subalmacén de ropa (piso/torre) del que la habitación jala su inventario. null = sin asignar.
  subWarehouseId: z.string().min(1).nullable().optional(),
});

/**
 * Ajustes de atributos de la habitación sobre los heredados de su tipo (ids del menú Atributos).
 * add = atributos propios; remove = heredados desactivados. Reemplaza los ajustes anteriores.
 */
export const roomAttributesSchema = z.object({
  add: z.array(z.string().min(1)).max(100),
  remove: z.array(z.string().min(1)).max(100),
});

export const updateRoomSchema = createRoomSchema.partial().extend({ attributes: roomAttributesSchema.optional() });

// Manual status changes never set OCCUPIED (that happens via check-in).
export const changeRoomStatusSchema = z.object({
  status: z.enum(['FREE', 'CLEANING', 'MAINTENANCE', 'RESERVADA', 'LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO']),
});

export type CreateRoomDto = z.infer<typeof createRoomSchema>;
export type UpdateRoomDto = z.infer<typeof updateRoomSchema>;
export type RoomAttributesDto = z.infer<typeof roomAttributesSchema>;
export type ChangeRoomStatusDto = z.infer<typeof changeRoomStatusSchema>;
