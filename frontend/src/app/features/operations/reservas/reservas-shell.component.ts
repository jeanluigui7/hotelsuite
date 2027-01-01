import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { TagModule } from 'primeng/tag';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { ReservasStore } from './reservas-store.service';
import { ReservasListaComponent, type ReservaAction } from './views/reservas-lista.component';
import { ReservasCalendarioComponent } from './views/reservas-calendario.component';
import { ReservasAnticiposComponent } from './views/reservas-anticipos.component';
import { ReservasProformasComponent } from './views/reservas-proformas.component';
import { ReservasConciliacionComponent } from './views/reservas-conciliacion.component';
import { OperationsApiService } from '../services/operations-api.service';
import {
  ASIGNACION_META,
  MODALIDAD_LABEL,
  ORIGEN_LABEL,
  PAGO_ESTADO_META,
  RESERVA_ESTADO_META,
  fechaHoraLegible,
  habitacionesResumen,
  type Reserva,
} from './reservas.model';
import { LLEGADA_LABEL, UNIDAD_ESTADO_LABEL, accionesReserva, duracionLegible, type ReservaAcciones } from './reservas-acciones';

type Vista = 'calendario' | 'lista' | 'proformas' | 'anticipos' | 'conciliacion';

@Component({
  selector: 'app-reservas-shell',
  standalone: true,
  imports: [
    DatePipe,
    DecimalPipe,
    FormsModule,
    ButtonModule,
    DialogModule,
    TagModule,
    ToggleSwitchModule,
    ReservasListaComponent,
    ReservasCalendarioComponent,
    ReservasAnticiposComponent,
    ReservasProformasComponent,
    ReservasConciliacionComponent,
  ],
  template: `
    <section>
      <header class="rv-head">
        <div>
          <h1>Reservas</h1>
          <p class="muted">Gestiona reservas sin iniciar la estadía. Reservar no equivale a ocupar; cobrar no equivale a check-in.</p>
        </div>
        <div class="actions">
          <div class="demo-toggle">
            <p-toggleswitch [(ngModel)]="demo" (onChange)="toggleDemo()" inputId="demoSw" />
            <label for="demoSw" class="small muted">Modo demostración</label>
          </div>
          @if (canCreate) {
            <p-button label="Nueva proforma" icon="pi pi-file-edit" severity="secondary" (onClick)="nueva('proforma')" />
            <p-button label="Nueva reserva" icon="pi pi-plus" (onClick)="nueva('reserva')" />
          }
          <p-button label="Configuración" icon="pi pi-cog" severity="secondary" [text]="true" (onClick)="goConfig()" />
        </div>
      </header>

      @if (store.isDemo()) {
        <div class="rv-demo-banner">
          <i class="pi pi-exclamation-triangle"></i>
          <span><strong>Modo demostración.</strong> Datos de ejemplo aislados (sello DEMO). Nada se guarda ni mueve caja. Desactívalo para ver las reservas reales.</span>
        </div>
      }

      <div class="rv-cards">
        @for (ind of store.indicadores(); track ind.key) {
          <div class="rv-card">
            <div class="lbl">{{ ind.label }}</div>
            @if (ind.pendiente) {
              <div class="val">—</div>
              <span class="pend" [title]="ind.hint"><i class="pi pi-link"></i> Pendiente de conexión</span>
            } @else {
              <div class="val">{{ ind.value }}</div>
            }
          </div>
        }
      </div>

      @if (!store.isDemo() && webPendientes() > 0) {
        <button type="button" class="rv-web" (click)="verSolicitudesWeb()">
          <i class="pi pi-globe"></i>
          <span><strong>{{ webPendientes() }} solicitud{{ webPendientes() === 1 ? '' : 'es' }} web por atender</strong> · tentativas enviadas desde la página web, sin habitación asignada. Confirma la disponibilidad y coordina el adelanto.</span>
          <i class="pi pi-angle-right"></i>
        </button>
      }

      <nav class="rv-tabs">
        <button class="rv-tab" [class.active]="vista() === 'calendario'" (click)="setVista('calendario')"><i class="pi pi-calendar"></i> Calendario</button>
        <button class="rv-tab" [class.active]="vista() === 'lista'" (click)="setVista('lista')"><i class="pi pi-list"></i> Lista</button>
        <button class="rv-tab" [class.active]="vista() === 'proformas'" (click)="setVista('proformas')"><i class="pi pi-file"></i> Proformas</button>
        <button class="rv-tab" [class.active]="vista() === 'anticipos'" (click)="setVista('anticipos')"><i class="pi pi-wallet"></i> Anticipos</button>
        <button class="rv-tab" [class.active]="vista() === 'conciliacion'" (click)="setVista('conciliacion')"><i class="pi pi-check-square"></i> Conciliaciones y devoluciones @if (pendientes() > 0) { <span class="rv-badge" [title]="porVerificar() + ' por verificar · ' + devolucionesPend() + ' devoluciones pendientes'">{{ pendientes() }}</span> }</button>
      </nav>

      @switch (vista()) {
        @case ('calendario') {
          <app-reservas-calendario [escalaInput]="escala()" (escalaChange)="onEscala($event)" (select)="openDetail($event)" />
        }
        @case ('lista') {
          <app-reservas-lista [origenInicial]="origenFiltro()" [estadoInicial]="estadoFiltro()" (action)="onAction($event)" />
        }
        @case ('proformas') {
          <app-reservas-proformas />
        }
        @case ('anticipos') {
          <app-reservas-anticipos />
        }
        @case ('conciliacion') {
          <app-reservas-conciliacion (changed)="onConciliacionChanged()" />
        }
      }
    </section>

    <!-- Panel lateral del calendario: resumen de la reserva + acciones compatibles con su estado -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" position="right" [style]="{ width: '460px', maxWidth: '100vw', height: '100%' }" [header]="selected() ? 'Reserva ' + selected()!.codigo : 'Reserva'">
      @if (selected(); as r) {
        <div class="detail">
          @if (r.origin === 'DEMO') { <span class="demo-chip">DEMO</span> }
          @if (panelLoading()) { <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Cargando detalle…</p> }
          <h3>{{ r.contacto.nombre }}</h3>
          <p class="muted small">{{ r.contacto.tipo === 'EMPRESA' ? 'Empresa' : 'Persona' }}@if (r.contacto.documentNumber) { · {{ r.contacto.documentType || 'Doc.' }} {{ r.contacto.documentNumber }} }@if (r.contacto.telefono) { · {{ r.contacto.telefono }} } · {{ origenLabel[r.origen] }}</p>

          <div class="sp-split">
            <div class="sp-card">
              <span class="sp-lbl">Estado operativo</span>
              <p-tag [value]="estadoMeta[r.estadoReserva].label" [severity]="estadoMeta[r.estadoReserva].severity" />
              @if (llegada(r); as ll) { <span class="sp-ll" [attr.data-ll]="ll.estado">{{ ll.estado === 'TOLERANCIA_AGOTADA' ? 'LLEGADA RETRASADA' : ll.label }}@if (ll.minutos > 0) { · {{ ll.minutos }} min }</span> }
            </div>
            <div class="sp-card">
              <span class="sp-lbl">Condición financiera</span>
              <p-tag [value]="pagoMeta[r.estadoPago].label" [severity]="pagoMeta[r.estadoPago].severity" />
            </div>
          </div>

          <h4>Horarios</h4>
          <div class="kv"><span>Modalidad</span><b>{{ modalidadLabel[r.modalidad] }}</b></div>
          <div class="kv"><span>Entrada</span><b>{{ fecha(r.entradaAt) }}</b></div>
          <div class="kv"><span>Salida</span><b>{{ fecha(r.salidaAt) }}</b></div>
          <div class="kv"><span>Duración</span><b>{{ duracion(r) }}</b></div>
          @if (tolerancia(r); as t) { <div class="kv"><span>Tolerancia</span><b>{{ t }}</b></div> }

          <h4>Habitaciones y huéspedes</h4>
          @for (h of r.habitaciones; track h.uid) {
            <div class="room">
              <b>{{ h.roomTypeName || 'Tipo' }}</b> — {{ h.roomNumber ? ('Hab. ' + h.roomNumber) : 'Por asignar' }} <span class="muted small">· {{ unidadLabel[h.estadoUnidad] || h.estadoUnidad }}</span>
              @if (h.requisitos.length) { <div class="small">Garantizados: {{ h.requisitos.join(', ') }}</div> }
              @if (h.preferencias.length) { <div class="muted small">Preferencias (sujetas a disponibilidad): {{ h.preferencias.join(', ') }}</div> }
              <div class="muted small">Huéspedes: @if (h.huespedes.length) { @for (g of h.huespedes; track g.uid; let last = $last) { {{ g.firstName }} {{ g.lastName }}{{ last ? '' : ', ' }} } } @else { por confirmar al ingreso }</div>
            </div>
          }

          <h4>Importes</h4>
          @if (r.total === null) {
            <p class="pend-pill"><i class="pi pi-link"></i> Pagos y saldo pendientes de conexión.</p>
          } @else {
            <div class="kv"><span>Total</span><b>S/ {{ r.total | number: '1.2-2' }}</b></div>
            <div class="kv"><span>Abonado</span><b>S/ {{ (r.pagado ?? 0) | number: '1.2-2' }}</b></div>
            @if ((r.porVerificar ?? 0) > 0) { <div class="kv"><span>Por verificar</span><b>S/ {{ r.porVerificar | number: '1.2-2' }}</b></div> }
            <div class="kv"><span>Saldo</span><b>S/ {{ (r.saldo ?? 0) | number: '1.2-2' }}</b></div>
          }

          @if (panelAcciones(r); as ac) {
            <div class="sp-actions">
              @if (ac.checkin) { <p-button label="Confirmar llegada" icon="pi pi-sign-in" size="small" (onClick)="goAccion(r, 'checkin')" /> }
              @if (ac.pago) { <p-button label="Registrar pago" icon="pi pi-wallet" size="small" severity="secondary" (onClick)="goAccion(r, 'pago')" /> }
              @if (ac.reprogramar) { <p-button label="Reprogramar" icon="pi pi-calendar" size="small" severity="secondary" (onClick)="goAccion(r, 'reprogramar')" /> }
              @if (ac.cancelar) { <p-button label="Cancelar" icon="pi pi-times-circle" size="small" severity="danger" [outlined]="true" (onClick)="goAccion(r, 'cancelar')" /> }
              @if (ac.noshow) { <p-button label="Marcar No show" icon="pi pi-user-minus" size="small" severity="danger" [text]="true" (onClick)="goAccion(r, 'noshow')" /> }
            </div>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="detailVisible = false" />
        @if (selected(); as r) { <p-button label="Abrir detalle" icon="pi pi-arrow-right" (onClick)="goDetalle(r.id)" /> }
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .rv-badge { display: inline-block; min-width: 1.2rem; padding: 0 0.35rem; margin-left: 0.3rem; border-radius: 999px; background: #f59e0b; color: #1f2937; font-size: 0.72rem; font-weight: 700; text-align: center; }
      .demo-toggle { display: inline-flex; align-items: center; gap: 0.4rem; margin-right: 0.3rem; }
      .detail .tags { display: flex; gap: 0.3rem; flex-wrap: wrap; margin: 0.4rem 0; }
      .detail h3 { margin: 0.5rem 0 0; }
      .detail h4 { margin: 1rem 0 0.4rem; font-size: 0.9rem; color: var(--p-text-muted-color, #94a3b8); }
      .detail .kv { display: flex; justify-content: space-between; padding: 0.2rem 0; border-bottom: 1px dashed var(--p-content-border-color, #334155); font-size: 0.88rem; }
      .detail .room { padding: 0.35rem 0; border-bottom: 1px solid var(--p-content-border-color, #334155); font-size: 0.86rem; }
      .detail .note { margin-top: 1rem; display: flex; gap: 0.35rem; }
      .sp-split { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin: 0.7rem 0 0.2rem; }
      .sp-card { border: 1px solid var(--p-content-border-color, #334155); border-radius: 10px; padding: 0.5rem 0.6rem; display: flex; flex-direction: column; align-items: flex-start; gap: 0.3rem; }
      .sp-lbl { font-size: 0.72rem; color: var(--p-text-muted-color, #94a3b8); text-transform: uppercase; letter-spacing: 0.03em; }
      .sp-ll { font-size: 0.72rem; font-weight: 700; padding: 0.05rem 0.4rem; border-radius: 999px; border: 1px solid currentColor; }
      .sp-ll[data-ll='PROXIMA'] { color: #2563eb; }
      .sp-ll[data-ll='EN_TOLERANCIA'] { color: #d97706; }
      .sp-ll[data-ll='TOLERANCIA_AGOTADA'] { color: #64748b; background: rgba(100, 116, 139, 0.15); }
      .sp-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-top: 1rem; padding-top: 0.8rem; border-top: 1px solid var(--p-content-border-color, #334155); }
    `,
  ],
  styleUrls: ['./reservas.styles.scss'],
})
export class ReservasShellComponent implements OnInit {
  readonly store = inject(ReservasStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly ops = inject(OperationsApiService);

  readonly vista = signal<Vista>('calendario');
  /** WEB · FASE 04 · filtro inicial de la lista (p. ej. ?origen=WEB desde Reservas online). */
  readonly origenFiltro = signal<string | null>(null);
  readonly estadoFiltro = signal<string | null>(null);
  /** Solicitudes de la web aún tentativas (recepción debe atenderlas). */
  readonly webPendientes = computed(() => this.store.reservas().filter((r) => r.origen === 'WEB' && r.estadoReserva === 'TENTATIVA' && r.origin !== 'DEMO').length);
  readonly escala = signal<'mes' | 'semana' | 'dia'>('mes');
  readonly selected = signal<Reserva | null>(null);
  detailVisible = false;
  demo = false;

  readonly canCreate = this.auth.can('operations', 'create');
  readonly canEdit = this.auth.can('operations', 'edit');
  readonly panelLoading = signal(false);
  readonly unidadLabel = UNIDAD_ESTADO_LABEL;
  readonly fecha = fechaHoraLegible;
  readonly duracion = duracionLegible;

  readonly estadoMeta = RESERVA_ESTADO_META;
  readonly pagoMeta = PAGO_ESTADO_META;
  readonly asignMeta = ASIGNACION_META;
  readonly origenLabel = ORIGEN_LABEL;
  readonly modalidadLabel = MODALIDAD_LABEL;
  resumen = habitacionesResumen;

  ngOnInit(): void {
    this.route.queryParamMap.subscribe((q) => {
      const v = q.get('vista') as Vista | null;
      if (v && ['calendario', 'lista', 'proformas', 'anticipos', 'conciliacion'].includes(v)) this.vista.set(v);
      const e = q.get('escala') as 'mes' | 'semana' | 'dia' | null;
      if (e && ['mes', 'semana', 'dia'].includes(e)) this.escala.set(e);
      const o = q.get('origen');
      if (o) {
        this.origenFiltro.set(o);
        this.estadoFiltro.set(q.get('estado'));
        this.vista.set('lista');
      }
    });
    this.store.load();
    this.loadPendientes();
  }

  /** R1-B4/R2-A · contador de la bandeja «Conciliaciones y devoluciones». */
  readonly pendientes = signal(0);
  readonly porVerificar = signal(0);
  readonly devolucionesPend = signal(0);
  loadPendientes(): void {
    this.ops.reconciliationCount().subscribe({
      next: (r) => { this.pendientes.set(r.data?.pendientes ?? 0); this.porVerificar.set(r.data?.porVerificar ?? 0); this.devolucionesPend.set(r.data?.devoluciones ?? 0); },
      error: () => undefined,
    });
  }
  onConciliacionChanged(): void {
    this.loadPendientes();
    this.store.load();
  }

  verSolicitudesWeb(): void {
    this.router.navigate([], { relativeTo: this.route, queryParams: { vista: 'lista', origen: 'WEB', estado: 'TENTATIVA' }, queryParamsHandling: 'merge' });
  }

  setVista(v: Vista): void {
    this.vista.set(v);
    this.router.navigate([], { relativeTo: this.route, queryParams: { vista: v }, queryParamsHandling: 'merge' });
  }
  onEscala(e: 'mes' | 'semana' | 'dia'): void {
    this.escala.set(e);
    this.router.navigate([], { relativeTo: this.route, queryParams: { escala: e }, queryParamsHandling: 'merge' });
  }

  toggleDemo(): void {
    this.store.setSource(this.demo ? 'DEMO' : 'REAL');
  }

  /** Panel lateral: muestra la fila del listado y trae el detalle completo (huéspedes, atributos, llegada). */
  openDetail(r: Reserva): void {
    this.selected.set(r);
    this.detailVisible = true;
    if (r.origin === 'DEMO') return;
    this.panelLoading.set(true);
    this.ops.reservationGet(r.id).subscribe({
      next: (res) => { this.panelLoading.set(false); if (res.data && this.selected()?.id === r.id) this.selected.set(res.data as Reserva); },
      error: () => this.panelLoading.set(false),
    });
  }
  panelAcciones(r: Reserva): ReservaAcciones {
    return accionesReserva(r, { edit: this.canEdit });
  }
  llegada(r: Reserva): { estado: string; label: string; minutos: number } | null {
    const ll = r.avisos?.llegada;
    if (!ll || !(r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA')) return null;
    return { estado: ll.estado, label: LLEGADA_LABEL[ll.estado] ?? ll.estado, minutos: ll.minutosRetraso };
  }
  tolerancia(r: Reserva): string | null {
    const min = r.condiciones?.toleranciaMin ?? r.avisos?.tolerancia.minutos ?? null;
    if (min == null) return null;
    const acuerdo = r.condiciones?.toleranciaOrigen ? r.condiciones.toleranciaOrigen === 'ACUERDO' : r.avisos?.tolerancia.origen === 'RESERVA';
    return `${min ? min + ' min' : 'Sin tolerancia'} · ${acuerdo ? 'acuerdo particular' : 'heredada de Políticas'}`;
  }
  /** Abre el detalle y ejecuta la acción allí (el detalle vuelve a validar estado y permisos). */
  goAccion(r: Reserva, accion: 'checkin' | 'pago' | 'reprogramar' | 'cancelar' | 'noshow'): void {
    this.detailVisible = false;
    this.router.navigate(['/operations/reservas', r.id], { queryParams: { accion } });
  }

  onAction(a: ReservaAction): void {
    if (a.type === 'ver') { this.openDetail(a.reserva); return; }
    if (a.type === 'modificar') { this.router.navigate(['/operations/reservas', a.reserva.id, 'editar']); return; }
    // El resto de acciones viven en el detalle: se abre con ?accion= y el detalle ejecuta el modal que aplique.
    if (a.type === 'documentos') { this.router.navigate(['/operations/reservas', a.reserva.id], { queryParams: { accion: 'documentos' } }); return; }
    this.router.navigate(['/operations/reservas', a.reserva.id], { queryParams: { accion: a.type } });
  }

  goDetalle(id: string): void {
    this.detailVisible = false;
    this.router.navigate(['/operations/reservas', id]);
  }

  nueva(k: 'reserva' | 'proforma'): void {
    if (k === 'reserva') { this.router.navigate(['/operations/reservas/nueva']); return; }
    this.router.navigate(['/operations/reservas/nueva'], { queryParams: { modo: 'proforma' } });
  }
  goConfig(): void {
    this.router.navigate(['/settings/reservas']);
  }

  /** Mensaje honesto: la acción aún no está conectada (no simula éxito). */
  pendiente(nombre: string): void {
    this.messages.add({ severity: 'info', summary: 'Pendiente de conexión', detail: `${nombre} llega en una tanda posterior de la ETAPA 1.`, life: 3500 });
  }
}
