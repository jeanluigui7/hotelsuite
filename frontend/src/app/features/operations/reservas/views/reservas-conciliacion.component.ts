import { Component, OnInit, computed, inject, output, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { DialogModule } from 'primeng/dialog';
import { TextareaModule } from 'primeng/textarea';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../../core/auth/auth.service';
import { OperationsApiService } from '../../services/operations-api.service';
import type { ConciliacionBandeja, ConciliacionItem } from '../reservas.model';

/**
 * R1-B4 · Bandeja «Por conciliar»: pagos de reserva y anticipos POR VERIFICAR o VERIFICADOS SIN CAJA.
 * Conciliación manual (nunca al abrir turno). Es el único componente de la bandeja: Caja enlaza aquí
 * (Reservas › Por conciliar), no la duplica.
 */
@Component({
  selector: 'app-reservas-conciliacion',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, ButtonModule, CheckboxModule, DialogModule, TextareaModule],
  template: `
    <div class="cc-head">
      <div class="cc-card warn">
        <span class="lbl">Por verificar</span>
        <b>S/ {{ (data()?.resumen?.porVerificar?.total ?? 0) | number: '1.2-2' }}</b>
        <span class="muted small">{{ data()?.resumen?.porVerificar?.n ?? 0 }} pago(s) · no cuentan para el adelanto mínimo</span>
      </div>
      <div class="cc-card info">
        <span class="lbl">Verificados sin caja</span>
        <b>S/ {{ (data()?.resumen?.sinCaja?.total ?? 0) | number: '1.2-2' }}</b>
        <span class="muted small">Efectivo S/ {{ (data()?.resumen?.sinCaja?.efectivo ?? 0) | number: '1.2-2' }} · Virtual S/ {{ (data()?.resumen?.sinCaja?.virtual ?? 0) | number: '1.2-2' }}</span>
      </div>
      <div class="cc-card">
        <span class="lbl">Caja</span>
        @if (data()?.caja; as c) {
          @if (c.abierta) {
            <b>Caja {{ c.numero ?? '' }} abierta</b>
            <span class="muted small">{{ c.propia ? 'Es tu caja: puedes conciliar efectivo y virtuales.' : 'De ' + (c.responsable ?? 'otro usuario') + ': solo puedes conciliar pagos virtuales.' }}</span>
          } @else {
            <b>Sin caja abierta</b>
            <span class="muted small">Abre un turno de caja para conciliar.</span>
          }
        }
      </div>
      <p-button icon="pi pi-refresh" [text]="true" [rounded]="true" (onClick)="load()" title="Actualizar" />
    </div>

    <p class="muted small cc-note"><i class="pi pi-info-circle"></i> La conciliación es manual. El pago conserva su fecha original; entra a la caja con la fecha en que se concilia (los reportes lo cuentan una sola vez). Los pagos virtuales no cambian el efectivo a entregar.</p>

    @if (loading()) {
      <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Cargando…</p>
    } @else if (!items().length) {
      <div class="rv-empty"><i class="pi pi-check-circle"></i><p>No hay pagos pendientes de verificar ni de conciliar.</p></div>
    } @else {
      @for (grp of grupos(); track grp.key) {
        @if (grp.rows.length) {
          <h4 class="cc-title">{{ grp.title }} <span class="muted small">({{ grp.rows.length }})</span></h4>
          <div class="cc-table-wrap">
            <table class="cc-table">
              <thead>
                <tr><th>Origen</th><th>Cliente</th><th>Fecha del pago</th><th>Medio</th><th class="num">Importe</th><th>Registro</th><th></th></tr>
              </thead>
              <tbody>
                @for (x of grp.rows; track x.source + x.id) {
                  <tr>
                    <td>
                      @if (x.source === 'RESERVA') { <a [routerLink]="['/operations/reservas', x.parentId]" class="code">{{ x.codigo }}</a> }
                      @else { <span class="code">{{ x.codigo }}</span> <span class="chip">ANTICIPO</span> }
                    </td>
                    <td>{{ x.cliente }}</td>
                    <td>{{ x.fecha | date: 'dd/MM/yy HH:mm' }}<div class="muted small">hace {{ edad(x.antiguedadHoras) }}</div></td>
                    <td>{{ x.medioLabel }}@if (x.operacion) { <div class="muted small">op. {{ x.operacion }}</div> }</td>
                    <td class="num"><b>S/ {{ x.importe | number: '1.2-2' }}</b></td>
                    <td class="small">
                      @if (x.registradoPor) { <div>Registró: {{ x.registradoPor }}</div> }
                      @if (x.estado === 'VERIFICADO' && x.verificadoAt) { <div class="muted">Verificó: {{ x.verificadoPor ?? '—' }} · {{ x.verificadoAt | date: 'dd/MM HH:mm' }}</div> }
                    </td>
                    <td class="acts">
                      @if (x.estado === 'POR_VERIFICAR') {
                        @if (canEdit) { <p-button label="Verificar" icon="pi pi-check" size="small" [loading]="busy() === x.id" [disabled]="!!busy()" (onClick)="verificar(x)" /> }
                        @if (canApprove) { <p-button label="Anular registro" icon="pi pi-ban" size="small" severity="danger" [text]="true" [disabled]="!!busy()" (onClick)="openVoid(x)" /> }
                      } @else if (canEdit) {
                        <p-button label="Conciliar" icon="pi pi-wallet" size="small" severity="success" [loading]="busy() === x.id" [disabled]="!!busy() || !puedeConciliar(x)" [title]="motivoNoConciliar(x)" (onClick)="openConciliar(x)" />
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
    }

    <!-- Conciliar -->
    <p-dialog [(visible)]="concDialog" [modal]="true" [style]="{ width: '520px' }" header="Conciliar con Caja">
      @if (concItem; as x) {
        <p><b>{{ x.codigo }}</b> · {{ x.cliente }} · <b>S/ {{ x.importe | number: '1.2-2' }}</b> ({{ x.medioLabel }})</p>
        <p class="muted small">Se registrará un ingreso en la Caja {{ data()?.caja?.numero ?? '' }} con la fecha de hoy. El pago conserva su fecha original ({{ x.fecha | date: 'dd/MM/yy HH:mm' }}).</p>
        @if (x.efectivo) {
          <div class="cc-check">
            <p-checkbox [(ngModel)]="confirmoEfectivo" [binary]="true" inputId="ccEf" />
            <label for="ccEf">Confirmo que recibo <b>S/ {{ x.importe | number: '1.2-2' }} en efectivo físico</b> en mi caja. Sumará al efectivo a entregar.</label>
          </div>
        } @else {
          <p class="muted small"><i class="pi pi-info-circle"></i> Pago virtual: no cambia el efectivo a entregar. Entra al cuadre virtual como ya verificado.</p>
        }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="concDialog = false" />
        <p-button label="Conciliar" icon="pi pi-check" [loading]="!!busy()" [disabled]="!!concItem?.efectivo && !confirmoEfectivo" (onClick)="conciliar()" />
      </ng-template>
    </p-dialog>

    <!-- Anular registro -->
    <p-dialog [(visible)]="voidDialog" [modal]="true" [style]="{ width: '520px' }" header="Anular registro de pago">
      @if (voidItem; as x) {
        <p><b>{{ x.codigo }}</b> · {{ x.cliente }} · <b>S/ {{ x.importe | number: '1.2-2' }}</b> ({{ x.medioLabel }}@if (x.operacion) { · op. {{ x.operacion }} })</p>
        <p class="muted small"><i class="pi pi-exclamation-triangle"></i> Úsalo solo si el dinero <b>no llegó</b> o el registro es incorrecto. No es una devolución: el dinero recibido no se anula. El registro se conserva tachado con el motivo y tu usuario.</p>
        <label class="small" for="ccMot">Motivo (obligatorio)</label>
        <textarea pTextarea id="ccMot" [(ngModel)]="voidMotivo" rows="3" class="w-full"></textarea>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="voidDialog = false" />
        <p-button label="Anular registro" icon="pi pi-ban" severity="danger" [loading]="!!busy()" [disabled]="voidMotivo.trim().length < 5" (onClick)="anular()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .cc-head { display: flex; gap: 0.75rem; flex-wrap: wrap; align-items: stretch; margin-bottom: 0.5rem; }
      .cc-card { flex: 1 1 200px; display: flex; flex-direction: column; gap: 0.2rem; padding: 0.7rem 0.9rem; border: 1px solid var(--p-content-border-color, #334155); border-radius: 8px; }
      .cc-card.warn { border-left: 3px solid #f59e0b; }
      .cc-card.info { border-left: 3px solid #38bdf8; }
      .cc-card .lbl { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--p-text-muted-color, #94a3b8); }
      .cc-card b { font-size: 1.1rem; font-variant-numeric: tabular-nums; }
      .cc-note { margin: 0.25rem 0 0.75rem; }
      .cc-title { margin: 1rem 0 0.4rem; }
      .cc-table-wrap { overflow-x: auto; }
      .cc-table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
      .cc-table th { text-align: left; font-weight: 600; font-size: 0.75rem; color: var(--p-text-muted-color, #94a3b8); padding: 0.4rem; border-bottom: 1px solid var(--p-content-border-color, #334155); }
      .cc-table td { padding: 0.45rem 0.4rem; border-bottom: 1px solid var(--p-content-border-color, #334155); vertical-align: top; }
      .cc-table .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .cc-table .acts { white-space: nowrap; text-align: right; }
      .cc-table .code { font-weight: 600; }
      .chip { font-size: 0.65rem; padding: 0.05rem 0.35rem; border-radius: 4px; border: 1px solid currentColor; opacity: 0.8; margin-left: 0.25rem; }
      .cc-check { display: flex; gap: 0.5rem; align-items: flex-start; margin-top: 0.5rem; }
      .w-full { width: 100%; }
    `,
  ],
  styleUrls: ['../reservas.styles.scss'],
})
export class ReservasConciliacionComponent implements OnInit {
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);
  private readonly auth = inject(AuthService);

  /** Avisa al contenedor que cambió la bandeja (para refrescar contadores y reservas). */
  readonly changed = output<void>();

  readonly canEdit = this.auth.can('operations', 'edit');
  readonly canApprove = this.auth.can('operations', 'approve');

  readonly data = signal<ConciliacionBandeja | null>(null);
  readonly loading = signal(false);
  readonly busy = signal<string | null>(null);
  readonly items = computed(() => this.data()?.items ?? []);
  readonly grupos = computed(() => [
    { key: 'pv', title: 'Por verificar', rows: this.items().filter((x) => x.estado === 'POR_VERIFICAR') },
    { key: 'sc', title: 'Verificados sin caja', rows: this.items().filter((x) => x.estado === 'VERIFICADO') },
  ]);

  concDialog = false;
  concItem: ConciliacionItem | null = null;
  confirmoEfectivo = false;
  voidDialog = false;
  voidItem: ConciliacionItem | null = null;
  voidMotivo = '';

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(!this.data());
    this.ops.reconciliationList().subscribe({
      next: (res) => { this.data.set(res.data ?? null); this.loading.set(false); },
      error: () => { this.loading.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar la bandeja.' }); },
    });
  }

  edad(h: number): string {
    if (h < 1) return 'menos de 1 h';
    if (h < 48) return `${h} h`;
    return `${Math.floor(h / 24)} días`;
  }

  puedeConciliar(x: ConciliacionItem): boolean {
    const c = this.data()?.caja;
    if (!c?.abierta) return false;
    return !x.efectivo || c.propia;
  }
  motivoNoConciliar(x: ConciliacionItem): string {
    const c = this.data()?.caja;
    if (!c?.abierta) return 'No hay caja abierta.';
    if (x.efectivo && !c.propia) return `El efectivo se concilia en la caja de quien recibe el dinero físico (${c.responsable ?? 'otro usuario'}).`;
    return '';
  }

  private done(summary: string, detail: string): void {
    this.busy.set(null);
    this.messages.add({ severity: 'success', summary, detail });
    this.load();
    this.changed.emit();
  }
  private fail(e: HttpErrorResponse): void {
    this.busy.set(null);
    this.messages.add({ severity: 'error', summary: 'No se pudo completar', detail: e.error?.error?.message ?? 'Error inesperado.', life: 7000 });
    this.load();
  }

  verificar(x: ConciliacionItem): void {
    this.busy.set(x.id);
    this.ops.reconciliationVerify(x.source, x.id).subscribe({
      next: () => this.done('Pago verificado', `${x.codigo}: S/ ${x.importe.toFixed(2)} ya cuenta como pagado. Queda pendiente de conciliar con Caja.`),
      error: (e: HttpErrorResponse) => this.fail(e),
    });
  }

  openConciliar(x: ConciliacionItem): void {
    this.concItem = x;
    this.confirmoEfectivo = false;
    this.concDialog = true;
  }
  conciliar(): void {
    const x = this.concItem;
    if (!x) return;
    this.busy.set(x.id);
    this.ops.reconciliationConciliate(x.source, x.id, this.confirmoEfectivo).subscribe({
      next: () => { this.concDialog = false; this.done('Pago conciliado', `${x.codigo}: S/ ${x.importe.toFixed(2)} ingresó a la caja.`); },
      error: (e: HttpErrorResponse) => { this.concDialog = false; this.fail(e); },
    });
  }

  openVoid(x: ConciliacionItem): void {
    this.voidItem = x;
    this.voidMotivo = '';
    this.voidDialog = true;
  }
  anular(): void {
    const x = this.voidItem;
    if (!x) return;
    this.busy.set(x.id);
    this.ops.reconciliationVoid(x.source, x.id, this.voidMotivo.trim()).subscribe({
      next: () => { this.voidDialog = false; this.done('Registro anulado', `${x.codigo}: el registro de S/ ${x.importe.toFixed(2)} quedó anulado con su motivo.`); },
      error: (e: HttpErrorResponse) => { this.voidDialog = false; this.fail(e); },
    });
  }
}
