import { Component, OnInit, computed, inject, output, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TextareaModule } from 'primeng/textarea';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../../core/auth/auth.service';
import { OperationsApiService } from '../../services/operations-api.service';
import { GESTION_TIPO_LABEL, type ConciliacionBandeja, type ConciliacionItem, type DevolucionPendiente, type MedioDevolucion, type RegularizacionOpciones, type ResumenDineroReservas } from '../reservas.model';

/**
 * R1-B4 · Bandeja «Conciliaciones y devoluciones»: pagos de reserva y anticipos POR VERIFICAR o
 * VERIFICADOS SIN CAJA (conciliación manual, nunca al abrir turno) y, desde R2-A, las devoluciones
 * pendientes (sin egreso hasta que se realizan). Es el único componente de la bandeja: Caja enlaza aquí.
 */
@Component({
  selector: 'app-reservas-conciliacion',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, ButtonModule, CheckboxModule, DialogModule, InputTextModule, SelectModule, TextareaModule],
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
        @if ((data()?.resumen?.porConfirmarCaja?.n ?? 0) > 0) { <span class="muted small">+ {{ data()?.resumen?.porConfirmarCaja?.n }} por confirmar en caja (S/ {{ (data()?.resumen?.porConfirmarCaja?.total ?? 0) | number: '1.2-2' }})</span> }
      </div>
      <div class="cc-card dev">
        <span class="lbl">Devoluciones pendientes</span>
        <b>S/ {{ (data()?.resumen?.devolucionesPendientes?.total ?? 0) | number: '1.2-2' }}</b>
        <span class="muted small">{{ data()?.resumen?.devolucionesPendientes?.n ?? 0 }} · sin egreso de caja hasta realizarlas</span>
      </div>
      <div class="cc-card">
        <span class="lbl">Caja</span>
        @if (data()?.caja; as c) {
          @if (c.abierta) {
            <b>Caja {{ c.numero ?? '' }} abierta</b>
            <span class="muted small">{{ c.propia ? 'Es tu caja: puedes conciliar y devolver efectivo y virtuales.' : 'De ' + (c.responsable ?? 'otro usuario') + ': solo puedes conciliar o devolver por medios virtuales.' }}</span>
          } @else {
            <b>Sin caja abierta</b>
            <span class="muted small">Abre un turno de caja para conciliar o devolver.</span>
          }
        }
      </div>
      <p-button icon="pi pi-refresh" [text]="true" [rounded]="true" (onClick)="load()" title="Actualizar" />
    </div>

    @if (resumenMes(); as m) {
      <div class="cc-month">
        <span class="lbl">Este mes</span>
        <span>Adelantos de reservas <b>S/ {{ m.adelantosRecibidos.total | number: '1.2-2' }}</b></span>
        <span>Anticipos <b>S/ {{ m.anticiposRecibidos.total | number: '1.2-2' }}</b></span>
        <span>Devoluciones realizadas <b>S/ {{ m.devolucionesRealizadas.total | number: '1.2-2' }}</b></span>
        <span>Penalidades retenidas <b>S/ {{ m.penalidadesRetenidas.total | number: '1.2-2' }}</b></span>
      </div>
    }

    <p class="muted small cc-note"><i class="pi pi-info-circle"></i> La conciliación es manual. El pago conserva su fecha original; entra a la caja con la fecha en que se concilia (los reportes lo cuentan una sola vez). Los pagos virtuales no cambian el efectivo a entregar.</p>

    @if (loading()) {
      <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Cargando…</p>
    } @else if (!items().length && !devoluciones().length) {
      <div class="rv-empty"><i class="pi pi-check-circle"></i><p>No hay pagos pendientes de verificar o conciliar, ni devoluciones pendientes.</p></div>
    } @else {
      @if (devoluciones().length) {
        <h4 class="cc-title">Devoluciones pendientes <span class="muted small">({{ devoluciones().length }})</span></h4>
        <div class="cc-table-wrap">
          <table class="cc-table">
            <thead>
              <tr><th>Reserva</th><th>Cliente</th><th>Registrada</th><th>Motivo</th><th>Medio previsto</th><th class="num">Importe</th><th></th></tr>
            </thead>
            <tbody>
              @for (d of devoluciones(); track d.id) {
                <tr>
                  <td><a [routerLink]="['/operations/reservas', d.reservationId]" class="code">{{ d.codigo }}</a></td>
                  <td>{{ d.cliente }}</td>
                  <td>{{ d.fecha | date: 'dd/MM/yy HH:mm' }}<div class="muted small">hace {{ edad(d.antiguedadHoras) }}{{ d.registradoPor ? ' · ' + d.registradoPor : '' }}</div></td>
                  <td class="small">@if (d.tipo) { <div>{{ tipoLabel(d.tipo) }}</div> }<div class="muted">{{ d.motivo ?? '—' }}</div></td>
                  <td>{{ d.medioLabel }}</td>
                  <td class="num"><b>S/ {{ d.importe | number: '1.2-2' }}</b></td>
                  <td class="acts">
                    @if (canEdit) { <p-button label="Registrar devolución" icon="pi pi-reply" size="small" severity="warn" [loading]="busy() === d.id" [disabled]="!!busy() || !data()?.caja?.abierta" [title]="data()?.caja?.abierta ? '' : 'No hay caja abierta.'" (onClick)="openDev(d)" /> }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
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
                      @if (x.recibidoPor && x.recibidoPor !== x.registradoPor) { <div class="muted">Recibe: {{ x.recibidoPor }}</div> }
                      @if (x.rechazo) { <div class="warn-line"><i class="pi pi-exclamation-triangle"></i> {{ x.rechazo }}</div> }
                    </td>
                    <td class="acts">
                      @if (x.estado === 'POR_VERIFICAR') {
                        @if (canEdit) { <p-button label="Verificar" icon="pi pi-check" size="small" [loading]="busy() === x.id" [disabled]="!!busy()" (onClick)="verificar(x)" /> }
                        @if (canApprove) { <p-button label="Anular registro" icon="pi pi-ban" size="small" severity="danger" [text]="true" [disabled]="!!busy()" (onClick)="openVoid(x)" /> }
                      } @else if (x.estadoCaja === 'POR_CONFIRMAR_CAJA') {
                        <!-- FASE 2 · D1: el dueño de la caja confirma la recepción física desde su sesión (Caja). -->
                        <span class="chip warnc" title="El responsable de la caja debe confirmar la recepción del efectivo desde Finanzas › Cajas">Por confirmar en Caja {{ x.porConfirmar?.cajaNumero ?? '' }}{{ x.porConfirmar?.responsable ? ' · ' + x.porConfirmar?.responsable : '' }}</span>
                      } @else if (canEdit) {
                        <p-button label="Regularizar" icon="pi pi-wallet" size="small" severity="success" [loading]="busy() === x.id" [disabled]="!!busy()" (onClick)="openConciliar(x)" />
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

    <!-- FASE 2 · D2: regularizar un pago verificado sin caja (vincular / caja abierta / caja cerrada original) -->
    <p-dialog [(visible)]="concDialog" [modal]="true" [style]="{ width: '640px', maxWidth: '96vw' }" header="Regularizar con Caja">
      @if (concItem; as x) {
        <p><b>{{ x.codigo }}</b> · {{ x.cliente }} · <b>S/ {{ x.importe | number: '1.2-2' }}</b> ({{ x.medioLabel }}) · pagado el {{ x.fecha | date: 'dd/MM/yy HH:mm' }}</p>
        @if (!opts()) {
          <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Cargando opciones…</p>
        } @else {
          @let o = opts()!;
          <div class="cc-modes">
            <label class="cc-mode" [class.on]="concMode === 'VINCULO'"><input type="radio" name="ccMode" value="VINCULO" [(ngModel)]="concMode" [disabled]="!o.candidatos.length" />
              <span><b>Vincular a un movimiento existente</b><em>{{ o.candidatos.length ? o.candidatos.length + ' movimiento(s) compatible(s) en caja' : 'No hay movimientos compatibles (mismo importe y medio).' }}</em></span></label>
            <label class="cc-mode" [class.on]="concMode === 'ABIERTA'"><input type="radio" name="ccMode" value="ABIERTA" [(ngModel)]="concMode" [disabled]="!o.cajaAbierta" />
              <span><b>Registrar en la caja abierta</b><em>{{ o.cajaAbierta ? 'Caja ' + (o.cajaAbierta.numero ?? '') + (o.cajaAbierta.propia ? ' (tuya)' : ' de ' + (o.cajaAbierta.responsable ?? 'otro usuario')) + ' · con la fecha de hoy' : 'No hay caja abierta.' }}</em></span></label>
            <label class="cc-mode" [class.on]="concMode === 'CERRADA'"><input type="radio" name="ccMode" value="CERRADA" [(ngModel)]="concMode" [disabled]="!o.puedeAprobar || !o.cajasCerradas.length" />
              <span><b>Regularizar en la caja cerrada original</b><em>{{ o.puedeAprobar ? 'Requiere autorización y motivo; el arqueo original se conserva.' : 'Requiere permiso de aprobación.' }}</em></span></label>
          </div>

          @if (concMode === 'VINCULO') {
            <div class="cc-cands">
              @for (c of o.candidatos; track c.id) {
                <label class="cc-cand" [class.on]="concMovId === c.id"><input type="radio" name="ccCand" [value]="c.id" [(ngModel)]="concMovId" />
                  <span>{{ c.fecha | date: 'dd/MM/yy HH:mm' }} · Caja {{ c.cajaNumero ?? '—' }}{{ c.cajaEstado && c.cajaEstado !== 'OPEN' ? ' (cerrada)' : '' }}</span>
                  <span class="grow">{{ c.concepto }}@if (c.operacion) { <span class="muted"> · op. {{ c.operacion }}</span> }@if (c.registradoPor) { <span class="muted"> · {{ c.registradoPor }}</span> }</span>
                  <b>S/ {{ c.importe | number: '1.2-2' }}</b></label>
              }
            </div>
            <p class="muted small"><i class="pi pi-info-circle"></i> No se crea un movimiento nuevo: el pago queda enlazado al ingreso que ya está en caja (sin doble conteo).</p>
          }
          @if (concMode === 'ABIERTA' && o.cajaAbierta; as ca) {
            @if (x.efectivo && !ca.propia) {
              <p class="warn-line small"><i class="pi pi-exclamation-triangle"></i> La caja abierta es de <b>{{ ca.responsable ?? 'otro usuario' }}</b>: el efectivo quedará <b>por confirmar</b> hasta que confirme la recepción física desde su caja. Mientras tanto no suma al efectivo esperado.</p>
            } @else if (x.efectivo) {
              <div class="cc-check">
                <p-checkbox [(ngModel)]="confirmoEfectivo" [binary]="true" inputId="ccEf" />
                <label for="ccEf">Confirmo que recibo <b>S/ {{ x.importe | number: '1.2-2' }} en efectivo físico</b> en mi caja. Sumará al efectivo a entregar.</label>
              </div>
            } @else {
              <p class="muted small"><i class="pi pi-info-circle"></i> Pago virtual: no cambia el efectivo a entregar. Entra al cuadre virtual como ya verificado.</p>
            }
          }
          @if (concMode === 'CERRADA') {
            <div class="cc-fld"><label for="ccCaja">Caja original</label>
              <p-select inputId="ccCaja" [options]="cajasCerradasOpts()" optionLabel="label" optionValue="value" [(ngModel)]="concCajaId" styleClass="w-full" />
            </div>
            <p class="muted small"><i class="pi pi-info-circle"></i> El movimiento se registra dentro del horario de esa caja, la caja queda marcada como AJUSTADA con la intervención y el motivo; el conteo físico (arqueo) original no se modifica.</p>
          }
          @if (concMode === 'VINCULO' || concMode === 'CERRADA') {
            <label class="small" for="ccRegMot">Motivo (obligatorio)</label>
            <textarea pTextarea id="ccRegMot" [(ngModel)]="concMotivo" rows="2" class="w-full" maxlength="300"></textarea>
          }
        }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="concDialog = false" />
        <p-button label="Regularizar" icon="pi pi-check" [loading]="!!busy()" [disabled]="!concValida()" (onClick)="conciliar()" />
      </ng-template>
    </p-dialog>

    <!-- Registrar devolución (egreso real de caja) -->
    <p-dialog [(visible)]="devDialog" [modal]="true" [style]="{ width: '540px' }" header="Registrar devolución">
      @if (devItem; as d) {
        <p><b>{{ d.codigo }}</b> · {{ d.cliente }} · <b>S/ {{ d.importe | number: '1.2-2' }}</b></p>
        <p class="muted small">Se registrará un egreso en la Caja {{ data()?.caja?.numero ?? '' }} con la fecha de hoy. Solo regístrala cuando el dinero ya se entregó al cliente.</p>
        <div class="cc-grid">
          <div class="cc-fld"><label for="ccMed">Medio</label><p-select inputId="ccMed" [options]="medios" optionLabel="label" optionValue="value" [(ngModel)]="devMedio" styleClass="w-full" /></div>
          @if (devMedio !== 'CASH') { <div class="cc-fld"><label for="ccOp">N° de operación (obligatorio)</label><input pInputText id="ccOp" [(ngModel)]="devOperacion" maxlength="100" /></div> }
        </div>
        @if (devMedio === 'CASH') {
          @if (!data()?.caja?.propia) { <p class="warn-line small"><i class="pi pi-exclamation-triangle"></i> El efectivo solo sale de la caja de quien la tiene abierta ({{ data()?.caja?.responsable ?? 'otro usuario' }}).</p> }
          <div class="cc-check">
            <p-checkbox [(ngModel)]="devConfirmo" [binary]="true" inputId="ccDevEf" />
            <label for="ccDevEf">Confirmo que entrego <b>S/ {{ d.importe | number: '1.2-2' }} en efectivo</b> de mi caja al cliente. Se descuenta del efectivo a entregar.</label>
          </div>
        } @else {
          <p class="muted small"><i class="pi pi-info-circle"></i> Devolución virtual: queda como egreso de la caja pero no cambia el efectivo a entregar.</p>
        }
        <label class="small" for="ccDevNota">Observación</label>
        <input pInputText id="ccDevNota" [(ngModel)]="devNota" maxlength="500" class="w-full" />
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="devDialog = false" />
        <p-button label="Registrar devolución" icon="pi pi-check" [loading]="!!busy()" [disabled]="!devValida()" (onClick)="devolver()" />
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
      .cc-card.dev { border-left: 3px solid #a855f7; }
      .cc-month { display: flex; flex-wrap: wrap; gap: 0.4rem 1.1rem; align-items: baseline; padding: 0.5rem 0.9rem; margin: 0.25rem 0; border: 1px dashed var(--p-content-border-color, #334155); border-radius: 8px; font-size: 0.85rem; }
      .cc-month .lbl { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--p-text-muted-color, #94a3b8); }
      .cc-month b { font-variant-numeric: tabular-nums; }
      .cc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.5rem 0.8rem; margin: 0.5rem 0; }
      .cc-fld { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; }
      .warn-line { color: #b45309; }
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
      .chip.warnc { color: #b45309; opacity: 1; white-space: normal; display: inline-block; max-width: 16rem; text-align: left; }
      .cc-modes { display: flex; flex-direction: column; gap: 0.4rem; margin: 0.5rem 0 0.75rem; }
      .cc-mode { display: flex; gap: 0.55rem; align-items: flex-start; padding: 0.5rem 0.65rem; border: 1px solid var(--p-content-border-color, #334155); border-radius: 8px; cursor: pointer; }
      .cc-mode.on { border-color: #22c55e; }
      .cc-mode span { display: flex; flex-direction: column; gap: 0.1rem; }
      .cc-mode em { font-style: normal; font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); }
      .cc-cands { display: flex; flex-direction: column; gap: 0.3rem; max-height: 14rem; overflow-y: auto; margin-bottom: 0.4rem; }
      .cc-cand { display: flex; gap: 0.5rem; align-items: center; font-size: 0.82rem; padding: 0.35rem 0.5rem; border: 1px solid var(--p-content-border-color, #334155); border-radius: 6px; cursor: pointer; }
      .cc-cand.on { border-color: #22c55e; }
      .cc-cand .grow { flex: 1; }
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
    { key: 'pc', title: 'Efectivo por confirmar en caja', rows: this.items().filter((x) => x.estado === 'VERIFICADO' && x.estadoCaja === 'POR_CONFIRMAR_CAJA') },
    { key: 'sc', title: 'Verificados sin caja', rows: this.items().filter((x) => x.estado === 'VERIFICADO' && x.estadoCaja !== 'POR_CONFIRMAR_CAJA') },
  ]);

  concDialog = false;
  concItem: ConciliacionItem | null = null;
  confirmoEfectivo = false;
  // FASE 2 · D2: opciones de regularización del pago seleccionado.
  readonly opts = signal<RegularizacionOpciones | null>(null);
  concMode: 'VINCULO' | 'ABIERTA' | 'CERRADA' = 'ABIERTA';
  concMovId: string | null = null;
  concCajaId: string | null = null;
  concMotivo = '';
  readonly cajasCerradasOpts = computed(() => (this.opts()?.cajasCerradas ?? []).map((c) => ({
    value: c.id,
    label: `Caja ${c.numero ?? '—'} · ${new Date(c.abiertaAt).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })}${c.cerradaAt ? ' → ' + new Date(c.cerradaAt).toLocaleString('es-PE', { timeStyle: 'short' }) : ''}${c.responsable ? ' · ' + c.responsable : ''}${c.sugerida ? ' (sugerida)' : ''}`,
  })));
  voidDialog = false;
  voidItem: ConciliacionItem | null = null;
  voidMotivo = '';

  // R2-A · devoluciones pendientes
  readonly devoluciones = computed<DevolucionPendiente[]>(() => this.data()?.devoluciones ?? []);
  readonly resumenMes = signal<ResumenDineroReservas | null>(null);
  readonly medios: { label: string; value: MedioDevolucion }[] = [
    { label: 'Efectivo', value: 'CASH' }, { label: 'Yape', value: 'YAPE' }, { label: 'Plin', value: 'PLIN' },
    { label: 'Transferencia', value: 'TRANSFER' }, { label: 'Tarjeta', value: 'CARD' }, { label: 'Otros', value: 'OTHER' },
  ];
  devDialog = false;
  devItem: DevolucionPendiente | null = null;
  devMedio: MedioDevolucion = 'CASH';
  devOperacion = '';
  devNota = '';
  devConfirmo = false;

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(!this.data());
    this.ops.reconciliationList().subscribe({
      next: (res) => { this.data.set(res.data ?? null); this.loading.set(false); },
      error: () => { this.loading.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar la bandeja.' }); },
    });
    this.ops.reservationsMoneySummary().subscribe({ next: (res) => this.resumenMes.set(res.data ?? null), error: () => this.resumenMes.set(null) });
  }

  tipoLabel(t: DevolucionPendiente['tipo']): string {
    return t ? GESTION_TIPO_LABEL[t] : '';
  }

  openDev(d: DevolucionPendiente): void {
    this.devItem = d;
    const m = d.medio as MedioDevolucion;
    this.devMedio = this.medios.some((x) => x.value === m) ? m : 'CASH';
    this.devOperacion = '';
    this.devNota = '';
    this.devConfirmo = false;
    this.devDialog = true;
  }
  devValida(): boolean {
    if (!this.devItem || this.busy()) return false;
    if (this.devMedio === 'CASH') return this.devConfirmo && !!this.data()?.caja?.propia;
    return !!this.devOperacion.trim();
  }
  devolver(): void {
    const d = this.devItem;
    if (!d) return;
    this.busy.set(d.id);
    this.ops.refundExecute(d.id, { medio: this.devMedio, operacion: this.devOperacion.trim() || null, nota: this.devNota.trim() || null, confirmoEfectivo: this.devMedio === 'CASH' ? this.devConfirmo : undefined }).subscribe({
      next: () => { this.devDialog = false; this.done('Devolución registrada', `${d.codigo}: S/ ${d.importe.toFixed(2)} devueltos (egreso de caja).`); },
      error: (e: HttpErrorResponse) => { this.devDialog = false; this.fail(e); },
    });
  }

  edad(h: number): string {
    if (h < 1) return 'menos de 1 h';
    if (h < 48) return `${h} h`;
    return `${Math.floor(h / 24)} días`;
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
    this.concMovId = null;
    this.concCajaId = null;
    this.concMotivo = '';
    this.opts.set(null);
    this.concMode = 'ABIERTA';
    this.concDialog = true;
    this.ops.reconciliationOptions(x.source, x.id).subscribe({
      next: (res) => {
        const o = res.data ?? null;
        this.opts.set(o);
        if (!o) return;
        // Preferencia: vincular si hay un ingreso compatible; si no, la caja abierta; si no, la cerrada original.
        this.concMode = o.candidatos.length ? 'VINCULO' : o.cajaAbierta ? 'ABIERTA' : o.puedeAprobar && o.cajasCerradas.length ? 'CERRADA' : 'ABIERTA';
        if (o.candidatos.length === 1) this.concMovId = o.candidatos[0].id;
        this.concCajaId = o.cajasCerradas.find((c) => c.sugerida)?.id ?? o.cajasCerradas[0]?.id ?? null;
      },
      error: (e: HttpErrorResponse) => { this.concDialog = false; this.fail(e); },
    });
  }
  concValida(): boolean {
    const x = this.concItem;
    const o = this.opts();
    if (!x || !o || this.busy()) return false;
    const motivoOk = this.concMotivo.trim().length >= 5;
    if (this.concMode === 'VINCULO') return !!this.concMovId && motivoOk;
    if (this.concMode === 'CERRADA') return o.puedeAprobar && !!this.concCajaId && motivoOk;
    if (!o.cajaAbierta) return false;
    return !x.efectivo || !o.cajaAbierta.propia || this.confirmoEfectivo;
  }
  conciliar(): void {
    const x = this.concItem;
    if (!x || !this.concValida()) return;
    this.busy.set(x.id);
    const motivo = this.concMotivo.trim();
    const err = (e: HttpErrorResponse) => { this.concDialog = false; this.fail(e); };
    if (this.concMode === 'VINCULO') {
      this.ops.reconciliationLink(x.source, x.id, this.concMovId!, motivo).subscribe({
        next: () => { this.concDialog = false; this.done('Pago vinculado', `${x.codigo}: S/ ${x.importe.toFixed(2)} quedó enlazado al movimiento existente de caja.`); },
        error: err,
      });
    } else if (this.concMode === 'CERRADA') {
      this.ops.reconciliationRegularizeClosed(x.source, x.id, this.concCajaId!, motivo).subscribe({
        next: (r) => { this.concDialog = false; this.done('Pago regularizado', `${x.codigo}: registrado en la Caja ${r.data?.cajaNumero ?? ''} (cerrada) con autorización y motivo.`); },
        error: err,
      });
    } else {
      this.ops.reconciliationConciliateOpen(x.source, x.id, this.confirmoEfectivo).subscribe({
        next: (r) => {
          this.concDialog = false;
          if (r.data?.porConfirmar) this.done('Pendiente de confirmación', `${x.codigo}: S/ ${x.importe.toFixed(2)} quedó por confirmar en la Caja ${r.data.cajaNumero ?? ''} (${r.data.responsable ?? 'responsable'}).`);
          else this.done('Pago conciliado', `${x.codigo}: S/ ${x.importe.toFixed(2)} ingresó a la caja.`);
        },
        error: err,
      });
    }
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
