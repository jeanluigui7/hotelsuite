import { z } from 'zod';

/**
 * Cuerpo del cierre forzado de una sesión (herramienta administrativa USUARIOS).
 * - mode SESSION (Modo A): invalida solo ese dispositivo.
 * - mode TURN   (Modo B): cierra el turno operativo del usuario y todas sus sesiones.
 * El motivo es OBLIGATORIO (queda en el Historial de actividades y en la huella de caja).
 */
export const forceCloseSchema = z.object({
  mode: z.enum(['SESSION', 'TURN']),
  reason: z.string().trim().min(3, 'Indica el motivo del cierre forzado.').max(300),
});

export type ForceCloseDto = z.infer<typeof forceCloseSchema>;
