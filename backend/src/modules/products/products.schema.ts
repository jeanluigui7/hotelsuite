import { z } from 'zod';

export const createProductSchema = z.object({
  name: z.string().min(1).max(150),
  categoryId: z.string().min(1).optional().nullable(),
  sku: z.string().max(60).optional().or(z.literal('')),
  barcode: z.string().max(60).optional().or(z.literal('')), // legacy: un solo código (pantallas antiguas)
  barcodes: z.array(z.string().max(60)).optional(), // varios códigos por producto (sabores/presentaciones)
  imageUrl: z.string().optional().or(z.literal('')),
  brand: z.string().max(120).optional().or(z.literal('')),
  reusable: z.coerce.boolean().optional().default(false),
  productType: z.string().max(30).optional().default('PRODUCTO'),
  unit: z.string().max(10).optional().default('NIU'),
  igvType: z.string().max(20).optional().default('GRAVADO'),
  igvPercent: z.coerce.number().min(0).max(100).optional().default(18),
  taxable: z.coerce.boolean().optional().default(true),
  salePrice: z.coerce.number().min(0),
  cost: z.coerce.number().min(0).optional(),
  reorderPoint: z.coerce.number().int().min(0).default(0),
  receptionReorderPoint: z.coerce.number().int().min(0).optional().default(0),
  status: z.enum(['active', 'inactive']).default('active'),
  // Uso del producto (independiente de "activo"): flujos de Recepción y/o Frigobar.
  receptionEnabled: z.coerce.boolean().optional(),
  frigobarEnabled: z.coerce.boolean().optional(),
  // Cantidad por paquete (solo para Ingresar productos). Entero positivo; por defecto 1.
  unitsPerPackage: z.coerce.number({ invalid_type_error: 'La cantidad por paquete debe ser un número' }).int('La cantidad por paquete debe ser un número entero').min(1, 'La cantidad por paquete debe ser al menos 1').max(10000).optional(),
  stock: z.coerce.number().int().min(0).default(0),
  // Área inicial: almacén donde se coloca el stock inicial (por defecto, el de productos).
  initialWarehouseId: z.string().min(1).optional(),
});

export const updateProductSchema = createProductSchema.partial();

export type CreateProductDto = z.infer<typeof createProductSchema>;
export type UpdateProductDto = z.infer<typeof updateProductSchema>;
