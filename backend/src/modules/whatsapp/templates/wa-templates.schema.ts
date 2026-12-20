import { z } from 'zod';

export const CONTEXTS = ['ACTIVE', 'INACTIVE', 'BOTH'] as const;
export const SHORTCUT_TYPES = ['TEMPLATE', 'CATEGORY', 'ACTION'] as const;
export const SHORTCUT_ACTIONS = ['WIFI', 'CHECKOUT', 'INVOICES'] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

// ---------- Categorías ----------
export const categorySchema = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre de la categoría.').max(80),
  active: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
});
export type CategoryDto = z.infer<typeof categorySchema>;

// ---------- Plantillas ----------
export const templateListSchema = z.object({
  q: z.string().trim().max(80).optional(),
  categoryId: z.string().uuid().optional(),
  status: z.enum(['all', 'active', 'inactive']).default('all'),
});

export const templateSchema = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre de la plantilla.').max(120),
  categoryId: z.string().uuid().nullable().optional(),
  description: optText(500),
  body: optText(4000),
  context: z.enum(CONTEXTS).default('BOTH'),
  active: z.boolean().default(true),
});
export type TemplateDto = z.infer<typeof templateSchema>;

export const assetUploadSchema = z.object({
  name: z.string().trim().max(180).optional(),
  mime: z.string().trim().max(120),
  data: z.string().min(1).max(7_500_000), // base64 de hasta 5 MB
  caption: optText(1000),
});

export const assetsOrderSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), caption: optText(1000) })).max(10),
});

export const testSendSchema = z.object({
  phone: z.string().trim().min(6).max(30),
  countryCode: z.string().trim().regex(/^\+?\d{1,4}$/).optional(),
  batchId: z.string().uuid(),
});

// ---------- Atajos ----------
export const shortcutSchema = z
  .object({
    label: z.string().trim().min(1, 'Escribe el nombre visible.').max(40),
    icon: z.string().trim().regex(/^pi-[a-z0-9-]+$/, 'Ícono no válido.').max(40),
    context: z.enum(CONTEXTS),
    active: z.boolean().default(true),
    inMore: z.boolean().default(false),
    actionType: z.enum(SHORTCUT_TYPES),
    templateId: z.string().uuid().nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    action: z.enum(SHORTCUT_ACTIONS).nullable().optional(),
    roleIds: z.array(z.string().uuid()).max(50).default([]),
  })
  .refine((d) => (d.actionType === 'TEMPLATE' ? !!d.templateId : d.actionType === 'CATEGORY' ? !!d.categoryId : !!d.action), {
    message: 'Elige la plantilla, la categoría o la acción del atajo.',
  });
export type ShortcutDto = z.infer<typeof shortcutSchema>;

export const shortcutOrderSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), inMore: z.boolean() })).min(1).max(100),
});

// ---------- Envío desde el chat ----------
const partSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('TEXT'), body: z.string().trim().min(1, 'Hay un texto vacío.').max(4000) }),
  z.object({ type: z.literal('FILE'), assetId: z.string().uuid(), caption: optText(1000) }),
]);

export const sendTemplateSchema = z
  .object({
    /** Identificador del envío generado al abrir la vista previa: repetirlo NO duplica mensajes. */
    batchId: z.string().uuid(),
    templateId: z.string().uuid().optional(),
    action: z.enum(SHORTCUT_ACTIONS).optional(),
    parts: z.array(partSchema).min(1, 'No hay nada que enviar.').max(11),
  })
  .refine((d) => !!d.templateId !== !!d.action, { message: 'Indica la plantilla o la acción.' });
export type SendTemplateDto = z.infer<typeof sendTemplateSchema>;
