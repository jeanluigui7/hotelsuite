export type RoomStatus =
  | 'FREE'
  | 'OCCUPIED'
  | 'CLEANING'
  | 'MAINTENANCE'
  | 'RESERVADA'
  | 'LIMPIEZA_SOLICITADA'
  | 'LIMPIEZA_EN_CURSO'
  | 'REQUIERE_REPASO';

/** Etiqueta del tipo de documento para mostrar en tarjetas y folios. */
export const DOC_TYPE_LABEL: Record<string, string> = {
  DNI: 'DNI',
  RUC: 'RUC',
  PASAPORTE: 'Pasaporte',
  CE: 'Carné de Extranjería',
  DNI_EXT: 'DNI Extranjero',
};
/** "DNI 12345678" · "Pasaporte X123" — tipo + número. */
export function docLabel(type?: string | null, num?: string | null): string {
  const t = type ? (DOC_TYPE_LABEL[type] ?? type) : 'DNI';
  return `${t} ${num ?? '—'}`.trim();
}
/** Nacionalidad a mostrar: la registrada; si falta, "Peruana" para documentos nacionales
 *  (DNI/RUC) y "Extranjera" para documentos de extranjero (Pasaporte/CE/DNI Extranjero). */
export function natLabel(type?: string | null, nationality?: string | null): string {
  if (nationality && nationality.trim()) return nationality.trim();
  return type === 'DNI' || type === 'RUC' || !type ? 'Peruana' : 'Extranjera';
}

export interface ActiveStay {
  id: string;
  guestName: string;
  documentType?: string | null;
  documentNumber?: string | null;
  nationality?: string | null;
  phone?: string | null;
  guestCount?: number;
  checkInAt: string;
  plannedCheckoutAt: string;
  durationMinutes?: number;
  priceAgreed: string | number;
  balanceDue?: string | number | null;
  pending?: number;
  consumosTotal?: number;
  vehiclePlate?: string | null;
  renewed?: boolean;
  renewalCount?: number;
  cleaningRequested?: boolean;
  renewalCleaningStatus?: string; // NONE | SOLICITADA | EN_CURSO
  renewalCleaningStep?: number;
  renewalCleaningTotal?: number;
  // Resumen de servicios incluidos (beneficio del período vigente o próximo programado).
  benefit?: BenefitSummary | null;
}

export interface BenefitSummary {
  serviceName: string;
  date: string;
  scheduleFrom?: string | null;
  scheduleTo?: string | null;
  includedQty: number;
  deliveredQty: number;
  pendingQty: number;
  availableQty: number;
  scheduled: boolean;
  multiple: boolean;
}

export interface CheckoutSummary {
  balanceDue: number;
  salesPending: number;
  total: number;
  lateHours: number;
  lateCharge: number;
  plannedCheckoutAt: string;
  totalWithLate: number;
  // Estado del frigobar para el PRE CHECK-OUT (solo SIN_REVISAR bloquea "Continuar").
  frigobar?: {
    enabled: boolean;
    status: 'NO_APLICA' | 'SIN_REVISAR' | 'REVISADO' | 'CONSUMO_REGISTRADO' | 'PAGADO';
    consumido?: number;
    pendiente?: number;
  };
}

export interface RoomMapItem {
  id: string;
  number: string;
  floor?: string | null;
  tower?: string | null;
  status: RoomStatus;
  roomType: { id: string; name: string };
  attributes?: { name: string; icon?: string | null; source?: 'TYPE' | 'ROOM' }[];
  notes?: string | null;
  imageUrl?: string | null;
  frigobarEnabled?: boolean;
  // Reposición de frigobar pendiente por falta de stock (la habitación NO se bloquea).
  frigobarReposition?: { reviewId: string; stayId: string; pending: { name: string; qty: number }[]; count: number } | null;
  // Bloqueo por falla crítica sin resolver (no se puede alquilar).
  blocked?: boolean;
  // Resumen de fallas abiertas para el banner de la card.
  faults?: { open: number; critical: number; intermedia: number; leve: number; topSeverity: 'LEVE' | 'INTERMEDIA' | 'CRITICA' | null; label: string | null } | null;
  activeStay: ActiveStay | null;
  /** R3 · reserva próxima o retrasada asignada a la habitación (tolerancia de llegada). */
  reservaProxima?: ReservaProxima | null;
}

/** Reserva asignada que se muestra en la card (aviso próximo, protección y condición). */
export interface ReservaProxima {
  reservationId: string;
  /** FASE 2 · unidad (ReservationRoom) asignada a esta habitación (Confirmar llegada). */
  unitId: string;
  codigo: string;
  cliente: string;
  entradaAt: string;
  toleranciaMin: number;
  estado: 'PROXIMA' | 'EN_TOLERANCIA' | 'TOLERANCIA_AGOTADA';
  minutosRetraso: number;
  limiteAt: string;
  estadoReserva: string;
  saldo: number;
  salidaAt: string;
  duracionMin: number;
  modalidad: string;
  total: number;
  pagado: number;
  pctAbonado: number;
  minimoPct: number;
  abonoInsuficiente: boolean;
  /** LLEGADA_RETRASADA: superó la tolerancia sin ingresar (solo visual; el No show es una acción manual). */
  condicion: 'CONFIRMADA' | 'CON_ANTICIPO' | 'TENTATIVA' | 'LLEGADA_RETRASADA';
  proteccionDesde: string;
  /** Desde entrada − margen de protección: la habitación libre se muestra RESERVADA. */
  protegida: boolean;
  proteccionMin: number;
}

export interface Room {
  id: string;
  number: string;
  floor?: string | null;
  status: RoomStatus;
  roomTypeId: string;
  roomType: { id: string; name: string };
  notes?: string | null;
}

export interface RoomUpsert {
  roomTypeId: string;
  number: string;
  floor?: string;
  notes?: string;
  imageUrl?: string;
  frigobarEnabled?: boolean;
}

export interface NewGuestInput {
  documentType: 'DNI' | 'RUC' | 'PASAPORTE' | 'CE' | 'DNI_EXT';
  documentNumber: string;
  firstName: string;
  lastName?: string;
  phone?: string;
  email?: string;
  nationality?: string;
  documentPhotoUrl?: string;
}

export interface CheckInInput {
  roomId: string;
  rateId?: string; // opcional: si no viene es "Tarifa personalizada"
  tierId?: string | null;
  guestId?: string;
  newGuest?: NewGuestInput;
  additionalGuestIds: string[];
  adults: number;
  children: number;
  vehiclePlate?: string;
  notes?: string;
  nights?: number;
  priceOverride?: number;
  earlyCheckin?: boolean;
  customCheckoutAt?: string;
  /** Reserva que se cumple (exime el bloqueo por margen de esa reserva). */
  reservationId?: string;
  /** Autorización Admin/Gerente para usar personalizada bloqueada (motivo obligatorio). */
  customRateReason?: string;
  /** R1-B3 · Cobro en la misma operación (el servidor arma el saldo de la tarifa y valida el ingreso). */
  sale?: {
    items: { productId?: string; description?: string; unitPrice?: number; quantity: number }[];
    payments: { method: string; amount: number; reference?: string }[];
    sourceArea?: 'PRODUCTS' | 'RECEPTION' | 'FRIGOBAR';
    opToken?: string;
  };
  /** R1-B3 · Abono de la reserva a aplicar en esta habitación (personalizado; sin valor = proporcional). */
  reservationCredit?: number;
}

export type ReservationStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'FULFILLED';

export interface Reservation {
  id: string;
  roomType: { id: string; name: string };
  room?: { id: string; number: string } | null;
  guestId?: string | null;
  guestName?: string | null;
  phone?: string | null;
  expectedCheckInAt: string;
  durationMinutes: number;
  adults: number;
  children: number;
  status: ReservationStatus;
  notes?: string | null;
}

export interface Observation {
  id: string;
  room?: { id: string; number: string } | null;
  title?: string | null;
  body: string;
  status: 'OPEN' | 'RESOLVED';
  createdAt: string;
}

export interface ConciergeRequest {
  id: string;
  room?: { id: string; number: string } | null;
  guestName?: string | null;
  category?: string | null;
  description: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  createdAt: string;
}

export type FaultSeverity = 'LEVE' | 'INTERMEDIA' | 'CRITICA';

export interface Maintenance {
  id: string;
  roomId?: string | null;
  roomNumber?: string | null;
  title: string;
  description?: string | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  cost?: string | number | null;
  scheduledAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  // Falla reportada (catálogo)
  faultTypeId?: string | null;
  category?: string | null;
  categoryLabel?: string | null;
  faultLabel?: string | null;
  severity?: FaultSeverity;
  photo?: string | null;
  // Reporte / resolución
  createdByUserId?: string | null;
  reporterName?: string | null;
  resolvedAt?: string | null;
  resolvedByUserId?: string | null;
  resolverName?: string | null;
  repairedBy?: string | null;
  resolutionNotes?: string | null;
  resolutionPhoto?: string | null;
}

/** Catálogo de fallas agrupado para el modal "Reportar falla". */
export interface FaultCatalogCategory {
  category: string;
  categoryLabel: string;
  fallas: { id: string; label: string; severity: FaultSeverity }[];
}

/** Una línea del formulario "Reportar falla". */
export interface ReportFaultLine {
  faultTypeId?: string | null;
  category?: string | null;
  categoryLabel?: string | null;
  faultLabel?: string | null;
  severity?: FaultSeverity;
  observation?: string;
  photo?: string | null;
}

export interface ReportFaultsResult {
  items: Maintenance[];
  blocked: boolean;
  roomStatus: string | null;
}

/** Datos para resolver una falla (trabajo realizado). */
export interface ResolveFaultInput {
  resolutionNotes: string;
  repairedBy?: string;
  resolutionPhoto?: string | null;
  cost?: number;
  status: 'DONE' | 'CANCELLED';
}

export interface MaintenanceUpsert {
  roomId?: string | null;
  title: string;
  description?: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  cost?: number;
  /** Mantenimiento crítico: bloquea la habitación hasta resolverlo. */
  critical?: boolean;
}

export interface Revision {
  id: string;
  roomId: string;
  roomNumber: string;
  notes?: string | null;
  status: 'PENDING' | 'OK' | 'ISSUE';
  createdAt: string;
}

export interface RevisionUpsert {
  roomId: string;
  notes?: string;
  status: 'PENDING' | 'OK' | 'ISSUE';
}

export interface HousekeepingTask {
  id: string;
  roomId: string;
  roomNumber: string;
  assignedToUserId?: string | null;
  assignedToName?: string | null;
  status: 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'INSPECTED';
  result: 'PENDING' | 'APPROVED' | 'REJECTED';
  notes?: string | null;
  completedAt?: string | null;
  inspectedAt?: string | null;
  createdAt: string;
  inspections: { checklistItemId: string; passed: boolean; note?: string | null }[];
}

export interface ConsumptionInput {
  productId: string;
  warehouseId: string;
  quantity: number;
}

export interface InspectInput {
  approved: boolean;
  items: { checklistItemId: string; passed: boolean; note?: string }[];
}

export interface Stay {
  id: string;
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  room: { id: string; number: string; floor?: string | null };
  guest: { id: string; firstName: string; lastName?: string | null; documentNumber: string };
  rate?: { id: string; label: string } | null;
  tier?: { id: string; name: string } | null;
  checkInAt: string;
  plannedCheckoutAt: string;
  checkOutAt?: string | null;
  durationMinutes: number;
  priceAgreed: string | number;
  adults: number;
  children: number;
  notes?: string | null;
  additionalGuests: { id: string; name: string }[];
}
