import { Component, computed, inject, output, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TextareaModule } from 'primeng/textarea';
import { MessageService } from 'primeng/api';
import { OperationsApiService } from '../services/operations-api.service';
import {
  GESTION_TIPO_LABEL,
  type GestionInput,
  type GestionPropuesta,
  type GestionResultado,
  type GestionTipo,
  type MedioDevolucion,
  type Reserva,
  type ReservationNotifyResult,
} from './reservas.model';

type Tratamiento = 'DEVOLUCION_TOTAL' | 'DEVOLUCION_PARCIAL' | 'SIN_DEVOLUCION';
/** FASE 2 · estado del mensaje de WhatsApp encolado por el servidor (DESACTIVADO: interruptor apagado). */
type WaSendStatus = Omit<ReservationNotifyResult, 'estado'> & { estado: ReservationNotifyResult['estado'] | 'DESACTIVADO' };
type WithWa<T> = T & { whatsapp?: WaSendStatus | null };
const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;

const MEDIOS: { label: string; value: MedioDevolucion }[] = [
  { label: 'Efectivo', value: 'CASH' },
  { label: 'Yape', value: 'YAPE' },
  { label: 'Plin', value: 'PLIN' },
  { label: 'Transferencia', value: 'TRANSFER' },
  { label: 'Tarjeta', value: 'CARD' },
  { label: 'Otros', value: 'OTHER' },
];

/**
 * R2-A · Modal único para gestionar el dinero al cancelar una reserva (total o por habitación),
 * registrar No show o marcar una tentativa vencida. La propuesta (retención según Políticas) la calcula
 * el servidor; apartarse de ella es una excepción que exige permiso de aprobación. La habitación se
 * libera al confirmar aunque la devolución quede pendiente.
 */
@Component({
  selector: 'app-reservas-gestion-dialog',
  standalone: true,
  imports: [DecimalPipe, FormsModule, ButtonModule, DialogModule, InputTextModule, SelectModule, TextareaModule],
  template: `
    <p-dialog [(visible)]="visible" [modal]="true" [style]="{ width: '820px', maxWidth: '96vw' }" [header]="header()" (onHide)="onHide()">
      @if (step() === 'FORM') {
        <div class="gd-grid">
          <div class="fld">
            <label>Tipo</label>
            <p-select [options]="tiposOpts()" optionLabel="label" optionValue="value" [(ngModel)]="tipo" (onChange)="reload()" styleClass="w-full" />
          </div>
          @if (permiteParcial()) {
            <div class="fld">
              <label>Alcance</label>
              <p-select [options]="alcanceOpts" optionLabel="label" optionValue="value" [(ngModel)]="alcance" (onChange)="onAlcance()" styleClass="w-full" />
            </div>
          }
        </div>

        @if (alcance === 'PARCIAL' && permiteParcial()) {
          <label class="lbl">Habitaciones a cancelar</label>
          <div class="gd-units">
            @for (u of unidadesActivas(); track u.id) {
              <label class="chk"><input type="checkbox" [checked]="rooms.includes(u.id)" (change)="toggleRoom(u.id)" /> {{ u.label }}</label>
            }
          </div>
        }

        @if (loading()) {
          <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Calculando según Políticas…</p>
        } @else if (errorMsg()) {
          <p class="warn-line"><i class="pi pi-exclamation-triangle"></i> {{ errorMsg() }}</p>
        } @else if (prop()) {
          @let p = prop()!;
          @if (p.porVerificar > 0.009) {
            <p class="warn-line"><i class="pi pi-exclamation-triangle"></i> Hay S/ {{ p.porVerificar | number: '1.2-2' }} por verificar. Verifícalos o anula el registro en «Conciliaciones y devoluciones» antes de gestionar: no se calcula una devolución sobre dinero no comprobado.</p>
          }

          @if (p.alcance === 'PARCIAL') {
            <div class="gd-table-wrap">
              <table class="gd-table">
                <thead><tr><th>Habitación</th><th class="num">Precio</th><th class="num">Abono asignado</th><th></th></tr></thead>
                <tbody>
                  @for (u of p.unidades; track u.id) {
                    <tr [class.off]="!u.gestionada">
                      <td>{{ u.label }}</td>
                      <td class="num">S/ {{ u.precio | number: '1.2-2' }}</td>
                      <td class="num">S/ {{ u.abonoAsignado | number: '1.2-2' }}</td>
                      <td>{{ u.gestionada ? 'Se cancela' : 'Se mantiene' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }

          <div class="gd-sum">
            <div><span>Total actual</span><b>S/ {{ p.totalActual | number: '1.2-2' }}</b></div>
            @if (p.alcance === 'PARCIAL') { <div><span>Nuevo total</span><b>S/ {{ p.nuevoTotal | number: '1.2-2' }}</b></div> }
            <div><span>Recibido (verificado)</span><b>S/ {{ p.recibido | number: '1.2-2' }}</b></div>
            @if (p.yaGestionado > 0.009) { <div><span>Ya gestionado antes</span><b>S/ {{ p.yaGestionado | number: '1.2-2' }}</b></div> }
            @if (p.acreditado > 0.009) { <div><span>Acreditado a estancias</span><b>S/ {{ p.acreditado | number: '1.2-2' }}</b></div> }
            <div><span>Disponible para gestionar</span><b>S/ {{ p.disponible | number: '1.2-2' }}</b></div>
          </div>

          @if (p.politicaTexto) { <p class="muted small gd-pol"><i class="pi pi-book"></i> {{ p.politicaTexto }}</p> }

          @if (p.disponible > 0.009) {
            @if (p.alcance === 'PARCIAL') {
              <div class="gd-grid">
                <div class="fld">
                  <label>Abono de las habitaciones canceladas</label>
                  <input pInputText type="number" step="0.01" [min]="p.importeMin" [max]="p.importeMax" [(ngModel)]="importe" (ngModelChange)="onImporte()" />
                  <span class="muted small">Proporcional: S/ {{ p.importeSugerido | number: '1.2-2' }} · rango S/ {{ p.importeMin | number: '1.2-2' }} – {{ p.importeMax | number: '1.2-2' }}. El resto sigue como abono de las habitaciones que se mantienen.</span>
                </div>
              </div>
            }

            <p class="gd-pen"><i class="pi pi-percentage"></i> {{ p.penalidad.motivo }} Retención propuesta: <b>S/ {{ propuesta() | number: '1.2-2' }}</b>.</p>

            <label class="lbl">Tratamiento del dinero</label>
            <div class="gd-treat">
              <button type="button" [class.on]="tratamiento() === 'DEVOLUCION_TOTAL'" (click)="setTratamiento('DEVOLUCION_TOTAL')">Devolución total</button>
              <button type="button" [class.on]="tratamiento() === 'DEVOLUCION_PARCIAL'" (click)="setTratamiento('DEVOLUCION_PARCIAL')">Devolución parcial</button>
              <button type="button" [class.on]="tratamiento() === 'SIN_DEVOLUCION'" (click)="setTratamiento('SIN_DEVOLUCION')">Sin devolución</button>
              <button type="button" class="ghost" (click)="usarPropuesta()">Usar propuesta</button>
            </div>
            <div class="gd-grid">
              <div class="fld"><label>A retener (penalidad)</label><input pInputText type="number" step="0.01" min="0" [(ngModel)]="retener" (ngModelChange)="onRetener()" /></div>
              <div class="fld"><label>A devolver</label><input pInputText type="number" [value]="devolver()" disabled /></div>
            </div>

            @if (devolver() > 0.009) {
              <label class="lbl">Devolución</label>
              <div class="gd-treat">
                <button type="button" [class.on]="modo === 'PENDIENTE'" (click)="modo = 'PENDIENTE'">Dejar pendiente de devolver</button>
                <button type="button" [class.on]="modo === 'AHORA'" (click)="modo = 'AHORA'">Devolver ahora</button>
              </div>
              <div class="gd-grid">
                <div class="fld"><label>Medio</label><p-select [options]="medios" optionLabel="label" optionValue="value" [(ngModel)]="medio" styleClass="w-full" /></div>
                @if (medio !== 'CASH') { <div class="fld"><label>N° de operación @if (modo === 'AHORA') { <span class="req">*</span> }</label><input pInputText [(ngModel)]="operacion" maxlength="100" /></div> }
              </div>
              @if (modo === 'AHORA') {
                @if (medio === 'CASH') {
                  <label class="chk"><input type="checkbox" [(ngModel)]="confirmoEfectivo" /> Confirmo que entrego S/ {{ devolver() | number: '1.2-2' }} en efectivo de mi caja abierta al cliente.</label>
                } @else {
                  <p class="muted small">Se registra como egreso virtual en la caja abierta: no cambia el efectivo a entregar.</p>
                }
              } @else {
                <p class="muted small">No se registra ningún egreso hasta que se realice. Queda en «Conciliaciones y devoluciones» como devolución pendiente.</p>
              }
            }
          } @else {
            <p class="muted small"><i class="pi pi-info-circle"></i> Sin dinero recibido para gestionar: solo se registra el tipo y el motivo, y se libera la habitación.</p>
          }

          <div class="gd-grid">
            <div class="fld"><label>Motivo <span class="req">*</span></label><input pInputText [(ngModel)]="motivo" maxlength="500" /></div>
            <div class="fld"><label>Observaciones</label><input pInputText [(ngModel)]="observaciones" maxlength="1000" /></div>
          </div>

          @if (excepciones().length) {
            <div class="gd-exc" [class.block]="!p.puedeAprobar">
              <b><i class="pi pi-shield"></i> Se aparta de la política:</b>
              <ul>@for (x of excepciones(); track x) { <li>{{ x }}</li> }</ul>
              @if (p.puedeAprobar) {
                <input pInputText class="w-full" placeholder="Justificación de la excepción (opcional)" [(ngModel)]="notaExcepcion" maxlength="500" />
              } @else {
                <span>Requiere un perfil con permiso de aprobación. Usa la propuesta o pide a un aprobador que la registre.</span>
              }
            </div>
          }

          @if (tieneTelefono()) {
            <p class="muted small"><i class="pi pi-whatsapp"></i> Al registrar, el sistema envía el aviso al cliente por WhatsApp (según WhatsApp › Mensajes y Políticas de reservas).</p>
          }
        }
      } @else {
        <div class="gd-done">
          <p><i class="pi pi-check-circle"></i> {{ doneMsg() }}</p>
          @if (notifyResult(); as n) {
            @switch (n.estado) {
              @case ('ENVIADO') { <p class="muted small"><i class="pi pi-whatsapp"></i> Mensaje de WhatsApp: enviado{{ n.detalle ? ' · ' + n.detalle : '' }}.</p> }
              @case ('EN_COLA') { <p class="muted small"><i class="pi pi-whatsapp"></i> Mensaje de WhatsApp: {{ n.detalle || 'en cola de envío.' }}</p> }
              @case ('FALLIDO') { <p class="warn-line"><i class="pi pi-whatsapp"></i> Mensaje de WhatsApp: falló{{ n.detalle ? ' · ' + n.detalle : '' }}</p> }
              @case ('DESACTIVADO') { <p class="muted small"><i class="pi pi-whatsapp"></i> Mensaje de WhatsApp no enviado: {{ n.detalle }}</p> }
              @case ('SIN_TELEFONO') { <p class="muted small">{{ n.detalle }}</p> }
            }
            @if (n.waLink) { <p-button label="Abrir WhatsApp manualmente" icon="pi pi-whatsapp" severity="secondary" [outlined]="true" (onClick)="openLink(n)" /> }
            @if (manualOpened()) { <p class="muted small">Enlace manual abierto: es solo un respaldo y no confirma el envío.</p> }
          }
        </div>
      }
      <ng-template pTemplate="footer">
        @if (step() === 'FORM') {
          <p-button label="Volver" severity="secondary" [text]="true" (onClick)="visible = false" />
          <p-button [label]="confirmLabel()" icon="pi pi-check" severity="danger" [loading]="saving()" [disabled]="!canSubmit()" (onClick)="submit()" />
        } @else {
          <p-button label="Cerrar" (onClick)="visible = false" />
        }
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .gd-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem 0.9rem; margin: 0.5rem 0; }
      .fld { display: flex; flex-direction: column; gap: 0.25rem; }
      .fld label, .lbl { font-size: 0.8rem; font-weight: 600; }
      .lbl { display: block; margin-top: 0.6rem; }
      .req { color: #ef4444; }
      .chk { display: flex; gap: 0.45rem; align-items: flex-start; margin: 0.35rem 0; font-size: 0.9rem; }
      .gd-units { display: flex; flex-direction: column; margin-bottom: 0.4rem; }
      .gd-table-wrap { overflow-x: auto; margin: 0.4rem 0; }
      .gd-table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
      .gd-table th { text-align: left; font-size: 0.75rem; color: var(--p-text-muted-color, #64748b); padding: 0.3rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); }
      .gd-table td { padding: 0.35rem 0.3rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); }
      .gd-table tr.off td { color: var(--p-text-muted-color, #64748b); }
      .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .gd-sum { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.4rem; margin: 0.5rem 0; }
      .gd-sum div { display: flex; flex-direction: column; padding: 0.45rem 0.6rem; border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 6px; }
      .gd-sum span { font-size: 0.72rem; color: var(--p-text-muted-color, #64748b); }
      .gd-sum b { font-variant-numeric: tabular-nums; }
      .gd-pol, .gd-pen { margin: 0.4rem 0; }
      .gd-treat { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.3rem 0; }
      .gd-treat button { border: 1px solid var(--p-content-border-color, #cbd5e1); background: transparent; border-radius: 6px; padding: 0.35rem 0.7rem; cursor: pointer; font: inherit; font-size: 0.85rem; color: inherit; }
      .gd-treat button.on { border-color: var(--p-primary-color, #2563eb); background: color-mix(in srgb, var(--p-primary-color, #2563eb) 12%, transparent); font-weight: 600; }
      .gd-treat button.ghost { border-style: dashed; }
      .gd-treat button:focus-visible { outline: 2px solid var(--p-primary-color, #2563eb); outline-offset: 1px; }
      .gd-exc { margin: 0.6rem 0; padding: 0.6rem 0.75rem; border-radius: 6px; border: 1px solid #f59e0b; background: rgba(245, 158, 11, 0.08); font-size: 0.86rem; display: flex; flex-direction: column; gap: 0.35rem; }
      .gd-exc.block { border-color: #ef4444; background: rgba(239, 68, 68, 0.08); }
      .gd-exc ul { margin: 0; padding-left: 1.1rem; }
      .gd-done p { margin: 0.4rem 0; }
      .warn-line { color: #b45309; }
      .muted { color: var(--p-text-muted-color, #64748b); }
      .small { font-size: 0.82rem; }
      .w-full { width: 100%; }
    `,
  ],
})
export class ReservasGestionDialogComponent {
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);

  /** Avisa al contenedor que la reserva cambió (refrescar detalle, contadores y listados). */
  readonly done = output<void>();

  readonly medios = MEDIOS;
  readonly alcanceOpts = [
    { label: 'Toda la reserva', value: 'TOTAL' },
    { label: 'Algunas habitaciones', value: 'PARCIAL' },
  ];

  visible = false;
  readonly step = signal<'FORM' | 'DONE'>('FORM');
  readonly reserva = signal<Reserva | null>(null);
  readonly prop = signal<GestionPropuesta | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly errorMsg = signal<string | null>(null);
  readonly result = signal<GestionResultado | null>(null);
  /** FASE 2 · estado del aviso que el servidor encoló al registrar la gestión. */
  readonly notifyResult = signal<WaSendStatus | null>(null);
  readonly manualOpened = signal(false);

  tipo: GestionTipo = 'CANCELACION_CLIENTE';
  alcance: 'TOTAL' | 'PARCIAL' = 'TOTAL';
  rooms: string[] = [];
  importe = 0;
  readonly retenerSig = signal(0);
  readonly importeSig = signal(0);
  get retener(): number { return this.retenerSig(); }
  set retener(v: number) { this.retenerSig.set(Number(v) || 0); }
  motivo = '';
  observaciones = '';
  notaExcepcion = '';
  modo: 'AHORA' | 'PENDIENTE' = 'PENDIENTE';
  medio: MedioDevolucion = 'CASH';
  operacion = '';
  confirmoEfectivo = false;

  readonly header = computed(() => `${GESTION_TIPO_LABEL[this.prop()?.tipo ?? this.tipo]} · ${this.reserva()?.codigo ?? ''}`);
  readonly unidadesActivas = computed(() =>
    (this.reserva()?.habitaciones ?? [])
      .filter((h) => h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA')
      .map((h, i) => ({ id: h.uid, label: `${h.roomTypeName ?? 'Habitación'}${h.roomNumber ? ' · Hab. ' + h.roomNumber : ` · unidad ${i + 1} (sin número)`}` })),
  );
  readonly tieneTelefono = computed(() => !!this.reserva()?.contacto?.telefono);

  /** Tipos permitidos según el estado y el dinero de la reserva (el servidor valida igual). */
  readonly tiposOpts = computed(() => {
    const r = this.reserva();
    if (!r) return [];
    const conDinero = (r.pagado ?? 0) > EPS;
    const paso = Date.now() >= new Date(r.entradaAt).getTime();
    const out: { label: string; value: GestionTipo }[] = [
      { label: GESTION_TIPO_LABEL.CANCELACION_CLIENTE, value: 'CANCELACION_CLIENTE' },
      { label: GESTION_TIPO_LABEL.CANCELACION_HOSPEDAJE, value: 'CANCELACION_HOSPEDAJE' },
    ];
    if (paso && (r.estadoReserva === 'CONFIRMADA' || conDinero)) out.push({ label: GESTION_TIPO_LABEL.NO_SHOW, value: 'NO_SHOW' });
    if (r.estadoReserva === 'TENTATIVA' && !conDinero) out.push({ label: GESTION_TIPO_LABEL.TENTATIVA_VENCIDA, value: 'TENTATIVA_VENCIDA' });
    return out;
  });
  readonly permiteParcial = computed(() => this.unidadesActivas().length > 1 && (this.tipoSig() === 'CANCELACION_CLIENTE' || this.tipoSig() === 'CANCELACION_HOSPEDAJE'));
  private readonly tipoSig = signal<GestionTipo>('CANCELACION_CLIENTE');

  /** Importe gestionado (total: todo lo disponible; parcial: lo indicado). */
  readonly afectado = computed(() => {
    const p = this.prop();
    if (!p) return 0;
    return p.alcance === 'PARCIAL' ? r2(this.importeSig()) : p.disponible;
  });
  readonly propuesta = computed(() => {
    const p = this.prop();
    if (!p) return 0;
    return r2(Math.min(this.afectado(), (p.penalidad.base * p.penalidad.pct) / 100));
  });
  readonly devolver = computed(() => r2(Math.max(0, this.afectado() - this.retenerSig())));
  readonly tratamiento = computed<Tratamiento | null>(() => {
    if (this.afectado() <= EPS) return null;
    if (this.devolver() <= EPS) return 'SIN_DEVOLUCION';
    if (this.retenerSig() <= EPS) return 'DEVOLUCION_TOTAL';
    return 'DEVOLUCION_PARCIAL';
  });
  /** Mismas reglas que el servidor: cualquier excepción exige permiso de aprobación. */
  readonly excepciones = computed(() => {
    const p = this.prop();
    if (!p) return [] as string[];
    const out: string[] = [];
    if (p.alcance === 'PARCIAL' && Math.abs(this.afectado() - p.importeSugerido) > EPS && !p.repartoPersonalizado) out.push(`Abono asignado distinto del proporcional (S/ ${p.importeSugerido.toFixed(2)}).`);
    if (Math.abs(this.retenerSig() - this.propuesta()) > EPS) out.push(`Retención distinta de la propuesta (S/ ${this.propuesta().toFixed(2)}).`);
    const t = this.tratamiento();
    if (t === 'SIN_DEVOLUCION' && !p.tratamientos.sinDevolucion) out.push('«Sin devolución» no está habilitado en Políticas.');
    if (t === 'DEVOLUCION_TOTAL' && !p.tratamientos.total) out.push('La devolución total no está habilitada en Políticas.');
    if (t === 'DEVOLUCION_PARCIAL' && !p.tratamientos.parcial) out.push('La devolución parcial no está habilitada en Políticas.');
    return out;
  });
  readonly canSubmit = computed(() => {
    const p = this.prop();
    if (!p || this.loading() || this.saving() || p.porVerificar > EPS) return false;
    if (this.retenerSig() < 0 || this.retenerSig() > this.afectado() + EPS) return false;
    if (p.alcance === 'PARCIAL' && (this.afectado() < p.importeMin - EPS || this.afectado() > p.importeMax + EPS)) return false;
    if (this.excepciones().length && !p.puedeAprobar) return false;
    return true;
  });
  readonly confirmLabel = computed(() => {
    const t = this.prop()?.tipo ?? this.tipo;
    return t === 'NO_SHOW' ? 'Registrar No show' : t === 'TENTATIVA_VENCIDA' ? 'Marcar como vencida' : this.prop()?.alcance === 'PARCIAL' ? 'Cancelar habitaciones' : 'Cancelar reserva';
  });
  readonly doneMsg = computed(() => {
    const res = this.result();
    const base = `${GESTION_TIPO_LABEL[this.prop()?.tipo ?? this.tipo]} registrada. La habitación quedó liberada.`;
    if (!res?.devolucion) return base;
    return res.devolucion === 'REALIZADA' ? `${base} La devolución se registró como egreso de caja.` : `${base} La devolución quedó pendiente: regístrala cuando se realice desde «Conciliaciones y devoluciones».`;
  });

  open(r: Reserva, tipo: GestionTipo = 'CANCELACION_CLIENTE'): void {
    this.reserva.set(r);
    this.step.set('FORM');
    this.result.set(null);
    this.notifyResult.set(null);
    this.tipo = tipo;
    this.tipoSig.set(tipo);
    this.alcance = 'TOTAL';
    this.rooms = [];
    this.motivo = '';
    this.observaciones = '';
    this.notaExcepcion = '';
    this.modo = 'PENDIENTE';
    this.medio = 'CASH';
    this.operacion = '';
    this.confirmoEfectivo = false;
    this.manualOpened.set(false);
    this.visible = true;
    this.reload();
  }

  onAlcance(): void {
    if (this.alcance === 'TOTAL') this.rooms = [];
    this.reload();
  }

  toggleRoom(id: string): void {
    this.rooms = this.rooms.includes(id) ? this.rooms.filter((x) => x !== id) : [...this.rooms, id];
    this.reload();
  }

  reload(): void {
    const r = this.reserva();
    if (!r) return;
    this.tipoSig.set(this.tipo);
    if (!this.permiteParcial()) { this.alcance = 'TOTAL'; this.rooms = []; }
    if (this.alcance === 'PARCIAL' && !this.rooms.length) {
      this.prop.set(null);
      this.errorMsg.set('Marca las habitaciones que se cancelan.');
      return;
    }
    this.loading.set(true);
    this.errorMsg.set(null);
    this.ops.settlementPreview(r.id, this.tipo, this.alcance === 'PARCIAL' ? this.rooms : undefined).subscribe({
      next: (res) => {
        const p = res.data ?? null;
        this.prop.set(p);
        this.loading.set(false);
        if (p) {
          this.importe = p.importeSugerido;
          this.importeSig.set(p.importeSugerido);
          this.retener = p.retencionSugerida;
        }
      },
      error: (e: HttpErrorResponse) => {
        this.loading.set(false);
        this.prop.set(null);
        this.errorMsg.set(e.error?.error?.message ?? 'No se pudo calcular la gestión.');
      },
    });
  }

  onImporte(): void {
    this.importeSig.set(Number(this.importe) || 0);
    this.retener = this.propuesta();
  }
  onRetener(): void {
    if (this.retenerSig() > this.afectado()) this.retener = this.afectado();
  }
  usarPropuesta(): void {
    this.retener = this.propuesta();
  }
  setTratamiento(t: Tratamiento): void {
    const a = this.afectado();
    if (t === 'DEVOLUCION_TOTAL') this.retener = 0;
    else if (t === 'SIN_DEVOLUCION') this.retener = a;
    else this.retener = this.propuesta() > EPS && this.propuesta() < a - EPS ? this.propuesta() : r2(a / 2);
  }

  submit(): void {
    const r = this.reserva();
    const p = this.prop();
    if (!r || !p) return;
    if (this.motivo.trim().length < 3) { this.messages.add({ severity: 'warn', summary: 'Falta el motivo', detail: 'Indica el motivo.' }); return; }
    const devolver = this.devolver();
    if (devolver > EPS && this.modo === 'AHORA') {
      if (this.medio === 'CASH' && !this.confirmoEfectivo) { this.messages.add({ severity: 'warn', summary: 'Confirma el efectivo', detail: 'Confirma que entregas el efectivo de tu caja.' }); return; }
      if (this.medio !== 'CASH' && !this.operacion.trim()) { this.messages.add({ severity: 'warn', summary: 'Falta el n° de operación', detail: 'Indica el número de operación de la devolución.' }); return; }
    }
    const body: GestionInput = {
      tipo: p.tipo,
      rooms: p.alcance === 'PARCIAL' ? this.rooms : undefined,
      motivo: this.motivo.trim(),
      observaciones: this.observaciones.trim() || null,
      importeGestionado: p.alcance === 'PARCIAL' ? this.afectado() : null,
      retener: r2(this.retenerSig()),
      devolver,
      notaExcepcion: this.notaExcepcion.trim() || null,
      devolucion: devolver > EPS ? { modo: this.modo, medio: this.medio, operacion: this.operacion.trim() || null, confirmoEfectivo: this.medio === 'CASH' ? this.confirmoEfectivo : null } : null,
    };
    this.saving.set(true);
    this.ops.settle(r.id, body).subscribe({
      next: (res) => {
        this.saving.set(false);
        this.result.set(res.data ?? null);
        this.step.set('DONE');
        this.done.emit();
        // FASE 2 · el servidor ya encoló el aviso al registrar: solo se muestra su estado (sin envío desde el navegador).
        this.notifyResult.set((res.data as WithWa<GestionResultado> | undefined)?.whatsapp ?? null);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.messages.add({ severity: 'error', summary: 'No se registró', detail: e.error?.error?.message ?? 'No se pudo registrar la gestión.', life: 9000 });
        if (e.status === 409) this.reload();
      },
    });
  }

  /** Respaldo manual (wa.me): se registra como «enlace manual abierto», nunca como enviado. */
  openLink(n: WaSendStatus): void {
    const r = this.reserva();
    const res = this.result();
    if (!r || !n.waLink || !res) return;
    window.open(n.waLink, '_blank', 'noopener');
    this.manualOpened.set(true);
    this.ops.reservationNotify(r.id, { evento: this.prop()?.tipo ?? this.tipo, settlementId: res.settlementId, modo: 'ENLACE_ABIERTO' }).subscribe({ error: () => undefined });
  }

  onHide(): void {
    this.prop.set(null);
    this.errorMsg.set(null);
  }
}
