export interface RoomAttribute {
  id: string;
  name: string;
  icon?: string | null;
  status: string;
}

export interface RoomTypeAttributeRef {
  id: string;
  name: string;
  icon?: string | null;
}

export interface RoomType {
  id: string;
  name: string;
  description?: string | null;
  capacity: number;
  basePrice?: string | number | null;
  extraHourPrice?: string | number | null;
  status: string;
  rateCount: number;
  attributeIds: string[];
  attributes: RoomTypeAttributeRef[];
}

export interface ClientTier {
  id: string;
  name: string;
  discountPercent: string | number;
  description?: string | null;
  status: string;
}

export type DocumentType = 'DNI' | 'CE' | 'PASAPORTE' | 'RUC';

export interface Guest {
  id: string;
  documentType: DocumentType;
  documentNumber: string;
  firstName: string;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  nationality?: string | null;
  notes?: string | null;
  status: string;
}

export interface RateIncludedService {
  id?: string;
  conceptId: string;
  quantity: number;
  assignment: 'PER_ROOM' | 'PER_PERSON';
  frequency: 'PER_STAY' | 'PER_NIGHT';
  availability: 'SAME_DAY' | 'NEXT_MORNING';
  scheduleFrom?: string | null;
  scheduleTo?: string | null;
  place: 'ROOM' | 'DINING' | 'BOTH';
}

export interface Rate {
  id: string;
  roomTypeId: string;
  roomType?: { id: string; name: string };
  label: string;
  durationMinutes: number;
  price: string | number;
  pernocta?: boolean;
  special?: boolean;
  status: string;
  includedServices?: RateIncludedService[];
}

export interface CustomRate {
  id: string;
  roomTypeId: string;
  tierId?: string | null;
  roomType?: { id: string; name: string };
  tier?: { id: string; name: string } | null;
  label: string;
  durationMinutes: number;
  price: string | number;
  validFrom?: string | null;
  validTo?: string | null;
  status: string;
}

export interface AreaSubWarehouse {
  id: string;
  name: string;
  coverageType: string;
  roomCount: number;
  status: string;
}
export interface Area {
  id: string;
  name: string;
  description?: string | null;
  type?: string;
  managesSubwarehouses?: boolean;
  managesFloors?: boolean;
  warehouseId?: string | null;
  warehouse?: { id: string; name: string; type: string } | null;
  subWarehouses?: AreaSubWarehouse[];
  coveredRooms?: number;
  itemCount?: number;
  status: string;
}

export interface InventoryCategory {
  id: string;
  name: string;
  type?: string | null; // CLOTHING | AMENITY | PRODUCT | CLEANING_SUPPLY | null (sin clasificar)
  description?: string | null;
  status: string;
  sizes?: string[]; // tamaños configurados (solo categorías tipo Ropa)
}

export type ItemKind = 'CHECKIN' | 'RATE' | 'SERVICE_PENALTY' | 'MAINTENANCE';

export interface Item {
  id: string;
  kind: ItemKind;
  name: string;
  description?: string | null;
  price?: string | number | null;
  status: string;
}

export interface Schedule {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  daysOfWeek: number[];
  status: string;
}

export interface ChecklistItem {
  id: string;
  name: string;
  status: string;
}

export interface LaundryMachine {
  id: string;
  name: string;
  capacity?: string | null;
  status: 'available' | 'busy' | 'maintenance';
}
