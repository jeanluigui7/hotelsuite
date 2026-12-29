export type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER' | 'YAPE' | 'PLIN' | 'OTHER' | 'WALLET' | 'VUELTO';

export interface CashSession {
  id: string;
  number?: number | null;
  status: 'OPEN' | 'CLOSED' | 'AJUSTADA';
  openingAmount: string | number;
  closingAmount?: string | number | null;
  expectedAmount?: string | number | null;
  openedAt: string;
  closedAt?: string | null;
  notes?: string | null;
}

/** Fila del listado de cajas (Finanzas › Cajas): incluye correlativo, usuarios y cuadre. */
export interface CashSessionRow {
  id: string;
  number: number | null;
  status: 'OPEN' | 'CLOSED' | 'AJUSTADA';
  openingAmount: number;
  closingAmount: number | null;
  expectedAmount: number | null;
  openedAt: string;
  closedAt: string | null;
  openedByName: string;
  closedByName: string | null;
  recaudacion?: number; // total económico real del turno (todos los conceptos y métodos)
  difference: number | null; // cuadre de EFECTIVO
  virtualPending?: number; // cuadre de VIRTUALES: esperado − verificado (0 = OK; >0 = falta verificar)
  virtualExpected?: number; // total esperado de medios virtuales del turno
  auditStatus?: 'PENDIENTE' | 'EN_PROCESO' | 'OBSERVADA' | 'AUDITADA'; // estado de auditoría administrativa
}

export interface CashSummary {
  byMethod: Record<string, number>;
  totalCollected: number;
  movementsIn?: number;
  movementsCashIn?: number; // ingresos SOLO en efectivo (Yape/virtuales excluidos)
  movementsOut?: number;
  expectedCash: number;
  salesCount: number;
}

export interface CashMovement {
  id: string;
  type: 'IN' | 'OUT';
  amount: string | number;
  concept: string;
  createdAt: string;
}

export interface SessionReport {
  session: CashSession;
  summary: CashSummary;
  movements: CashMovement[];
  byItem: { description: string; quantity: number; total: number }[];
  countedAmount?: string | number | null;
  difference: number | null;
}

export interface MovementInput {
  type: 'IN' | 'OUT';
  amount: number;
  concept: string;
  method?: 'CASH' | 'CARD' | 'TRANSFER' | 'YAPE' | 'PLIN' | 'OTHER' | 'WALLET';
  reference?: string;
  note?: string;
  category?: 'MOVEMENT' | 'EXTRAORDINARY';
  reason?: string;
}

export interface CashMovementRow {
  id: string;
  type: 'IN' | 'OUT';
  concept: string;
  amount: number;
  method: string;
  reference: string | null;
  note: string | null;
  category: string;
  createdAt: string;
  user: string | null;
  /** Anulado (se conserva para auditoría, fuera de los totales). */
  voided?: boolean;
}

export interface CashCurrent {
  session: CashSession | null;
  summary?: CashSummary;
  movements?: CashMovementRow[];
}

/** Detalle de un turno para el modal de caja (Finanzas › Cajas › Ver). */
export interface CashDetailMovement {
  id: string;
  saleId: string | null;
  time: string;
  type: 'HOSPEDAJE' | 'RENOVACION' | 'PRODUCTO' | 'SERVICIO' | 'INGRESO' | 'EGRESO' | 'DEUDA' | 'RESERVA';
  /** Nivel 1 (CONCEPTO): HOSPEDAJE | PRODUCTOS | SERVICIOS | AJUSTES | PENALIDADES. */
  concepto?: string;
  /** Nivel 2 (TIPO): CHECK-IN, RENOVACIÓN, VENTA DIRECTA, FRIGOBAR, INGRESO, ENTREGA DE VUELTO, … */
  tipo?: string;
  guest?: string | null;
  description: string;
  amount: number;
  method: string;
  courtesy?: boolean;
  modality?: string;
  status: 'NORMAL' | 'ANULADO';
  /** Ventas no registradas: estado de verificación (REGULARIZADA | POR_VERIFICAR | NO_COBRADA). */
  verify?: string | null;
  unregistered?: boolean;
  room?: string | null;
  stayId?: string | null;
  /** FASE 2 · movimientos de reservas/anticipos/devoluciones (type RESERVA): se gestionan desde la reserva. */
  reservationId?: string | null;
  reservationCode?: string | null;
  moneySource?: string | null;
  moneyId?: string | null;
  direction?: 'IN' | 'OUT';
  responsable?: string | null;
}

export interface RegularizacionesResumen {
  cobradas: { count: number; amount: number };
  noCobradas: { count: number; amount: number };
  porVerificar: { count: number; amount: number };
}

export interface DeudaPendiente {
  saleId: string;
  concepto: string;
  tipo: string;
  room: string | null;
  importe: number;
  time: string;
  estado: string;
  folio: string | null;
}

export interface CashDetail {
  session: {
    id: string;
    number: number | null;
    status: 'OPEN' | 'CLOSED' | 'AJUSTADA';
    openedAt: string;
    closedAt: string | null;
    openedByName: string;
    closedByName: string | null;
    openingAmount: number;
    closingAmount: number | null;
    pettyCashLeft?: number | null;
    denominations?: { value: number; qty: number }[] | null;
    auditStatus?: 'PENDIENTE' | 'EN_PROCESO' | 'OBSERVADA' | 'AUDITADA';
    auditedByName?: string | null;
    auditedAt?: string | null;
    auditObservation?: string | null;
  };
  cards: {
    ventasHospedaje: number;
    ventasProductos: number;
    serviciosOtros: number;
    deudasPendientes: number;
    efectivo: number;
    ajustes: number;
  };
  methodBar: { byMethod: Record<string, number>; ingresos: number; egresos: number; egresosVirtuales?: number; anulaciones: number; anulacionesMovimientos?: number; total: number };
  /** FASE 2 · recaudación anticipada de reservas/anticipos (− devoluciones) por método; ya incluida en byMethod/total, fuera de ventas de hospedaje. */
  reservas?: { total: number; ingresos: number; devoluciones: number; count: number; byMethod: Record<string, number> };
  movements: CashDetailMovement[];
  /** Detalle de pagos virtuales para el ticket físico (MEDIO/HORA/MONTO/CLI/CONC/COD + pago mixto). */
  virtualPayments?: CashVirtualPayment[];
  /** Huella de auditoría: intervenciones posteriores sobre la caja (correcciones, anulaciones, reaperturas). */
  interventions?: CashIntervention[];
  /** Etapa 4 — desglose de ventas no registradas (regularizaciones). Subconjunto informativo. */
  regularizaciones?: RegularizacionesResumen;
  /** Etapa 5 — obligaciones pendientes del turno al cierre (deudas). */
  deudas?: DeudaPendiente[];
  /** Desglose por categoría y método basado en pagos reales (cuadra con el total). */
  categories?: Record<'HOSPEDAJE' | 'PRODUCTO' | 'SERVICIO', { total: number; byMethod: Record<string, number> }>;
}

/** Detalle VER de un movimiento del feed (venta o movimiento de caja). */
export interface MovementDetail {
  kind: 'SALE' | 'MOVEMENT';
  id: string;
  time: string;
  status: string;
  user: string | null;
  sessionId: string | null;
  sessionNumber: number | null;
  history: MovementHistoryEntry[];
  // SALE
  total?: number;
  unregistered?: boolean;
  verifyStatus?: string | null;
  room?: string | null;
  guest?: string | null;
  folio?: string | null;
  items?: { id?: string; productId?: string | null; description: string; quantity: number; unitPrice: number; subtotal: number }[];
  payments?: { method: string; amount: number; code: string | null; time: string; commissionPct?: number | null; commission?: number | null; grossCharged?: number | null }[];
  // MOVEMENT
  type?: string;
  concept?: string;
  amount?: number;
  method?: string;
  reference?: string | null;
  note?: string | null;
  category?: string;
  voidReason?: string | null;
  voidedBy?: string | null;
  voidedAt?: string | null;
  /** FASE 2 · origen del movimiento en reservas (si aplica). */
  reservation?: {
    source: 'RESERVA' | 'ANTICIPO' | 'DEVOLUCION'; id: string; reservationId: string | null; code: string; client: string;
    kind: string; kindLabel: string; amount: number; method: string | null; verification: string | null;
    receivedBy: string | null; registeredBy: string | null; linkMode: string | null; linkModeLabel: string | null;
    regularizationReason: string | null; paidAt: string;
  } | null;
}

/** FASE 2 · cobros en efectivo de reservas/anticipos registrados por otro usuario, a confirmar por el dueño de la caja. */
export interface PendingReceiptItem {
  source: 'RESERVA' | 'ANTICIPO'; id: string; parentId: string; codigo: string; cliente: string; importe: number;
  medio: string; medioLabel: string; operacion: string | null; observacion: string | null; registradoPor: string | null; fecha: string;
}
export interface PendingReceipts {
  session: { id: string; number: number | null; ownerName: string | null } | null;
  canConfirm: boolean;
  items: PendingReceiptItem[];
  total: number;
}

export interface MovementHistoryEntry {
  id: string;
  type: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
  user: string | null;
}

export interface CashIntervention {
  id: string;
  type: 'CORRECTION' | 'VOID' | 'UNREGISTERED_SALE' | 'REOPEN';
  targetKind: 'MOVEMENT' | 'SALE' | 'PAYMENT' | 'SESSION';
  targetId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
  user: string | null;
}

export interface CashVirtualPayment {
  method: string;
  time: string;
  amount: number;
  client: string;
  concept: string;
  code: string;
  mixed: boolean;
}

export interface CloseResult {
  session: CashSession;
  summary: CashSummary;
  difference: number;
  /** FASE 2 · cobros en efectivo de reservas que quedaron sin confirmar (pasan a la bandeja). */
  pendingReceipts?: number;
}

export interface SaleItemInput {
  productId?: string;
  description?: string;
  quantity: number;
  unitPrice?: number;
}

export interface PaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string;
}

export interface CreateSaleInput {
  stayId?: string | null;
  guestId?: string | null;
  customerName?: string;
  items: SaleItemInput[];
  payments: PaymentInput[];
  /** Área de la que descuenta el stock: PRODUCTS (defecto) | RECEPTION | FRIGOBAR. */
  sourceArea?: 'PRODUCTS' | 'RECEPTION' | 'FRIGOBAR';
  /** Idempotency token of the operation (anti double-click / retry). */
  opToken?: string;
  /** External customer identified by document (no guestId): the backend finds or registers the Guest. */
  customerDocType?: GuestDocType;
  customerDocNumber?: string;
  customerFirstName?: string;
  customerLastName?: string;
}

/** Document types of an external customer (values stored in Guest.documentType). */
export type GuestDocType = 'DNI' | 'CE' | 'PASAPORTE';

/** Pending debts of an external customer (sales linked to the guest, without a stay). */
export interface GuestDebts {
  guest: { id: string; documentType: string; documentNumber: string; fullName: string; blacklisted: boolean };
  items: { id: string; createdAt: string; total: number; paid: number; balance: number; summary: string }[];
  total: number;
  /** Only in the payment response: amount collected by this operation. */
  collected?: number;
}

export interface PayGuestDebtsInput {
  guestId: string;
  payments: PaymentInput[];
  opToken?: string;
}

export interface FolioSeries {
  id: string;
  documentType: 'BOLETA' | 'FACTURA' | 'NOTE';
  series: string;
  currentNumber: number;
  status: string;
}

export interface Invoice {
  id: string;
  type: 'BOLETA' | 'FACTURA';
  folio: string;
  saleId?: string | null;
  customerName: string;
  customerDoc?: string | null;
  subtotal: string | number;
  taxAmount: string | number;
  total: string | number;
  status: 'ISSUED' | 'VOIDED';
  providerStatus?: string | null;
  providerRef?: string | null;
  issuedAt: string;
  notesCount: number;
}

export interface CreditDebitNote {
  id: string;
  type: 'CREDIT' | 'DEBIT';
  folio: string;
  reason: string;
  total: string | number;
  status: string;
  issuedAt: string;
  invoice?: { id: string; folio: string; type: string } | null;
}

export interface FiscalPanel {
  byType: { type: string; count: number; total: number; tax: number; base: number }[];
  notesByType: { type: string; count: number; total: number }[];
  issuedCount: number;
  voidedCount: number;
  totals: { total: number; tax: number; base: number };
}

export interface Sale {
  id: string;
  stayId?: string | null;
  guestId?: string | null;
  customerName?: string | null;
  total: string | number;
  paid: number;
  status: 'OPEN' | 'PAID' | 'CANCELLED';
  createdAt: string;
  items: { id: string; description: string; quantity: number; unitPrice: string | number; subtotal: string | number }[];
  payments: { id: string; method: string; amount: string | number; reference?: string | null }[];
}
