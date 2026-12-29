import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { BreadcrumbService } from '../../../layout/breadcrumb/breadcrumb.service';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { MultiSelectModule } from 'primeng/multiselect';
import { TagModule } from 'primeng/tag';
import { MessageService } from 'primeng/api';
import { CheckboxModule } from 'primeng/checkbox';
import { AuthService } from '../../../core/auth/auth.service';
import { CatalogApiService } from '../../settings/catalogs/catalog-api.service';
import type { Guest, Rate, RoomAttribute, RoomType } from '../../settings/catalogs/catalog.models';
import { OperationsApiService } from '../services/operations-api.service';
import { ReservasStore } from './reservas-store.service';
import { CajaAvisoComponent } from './caja-aviso.component';
import { DocumentLookupService, docReady, lookupSourceLabel, type DocumentLookup } from './document-lookup.service';
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel, paymentRequiresReference } from '../../../shared/payment-methods';
import {
  MODALIDAD_LABEL,
  ORIGEN_LABEL,
  PAGO_ESTADO_META,
  atHour,
  durationMinutesOf,
  isPernoctaRate,
  nochesReserva,
  isValidWhatsapp,
  pagoEstadoOf,
  pctOf,
  type PagoEstado,
  type ReservasConfigData,
  type ReservaPago,
  type AvailabilityResult,
  type AvailabilityRoom,
  type AvailabilityType,
  type Modalidad,
  type Origen,
  type Proforma,
  type Reserva,
  type ReservaApiInput,
  type ReservaEstado,
  type ComprobanteTipo,
  type ToleranciaOrigen,
  porVerificarPorDefecto,
  politicaReservaVigente,
  fechaHoraLegible,
} from './reservas.model';

/** FASE 2 · textos de condiciones que se congelan en la reserva. */
interface WTextos {
  pago: string;
  cancelacion: string;
  reprogramacion: string;
  noShow: string;
  aceptacionTexto: string;
}
/** Límite de cada texto de condiciones (mismo que el servidor). */
const TERMS_MAX = 2000;

/** Cómo se fija el importe del pago en el modal (Políticas › Adelantos). */
type PagoModo = 'MINIMO' | 'OPTIMO' | 'PCT' | 'IMPORTE' | 'TOTAL';

interface WHuesped {
  uid: string;
  guestId?: string | null;
  firstName: string;
  lastName: string;
  documentType: string;
  documentNumber: string;
  nationality: string;
  phone: string;
}
interface WRoom {
  uid: string;
  roomTypeId: string | null;
  roomTypeName: string;
  roomId: string | null;
  roomNumber: string | null;
  rateId: string | null;
  /** Total de la habitación (lo que suma a la reserva). En pernocte por noche = precioNoche × noches. */
  precio: number | null;
  /** Pernocte: cómo se pactó el precio (por noche o total). */
  precioModo: 'NOCHE' | 'TOTAL';
  precioNoche: number | null;
  adults: number;
  children: number;
  requisitos: string[];
  preferencias: string[];
  huespedes: WHuesped[];
}
interface WPago {
  id: string;
  importe: number;
  medio: string;
  destino: string;
  fecha: string;
  operacion: string;
  observacion: string;
  /** R1-B4 · por verificar: no cuenta para el adelanto ni entra a caja hasta verificarlo. */
  porVerificar: boolean;
}
interface WProg {
  id: string;
  vence: string;
  modo: 'FIJO' | 'PORCENTAJE';
  valor: number;
  base: 'TOTAL' | 'SALDO';
}

const uid = () => Math.random().toString(36).slice(2, 10);

@Component({
  selector: 'app-reservas-wizard',
  standalone: true,
  imports: [
    CajaAvisoComponent,
    CheckboxModule,
    DatePipe,
    DecimalPipe,
    FormsModule,
    ButtonModule,
    DialogModule,
    InputTextModule,
    InputNumberModule,
    SelectModule,
    MultiSelectModule,
    TagModule,
  ],
  templateUrl: './reservas-wizard.component.html',
  styleUrls: ['./reservas.styles.scss', './reservas-wizard.component.scss'],
})
export class ReservasWizardComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly catalog = inject(CatalogApiService);
  private readonly ops = inject(OperationsApiService);
  private readonly store = inject(ReservasStore);
  private readonly messages = inject(MessageService);
  private readonly auth = inject(AuthService);
  private readonly breadcrumb = inject(BreadcrumbService);

  readonly step = signal(1);
  readonly steps = ['Estadía y habitaciones', 'Contacto y huéspedes', 'Pago y condiciones', 'Revisión'];

  mode: 'new' | 'edit' = 'new';
  editId: string | null = null;
  editingDemo = false;
  isProforma = false;
  fromProformaId: string | null = null;

  // Catálogos
  readonly roomTypes = signal<RoomType[]>([]);
  readonly attributes = signal<RoomAttribute[]>([]);
  readonly ratesByType = new Map<string, Rate[]>();
  readonly guestResults = signal<Guest[]>([]);
  readonly availability = signal<AvailabilityRoom[]>([]);
  readonly availabilityTypes = signal<AvailabilityType[]>([]);
  readonly availabilityAt = signal<string | null>(null);
  availabilityLoading = false;
  private availTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly destroyRef = inject(DestroyRef);
  readonly parking = signal<AvailabilityResult['parking'] | null>(null);
  availabilityChecked = false;
  guestSearch = '';

  // Estado del asistente
  codigo = this.store.nextCodigo();
  modalidad: Modalidad = 'PERNOCTE';
  entradaAt = '';
  salidaAt = '';
  rooms: WRoom[] = [this.emptyRoom()];
  cochera = { requiere: false, vehiculos: 1, estado: 'SOLICITADA' as 'SOLICITADA' | 'CONFIRMADA', precio: null as number | null, placasText: '' };
  contacto = {
    tipo: 'PERSONA' as 'PERSONA' | 'EMPRESA',
    guestId: null as string | null,
    documentType: 'DNI',
    documentNumber: '',
    nombre: '',
    // Nombres separados de RENIEC/SUNAT (solo se envían si el nombre no se editó a mano).
    firstName: '',
    lastName: '',
    telefono: '',
    telefonoAlt: '',
    email: '',
    seHospeda: false,
    hospedajeRoomUid: null as string | null,
  };
  origen: Origen = 'RECEPCION';
  /** FASE 2 · datos anticipados para comprobante (informativos: NO emiten comprobante electrónico). */
  comprobante = { tipo: 'DESPUES' as ComprobanteTipo, docType: 'DNI', docNumber: '', nombre: '', direccion: '' };
  readonly comprobanteOpts = [
    { label: 'Boleta', value: 'BOLETA' },
    { label: 'Factura', value: 'FACTURA' },
    { label: 'Completar después', value: 'DESPUES' },
  ];
  pagos: WPago[] = [];
  programados: WProg[] = [];
  condiciones = {
    politica: '',
    politicaVersion: '',
    politicaTextoCliente: '',
    adelanto: null as number | null,
    venceTentativa: '',
    pago: '',
    cancelacion: '',
    reprogramacion: '',
    noShow: '',
    aceptacionTexto: '',
    aceptacion: 'PENDIENTE' as 'PENDIENTE' | 'REGISTRADA',
    aceptacionAt: null as string | null,
  };
  /** Acuerdo particular de condiciones: habilita editar los textos (si no, rigen los de Políticas / los congelados). */
  acuerdoCondiciones = false;
  /** Textos base (de Políticas al crear; los congelados al editar) para restaurar si se quita el acuerdo. */
  private baseTextos: WTextos = { pago: '', cancelacion: '', reprogramacion: '', noShow: '', aceptacionTexto: '' };
  readonly termsMax = TERMS_MAX;
  notaInterna = '';
  /** R3/FASE 2 · tolerancia de llegada: heredada de Políticas o acuerdo particular con el cliente. */
  toleranciaAcuerdo = false;
  toleranciaMin: number | null = null;
  /** Tolerancia de Políticas que corresponde a la reserva (vigente al crear; la congelada al editar). */
  toleranciaPolitica: number | null = null;
  observacionCliente = '';

  // Modales
  huespedDialog = false;
  huespedRoomUid: string | null = null;
  huespedForm: WHuesped = this.emptyHuesped();
  pagoDialog = false;
  /** Políticas de reservas de la sucursal (adelanto mínimo/óptimo, contacto).
   *  Debe declararse ANTES de pagoForm: emptyPago() la lee al inicializar los campos. */
  readonly cfg = signal<ReservasConfigData | null>(null);
  pagoForm: WPago = this.emptyPago();
  progDialog = false;
  progForm: WProg = this.emptyProg();
  saving = signal(false);

  readonly modalidadOpts = (Object.keys(MODALIDAD_LABEL) as Modalidad[]).map((v) => ({ label: MODALIDAD_LABEL[v], value: v }));
  readonly origenOpts = Object.entries(ORIGEN_LABEL).map(([value, label]) => ({ label, value }));
  readonly payMethods = PAYMENT_METHOD_OPTIONS;
  readonly methodLabel = paymentMethodLabel;
  readonly pagoMeta = PAGO_ESTADO_META;
  /** Pagos ya registrados (modo edición): solo lectura, se gestionan desde el detalle. */
  pagosExistentes: ReservaPago[] = [];
  pagoModo: PagoModo = 'OPTIMO';
  pagoPct: number | null = null;
  readonly tipoOpts = [
    { label: 'Persona', value: 'PERSONA' },
    { label: 'Empresa', value: 'EMPRESA' },
  ];
  readonly docOpts = ['DNI', 'CE', 'PASAPORTE', 'RUC'].map((v) => ({ label: v, value: v }));
  readonly modoProgOpts = [
    { label: 'Monto fijo', value: 'FIJO' },
    { label: 'Porcentaje', value: 'PORCENTAJE' },
  ];
  readonly baseProgOpts = [
    { label: 'Total de reserva', value: 'TOTAL' },
    { label: 'Saldo', value: 'SALDO' },
  ];

  /** ETAPA 4B · pre-carga las condiciones (política/cancelación/no-show/vencimiento) desde la config
   *  de la sucursal para una reserva NUEVA, solo donde el usuario aún no escribió. El backend aplica
   *  los mismos defaults al guardar, así que esto es para que recepción los vea y pueda ajustarlos. */
  private prefillFromConfig(fillTexts = true): void {
    this.ops.reservationsConfig().subscribe({
      next: (res) => {
        const cfg = res.data;
        if (!cfg) return;
        this.cfg.set(cfg as ReservasConfigData);
        if (this.mode !== 'edit' && !this.datesTouched) this.applyDefaultDates();
        if (!fillTexts) return;
        // FASE 2 · solo políticas dentro de su vigencia (mismo criterio que el servidor al congelar).
        const active = politicaReservaVigente(cfg as ReservasConfigData);
        if (active) {
          this.condiciones.politica = active.nombre;
          this.condiciones.politicaVersion = active.version;
          this.condiciones.politicaTextoCliente = active.textoCliente;
        }
        this.baseTextos = {
          pago: cfg.condiciones?.textoPago ?? '',
          cancelacion: cfg.cancelacion.textoCancelacion ?? '',
          reprogramacion: cfg.condiciones?.textoReprogramacion ?? '',
          noShow: cfg.cancelacion.textoNoShow ?? '',
          aceptacionTexto: cfg.condiciones?.textoAceptacion ?? '',
        };
        if (!this.acuerdoCondiciones) this.applyTextos(this.baseTextos);
        this.toleranciaPolitica = cfg.tolerancia.porDefectoMin ?? 0;
      },
      error: () => { /* sin config legible: el backend siembra los defaults igual al guardar */ },
    });
  }

  private applyTextos(t: WTextos): void {
    this.condiciones.pago = t.pago;
    this.condiciones.cancelacion = t.cancelacion;
    this.condiciones.reprogramacion = t.reprogramacion;
    this.condiciones.noShow = t.noShow;
    this.condiciones.aceptacionTexto = t.aceptacionTexto;
  }
  /** Quitar el acuerdo particular vuelve a los textos base (Políticas o los congelados de la reserva). */
  onAcuerdoCondiciones(): void {
    if (!this.acuerdoCondiciones) this.applyTextos(this.baseTextos);
  }
  get acordarTolerancia(): boolean {
    return this.cfg()?.tolerancia?.acordarPorReserva !== false;
  }
  onToleranciaAcuerdo(): void {
    if (this.toleranciaAcuerdo && this.toleranciaMin == null) this.toleranciaMin = this.toleranciaPolitica ?? 0;
  }
  /** Tolerancia que quedará en la reserva y su origen (para mostrarla explícitamente). */
  get toleranciaEfectiva(): { min: number | null; origen: ToleranciaOrigen } {
    if (this.toleranciaAcuerdo && this.toleranciaMin != null && String(this.toleranciaMin) !== '') return { min: Number(this.toleranciaMin), origen: 'ACUERDO' };
    return { min: this.toleranciaPolitica, origen: 'POLITICA' };
  }
  toleranciaLabel(): string {
    const t = this.toleranciaEfectiva;
    const min = t.min == null ? '—' : `${t.min} min`;
    return t.origen === 'ACUERDO' ? `${min} (acuerdo particular)` : `${min} (heredada de Políticas)`;
  }

  // ── Comprobante (FASE 2: solo datos; no emite comprobante electrónico) ──
  readonly comprobanteBusy = signal(false);
  readonly comprobanteLookup = signal<DocumentLookup | null>(null);
  onComprobanteTipo(): void {
    this.comprobanteLookup.set(null);
    if (this.comprobante.tipo === 'FACTURA') {
      this.comprobante.docType = 'RUC';
      if (!/^\d{11}$/.test(this.comprobante.docNumber.trim())) { this.comprobante.docNumber = ''; this.comprobante.nombre = ''; }
    } else if (this.comprobante.tipo === 'BOLETA' && this.comprobante.docType === 'RUC') {
      this.comprobante.docType = 'DNI';
      this.comprobante.docNumber = '';
      this.comprobante.nombre = '';
    }
  }
  /** Copia los datos del responsable (si el documento corresponde al tipo de comprobante). */
  usarDatosResponsable(): void {
    const c = this.contacto;
    if (this.comprobante.tipo === 'FACTURA' && c.documentType !== 'RUC') {
      this.messages.add({ severity: 'warn', summary: 'Factura', detail: 'El responsable no tiene RUC: ingresa el RUC de la empresa.' });
      return;
    }
    this.comprobante.docType = this.comprobante.tipo === 'FACTURA' ? 'RUC' : c.documentType;
    this.comprobante.docNumber = c.documentNumber;
    this.comprobante.nombre = c.nombre;
  }
  onComprobanteDocInput(): void {
    const t = this.comprobante.docType;
    if ((t === 'DNI' || t === 'RUC') && docReady(t, this.comprobante.docNumber)) this.buscarComprobante();
  }
  buscarComprobante(): void {
    const t = this.comprobante.docType;
    const n = this.comprobante.docNumber.trim();
    if (!docReady(t, n)) {
      this.messages.add({ severity: 'warn', summary: 'Documento incompleto', detail: t === 'RUC' ? 'El RUC tiene 11 dígitos.' : t === 'DNI' ? 'El DNI tiene 8 dígitos.' : 'Ingresa el número de documento.' });
      return;
    }
    this.comprobanteBusy.set(true);
    this.docLookup.lookup(t, n).subscribe({
      next: (l) => {
        this.comprobanteBusy.set(false);
        this.comprobanteLookup.set(l);
        if (l.source) this.comprobante.nombre = t === 'RUC' ? l.firstName : `${l.firstName} ${l.lastName}`.trim();
        else if (l.warning) this.messages.add({ severity: 'warn', summary: 'Consulta de documento', detail: l.warning });
      },
      error: (e: HttpErrorResponse) => {
        this.comprobanteBusy.set(false);
        this.messages.add({ severity: 'error', summary: 'Consulta de documento', detail: e.error?.error?.message ?? 'No se pudo consultar el documento.' });
      },
    });
  }
  /** Valida los datos del comprobante (null = válidos). */
  private comprobanteError(): string | null {
    const c = this.comprobante;
    if (c.tipo === 'FACTURA') {
      if (!/^\d{11}$/.test(c.docNumber.trim())) return 'Para factura indica un RUC de 11 dígitos (o elige «Completar después»).';
      if (!c.nombre.trim()) return 'Para factura indica la razón social.';
    } else if (c.tipo === 'BOLETA') {
      if (!c.nombre.trim()) return 'Para boleta indica el nombre del titular (o elige «Completar después»).';
      if (c.docType === 'DNI' && c.docNumber.trim() && !/^\d{8}$/.test(c.docNumber.trim())) return 'El DNI del comprobante tiene 8 dígitos.';
    }
    return null;
  }
  comprobanteResumen(): string {
    const c = this.comprobante;
    if (c.tipo === 'DESPUES') return 'Se completará después';
    const doc = c.docNumber.trim() ? `${c.docType} ${c.docNumber.trim()}` : 'sin documento';
    return `${c.tipo === 'FACTURA' ? 'Factura' : 'Boleta'} · ${doc} · ${c.nombre || '—'}${c.tipo === 'FACTURA' && c.direccion ? ' · ' + c.direccion : ''}`;
  }

  // ── Revisión legible (sin ISO ni valores crudos) ──
  readonly fechaHora = fechaHoraLegible;
  cocheraEstadoLabel(e: string): string {
    return e === 'CONFIRMADA' ? 'Confirmada' : 'Solicitada';
  }
  huespedNombre(h: WHuesped): string {
    const doc = h.documentNumber ? ` · ${h.documentType} ${h.documentNumber}` : '';
    return `${h.firstName} ${h.lastName}`.trim() + doc;
  }
  roomLabel(r: WRoom): string {
    return `${r.roomTypeName || 'Habitación'} ${r.roomNumber ? '· Hab. ' + r.roomNumber : '(por asignar)'}`;
  }

  ngOnInit(): void {
    // R1-B2 · la disponibilidad se refresca sola: al cambiar el horario/cochera y cada 60 s en el paso 1.
    const poll = setInterval(() => {
      if (this.step() === 1 && this.availabilityChecked && !document.hidden) this.loadAvailability(true);
    }, 60000);
    this.destroyRef.onDestroy(() => {
      clearInterval(poll);
      if (this.availTimer) clearTimeout(this.availTimer);
    });
    this.catalog.roomTypes.list({ pageSize: 100, sortBy: 'name' }).subscribe((r) => this.roomTypes.set(r.data ?? []));
    this.catalog.roomAttributes.list({ pageSize: 100, sortBy: 'name' }).subscribe((r) => this.attributes.set(r.data ?? []));
    this.catalog.rates.list({ pageSize: 300 }).subscribe((r) => {
      for (const rate of r.data ?? []) {
        const list = this.ratesByType.get(rate.roomTypeId) ?? [];
        list.push(rate);
        this.ratesByType.set(rate.roomTypeId, list);
      }
    });
    this.searchGuests();

    const q = this.route.snapshot.queryParamMap;
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.mode = 'edit';
      this.editId = id;
      this.prefillFromConfig(false);
      this.store.load();
      const local = this.store.byId(id);
      if (local && local.origin === 'DEMO') {
        this.hydrate(local);
      } else {
        // Reserva real: traer el detalle completo del backend.
        this.ops.reservationGet(id).subscribe({
          next: (res) => (res.data ? this.hydrate(res.data as Reserva) : this.messages.add({ severity: 'warn', summary: 'Reserva no disponible', detail: 'No se encontró la reserva.' })),
          error: () => this.messages.add({ severity: 'warn', summary: 'Reserva no disponible', detail: 'Abre la edición desde la lista de reservas.' }),
        });
      }
    } else {
      // Valores por defecto de fechas (hoy 14:00 → mañana 12:00)
      const now = new Date();
      now.setHours(14, 0, 0, 0);
      const out = new Date(now.getTime() + 22 * 3600000);
      this.entradaAt = this.toLocal(now);
      this.salidaAt = this.toLocal(out);
      this.prefillFromConfig();

      if (q.get('modo') === 'proforma') {
        this.isProforma = true;
        this.codigo = `P-${String(this.store.proformas().length + 1).padStart(4, '0')}`;
      }
      const pfId = q.get('desdeProforma');
      if (pfId) {
        this.fromProformaId = pfId;
        const cliente = q.get('cliente');
        const roomsN = parseInt(q.get('rooms') ?? '1', 10);
        if (cliente) this.contacto.nombre = cliente;
        this.rooms = Array.from({ length: Math.max(1, Number.isNaN(roomsN) ? 1 : roomsN) }, () => this.emptyRoom());
        this.messages.add({ severity: 'info', summary: 'Desde proforma', detail: 'Datos precargados. Consulta disponibilidad y tarifas nuevamente; no se confirma automáticamente.' });
      }
    }
  }

  // ── Helpers de fábrica ──
  emptyRoom(): WRoom {
    return { uid: uid(), roomTypeId: null, roomTypeName: '', roomId: null, roomNumber: null, rateId: null, precio: null, precioModo: 'NOCHE', precioNoche: null, adults: 1, children: 0, requisitos: [], preferencias: [], huespedes: [] };
  }
  emptyHuesped(): WHuesped {
    return { uid: uid(), firstName: '', lastName: '', documentType: 'DNI', documentNumber: '', nationality: '', phone: '' };
  }
  emptyPago(): WPago {
    return { id: uid(), importe: 0, medio: 'CASH', destino: '', fecha: this.toLocal(new Date()), operacion: '', observacion: '', porVerificar: porVerificarPorDefecto(this.cfg(), 'CASH') };
  }
  emptyProg(): WProg {
    return { id: uid(), vence: '', modo: 'PORCENTAJE', valor: 0, base: 'TOTAL' };
  }

  toLocal(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // ── Catálogos derivados ──
  /**
   * Fase 1 · solo los tipos con al menos una tarifa ACTIVA de la modalidad elegida (el tarifario es la
   * única fuente). Al editar una reserva antigua se conserva su tipo guardado si la modalidad no cambió.
   */
  roomTypeOpts() {
    const keep = this.modalidad === this.keepModalidad ? this.keepTypeIds : new Set<string>();
    return this.roomTypes()
      .filter((t) => this.ratesFor(t.id).length > 0 || keep.has(t.id))
      .map((t) => ({ label: t.name, value: t.id }));
  }
  private keepTypeIds = new Set<string>();
  private keepModalidad: Modalidad | null = null;
  attrOpts() {
    return this.attributes().map((a) => ({ label: a.name, value: a.name }));
  }
  /** Tarifas del tipo que corresponden a la modalidad (pernocte ↔ tarifa de pernocte) y están activas. */
  ratesFor(roomTypeId: string | null): Rate[] {
    if (!roomTypeId) return [];
    const pern = this.modalidad === 'PERNOCTE';
    return (this.ratesByType.get(roomTypeId) ?? []).filter((r) => r.status !== 'inactive' && isPernoctaRate(r) === pern);
  }
  private rateOf(r: WRoom): Rate | undefined {
    return r.rateId ? (this.ratesByType.get(r.roomTypeId ?? '') ?? []).find((x) => x.id === r.rateId) : undefined;
  }

  // ── Duración y precios (R1-B1) ──
  /** El usuario ya tocó las fechas: no se pisan con los horarios por defecto. */
  private datesTouched = false;
  readonly precioModoOpts = [
    { label: 'Noche', value: 'NOCHE' },
    { label: 'Total', value: 'TOTAL' },
  ];
  /** Por horas con tarifa elegida: la salida la fija la duración de la tarifa. */
  hourlyExitLocked(): boolean {
    return this.hourlyDurationMin() != null;
  }
  isPernocte(): boolean {
    return this.modalidad === 'PERNOCTE';
  }
  /** Noches de pernocte según la hora de salida de Políticas (misma regla que el servidor). */
  noches(): number {
    return nochesReserva(this.entradaAt, this.salidaAt, this.cfg()?.horarios.checkoutHora);
  }
  /** Entrada a la hora de ingreso de Políticas y salida al corte siguiente (nueva reserva). */
  private applyDefaultDates(): void {
    const h = this.cfg()?.horarios;
    const now = new Date();
    const inAt = atHour(now, h?.checkinHora, 14 * 60);
    this.entradaAt = this.toLocal(inAt);
    this.salidaAt = this.toLocal(this.cutAfter(inAt, 1));
    this.syncPrecios();
    this.scheduleAvailability();
  }
  /** Corte de salida (Políticas) n noches después de la entrada. */
  private cutAfter(entrada: Date, nights: number): Date {
    const h = this.cfg()?.horarios;
    const first = atHour(entrada, h?.checkoutHora, 12 * 60);
    if (first <= entrada) first.setDate(first.getDate() + 1);
    first.setDate(first.getDate() + Math.max(1, nights) - 1);
    return first;
  }
  /** Duración de la tarifa por horas elegida (la más larga si hay varias). */
  private hourlyDurationMin(): number | null {
    const mins = this.rooms.map((r) => this.rateOf(r)).filter((x): x is Rate => !!x && !isPernoctaRate(x)).map((x) => x.durationMinutes);
    return mins.length ? Math.max(...mins) : null;
  }
  /** Por horas: la salida = entrada + duración de la tarifa. */
  private syncHourlyExit(): void {
    const dur = this.hourlyDurationMin();
    if (this.isPernocte() || !dur || !this.entradaAt) return;
    this.salidaAt = this.toLocal(new Date(new Date(this.entradaAt).getTime() + dur * 60000));
  }
  /** Recalcula el total de cada habitación (pernocte por noche = noche × noches). */
  syncPrecios(): void {
    const n = this.noches();
    for (const r of this.rooms) {
      if (this.isPernocte() && r.precioModo === 'NOCHE' && r.precioNoche != null) r.precio = Math.round(r.precioNoche * n * 100) / 100;
    }
  }
  onModalidadChange(): void {
    this.datesTouched = true;
    // Las tarifas de la otra modalidad dejan de aplicar.
    const keep = this.modalidad === this.keepModalidad ? this.keepTypeIds : new Set<string>();
    let cleared = 0;
    for (const r of this.rooms) {
      const rate = this.rateOf(r);
      if (rate && isPernoctaRate(rate) !== this.isPernocte()) { r.rateId = null; r.precio = null; r.precioNoche = null; }
      // Fase 1 · el tipo sin tarifas activas de la nueva modalidad deja de ser válido: se limpia la unidad.
      if (r.roomTypeId && !this.ratesFor(r.roomTypeId).length && !keep.has(r.roomTypeId)) {
        r.roomTypeId = null; r.roomTypeName = ''; r.roomId = null; r.roomNumber = null; r.rateId = null; r.precio = null; r.precioNoche = null;
        cleared++;
      }
    }
    if (cleared) {
      this.messages.add({ severity: 'info', summary: 'Tipo de habitación limpiado', detail: `${cleared === 1 ? 'Un tipo elegido no tiene' : cleared + ' tipos elegidos no tienen'} tarifas ${this.isPernocte() ? 'de pernocte' : 'por horas'}. Vuelve a elegirlo.` });
    }
    if (this.isPernocte() && this.entradaAt) {
      const inAt = new Date(this.entradaAt);
      if (!this.salidaAt || new Date(this.salidaAt) <= inAt || durationMinutesOf(this.entradaAt, this.salidaAt) < 6 * 60) this.salidaAt = this.toLocal(this.cutAfter(inAt, 1));
    }
    this.syncHourlyExit();
    this.syncPrecios();
    this.scheduleAvailability();
  }
  onEntradaChange(): void {
    this.datesTouched = true;
    if (!this.entradaAt) return;
    if (this.isPernocte()) {
      // Conserva las noches: la salida se mueve al corte correspondiente.
      const n = this.salidaAt ? this.noches() : 1;
      this.salidaAt = this.toLocal(this.cutAfter(new Date(this.entradaAt), n));
    } else {
      this.syncHourlyExit();
    }
    this.syncPrecios();
    this.scheduleAvailability();
  }
  onSalidaChange(): void {
    this.datesTouched = true;
    this.syncPrecios();
    this.scheduleAvailability();
  }
  /** Pernocte: fija la cantidad de noches (mueve la salida al corte). */
  setNoches(n: number | null): void {
    if (!this.entradaAt || !n || n < 1) return;
    this.salidaAt = this.toLocal(this.cutAfter(new Date(this.entradaAt), Math.round(n)));
    this.syncPrecios();
    this.scheduleAvailability();
  }
  onPrecioModoChange(r: WRoom): void {
    if (r.precioModo === 'NOCHE') {
      if (r.precioNoche == null && r.precio != null) r.precioNoche = Math.round((r.precio / this.noches()) * 100) / 100;
    }
    this.syncPrecios();
  }
  onPrecioNocheChange(r: WRoom): void {
    this.syncPrecios();
    void r;
  }
  /** Duración de la reserva distinta a la de la tarifa por horas de la habitación. */
  duracionNoCoincide(r: WRoom): boolean {
    const rate = this.rateOf(r);
    if (!rate || isPernoctaRate(rate) || !this.entradaAt || !this.salidaAt) return false;
    return Math.abs(durationMinutesOf(this.entradaAt, this.salidaAt) - rate.durationMinutes) > 1;
  }

  onRoomTypeChange(r: WRoom): void {
    const t = this.roomTypes().find((x) => x.id === r.roomTypeId);
    r.roomTypeName = t?.name ?? '';
    r.rateId = null;
    r.roomId = null;
    r.roomNumber = null;
    // El precio del tipo anterior no aplica al nuevo tipo.
    r.precio = null;
    r.precioNoche = null;
  }
  onRateChange(r: WRoom): void {
    const rate = this.rateOf(r);
    if (!rate) return;
    if (isPernoctaRate(rate)) {
      // Pernocte: la tarifa es por noche → total = noche × noches.
      r.precioModo = 'NOCHE';
      r.precioNoche = Number(rate.price);
    } else {
      r.precio = Number(rate.price);
      this.syncHourlyExit();
      this.scheduleAvailability();
    }
    this.syncPrecios();
  }

  addRoom(): void {
    this.rooms = [...this.rooms, this.emptyRoom()];
  }
  removeRoom(r: WRoom): void {
    this.rooms = this.rooms.filter((x) => x.uid !== r.uid);
    if (this.rooms.length === 0) this.rooms = [this.emptyRoom()];
  }

  duracionLabel(): string {
    if (!this.entradaAt || !this.salidaAt) return '—';
    if (this.isPernocte()) {
      const n = this.noches();
      return `${n} ${n === 1 ? 'noche' : 'noches'}`;
    }
    const mins = durationMinutesOf(new Date(this.entradaAt).toISOString(), new Date(this.salidaAt).toISOString());
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m ? m + 'm' : ''}`.trim();
  }

  consultarDisponibilidad(): void {
    if (!this.datesValid()) {
      this.messages.add({ severity: 'warn', summary: 'Fechas', detail: 'Indica una entrada y salida válidas primero.' });
      return;
    }
    this.loadAvailability(false);
  }
  private datesValid(): boolean {
    return !!this.entradaAt && !!this.salidaAt && new Date(this.salidaAt) > new Date(this.entradaAt);
  }
  /** Re-consulta (con espera corta) cuando cambia el horario o la cochera. */
  scheduleAvailability(): void {
    if (this.availTimer) clearTimeout(this.availTimer);
    this.availTimer = setTimeout(() => {
      this.availTimer = null;
      if (this.datesValid()) this.loadAvailability(true);
    }, 600);
  }
  /** Consulta la disponibilidad real. silent = refresco automático (sin aviso de éxito). */
  loadAvailability(silent: boolean): void {
    if (!this.datesValid()) return;
    const vehicles = this.cochera.requiere ? this.cochera.vehiculos : 0;
    this.availabilityLoading = true;
    this.ops
      .reservationAvailability({ from: new Date(this.entradaAt).toISOString(), to: new Date(this.salidaAt).toISOString(), vehicles, excludeReservationId: this.editId ?? undefined })
      .subscribe({
        next: (res) => {
          this.availabilityLoading = false;
          this.availability.set(res.data?.rooms ?? []);
          this.availabilityTypes.set(res.data?.types ?? []);
          this.availabilityAt.set(res.data?.checkedAt ?? new Date().toISOString());
          this.parking.set(res.data?.parking ?? null);
          this.availabilityChecked = true;
          // Una habitación ya asignada que dejó de estar libre se avisa (no se quita sola).
          const lost = this.rooms.filter((r) => r.roomId && !this.availability().some((x) => x.id === r.roomId && x.available));
          if (lost.length && silent) {
            this.messages.add({ severity: 'warn', summary: 'Disponibilidad actualizada', detail: `Ya no está libre: ${lost.map((r) => 'Hab. ' + (r.roomNumber ?? '?')).join(', ')}. Elige otra o déjala por asignar.`, life: 8000 });
          }
          if (!silent) {
            const n = res.data?.availableCount ?? 0;
            this.messages.add({ severity: n > 0 ? 'success' : 'warn', summary: 'Disponibilidad', detail: `${n} habitación(es) disponible(s) para ese horario.` });
          }
        },
        error: (err: HttpErrorResponse) => {
          this.availabilityLoading = false;
          if (!silent) this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo consultar disponibilidad.' });
        },
      });
  }
  /** ¿La habitación cumple los requisitos obligatorios de la unidad? (atributos del tipo). */
  private cumpleRequisitos(x: AvailabilityRoom, r: WRoom): boolean {
    const attrs = (x.attributes ?? []).map((a) => a.toLowerCase());
    return r.requisitos.every((q) => attrs.includes(q.trim().toLowerCase()));
  }
  freeRoomsFor(r: WRoom): AvailabilityRoom[] {
    const taken = new Set(this.rooms.filter((o) => o.uid !== r.uid && o.roomId).map((o) => o.roomId));
    return this.availability().filter((x) => x.available && !taken.has(x.id) && (!r.roomTypeId || x.roomTypeId === r.roomTypeId) && this.cumpleRequisitos(x, r));
  }
  /** La habitación asignada a la fila ya no está libre en el horario consultado. */
  assignedLost(r: WRoom): AvailabilityRoom | null {
    if (!r.roomId || !this.availabilityChecked) return null;
    const x = this.availability().find((a) => a.id === r.roomId);
    return x && !x.available ? x : null;
  }
  /** Cupo del tipo en el horario (reservas sin número que ya lo comprometen). */
  typeInfo(r: WRoom): AvailabilityType | null {
    return this.availabilityTypes().find((t) => t.roomTypeId === r.roomTypeId) ?? null;
  }
  /** Ninguna habitación del tipo cumple los requisitos obligatorios elegidos. */
  requisitosImposibles(r: WRoom): boolean {
    if (!r.roomTypeId || !r.requisitos.length || !this.availabilityChecked) return false;
    const ofType = this.availability().filter((x) => x.roomTypeId === r.roomTypeId);
    return ofType.length > 0 && !ofType.some((x) => this.cumpleRequisitos(x, r));
  }
  /** Filas sin número de este tipo vs. habitaciones compatibles libres (el servidor lo valida igual). */
  sinCupo(r: WRoom): { libres: number; pedidas: number } | null {
    if (r.roomId || !r.roomTypeId || !this.availabilityChecked) return null;
    const assignedHere = new Set(this.rooms.filter((o) => o.roomId).map((o) => o.roomId));
    const libres = this.availability().filter((x) => x.available && x.roomTypeId === r.roomTypeId && !assignedHere.has(x.id) && this.cumpleRequisitos(x, r)).length;
    const pedidas = this.rooms.filter((o) => !o.roomId && o.roomTypeId === r.roomTypeId).length;
    return pedidas > libres ? { libres, pedidas } : null;
  }
  /** Habitaciones ocupadas del tipo (para mostrar el motivo del conflicto). */
  busyRoomsFor(r: WRoom): AvailabilityRoom[] {
    return this.availability().filter((x) => !x.available && (!r.roomTypeId || x.roomTypeId === r.roomTypeId));
  }
  onAssignRoom(r: WRoom): void {
    const room = this.availability().find((x) => x.id === r.roomId);
    r.roomNumber = room?.number ?? null;
  }

  // ── Huéspedes ──
  openHuesped(roomUid: string): void {
    this.huespedRoomUid = roomUid;
    this.huespedForm = this.emptyHuesped();
    this.huespedLookup.set(null);
    this.lastHuespedDoc = '';
    this.huespedDialog = true;
  }
  saveHuesped(): void {
    if (!this.huespedForm.firstName.trim()) {
      this.messages.add({ severity: 'warn', summary: 'Falta el nombre', detail: 'Ingresa al menos el nombre del huésped.' });
      return;
    }
    const room = this.rooms.find((x) => x.uid === this.huespedRoomUid);
    if (room) room.huespedes = [...room.huespedes, { ...this.huespedForm }];
    this.huespedDialog = false;
  }
  removeHuesped(room: WRoom, h: WHuesped): void {
    room.huespedes = room.huespedes.filter((x) => x.uid !== h.uid);
  }

  // ── Búsqueda por documento (PMS → RENIEC/SUNAT), responsable y huéspedes ──
  private readonly docLookup = inject(DocumentLookupService);
  readonly contactoLookup = signal<DocumentLookup | null>(null);
  readonly contactoBusy = signal(false);
  readonly huespedLookup = signal<DocumentLookup | null>(null);
  readonly huespedBusy = signal(false);
  private lastContactoDoc = '';
  private lastHuespedDoc = '';
  lookupLabel = lookupSourceLabel;

  onContactoTipo(): void {
    // Empresa → RUC por defecto; persona → DNI (si aún no se escribió número).
    if (!this.contacto.documentNumber.trim()) this.contacto.documentType = this.contacto.tipo === 'EMPRESA' ? 'RUC' : 'DNI';
  }
  onContactoDocInput(): void {
    const key = `${this.contacto.documentType}:${this.contacto.documentNumber.trim()}`;
    if (this.contactoLookup() && key !== this.lastContactoDoc) {
      // Cambió el documento: deja de estar vinculado al cliente anterior.
      this.contactoLookup.set(null);
      this.contacto.guestId = null;
    }
    if ((this.contacto.documentType === 'DNI' || this.contacto.documentType === 'RUC') && docReady(this.contacto.documentType, this.contacto.documentNumber) && key !== this.lastContactoDoc) {
      this.buscarContacto();
    }
  }
  buscarContacto(): void {
    const type = this.contacto.documentType;
    const num = this.contacto.documentNumber.trim();
    if (!docReady(type, num)) {
      this.messages.add({ severity: 'warn', summary: 'Documento incompleto', detail: type === 'RUC' ? 'El RUC tiene 11 dígitos.' : type === 'DNI' ? 'El DNI tiene 8 dígitos.' : 'Ingresa el número de documento.' });
      return;
    }
    this.lastContactoDoc = `${type}:${num}`;
    this.contactoBusy.set(true);
    this.docLookup.lookup(type, num).subscribe({
      next: (l) => {
        this.contactoBusy.set(false);
        this.contactoLookup.set(l);
        if (l.source) {
          const name = type === 'RUC' ? l.firstName : `${l.firstName} ${l.lastName}`.trim();
          this.contacto.nombre = name;
          this.contacto.firstName = l.firstName;
          this.contacto.lastName = l.lastName;
          this.contacto.guestId = l.guestId;
          if (l.source === 'PMS') {
            if (!this.contacto.telefono.trim() && l.phone) this.contacto.telefono = l.phone;
            if (!this.contacto.email.trim() && l.email) this.contacto.email = l.email;
            if (l.blacklisted) this.messages.add({ severity: 'warn', summary: 'Cliente en lista negra', detail: `${name} figura en la lista negra del PMS.` });
          }
        } else if (l.warning) {
          this.messages.add({ severity: 'warn', summary: type === 'RUC' ? 'Consulta RUC' : 'Consulta de documento', detail: l.warning });
        }
      },
      error: (e: HttpErrorResponse) => {
        this.contactoBusy.set(false);
        this.messages.add({ severity: 'error', summary: 'Consulta de documento', detail: e.error?.error?.message ?? 'No se pudo consultar el documento.' });
      },
    });
  }
  onHuespedDocInput(): void {
    const f = this.huespedForm;
    const key = `${f.documentType}:${f.documentNumber.trim()}`;
    if (this.huespedLookup() && key !== this.lastHuespedDoc) { this.huespedLookup.set(null); f.guestId = null; }
    if ((f.documentType === 'DNI' || f.documentType === 'RUC') && docReady(f.documentType, f.documentNumber) && key !== this.lastHuespedDoc) this.buscarHuesped();
  }
  buscarHuesped(): void {
    const f = this.huespedForm;
    const type = f.documentType;
    const num = f.documentNumber.trim();
    if (!docReady(type, num)) {
      this.messages.add({ severity: 'warn', summary: 'Documento incompleto', detail: type === 'DNI' ? 'El DNI tiene 8 dígitos.' : 'Ingresa el número de documento.' });
      return;
    }
    this.lastHuespedDoc = `${type}:${num}`;
    this.huespedBusy.set(true);
    this.docLookup.lookup(type, num).subscribe({
      next: (l) => {
        this.huespedBusy.set(false);
        this.huespedLookup.set(l);
        if (l.source) {
          f.firstName = l.firstName;
          f.lastName = l.lastName;
          f.guestId = l.guestId;
          if (l.source === 'PMS' && !f.phone.trim() && l.phone) f.phone = l.phone;
          if (l.blacklisted) this.messages.add({ severity: 'warn', summary: 'Cliente en lista negra', detail: `${l.fullName} figura en la lista negra del PMS.` });
        } else if (l.warning) {
          this.messages.add({ severity: 'warn', summary: 'Consulta de documento', detail: l.warning });
        }
      },
      error: (e: HttpErrorResponse) => {
        this.huespedBusy.set(false);
        this.messages.add({ severity: 'error', summary: 'Consulta de documento', detail: e.error?.error?.message ?? 'No se pudo consultar el documento.' });
      },
    });
  }

  // ── Cliente ──
  searchGuests(): void {
    this.catalog.guests.list({ pageSize: 20, search: this.guestSearch || undefined }).subscribe((r) => this.guestResults.set(r.data ?? []));
  }
  onGuestPick(): void {
    const g = this.guestResults().find((x) => x.id === this.contacto.guestId);
    if (g) {
      this.contacto.nombre = `${g.firstName} ${g.lastName ?? ''}`.trim();
      this.contacto.documentType = g.documentType;
      this.contacto.documentNumber = g.documentNumber;
      this.contacto.telefono = g.phone ?? '';
      this.contacto.email = g.email ?? '';
      this.contacto.firstName = g.firstName;
      this.contacto.lastName = g.lastName ?? '';
      this.lastContactoDoc = `${g.documentType}:${(g.documentNumber ?? '').trim()}`;
      this.contactoLookup.set({ source: 'PMS', guestId: g.id, documentType: g.documentType, documentNumber: g.documentNumber, firstName: g.firstName, lastName: g.lastName ?? '', fullName: this.contacto.nombre, phone: g.phone ?? null, email: g.email ?? null, blacklisted: false, warning: null });
    }
  }

  // ── Pagos ──
  openPago(): void {
    if (this.totalVal <= 0) {
      this.messages.add({ severity: 'warn', summary: 'Falta el precio', detail: 'Indica el precio de las habitaciones (paso 1) antes de registrar un pago.' });
      return;
    }
    this.pagoForm = this.emptyPago();
    this.pagoPct = null;
    this.setPagoModo('OPTIMO');
    this.pagoDialog = true;
  }
  get minPct(): number { return this.cfg()?.adelantos.minimoPct ?? 0; }
  get optPct(): number { return this.cfg()?.adelantos.optimoPct ?? 0; }
  get notaAdelanto(): string { return this.cfg()?.adelantos.notaInterna ?? ''; }
  /** Importe que falta abonar para llegar al % indicado (descontando lo ya abonado). */
  faltaPara(pct: number): number { return Math.max(0, Math.round((pctOf(this.totalVal, pct) - this.pagadoCuenta) * 100) / 100); }
  /** R1-B4 · el medio define si el pago queda por verificar (Políticas). */
  onPagoMedio(): void { this.pagoForm.porVerificar = porVerificarPorDefecto(this.cfg(), this.pagoForm.medio); }
  readonly canApprove = this.auth.can('operations', 'approve');
  /** Declarar verificado un medio que por defecto queda por verificar exige aprobación. */
  get pvLocked(): boolean { return porVerificarPorDefecto(this.cfg(), this.pagoForm.medio) && !this.canApprove; }
  setPagoModo(m: PagoModo): void {
    this.pagoModo = m;
    const r = (n: number): number => Math.round(n * 100) / 100;
    if (m === 'MINIMO') this.pagoForm.importe = this.faltaPara(this.minPct);
    else if (m === 'OPTIMO') this.pagoForm.importe = this.faltaPara(this.optPct);
    else if (m === 'TOTAL') this.pagoForm.importe = r(Math.max(0, this.saldoVal));
    else if (m === 'PCT') this.pagoForm.importe = this.pagoPct != null ? this.faltaPara(this.pagoPct) : 0;
  }
  onPagoPct(): void { if (this.pagoModo === 'PCT') this.setPagoModo('PCT'); }
  /** Estado de pago que resultaría tras agregar el pago del modal. */
  get estadoTrasPago(): PagoEstado { return pagoEstadoOf(this.totalVal, this.pagadoCuenta + (this.pagoForm.porVerificar ? 0 : this.pagoForm.importe || 0), this.minPct); }
  get saldoTrasPago(): number { return Math.round((this.totalVal - this.pagadoTotal - (this.pagoForm.importe || 0)) * 100) / 100; }
  savePago(): void {
    if (this.pagoForm.importe <= 0) {
      this.messages.add({ severity: 'warn', summary: 'Importe inválido', detail: 'El pago debe ser mayor a 0.' });
      return;
    }
    if (this.saldoTrasPago < -0.009) {
      this.messages.add({ severity: 'warn', summary: 'Sobrepago', detail: `El pago excede el saldo en S/ ${(-this.saldoTrasPago).toFixed(2)}.` });
      return;
    }
    if (paymentRequiresReference(this.pagoForm.medio) && !this.pagoForm.operacion.trim()) {
      this.messages.add({ severity: 'warn', summary: 'Falta el código de operación', detail: 'Los pagos con Yape, Plin, Transferencia, Tarjeta u Otros requieren el código de operación.' });
      return;
    }
    this.pagos = [...this.pagos, { ...this.pagoForm }];
    this.pagoDialog = false;
  }
  removePago(p: WPago): void {
    this.pagos = this.pagos.filter((x) => x.id !== p.id);
  }
  openProg(): void {
    this.progForm = this.emptyProg();
    this.progDialog = true;
  }
  saveProg(): void {
    this.programados = [...this.programados, { ...this.progForm }];
    this.progDialog = false;
  }
  removeProg(p: WProg): void {
    this.programados = this.programados.filter((x) => x.id !== p.id);
  }

  // ── Totales ──
  get totalVal(): number {
    const rooms = this.rooms.reduce((s, r) => s + (r.precio ?? 0), 0);
    const cochera = this.cochera.requiere ? this.cochera.precio ?? 0 : 0;
    return rooms + cochera;
  }
  get pagadoVal(): number {
    return this.pagos.reduce((s, p) => s + (p.importe ?? 0), 0);
  }
  /** Abonado total = pagos ya registrados (edición) + pagos nuevos del asistente. */
  get pagadoTotal(): number {
    return Math.round((this.pagosExistentes.filter((p) => p.estado !== 'ANULADO').reduce((s, p) => s + (p.importe ?? 0), 0) + this.pagadoVal) * 100) / 100;
  }
  /** R1-B4 · abonado que CUENTA para el adelanto (sin pagos por verificar ni anulados). */
  get pagadoCuenta(): number {
    const prev = this.pagosExistentes.filter((p) => p.estado !== 'ANULADO' && p.estado !== 'POR_VERIFICAR').reduce((s, p) => s + (p.importe ?? 0), 0);
    const nuevos = this.pagos.filter((p) => !p.porVerificar).reduce((s, p) => s + (p.importe ?? 0), 0);
    return Math.round((prev + nuevos) * 100) / 100;
  }
  get porVerificarVal(): number {
    return Math.round(this.pagos.filter((p) => p.porVerificar).reduce((s, p) => s + (p.importe ?? 0), 0) * 100) / 100;
  }
  get saldoVal(): number {
    return Math.round((this.totalVal - this.pagadoTotal) * 100) / 100;
  }
  /** Estado de pago con el que quedará la reserva al guardar. */
  get estadoResultante(): PagoEstado {
    return pagoEstadoOf(this.totalVal, this.pagadoCuenta, this.minPct);
  }
  get estadoResultanteLabel(): string {
    const st = this.estadoResultante;
    return st === 'SIN_PAGO' ? 'Tentativa (sin abono) · no garantiza la habitación'
      : st === 'ABONO_INSUFICIENTE' ? 'Pendiente de confirmación (abono insuficiente)'
      : st === 'PARCIAL' ? 'Confirmada · pago parcial'
      : 'Confirmada · pago total';
  }
  /** WhatsApp obligatorio según el estado resultante (Políticas › Requisitos de contacto). */
  get whatsappObligatorio(): boolean {
    const c = this.cfg()?.contacto;
    if (!c) return true;
    const st = this.estadoResultante;
    return st === 'SIN_PAGO' ? c.whatsappTentativa : st === 'ABONO_INSUFICIENTE' ? c.whatsappAbonoInsuficiente : st === 'PARCIAL' ? c.whatsappPagoParcial : c.whatsappPagoTotal;
  }
  get whatsappValido(): boolean {
    return isValidWhatsapp(this.contacto.telefono);
  }
  progImporte(p: WProg): number {
    if (p.modo === 'FIJO') return p.valor;
    const base = p.base === 'TOTAL' ? this.totalVal : this.saldoVal;
    return Math.round(base * (p.valor / 100) * 100) / 100;
  }

  // ── Navegación de pasos ──
  next(): void {
    if (this.step() === 1 && !this.validateStep1()) return;
    if (this.step() < 4) this.step.set(this.step() + 1);
  }
  back(): void {
    if (this.step() > 1) this.step.set(this.step() - 1);
  }
  validateStep1(): boolean {
    if (!this.entradaAt || !this.salidaAt) {
      this.messages.add({ severity: 'warn', summary: 'Fechas incompletas', detail: 'Indica entrada y salida.' });
      return false;
    }
    if (new Date(this.salidaAt) <= new Date(this.entradaAt)) {
      this.messages.add({ severity: 'warn', summary: 'Rango inválido', detail: 'La salida debe ser posterior a la entrada.' });
      return false;
    }
    if (this.rooms.some((r) => !r.roomTypeId)) {
      this.messages.add({ severity: 'warn', summary: 'Falta tipo', detail: 'Cada habitación necesita un tipo.' });
      return false;
    }
    return this.validatePrecios();
  }
  /** Precio > 0 por habitación y duración coherente con la tarifa por horas (el servidor valida lo mismo). */
  private validatePrecios(): boolean {
    this.syncPrecios();
    const i = this.rooms.findIndex((r) => !(Number(r.precio) > 0));
    if (i >= 0) {
      this.messages.add({ severity: 'warn', summary: 'Falta el precio', detail: `Habitación ${i + 1}: elige una tarifa o indica el precio.` });
      return false;
    }
    const j = this.rooms.findIndex((r) => this.duracionNoCoincide(r));
    if (j >= 0) {
      this.messages.add({ severity: 'warn', summary: 'Duración distinta a la tarifa', detail: `Habitación ${j + 1}: la tarifa por horas no coincide con la entrada y salida. Ajusta la salida o la tarifa.` });
      return false;
    }
    const ids = this.rooms.map((r) => r.roomId).filter((x): x is string => !!x);
    if (new Set(ids).size !== ids.length) {
      this.messages.add({ severity: 'warn', summary: 'Habitación repetida', detail: 'Una misma habitación está elegida dos veces.' });
      return false;
    }
    return true;
  }

  // ── Construcción del modelo rico ──
  buildReserva(estado: ReservaEstado): Reserva {
    const entradaISO = new Date(this.entradaAt).toISOString();
    const salidaISO = new Date(this.salidaAt).toISOString();
    const placas = this.cochera.placasText.split(',').map((s) => s.trim()).filter(Boolean);
    return {
      id: this.editId ?? 'tmp-' + uid(),
      codigo: this.codigo,
      estadoReserva: estado,
      estadoPago: this.estadoResultante,
      estadoAsignacion: this.rooms.every((r) => r.roomId) ? 'ASIGNADA' : this.rooms.some((r) => r.roomId) ? 'PARCIAL' : 'SIN_ASIGNAR',
      modalidad: this.modalidad,
      entradaAt: entradaISO,
      salidaAt: salidaISO,
      contacto: {
        tipo: this.contacto.tipo,
        guestId: this.contacto.guestId,
        documentType: this.contacto.documentType,
        documentNumber: this.contacto.documentNumber,
        nombre: this.contacto.nombre,
        telefono: this.contacto.telefono,
        telefonoAlt: this.contacto.telefonoAlt,
        email: this.contacto.email,
        seHospeda: this.contacto.seHospeda,
        hospedajeRoomUid: this.contacto.hospedajeRoomUid,
      },
      habitaciones: this.rooms.map((r) => ({
        uid: r.uid,
        roomTypeId: r.roomTypeId,
        roomTypeName: r.roomTypeName,
        roomId: r.roomId,
        roomNumber: r.roomNumber,
        rateId: r.rateId,
        precio: r.precio,
        adults: r.adults,
        children: r.children,
        guestsCount: r.adults + r.children,
        requisitos: r.requisitos,
        preferencias: r.preferencias,
        huespedes: r.huespedes.map((h) => ({ uid: h.uid, firstName: h.firstName, lastName: h.lastName, documentType: h.documentType, documentNumber: h.documentNumber, nationality: h.nationality, phone: h.phone })),
        estadoUnidad: r.roomId ? 'ASIGNADA' : 'RESERVADA',
      })),
      cochera: { requiere: this.cochera.requiere, vehiculos: this.cochera.vehiculos, estado: this.cochera.estado, precio: this.cochera.precio, placas },
      origen: this.origen,
      total: this.totalVal || null,
      pagado: this.pagadoVal,
      saldo: this.totalVal ? this.saldoVal : null,
      pagos: this.pagos.map((p) => ({ id: p.id, importe: p.importe, medio: p.medio, destino: p.destino, fecha: new Date(p.fecha).toISOString(), operacion: p.operacion, observacion: p.observacion, tipo: 'RECIBIDO' as const })),
      pagosProgramados: this.programados.map((p) => ({ id: p.id, vence: p.vence ? new Date(p.vence).toISOString() : '', modo: p.modo, valor: p.valor, base: p.base, importeCalculado: this.progImporte(p) })),
      documentos: [],
      condiciones: {
        politicaNombre: this.condiciones.politica || null,
        politicaVersion: this.condiciones.politicaVersion || null,
        adelantoRequerido: this.condiciones.adelanto,
        plazoPago: this.condiciones.pago || null,
        venceTentativaAt: this.condiciones.venceTentativa ? new Date(this.condiciones.venceTentativa).toISOString() : null,
        pago: this.condiciones.pago || null,
        cancelacion: this.condiciones.cancelacion || null,
        reprogramacion: this.condiciones.reprogramacion || null,
        noShow: this.condiciones.noShow || null,
        aceptacionTexto: this.condiciones.aceptacionTexto || null,
        aceptacion: this.condiciones.aceptacion,
        aceptacionEstado: this.condiciones.aceptacion,
        aceptacionAt: this.condiciones.aceptacion === 'REGISTRADA' ? this.condiciones.aceptacionAt ?? new Date().toISOString() : null,
        toleranciaMin: this.toleranciaEfectiva.min,
        toleranciaOrigen: this.toleranciaEfectiva.origen,
      },
      comprobante: { tipo: this.comprobante.tipo, docType: this.comprobante.docType || null, docNumber: this.comprobante.docNumber || null, nombre: this.comprobante.nombre || null, direccion: this.comprobante.direccion || null },
      toleranciaMin: this.toleranciaEfectiva.min,
      notaInterna: this.notaInterna || null,
      observacionCliente: this.observacionCliente || null,
      createdAt: new Date().toISOString(),
      createdByName: this.auth.can('operations', 'create') ? 'Recepción' : null,
      origin: this.editingDemo ? 'DEMO' : 'REAL',
      persistencia: 'PENDIENTE_CONEXION',
    };
  }

  private hydrate(r: Reserva): void {
    this.codigo = r.codigo;
    if (this.editId && r.codigo) this.breadcrumb.set(this.editId, `Reserva ${r.codigo}`); // breadcrumb legible
    this.editingDemo = r.origin === 'DEMO';
    this.modalidad = r.modalidad;
    this.keepModalidad = r.modalidad;
    this.keepTypeIds = new Set(r.habitaciones.map((h) => h.roomTypeId).filter((x): x is string => !!x));
    this.entradaAt = this.toLocal(new Date(r.entradaAt));
    this.salidaAt = this.toLocal(new Date(r.salidaAt));
    this.datesTouched = true;
    this.rooms = r.habitaciones.map((h) => ({
      uid: h.uid,
      roomTypeId: h.roomTypeId,
      roomTypeName: h.roomTypeName ?? '',
      roomId: h.roomId ?? null,
      roomNumber: h.roomNumber ?? null,
      rateId: h.rateId ?? null,
      precio: h.precio ?? null,
      precioModo: h.precioNoche != null ? 'NOCHE' : 'TOTAL',
      precioNoche: h.precioNoche ?? null,
      adults: h.adults ?? h.guestsCount ?? 1,
      children: h.children ?? 0,
      requisitos: [...h.requisitos],
      preferencias: [...h.preferencias],
      huespedes: h.huespedes.map((x) => ({ uid: x.uid, guestId: (x as { guestId?: string | null }).guestId ?? null, firstName: x.firstName, lastName: x.lastName ?? '', documentType: x.documentType ?? 'DNI', documentNumber: x.documentNumber ?? '', nationality: x.nationality ?? '', phone: x.phone ?? '' })),
    }));
    if (this.rooms.length === 0) this.rooms = [this.emptyRoom()];
    this.cochera = { requiere: r.cochera.requiere, vehiculos: r.cochera.vehiculos || 1, estado: r.cochera.estado, precio: r.cochera.precio ?? null, placasText: r.cochera.placas.join(', ') };
    this.scheduleAvailability();
    this.contacto = {
      tipo: r.contacto.tipo,
      guestId: r.contacto.guestId ?? null,
      documentType: r.contacto.documentType ?? 'DNI',
      documentNumber: r.contacto.documentNumber ?? '',
      nombre: r.contacto.nombre,
      firstName: '',
      lastName: '',
      telefono: r.contacto.telefono ?? '',
      telefonoAlt: r.contacto.telefonoAlt ?? '',
      email: r.contacto.email ?? '',
      seHospeda: r.contacto.seHospeda ?? false,
      hospedajeRoomUid: r.contacto.hospedajeRoomUid ?? null,
    };
    this.origen = r.origen;
    if (r.origin === 'DEMO') {
      this.pagos = r.pagos.map((p) => ({ id: p.id, importe: p.importe, medio: p.medio, destino: p.destino ?? '', fecha: this.toLocal(new Date(p.fecha)), operacion: p.operacion ?? '', observacion: p.observacion ?? '', porVerificar: p.estado === 'POR_VERIFICAR' }));
    } else {
      // Reserva real: los pagos ya están en caja; se muestran sin poder editarlos ni duplicarlos.
      this.pagosExistentes = r.pagos;
      this.pagos = [];
    }
    // FASE 2 · condiciones CONGELADAS de la reserva (no se re-toman de Políticas al editar).
    const c = r.condiciones;
    this.condiciones = {
      politica: c.politica?.nombre ?? c.politicaNombre ?? '',
      politicaVersion: c.politica?.version ?? c.politicaVersion ?? '',
      politicaTextoCliente: c.politica?.textoCliente ?? '',
      adelanto: c.adelantoRequerido ?? null,
      venceTentativa: c.venceTentativaAt ? this.toLocal(new Date(c.venceTentativaAt)) : '',
      pago: c.pago ?? c.plazoPago ?? '',
      cancelacion: c.cancelacion ?? '',
      reprogramacion: c.reprogramacion ?? '',
      noShow: c.noShow ?? '',
      aceptacionTexto: c.aceptacionTexto ?? '',
      aceptacion: c.aceptacionEstado ?? c.aceptacion ?? 'PENDIENTE',
      aceptacionAt: c.aceptacionAt ?? null,
    };
    this.baseTextos = { pago: this.condiciones.pago, cancelacion: this.condiciones.cancelacion, reprogramacion: this.condiciones.reprogramacion, noShow: this.condiciones.noShow, aceptacionTexto: this.condiciones.aceptacionTexto };
    this.acuerdoCondiciones = false;
    const cp = r.comprobante;
    this.comprobante = cp
      ? { tipo: cp.tipo, docType: cp.docType ?? (cp.tipo === 'FACTURA' ? 'RUC' : 'DNI'), docNumber: cp.docNumber ?? '', nombre: cp.nombre ?? '', direccion: cp.direccion ?? '' }
      : { tipo: 'DESPUES', docType: 'DNI', docNumber: '', nombre: '', direccion: '' };
    this.programados = r.pagosProgramados.map((p) => ({ id: p.id, vence: p.vence ? this.toLocal(new Date(p.vence)) : '', modo: p.modo, valor: p.valor, base: p.base }));
    this.notaInterna = r.notaInterna ?? '';
    const origen: ToleranciaOrigen = c.toleranciaOrigen ?? (r.toleranciaMin != null ? 'ACUERDO' : 'POLITICA');
    this.toleranciaAcuerdo = origen === 'ACUERDO';
    this.toleranciaMin = this.toleranciaAcuerdo ? r.toleranciaMin ?? c.toleranciaMin ?? null : null;
    this.toleranciaPolitica = c.toleranciaPoliticaMin ?? (origen === 'POLITICA' ? c.toleranciaMin ?? null : null) ?? this.cfg()?.tolerancia.porDefectoMin ?? null;
    this.observacionCliente = r.observacionCliente ?? '';
  }

  // ── Guardado ──
  guardar(): void {
    const estado: 'TENTATIVA' | 'CONFIRMADA' = this.estadoResultante === 'PARCIAL' || this.estadoResultante === 'PAGADO' ? 'CONFIRMADA' : 'TENTATIVA';
    if (!this.contacto.nombre && !this.contacto.guestId) {
      this.messages.add({ severity: 'warn', summary: 'Falta el contacto', detail: 'Indica quién reserva (paso 2).' });
      this.step.set(2);
      return;
    }
    if (this.rooms.some((r) => !r.roomTypeId)) {
      this.messages.add({ severity: 'warn', summary: 'Falta tipo', detail: 'Cada habitación necesita un tipo (paso 1).' });
      this.step.set(1);
      return;
    }
    if (!this.validatePrecios()) {
      this.step.set(1);
      return;
    }
    if (this.contacto.telefono.trim() ? !this.whatsappValido : this.whatsappObligatorio) {
      this.messages.add({ severity: 'warn', summary: 'WhatsApp del responsable', detail: this.contacto.telefono.trim() ? 'El número de WhatsApp no es válido (ej. 987 654 321 o +51 987 654 321).' : 'El número de WhatsApp es obligatorio para una tentativa, un abono insuficiente o un pago parcial.' });
      this.step.set(2);
      return;
    }
    const compErr = this.comprobanteError();
    if (compErr) {
      this.messages.add({ severity: 'warn', summary: 'Datos para comprobante', detail: compErr });
      this.step.set(3);
      return;
    }
    const textos = [this.condiciones.pago, this.condiciones.cancelacion, this.condiciones.reprogramacion, this.condiciones.noShow, this.condiciones.aceptacionTexto];
    if (textos.some((t) => t.length > TERMS_MAX)) {
      this.messages.add({ severity: 'warn', summary: 'Condiciones', detail: `Cada texto de condiciones admite hasta ${TERMS_MAX} caracteres.` });
      this.step.set(3);
      return;
    }
    if (this.toleranciaEfectiva.origen === 'ACUERDO' && (Number(this.toleranciaMin) < 0 || Number(this.toleranciaMin) > 720 || !Number.isInteger(Number(this.toleranciaMin)))) {
      this.messages.add({ severity: 'warn', summary: 'Tolerancia', detail: 'La tolerancia acordada debe ser un número entero de 0 a 720 minutos.' });
      this.step.set(3);
      return;
    }
    // En Modo demostración (o editando una reserva demo) se guarda aislado, sin tocar backend.
    if (this.editingDemo || this.store.isDemo()) {
      const reserva = this.buildReserva(estado);
      if (this.mode === 'edit' && this.editingDemo) this.store.updateDemoReserva(reserva);
      else this.store.addDemoReserva(reserva);
      this.messages.add({ severity: 'info', summary: 'Guardado en Demostración', detail: 'No se tocó el backend ni la caja. Visible solo en Modo demostración.' });
      this.router.navigate(['/operations/reservas', reserva.id], { queryParams: { doc: 1 } });
      return;
    }
    this.realSave();
  }

  /** Nombres separados (RENIEC/SUNAT/PMS) solo si el nombre visible no se editó a mano. */
  private contactoNames(): { firstName?: string; lastName?: string } {
    const f = this.contacto.firstName.trim();
    if (!f) return {};
    const joined = (this.contacto.documentType === 'RUC' ? f : `${f} ${this.contacto.lastName}`).trim().replace(/\s+/g, ' ');
    return joined.toUpperCase() === this.contacto.nombre.trim().replace(/\s+/g, ' ').toUpperCase() ? { firstName: f, lastName: this.contacto.lastName.trim() } : {};
  }

  private buildApiInput(): ReservaApiInput {
    const placas = this.cochera.placasText.split(',').map((s) => s.trim()).filter(Boolean);
    return {
      codigo: this.codigo,
      modalidad: this.modalidad,
      entradaAt: new Date(this.entradaAt).toISOString(),
      salidaAt: new Date(this.salidaAt).toISOString(),
      origen: this.origen,
      contacto: {
        tipo: this.contacto.tipo,
        guestId: this.contacto.guestId,
        documentType: this.contacto.documentType,
        documentNumber: this.contacto.documentNumber,
        nombre: this.contacto.nombre,
        ...this.contactoNames(),
        telefono: this.contacto.telefono,
        telefonoAlt: this.contacto.telefonoAlt,
        email: this.contacto.email,
      },
      habitaciones: this.rooms.map((r) => ({
        roomTypeId: r.roomTypeId as string,
        roomTypeName: r.roomTypeName,
        roomId: r.roomId,
        rateId: r.rateId,
        precio: r.precio,
        precioNoche: this.isPernocte() && r.precioModo === 'NOCHE' ? r.precioNoche : null,
        adults: r.adults,
        children: r.children,
        requisitos: r.requisitos,
        preferencias: r.preferencias,
        huespedes: r.huespedes.map((g) => ({ guestId: g.guestId ?? null, firstName: g.firstName, lastName: g.lastName, documentType: g.documentType, documentNumber: g.documentNumber, nationality: g.nationality, phone: g.phone })),
      })),
      cochera: { requiere: this.cochera.requiere, vehiculos: this.cochera.vehiculos, estado: this.cochera.estado, precio: this.cochera.precio, placas },
      // En edición los pagos no se reenvían: el servidor los conserva intactos.
      pagos: this.mode === 'edit' ? [] : this.pagos.map((p) => ({ importe: p.importe, medio: p.medio, destino: p.destino, operacion: p.operacion, observacion: p.observacion, fecha: new Date(p.fecha).toISOString(), porVerificar: p.porVerificar })),
      pagosProgramados: this.programados.map((p) => ({ vence: p.vence ? new Date(p.vence).toISOString() : null, modo: p.modo, valor: p.valor, base: p.base })),
      // FASE 2 · textos de condiciones: los de Políticas (o los congelados al editar) salvo acuerdo
      // particular. Vacío = el servidor usa los de Políticas al crear / conserva los congelados al editar.
      condiciones: {
        politicaNombre: this.condiciones.politica || null,
        politicaVersion: this.condiciones.politicaVersion || null,
        adelantoRequerido: this.condiciones.adelanto,
        venceTentativaAt: this.condiciones.venceTentativa ? new Date(this.condiciones.venceTentativa).toISOString() : null,
        pago: this.condiciones.pago.trim() || null,
        cancelacion: this.condiciones.cancelacion.trim() || null,
        reprogramacion: this.condiciones.reprogramacion.trim() || null,
        noShow: this.condiciones.noShow.trim() || null,
        aceptacionTexto: this.condiciones.aceptacionTexto.trim() || null,
        aceptacion: this.condiciones.aceptacion,
      },
      // Solo datos informativos: no dispara la emisión electrónica.
      comprobante:
        this.comprobante.tipo === 'DESPUES'
          ? { tipo: 'DESPUES' }
          : { tipo: this.comprobante.tipo, docType: this.comprobante.docType || null, docNumber: this.comprobante.docNumber.trim() || null, nombre: this.comprobante.nombre.trim() || null, direccion: this.comprobante.tipo === 'FACTURA' ? this.comprobante.direccion.trim() || null : null },
      notaInterna: this.notaInterna || null,
      observacionCliente: this.observacionCliente || null,
      // null = tolerancia heredada de Políticas (el servidor la congela igual en la reserva).
      toleranciaMin: this.toleranciaEfectiva.origen === 'ACUERDO' ? this.toleranciaEfectiva.min : null,
    };
  }

  private realSave(): void {
    const dto = this.buildApiInput();
    this.saving.set(true);
    const req$ = this.mode === 'edit' && this.editId && !this.editingDemo ? this.ops.reservationUpdate(this.editId, dto) : this.ops.reservationCreate(dto);
    req$.subscribe({
      next: (res) => {
        this.saving.set(false);
        this.store.setSource('REAL');
        const st = (res.data as Reserva | undefined)?.estadoPago;
        this.messages.add({ severity: 'success', summary: 'Reserva guardada', detail: st ? `Estado: ${PAGO_ESTADO_META[st]?.label ?? st}.` : 'Guardada en el sistema.' });
        const newId = res.data?.id ?? this.editId;
        if (newId && this.fromProformaId) this.ops.proformaConvert(this.fromProformaId, { reservationId: newId }).subscribe({ next: () => undefined, error: () => undefined });
        if (newId) this.router.navigate(['/operations/reservas', newId], { queryParams: { doc: 1 } });
        else this.router.navigate(['/operations/reservas'], { queryParams: { vista: 'lista' } });
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.messages.add({ severity: 'error', summary: 'No se guardó', detail: err.error?.error?.message ?? 'No se pudo guardar la reserva.' });
      },
    });
  }

  /** Guarda una proforma (cotización) en la demostración, reutilizando el formulario. */
  guardarProforma(): void {
    if (!this.contacto.nombre && !this.contacto.guestId) {
      this.messages.add({ severity: 'warn', summary: 'Falta el contacto', detail: 'Indica el cliente (paso 2).' });
      this.step.set(2);
      return;
    }
    if (this.store.isDemo()) {
      const p: Proforma = { id: 'pf-' + uid(), codigo: this.codigo, cliente: this.contacto.nombre || 'Cliente', fecha: new Date().toISOString(), validezAt: new Date(Date.now() + 7 * 86400000).toISOString(), habitaciones: this.rooms.length, total: this.totalVal || null, estado: 'VIGENTE', origin: 'DEMO' };
      this.store.addDemoProforma(p);
      this.messages.add({ severity: 'info', summary: 'Proforma guardada', detail: 'Cotización guardada en Demostración. No bloquea inventario.' });
      this.router.navigate(['/operations/reservas'], { queryParams: { vista: 'proformas' } });
      return;
    }
    this.saving.set(true);
    this.ops
      .proformaCreate({ cliente: this.contacto.nombre || 'Cliente', telefono: this.contacto.telefono || undefined, habitaciones: this.rooms.length, total: this.totalVal || null, validezDias: 7 })
      .subscribe({
        next: () => { this.saving.set(false); this.messages.add({ severity: 'success', summary: 'Proforma guardada', detail: 'Cotización registrada. No bloquea inventario.' }); this.router.navigate(['/operations/reservas'], { queryParams: { vista: 'proformas' } }); },
        error: (err: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar la proforma.' }); },
      });
  }

  cancelar(): void {
    this.router.navigate(['/operations/reservas']);
  }

  modalidadLabel = MODALIDAD_LABEL;
  origenLabel = ORIGEN_LABEL;
}
