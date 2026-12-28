export interface Product {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null; // legacy: primer código (compatibilidad)
  barcodes?: string[] | null; // todos los códigos de barras del producto
  imageUrl?: string | null;
  brand?: string | null;
  reusable?: boolean;
  productType?: string;
  unit?: string;
  igvType?: string;
  igvPercent?: string | number;
  taxable?: boolean;
  category?: { id: string; name: string } | null;
  categoryId?: string | null;
  salePrice: string | number;
  cost?: string | number | null;
  reorderPoint: number;
  receptionReorderPoint?: number;
  status: string;
  receptionEnabled?: boolean; // participa del flujo de Recepción (stock + venta)
  frigobarEnabled?: boolean; // participa del flujo de Frigobar (Productos Limpieza + dotación)
  unitsPerPackage?: number; // cantidad por paquete (solo para Ingresar productos)
  stock: number;
  warehouseId?: string;
}

export interface ProductUpsert {
  name: string;
  sku?: string;
  barcode?: string; // legacy
  barcodes?: string[]; // varios códigos por producto
  imageUrl?: string;
  brand?: string;
  reusable?: boolean;
  productType?: string;
  unit?: string;
  igvType?: string;
  igvPercent?: number;
  taxable?: boolean;
  categoryId?: string | null;
  salePrice: number;
  cost?: number;
  reorderPoint?: number;
  receptionReorderPoint?: number;
  status: 'active' | 'inactive';
  receptionEnabled?: boolean;
  frigobarEnabled?: boolean;
  unitsPerPackage?: number; // cantidad por paquete (solo para Ingresar productos)
  stock?: number;
  initialWarehouseId?: string;
}

export type WarehouseType = 'PRODUCTS' | 'CLOTHING' | 'RECEPTION' | 'CLEANING' | 'LAUNDRY' | 'AMENITIES';

export interface Warehouse {
  id: string;
  name: string;
  type: WarehouseType;
  status: string;
}

export interface InventoryMovement {
  id: string;
  type: string;
  productName: string;
  warehouseName: string;
  relatedWarehouseName?: string | null;
  quantity: number;
  unitCost?: string | number | null;
  reference?: string | null;
  createdAt: string;
}

export interface WarehouseStockItem {
  productId: string;
  name: string;
  sku?: string | null;
  quantity: number;
  reorderPoint: number;
  belowReorder: boolean;
}

export interface WarehouseStock {
  warehouse: { id: string; name: string; type: WarehouseType };
  items: WarehouseStockItem[];
}

export interface InventoryConfig {
  defaultWarehouseId: string | null;
  defaultReorderPoint: number;
  lowStockAlert: boolean;
}
