import { Component, computed, inject, output, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { MessageService } from 'primeng/api';
import { OperationsApiService } from '../services/operations-api.service';
import type {
  Reserva,
  ReprogramacionPropuesta,
  ReprogramacionResultado,
  ReprogramacionSinFechaPropuesta,
  ReservationNotifyResult,
} from './reservas.model';

type Modo = 'CON_FECHA' | 'SIN_FECHA';
/** FASE 2 · estado del mensaje de WhatsApp encolado por el servidor (DESACTIVADO: interruptor apagado). */
type WaSendStatus = Omit<ReservationNotifyResult, 'estado'> & { estado: ReservationNotifyResult['estado'] | 'DESACTIVADO' };
const EPS = 0.009;
const ESTADO_PAGO_LABEL: Record<string, string> = {
  SIN_PAGO: 'Sin pago',
  ABONO_INSUFICIENTE: 'Abono insuficiente',
  PARCIAL: 'Pago parcial (confirmada)',
  PAGADO: 'Pagada',
};

/** 'YYYY-MM-DDTHH:mm' en hora local del navegador (para input datetime-local). */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * R2-B · Reprogramar una reserva.
 * - Nueva fecha: misma reserva y mismos pagos; el servidor vuelve a validar tarifa y disponibilidad.
 * - Sin fecha: se cierra la reserva, se liberan las habitaciones y el abono pasa a saldo a favor
 *   (anticipo aplicable a otra reserva), sin nuevo ingreso en caja.
 */
@Component({
  selector: 'app-reservas-reprogramar-dialog',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, InputTextModule],
  template: `
    <p-dialog [(visible)]="visible" [modal]="true" [style]="{ width: '820px', maxWidth: '96vw' }" [header]="'Reprogramar · ' + (reserva()?.codigo ?? '')" (onHide)="onHide()">
      @if (step() === 'FORM') {
        <div class="rp-modes" role="radiogroup" aria-label="Tipo de reprogramación">
          <button type="button" role="radio" [attr.aria-checked]="modo() === 'CON_FECHA'" [class.on]="modo() === 'CON_FECHA'" (click)="setModo('CON_FECHA')">
            <b>Nueva fecha</b><span>Se conservan los pagos; se recalcula tarifa y disponibilidad.</span>
          </button>
          <button type="button" role="radio" [attr.aria-checked]="modo() === 'SIN_FECHA'" [class.on]="modo() === 'SIN_FECHA'" (click)="setModo('SIN_FECHA')">
            <b>Sin fecha (saldo a favor)</b><span>Se libera la reserva; el abono queda como anticipo del cliente.</span>
          </button>
        </div>

        @if (modo() === 'CON_FECHA') {
          <div class="rp-grid">
            <div class="fld"><label for="rp-in">Nueva entrada</label><input id="rp-in" pInputText type="datetime-local" [(ngModel)]="entrada" (change)="reload()" /></div>
            <div class="fld"><label for="rp-out">Nueva salida</label><input id="rp-out" pInputText type="datetime-local" [(ngModel)]="salida" (change)="reload()" /></div>
          </div>
          @if (tieneNumeros()) {
            <label class="chk"><input type="checkbox" [(ngModel)]="liberarNumeros" (change)="reload()" /> Liberar los números de habitación asignados (quedan por asignar, solo se exige cupo del tipo)</label>
          }

          @if (loading()) {
            <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Validando tarifa y disponibilidad…</p>
          } @else if (errorMsg()) {
            <p class="warn-line"><i class="pi pi-exclamation-triangle"></i> {{ errorMsg() }}</p>
          } @else if (prop()) {
            @let p = prop()!;
            @if (p.conflicto) {
              <p class="warn-line"><i class="pi pi-ban"></i> {{ p.conflicto }}@if (tieneNumeros() && !liberarNumeros) { Puedes probar liberando los números de habitación. }</p>
            }
            <div class="rp-table-wrap">
              <table class="rp-table">
                <thead><tr><th>Habitación</th><th class="num">Antes</th><th class="num">Nuevo</th></tr></thead>
                <tbody>
                  @for (u of p.unidades; track u.id) {
                    <tr>
                      <td>{{ u.label }}@if (u.seLiberaNumero) { <span class="muted small"> · se libera el número</span> }</td>
                      <td class="num">S/ {{ u.precioAntes | number: '1.2-2' }}@if (u.nochesAntes) { <span class="muted small"> · {{ u.nochesAntes }} n.</span> }</td>
                      <td class="num">S/ {{ u.precioNuevo | number: '1.2-2' }}@if (u.nochesNuevas) { <span class="muted small"> · {{ u.nochesNuevas }} n. × {{ u.precioNoche | number: '1.2-2' }}</span> }</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="rp-sum">
              <div><span>Fechas actuales</span><b>{{ p.entradaAntes | date: 'dd/MM/yy HH:mm' }} → {{ p.salidaAntes | date: 'dd/MM/yy HH:mm' }}</b></div>
              <div><span>Total</span><b>S/ {{ p.totalAntes | number: '1.2-2' }} → S/ {{ p.totalNuevo | number: '1.2-2' }}</b></div>
              <div><span>Abonado (se conserva)</span><b>S/ {{ p.pagado | number: '1.2-2' }}</b></div>
              <div><span>Saldo nuevo</span><b>S/ {{ p.saldoNuevo | number: '1.2-2' }}</b></div>
              <div><span>Estado de pago</span><b>{{ estadoPago(p.estadoPagoNuevo) }}</b></div>
            </div>
            @if (p.faltaMinimo > 0.009) {
              <p class="muted small"><i class="pi pi-info-circle"></i> Con el nuevo total, faltan S/ {{ p.faltaMinimo | number: '1.2-2' }} para el adelanto mínimo ({{ p.minimoPct }}%): la reserva queda tentativa hasta completarlo.</p>
            }
            @if (p.excedente > 0.009) {
              <div class="rp-note">
                <p><i class="pi pi-wallet"></i> El nuevo total es menor que lo abonado. El excedente de <b>S/ {{ p.excedente | number: '1.2-2' }}</b> pasa a saldo a favor del cliente (anticipo aplicable a otra reserva). No se devuelve dinero ni se registra un ingreso en caja.</p>
                @if (p.porVerificar > 0.009) {
                  <p class="warn-line">Hay S/ {{ p.porVerificar | number: '1.2-2' }} por verificar: verifícalos o anula el registro antes de continuar.</p>
                } @else {
                  <label class="chk"><input type="checkbox" [(ngModel)]="excedenteOk" /> Confirmo que el excedente pasa a saldo a favor del cliente.</label>
                }
              </div>
            }
          }
        } @else {
          @if (loading()) {
            <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Calculando el abono disponible…</p>
          } @else if (errorMsg()) {
            <p class="warn-line"><i class="pi pi-exclamation-triangle"></i> {{ errorMsg() }}</p>
          } @else if (propOpen()) {
            @let o = propOpen()!;
            <div class="rp-sum">
              <div><span>Total de la reserva</span><b>S/ {{ o.totalAntes | number: '1.2-2' }}</b></div>
              <div><span>Recibido (verificado)</span><b>S/ {{ o.recibido | number: '1.2-2' }}</b></div>
              @if (o.yaGestionado > 0.009) { <div><span>Ya gestionado antes</span><b>S/ {{ o.yaGestionado | number: '1.2-2' }}</b></div> }
              @if (o.acreditado > 0.009) { <div><span>Acreditado a estancias</span><b>S/ {{ o.acreditado | number: '1.2-2' }}</b></div> }
              <div><span>Pasa a saldo a favor</span><b>S/ {{ o.disponible | number: '1.2-2' }}</b></div>
            </div>
            @if (o.porVerificar > 0.009) {
              <p class="warn-line"><i class="pi pi-exclamation-triangle"></i> Hay S/ {{ o.porVerificar | number: '1.2-2' }} por verificar: verifícalos o anula el registro en «Conciliaciones y devoluciones» antes de continuar.</p>
            } @else if (o.disponible <= 0.009) {
              <p class="warn-line"><i class="pi pi-info-circle"></i> La reserva no tiene abono disponible: para quitarla usa «Cancelar reserva».</p>
            } @else {
              <p class="muted small"><i class="pi pi-info-circle"></i> La reserva se cierra y se liberan sus habitaciones. Se crea un anticipo a favor del cliente por S/ {{ o.disponible | number: '1.2-2' }}, aplicable a su próxima reserva. Los pagos originales y los documentos se conservan; no hay ingreso nuevo en caja.</p>
            }
          }
        }

        @if (politica(); as pol) {
          @if (!pol.permitido) {
            <div class="rp-exc" [class.block]="!pol.puedeAprobar">
              <b><i class="pi pi-shield"></i> La reprogramación no está habilitada en Políticas de reservas.</b>
              <span>{{ pol.puedeAprobar ? 'Se registrará como excepción aprobada por ti.' : 'Requiere un perfil con permiso de aprobación.' }}</span>
            </div>
          }
          <div class="rp-grid">
            <div class="fld"><label for="rp-mot">Motivo <span class="req">*</span></label><input id="rp-mot" pInputText [(ngModel)]="motivo" maxlength="500" /></div>
          </div>
          <label class="chk"><input type="checkbox" [(ngModel)]="aceptacion" /> El cliente aceptó la reprogramación@if (pol.requiereAceptacion) { <span class="req">*</span> }</label>
          @if (tieneTelefono()) {
            <p class="muted small"><i class="pi pi-whatsapp"></i> Al registrar, el sistema envía el aviso al cliente por WhatsApp (según WhatsApp › Mensajes y Políticas de reservas).</p>
          }
        }
      } @else {
        <div class="rp-done">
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
          <p-button [label]="modo() === 'CON_FECHA' ? 'Reprogramar' : 'Pasar a saldo a favor'" icon="pi pi-calendar" [loading]="saving()" [disabled]="!canSubmit()" (onClick)="submit()" />
        } @else {
          <p-button label="Cerrar" (onClick)="visible = false" />
        }
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .rp-modes { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 0.5rem; margin-bottom: 0.6rem; }
      .rp-modes button { display: flex; flex-direction: column; gap: 0.2rem; text-align: left; border: 1px solid var(--p-content-border-color, #cbd5e1); background: transparent; border-radius: 6px; padding: 0.55rem 0.7rem; cursor: pointer; font: inherit; color: inherit; }
      .rp-modes button span { font-size: 0.8rem; color: var(--p-text-muted-color, #64748b); }
      .rp-modes button.on { border-color: var(--p-primary-color, #2563eb); background: color-mix(in srgb, var(--p-primary-color, #2563eb) 10%, transparent); }
      .rp-modes button:focus-visible { outline: 2px solid var(--p-primary-color, #2563eb); outline-offset: 1px; }
      .rp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem 0.9rem; margin: 0.5rem 0; }
      .fld { display: flex; flex-direction: column; gap: 0.25rem; }
      .fld label { font-size: 0.8rem; font-weight: 600; }
      .req { color: #ef4444; }
      .chk { display: flex; gap: 0.45rem; align-items: flex-start; margin: 0.35rem 0; font-size: 0.9rem; }
      .rp-table-wrap { overflow-x: auto; margin: 0.4rem 0; }
      .rp-table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
      .rp-table th { text-align: left; font-size: 0.75rem; color: var(--p-text-muted-color, #64748b); padding: 0.3rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); }
      .rp-table td { padding: 0.35rem 0.3rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); }
      .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .rp-sum { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.4rem; margin: 0.5rem 0; }
      .rp-sum div { display: flex; flex-direction: column; padding: 0.45rem 0.6rem; border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 6px; }
      .rp-sum span { font-size: 0.72rem; color: var(--p-text-muted-color, #64748b); }
      .rp-sum b { font-variant-numeric: tabular-nums; }
      .rp-note { margin: 0.5rem 0; padding: 0.5rem 0.7rem; border-radius: 6px; border: 1px solid var(--p-primary-color, #2563eb); background: color-mix(in srgb, var(--p-primary-color, #2563eb) 6%, transparent); font-size: 0.88rem; }
      .rp-note p { margin: 0.2rem 0; }
      .rp-exc { margin: 0.6rem 0; padding: 0.6rem 0.75rem; border-radius: 6px; border: 1px solid #f59e0b; background: rgba(245, 158, 11, 0.08); font-size: 0.86rem; display: flex; flex-direction: column; gap: 0.3rem; }
      .rp-exc.block { border-color: #ef4444; background: rgba(239, 68, 68, 0.08); }
      .rp-done p { margin: 0.4rem 0; }
      .warn-line { color: #b45309; }
      .muted { color: var(--p-text-muted-color, #64748b); }
      .small { font-size: 0.82rem; }
    `,
  ],
})
export class ReservasReprogramarDialogComponent {
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);

  readonly done = output<void>();

  visible = false;
  readonly step = signal<'FORM' | 'DONE'>('FORM');
  readonly modo = signal<Modo>('CON_FECHA');
  readonly reserva = signal<Reserva | null>(null);
  readonly prop = signal<ReprogramacionPropuesta | null>(null);
  readonly propOpen = signal<ReprogramacionSinFechaPropuesta | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly errorMsg = signal<string | null>(null);
  readonly result = signal<ReprogramacionResultado | null>(null);
  /** FASE 2 · estado del aviso que el servidor encoló al reprogramar. */
  readonly notifyResult = signal<WaSendStatus | null>(null);
  readonly manualOpened = signal(false);

  entrada = '';
  salida = '';
  liberarNumeros = false;
  excedenteOk = false;
  motivo = '';
  aceptacion = false;

  readonly tieneTelefono = computed(() => !!this.reserva()?.contacto?.telefono);
  readonly tieneNumeros = computed(() => (this.reserva()?.habitaciones ?? []).some((h) => !!h.roomNumber && (h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA')));
  readonly politica = computed(() => (this.modo() === 'CON_FECHA' ? this.prop() : this.propOpen()));
  readonly doneMsg = computed(() => {
    const res = this.result();
    if (this.modo() === 'SIN_FECHA') return `Reserva cerrada y habitaciones liberadas. Saldo a favor ${res?.anticipo?.codigo ?? ''} por S/ ${(res?.anticipo?.importe ?? 0).toFixed(2)}, aplicable desde Reservas › Anticipos.`;
    const base = 'Reserva reprogramada. Los pagos se conservaron y se generó una nueva versión del documento.';
    return res?.anticipo ? `${base} El excedente de S/ ${res.anticipo.importe.toFixed(2)} quedó como saldo a favor ${res.anticipo.codigo ?? ''}.` : base;
  });

  canSubmit(): boolean {
    if (this.loading() || this.saving() || this.motivo.trim().length < 3) return false;
    const pol = this.politica();
    if (!pol) return false;
    if (!pol.permitido && !pol.puedeAprobar) return false;
    if (pol.requiereAceptacion && !this.aceptacion) return false;
    if (this.modo() === 'CON_FECHA') {
      const p = this.prop();
      if (!p || p.conflicto) return false;
      if (p.excedente > EPS && (p.porVerificar > EPS || !this.excedenteOk)) return false;
      return true;
    }
    const o = this.propOpen();
    return !!o && o.porVerificar <= EPS && o.disponible > EPS;
  }

  estadoPago(s: string): string {
    return ESTADO_PAGO_LABEL[s] ?? s;
  }

  open(r: Reserva): void {
    this.reserva.set(r);
    this.step.set('FORM');
    this.modo.set('CON_FECHA');
    this.result.set(null);
    this.notifyResult.set(null);
    this.entrada = toLocalInput(r.entradaAt);
    this.salida = toLocalInput(r.salidaAt);
    this.liberarNumeros = false;
    this.excedenteOk = false;
    this.motivo = '';
    this.aceptacion = false;
    this.manualOpened.set(false);
    this.prop.set(null);
    this.propOpen.set(null);
    this.errorMsg.set(null);
    this.visible = true;
    this.reload();
  }

  setModo(m: Modo): void {
    if (this.modo() === m) return;
    this.modo.set(m);
    this.reload();
  }

  reload(): void {
    const r = this.reserva();
    if (!r) return;
    this.errorMsg.set(null);
    if (this.modo() === 'SIN_FECHA') {
      this.loading.set(true);
      this.ops.rescheduleOpenPreview(r.id).subscribe({
        next: (res) => { this.propOpen.set(res.data ?? null); this.loading.set(false); },
        error: (e: HttpErrorResponse) => this.fail(e),
      });
      return;
    }
    if (!this.entrada || !this.salida) { this.prop.set(null); this.errorMsg.set('Elige la nueva entrada y salida.'); return; }
    const entradaAt = new Date(this.entrada).toISOString();
    const salidaAt = new Date(this.salida).toISOString();
    this.loading.set(true);
    this.excedenteOk = false;
    this.ops.reschedulePreview(r.id, { entradaAt, salidaAt, liberarNumeros: this.liberarNumeros }).subscribe({
      next: (res) => { this.prop.set(res.data ?? null); this.loading.set(false); },
      error: (e: HttpErrorResponse) => this.fail(e),
    });
  }

  private fail(e: HttpErrorResponse): void {
    this.loading.set(false);
    this.prop.set(null);
    this.propOpen.set(null);
    this.errorMsg.set(e.error?.error?.message ?? 'No se pudo calcular la reprogramación.');
  }

  submit(): void {
    const r = this.reserva();
    if (!r || !this.canSubmit()) return;
    this.saving.set(true);
    const motivo = this.motivo.trim();
    const req$ = this.modo() === 'CON_FECHA'
      ? this.ops.reschedule(r.id, {
          entradaAt: new Date(this.entrada).toISOString(), salidaAt: new Date(this.salida).toISOString(), liberarNumeros: this.liberarNumeros,
          motivo, aceptacionCliente: this.aceptacion, excedenteAAnticipo: this.excedenteOk,
        })
      : this.ops.rescheduleOpen(r.id, { motivo, aceptacionCliente: this.aceptacion });
    req$.subscribe({
      next: (res) => {
        this.saving.set(false);
        this.result.set(res.data ?? null);
        this.step.set('DONE');
        this.done.emit();
        // FASE 2 · el servidor ya encoló el aviso al reprogramar: solo se muestra su estado.
        this.notifyResult.set((res.data as (ReprogramacionResultado & { whatsapp?: WaSendStatus | null }) | undefined)?.whatsapp ?? null);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.messages.add({ severity: 'error', summary: 'No se reprogramó', detail: e.error?.error?.message ?? 'No se pudo registrar la reprogramación.', life: 9000 });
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
    const evento = this.modo() === 'CON_FECHA' ? 'REPROGRAMADA' : 'REPROGRAMADA_SIN_FECHA';
    this.ops.reservationNotify(r.id, { evento, rescheduleId: res.rescheduleId, modo: 'ENLACE_ABIERTO' }).subscribe({ error: () => undefined });
  }

  onHide(): void {
    this.prop.set(null);
    this.propOpen.set(null);
    this.errorMsg.set(null);
  }
}
