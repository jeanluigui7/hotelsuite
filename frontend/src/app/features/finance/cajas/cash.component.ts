import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { FinanceApiService } from '../services/finance-api.service';
import type { CashCurrent, CashDetail, CashDetailMovement, CashSessionRow } from '../services/finance.models';
import { buildCuadreTicket, buildBlindTicket, shiftOf } from '../services/cuadre-ticket';
import { MovementDialogComponent } from './movement-dialog.component';
import { PendingReceiptsComponent } from './pending-receipts.component';
import { RouterLink } from '@angular/router';

/** FASE 2 · categorías de movimientos de reservas/anticipos/devoluciones (se gestionan desde la reserva). */
const RESERVATION_CATEGORIES = ['RESERVA', 'ANTICIPO', 'DEVOLUCION'];

/** Denominaciones de soles (billetes y monedas) para el conteo de cierre. */
const DENOMS = [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05];

interface ReconItem { id: string; at: string; type: string; amount: number; affectsCash: boolean; quantity: number | null; note: string | null; by: string | null; approvedBy: string | null; }
interface ReconSummary { expected: number | null; declared: number | null; originalDifference: number; pendingDifference: number; reconciliations: ReconItem[]; }

const METHOD_LABEL: Record<string, string> = {
  CASH: 'Efectivo',
  CARD: 'Tarjeta',
  TRANSFER: 'Transferencia',
  YAPE: 'Yape',
  PLIN: 'Plin',
  OTHER: 'Otros',
  WALLET: 'Yape/Plin (hasta ago-2026)',
  MIXTO: 'Mixto',
  PENDIENTE: 'Pendiente',
};
const TYPE_LABEL: Record<string, string> = {
  HOSPEDAJE: 'Hospedaje',
  RENOVACION: 'Pago Renovación',
  PRODUCTO: 'Venta Producto',
  SERVICIO: 'Servicio',
  INGRESO: 'Ingreso',
  EGRESO: 'Egreso',
  RESERVA: 'Reserva',
};
// Colores de badge por tipo: [fondo, texto]
const TYPE_COLOR: Record<string, [string, string]> = {
  HOSPEDAJE: ['rgba(59,130,246,0.18)', '#60a5fa'],
  RENOVACION: ['rgba(245,158,11,0.2)', '#f59e0b'],
  PRODUCTO: ['rgba(245,158,11,0.2)', '#fbbf24'],
  SERVICIO: ['rgba(20,184,166,0.2)', '#2dd4bf'],
  INGRESO: ['rgba(16,185,129,0.18)', '#34d399'],
  EGRESO: ['rgba(248,113,113,0.18)', '#f87171'],
  RESERVA: ['rgba(139,92,246,0.18)', '#a78bfa'],
};

@Component({
  selector: 'app-cash',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, InputNumberModule, InputTextModule, SelectModule, TagModule, MovementDialogComponent, RouterLink, PendingReceiptsComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <h1>Cajas</h1>
        <div class="actions">
          @if (canSeeRecon) {
            <!-- R1-B4/R2-A · acceso a la bandeja única de Reservas › Conciliaciones y devoluciones (no se duplica aquí). -->
            <a class="btn rec" [routerLink]="['/operations/reservas']" [queryParams]="{ vista: 'conciliacion' }" title="Pagos de reservas y anticipos por verificar o sin caja, y devoluciones pendientes"><i class="pi pi-check-square"></i> CONCILIACIONES @if (reconPending() > 0) { <span class="rec-n">{{ reconPending() }}</span> }</a>
          }
          @if (openSession()) {
            <button class="btn in" (click)="openMovement('IN')"><i class="pi pi-plus-circle"></i> INGRESOS</button>
            <button class="btn out" (click)="openMovement('OUT')"><i class="pi pi-minus-circle"></i> EGRESOS</button>
          }
          <button class="btn new" (click)="openOpenDialog()" [disabled]="!!openSession()"><i class="pi pi-plus"></i> Abrir Caja</button>
        </div>
      </header>

      <!-- FASE 2 · efectivo de reservas/anticipos registrado por otro usuario: lo confirma el responsable de la caja. -->
      @if (openSession()) { <app-pending-receipts (changed)="refreshAll()" /> }

      <!-- Banner de ajustes del turno abierto -->
      <div class="ajustes">
        <div>
          <div class="a-tit">──── AJUSTES ────</div>
          <div class="a-sub">{{ (adjIn() + adjOut()) > 0 ? 'Ajustes del turno abierto' : 'Sin ajustes operativos' }}</div>
        </div>
        <div class="a-tot">
          <div class="a-big">TOTAL AJUSTES : S/ {{ (adjIn() - adjOut()) | number: '1.2-2' }}</div>
          <div class="a-det"><span class="pos">Ingresos: S/ {{ adjIn() | number: '1.2-2' }}</span> &nbsp; <span class="neg">Egresos: S/ {{ adjOut() | number: '1.2-2' }}</span></div>
        </div>
      </div>

      <div class="toolbar">
        <p-select [options]="stateOptions" optionLabel="label" optionValue="value" [(ngModel)]="statusFilter" (onChange)="reload()" styleClass="flt" />
        <span class="count">Mostrando {{ total() }} caja(s)</span>
      </div>

      <div class="tbl-wrap">
        <table class="tbl">
          <thead>
            <tr><th>ID</th><th>DÍA / TURNO</th><th>APERTURA</th><th>CIERRE</th><th class="r">RECAUDACIÓN</th><th class="r">ENTREGA EFECTIVO</th><th class="c">CUADRE</th><th class="c">ESTADO</th><th class="c">AUDITORÍA</th><th class="ac">ACCIONES</th></tr>
          </thead>
          <tbody>
            @for (s of rows(); track s.id) {
              <tr>
                <td class="id">{{ s.number ?? '—' }}</td>
                <td><div class="dt">{{ diaLabel(s.openedAt) }}</div><div class="turno">{{ turnoLabel(s.openedAt) }}</div><div class="usr"><i class="pi pi-user"></i> {{ s.openedByName }}</div></td>
                <td>{{ hora(s.openedAt) }}</td>
                <td>{{ s.closedAt ? hora(s.closedAt) : '—' }}</td>
                <td class="r">{{ s.recaudacion != null ? ('S/ ' + (s.recaudacion | number: '1.2-2')) : '—' }}</td>
                <td class="r">{{ s.closingAmount != null ? ('S/ ' + (s.closingAmount | number: '1.2-2')) : '—' }}</td>
                <td class="c cuadre-cell">
                  @if (!canSeeCuadre()) { <span class="muted" title="Cierre ciego: el cuadre lo audita administración"><i class="pi pi-lock"></i></span> }
                  @else if (s.status === 'OPEN') { <span class="muted">—</span> }
                  @else {
                    <div class="cline"><span class="cl-lbl">Efectivo:</span>
                      @if (s.difference == null) { <span class="muted">—</span> }
                      @else if (s.difference > 0) { <b class="sob">+S/ {{ s.difference | number: '1.2-2' }}</b> }
                      @else if (s.difference < 0) { <b class="fal">-S/ {{ -s.difference | number: '1.2-2' }}</b> }
                      @else { <b class="ok">OK</b> }
                    </div>
                    <div class="cline"><span class="cl-lbl">Virtuales:</span>
                      @if ((s.virtualPending ?? 0) > 0.001) { <b class="fal">-S/ {{ s.virtualPending | number: '1.2-2' }}</b> }
                      @else { <b class="ok">OK</b> }
                    </div>
                  }
                </td>
                <td class="c"><span class="pill" [class.open]="s.status === 'OPEN'" [class.closed]="s.status === 'CLOSED'" [class.adjusted]="s.status === 'AJUSTADA'"><i class="pi" [class.pi-lock-open]="s.status==='OPEN'" [class.pi-lock]="s.status==='CLOSED'" [class.pi-pencil]="s.status==='AJUSTADA'"></i> {{ s.status === 'OPEN' ? 'Abierta' : (s.status === 'AJUSTADA' ? 'Ajustada' : 'Cerrada') }}</span></td>
                <td class="c">
                  @if (s.status === 'OPEN') { <span class="muted">—</span> }
                  @else { <span class="apill {{ auditClass(s.auditStatus) }}">{{ auditLabel(s.auditStatus) }}</span> }
                </td>
                <td class="ac">
                  <button class="mini" (click)="viewCuadre(s)"><i class="pi pi-print"></i> Ver</button>
                  @if (s.status !== 'OPEN' && canSeeCuadre()) { <button class="mini" (click)="reprintBlind(s)"><i class="pi pi-inbox"></i> Entrega</button> }
                  @if (canSeeCuadre() && canEdit) { <button class="mini" (click)="openMovements(s)">Movimientos</button> }
                  @if (s.status === 'OPEN' && canEdit) { <button class="mini close" (click)="openCloseDialog(s)">Cerrar</button> }
                </td>
              </tr>
            } @empty { <tr><td colspan="10" class="empty">Sin cajas registradas.</td></tr> }
          </tbody>
        </table>
      </div>

      @if (total() > pageSize) {
        <div class="pager">
          <button class="mini" [disabled]="page() === 1" (click)="go(page() - 1)">Anterior</button>
          <span>Página {{ page() }} de {{ pages() }}</span>
          <button class="mini" [disabled]="page() >= pages()" (click)="go(page() + 1)">Siguiente</button>
        </div>
      }
    </section>

    <!-- Abrir caja -->
    <p-dialog [(visible)]="openVisible" [modal]="true" header="Abrir caja" [style]="{ width: '26rem' }">
      <div class="form">
        <label>Monto inicial (efectivo)</label>
        <p-inputNumber [(ngModel)]="openingAmount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />
        <label>Notas</label>
        <input pInputText [(ngModel)]="openNotes" />
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="openVisible = false" />
        <p-button label="Abrir" icon="pi pi-lock-open" [loading]="busy()" (onClick)="doOpen()" />
      </ng-template>
    </p-dialog>

    <!-- Ingreso/Egreso -->
    <app-movement-dialog [(visible)]="movVisible" [openedAt]="openSession()?.openedAt ?? null" [presetType]="movType" (saved)="reloadCurrent()" />

    <!-- Cerrar caja: conteo por denominaciones (ambos modos) -->
    <p-dialog [(visible)]="closeVisible" [modal]="true" header="Cerrar caja — conteo de efectivo" [style]="{ width: '34rem', maxWidth: '96vw' }">
      @if (blindClose()) {
        <p class="blind-note"><i class="pi pi-info-circle"></i> Separa primero la caja chica. Luego cuenta por denominación SOLO el efectivo que entregas (bolsa). En caja ciega no se muestra el esperado ni la diferencia.</p>
      } @else {
        <p class="blind-note supervised"><i class="pi pi-shield"></i> Modo supervisado: separa la caja chica y cuenta la bolsa por denominación; el sistema calcula el cuadre contra el efectivo esperado.</p>
      }
      <!-- 1) Caja chica: se SEPARA antes de contar; no entra al conteo de denominaciones. -->
      <div class="pcbox">
        <div class="pcrow"><span><i class="pi pi-wallet"></i> Caja chica que queda en el cajón</span>
          <p-inputNumber [(ngModel)]="pettyCash" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="pc" (onInput)="onQty()" (onBlur)="onQty()" /></div>
        <p class="pcnote">Se separa antes de contar — no entra al conteo por denominaciones.</p>
      </div>
      <!-- 2) Conteo por denominaciones = efectivo a entregar (bolsa). -->
      <div class="denoms">
        <div class="dhx"><i class="pi pi-money-bill"></i> Cuenta el <b>efectivo a entregar</b> (bolsa), sin la caja chica:</div>
        <div class="dh"><span>Denominación</span><span class="c">Cantidad</span><span class="r">Subtotal</span></div>
        @for (d of denoms; track d.value) {
          <div class="drow">
            <span class="dv">{{ d.value >= 1 ? 'S/ ' : 'MON. S/ ' }}{{ d.value | number: '1.2-2' }}</span>
            <p-inputNumber [(ngModel)]="d.qty" [min]="0" [showButtons]="true" buttonLayout="horizontal" [step]="1" decrementButtonClass="qbtn" incrementButtonClass="qbtn" inputStyleClass="qin" (onInput)="onQty()" (onBlur)="onQty()" />
            <span class="ds">{{ d.value * (d.qty || 0) | number: '1.2-2' }}</span>
          </div>
        }
        <div class="dtot"><span>Efectivo contado (a entregar)</span><strong>S/ {{ countedTotal() | number: '1.2-2' }}</strong></div>
      </div>
      <div class="csum">
        <div class="kv"><span>Efectivo contado (bolsa)</span><strong>S/ {{ countedTotal() | number: '1.2-2' }}</strong></div>
        <div class="kv"><span>+ Caja chica que queda</span><strong>S/ {{ pettyCash | number: '1.2-2' }}</strong></div>
        <div class="kv strong"><span>Total en el cajón al cierre</span><strong>S/ {{ totalEnCaja() | number: '1.2-2' }}</strong></div>
        @if (canSeeCuadre()) {
          <div class="kv"><span>Efectivo esperado (a entregar)</span><strong>S/ {{ esperadoEntregar() | number: '1.2-2' }}</strong></div>
          <div class="kv cdiff" [class.neg]="closeDiff() < 0"><span>Diferencia</span><strong>{{ closeDiff() > 0 ? '+' : '' }}{{ closeDiff() | number: '1.2-2' }}</strong></div>
        }
      </div>
      <div class="form">
        <label>N° de bolsa / referencia</label>
        <input pInputText [(ngModel)]="bagRef" placeholder="Ej. Bolsa 01 - Turno Mañana" />
        <label>Notas de cierre</label>
        <input pInputText [(ngModel)]="closeNotes" />
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="closeVisible = false" />
        <p-button label="Imprimir y finalizar" icon="pi pi-print" severity="warn" [loading]="busy()" (onClick)="doClose()" />
      </ng-template>
    </p-dialog>

    <!-- Detalle (Ver) -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '60rem', maxWidth: '97vw' }" [header]="detailHeader()">
      @if (detailLoading()) { <p class="muted">Cargando…</p> }
      @else if (detail()) {
        @let d = detail()!;
        <div class="dhead">
          <p class="turno">Turno: {{ d.session.openedAt | date: 'dd/MM/yyyy HH:mm' }} — {{ d.session.closedAt ? (d.session.closedAt | date: 'dd/MM/yyyy HH:mm') : 'En curso' }}</p>
          <div class="dactions">
            <button class="mini" (click)="downloadDetail(d)"><i class="pi pi-download"></i> Descargar</button>
            @if (d.session.status !== 'OPEN' && isAdmin) { <button class="mini warn" (click)="reopen(d.session.id)"><i class="pi pi-replay"></i> Reabrir</button> }
          </div>
        </div>
        <div class="cards">
          <div class="mc blue"><span>Total Ventas Hospedaje</span><strong>S/ {{ d.cards.ventasHospedaje | number: '1.2-2' }}</strong></div>
          <div class="mc brown"><span>Ventas Productos</span><strong>S/ {{ d.cards.ventasProductos | number: '1.2-2' }}</strong></div>
          <div class="mc teal"><span>Servicios y Otros</span><strong>S/ {{ d.cards.serviciosOtros | number: '1.2-2' }}</strong></div>
          <div class="mc brown"><span>Deudas Pendientes</span><strong>S/ {{ d.cards.deudasPendientes | number: '1.2-2' }}</strong></div>
          <div class="mc green"><span>Efectivo</span><strong>S/ {{ d.cards.efectivo | number: '1.2-2' }}</strong></div>
          <div class="mc purple"><span>Ajustes (+/-)</span><strong>{{ d.cards.ajustes >= 0 ? '+' : '' }}S/ {{ d.cards.ajustes | number: '1.2-2' }}</strong></div>
        </div>

        @if (recon(); as rc) {
          <div class="recon">
            <div class="recon-h"><span><i class="pi pi-balance-scale"></i> Conciliación de caja</span>
              @if (canEdit && rc.pendingDifference > 0) { <button class="mini" (click)="openVnr()"><i class="pi pi-plus"></i> Regularizar venta no registrada</button> }
            </div>
            <div class="recon-grid">
              <div><span>Esperado original</span><strong>S/ {{ rc.expected ?? 0 | number: '1.2-2' }}</strong></div>
              <div><span>Declarado / Entregado</span><strong>S/ {{ rc.declared ?? 0 | number: '1.2-2' }}</strong></div>
              <div><span>Diferencia original</span><strong [class.pos]="rc.originalDifference > 0" [class.neg]="rc.originalDifference < 0">{{ rc.originalDifference > 0 ? '+' : '' }}S/ {{ rc.originalDifference | number: '1.2-2' }}</strong></div>
              <div><span>Diferencia pendiente</span><strong [class.pos]="rc.pendingDifference > 0" [class.neg]="rc.pendingDifference < 0" [class.ok]="rc.pendingDifference === 0">{{ rc.pendingDifference > 0 ? '+' : '' }}S/ {{ rc.pendingDifference | number: '1.2-2' }}</strong></div>
            </div>
            @if (rc.reconciliations.length) {
              <div class="recon-list">
                <div class="rl-t">Regularizaciones posteriores</div>
                @for (r of rc.reconciliations; track r.id) {
                  <div class="rl"><span>{{ r.at | date: 'dd/MM HH:mm' }}</span><span class="rt">{{ reconType(r.type) }}</span><span>{{ r.note || '—' }}</span><span class="ra">−S/ {{ r.amount | number: '1.2-2' }}</span><span class="rb">{{ r.approvedBy || r.by || '' }}</span></div>
                }
              </div>
            }
          </div>
        }

        <div class="bar">
          <span>Total Turno Parcial: <b>S/ {{ d.methodBar.total | number: '1.2-2' }}</b></span>
          <span>Efectivo: <b class="pos">S/ {{ (d.methodBar.byMethod['CASH'] || 0) | number: '1.2-2' }}</b></span>
          <span>Transferencia: <b>S/ {{ (d.methodBar.byMethod['TRANSFER'] || 0) | number: '1.2-2' }}</b></span>
          <span>Yape: <b style="color:#a855f7">S/ {{ (d.methodBar.byMethod['YAPE'] || 0) | number: '1.2-2' }}</b></span>
          <span>Plin: <b style="color:#34d399">S/ {{ (d.methodBar.byMethod['PLIN'] || 0) | number: '1.2-2' }}</b></span>
          <span>Tarjeta: <b style="color:#60a5fa">S/ {{ (d.methodBar.byMethod['CARD'] || 0) | number: '1.2-2' }}</b></span>
          <span>Ingresos: <b class="pos">+S/ {{ d.methodBar.ingresos | number: '1.2-2' }}</b></span>
          <span>Egresos: <b class="neg">-S/ {{ d.methodBar.egresos | number: '1.2-2' }}</b></span>
          <span>Anulaciones: <b class="neg">S/ {{ d.methodBar.anulaciones | number: '1.2-2' }}</b></span>
        </div>

        <div class="filters">
          <label>Tipo: <p-select [options]="typeFilterOpts" optionLabel="label" optionValue="value" [(ngModel)]="typeFilter" styleClass="flt-sm" /></label>
          <label>Método: <p-select [options]="methodFilterOpts" optionLabel="label" optionValue="value" [(ngModel)]="methodFilter" styleClass="flt-sm" /></label>
          <span class="count">Mostrando {{ filteredMovements().length }} de {{ d.movements.length }} movimientos</span>
        </div>

        <div class="tbl-wrap">
          <table class="tbl mini-tbl">
            <thead><tr><th>Hora</th><th>Tipo</th><th>Descripción</th><th class="r">Monto</th><th class="c">Método</th><th class="c">Estado</th>@if (canEdit) { <th class="c">Acción</th> }</tr></thead>
            <tbody>
              @for (m of filteredMovements(); track m.id) {
                <tr [class.anulado]="m.status === 'ANULADO'">
                  <td>{{ m.time | date: 'HH:mm' }}</td>
                  <td><span class="tbadge" [style.background]="typeBg(m.type)" [style.color]="typeFg(m.type)">{{ typeLabel(m.type) }}</span></td>
                  <td>{{ m.description }}</td>
                  <td class="r">S/ {{ m.amount | number: '1.2-2' }}</td>
                  <td class="c">{{ methodLabel(m.method) }}</td>
                  <td class="c"><span class="est" [class.anul]="m.status === 'ANULADO'">{{ m.status }}</span></td>
                  @if (canEdit) {
                    <td class="c nowrap">
                      @if (m.type === 'RESERVA') {
                        <!-- FASE 2 · movimientos de reservas: se anulan/corrigen desde la reserva, no desde la caja. -->
                        @if (m.reservationId) { <a class="lnk" [routerLink]="['/operations/reservas', m.reservationId]" title="Anular o corregir desde la reserva">Ir a la reserva</a> }
                        @else { <span class="muted" title="Se gestiona desde Reservas › Anticipos / Conciliaciones">Reservas</span> }
                      } @else if (m.status === 'NORMAL') {
                        <button class="lnk red" (click)="anular(m)">Anular</button>
                        <button class="lnk" (click)="openCorrect(m)">Corregir</button>
                      } @else { <span class="muted">—</span> }
                    </td>
                  }
                </tr>
              } @empty { <tr><td [attr.colspan]="canEdit ? 7 : 6" class="empty">Sin movimientos.</td></tr> }
            </tbody>
          </table>
        </div>
      }
    </p-dialog>

    <!-- Corregir movimiento -->
    <p-dialog [(visible)]="correctVisible" [modal]="true" header="Corregir movimiento" [style]="{ width: '26rem' }">
      @if (correctTarget(); as m) {
        <p class="muted">{{ m.description }}</p>
        @if (m.saleId) {
          <div class="form">
            <label>Método de pago correcto</label>
            <p-select [options]="methodEditOpts" optionLabel="label" optionValue="value" [(ngModel)]="correctMethod" styleClass="w" />
          </div>
        } @else {
          <div class="form">
            <label>Tipo</label>
            <p-select [options]="movTypeOpts" optionLabel="label" optionValue="value" [(ngModel)]="correctMovType" styleClass="w" />
            <label>Monto</label>
            <p-inputNumber [(ngModel)]="correctMovAmount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />
            <label>Concepto</label>
            <input pInputText [(ngModel)]="correctMovConcept" />
          </div>
        }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="correctVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="busy()" (onClick)="doCorrect()" />
      </ng-template>
    </p-dialog>

    <!-- Regularizar venta no registrada -->
    <p-dialog [(visible)]="vnrVisible" [modal]="true" header="Regularizar venta no registrada" [style]="{ width: '30rem', maxWidth: '96vw' }">
      <div class="form">
        <p class="muted">Reclasifica parte del sobrante del turno como una venta que no se registró. No duplica efectivo ni modifica el cierre.</p>
        <label>Producto</label>
        <p-select [options]="vnrProducts()" optionLabel="name" optionValue="id" [(ngModel)]="vnrForm.productId" [filter]="true" filterBy="name" placeholder="Elegir producto" appendTo="body" styleClass="w" />
        <label>Cantidad</label>
        <p-inputNumber [(ngModel)]="vnrForm.quantity" [min]="1" [showButtons]="true" styleClass="w" />
        <label>Importe (S/) — parte del sobrante</label>
        <p-inputNumber [(ngModel)]="vnrForm.amount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />
        <label>Observación</label>
        <input pInputText [(ngModel)]="vnrForm.note" />
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="vnrVisible = false" />
        <p-button label="Regularizar" icon="pi pi-check" [loading]="busy()" (onClick)="saveVnr()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
      h1 { margin: 0; font-size: 1.6rem; }
      h4 { margin: 1.1rem 0 0.4rem; font-size: 0.9rem; color: var(--p-text-muted-color, #a1a1aa); }
      .muted { color: var(--p-text-muted-color, #8aa0bd); }
      .actions { display: flex; gap: 0.6rem; flex-wrap: wrap; }
      .btn { display: inline-flex; align-items: center; gap: 0.4rem; border-radius: 8px; padding: 0.5rem 0.9rem; font-weight: 700; font-size: 0.82rem; cursor: pointer; border: 1px solid transparent; background: transparent; }
      .btn.in { color: #34d399; border-color: #14633f; } .btn.out { color: #f87171; border-color: #7f1d1d; }
      .btn.rec { border: 1px solid #f59e0b; color: #f59e0b; text-decoration: none; } .btn.rec .rec-n { background: #f59e0b; color: #1f2937; border-radius: 999px; padding: 0 0.4rem; font-size: 0.72rem; }
      .btn.new { background: #10b981; color: #04130d; border: 0; } .btn.new:disabled { opacity: 0.45; cursor: not-allowed; }
      .ajustes { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin: 1rem 0; padding: 0.9rem 1.2rem; border: 1px solid var(--p-content-border-color, #1c2c44); border-radius: 12px; background: var(--p-content-background, #0e1622); flex-wrap: wrap; }
      .a-tit { color: #8aa0bd; letter-spacing: 1px; font-size: 0.8rem; } .a-sub { color: #64748b; font-size: 0.78rem; }
      .a-tot { text-align: right; } .a-big { font-weight: 800; font-size: 1.05rem; } .a-det { font-size: 0.78rem; }
      .pos { color: #34d399; } .neg { color: #f87171; }
      .toolbar { display: flex; align-items: center; gap: 1rem; margin-bottom: 0.6rem; }
      .count { color: #8aa0bd; font-size: 0.85rem; }
      .tbl-wrap { overflow-x: auto; }
      .tbl { width: 100%; border-collapse: collapse; }
      .tbl th, .tbl td { padding: 0.7rem 0.7rem; border-bottom: 1px solid var(--p-content-border-color, #1c2c44); text-align: left; font-size: 0.86rem; vertical-align: top; }
      .tbl th { color: #8aa0bd; font-weight: 600; font-size: 0.74rem; letter-spacing: 0.4px; }
      .tbl .r { text-align: right; } .tbl .c { text-align: center; } .tbl .ac { text-align: right; white-space: nowrap; }
      .id { font-weight: 800; color: #93c5fd; }
      .dt { font-weight: 600; } .usr { color: #8aa0bd; font-size: 0.78rem; display: inline-flex; align-items: center; gap: 0.3rem; margin-top: 0.15rem; }
      .turno { font-size: 0.74rem; font-weight: 700; letter-spacing: 0.5px; color: var(--p-primary-color, #3b82f6); }
      .pill { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.74rem; font-weight: 700; padding: 0.18rem 0.7rem; border-radius: 999px; }
      .pill.open { background: rgba(16,185,129,0.16); color: #34d399; } .pill.closed { background: rgba(148,163,184,0.16); color: #94a3b8; }
      .pill.adjusted { background: rgba(245,158,11,0.16); color: #f59e0b; }
      .cuadre { font-size: 0.74rem; font-weight: 700; padding: 0.18rem 0.7rem; border-radius: 999px; white-space: nowrap; }
      .cuadre.sob { background: rgba(16,185,129,0.16); color: #34d399; } .cuadre.fal { background: rgba(248,113,113,0.16); color: #f87171; } .cuadre.ok { background: rgba(59,130,246,0.18); color: #60a5fa; }
      .cuadre-cell { text-align: left; } .cline { display: flex; align-items: center; gap: 0.35rem; font-size: 0.75rem; padding: 0.05rem 0; white-space: nowrap; } .cline .cl-lbl { color: #8aa0bd; }
      .cline b.sob { color: #34d399; } .cline b.fal { color: #f87171; } .cline b.ok { color: #34d399; }
      .apill { display: inline-flex; align-items: center; font-size: 0.72rem; font-weight: 700; padding: 0.18rem 0.7rem; border-radius: 999px; white-space: nowrap; }
      .apill.pend { background: rgba(148,163,184,0.16); color: #cbd5e1; } .apill.proc { background: rgba(59,130,246,0.18); color: #60a5fa; } .apill.obs { background: rgba(245,158,11,0.18); color: #fbbf24; } .apill.ok { background: rgba(16,185,129,0.18); color: #34d399; }
      .mini { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 7px; padding: 0.35rem 0.75rem; font-size: 0.78rem; font-weight: 600; cursor: pointer; margin-left: 0.35rem; }
      .mini.close { background: #10b981; color: #04130d; border: 0; }
      .empty { text-align: center; color: #8aa0bd; padding: 2rem; }
      .pager { display: flex; align-items: center; gap: 1rem; justify-content: center; margin-top: 1rem; color: #8aa0bd; font-size: 0.82rem; }
      .form { display: flex; flex-direction: column; gap: 0.35rem; }
      .form label { font-size: 0.82rem; color: #8aa0bd; margin-top: 0.5rem; }
      :host ::ng-deep .form .w, :host ::ng-deep .form input[pInputText] { width: 100%; }
      .diff { margin-top: 0.5rem; } .diff.neg strong { color: #f87171; }
      .blind-note { display: flex; align-items: flex-start; gap: 0.4rem; margin: 0 0 0.6rem; padding: 0.55rem 0.7rem; border-radius: 8px; background: rgba(59,130,246,0.12); color: #93c5fd; font-size: 0.82rem; }
      .blind-note.supervised { background: rgba(16,185,129,0.12); color: #6ee7b7; }
      .pcbox { border: 1px solid rgba(245,158,11,0.35); background: rgba(245,158,11,0.08); border-radius: 10px; padding: 0.55rem 0.7rem; margin-bottom: 0.7rem; }
      .pcbox .pcrow { display: flex; justify-content: space-between; align-items: center; gap: 0.6rem; } .pcbox .pcrow span { font-size: 0.9rem; font-weight: 600; color: #fcd34d; display: flex; align-items: center; gap: 0.4rem; }
      .pcbox .pcnote { margin: 0.35rem 0 0; font-size: 0.74rem; color: #b58a3a; }
      .denoms .dhx { font-size: 0.82rem; color: #93c5fd; margin-bottom: 0.5rem; display: flex; align-items: center; gap: 0.4rem; }
      .denoms { border: 1px solid #1c2c44; border-radius: 10px; padding: 0.5rem 0.7rem; margin-bottom: 0.7rem; }
      .denoms .dh { display: grid; grid-template-columns: 1fr 9rem 5.5rem; gap: 0.5rem; font-size: 0.72rem; color: #8aa0bd; text-transform: uppercase; letter-spacing: 0.03em; padding-bottom: 0.3rem; border-bottom: 1px solid #1c2c44; }
      .denoms .dh .c { text-align: center; } .denoms .dh .r { text-align: right; }
      .denoms .drow { display: grid; grid-template-columns: 1fr 9rem 5.5rem; gap: 0.5rem; align-items: center; padding: 0.2rem 0; }
      .denoms .drow .dv { font-size: 0.85rem; color: #cbd5e1; } .denoms .drow .ds { text-align: right; font-weight: 700; color: #34d399; }
      .denoms .dtot { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #1c2c44; margin-top: 0.4rem; padding-top: 0.5rem; } .denoms .dtot strong { color: #34d399; font-size: 1.1rem; }
      .csum { display: flex; flex-direction: column; gap: 0.1rem; margin-bottom: 0.6rem; }
      .csum .kv { display: flex; justify-content: space-between; align-items: center; padding: 0.2rem 0; }
      .csum .kv.edit :host ::ng-deep .pc, .csum .kv.edit .pc { max-width: 9rem; } :host ::ng-deep .csum .kv.edit .p-inputnumber-input { text-align: right; padding: 0.25rem 0.5rem; }
      .csum .kv.strong { border-top: 1px dashed #1c2c44; margin-top: 0.2rem; padding-top: 0.4rem; } .csum .kv.strong strong { color: #fbbf24; font-size: 1.05rem; }
      .csum .kv.cdiff { border-top: 1px solid #1c2c44; margin-top: 0.2rem; padding-top: 0.4rem; } .csum .kv.cdiff.neg strong { color: #f87171; }
      :host ::ng-deep .denoms .drow .p-inputnumber { width: 9rem; } :host ::ng-deep .denoms .drow .qin { text-align: center; width: 100%; }
      .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.6rem; margin-bottom: 0.8rem; }
      .mc { display: flex; flex-direction: column; gap: 0.25rem; padding: 0.8rem 0.9rem; border-radius: 10px; border: 1px solid #1c2c44; }
      .mc span { font-size: 0.72rem; color: #8aa0bd; } .mc strong { font-size: 1.05rem; }
      .mc.blue { background: rgba(37,99,235,0.12); } .mc.green { background: rgba(16,185,129,0.12); } .mc.amber { background: rgba(245,158,11,0.12); } .mc.purple { background: rgba(139,92,246,0.12); }
      .mc.brown { background: rgba(120,53,15,0.22); } .mc.teal { background: rgba(20,184,166,0.12); }
      .recon { border: 1px solid #1c2c44; border-radius: 10px; padding: 0.7rem 0.9rem; margin-bottom: 0.7rem; background: rgba(139,92,246,0.06); }
      .recon-h { display: flex; align-items: center; justify-content: space-between; gap: 1rem; font-weight: 700; color: #c4b5fd; margin-bottom: 0.5rem; }
      .recon-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.6rem; }
      .recon-grid > div { display: flex; flex-direction: column; gap: 0.15rem; } .recon-grid span { font-size: 0.72rem; color: #8aa0bd; } .recon-grid strong { font-size: 1.02rem; } .recon-grid .ok { color: #34d399; }
      .recon-list { margin-top: 0.6rem; border-top: 1px dashed #1c2c44; padding-top: 0.5rem; } .rl-t { font-size: 0.74rem; color: #8aa0bd; margin-bottom: 0.3rem; text-transform: uppercase; letter-spacing: 0.4px; }
      .rl { display: grid; grid-template-columns: 5rem 9rem 1fr auto auto; gap: 0.6rem; align-items: center; font-size: 0.8rem; padding: 0.2rem 0; }
      .rl .rt { font-weight: 700; color: #c4b5fd; } .rl .ra { color: #f59e0b; font-weight: 700; } .rl .rb { color: #8aa0bd; font-size: 0.74rem; }
      @media (max-width: 720px) { .recon-grid { grid-template-columns: repeat(2, 1fr); } .rl { grid-template-columns: 1fr 1fr; } }
      .bar { display: flex; flex-wrap: wrap; gap: 0.9rem; padding: 0.6rem 0.8rem; border: 1px solid #1c2c44; border-radius: 10px; font-size: 0.8rem; color: #8aa0bd; margin-bottom: 0.6rem; }
      .bar b { color: #e2e8f0; }
      .turno { color: #8aa0bd; font-size: 0.82rem; margin: 0; }
      .dhead { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.7rem; flex-wrap: wrap; }
      .dactions { display: flex; gap: 0.5rem; }
      .mini.warn { background: #78350f; color: #fcd34d; border-color: #b45309; }
      .lnk { background: none; border: 0; color: #93c5fd; cursor: pointer; font-size: 0.78rem; font-weight: 600; padding: 0.1rem 0.35rem; }
      .lnk.red { color: #f87171; }
      .nowrap { white-space: nowrap; }
      .filters { display: flex; align-items: center; gap: 1rem; margin: 0.4rem 0; flex-wrap: wrap; }
      .filters label { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; color: #8aa0bd; }
      :host ::ng-deep .flt-sm { min-width: 9rem; }
      .tbadge { font-size: 0.7rem; font-weight: 700; padding: 0.15rem 0.6rem; border-radius: 999px; white-space: nowrap; }
      .est { font-size: 0.68rem; font-weight: 700; padding: 0.12rem 0.55rem; border-radius: 6px; background: rgba(148,163,184,0.18); color: #94a3b8; }
      .est.anul { background: rgba(248,113,113,0.18); color: #f87171; }
      tr.anulado td { opacity: 0.55; text-decoration: line-through; }
      tr.anulado td:last-child { text-decoration: none; }
      .mini-tbl th, .mini-tbl td { padding: 0.5rem 0.6rem; font-size: 0.82rem; }
      @media (max-width: 720px) { .cards { grid-template-columns: repeat(2, 1fr); } }
    `,
  ],
})
export class CashComponent implements OnInit {
  private readonly finance = inject(FinanceApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  // Conciliación posterior al cierre (Fase 2).
  readonly recon = signal<ReconSummary | null>(null);
  vnrVisible = false;
  vnrForm: { productId: string | null; quantity: number; amount: number | null; note: string } = { productId: null, quantity: 1, amount: null, note: '' };
  readonly vnrProducts = signal<{ id: string; name: string }[]>([]);
  private reconWhId = '';
  reconType(t: string): string { return ({ VENTA_NO_REGISTRADA: 'Venta no registrada', PERDIDA_COLABORADOR: 'Pérdida atribuida' } as Record<string, string>)[t] ?? t; }

  readonly rows = signal<CashSessionRow[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly pageSize = 25;
  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize)));

  statusFilter: '' | 'OPEN' | 'CLOSED' | 'AJUSTADA' = '';
  readonly stateOptions = [
    { label: 'Todos los Estados', value: '' },
    { label: 'Abierta', value: 'OPEN' },
    { label: 'Cerrada', value: 'CLOSED' },
    { label: 'Ajustada', value: 'AJUSTADA' },
  ];

  // Turno abierto (para cabecera / arqueo)
  readonly current = signal<CashCurrent | null>(null);
  readonly openSession = computed(() => this.current()?.session ?? null);
  // FASE 2 · los cobros/devoluciones de reservas y anticipos NO son ajustes (son recaudación de Hospedaje ·
  // Reserva): se excluyen del banner de AJUSTES. Sin lista de movimientos se usa el resumen (compat).
  private readonly adjMovs = computed(() => (this.current()?.movements ?? []).filter((m) => !m.voided && !RESERVATION_CATEGORIES.includes(m.category)));
  readonly adjIn = computed(() => this.current()?.movements
    ? Math.round(this.adjMovs().filter((m) => m.type === 'IN').reduce((a, m) => a + Number(m.amount), 0) * 100) / 100
    : Number(this.current()?.summary?.movementsIn ?? 0));
  readonly adjOut = computed(() => this.current()?.movements
    ? Math.round(this.adjMovs().filter((m) => m.type === 'OUT' && (m.method || 'CASH') === 'CASH').reduce((a, m) => a + Number(m.amount), 0) * 100) / 100
    : Number(this.current()?.summary?.movementsOut ?? 0));
  readonly expectedCash = computed(() => Number(this.current()?.summary?.expectedCash ?? 0));

  readonly busy = signal(false);
  readonly canCreate = this.auth.can('finance', 'create');
  readonly canEdit = this.auth.can('finance', 'edit');
  // Administración = quien puede editar la configuración del hotel (el switch "Administrador presente").
  readonly isAdmin = this.auth.can('settings', 'edit');
  // Modo de trabajo de la sucursal activa.
  readonly adminPresent = computed(() => this.auth.activeBranch()?.adminPresent ?? true);
  // Cierre ciego: recepción no ve esperado ni diferencias (solo cuando NO hay administrador presente).
  readonly blindClose = computed(() => !this.adminPresent());
  // ¿Puede ver el cuadre (esperado/sobrante/faltante)? Siempre con admin presente; en modo ciego, solo administración.
  readonly canSeeCuadre = computed(() => this.adminPresent() || this.isAdmin);

  // Etiquetas para la columna DÍA / TURNO (día de apertura, turno y colaborador).
  private readonly DIAS = ['DOM', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];
  private readonly MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  diaLabel(v: string): string { const d = new Date(v); return `${this.DIAS[d.getDay()]} ${String(d.getDate()).padStart(2, '0')} ${this.MESES[d.getMonth()]}`; }
  turnoLabel(v: string): string { return shiftOf(v); }
  /** Solo la hora HH:mm (el día va en la columna DÍA/TURNO; en turno noche el cierre solo muestra la hora). */
  hora(v: string | null): string { if (!v) return '—'; const d = new Date(v); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
  auditLabel(s?: string): string { return ({ PENDIENTE: 'Pendiente', EN_PROCESO: 'En proceso', OBSERVADA: 'Observada', AUDITADA: 'Auditada' } as Record<string, string>)[s ?? 'PENDIENTE'] ?? 'Pendiente'; }
  auditClass(s?: string): string { return ({ PENDIENTE: 'pend', EN_PROCESO: 'proc', OBSERVADA: 'obs', AUDITADA: 'ok' } as Record<string, string>)[s ?? 'PENDIENTE'] ?? 'pend'; }

  // Diálogos
  openVisible = false;
  openingAmount: number | null = 0;
  openNotes = '';

  movVisible = false;
  movType: 'IN' | 'OUT' = 'IN';

  closeVisible = false;
  closeTarget: CashSessionRow | null = null;
  closeNotes = '';
  // Conteo de cierre por denominaciones (igual que Operaciones › Caja).
  denoms: { value: number; qty: number }[] = DENOMS.map((value) => ({ value, qty: 0 }));
  pettyCash = 0; // caja chica que queda (editable; default = base de apertura). Se SEPARA antes de contar.
  bagRef = '';
  readonly countedTotal = signal(0); // conteo por denominaciones = SOLO el efectivo a entregar (bolsa)
  onQty(): void { this.countedTotal.set(Math.round(this.denoms.reduce((a, d) => a + d.value * (d.qty || 0), 0) * 100) / 100); }
  baseAmount(): number { return Number(this.closeTarget?.openingAmount ?? this.openSession()?.openingAmount ?? 0); }
  // Ingresos SOLO en efectivo (los virtuales tipo Yape no tocan el cajón) para el ticket de cierre.
  readonly adjCashIn = computed(() => Number(this.current()?.summary?.movementsCashIn ?? this.current()?.summary?.movementsIn ?? 0));
  // Las denominaciones YA son el efectivo a entregar (la caja chica se separó antes de contar).
  toBag(): number { return this.countedTotal(); }
  // Total físico en el cajón al cierre = bolsa (contado) + caja chica que queda.
  totalEnCaja(): number { return Math.round((this.countedTotal() + (this.pettyCash || 0)) * 100) / 100; }
  // Esperado A ENTREGAR = efectivo esperado del cajón − base de apertura (caja chica).
  esperadoEntregar(): number { return Math.round((this.expectedCash() - this.baseAmount()) * 100) / 100; }
  // Cuadre = total contado (bolsa + caja chica) − esperado a entregar (igual fórmula que el backend).
  closeDiff(): number { return Math.round((this.totalEnCaja() - this.esperadoEntregar()) * 100) / 100; }

  detailVisible = false;
  readonly detailLoading = signal(false);
  readonly detail = signal<CashDetail | null>(null);
  detailRow: CashSessionRow | null = null;
  typeFilter = '';
  methodFilter = '';
  readonly typeFilterOpts = [
    { label: 'Todos', value: '' },
    { label: 'Hospedaje', value: 'HOSPEDAJE' },
    { label: 'Pago Renovación', value: 'RENOVACION' },
    { label: 'Venta Producto', value: 'PRODUCTO' },
    { label: 'Servicio', value: 'SERVICIO' },
    { label: 'Ingreso', value: 'INGRESO' },
    { label: 'Egreso', value: 'EGRESO' },
  ];
  readonly methodFilterOpts = [
    { label: 'Todos', value: '' },
    { label: 'Efectivo', value: 'CASH' },
    { label: 'Transferencia', value: 'TRANSFER' },
    { label: 'Yape', value: 'YAPE' },
    { label: 'Plin', value: 'PLIN' },
    { label: 'Tarjeta', value: 'CARD' },
    { label: 'Otros', value: 'OTHER' },
  ];
  filteredMovements(): CashDetailMovement[] {
    const all = this.detail()?.movements ?? [];
    return all.filter((m) => (!this.typeFilter || m.type === this.typeFilter) && (!this.methodFilter || m.method === this.methodFilter));
  }

  ngOnInit(): void {
    this.reloadCurrent();
    this.reload();
    this.loadReconCount();
  }

  /** R1-B4 · contador de pagos de reserva/anticipos pendientes de verificar o de conciliar. */
  readonly canSeeRecon = this.auth.can('operations', 'view');
  readonly reconPending = signal(0);
  private loadReconCount(): void {
    if (!this.canSeeRecon) return;
    this.http.get<ApiResponse<{ pendientes: number }>>(`${this.api}/payment-reconciliation/count`).subscribe({
      next: (r) => this.reconPending.set(r.data?.pendientes ?? 0),
      error: () => undefined,
    });
  }

  label(key: string): string { return METHOD_LABEL[key] ?? key; }
  methodLabel(key: string): string { return METHOD_LABEL[key] ?? key; }
  typeLabel(key: string): string { return TYPE_LABEL[key] ?? key; }
  typeBg(key: string): string { return (TYPE_COLOR[key] ?? ['rgba(148,163,184,0.18)', '#94a3b8'])[0]; }
  typeFg(key: string): string { return (TYPE_COLOR[key] ?? ['rgba(148,163,184,0.18)', '#94a3b8'])[1]; }

  detailHeader(): string {
    const n = this.detailRow?.number;
    return n != null ? `Caja #${n}` : 'Detalle de caja';
  }

  reloadCurrent(): void {
    this.finance.cashCurrent().subscribe({ next: (res) => this.current.set(res.data), error: () => {} });
  }

  reload(): void {
    this.finance
      .listSessions({ page: this.page(), pageSize: this.pageSize, status: this.statusFilter || undefined })
      .subscribe({
        next: (res) => {
          this.rows.set(res.data ?? []);
          this.total.set(res.meta?.total ?? (res.data?.length ?? 0));
        },
        error: () => this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudieron cargar las cajas.' }),
      });
  }

  go(p: number): void { this.page.set(p); this.reload(); }

  // ── Abrir ──
  openOpenDialog(): void { this.openingAmount = 0; this.openNotes = ''; this.openVisible = true; }
  doOpen(): void {
    this.busy.set(true);
    this.finance.openCash({ openingAmount: this.openingAmount ?? 0, notes: this.openNotes || undefined }).subscribe({
      next: () => { this.busy.set(false); this.openVisible = false; this.messages.add({ severity: 'success', summary: 'Caja abierta', detail: 'Turno abierto.' }); this.refreshAll(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo abrir.' }); },
    });
  }

  // ── Ingreso/Egreso (diálogo compartido) ──
  openMovement(type: 'IN' | 'OUT'): void { this.movType = type; this.movVisible = true; }

  // ── Cerrar ──
  openCloseDialog(row: CashSessionRow): void {
    // FASE 2 · aviso (no bloquea): cobros en efectivo de reservas aún sin confirmar pasan a Conciliaciones al cerrar.
    this.finance.pendingReceipts().subscribe({
      next: (r) => {
        const n = r.data?.items.length ?? 0;
        if (n > 0 && !confirm(`Hay ${n} cobro(s) en efectivo de reservas por confirmar (S/ ${(r.data?.total ?? 0).toFixed(2)}).\n\nNo suman a esta caja: si cierras ahora quedarán en Conciliaciones como «verificado sin caja».\n\n¿Continuar con el cierre?`)) return;
        this.startClose(row);
      },
      error: () => this.startClose(row),
    });
  }

  private startClose(row: CashSessionRow): void {
    this.closeTarget = row;
    this.closeNotes = '';
    this.denoms = DENOMS.map((value) => ({ value, qty: 0 }));
    this.countedTotal.set(0);
    // Caja chica que queda: por defecto la base de apertura, pero el recepcionista puede editarla.
    this.pettyCash = Number(row.openingAmount ?? 0);
    const turno = shiftOf(row.openedAt);
    this.bagRef = row.number != null ? `Bolsa ${String(row.number).padStart(2, '0')} - Turno ${turno}` : `Turno ${turno}`;
    this.closeVisible = true;
  }

  doClose(): void {
    const bag = this.countedTotal(); // denominaciones = efectivo a entregar (la caja chica va aparte)
    const pettyCash = Math.round((this.pettyCash || 0) * 100) / 100;
    if (bag <= 0 && pettyCash <= 0) { this.messages.add({ severity: 'warn', summary: 'Conteo vacío', detail: 'Registra el efectivo a entregar (denominaciones) o la caja chica.' }); return; }
    const blind = this.blindClose();
    const row = this.closeTarget;
    const denomsSnapshot = this.denoms.map((d) => ({ value: d.value, qty: d.qty || 0 }));
    // Ingresos SOLO en efectivo (Yape/virtuales no entran a esta ficha de conteo).
    const ingresos = this.adjCashIn();
    // Egresos en EFECTIVO del cajón (incluye devoluciones en efectivo), coherente con «Ingresos en efectivo».
    const egresos = Number(this.current()?.summary?.movementsOut ?? this.adjOut());
    const bagRef = this.bagRef;
    const brand = this.auth.activeBranch()?.name ?? 'HotelSuite';
    const closedByName = this.auth.user()?.name ?? row?.openedByName ?? 'Recepción';
    // closingAmount = total en el cajón (bolsa + caja chica): NO cambia la fórmula del cuadre existente.
    const closingAmount = Math.round((bag + pettyCash) * 100) / 100;
    this.busy.set(true);
    this.finance.closeCash({ closingAmount, notes: bagRef || this.closeNotes || undefined, denominations: denomsSnapshot, pettyCashLeft: pettyCash }).subscribe({
      next: (res) => {
        this.busy.set(false); this.closeVisible = false;
        const closedAt = res.data?.session?.closedAt ?? new Date().toISOString();
        if (blind) {
          this.messages.add({ severity: 'success', summary: 'Caja cerrada (ciega)', detail: `Efectivo a la bolsa: S/ ${bag.toFixed(2)}` });
          if (row) this.openTicketWindow(buildBlindTicket({
            brand, sessionNumber: row.number ?? null, openedAt: row.openedAt, closedAt,
            closedByName, base: pettyCash, denominations: denomsSnapshot, ingresos, egresos, bagRef,
          }));
        } else {
          this.messages.add({ severity: res.data.difference === 0 ? 'success' : 'warn', summary: 'Turno cerrado', detail: `Diferencia: ${res.data.difference.toFixed(2)}` });
          this.finance.sessionDetail(res.data.session.id).subscribe({ next: (d) => this.openTicketWindow(buildCuadreTicket(d.data)), error: () => {} });
        }
        this.refreshAll();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cerrar.' }); },
    });
  }

  /** Abre los MOVIMIENTOS de la caja en una pestaña nueva (el listado queda intacto). */
  openMovements(row: CashSessionRow): void { window.open(`/finance/cajas/${row.id}/movimientos`, '_blank'); }

  /** Reobtiene/reimprime el TICKET DE ENTREGA (caja ciega) desde el conteo guardado al cerrar. */
  reprintBlind(row: CashSessionRow): void {
    this.finance.sessionDetail(row.id).subscribe({
      next: (res) => {
        const d = res.data;
        const denoms = d.session.denominations ?? [];
        if (!denoms.length) { this.messages.add({ severity: 'warn', summary: 'Sin conteo', detail: 'Esta caja no tiene un conteo por denominaciones guardado.' }); return; }
        this.openTicketWindow(buildBlindTicket({
          brand: this.auth.activeBranch()?.name ?? 'HotelSuite',
          sessionNumber: d.session.number ?? null,
          openedAt: d.session.openedAt,
          closedAt: d.session.closedAt ?? new Date().toISOString(),
          closedByName: d.session.closedByName ?? d.session.openedByName,
          base: d.session.pettyCashLeft ?? d.session.openingAmount, // caja chica real declarada al cierre
          denominations: denoms,
          ingresos: d.methodBar.ingresos, // methodBar.ingresos = ingresos SOLO en efectivo
          egresos: d.methodBar.egresos,
          bagRef: '',
        }));
      },
      error: () => this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar la caja.' }),
    });
  }

  // ── Detalle (modal antiguo; conservado por compatibilidad) ──
  openDetail(row: CashSessionRow): void {
    this.detailRow = row; this.detail.set(null); this.typeFilter = ''; this.methodFilter = ''; this.recon.set(null);
    this.detailVisible = true; this.detailLoading.set(true);
    this.finance.sessionDetail(row.id).subscribe({
      next: (res) => { this.detail.set(res.data); this.detailLoading.set(false); },
      error: () => { this.detailLoading.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el detalle.' }); },
    });
    if (row.status !== 'OPEN') this.loadRecon(row.id);
  }

  private loadRecon(sessionId: string): void {
    this.http.get<ApiResponse<ReconSummary>>(`${this.api}/cash/${sessionId}/reconciliation`).subscribe({ next: (r) => this.recon.set(r.data), error: () => {} });
  }

  openVnr(): void {
    this.vnrForm = { productId: null, quantity: 1, amount: null, note: '' };
    if (!this.vnrProducts().length) this.http.get<ApiResponse<{ id: string; name: string }[]>>(`${this.api}/products`, { params: { pageSize: '300', status: 'active' } }).subscribe((r) => this.vnrProducts.set(r.data ?? []));
    // Almacén de recepción (de donde salió el producto vendido no registrado).
    this.http.get<ApiResponse<{ id: string; type: string }[]>>(`${this.api}/warehouses`, { params: { pageSize: '100' } }).subscribe((r) => { this.reconWhId = (r.data ?? []).find((w) => w.type === 'RECEPTION')?.id ?? ''; });
    this.vnrVisible = true;
  }

  saveVnr(): void {
    const d = this.detail(); if (!d) return;
    if (!this.vnrForm.productId || !this.vnrForm.amount || this.vnrForm.amount <= 0) { this.messages.add({ severity: 'warn', summary: 'Datos', detail: 'Elige producto e importe.' }); return; }
    if (!this.reconWhId) { this.messages.add({ severity: 'warn', summary: 'Almacén', detail: 'No se encontró el almacén de recepción.' }); return; }
    this.busy.set(true);
    const body = { productId: this.vnrForm.productId, warehouseId: this.reconWhId, quantity: this.vnrForm.quantity, amount: this.vnrForm.amount, note: this.vnrForm.note || undefined };
    this.http.post<ApiResponse<unknown>>(`${this.api}/cash/${d.session.id}/reconciliation/unregistered-sale`, body).subscribe({
      next: () => { this.busy.set(false); this.vnrVisible = false; this.messages.add({ severity: 'success', summary: 'Regularizado', detail: 'Venta no registrada conciliada.' }); this.loadRecon(d.session.id); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo regularizar.' }); },
    });
  }

  refreshAll(): void { this.reloadCurrent(); this.reload(); }

  // ── Acciones del detalle (Tanda 3) ──
  correctVisible = false;
  readonly correctTarget = signal<CashDetailMovement | null>(null);
  correctMethod = 'CASH';
  correctMovType: 'IN' | 'OUT' = 'IN';
  correctMovAmount: number | null = null;
  correctMovConcept = '';
  readonly methodEditOpts = [
    { label: 'Efectivo', value: 'CASH' },
    { label: 'Transferencia', value: 'TRANSFER' },
    { label: 'Yape', value: 'YAPE' },
    { label: 'Plin', value: 'PLIN' },
    { label: 'Tarjeta', value: 'CARD' },
    { label: 'Otros', value: 'OTHER' },
  ];
  readonly movTypeOpts = [
    { label: 'Ingreso', value: 'IN' },
    { label: 'Egreso', value: 'OUT' },
  ];

  private reloadDetail(): void {
    if (this.detailRow) this.openDetail(this.detailRow);
    this.reload();
  }

  anular(m: CashDetailMovement): void {
    const what = m.saleId ? 'esta venta' : 'este movimiento';
    if (!confirm(`¿Anular ${what}? Esta acción lo excluye del arqueo.`)) return;
    const next = () => { this.messages.add({ severity: 'success', summary: 'Anulado', detail: 'Movimiento anulado.' }); this.reloadDetail(); this.reloadCurrent(); };
    const error = (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo anular.' });
    if (m.saleId) this.finance.cancelSale(m.saleId).subscribe({ next, error });
    else this.finance.deleteMovement(m.id).subscribe({ next, error });
  }

  openCorrect(m: CashDetailMovement): void {
    this.correctTarget.set(m);
    if (m.saleId) { this.correctMethod = m.method === 'MIXTO' || m.method === 'PENDIENTE' ? 'CASH' : m.method; }
    else { this.correctMovType = m.type === 'EGRESO' ? 'OUT' : 'IN'; this.correctMovAmount = m.amount; this.correctMovConcept = m.description; }
    this.correctVisible = true;
  }

  doCorrect(): void {
    const m = this.correctTarget();
    if (!m) return;
    this.busy.set(true);
    const done = () => { this.busy.set(false); this.correctVisible = false; this.messages.add({ severity: 'success', summary: 'Corregido', detail: 'Movimiento actualizado.' }); this.reloadDetail(); this.reloadCurrent(); };
    const fail = (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo corregir.' }); };
    if (m.saleId) {
      this.finance.correctSale(m.saleId, this.correctMethod).subscribe({ next: done, error: fail });
    } else {
      if (this.correctMovAmount == null || this.correctMovAmount <= 0 || !this.correctMovConcept.trim()) {
        this.busy.set(false); this.messages.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Monto y concepto requeridos.' }); return;
      }
      this.finance.editMovement(m.id, { type: this.correctMovType, amount: this.correctMovAmount, concept: this.correctMovConcept.trim() }).subscribe({ next: done, error: fail });
    }
  }

  reopen(id: string): void {
    if (!confirm('¿Reabrir esta caja? Volverá a estado Abierta.')) return;
    this.finance.reopenSession(id).subscribe({
      next: () => { this.messages.add({ severity: 'success', summary: 'Caja reabierta', detail: 'El turno está abierto nuevamente.' }); this.detailVisible = false; this.refreshAll(); },
      error: (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo reabrir.' }),
    });
  }

  /** Exporta el detalle del turno a CSV (descarga en el navegador). */
  downloadDetail(d: CashDetail): void {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const lines: string[] = [];
    lines.push(esc(`Caja #${d.session.number ?? ''} (${d.session.status})`));
    lines.push([esc('Hora'), esc('Tipo'), esc('Descripción'), esc('Monto'), esc('Método'), esc('Estado')].join(','));
    for (const m of d.movements) {
      const t = new Date(m.time);
      const hh = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      lines.push([esc(hh), esc(this.typeLabel(m.type)), esc(m.description), esc(m.amount.toFixed(2)), esc(this.methodLabel(m.method)), esc(m.status)].join(','));
    }
    lines.push('');
    lines.push([esc('Efectivo'), esc(d.methodBar.byMethod['CASH'] ?? 0)].join(','));
    lines.push([esc('Yape'), esc(d.methodBar.byMethod['YAPE'] ?? 0)].join(','));
    lines.push([esc('Plin'), esc(d.methodBar.byMethod['PLIN'] ?? 0)].join(','));
    lines.push([esc('Tarjeta'), esc(d.methodBar.byMethod['CARD'] ?? 0)].join(','));
    lines.push([esc('Transferencia'), esc(d.methodBar.byMethod['TRANSFER'] ?? 0)].join(','));
    lines.push([esc('Otros'), esc(d.methodBar.byMethod['OTHER'] ?? 0)].join(','));
    if (d.methodBar.byMethod['WALLET']) lines.push([esc('Yape/Plin (hasta ago-2026)'), esc(d.methodBar.byMethod['WALLET'])].join(','));
    lines.push([esc('Total'), esc(d.methodBar.total)].join(','));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `caja-${d.session.number ?? d.session.id}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  // ── Vista imprimible del cierre (pestaña aparte) ──
  /** Abre el cuadre detallado del turno en una pestaña nueva (administración). */
  viewCuadre(row: CashSessionRow): void {
    this.finance.sessionDetail(row.id).subscribe({
      next: (res) => this.openTicketWindow(buildCuadreTicket(res.data)),
      error: () => this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo abrir el resumen.' }),
    });
  }

  private openTicketWindow(html: string): void {
    const w = window.open('', '_blank');
    if (!w) { this.messages.add({ severity: 'warn', summary: 'Ventana bloqueada', detail: 'Permite ventanas emergentes para ver/imprimir el ticket.' }); return; }
    w.document.open(); w.document.write(html); w.document.close();
  }

}
