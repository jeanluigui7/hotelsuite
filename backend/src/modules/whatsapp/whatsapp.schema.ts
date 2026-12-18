import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(''));

export const createInstanceSchema = z.object({
  name: z.string().trim().min(1, 'Ingresa el nombre de la instancia').max(120),
  provider: z.string().min(1).default('mock'),
  description: optionalText(300),
  /** Mock: número de prueba. Proveedores reales: el número lo confirma el proveedor al vincular. */
  phoneNumber: optionalText(30),
  active: z.boolean().default(true),
  // Campos técnicos de proveedores reales (Evolution). Nunca se recibe un secreto: solo la REFERENCIA.
  serverUrl: optionalText(300),
  externalName: optionalText(120),
  credentialRef: z.string().trim().max(80).regex(/^[A-Z0-9_]*$/, 'Usa el nombre de la variable de entorno (MAYÚSCULAS y _)').optional().or(z.literal('')),
  connectionMode: z.enum(['SIMULATED', 'QR', 'CLOUD']).optional(),
});
export const updateInstanceSchema = createInstanceSchema.partial();

export const setActiveSchema = z.object({ active: z.boolean() });

export const testMessageSchema = z.object({
  countryCode: z.string().trim().regex(/^\+?\d{1,4}$/, 'Código de país inválido').default('51'),
  number: z.string().trim().min(6, 'Ingresa el número de destino').max(20),
  body: z.string().trim().min(1, 'Escribe el mensaje').max(4000),
});

export const createTemplateSchema = z.object({
  name: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
  status: z.enum(['active', 'inactive']).default('active'),
});
export const updateTemplateSchema = createTemplateSchema.partial();

export const sendSchema = z.object({
  templateId: z.string().min(1).optional(),
  body: z.string().max(4000).optional(),
  to: z.string().min(3).max(30),
  countryCode: z.string().max(5).optional(),
  instanceId: z.string().min(1).optional(),
  variables: z.record(z.string(), z.string()).default({}),
});

export const notifyConfigSchema = z.object({
  adminPhone: z.string().max(30).optional().or(z.literal('')).transform((v) => v ?? ''),
});

export type CreateInstanceDto = z.infer<typeof createInstanceSchema>;
export type UpdateInstanceDto = z.infer<typeof updateInstanceSchema>;
export type TestMessageDto = z.infer<typeof testMessageSchema>;
export type CreateTemplateDto = z.infer<typeof createTemplateSchema>;
export type UpdateTemplateDto = z.infer<typeof updateTemplateSchema>;
export type SendDto = z.infer<typeof sendSchema>;

/** Recuperación manual de mensajes desde el proveedor (1 h a 7 días). */
export const syncInstanceSchema = z.object({ hours: z.coerce.number().int().min(1).max(168).default(72) });
