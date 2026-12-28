import { Component, OnInit, ViewChild, effect, inject, signal } from '@angular/core';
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
import { WaButtonComponent } from '../../whatsapp/chat/wa-button.component';
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel, paymentRequiresReference } from '../../../shared/payment-methods';
import {
  ASIGNACION_META,
  MODALIDAD_LABEL,
  ORIGEN_LABEL,
  PAGO_ESTADO_META,
  RESERVA_ESTADO_META,
  habitacionesResumen,
  pagoEstadoOf,
  pctOf,
  type AvailabilityRoom,
  type PagoEstado,
  type Reserva,
  type ReservaDocumento,
  porVerificarPorDefecto,
  type ReservasConfigData,
  type AvisoTipo,
  type ReservationNotifyResult,
} from './reservas.model';
import type { DocHotel } from './reservas-documento.component';

type Tab = 'resumen' | 'habitaciones' | 'pagos' | 'documentos' | 'historial';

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

  readonly reserva = signal<Reserva | null>(null);
  // Breadcrumb legible: «Operaciones › Reservas › Reserva R-0158».
  private readonly breadcrumb = inject(BreadcrumbService);
  private readonly _crumb = effect(() => { const r = this.reserva(); if (r?.codigo) this.breadcrumb.set(this.route.snapshot.paramMap.get('id') ?? r.id, `Reserva ${r.codigo}`); }, { allowSignalWrites: true });
  readonly tab = signal<Tab>('resumen');
  id = '';

  readonly estadoMeta = RESERVA_ESTADO_META;
  readonly pagoMeta = PAGO_ESTADO_META;
  readonly asignMeta = ASIGNACION_META;
  readonly origenLabel = ORIGEN_LABEL;
  readonly modalidadLabel = MODALIDAD_LABEL;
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
  prepDialog = false;
  prepRooms = signal<{ hab: Reserva['habitaciones'][number]; selected: boolean; mapRoom: RoomMapItem | null }[]>([]);
  checkInVisible = false;
  checkInRoom: RoomMapItem | null = null;
  checkInGuestId: string | null = null;
  docVisible = false;
  docTipo: 'TENTATIVA' | 'CONFIRMACION' = 'TENTATIVA';
  // ETAPA 4C · documento definitivo abierto desde su snapshot congelado.
  docReserva: Reserva | null = null;
  docHotel: DocHotel | null = null;
  docDefinitivo = false;
  docVersion: number | null = null;
  saving = signal(false);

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

  ngOnInit(): void {
    this.id = this.route.snapshot.paramMap.get('id') ?? '';
    this.store.load();
    this.refresh();
    if (!this.reserva()) {
      // Reintenta tras cargar la fuente real.
      setTimeout(() => this.refresh(), 400);
    }
    const accion = this.route.snapshot.queryParamMap.get('accion');
    if (accion) setTimeout(() => this.runAccion(accion), 500);
    if (this.route.snapshot.queryParamMap.get('doc')) setTimeout(() => this.abrirDoc(), 500);
  }

  abrirDoc(tipo?: 'TENTATIVA' | 'CONFIRMACION'): void {
    const r = this.reserva();
    if (!r) return;
    // Vista viva de la reserva (borrador): usa el estado actual.
    this.docReserva = r;
    this.docHotel = null;
    this.docDefinitivo = false;
    this.docVersion = null;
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
        this.docTipo = d.tipo;
        this.docVisible = true;
      },
      error: () => this.abrirDoc(d.tipo),
    });
  }

  refresh(): void {
    const local = this.store.byId(this.id);
    if (local && local.origin === 'DEMO') {
      this.reserva.set(local);
      return;
    }
    // Reserva real: traer el detalle completo (habitaciones, huéspedes, pagos).
    this.ops.reservationGet(this.id).subscribe({
      next: (res) => this.reserva.set((res.data as Reserva) ?? local ?? null),
      error: () => this.reserva.set(local ?? null),
    });
  }

  isDemo(): boolean {
    return this.reserva()?.origin === 'DEMO';
  }

  runAccion(a: string): void {
    if (!this.reserva()) return;
    if (a === 'pago') this.openPago();
    else if (a === 'cancelar') this.openCancel();
    else if (a === 'checkin') this.openPrep();
  }

  moreItems(): MenuItem[] {
    const r = this.reserva();
    if (!r) return [];
    const items: MenuItem[] = [];
    if (r.estadoReserva === 'TENTATIVA' && r.origin === 'DEMO') items.push({ label: 'Confirmar tentativa', icon: 'pi pi-check-circle', command: () => this.confirmar() });
    if (r.estadoReserva === 'TENTATIVA' && r.origin !== 'DEMO' && this.puedeConfirmar(r)) items.push({ label: 'Confirmar reserva', icon: 'pi pi-check-circle', command: () => this.confirmar() });
    if (r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA') {
      // R2-B · reprogramar (nueva fecha o saldo a favor); no aplica si alguna habitación ya ingresó.
      if (r.origin !== 'DEMO' && !r.habitaciones.some((h) => h.estadoUnidad === 'EN_ESTADIA')) items.push({ label: 'Reprogramar', icon: 'pi pi-calendar', command: () => this.reprogramar?.open(r) });
      items.push({ label: 'Cancelar reserva', icon: 'pi pi-times-circle', command: () => this.openCancel() });
      // R2-A · No show: confirmada, o tentativa con abono insuficiente (con dinero recibido).
      const conDinero = (r.pagado ?? 0) > 0;
      if (r.estadoReserva === 'CONFIRMADA' || (r.origin !== 'DEMO' && conDinero)) items.push({ label: 'Registrar no presentación', icon: 'pi pi-user-minus', command: () => this.noShow() });
      if (r.origin !== 'DEMO' && r.estadoReserva === 'TENTATIVA' && !conDinero) {
        items.push({ label: 'Marcar tentativa vencida', icon: 'pi pi-clock', command: () => this.gestion?.open(r, 'TENTATIVA_VENCIDA') });
      }
    }
    return items;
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
  /** Sin WhatsApp conectado: enlace wa.me listo para abrir (lo abre recepción con un clic). */
  readonly avisoLink = signal<{ tipo: AvisoTipo; link: string } | null>(null);
  readonly LLEGADA_LABEL: Record<string, string> = { PROXIMA: 'Llegada próxima', EN_TOLERANCIA: 'Retrasada · en tolerancia', TOLERANCIA_AGOTADA: 'Tolerancia agotada' };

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
        if (n.estado === 'ENLACE' && n.waLink) { this.avisoLink.set({ tipo, link: n.waLink }); return; }
        const sev = n.estado === 'ENVIADO' ? 'success' : n.estado === 'EN_COLA' ? 'info' : 'warn';
        const txt = n.estado === 'ENVIADO' ? 'Aviso enviado por WhatsApp.' : n.estado === 'EN_COLA' ? 'Aviso en cola de reintento.' : (n.detalle ?? 'No se pudo enviar el aviso.');
        this.messages.add({ severity: sev, summary: 'Aviso al cliente', detail: txt });
        if (n.estado === 'FALLIDO' && n.waLink) this.avisoLink.set({ tipo, link: n.waLink });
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
    return r.origin !== 'DEMO' && (r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA') && (h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA');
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

  // ── Preparar check-in ──
  openPrep(): void {
    const r = this.reserva();
    if (!r) return;
    if (r.origin === 'DEMO') {
      this.messages.add({ severity: 'info', summary: 'Pendiente de conexión', detail: 'Preparar el ingreso usa el check-in real de recepción; no disponible para reservas de demostración.' });
      return;
    }
    this.ops.map().subscribe((res) => {
      const map = res.data ?? [];
      this.prepRooms.set(
        r.habitaciones.map((h) => ({ hab: h, selected: !!h.roomId, mapRoom: h.roomId ? map.find((m) => m.id === h.roomId) ?? null : null })),
      );
      this.prepDialog = true;
    });
  }
  continuarRecepcion(): void {
    const sel = this.prepRooms().find((x) => x.selected && x.mapRoom);
    if (!sel || !sel.mapRoom) {
      this.messages.add({ severity: 'warn', summary: 'Sin habitación asignada', detail: 'Asigna un número de habitación (en Modificar) antes de ingresar.' });
      return;
    }
    this.checkInRoom = sel.mapRoom;
    this.checkInGuestId = this.reserva()?.contacto.guestId ?? null;
    this.prepDialog = false;
    this.checkInVisible = true;
  }
  onCheckInDone(): void {
    this.messages.add({ severity: 'success', summary: 'Check-in realizado', detail: 'La habitación ingresó. El resto de la reserva se mantiene.' });
    this.reloadReal();
  }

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
