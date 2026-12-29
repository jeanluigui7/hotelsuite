/**
 * Modelo de UI del módulo de Reservas (ETAPA 1 — base visual).
 *
 * Estas interfaces describen la operación COMPLETA (varias habitaciones, huéspedes
 * por habitación, pagos parciales, anticipos, cochera, documentos, condiciones) aunque
 * el backend actual solo persista una reserva simple. No se diseña alrededor de una
 * sola habitación: `Reserva.habitaciones` es siempre una lista.
 *
 * `origin` aísla los datos: 'REAL' proviene del endpoint; 'DEMO' es un dato de
 * demostración en memoria (nunca se guarda ni toca caja). `persistencia` indica si la
 * operación se puede guardar íntegra con el backend actual o queda pendiente de conexión.
 */
import type { Reservation, ReservationStatus } from '../services/operations.models';

export type ReservaEstado =
  | 'TENTATIVA'
  | 'CONFIRMADA'
  | 'EN_ESTADIA'
  | 'FINALIZADA'
  | 'CANCELADA'
  | 'VENCIDA'
  | 'NO_SHOW';

/** Estado de pago frente al adelanto mínimo de las Políticas de reservas. */
export type PagoEstado = 'SIN_PAGO' | 'ABONO_INSUFICIENTE' | 'PARCIAL' | 'PAGADO' | 'DESCONOCIDO';
export type AsignacionEstado = 'SIN_ASIGNAR' | 'PARCIAL' | 'ASIGNADA';
export type Modalidad = 'HORAS' | 'PERNOCTE';
export type Origen = 'RECEPCION' | 'WHATSAPP' | 'TELEFONO_FIJO' | 'CELULAR' | 'WEB' | 'OTA' | 'OTRO';
export type DataOrigin = 'REAL' | 'DEMO';
export type Persistencia = 'CONECTADO' | 'PENDIENTE_CONEXION';
export type UnidadEstado = 'RESERVADA' | 'ASIGNADA' | 'EN_ESTADIA' | 'FINALIZADA' | 'CANCELADA';

export interface Severity {
  label: string;
  severity: 'warn' | 'success' | 'danger' | 'secondary' | 'info' | 'contrast';
}

export const RESERVA_ESTADO_META: Record<ReservaEstado, Severity> = {
  TENTATIVA: { label: 'Tentativa', severity: 'warn' },
  CONFIRMADA: { label: 'Confirmada', severity: 'success' },
  EN_ESTADIA: { label: 'En estadía', severity: 'info' },
  FINALIZADA: { label: 'Finalizada', severity: 'secondary' },
  CANCELADA: { label: 'Cancelada', severity: 'danger' },
  VENCIDA: { label: 'Vencida', severity: 'contrast' },
  NO_SHOW: { label: 'No se presentó', severity: 'danger' },
};

export const PAGO_ESTADO_META: Record<PagoEstado, Severity> = {
  SIN_PAGO: { label: 'Tentativa · sin abono', severity: 'secondary' },
  ABONO_INSUFICIENTE: { label: 'Abono insuficiente', severity: 'danger' },
  PARCIAL: { label: 'Pago parcial', severity: 'warn' },
  PAGADO: { label: 'Pago total', severity: 'success' },
  DESCONOCIDO: { label: 'Sin conexión', severity: 'contrast' },
};

export const ASIGNACION_META: Record<AsignacionEstado, Severity> = {
  SIN_ASIGNAR: { label: 'Sin asignar', severity: 'warn' },
  PARCIAL: { label: 'Parcialmente asignada', severity: 'info' },
  ASIGNADA: { label: 'Asignada', severity: 'success' },
};

export const ORIGEN_LABEL: Record<Origen, string> = {
  RECEPCION: 'Recepción',
  WHATSAPP: 'WhatsApp',
  TELEFONO_FIJO: 'Teléfono fijo',
  CELULAR: 'Celular',
  WEB: 'Web',
  OTA: 'OTA',
  OTRO: 'Otro',
};

export const MODALIDAD_LABEL: Record<Modalidad, string> = {
  HORAS: 'Por horas',
  PERNOCTE: 'Pernoctación',
};

export interface ReservaHuesped {
  uid: string;
  /** FASE 2 · cliente del PMS vinculado (servidor). */
  guestId?: string | null;
  firstName: string;
  lastName?: string;
  documentType?: string;
  documentNumber?: string;
  nationality?: string;
  phone?: string;
  /** Datos de identificación pendientes (se exigen antes del check-in). */
  pendiente?: boolean;
}

export interface ReservaHabitacion {
  /** Id local de la unidad solicitada (cada habitación pedida es una unidad). */
  uid: string;
  roomTypeId: string | null;
  roomTypeName?: string | null;
  /** Número asignado, o null = "Por asignar". */
  roomId?: string | null;
  roomNumber?: string | null;
  rateId?: string | null;
  rateLabel?: string | null;
  precio?: number | null;
  /** Pernocte: noches calculadas por el servidor y precio por noche (null = precio total pactado). */
  noches?: number | null;
  precioNoche?: number | null;
  guestsCount: number;
  adults?: number;
  children?: number;
  /** Atributos obligatorios (requisitos) vs. preferencias (deseables). */
  requisitos: string[];
  preferencias: string[];
  huespedes: ReservaHuesped[];
  estadoUnidad: UnidadEstado;
}

export interface ReservaCochera {
  requiere: boolean;
  vehiculos: number;
  estado: 'SOLICITADA' | 'CONFIRMADA';
  precio?: number | null;
  placas: string[];
}

export interface ReservaContacto {
  tipo: 'PERSONA' | 'EMPRESA';
  guestId?: string | null;
  documentType?: string;
  documentNumber?: string;
  nombre: string;
  telefono?: string;
  telefonoAlt?: string;
  email?: string;
  /** La persona que reserva también se hospeda (y en qué unidad). */
  seHospeda?: boolean;
  hospedajeRoomUid?: string | null;
}

export interface ReservaPago {
  id: string;
  importe: number;
  medio: string;
  /** Etiqueta del medio según el catálogo del PMS (servidor). */
  medioLabel?: string;
  destino?: string;
  fecha: string;
  operacion?: string;
  observacion?: string;
  tipo: 'RECIBIDO' | 'ANTICIPO_APLICADO';
  /** ETAPA 3: true si el pago se registró en una caja abierta; false = pendiente de conciliar. */
  conciliado?: boolean;
  /** R1-B4 · solo VERIFICADO cuenta como pagado. */
  estado?: PagoVerificacion;
  verificadoAt?: string | null;
  conciliadoAt?: string | null;
  anuladoAt?: string | null;
  motivoAnulacion?: string | null;
  /** FASE 2 · estado financiero frente a Caja (servidor). */
  estadoFinanciero?: EstadoFinancieroPago;
  /** FASE 2 · quién recibió físicamente el dinero. */
  receivedByName?: string | null;
  /** FASE 2 · caja en la que quedó (o está por confirmarse). */
  cashNumber?: number | null;
  regularizationReason?: string | null;
  cashLinkMode?: string | null;
}

/** FASE 2 · estado financiero de un pago de reserva / anticipo frente a Caja. */
export type EstadoFinancieroPago = 'POR_VERIFICAR' | 'POR_CONFIRMAR_CAJA' | 'VERIFICADO_SIN_CAJA' | 'VINCULADO_CAJA' | 'CONCILIADO' | 'ANULADO';
export const ESTADO_FINANCIERO_LABEL: Record<EstadoFinancieroPago, string> = {
  POR_VERIFICAR: 'Por verificar',
  POR_CONFIRMAR_CAJA: 'Por confirmar en caja',
  VERIFICADO_SIN_CAJA: 'Verificado sin caja',
  VINCULADO_CAJA: 'Vinculado a caja',
  CONCILIADO: 'Conciliado',
  ANULADO: 'Anulado',
};

/** R1-B4 · estado de verificación de un pago de reserva o anticipo. */
export type PagoVerificacion = 'POR_VERIFICAR' | 'VERIFICADO' | 'ANULADO';

/** R1-B4 · fila de la bandeja «Por conciliar». */
export interface ConciliacionItem {
  source: 'RESERVA' | 'ANTICIPO';
  id: string;
  parentId: string;
  codigo: string;
  cliente: string;
  importe: number;
  medio: string;
  medioLabel: string;
  efectivo: boolean;
  operacion: string | null;
  destino: string | null;
  observacion: string | null;
  fecha: string;
  estado: 'POR_VERIFICAR' | 'VERIFICADO';
  verificadoAt: string | null;
  verificadoPor: string | null;
  registradoPor: string | null;
  antiguedadHoras: number;
  /** FASE 2 · POR_CONFIRMAR_CAJA = efectivo esperando la confirmación del dueño de la caja abierta. */
  estadoCaja?: 'POR_VERIFICAR' | 'POR_CONFIRMAR_CAJA' | 'VERIFICADO_SIN_CAJA';
  porConfirmar?: { cajaNumero: number | null; responsable: string | null } | null;
  rechazo?: string | null;
  recibidoPor?: string | null;
}
export interface ConciliacionBandeja {
  items: ConciliacionItem[];
  resumen: { porVerificar: { n: number; total: number }; sinCaja: { n: number; total: number; efectivo: number; virtual: number }; porConfirmarCaja?: { n: number; total: number }; pendientes: number; devolucionesPendientes?: { n: number; total: number } };
  caja: { abierta: boolean; numero: number | null; propia: boolean; responsable: string | null };
  /** R2-A · devoluciones pendientes (sin egreso de caja hasta ejecutarlas). */
  devoluciones?: DevolucionPendiente[];
}

// ── R2-A · gestión del dinero (cancelación / No show / tentativa vencida) y devoluciones ──
export type GestionTipo = 'CANCELACION_CLIENTE' | 'CANCELACION_HOSPEDAJE' | 'NO_SHOW' | 'TENTATIVA_VENCIDA';
export const GESTION_TIPO_LABEL: Record<GestionTipo, string> = {
  CANCELACION_CLIENTE: 'Cancelación del cliente',
  CANCELACION_HOSPEDAJE: 'Cancelación del hospedaje',
  NO_SHOW: 'No show',
  TENTATIVA_VENCIDA: 'Tentativa vencida',
};
export type MedioDevolucion = 'CASH' | 'YAPE' | 'CARD' | 'TRANSFER' | 'PLIN' | 'OTHER';

export interface GestionPropuesta {
  tipo: GestionTipo;
  tipoLabel: string;
  alcance: 'TOTAL' | 'PARCIAL';
  unidades: { id: string; label: string; precio: number; abonoAsignado: number; gestionada: boolean }[];
  totalActual: number;
  nuevoTotal: number;
  recibido: number;
  yaGestionado: number;
  acreditado: number;
  disponible: number;
  porVerificar: number;
  importeSugerido: number;
  importeMin: number;
  importeMax: number;
  repartoPersonalizado: boolean;
  penalidad: { pct: number; base: number; motivo: string };
  retencionSugerida: number;
  devolucionSugerida: number;
  tratamientos: { total: boolean; parcial: boolean; sinDevolucion: boolean };
  politicaTexto: string | null;
  requiereMotivo: boolean;
  puedeAprobar: boolean;
  horasParaIngreso: number;
}

export interface GestionInput {
  tipo: GestionTipo;
  rooms?: string[];
  motivo: string;
  observaciones?: string | null;
  importeGestionado?: number | null;
  retener: number;
  devolver: number;
  notaExcepcion?: string | null;
  devolucion?: { modo: 'AHORA' | 'PENDIENTE'; medio: MedioDevolucion; operacion?: string | null; nota?: string | null; confirmoEfectivo?: boolean | null } | null;
}

export interface GestionResultado {
  settlementId: string;
  refundId: string | null;
  devolucion: 'REALIZADA' | 'PENDIENTE' | null;
  notificar: boolean;
}

// ── R3 · llegada y avisos al cliente ──
export type AvisoTipo = 'RECORDATORIO' | 'PAGO_PENDIENTE' | 'RETRASO';
export type LlegadaEstado = 'PROXIMA' | 'EN_TOLERANCIA' | 'TOLERANCIA_AGOTADA';
export interface ReservaAvisos {
  tolerancia: { minutos: number; origen: 'RESERVA' | 'POLITICAS' };
  llegada: { estado: LlegadaEstado; minutosRetraso: number; limiteAt: string } | null;
  automatico: boolean;
  pendientes: { tipo: AvisoTipo; label: string }[];
  enviados: { id: string; tipo: AvisoTipo; label: string; estado: string; estadoLabel: string; via: string | null; automatico: boolean; detalle: string | null; vigente: boolean; fecha: string }[];
}

// ── R2-B · reprogramación ──
export interface ReprogramacionPropuesta {
  entradaAntes: string;
  salidaAntes: string;
  entradaNueva: string;
  salidaNueva: string;
  nochesNuevas: number | null;
  unidades: { id: string; label: string; precioAntes: number; precioNuevo: number; precioNoche: number | null; nochesAntes: number | null; nochesNuevas: number | null; seLiberaNumero: boolean }[];
  totalAntes: number;
  totalNuevo: number;
  pagado: number;
  porVerificar: number;
  excedente: number;
  saldoNuevo: number;
  estadoPagoNuevo: string;
  faltaMinimo: number;
  minimoPct: number;
  conflicto: string | null;
  requiereAceptacion: boolean;
  permitido: boolean;
  puedeAprobar: boolean;
}
export interface ReprogramacionSinFechaPropuesta {
  totalAntes: number;
  recibido: number;
  yaGestionado: number;
  acreditado: number;
  disponible: number;
  porVerificar: number;
  requiereAceptacion: boolean;
  permitido: boolean;
  puedeAprobar: boolean;
}
export interface ReprogramacionResultado {
  rescheduleId: string;
  settlementId?: string;
  anticipo: { codigo: string | null; importe: number } | null;
  notificar: boolean;
}
export interface ReprogramacionRegistrada {
  id: string;
  modo: 'CON_FECHA' | 'SIN_FECHA';
  entradaAntes: string;
  salidaAntes: string | null;
  entradaNueva: string | null;
  salidaNueva: string | null;
  totalAntes: number;
  totalNuevo: number;
  pagado: number;
  aSaldoAFavor: number;
  anticipo: string | null;
  numerosLiberados: boolean;
  motivo: string;
  aceptadaPorCliente: boolean;
  excepcion: boolean;
  fecha: string;
}

export interface GestionRegistrada {
  id: string;
  tipo: GestionTipo;
  tipoLabel: string;
  alcance: 'TOTAL' | 'PARCIAL';
  unidades: { id: string; label: string; price: number; abono: number }[];
  motivo: string;
  observaciones: string | null;
  totalAntes: number;
  totalDespues: number;
  recibido: number;
  gestionado: number;
  retenido: number;
  devolucion: number;
  retencionPropuesta: number;
  penalidadPct: number;
  tratamiento: string;
  tratamientoLabel: string;
  excepcion: boolean;
  notaExcepcion: string | null;
  fecha: string;
  usuario: string | null;
  devoluciones: { id: string; importe: number; medio: string | null; medioLabel: string | null; estado: 'PENDIENTE' | 'REALIZADA'; operacion: string | null; realizadaAt: string | null; realizadaPor: string | null }[];
}

export interface DevolucionPendiente {
  id: string;
  reservationId: string;
  codigo: string;
  cliente: string;
  importe: number;
  medio: string;
  medioLabel: string;
  efectivo: boolean;
  motivo: string | null;
  tipo: GestionTipo | null;
  nota: string | null;
  fecha: string;
  registradoPor: string | null;
  antiguedadHoras: number;
}

export interface ResumenDineroReservas {
  desde: string;
  hasta: string;
  adelantosRecibidos: { n: number; total: number };
  anticiposRecibidos: { n: number; total: number };
  devolucionesRealizadas: { n: number; total: number };
  devolucionesPendientes: { n: number; total: number };
  penalidadesRetenidas: { n: number; total: number };
}

export interface ReservaPagoProgramado {
  id: string;
  vence: string;
  modo: 'FIJO' | 'PORCENTAJE';
  valor: number;
  base: 'TOTAL' | 'SALDO';
  importeCalculado: number;
}

export interface ReservaDocumento {
  id: string;
  tipo: 'TENTATIVA' | 'CONFIRMACION';
  version: number;
  emitidoAt: string;
  vigente: boolean;
  /** ETAPA 4C · documento definitivo (emitido al confirmar; tiene snapshot congelado). */
  final?: boolean;
}

export interface ReservaCondiciones {
  politicaNombre?: string | null;
  politicaVersion?: string | null;
  adelantoRequerido?: number | null;
  /** Legado: igual a `pago`. */
  plazoPago?: string | null;
  venceTentativaAt?: string | null;
  /** FASE 2 · textos congelados al contratar (completos). */
  pago?: string | null;
  cancelacion?: string | null;
  reprogramacion?: string | null;
  noShow?: string | null;
  aceptacionTexto?: string | null;
  /** Estado de la aceptación (se conserva el nombre heredado). */
  aceptacion: 'PENDIENTE' | 'REGISTRADA';
  aceptacionEstado?: 'PENDIENTE' | 'REGISTRADA';
  aceptacionAt?: string | null;
  /** Tolerancia de llegada vigente para la reserva y su origen (heredada de Políticas o acuerdo particular). */
  toleranciaMin?: number | null;
  toleranciaOrigen?: ToleranciaOrigen;
  /** true = el valor está congelado en la reserva (false = reserva previa: rige la de Políticas vigente). */
  toleranciaCongelada?: boolean;
  /** Tolerancia general de Políticas que correspondió a la reserva (la congelada al crearla). */
  toleranciaPoliticaMin?: number | null;
  politica?: { nombre: string; version: string | null; textoCliente: string | null } | null;
  /** Momento en que se congelaron las políticas (null = reserva anterior a FASE 2). */
  congeladaAt?: string | null;
}
export type ToleranciaOrigen = 'POLITICA' | 'ACUERDO';

/** FASE 2 · datos anticipados para comprobante (informativos; no emiten comprobante electrónico). */
export type ComprobanteTipo = 'BOLETA' | 'FACTURA' | 'DESPUES';
export interface ReservaComprobante {
  tipo: ComprobanteTipo;
  docType: string | null;
  docNumber: string | null;
  nombre: string | null;
  direccion: string | null;
}

/** FASE 2 · evento del historial real (GET /reservations/:id/history). */
export type ReservaHistorialTipo =
  | 'CREACION' | 'MODIFICACION' | 'CONFIRMACION' | 'PAGO' | 'PAGO_VERIFICADO' | 'PAGO_CONCILIADO' | 'PAGO_ANULADO'
  | 'ASIGNACION' | 'CANCELACION' | 'DEVOLUCION' | 'REPROGRAMACION' | 'ENVIO' | 'AVISO' | 'WHATSAPP' | 'DOCUMENTO'
  | 'CHECK_IN' | 'CHECK_OUT' | 'ANULACION_CHECK_IN' | 'CAMBIO_HABITACION' | 'ANTICIPO' | 'OTRO';
export interface ReservaHistorialItem {
  id: string;
  at: string;
  type: ReservaHistorialTipo;
  title: string;
  detail: string | null;
  userName: string | null;
  amount: number | null;
  status: string | null;
  source: 'BITACORA' | 'DOCUMENTO' | 'WHATSAPP' | 'AVISO';
}

export interface AdelantoInfo {
  minimoPct: number;
  optimoPct: number;
  minimo: number;
  optimo: number;
  faltaMinimo: number;
  faltaOptimo: number;
  nota: string;
}

export interface Reserva {
  id: string;
  codigo: string; // R-0158
  estadoReserva: ReservaEstado;
  estadoPago: PagoEstado;
  estadoAsignacion: AsignacionEstado;
  modalidad: Modalidad;
  entradaAt: string;
  salidaAt: string;
  contacto: ReservaContacto;
  habitaciones: ReservaHabitacion[];
  cochera: ReservaCochera;
  origen: Origen;
  total: number | null;
  pagado: number | null;
  saldo: number | null;
  /** FASE 2 · cobrado en la estadía (hospedaje pagado tras el check-in; no forma parte de «pagado»). */
  cobradoEstadia?: number | null;
  pagos: ReservaPago[];
  pagosProgramados: ReservaPagoProgramado[];
  documentos: ReservaDocumento[];
  condiciones: ReservaCondiciones;
  /** FASE 2 · datos para comprobante (null = no indicados). */
  comprobante?: ReservaComprobante | null;
  /** Adelanto mínimo/óptimo de las Políticas y cuánto falta para cada uno (solo reservas reales). */
  adelanto?: AdelantoInfo | null;
  /** Prepago ya acreditado a estancias y el disponible para el próximo check-in. */
  prepagoAplicado?: number | null;
  prepagoDisponible?: number | null;
  /** R1-B4 · suma de pagos por verificar (no cuentan como pagado). */
  porVerificar?: number;
  /** R2-A · recibido verificado, ya gestionado (retenido + devuelto) e historial de gestiones. */
  recibido?: number;
  gestionado?: number;
  gestiones?: GestionRegistrada[];
  /** R2-B · historial de reprogramaciones. */
  reprogramaciones?: ReprogramacionRegistrada[];
  /** R3 · tolerancia de llegada acordada (null = la de Políticas) y bloque «Llegada y avisos». */
  toleranciaMin?: number | null;
  avisos?: ReservaAvisos | null;
  notaInterna?: string | null;
  observacionCliente?: string | null;
  createdAt: string;
  createdByName?: string | null;
  // Aislamiento y honestidad del guardado:
  origin: DataOrigin;
  persistencia: Persistencia;
}

export interface Proforma {
  id: string;
  codigo: string; // P-0042
  cliente: string;
  fecha: string;
  validezAt: string;
  habitaciones: number;
  total: number | null;
  estado: 'VIGENTE' | 'VENCIDA' | 'CONVERTIDA';
  origin: DataOrigin;
}

export interface Anticipo {
  id: string;
  codigo: string; // A-0007
  cliente: string;
  telefono?: string;
  fecha: string;
  recibido: number;
  aplicado: number;
  disponible: number;
  estado: 'POR_APLICAR' | 'PARCIAL' | 'APLICADO';
  /** ETAPA 3: true si entró a una caja abierta; false = pendiente de conciliar. */
  conciliado?: boolean;
  pendienteConciliar?: boolean;
  /** R1-B4 · un anticipo por verificar no se puede aplicar. */
  verificacion?: PagoVerificacion;
  medio?: string;
  medioLabel?: string;
  motivoAnulacion?: string | null;
  /** R2-B · saldo a favor generado por una reserva reprogramada (sin ingreso en caja). */
  origenReservaId?: string | null;
  nota?: string | null;
  origin: DataOrigin;
}

/** Cuerpo que el asistente envía al backend (ETAPA 2). */
export interface ReservaApiInput {
  codigo?: string | null;
  /** El servidor deriva el estado del abono vs. el adelanto mínimo; no se envía. */
  estado?: 'TENTATIVA' | 'CONFIRMADA';
  modalidad: Modalidad;
  entradaAt: string;
  salidaAt: string;
  origen: Origen;
  contacto: {
    tipo: 'PERSONA' | 'EMPRESA';
    guestId?: string | null;
    documentType?: string | null;
    documentNumber?: string | null;
    nombre?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    telefono?: string | null;
    telefonoAlt?: string | null;
    email?: string | null;
  };
  habitaciones: {
    roomTypeId: string;
    roomTypeName?: string | null;
    roomId?: string | null;
    rateId?: string | null;
    precio?: number | null;
    precioNoche?: number | null;
    adults: number;
    children: number;
    requisitos: string[];
    preferencias: string[];
    huespedes: { guestId?: string | null; firstName: string; lastName?: string | null; documentType?: string | null; documentNumber?: string | null; nationality?: string | null; phone?: string | null }[];
  }[];
  cochera?: { requiere: boolean; vehiculos: number; estado: 'SOLICITADA' | 'CONFIRMADA'; precio?: number | null; placas: string[] };
  pagos: { importe: number; medio: string; destino?: string | null; operacion?: string | null; observacion?: string | null; fecha?: string; porVerificar?: boolean | null }[];
  pagosProgramados: { vence?: string | null; modo: 'FIJO' | 'PORCENTAJE'; valor: number; base: 'TOTAL' | 'SALDO' }[];
  condiciones?: {
    politicaNombre?: string | null;
    politicaVersion?: string | null;
    adelantoRequerido?: number | null;
    plazoPago?: string | null;
    venceTentativaAt?: string | null;
    pago?: string | null;
    cancelacion?: string | null;
    reprogramacion?: string | null;
    noShow?: string | null;
    aceptacionTexto?: string | null;
    aceptacion: 'PENDIENTE' | 'REGISTRADA';
  };
  comprobante?: { tipo: ComprobanteTipo; docType?: string | null; docNumber?: string | null; nombre?: string | null; direccion?: string | null };
  notaInterna?: string | null;
  observacionCliente?: string | null;
  toleranciaMin?: number | null;
}

// ── Disponibilidad (ETAPA 2 · 2B) ──
export interface AvailabilityRoom {
  id: string;
  number: string;
  floor: string | null;
  roomTypeId: string;
  roomTypeName: string | null;
  available: boolean;
  reason?: string;
  conflictFrom?: string;
  conflictTo?: string;
  latestCheckIn?: string;
  /** Si está en limpieza y el ingreso es inminente: hora estimada en que quedaría habilitada. */
  availableFrom?: string;
  /** Tentativas (sin abono) en el mismo horario: avisan, no bloquean (Políticas de reservas). */
  tentativas?: string[];
  /** Atributos del tipo de la habitación (para cruzar con los requisitos de cada unidad). */
  attributes?: string[];
  /** El conflicto es una reserva con abono insuficiente (protección flexible). */
  abonoInsuficiente?: boolean;
  /** Bloqueada por ser la última compatible para reservas sin número (códigos). */
  comprometidaPara?: string[];
}
/** Cupo por tipo en el horario consultado (R1-B2). */
export interface AvailabilityType {
  roomTypeId: string;
  roomTypeName: string | null;
  total: number;
  libres: number;
  porAsignar: number;
  porAsignarCodigos: string[];
  sinCupo: number;
}
/** Políticas de reservas de la sucursal (Configuración › Políticas de reservas). */
export interface ReservasConfigData {
  horarios: { checkinHora: string; checkoutHora: string; preparacionMin: number; margenMin: number; avisoProximaHoras: number; proteccionMin: number };
  adelantos: { minimoPct: number; optimoPct: number; permitirPersonalizado: boolean; permitirPagoTotal: boolean; notaInterna: string };
  tentativas: { bloqueaDisponibilidad: boolean; mostrarTiempoTranscurrido: boolean; requiereMotivoAlQuitar: boolean; vigenciaHoras: number; recordarHoras: number; autoVencer: boolean };
  tolerancia: { porDefectoMin: number; acordarPorReserva: boolean };
  ingreso: { exigirPagoTotalHoras: boolean; exigirPagoTotalPersonalizada: boolean; exigirPagoTotalUnaNoche: boolean };
  variasNoches: { permitirSaldo: boolean; nochesMinimas: number; minimoPagadoPct: number };
  pagos: { adelantoPct: number; plazoPagoHoras: number; permitirParcial: boolean; mediosPermitidos: string[] };
  cancelacion: { textoCancelacion: string; penalidadPct: number; ventanaSinPenalidadHoras: number; noShowPenalidadPct: number; textoNoShow: string; requiereMotivo: boolean };
  /** FASE 2 · textos de condiciones de pago, reprogramación y aceptación (se congelan en cada reserva). */
  condiciones: { textoPago: string; textoReprogramacion: string; textoAceptacion: string };
  devoluciones: { permitirTotal: boolean; permitirParcial: boolean; permitirSinDevolucion: boolean; permitirReprogramacion: boolean; reprogramacionRequiereAceptacion: boolean };
  repartoAbono: { permitirPersonalizado: boolean };
  /** R1-B4 · medios que por defecto quedan «por verificar». */
  verificacion: Record<'CASH' | 'YAPE' | 'CARD' | 'TRANSFER' | 'PLIN' | 'OTHER', boolean>;
  conflictos: { tentativaReasignar: boolean; tentativaSinNumero: boolean; tentativaCancelar: boolean; abonoReasignar: boolean; avisarWhatsapp: boolean };
  contacto: { whatsappTentativa: boolean; whatsappAbonoInsuficiente: boolean; whatsappPagoParcial: boolean; whatsappPagoTotal: boolean };
  notificaciones: { confirmacion: boolean; cancelacion: boolean; recordatorio: boolean; retraso: boolean; pagoPendiente: boolean; reprogramacion: boolean; recordatorioHorasAntes: number; pagoPendienteHorasAntes: number; retrasoAvisoMin: number };
  documentos: { mostrarLogo: boolean; formatoDefecto: 'A4' | 'TICKET'; textoLegal: string; pie: string };
  promociones: { id: string; nombre: string; tipo: 'FIJO' | 'PORCENTAJE' | 'TIEMPO'; valor: number; desde: string; hasta: string; tarifas: string; condicionPago: string; compatible: boolean }[];
  politicas: { id: string; nombre: string; version: string; ambito: 'RESERVA' | 'ESTADIA'; vigenciaDesde: string; vigenciaHasta: string; textoCliente: string; reglas: string }[];
}

/** R1-B3 · Alquiler que choca con una reserva (409 con details.type = RESERVATION_HOLD). */
export type ConflictOption = 'OTRA_HABITACION' | 'REASIGNAR' | 'SIN_NUMERO' | 'CANCELAR' | 'GESTIONAR';
export interface ReservationHoldConflict {
  type: 'RESERVATION_HOLD';
  scope: 'ROOM' | 'CUPO';
  kind: 'CONFIRMADA' | 'ABONO_INSUFICIENTE' | 'TENTATIVA';
  kindLabel: string;
  reservationId: string;
  unitId: string;
  code: string | null;
  who: string | null;
  roomId: string | null;
  roomNumber: string | null;
  roomTypeId: string | null;
  roomTypeName: string | null;
  requisitos: string[];
  from: string;
  to: string;
  latestEnd: string;
  prepMin: number;
  paid: number;
  total: number;
  hasPhone: boolean;
  phoneTail: string | null;
  avisarWhatsapp: boolean;
  options: ConflictOption[];
}
export interface ReservationNotifyResult {
  estado: 'ENVIADO' | 'FALLIDO' | 'EN_COLA' | 'ENLACE' | 'SIN_TELEFONO' | 'REGISTRADO';
  via: 'EVOLUTION' | 'WA_ME' | null;
  detalle: string | null;
  texto: string;
  waLink: string | null;
}

/** Porcentaje → importe (2 decimales), igual que el servidor. */
export const pctOf = (total: number, p: number): number => Math.round(total * p) / 100;

/** Estado de pago según el adelanto mínimo (misma regla que el servidor). */
export function pagoEstadoOf(total: number, paid: number, minPct: number): Exclude<PagoEstado, 'DESCONOCIDO'> {
  if (paid <= 0.009) return 'SIN_PAGO';
  if (total > 0 && paid >= total - 0.009) return 'PAGADO';
  if (paid + 0.009 < pctOf(total, minPct)) return 'ABONO_INSUFICIENTE';
  return 'PARCIAL';
}

/** Número de WhatsApp válido (Perú por defecto: 9 dígitos que empiezan en 9; o internacional con +). */
export function isValidWhatsapp(raw: string | null | undefined): boolean {
  const t = (raw ?? '').trim();
  if (!t) return false;
  const hadPlus = t.startsWith('+') || t.startsWith('00');
  let d = t.replace(/\D/g, '');
  if (t.startsWith('00')) d = d.slice(2);
  if (!hadPlus && d.length === 9 && d.startsWith('9')) d = '51' + d;
  if (d.length < 8 || d.length > 15) return false;
  if (d.startsWith('51') && !(d.length === 11 && d[2] === '9')) return false;
  return true;
}
/** Snapshot congelado de un documento definitivo (ETAPA 4C). */
export interface ReservaDocSnapshot {
  id: string;
  tipo: 'TENTATIVA' | 'CONFIRMACION';
  version: number;
  vigente: boolean;
  final: boolean;
  emitidoAt: string;
  snapshot: {
    emitidoAt: string;
    hotel: { nombre?: string; legalName?: string | null; ruc?: string | null; direccion?: string | null; telefono?: string | null; email?: string | null; logoUrl?: string | null } | null;
    reserva: Reserva;
  } | null;
}
export interface AvailabilityResult {
  from: string;
  to: string;
  prepMin: number;
  cleaningBufferMin?: number;
  rooms: AvailabilityRoom[];
  availableCount: number;
  types?: AvailabilityType[];
  checkedAt?: string;
  parking: { capacity: number | null; used: number; requested: number; available: number | null; ok: boolean };
}

// ── Mapeo del backend actual (reserva simple) → modelo rico ──

const ESTADO_FROM_API: Record<ReservationStatus, ReservaEstado> = {
  PENDING: 'TENTATIVA',
  CONFIRMED: 'CONFIRMADA',
  FULFILLED: 'FINALIZADA',
  CANCELLED: 'CANCELADA',
};

/** Convierte una reserva real (1 habitación, sin pagos) al modelo de UI, marcando
 *  explícitamente lo que el backend actual no conoce (pagos/saldo → DESCONOCIDO). */
export function reservaFromApi(r: Reservation, index: number): Reserva {
  const salida = new Date(new Date(r.expectedCheckInAt).getTime() + (r.durationMinutes || 1440) * 60000);
  const asignada = !!r.room?.id;
  return {
    id: r.id,
    codigo: `R-${String(index + 1).padStart(4, '0')}`,
    estadoReserva: ESTADO_FROM_API[r.status] ?? 'TENTATIVA',
    estadoPago: 'DESCONOCIDO',
    estadoAsignacion: asignada ? 'ASIGNADA' : 'SIN_ASIGNAR',
    modalidad: (r.durationMinutes || 1440) >= 1440 ? 'PERNOCTE' : 'HORAS',
    entradaAt: r.expectedCheckInAt,
    salidaAt: salida.toISOString(),
    contacto: {
      tipo: 'PERSONA',
      guestId: r.guestId ?? null,
      nombre: r.guestName ?? 'Cliente',
      telefono: r.phone ?? undefined,
    },
    habitaciones: [
      {
        uid: `${r.id}-1`,
        roomTypeId: r.roomType.id,
        roomTypeName: r.roomType.name,
        roomId: r.room?.id ?? null,
        roomNumber: r.room?.number ?? null,
        guestsCount: (r.adults || 1) + (r.children || 0),
        requisitos: [],
        preferencias: [],
        huespedes: [],
        estadoUnidad: asignada ? 'ASIGNADA' : 'RESERVADA',
        precio: null,
      },
    ],
    cochera: { requiere: false, vehiculos: 0, estado: 'SOLICITADA', placas: [] },
    origen: 'RECEPCION',
    total: null,
    pagado: null,
    saldo: null,
    pagos: [],
    pagosProgramados: [],
    documentos: [],
    condiciones: { aceptacion: 'PENDIENTE' },
    notaInterna: r.notes ?? null,
    observacionCliente: null,
    createdAt: r.expectedCheckInAt,
    createdByName: null,
    origin: 'REAL',
    persistencia: 'CONECTADO',
  };
}

/**
 * Lista de campos de la operación que el backend actual NO puede conservar, por lo que
 * un guardado real descartaría datos. Si devuelve algo, el guardado queda "pendiente de
 * conexión" (no se guarda parcial ni en silencio). Vacío = representable con el endpoint.
 */
export function representabilityBlockers(r: Reserva): string[] {
  const b: string[] = [];
  if (r.habitaciones.length !== 1) b.push('Más de una habitación');
  const h = r.habitaciones[0];
  if (h) {
    if (!h.roomTypeId) b.push('Tipo de habitación sin definir');
    if (h.requisitos.length || h.preferencias.length) b.push('Requisitos/preferencias de habitación');
    if (h.huespedes.length > 0) b.push('Huéspedes detallados por habitación');
  }
  if (r.cochera.requiere) b.push('Cochera');
  if (r.pagos.length) b.push('Pagos recibidos');
  if (r.pagosProgramados.length) b.push('Pagos programados');
  if (r.contacto.tipo === 'EMPRESA') b.push('Datos de empresa');
  if (r.contacto.email) b.push('Correo del contacto');
  if (r.contacto.telefonoAlt) b.push('Teléfono adicional');
  if (r.origen !== 'RECEPCION') b.push('Origen distinto de Recepción');
  if (r.observacionCliente) b.push('Observación visible al cliente');
  return b;
}

/** Duración en minutos entre entrada y salida (mínimo 1). */
/** ¿Tarifa de pernocte? (flag; el texto es respaldo para tarifas antiguas, igual que el check-in y el servidor). */
export function isPernoctaRate(rate: { pernocta?: boolean; label: string }): boolean {
  return !!rate.pernocta || /hotelero|pernocta|pernoctaci/i.test(rate.label);
}

/** Minutos desde la medianoche de una hora "HH:mm" (Políticas › Horarios). */
export function hhmmToMin(hhmm: string | undefined, fallback = 12 * 60): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm ?? '').trim());
  return m ? Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]) : fallback;
}

/**
 * Noches de pernocte = cortes de salida (hora de salida de Políticas) que caen en (entrada, salida].
 * 14:00 → 12:00 del día siguiente = 1; 02:00 → 12:00 del mismo día = 1; 23:30 → 11:00 tres días después = 3.
 * La salida se redondea al corte más cercano (una salida tardía no suma noche).
 * Misma regla que el servidor (que es quien manda).
 */
export function nochesReserva(entradaAt: string, salidaAt: string, checkoutHora: string | undefined): number {
  const a = new Date(entradaAt);
  const b = new Date(salidaAt);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b <= a) return 1;
  const cut = hhmmToMin(checkoutHora);
  const first = new Date(a.getFullYear(), a.getMonth(), a.getDate(), Math.floor(cut / 60), cut % 60, 0, 0);
  if (first <= a) first.setDate(first.getDate() + 1);
  if (b <= first) return 1;
  // Días calendario entre el primer corte y la salida, redondeados al corte más cercano.
  const firstDay = Date.UTC(first.getFullYear(), first.getMonth(), first.getDate());
  const outCut = atHour(b, checkoutHora, 12 * 60);
  const diffMin = (b.getTime() - outCut.getTime()) / 60000;
  const outDay = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) + (diffMin > 720 ? 86400000 : diffMin <= -720 ? -86400000 : 0);
  return 1 + Math.max(0, Math.round((outDay - firstDay) / 86400000));
}

/** Fecha local con la hora "HH:mm" indicada. */
export function atHour(base: Date, hhmm: string | undefined, fallback: number): Date {
  const m = hhmmToMin(hhmm, fallback);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(m / 60), m % 60, 0, 0);
}

export function durationMinutesOf(entradaAt: string, salidaAt: string): number {
  const mins = Math.round((new Date(salidaAt).getTime() - new Date(entradaAt).getTime()) / 60000);
  return Math.max(1, mins);
}

/** Resumen "N de M habitaciones …" para listas y tarjetas. */
export function habitacionesResumen(res: Reserva): { total: number; asignadas: number; tipos: string } {
  const total = res.habitaciones.length;
  const asignadas = res.habitaciones.filter((h) => !!h.roomId).length;
  const tipos = [...new Set(res.habitaciones.map((h) => h.roomTypeName || 'Tipo'))].join(', ');
  return { total, asignadas, tipos };
}

/** R1-B4 · ¿el medio queda «por verificar» por defecto según las Políticas? */
export function porVerificarPorDefecto(cfg: ReservasConfigData | null | undefined, medio: string): boolean {
  return !!(cfg?.verificacion as Record<string, boolean> | undefined)?.[medio];
}

/**
 * FASE 2 · política de ámbito RESERVA vigente hoy (mismo criterio que el servidor: solo dentro de su
 * vigencia; las fechas AAAA-MM-DD son locales y `hasta` incluye todo el día). null si ninguna.
 */
export function politicaReservaVigente(cfg: ReservasConfigData | null | undefined, now: Date = new Date()): ReservasConfigData['politicas'][number] | null {
  const t = now.getTime();
  const at = (s: string, end: boolean): number => {
    const v = (s ?? '').trim();
    if (!v) return NaN;
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T${end ? '23:59:59.999' : '00:00:00'}`).getTime() : new Date(v).getTime();
  };
  return (cfg?.politicas ?? []).find((p) => {
    if (p.ambito !== 'RESERVA') return false;
    const from = at(p.vigenciaDesde, false);
    const to = at(p.vigenciaHasta, true);
    return !(!Number.isNaN(from) && t < from) && !(!Number.isNaN(to) && t > to);
  }) ?? null;
}

/** FASE 2 · fecha y hora legibles DD/MM/AAAA HH:mm (hora local). '—' si no hay fecha válida. */
export function fechaHoraLegible(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ── FASE 2 · Bloque A · custodia del efectivo y regularización ──
/** Caja abierta de la sucursal para avisar al registrar un cobro (de quién es y si es la mía). */
export interface CajaContexto {
  open: { id: string; number: number | null; ownerName: string | null; own: boolean } | null;
}
export interface RegularizacionCandidato {
  id: string; fecha: string; concepto: string; importe: number; medio: string; medioLabel: string; operacion: string | null;
  cajaId: string; cajaNumero: number | null; cajaEstado: string | null; registradoPor: string | null;
}
export interface RegularizacionOpciones {
  pago: { source: 'RESERVA' | 'ANTICIPO'; id: string; codigo: string; cliente: string; importe: number; medio: string; medioLabel: string; fecha: string; efectivo: boolean };
  candidatos: RegularizacionCandidato[];
  cajaAbierta: { id: string; numero: number | null; responsable: string | null; propia: boolean } | null;
  cajasCerradas: { id: string; numero: number | null; estado: string; abiertaAt: string; cerradaAt: string | null; responsable: string | null; sugerida: boolean }[];
  puedeAprobar: boolean;
}
