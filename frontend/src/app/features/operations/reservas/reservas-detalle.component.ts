import { Component, DestroyRef, OnInit, ViewChild, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BreadcrumbService } from '../../../layout/breadcrumb/breadcrumb.service';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { CheckboxModule } from 'primeng/checkbox';
import { MenuModule } from 'primeng/menu';
import type { MenuItem } from 'primeng/api';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { OperationsApiService } from '../services/operations-api.service';
import type { RoomMapItem } from '../services/operations.models';
import { CheckInDialogComponent } from '../habitaciones/check-in-dialog.component';
import { ReservasDocumentoComponent } from './reservas-documento.component';
import { ReservasGestionDialogComponent } from './reservas-gestion-dialog.component';
import { ReservasReprogramarDialogComponent } from './reservas-reprogramar-dialog.component';
import { ReservasStore } from './reservas-store.service';
import { CajaAvisoComponent } from './caja-aviso.component';
import { ConstanciaAbonoComponent } from './constancia-abono.component';
import { WaButtonComponent } from '../../whatsapp/chat/wa-button.component';
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel, paymentRequiresReference } from '../../../shared/payment-methods';
import {
  ASIGNACION_META,
  ESTADO_FINANCIERO_LABEL,
  MODALIDAD_LABEL,
  ORIGEN_LABEL,
  PAGO_ESTADO_META,
  RESERVA_ESTADO_META,
  fechaHoraLegible,
  habitacionesResumen,
  pagoEstadoOf,
  pctOf,
  type AvailabilityRoom,
  type PagoEstado,
  type Reserva,
  type ReservaDocumento,
  type ReservaHistorialItem,
  type ReservaPago,
  porVerificarPorDefecto,
  type ReservasConfigData,
  type AvisoTipo,
  type ReservationNotifyResult,
} from './reservas.model';
import {
  COCHERA_ESTADO_LABEL,
  LLEGADA_LABEL,
  ROOM_STATUS_LABEL,
  UNIDAD_ESTADO_LABEL,
  accionesReserva,
  duracionLegible,
  enEstadia,
  unidadesAbiertas,
  type ReservaAcciones,
} from './reservas-acciones';
import type { DocHotel } from './reservas-documento.component';

type Tab = 'resumen' | 'habitaciones' | 'pagos' | 'documentos' | 'historial';
/** Pago con el responsable de la caja (servidor, FASE 2). */
type PagoFin = ReservaPago & { cashOwnerName?: string | null };
type PrepRoom = { hab: Reserva['habitaciones'][number]; selected: boolean; mapRoom: RoomMapItem | null };

/** Icono por tipo de evento del historial. */
const HIST_ICON: Record<string, string> = {
  CREACION: 'pi-plus-circle', MODIFICACION: 'pi-pencil', CONFIRMACION: 'pi-check-circle', PAGO: 'pi-wallet', PAGO_VERIFICADO: 'pi-verified',
  PAGO_CONCILIADO: 'pi-link', PAGO_ANULADO: 'pi-ban', ASIGNACION: 'pi-key', CANCELACION: 'pi-times-circle', DEVOLUCION: 'pi-replay',
  REPROGRAMACION: 'pi-calendar', ENVIO: 'pi-send', AVISO: 'pi-bell', WHATSAPP: 'pi-whatsapp', DOCUMENTO: 'pi-file', CHECK_IN: 'pi-sign-in',
  CHECK_OUT: 'pi-sign-out', ANULACION_CHECK_IN: 'pi-undo', CAMBIO_HABITACION: 'pi-arrow-right-arrow-left', ANTICIPO: 'pi-money-bill', OTRO: 'pi-info-circle',
};
/** Estado (WhatsApp / aviso / documento) del historial en español. */
const HIST_STATUS: Record<string, string> = {
  PENDIENTE: 'Pendiente', SIMULADO: 'Simulado', ENVIADO: 'Enviado', ENTREGADO: 'Entregado', LEIDO: 'Leído', FALLIDO: 'Fallido', CANCELADO: 'Cancelado',
  EN_COLA: 'En cola', ENLACE_ABIERTO: 'Enlace manual', SIN_TELEFONO: 'Sin teléfono', VIGENTE: 'Vigente', SUSTITUIDO: 'Sustituido',
};
const COMPROBANTE_LABEL: Record<string, string> = { BOLETA: 'Boleta', FACTURA: 'Factura', DESPUES: 'Se definirá después' };

@Component({
  selector: 'app-reservas-detalle',
  standalone: true,
  imports: [WaButtonComponent, ReservasGestionDialogComponent, ReservasReprogramarDialogComponent,
    DatePipe,
    DecimalPipe,
    FormsModule,
    ButtonModule,
    DialogModule,
    InputTextModule,
    InputNumberModule,
    SelectModule,
    TagModule, CheckboxModule, RouterLink,
    MenuModule,
    CheckInDialogComponent,
    ReservasDocumentoComponent,
    CajaAvisoComponent,
    ConstanciaAbonoComponent,
  ],
  templateUrl: './reservas-detalle.component.html',
  styleUrls: ['./reservas.styles.scss', './reservas-detalle.component.scss'],
})
export class ReservasDetalleComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly store = inject(ReservasStore);
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  readonly reserva = signal<Reserva | null>(null);
  readonly loading = signal(true);
  // Breadcrumb legible: «Operaciones › Reservas › Reserva R-0158».
  private readonly breadcrumb = inject(BreadcrumbService);
  private readonly _crumb = effect(() => { const r = this.reserva(); if (r?.codigo) this.breadcrumb.set(this.route.snapshot.paramMap.get('id') ?? r.id, `Reserva ${r.codigo}`); }, { allowSignalWrites: true });
  readonly tab = signal<Tab>('resumen');
  id = '';
  /** Acción pedida por la URL (?accion=) / documento (?doc=): se ejecuta una vez cargada la reserva. */
  private pendingAccion: string | null = null;
  private pendingDoc = false;

  readonly estadoMeta = RESERVA_ESTADO_META;
  readonly pagoMeta = PAGO_ESTADO_META;
  readonly asignMeta = ASIGNACION_META;
  readonly origenLabel = ORIGEN_LABEL;
  readonly modalidadLabel = MODALIDAD_LABEL;
  readonly unidadLabel = UNIDAD_ESTADO_LABEL;
  readonly cocheraLabel = COCHERA_ESTADO_LABEL;
  readonly roomStatusLabel = ROOM_STATUS_LABEL;
  readonly LLEGADA_LABEL = LLEGADA_LABEL;
  readonly comprobanteLabel = COMPROBANTE_LABEL;
  readonly fecha = fechaHoraLegible;
  readonly duracion = duracionLegible;
  resumen = habitacionesResumen;

  readonly canEdit = this.auth.can('operations', 'edit');

  // Modales
  pagoDialog = false;
  pagoForm = { importe: 0, medio: 'CASH', destino: '', fecha: '', operacion: '', observacion: '', porVerificar: false };
  // R1-B4 · Políticas (medios que quedan «por verificar» por defecto) y permiso de aprobación.
  readonly resvCfg = signal<ReservasConfigData | null>(null);
  readonly canApprove = this.auth.can('operations', 'approve');
  // R1-B2 · asignación posterior del número de habitación (por unidad).
  assignDialog = false;
  assignHab: Reserva['habitaciones'][number] | null = null;
  readonly assignFree = signal<AvailabilityRoom[]>([]);
  readonly assignBusy = signal<AvailabilityRoom[]>([]);
  assignRoomId: string | null = null;
  assignLoading = false;
  cancelDialog = false;
  @ViewChild(ReservasGestionDialogComponent) gestion?: ReservasGestionDialogComponent;
  @ViewChild(ReservasReprogramarDialogComponent) reprogramar?: ReservasReprogramarDialogComponent;
  cancelMode: 'TOTAL' | 'PARCIAL' = 'TOTAL';
  cancelHabs: string[] = [];
  cancelMotivo = '';
  // FASE 2 · Confirmar llegada (selección de habitaciones + check-in por habitación, en cola).
  prepDialog = false;
  prepRooms = signal<PrepRoom[]>([]);
  /** Unidades seleccionadas que faltan confirmar (se confirman una a una sin perder la selección). */
  private prepQueue: string[] = [];
  private prepTotal = 0;
  checkInVisible = false;
  checkInRoom: RoomMapItem | null = null;
  checkInUnitId: string | null = null;
  docVisible = false;
  docTipo: 'TENTATIVA' | 'CONFIRMACION' = 'TENTATIVA';
  // ETAPA 4C · documento definitivo abierto desde su snapshot congelado.
  docReserva: Reserva | null = null;
  docHotel: DocHotel | null = null;
  docDefinitivo = false;
  docVersion: number | null = null;
  docEmitidoAt: string | null = null;
  saving = signal(false);
  // FASE 2 · constancia de abono por pago recibido.
  constanciaVisible = false;
  constanciaPagoId: string | null = null;
  // FASE 2 · anular registro incorrecto / corregir pago vinculado a caja (operations:approve).
  voidDialog = false;
  voidPago: PagoFin | null = null;
  voidMotivo = '';
  correctDialog = false;
  correctPago: PagoFin | null = null;
  correctForm = { importe: 0, medio: 'CASH', operacion: '', motivo: '' };
  // FASE 2 · historial real.
  readonly historial = signal<ReservaHistorialItem[]>([]);
  readonly historialLoading = signal(false);
  readonly historialError = signal(false);
  private historialLoadedFor: string | null = null;

  readonly payMethods = PAYMENT_METHOD_OPTIONS;
  readonly methodLabel = paymentMethodLabel;
  pagoModo: 'MINIMO' | 'OPTIMO' | 'PCT' | 'IMPORTE' | 'TOTAL' = 'OPTIMO';
  pagoPct: number | null = null;

  /** Tiempo transcurrido desde la entrada programada (tentativas): "2 h 15 min", o null si aún no llega. */
  transcurridoDesdeEntrada(r: Reserva): string | null {
    const ms = Date.now() - new Date(r.entradaAt).getTime();
    if (ms <= 0) return null;
    const min = Math.floor(ms / 60000);
    const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
    return [d ? `${d} d` : '', h ? `${h} h` : '', !d && m ? `${m} min` : ''].filter(Boolean).join(' ') || 'menos de 1 min';
  }
  /** ¿Se puede confirmar? Solo si el abono alcanza el adelanto mínimo (Políticas). */
  puedeConfirmar(r: Reserva): boolean {
    return r.estadoPago === 'PARCIAL' || r.estadoPago === 'PAGADO';
  }
  tienePagos(r: Reserva): boolean {
    return (r.pagado ?? 0) > 0.009;
  }
  /** Operaciones compatibles con el estado de la reserva y los permisos del usuario. */
  acciones(): ReservaAcciones {
    return accionesReserva(this.reserva(), { edit: this.canEdit });
  }

  ngOnInit(): void {
    this.store.load();
    // Reacciona al cambio de reserva en la misma ruta (/operations/reservas/:id → otra :id).
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((pm) => {
      const id = pm.get('id') ?? '';
      if (id === this.id && this.reserva()) return;
      this.id = id;
      this.reserva.set(null);
      this.loading.set(true);
      this.tab.set('resumen');
      this.historial.set([]);
      this.historialLoadedFor = null;
      this.prepQueue = [];
      this.prepTotal = 0;
      const q = this.route.snapshot.queryParamMap;
      this.pendingAccion = q.get('accion');
      this.pendingDoc = !!q.get('doc');
      this.refresh(true);
    });
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    if (t === 'historial' && this.historialLoadedFor !== this.id) this.loadHistorial();
  }

  loadHistorial(): void {
    const r = this.reserva();
    if (!r || r.origin === 'DEMO') { this.historial.set([]); return; }
    const id = this.id;
    this.historialLoading.set(true);
    this.historialError.set(false);
    this.ops.reservationHistory(id).subscribe({
      next: (res) => { if (id !== this.id) return; this.historial.set(res.data ?? []); this.historialLoading.set(false); this.historialLoadedFor = id; },
      error: () => { if (id !== this.id) return; this.historialLoading.set(false); this.historialError.set(true); },
    });
  }
  histIcon(t: string): string { return HIST_ICON[t] ?? 'pi-info-circle'; }
  histStatus(s: string | null): string | null { return s ? (HIST_STATUS[s] ?? s) : null; }

  abrirDoc(tipo?: 'TENTATIVA' | 'CONFIRMACION'): void {
    const r = this.reserva();
    if (!r) return;
    // Vista viva de la reserva (borrador): usa el estado actual.
    this.docReserva = r;
    this.docHotel = null;
    this.docDefinitivo = false;
    this.docVersion = null;
    this.docEmitidoAt = null;
    this.docTipo = tipo ?? (r.estadoReserva === 'CONFIRMADA' || r.estadoReserva === 'EN_ESTADIA' ? 'CONFIRMACION' : 'TENTATIVA');
    this.docVisible = true;
  }

  /** ETAPA 4C · abre un documento DEFINITIVO reproduciendo su snapshot congelado (no la reserva viva). */
  abrirDocDefinitivo(d: ReservaDocumento): void {
    if (!d.final) { this.abrirDoc(d.tipo); return; }
    this.ops.reservationDocument(this.id, d.id).subscribe({
      next: (res) => {
        const snap = res.data?.snapshot;
        if (!snap?.reserva) { this.abrirDoc(d.tipo); return; }
        this.docReserva = snap.reserva;
        this.docHotel = snap.hotel ?? null;
        this.docDefinitivo = true;
        this.docVersion = res.data?.version ?? d.version;
        this.docEmitidoAt = res.data?.snapshot?.emitidoAt ?? res.data?.emitidoAt ?? null;
        this.docTipo = d.tipo;
        this.docVisible = true;
      },
      error: () => this.abrirDoc(d.tipo),
    });
  }

  refresh(first = false): void {
    const id = this.id;
    const local = this.store.byId(id);
    if (local && local.origin === 'DEMO') {
      this.reserva.set(local);
      this.loading.set(false);
      this.afterLoad();
      return;
    }
    // Reserva real: traer el detalle completo (habitaciones, huéspedes, pagos).
    this.ops.reservationGet(id).subscribe({
      next: (res) => {
        if (id !== this.id) return;
        this.reserva.set((res.data as Reserva) ?? local ?? null);
        this.loading.set(false);
        this.afterLoad();
      },
      error: () => {
        if (id !== this.id) return;
        this.reserva.set(local ?? null);
        // Reintenta una vez tras cargar la fuente (demostración aún no cargada).
        if (first && !local) setTimeout(() => this.refresh(), 400);
        else this.loading.set(false);
        this.afterLoad();
      },
    });
  }

  /** Tras cargar: ejecuta la acción pedida por la URL y mantiene al día el historial si ya se vio. */
  private afterLoad(): void {
    if (!this.reserva()) return;
    if (this.historialLoadedFor === this.id || this.tab() === 'historial') this.loadHistorial();
    if (this.pendingAccion || this.pendingDoc) {
      const a = this.pendingAccion;
      const doc = this.pendingDoc;
      this.pendingAccion = null;
      this.pendingDoc = false;
      this.router.navigate([], { relativeTo: this.route, queryParams: { accion: null, doc: null }, queryParamsHandling: 'merge', replaceUrl: true });
      setTimeout(() => { if (a) this.runAccion(a); else if (doc) this.abrirDoc(); }, 0);
    }
  }

  isDemo(): boolean {
    return this.reserva()?.origin === 'DEMO';
  }

  /** Acciones pedidas desde la lista o el panel del calendario (?accion=…), con la misma regla de estado/permisos. */
  runAccion(a: string): void {
    const r = this.reserva();
    if (!r) return;
    const ac = this.acciones();
    const ok = (allowed: boolean, fn: () => void) => {
      if (allowed) { fn(); return; }
      this.messages.add({ severity: 'warn', summary: 'Acción no disponible', detail: 'La operación no corresponde al estado actual de la reserva o a tus permisos.' });
    };
    switch (a) {
      case 'pago': ok(ac.pago, () => this.openPago()); break;
      case 'cancelar': ok(ac.cancelar, () => this.openCancel()); break;
      case 'checkin': ok(ac.checkin, () => this.openPrep()); break;
      case 'reprogramar': ok(ac.reprogramar, () => this.reprogramar?.open(r)); break;
      case 'noshow': ok(ac.noshow, () => this.noShow()); break;
      case 'modificar': ok(ac.modificar, () => this.editar()); break;
      case 'confirmar': ok(ac.confirmar, () => this.confirmar()); break;
      case 'doc':
      case 'documentos': this.setTab('documentos'); break;
    }
  }

  /** Menú «Más»: acciones secundarias (las principales están en la barra visible). */
  moreItems(): MenuItem[] {
    const r = this.reserva();
    if (!r) return [];
    const ac = this.acciones();
    const items: MenuItem[] = [];
    if (ac.confirmar) items.push({ label: r.origin === 'DEMO' ? 'Confirmar tentativa' : 'Confirmar reserva', icon: 'pi pi-check-circle', command: () => this.confirmar() });
    if (ac.tentativaVencida) items.push({ label: 'Marcar tentativa vencida', icon: 'pi pi-clock', command: () => this.gestion?.open(r, 'TENTATIVA_VENCIDA') });
    if (items.length) items.push({ separator: true });
    items.push({ label: 'Ver documento de la reserva', icon: 'pi pi-file', command: () => this.abrirDoc() });
    items.push({ label: 'Ver historial', icon: 'pi pi-history', command: () => this.setTab('historial') });
    return items;
  }

  // ── Resumen ──
  /** Estado de llegada (solo reservas activas que aún no ingresaron por completo). */
  llegada(r: Reserva): { estado: string; label: string; minutos: number; limiteAt: string } | null {
    const ll = r.avisos?.llegada;
    if (!ll || !(r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA')) return null;
    return { estado: ll.estado, label: LLEGADA_LABEL[ll.estado] ?? ll.estado, minutos: ll.minutosRetraso, limiteAt: ll.limiteAt };
  }
  /** «Ingreso parcial (1 de 2)» cuando solo algunas habitaciones ingresaron. */
  ingresoParcial(r: Reserva): string | null {
    const dentro = r.habitaciones.filter((h) => h.estadoUnidad === 'EN_ESTADIA').length;
    const abiertas = unidadesAbiertas(r).length;
    return dentro > 0 && abiertas > 0 ? `Ingreso parcial: ${dentro} de ${dentro + abiertas} habitaciones` : null;
  }
  toleranciaMin(r: Reserva): number | null {
    return r.condiciones.toleranciaMin ?? r.avisos?.tolerancia.minutos ?? null;
  }
  toleranciaAcuerdo(r: Reserva): boolean {
    return r.condiciones.toleranciaOrigen ? r.condiciones.toleranciaOrigen === 'ACUERDO' : r.avisos?.tolerancia.origen === 'RESERVA';
  }
  aceptacionEstado(r: Reserva): 'PENDIENTE' | 'REGISTRADA' {
    return r.condiciones.aceptacionEstado ?? r.condiciones.aceptacion;
  }
  /** Textos de condiciones congeladas disponibles (expandibles). */
  condTextos(r: Reserva): { label: string; text: string }[] {
    const c = r.condiciones;
    return [
      { label: 'Pago', text: c.pago ?? c.plazoPago ?? '' },
      { label: 'Cancelación', text: c.cancelacion ?? '' },
      { label: 'Reprogramación', text: c.reprogramacion ?? '' },
      { label: 'No show', text: c.noShow ?? '' },
      { label: 'Aceptación', text: c.aceptacionTexto ?? '' },
      { label: 'Texto de la política para el cliente', text: c.politica?.textoCliente ?? '' },
    ].filter((x) => x.text.trim().length > 0);
  }
  docContacto(r: Reserva): string | null {
    const c = r.contacto;
    return c.documentNumber ? `${c.documentType || 'Doc.'} ${c.documentNumber}` : null;
  }

  // ── Pagos: estado financiero ──
  finState(p: ReservaPago): string {
    if (p.estadoFinanciero) return p.estadoFinanciero;
    if (p.estado === 'ANULADO') return 'ANULADO';
    if (p.estado === 'POR_VERIFICAR') return 'POR_VERIFICAR';
    if (p.conciliado === false) return 'VERIFICADO_SIN_CAJA';
    return p.tipo === 'RECIBIDO' && p.conciliadoAt ? 'CONCILIADO' : '';
  }
  finLabel(p: PagoFin): string {
    const st = this.finState(p);
    const caja = p.cashNumber != null ? ` #${p.cashNumber}` : '';
    if (st === 'POR_CONFIRMAR_CAJA') return `Por confirmar en caja${caja}${p.cashOwnerName ? ` (${p.cashOwnerName})` : ''}`;
    if (st === 'VINCULADO_CAJA') return `Vinculado a caja${caja}`;
    if (st === 'CONCILIADO') return `Conciliado${caja ? ` · caja${caja}` : ''}`;
    return ESTADO_FINANCIERO_LABEL[st as keyof typeof ESTADO_FINANCIERO_LABEL] ?? '';
  }
  /** Anular registro / Corregir: pagos recibidos ya vinculados a caja (perfil con aprobación). */
  puedeRegularizarPago(r: Reserva, p: ReservaPago): boolean {
    const st = this.finState(p);
    return this.canApprove && r.origin !== 'DEMO' && p.tipo === 'RECIBIDO' && (st === 'VINCULADO_CAJA' || st === 'CONCILIADO');
  }
  /** Constancia de abono: pago recibido y verificado (no anulado). */
  puedeConstancia(p: ReservaPago): boolean {
    return p.tipo === 'RECIBIDO' && p.estado === 'VERIFICADO' && this.finState(p) !== 'ANULADO';
  }
  abrirConstancia(p: ReservaPago): void {
    this.constanciaPagoId = p.id;
    this.constanciaVisible = true;
  }

  openVoid(p: PagoFin): void {
    this.voidPago = p;
    this.voidMotivo = '';
    this.voidDialog = true;
  }
  confirmVoid(): void {
    const p = this.voidPago;
    if (!p) return;
    if (this.voidMotivo.trim().length < 5) { this.messages.add({ severity: 'warn', summary: 'Falta el motivo', detail: 'Indica el motivo (mínimo 5 caracteres).' }); return; }
    this.saving.set(true);
    this.ops.reservationPaymentVoidRegistered('RESERVA', p.id, this.voidMotivo.trim()).subscribe({
      next: () => { this.saving.set(false); this.voidDialog = false; this.messages.add({ severity: 'success', summary: 'Registro anulado', detail: 'El pago y su movimiento de caja quedaron anulados (no es una devolución).' }); this.refresh(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'No se anuló', detail: e.error?.error?.message ?? 'No se pudo anular el registro.', life: 9000 }); },
    });
  }
  openCorrect(p: PagoFin): void {
    this.correctPago = p;
    this.correctForm = { importe: p.importe, medio: p.medio, operacion: p.operacion ?? '', motivo: '' };
    this.correctDialog = true;
  }
  confirmCorrect(): void {
    const p = this.correctPago;
    if (!p) return;
    const f = this.correctForm;
    if (!(f.importe > 0)) { this.messages.add({ severity: 'warn', summary: 'Importe inválido', detail: 'El importe debe ser mayor a 0.' }); return; }
    if (paymentRequiresReference(f.medio) && !f.operacion.trim()) { this.messages.add({ severity: 'warn', summary: 'Falta el código de operación', detail: 'El método elegido requiere el código de operación.' }); return; }
    if (f.motivo.trim().length < 5) { this.messages.add({ severity: 'warn', summary: 'Falta el motivo', detail: 'Indica el motivo (mínimo 5 caracteres).' }); return; }
    this.saving.set(true);
    this.ops.reservationPaymentCorrect('RESERVA', p.id, { importe: f.importe, medio: f.medio, operacion: f.operacion.trim() || null, motivo: f.motivo.trim() }).subscribe({
      next: () => { this.saving.set(false); this.correctDialog = false; this.messages.add({ severity: 'success', summary: 'Pago corregido', detail: 'Se corrigió el pago y su movimiento de caja (queda en el historial).' }); this.refresh(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'No se corrigió', detail: e.error?.error?.message ?? 'No se pudo corregir el pago.', life: 9000 }); },
    });
  }

  // ── Estado ──
  confirmar(): void {
    const r = this.reserva();
    if (!r) return;
    if (r.origin === 'DEMO') {
      this.store.setEstadoDemo(r.id, 'CONFIRMADA');
      this.refresh();
      this.messages.add({ severity: 'success', summary: 'Confirmada', detail: 'Tentativa confirmada (demostración).' });
      return;
    }
    this.saving.set(true);
    this.ops.reservationStatus(r.id, { estado: 'CONFIRMADA' }).subscribe({
      next: () => { this.saving.set(false); this.messages.add({ severity: 'success', summary: 'Confirmada', detail: 'Reserva confirmada.' }); this.refresh(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo confirmar.' }); },
    });
  }

  noShow(): void {
    const r = this.reserva();
    if (!r) return;
    // R2-A · reservas reales: modal de gestión (penalidad según Políticas, devolución si corresponde).
    if (r.origin !== 'DEMO') {
      this.gestion?.open(r, 'NO_SHOW');
      return;
    }
    this.store.setEstadoDemo(r.id, 'NO_SHOW');
    this.refresh();
    this.messages.add({ severity: 'info', summary: 'No presentación', detail: 'Registrada (demostración).' });
  }

  /** R2-A · tras registrar la gestión: refresca el detalle (estado, montos e historial). */
  onGestionDone(): void {
    this.refresh();
  }
  /** R2-A · ¿alguna devolución de la reserva sigue pendiente? */
  hasDevolucionPendiente(r: Reserva): boolean {
    return (r.gestiones ?? []).some((g) => g.devoluciones.some((d) => d.estado === 'PENDIENTE'));
  }

  // ── R3 · llegada y avisos ──
  readonly avisoEnviando = signal<AvisoTipo | null>(null);
  /** Sin WhatsApp conectado / envío fallido: enlace wa.me de respaldo manual (no confirma el envío). */
  readonly avisoLink = signal<{ tipo: AvisoTipo; link: string; detalle: string | null } | null>(null);

  enviarAviso(tipo: AvisoTipo): void {
    const r = this.reserva();
    if (!r) return;
    this.avisoEnviando.set(tipo);
    this.avisoLink.set(null);
    this.ops.reservationNotify(r.id, { evento: tipo, modo: 'AUTO' }).subscribe({
      next: (res) => {
        this.avisoEnviando.set(null);
        const n: ReservationNotifyResult | null = res.data ?? null;
        if (!n) return;
        const sev = n.estado === 'ENVIADO' ? 'success' : n.estado === 'EN_COLA' ? 'info' : 'warn';
        const txt = n.estado === 'ENVIADO' ? 'Aviso enviado por WhatsApp.' : n.detalle ?? (n.estado === 'EN_COLA' ? 'Aviso pendiente: quedó en cola de reintento.' : 'No se pudo enviar el aviso.');
        this.messages.add({ severity: sev, summary: 'Aviso al cliente', detail: txt });
        if (n.estado !== 'ENVIADO' && n.waLink) this.avisoLink.set({ tipo, link: n.waLink, detalle: n.detalle });
        this.refresh();
      },
      error: (e: HttpErrorResponse) => { this.avisoEnviando.set(null); this.messages.add({ severity: 'error', summary: 'Aviso al cliente', detail: e.error?.error?.message ?? 'No se pudo preparar el aviso.' }); },
    });
  }

  abrirAvisoLink(): void {
    const r = this.reserva();
    const l = this.avisoLink();
    if (!r || !l) return;
    window.open(l.link, '_blank', 'noopener');
    this.avisoLink.set(null);
    this.ops.reservationNotify(r.id, { evento: l.tipo, modo: 'ENLACE_ABIERTO' }).subscribe({ next: () => this.refresh(), error: () => this.refresh() });
  }

  // ── Pago ──
  openPago(): void {
    const r = this.reserva();
    if (r && r.origin !== 'DEMO' && !(r.total && r.total > 0)) {
      this.messages.add({ severity: 'warn', summary: 'Falta el precio', detail: 'Indica el precio de la reserva (Modificar) antes de registrar un pago.' });
      return;
    }
    this.pagoForm = { importe: 0, medio: 'CASH', destino: '', fecha: this.nowLocal(), operacion: '', observacion: '', porVerificar: porVerificarPorDefecto(this.resvCfg(), 'CASH') };
    if (!this.resvCfg()) this.ops.reservationsConfig().subscribe({ next: (c) => { this.resvCfg.set(c.data ?? null); this.onPagoMedio(); }, error: () => undefined });
    this.pagoPct = null;
    this.setPagoModo(this.adelantoFalta('optimo') > 0 ? 'OPTIMO' : 'TOTAL');
    this.pagoDialog = true;
  }
  private get totalR(): number { return this.reserva()?.total ?? 0; }
  private get pagadoR(): number { return this.reserva()?.pagado ?? 0; }
  get minPct(): number { return this.reserva()?.adelanto?.minimoPct ?? 0; }
  get optPct(): number { return this.reserva()?.adelanto?.optimoPct ?? 0; }
  /** Falta para llegar al mínimo/óptimo/un % (descontando lo ya abonado). */
  adelantoFalta(k: 'minimo' | 'optimo' | number): number {
    const pct = k === 'minimo' ? this.minPct : k === 'optimo' ? this.optPct : k;
    return Math.max(0, Math.round((pctOf(this.totalR, pct) - this.pagadoR) * 100) / 100);
  }
  setPagoModo(m: 'MINIMO' | 'OPTIMO' | 'PCT' | 'IMPORTE' | 'TOTAL'): void {
    this.pagoModo = m;
    if (m === 'MINIMO') this.pagoForm.importe = this.adelantoFalta('minimo');
    else if (m === 'OPTIMO') this.pagoForm.importe = this.adelantoFalta('optimo');
    else if (m === 'TOTAL') this.pagoForm.importe = Math.max(0, Math.round((this.totalR - this.pagadoR) * 100) / 100);
    else if (m === 'PCT') this.pagoForm.importe = this.pagoPct != null ? this.adelantoFalta(this.pagoPct) : 0;
  }
  onPagoPct(): void { if (this.pagoModo === 'PCT') this.setPagoModo('PCT'); }
  get estadoTrasPago(): PagoEstado { return pagoEstadoOf(this.totalR, this.abonadoResultante, this.minPct); }
  get saldoActual(): number {
    return this.reserva()?.saldo ?? 0;
  }
  /** Abonado que CUENTA tras el pago (un pago por verificar no suma hasta verificarlo). */
  get abonadoResultante(): number {
    return (this.reserva()?.pagado ?? 0) + (this.pagoForm.porVerificar ? 0 : this.pagoForm.importe || 0);
  }
  /** Saldo tras el pago: los pagos por verificar ocupan saldo (no se permiten sobrepagos). */
  get saldoResultante(): number {
    const r = this.reserva();
    return Math.round(((r?.total ?? 0) - (r?.pagado ?? 0) - (r?.porVerificar ?? 0) - (this.pagoForm.importe || 0)) * 100) / 100;
  }
  /** R1-B4 · ¿hay pagos por verificar o verificados sin caja? */
  hasPendientes(r: Reserva): boolean {
    return r.pagos.some((p) => p.estado === 'POR_VERIFICAR' || (p.estado !== 'ANULADO' && p.tipo === 'RECIBIDO' && p.conciliado === false));
  }
  /** R1-B4 · el medio define si el pago queda por verificar (Políticas). */
  onPagoMedio(): void {
    this.pagoForm.porVerificar = porVerificarPorDefecto(this.resvCfg(), this.pagoForm.medio);
  }
  /** Declarar verificado un medio que por defecto queda por verificar exige aprobación. */
  get pvLocked(): boolean {
    return porVerificarPorDefecto(this.resvCfg(), this.pagoForm.medio) && !this.canApprove;
  }
  get excedente(): number {
    return this.saldoResultante < 0 ? -this.saldoResultante : 0;
  }
  savePago(): void {
    const r = this.reserva();
    if (!r) return;
    if (this.pagoForm.importe <= 0) { this.messages.add({ severity: 'warn', summary: 'Importe inválido', detail: 'El pago debe ser mayor a 0.' }); return; }
    if (this.excedente > 0) { this.messages.add({ severity: 'warn', summary: 'Sobrepago', detail: `El pago excede el saldo en S/ ${this.excedente.toFixed(2)}. Ajusta el importe.` }); return; }
    if (paymentRequiresReference(this.pagoForm.medio) && !this.pagoForm.operacion.trim()) { this.messages.add({ severity: 'warn', summary: 'Falta el código de operación', detail: 'Los pagos con Yape, Plin, Transferencia, Tarjeta u Otros requieren el código de operación.' }); return; }
    if (r.origin === 'DEMO') {
      this.store.addPagoDemo(r.id, { id: Math.random().toString(36).slice(2, 10), importe: this.pagoForm.importe, medio: this.pagoForm.medio, destino: this.pagoForm.destino, fecha: new Date(this.pagoForm.fecha).toISOString(), operacion: this.pagoForm.operacion, observacion: this.pagoForm.observacion, tipo: 'RECIBIDO' });
      this.refresh();
      this.pagoDialog = false;
      this.messages.add({ severity: 'success', summary: 'Pago registrado', detail: 'Abono agregado a la reserva (demostración).' });
      return;
    }
    this.ops
      .reservationAddPayment(r.id, { importe: this.pagoForm.importe, medio: this.pagoForm.medio, destino: this.pagoForm.destino || undefined, operacion: this.pagoForm.operacion || undefined, observacion: this.pagoForm.observacion || undefined, fecha: new Date(this.pagoForm.fecha).toISOString(), porVerificar: this.pagoForm.porVerificar })
      .subscribe({
        next: (res) => {
          this.pagoDialog = false;
          const after = res.data as Reserva | undefined;
          const confirmed = after && r.estadoReserva === 'TENTATIVA' && after.estadoReserva === 'CONFIRMADA';
          this.messages.add({ severity: 'success', summary: confirmed ? 'Pago registrado · reserva confirmada' : 'Pago registrado', detail: confirmed ? 'El abono alcanzó el adelanto mínimo.' : this.pagoForm.porVerificar ? 'Quedó POR VERIFICAR: no cuenta para el adelanto hasta verificarlo en Reservas › Por conciliar.' : 'Abono registrado en la reserva.' });
          this.refresh();
        },
        error: (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'No se registró', detail: e.error?.error?.message ?? 'No se pudo registrar el pago.' }),
      });
  }

  // ── Asignar número de habitación (R1-B2) ──
  puedeAsignar(r: Reserva, h: Reserva['habitaciones'][number]): boolean {
    return this.canEdit && r.origin !== 'DEMO' && (r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA' || r.estadoReserva === 'EN_ESTADIA') && (h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA');
  }
  openAssign(h: Reserva['habitaciones'][number]): void {
    const r = this.reserva();
    if (!r) return;
    this.assignHab = h;
    this.assignRoomId = h.roomId ?? null;
    this.assignFree.set([]);
    this.assignBusy.set([]);
    this.assignDialog = true;
    this.assignLoading = true;
    this.ops.reservationAvailability({ from: r.entradaAt, to: r.salidaAt, roomTypeId: h.roomTypeId ?? undefined, excludeUnitId: h.uid }).subscribe({
      next: (res) => {
        this.assignLoading = false;
        const reqs = h.requisitos.map((q) => q.trim().toLowerCase());
        const fits = (x: AvailabilityRoom) => reqs.every((q) => (x.attributes ?? []).includes(q));
        const rooms = res.data?.rooms ?? [];
        this.assignFree.set(rooms.filter((x) => x.available && fits(x)));
        this.assignBusy.set(rooms.filter((x) => !x.available || !fits(x)).map((x) => (x.available ? { ...x, available: false, reason: 'No cumple los requisitos obligatorios' } : x)));
      },
      error: (e: HttpErrorResponse) => {
        this.assignLoading = false;
        this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo consultar la disponibilidad.' });
      },
    });
  }
  saveAssign(roomId: string | null): void {
    const r = this.reserva();
    const h = this.assignHab;
    if (!r || !h) return;
    if (roomId && roomId === h.roomId) { this.assignDialog = false; return; }
    this.saving.set(true);
    this.ops.reservationAssignRoom(r.id, h.uid, roomId).subscribe({
      next: () => {
        this.saving.set(false);
        this.assignDialog = false;
        const num = this.assignFree().find((x) => x.id === roomId)?.number;
        this.messages.add({ severity: 'success', summary: roomId ? 'Habitación asignada' : 'Número retirado', detail: roomId ? `Hab. ${num ?? ''} asignada a la reserva.` : 'La habitación queda por asignar; su cupo del tipo sigue protegido.' });
        this.refresh();
      },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'No se asignó', detail: e.error?.error?.message ?? 'No se pudo asignar la habitación.', life: 9000 }); },
    });
  }

  // ── Cancelación ──
  openCancel(): void {
    const r = this.reserva();
    // R2-A · reservas reales: modal único de gestión del dinero (cancelación total o por habitación).
    if (r && r.origin !== 'DEMO') {
      this.gestion?.open(r, 'CANCELACION_CLIENTE');
      return;
    }
    this.cancelMode = 'TOTAL';
    this.cancelHabs = [];
    this.cancelMotivo = '';
    this.cancelDialog = true;
  }
  toggleCancelHab(uid: string): void {
    this.cancelHabs = this.cancelHabs.includes(uid) ? this.cancelHabs.filter((x) => x !== uid) : [...this.cancelHabs, uid];
  }
  confirmCancel(): void {
    const r = this.reserva();
    if (!r) return;
    if (r.origin !== 'DEMO' && this.tienePagos(r)) return; // bloqueado: falta gestionar el dinero
    if (r.origin !== 'DEMO' && !this.cancelMotivo.trim()) { this.messages.add({ severity: 'warn', summary: 'Falta el motivo', detail: 'Indica el motivo de la cancelación.' }); return; }
    const habs = this.cancelMode === 'PARCIAL' ? this.cancelHabs : null;
    if (this.cancelMode === 'PARCIAL' && this.cancelHabs.length === 0) { this.messages.add({ severity: 'warn', summary: 'Selecciona habitaciones', detail: 'Marca al menos una habitación a cancelar.' }); return; }
    if (r.origin === 'DEMO') {
      this.store.cancelDemo(r.id, habs);
      this.refresh();
      this.cancelDialog = false;
      this.messages.add({ severity: 'info', summary: 'Reserva cancelada', detail: 'Registrada sin devolución automática (demostración).' });
      return;
    }
    this.saving.set(true);
    const body = this.cancelMode === 'PARCIAL' ? { rooms: this.cancelHabs, motivo: this.cancelMotivo || undefined } : { motivo: this.cancelMotivo || undefined };
    this.ops.reservationCancel(r.id, body).subscribe({
      next: () => { this.saving.set(false); this.cancelDialog = false; this.messages.add({ severity: 'info', summary: this.cancelMode === 'PARCIAL' ? 'Cancelación parcial' : 'Reserva cancelada', detail: 'Registrada. No se registró devolución automática.' }); this.refresh(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cancelar.' }); },
    });
  }

  // ── Confirmar llegada (FASE 2: reutiliza el check-in de recepción) ──
  /** Habitación de la reserva confirmable: abierta y con número asignado en el mapa. */
  prepConfirmable(pr: PrepRoom): boolean {
    return !!pr.mapRoom && (pr.hab.estadoUnidad === 'RESERVADA' || pr.hab.estadoUnidad === 'ASIGNADA');
  }
  openPrep(): void {
    const r = this.reserva();
    if (!r) return;
    if (r.origin === 'DEMO') {
      this.messages.add({ severity: 'info', summary: 'Pendiente de conexión', detail: 'Confirmar llegada usa el check-in real de recepción; no disponible para reservas de demostración.' });
      return;
    }
    // Si hay una confirmación en curso, la selección pendiente se conserva.
    this.loadPrep(r, this.prepQueue.length ? [...this.prepQueue] : null);
  }
  /** Arma la tabla de selección con el mapa actualizado. `keep` = unidades que siguen seleccionadas. */
  private loadPrep(r: Reserva, keep: string[] | null): void {
    this.ops.map().subscribe({
      next: (res) => {
        const map = res.data ?? [];
        this.prepRooms.set(
          r.habitaciones.map((h) => {
            const mapRoom = h.roomId ? map.find((m) => m.id === h.roomId) ?? null : null;
            const open = h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA';
            return { hab: h, mapRoom, selected: open && !!mapRoom && (keep ? keep.includes(h.uid) : true) };
          }),
        );
        this.prepDialog = true;
      },
      error: () => this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo consultar el mapa de habitaciones.' }),
    });
  }
  continuarRecepcion(): void {
    const sel = this.prepRooms().filter((x) => x.selected && this.prepConfirmable(x));
    if (!sel.length) {
      this.messages.add({ severity: 'warn', summary: 'Sin habitación seleccionada', detail: 'Selecciona al menos una habitación con número asignado (asígnalo en la pestaña Habitaciones).' });
      return;
    }
    this.prepQueue = sel.map((x) => x.hab.uid);
    this.prepTotal = this.prepQueue.length;
    this.prepDialog = false;
    this.openNextCheckIn();
  }
  /** Abre el check-in (modo reserva) para la siguiente habitación seleccionada. */
  openNextCheckIn(): void {
    const uid = this.prepQueue[0];
    const pr = this.prepRooms().find((x) => x.hab.uid === uid && this.prepConfirmable(x));
    if (!pr || !pr.mapRoom) {
      // La unidad ya no es confirmable (p. ej. cambió su número): se vuelve a la selección.
      this.prepQueue = this.prepQueue.slice(1);
      const r = this.reserva();
      if (r) this.loadPrep(r, [...this.prepQueue]);
      return;
    }
    this.checkInUnitId = pr.hab.uid;
    this.checkInRoom = pr.mapRoom;
    this.checkInVisible = true;
  }
  /** Habitaciones seleccionadas que faltan confirmar (banner «Confirmar llegada en curso»). */
  prepPendientes(): PrepRoom[] {
    return this.prepQueue.map((uid) => this.prepRooms().find((x) => x.hab.uid === uid)).filter((x): x is PrepRoom => !!x);
  }
  prepConfirmadas(): number {
    return Math.max(0, this.prepTotal - this.prepQueue.length);
  }
  descartarCola(): void {
    this.prepQueue = [];
    this.prepTotal = 0;
  }
  /**
   * Una habitación confirmada: se recargan la reserva y el mapa conservando la selección. Las que
   * faltan quedan en el banner «Confirmar llegada en curso» (no se apila otro modal sobre el vuelto
   * o la comanda que muestra el check-in al terminar).
   */
  onCheckInDone(): void {
    const done = this.prepQueue.shift();
    const hab = this.prepRooms().find((x) => x.hab.uid === done)?.hab;
    const rest = this.prepQueue.length;
    this.messages.add({
      severity: 'success',
      summary: 'Llegada confirmada',
      detail: `${hab?.roomNumber ? 'Hab. ' + hab.roomNumber : 'La habitación'} ingresó.${rest ? ` Quedan ${rest} habitación(es) seleccionada(s) por confirmar.` : ' El resto de la reserva se mantiene.'}`,
    });
    if (!rest) this.prepTotal = 0;
    this.store.setSource('REAL');
    this.ops.reservationGet(this.id).subscribe({
      next: (res) => {
        const r = (res.data as Reserva) ?? null;
        if (r) this.reserva.set(r);
        this.afterLoad();
        if (r && this.prepQueue.length) {
          this.ops.map().subscribe({
            next: (m) => {
              const map = m.data ?? [];
              const keep = this.prepQueue;
              this.prepRooms.set(r.habitaciones.map((h) => {
                const mapRoom = h.roomId ? map.find((x) => x.id === h.roomId) ?? null : null;
                const open = h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA';
                return { hab: h, mapRoom, selected: open && !!mapRoom && keep.includes(h.uid) };
              }));
              this.prepQueue = keep.filter((uid) => this.prepRooms().some((x) => x.hab.uid === uid && x.selected));
              if (!this.prepQueue.length) this.prepTotal = 0;
            },
            error: () => undefined,
          });
        }
      },
      error: () => this.refresh(),
    });
  }
  roomStatus(s: string | null | undefined): string {
    return s ? (ROOM_STATUS_LABEL[s] ?? s) : '—';
  }
  enEstadia = enEstadia;

  // ── Utilidades ──
  reloadReal(): void {
    this.store.setSource('REAL');
    this.refresh();
  }
  nowLocal(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  volver(): void {
    this.router.navigate(['/operations/reservas'], { queryParams: { vista: 'lista' } });
  }
  editar(): void {
    this.router.navigate(['/operations/reservas', this.id, 'editar']);
  }
}
