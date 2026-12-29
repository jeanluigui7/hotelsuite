import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { DatePickerModule } from 'primeng/datepicker';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { FinanceApiService } from '../services/finance-api.service';
import { AnulacionService } from '../../../shared/anulacion/anulacion.service';
import type { CashDetail, CashDetailMovement, MovementDetail, MovementHistoryEntry } from '../services/finance.models';
import { buildCuadreTicket } from '../services/cuadre-ticket';
import { downloadCsv, downloadXlsxTable } from '../../../core/utils/export';
import { BreadcrumbService } from '../../../layout/breadcrumb/breadcrumb.service';

interface ReconItem { id: string; at: string; type: string; amount: number; affectsCash: boolean; quantity: number | null; note: string | null; by: string | null; approvedBy: string | null; }
interface ReconSummary { expected: number | null; declared: number | null; originalDifference: number; pendingDifference: number; reconciliations: ReconItem[]; }
interface VAuditItem { kind?: 'PAYMENT' | 'MOVEMENT'; paymentId: string; saleId: string; concept: string; amount: number; gross: number; commission: number; time: string; }
interface VAuditGroup { method: string; code: string | null; amount: number; grossAmount: number; commissionAmount: number; ops: number; room: string | null; client: string; clientShort: string; concept: string; time: string; state: 'VERIFICADO' | 'PENDIENTE' | 'SIN_CODIGO' | 'EN_REVISION' | 'NO_EXISTE'; duplicate: boolean; items: VAuditItem[]; }
interface VAudit { esperado: { byMethod: Record<string, number>; total: number; grossByMethod?: Record<string, number>; grossTotal?: number; commissionTotal?: number }; groups: VAuditGroup[]; summary: { verifiedAmount: number; verifiedOps: number; pendingAmount: number; sinCodigoCount: number; duplicateCount: number; enRevisionCount: number; noExisteCount?: number; difference: number }; }

const METHOD_LABEL: Record<string, string> = { CASH: 'Efectivo', CARD: 'Tarjeta', TRANSFER: 'Transferencia', YAPE: 'Yape', PLIN: 'Plin', OTHER: 'Otros', WALLET: 'Yape/Plin (hasta ago-2026)', MIXTO: 'Mixto', PENDIENTE: 'Pendiente', NO_APLICA: 'No aplica' };
const TYPE_LABEL: Record<string, string> = { HOSPEDAJE: 'Hospedaje', RENOVACION: 'Pago Renovación', PRODUCTO: 'Venta Producto', SERVICIO: 'Servicio', INGRESO: 'Ingreso', EGRESO: 'Egreso', DEUDA: 'Deuda', RESERVA: 'Reserva' };
const TYPE_COLOR: Record<string, [string, string]> = {
  HOSPEDAJE: ['rgba(59,130,246,0.18)', '#60a5fa'], RENOVACION: ['rgba(245,158,11,0.2)', '#f59e0b'], PRODUCTO: ['rgba(245,158,11,0.2)', '#fbbf24'],
  SERVICIO: ['rgba(20,184,166,0.2)', '#2dd4bf'], INGRESO: ['rgba(16,185,129,0.18)', '#34d399'], EGRESO: ['rgba(248,113,113,0.18)', '#f87171'],
  DEUDA: ['rgba(248,113,113,0.2)', '#f87171'],
};
// Nivel 1 CONCEPTO (color del badge). SERVPEN = Servicios/Penalidades (etiqueta única; el TIPO distingue).
const CONCEPTO_LABEL: Record<string, string> = { HOSPEDAJE: 'Hospedaje', PRODUCTOS: 'Productos', SERVPEN: 'Servicios/Penalidades', AJUSTES: 'Ajustes', SERVICIOS: 'Servicios/Penalidades', PENALIDADES: 'Servicios/Penalidades' };
const CONCEPTO_COLOR: Record<string, [string, string]> = {
  HOSPEDAJE: ['rgba(59,130,246,0.18)', '#60a5fa'], PRODUCTOS: ['rgba(245,158,11,0.2)', '#fbbf24'], SERVPEN: ['rgba(20,184,166,0.2)', '#2dd4bf'],
  AJUSTES: ['rgba(148,163,184,0.2)', '#cbd5e1'], SERVICIOS: ['rgba(20,184,166,0.2)', '#2dd4bf'], PENALIDADES: ['rgba(20,184,166,0.2)', '#2dd4bf'],
};
// Nivel 2 TIPO (color + etiqueta bonita del badge). Claves = strings que emite el backend.
const TIPO2_LABEL: Record<string, string> = {
  'CHECK-IN': 'Check-in', 'EARLY CHECK-IN': 'Early Check-in', 'RENOVACIÓN': 'Renovación', 'RESERVA': 'Reserva',
  'VENTA DIRECTA': 'Venta directa', 'ROOM SERVICE': 'Room Service', 'FRIGOBAR': 'Frigobar',
  'INGRESO': 'Ingreso', 'EGRESO': 'Egreso', 'ENTREGA DE VUELTO': 'Entrega de vuelto', 'VUELTO PENDIENTE': 'Vuelto pendiente',
  'VENTA EXTRAORDINARIA': 'Venta extraordinaria', 'TIEMPO EXTRA': 'Tiempo extra', 'SERVICIO': 'Servicio', 'PENALIDAD': 'Penalidad',
};
const TIPO2_COLOR: Record<string, [string, string]> = {
  'CHECK-IN': ['rgba(59,130,246,0.18)', '#60a5fa'], 'EARLY CHECK-IN': ['rgba(99,102,241,0.2)', '#a5b4fc'], 'RENOVACIÓN': ['rgba(245,158,11,0.2)', '#fbbf24'], 'RESERVA': ['rgba(148,163,184,0.2)', '#cbd5e1'],
  'VENTA DIRECTA': ['rgba(245,158,11,0.18)', '#fbbf24'], 'ROOM SERVICE': ['rgba(20,184,166,0.2)', '#2dd4bf'], 'FRIGOBAR': ['rgba(6,182,212,0.2)', '#22d3ee'],
  'INGRESO': ['rgba(16,185,129,0.18)', '#34d399'], 'EGRESO': ['rgba(248,113,113,0.18)', '#f87171'], 'ENTREGA DE VUELTO': ['rgba(167,139,250,0.2)', '#c4b5fd'], 'VUELTO PENDIENTE': ['rgba(245,158,11,0.2)', '#f59e0b'],
  'VENTA EXTRAORDINARIA': ['rgba(244,63,94,0.2)', '#fb7185'], 'TIEMPO EXTRA': ['rgba(244,63,94,0.2)', '#fb7185'], 'SERVICIO': ['rgba(20,184,166,0.2)', '#2dd4bf'], 'PENALIDAD': ['rgba(244,63,94,0.2)', '#fb7185'],
};
function tipoLabel2(t: string): string {
  return TIPO2_LABEL[t] ?? (t ? t.charAt(0) + t.slice(1).toLowerCase() : t);
}
/** Concepto (nivel 1) de un movimiento: usa el del backend o lo deriva del type legado. */
function conceptoOf(m: { concepto?: string; type: string; unregistered?: boolean }): string {
  if (m.concepto) return m.concepto === 'SERVICIOS' || m.concepto === 'PENALIDADES' ? 'SERVPEN' : m.concepto;
  if (m.type === 'HOSPEDAJE' || m.type === 'RENOVACION') return 'HOSPEDAJE';
  if (m.type === 'PRODUCTO') return m.unregistered ? 'AJUSTES' : 'PRODUCTOS';
  if (m.type === 'SERVICIO' || m.type === 'PENALTY') return 'SERVPEN';
  return 'AJUSTES'; // INGRESO/EGRESO/DEUDA
}
function tipoOf(m: { tipo?: string; type: string }): string { return m.tipo || m.type; }

@Component({
  selector: 'app-cash-movements-page',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, InputNumberModule, InputTextModule, SelectModule, DatePickerModule, RouterLink],
  template: `
    <section class="wrap">
      @if (loading()) { <p class="muted">Cargando…</p> }
      @else if (detail()) {
        @let d = detail()!;
        @if (auditGateBlocked()) {
          <div class="audit-gate">
            <div class="ag-card">
              <div class="ag-ico"><i class="pi pi-shield"></i></div>
              <h3>Auditoría requerida</h3>
              <p>Para ver y auditar los movimientos de la <b>Caja #{{ d.session.number ?? '—' }}</b> debes iniciar la auditoría.</p>
              <p class="ag-note">Solo puedes tener <b>una auditoría en proceso a la vez</b>. Puedes salir y retomarla luego sin perder el avance.</p>
              <button class="ag-btn" [disabled]="busy()" (click)="doAudit('START')"><i class="pi pi-play"></i> Iniciar auditoría</button>
              <button class="ag-link" (click)="goBack()">Volver sin auditar</button>
            </div>
          </div>
        }
        <header class="head">
          <div>
            <h1>Movimientos — Caja #{{ d.session.number ?? '—' }} <span class="audit-badge"><i class="pi pi-shield"></i> Vista de auditoría</span></h1>
            <p class="turno">{{ diaTurno(d.session.openedAt) }} · {{ d.session.openedAt | date: 'dd/MM HH:mm' }} — {{ d.session.closedAt ? (d.session.closedAt | date: 'HH:mm') : 'En curso' }} · {{ d.session.openedByName }}
              <span class="stpill" [class.open]="d.session.status === 'OPEN'" [class.adj]="d.session.status === 'AJUSTADA'">{{ estadoLabel(d.session.status) }}</span>
            </p>
          </div>
          <div class="dactions">
            <button class="mini" (click)="verCuadre(d)"><i class="pi pi-print"></i> Ver ticket</button>
            <button class="mini" (click)="exportMovs(d, 'xlsx')"><i class="pi pi-file-excel"></i> XLSX</button>
            <button class="mini" (click)="exportMovs(d, 'csv')"><i class="pi pi-file"></i> CSV</button>
            @if (d.session.status !== 'OPEN' && canReopen) { <button class="mini warn" (click)="reopen(d.session.id)"><i class="pi pi-replay"></i> Reabrir</button> }
          </div>
        </header>

        <!-- Auditoría administrativa (Fase B): estado + quién/cuándo + acciones -->
        @if (d.session.status !== 'OPEN') {
          <div class="auditbar {{ audClass(d.session.auditStatus) }}">
            <div class="ab-l">
              <span class="ab-lbl"><i class="pi pi-shield"></i> Auditoría</span>
              <span class="apill {{ audClass(d.session.auditStatus) }}">{{ audLabel(d.session.auditStatus) }}</span>
              @if (d.session.auditedByName) { <span class="ab-by">{{ d.session.auditedByName }} · {{ d.session.auditedAt | date: 'dd/MM HH:mm' }}</span> }
            </div>
            @if (canEdit) {
              <div class="ab-actions">
                @if (d.session.auditStatus === 'PENDIENTE') { <button class="mini" [disabled]="busy()" (click)="doAudit('START')"><i class="pi pi-play"></i> Iniciar auditoría</button> }
                @if (d.session.auditStatus === 'EN_PROCESO' || d.session.auditStatus === 'OBSERVADA') {
                  <button class="mini warn" [disabled]="busy()" (click)="doAudit('OBSERVE')"><i class="pi pi-flag"></i> Marcar Observada</button>
                  <button class="mini ok" [disabled]="busy()" (click)="doAudit('FINALIZE')"><i class="pi pi-check"></i> Finalizar auditoría</button>
                }
                @if (d.session.auditStatus === 'AUDITADA') { <button class="mini" [disabled]="busy()" (click)="doAudit('START')"><i class="pi pi-replay"></i> Reabrir auditoría</button> }
              </div>
            }
          </div>
          @if (d.session.auditStatus === 'OBSERVADA' && d.session.auditObservation) {
            <div class="ab-obs"><i class="pi pi-exclamation-triangle"></i> {{ d.session.auditObservation }}</div>
          }
        }

        <!-- Resumen del turno -->
        <div class="cards">
          <div class="mc total"><span>TOTAL RECAUDADO</span><strong>S/ {{ d.methodBar.total | number: '1.2-2' }}</strong></div>
          <div class="mc blue"><span>Hospedaje</span><strong>S/ {{ d.cards.ventasHospedaje | number: '1.2-2' }}</strong></div>
          <div class="mc brown"><span>Productos</span><strong>S/ {{ d.cards.ventasProductos | number: '1.2-2' }}</strong></div>
          <div class="mc teal"><span>Servicios / Penalidades</span><strong>S/ {{ d.cards.serviciosOtros | number: '1.2-2' }}</strong></div>
          @if (d.reservas && d.reservas.count > 0) {
            <!-- FASE 2 · recaudación anticipada de reservas (no es venta de hospedaje: al check-in se acredita sin volver a contarse). -->
            <div class="mc purple" title="Anticipos y abonos de reservas cobrados en este turno, menos devoluciones"><span>Reservas / anticipos</span><strong>S/ {{ d.reservas.total | number: '1.2-2' }}</strong>
              @if (d.reservas.devoluciones > 0) { <em>+{{ d.reservas.ingresos | number: '1.2-2' }} · −{{ d.reservas.devoluciones | number: '1.2-2' }} dev.</em> } @else { <em>{{ d.reservas.count }} movimiento(s)</em> }</div>
          }
          <button class="mc red clickable" (click)="deudasVisible = true" [disabled]="!(d.deudas?.length)">
            <span>Deudas pendientes @if (d.deudas?.length) { <i class="pi pi-external-link"></i> }</span>
            <strong>S/ {{ d.cards.deudasPendientes | number: '1.2-2' }}</strong>
            @if (d.deudas?.length) { <em>{{ d.deudas!.length }} obligación(es)</em> }
          </button>
          <button class="mc purple clickable" (click)="ajustesVisible = true">
            <span>Ajustes de caja <i class="pi pi-external-link"></i></span>
            <strong>{{ d.cards.ajustes >= 0 ? '+' : '' }}S/ {{ d.cards.ajustes | number: '1.2-2' }}</strong>
            <em>Ver composición</em>
          </button>
          @if (regsTotal(d) > 0) {
            <button class="mc amber clickable" (click)="setAjustesFilter('REG')">
              <span>Regularizaciones <i class="pi pi-filter"></i></span>
              <strong>S/ {{ (d.regularizaciones!.cobradas.amount + d.regularizaciones!.noCobradas.amount + d.regularizaciones!.porVerificar.amount) | number: '1.2-2' }}</strong>
              <em><b class="ok">{{ d.regularizaciones!.cobradas.count }} cobr.</b> · <b class="warn">{{ d.regularizaciones!.noCobradas.count }} no cobr.</b> · <b class="pend">{{ d.regularizaciones!.porVerificar.count }} x verif.</b></em>
            </button>
          }
        </div>

        <!-- Cobros por método -->
        <section class="mblock">
          <h3><i class="pi pi-wallet"></i> Cobros por método</h3>
          <div class="mcards">
            @for (mm of methodCards; track mm.key) {
              <div class="mcard"><span>{{ mm.label }}</span><strong [style.color]="mm.color">S/ {{ methodAmount(d, mm.key) | number: '1.2-2' }}</strong></div>
            }
          </div>
        </section>

        <!-- Auditoría de efectivo: caja chica + conciliación -->
        <div class="audit2">
          <section class="ablock">
            <h3><i class="pi pi-briefcase"></i> Caja chica</h3>
            <div class="kv"><span>Recibida al abrir</span><b>S/ {{ d.session.openingAmount | number: '1.2-2' }}</b></div>
            <div class="kv"><span>Dejada al cerrar</span><b>{{ d.session.pettyCashLeft != null ? ('S/ ' + (d.session.pettyCashLeft | number: '1.2-2')) : '—' }}</b></div>
            <p class="note"><i class="pi pi-info-circle"></i> La caja chica no es recaudación ni afecta el efectivo esperado a entregar. Se separa antes del conteo por denominaciones.</p>
          </section>
          <section class="ablock">
            <h3><i class="pi pi-balance-scale"></i> Conciliación de efectivo</h3>
            <div class="kv"><span>Efectivo por ventas</span><b>S/ {{ efectivoVentas(d) | number: '1.2-2' }}</b></div>
            <div class="kv"><span>Ajustes que afectan efectivo <button class="lnk" (click)="ajustesVisible = true">Ver detalle</button></span><b [class.pos]="ajusteEfectivo(d) > 0" [class.neg]="ajusteEfectivo(d) < 0">{{ ajusteEfectivo(d) >= 0 ? '+' : '' }}S/ {{ ajusteEfectivo(d) | number: '1.2-2' }}</b></div>
            <div class="kv strong"><span>Efectivo esperado</span><b>S/ {{ esperadoEntregar(d) | number: '1.2-2' }}</b></div>
            <div class="kv"><span>Efectivo contado / declarado</span><b>{{ d.session.closingAmount != null ? ('S/ ' + (d.session.closingAmount | number: '1.2-2')) : '— (en curso)' }}</b></div>
            @if (diferencia(d) !== null) {
              <div class="kv diff" [class.pos]="diferencia(d)! > 0" [class.neg]="diferencia(d)! < 0" [class.ok]="diferencia(d) === 0">
                <span>Diferencia vs esperado</span><b>{{ cuadreLabel(diferencia(d)!) }}</b>
              </div>
            }
            @if (canEdit && recon() && recon()!.pendingDifference > 0) { <button class="mini" style="margin-top:.5rem" (click)="openVnr()"><i class="pi pi-plus"></i> Regularizar venta no registrada</button> }
          </section>
        </div>

        <!-- Conciliación de medios virtuales -->
        @if (vaudit(); as va) {
          @if (va.esperado.total > 0) {
            <section class="ablock virt">
              <h3><i class="pi pi-qrcode"></i> Conciliación de medios virtuales
                <button class="mini" style="margin-left:auto" (click)="openAudit()"><i class="pi pi-verified"></i> Auditar medios de pago virtuales</button>
              </h3>
              <div class="mcards">
                @for (mm of methodCards; track mm.key) {
                  @if (mm.key !== 'CASH' && (va.esperado.byMethod[mm.key] || 0) > 0) {
                    <div class="mcard"><span>{{ mm.label }}</span><strong [style.color]="mm.color">S/ {{ va.esperado.byMethod[mm.key] | number: '1.2-2' }}</strong></div>
                  }
                }
                <div class="mcard"><span>Total virtual esperado</span><strong>S/ {{ va.esperado.total | number: '1.2-2' }}</strong></div>
              </div>
              <div class="vsum">
                <span class="ok">Verificado: S/ {{ va.summary.verifiedAmount | number: '1.2-2' }} ({{ va.summary.verifiedOps }} ops)</span>
                <span class="pend">Pendiente: S/ {{ va.summary.pendingAmount | number: '1.2-2' }}</span>
                @if (va.summary.sinCodigoCount > 0) { <span class="warn">Sin código: {{ va.summary.sinCodigoCount }}</span> }
                @if (va.summary.duplicateCount > 0) { <span class="warn">Duplicados: {{ va.summary.duplicateCount }}</span> }
                <span class="diff" [class.ok]="va.summary.difference === 0">Diferencia: {{ vDiffLabel(va.summary.difference) }}</span>
              </div>
              <p class="note"><i class="pi pi-info-circle"></i> Los pagos virtuales no afectan el arqueo físico de efectivo.</p>
            </section>
          }
        }

        <div class="filters">
          <label>Concepto: <p-select [options]="conceptoFilterOpts" optionLabel="label" optionValue="value" [ngModel]="conceptoFilter()" (ngModelChange)="onConceptoFilter($event)" styleClass="flt-sm" /></label>
          <label>Tipo: <p-select [options]="tipoFilterOpts()" optionLabel="label" optionValue="value" [ngModel]="tipoFilter()" (ngModelChange)="tipoFilter.set($event)" styleClass="flt-sm" /></label>
          <label>Método: <p-select [options]="methodFilterOpts" optionLabel="label" optionValue="value" [ngModel]="methodFilter()" (ngModelChange)="methodFilter.set($event)" styleClass="flt-sm" /></label>
          <span class="count">Mostrando {{ filteredMovements().length }} de {{ d.movements.length }} movimientos</span>
        </div>

        <div class="tbl-wrap">
          <table class="tbl">
            <thead><tr><th>Hora</th><th class="c">Hab.</th><th>Concepto</th><th>Tipo</th><th>Descripción</th><th class="r">Monto</th><th class="c">Método</th><th class="c">Estado</th><th class="c">Acción</th></tr></thead>
            <tbody>
              @for (m of filteredMovements(); track m.id) {
                <tr [class.anulado]="m.status === 'ANULADO'" [class.deuda]="m.type === 'DEUDA'">
                  <td>{{ m.time | date: 'HH:mm' }}</td>
                  <td class="c">{{ m.room || '—' }}</td>
                  <td><span class="tbadge" [style.background]="conceptoBg(conceptoOf(m))" [style.color]="conceptoFg(conceptoOf(m))">{{ conceptoLabel(conceptoOf(m)) }}</span></td>
                  <td><span class="tbadge" [style.background]="tipoBg(tipoOf(m))" [style.color]="tipoFg(tipoOf(m))">{{ tipoLabel(tipoOf(m)) }}</span></td>
                  <td>{{ m.description }}@if (m.modality === 'INCLUIDO') { <span class="inc-tag">INCLUIDO</span> } @else if (m.courtesy) { <span class="cort-tag">CORTESÍA</span> }</td>
                  <td class="r">S/ {{ m.amount | number: '1.2-2' }}</td>
                  <td class="c">{{ methodLabel(m.method) }}</td>
                  <td class="c">
                    @if (m.type === 'DEUDA') { <span class="est warn">Pendiente</span> }
                    @else if (m.unregistered && m.verify) { <span class="est" [class]="verifyClass(m.verify)">{{ verifyLabel(m.verify) }}</span> }
                    @else { <span class="est" [class.anul]="m.status === 'ANULADO'">{{ m.status }}</span> }
                  </td>
                  <td class="c nowrap">
                    @if (m.type === 'DEUDA') {
                      @if (canEdit) { <button class="lnk green" (click)="openRegularize(m)">Regularizar</button> }
                    } @else {
                      <button class="lnk" (click)="verMovimiento(m)">Ver</button>
                      @if (m.type === 'RESERVA') {
                        <!-- FASE 2 · pagos de reservas: se anulan/corrigen desde la reserva (con autorización y motivo), no aquí. -->
                        @if (m.reservationId) { <a class="lnk" [routerLink]="['/operations/reservas', m.reservationId]" title="Anular o corregir desde la reserva">Ver reserva</a> }
                      } @else if (canEdit && m.status === 'NORMAL') {
                        <button class="lnk red" (click)="anular(m)">Anular</button>
                        <button class="lnk" (click)="openCorrect(m)">Corregir</button>
                      }
                    }
                  </td>
                </tr>
              } @empty { <tr><td colspan="9" class="empty">Sin movimientos.</td></tr> }
            </tbody>
          </table>
        </div>
      } @else { <p class="muted">No se pudo cargar la caja.</p> }
    </section>

    <!-- Corregir movimiento -->
    <p-dialog [(visible)]="correctVisible" [modal]="true" header="Corregir movimiento" [style]="{ width: '34rem', maxWidth: '97vw' }">
      @if (correctTarget(); as m) {
        <p class="muted">{{ m.description }}</p>
        @if (m.saleId) {
          @if (correctLoadingPays()) { <p class="muted sm">Cargando venta…</p> }
          <!-- LÍNEAS: cambiar el producto de una línea (mismo o distinto precio); no se corrige la cantidad -->
          <div class="cpwrap">
            <div class="cphead"><span>Líneas de la venta</span></div>
            <p class="muted sm">Puedes cambiar un producto por otro (aunque tenga distinto precio); el importe y el total se recalculan y debes ajustar el desglose de pago. La cantidad no se modifica aquí.</p>
            @for (it of correctItems(); track it.id) {
              <div class="clrow2">
                <span class="cl-desc">{{ it.quantity }}× {{ it.description }} · S/ {{ it.unitPrice | number:'1.2-2' }}</span>
                @if (it.productId) {
                  <p-select [options]="swapOptions(it)" optionLabel="label" optionValue="value" [(ngModel)]="it.newProductId" appendTo="body" placeholder="Cambiar producto" styleClass="w sm" />
                } @else { <span class="muted sm">—</span> }
              </div>
            }
          </div>
          <!-- HABITACIÓN / ORIGEN -->
          <div class="cpwrap">
            <div class="cphead"><span>Habitación / origen</span></div>
            <p-select [options]="correctStays()" optionLabel="label" optionValue="value" [ngModel]="correctStayId() ?? ''" (ngModelChange)="correctStayId.set($event || null)" appendTo="body" placeholder="Mantener habitación" styleClass="w" />
          </div>
          <!-- PAGOS: método + código; el desglose conserva lo cobrado -->
          <div class="cpwrap">
            <div class="cphead"><span>Desglose de pago</span><button class="lnk" (click)="addCorrectPay()"><i class="pi pi-plus"></i> Añadir</button></div>
            @for (p of correctPays(); track $index; let i = $index) {
              <div class="cprow">
                <p-select [options]="methodEditOpts" optionLabel="label" optionValue="value" [(ngModel)]="p.method" appendTo="body" styleClass="w sm" />
                <p-inputNumber [(ngModel)]="p.amount" mode="decimal" [minFractionDigits]="2" [min]="0" placeholder="Monto" inputStyleClass="amt" />
                <button class="del" (click)="removeCorrectPay(i)"><i class="pi pi-times"></i></button>
              </div>
              @if (p.method !== 'CASH') { <input class="cpcode" pInputText [(ngModel)]="p.reference" placeholder="Código de operación (obligatorio)" /> }
            }
            @if (correctSwapDelta() !== 0) {
              <p class="muted sm">El cambio de producto ajusta el total a <b>S/ {{ correctTargetTotal() | number:'1.2-2' }}</b> (diferencia {{ correctSwapDelta() > 0 ? '+' : '' }}{{ correctSwapDelta() | number:'1.2-2' }}). Ajusta el desglose para que sume ese total.</p>
            }
            <div class="cpsum" [class.bad]="(correctPaysSum() - correctTargetTotal()) > 0.01 || (correctTargetTotal() - correctPaysSum()) > 0.01">
              <span>Suma del desglose</span><b>S/ {{ correctPaysSum() | number:'1.2-2' }} / S/ {{ correctTargetTotal() | number:'1.2-2' }}</b>
            </div>
            @if (correctPaysError()) { <p class="cperr"><i class="pi pi-exclamation-triangle"></i> {{ correctPaysError() }}</p> }
          </div>
        } @else {
          <div class="form">
            <label>Tipo</label><p-select [options]="movTypeOpts" optionLabel="label" optionValue="value" [(ngModel)]="correctMovType" styleClass="w" />
            <label>Monto</label><p-inputNumber [(ngModel)]="correctMovAmount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />
            <label>Concepto</label><input pInputText [(ngModel)]="correctMovConcept" />
          </div>
        }
        <div class="form"><label>Motivo de la corrección (auditoría) *</label><input pInputText [(ngModel)]="correctReason" placeholder="Ej. método de pago mal registrado" /></div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="correctVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="busy()" (onClick)="doCorrect()" />
      </ng-template>
    </p-dialog>

    <!-- Anular por línea: ¿qué desea anular? -->
    <p-dialog [(visible)]="voidChoiceVisible" [modal]="true" header="¿Qué desea anular?" [style]="{ width: '30rem', maxWidth: '96vw' }">
      @if (voidTarget(); as m) {
        <p class="muted sm">Esta venta tiene {{ voidSiblings() }} líneas. Elige qué anular; el resto queda intacto.</p>
        <label class="vopt" [class.on]="voidChoice === 'LINE'">
          <input type="radio" name="voidc" value="LINE" [(ngModel)]="voidChoice" />
          <span><b>Solo esta línea</b><br><span class="muted sm">{{ m.description }} · S/ {{ m.amount | number:'1.2-2' }}</span></span>
        </label>
        <label class="vopt" [class.on]="voidChoice === 'ALL'">
          <input type="radio" name="voidc" value="ALL" [(ngModel)]="voidChoice" />
          <span><b>Toda la operación</b><br><span class="muted sm">Anula la venta completa</span></span>
        </label>
        <p class="muted sm" style="margin-top:.4rem"><i class="pi pi-info-circle"></i> Esta línea se conservará para auditoría y se revertirá su efecto económico y de inventario según corresponda.</p>
        <div class="form"><label>Motivo (auditoría) *</label><input pInputText [(ngModel)]="voidReason" placeholder="Ej. producto registrado por error" /></div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="voidChoiceVisible = false" />
        <p-button label="Anular" icon="pi pi-times" severity="danger" [loading]="busy()" (onClick)="confirmVoidChoice()" />
      </ng-template>
    </p-dialog>

    <!-- Regularizar venta no registrada -->
    <p-dialog [(visible)]="vnrVisible" [modal]="true" header="Regularizar venta no registrada" [style]="{ width: '30rem', maxWidth: '96vw' }">
      <div class="form">
        <p class="muted">Reclasifica parte del sobrante del turno. No duplica efectivo ni modifica el cierre. Puede ser una venta de producto (descuenta inventario) o un concepto libre (servicio, penalidad, etc.).</p>
        <label>Concepto</label><p-select [options]="vnrConcepts" optionLabel="label" optionValue="value" [(ngModel)]="vnrForm.concept" (onChange)="onVnrConcept()" appendTo="body" styleClass="w" />
        @if (vnrForm.concept === 'PRODUCTO') {
          <label>Producto</label><p-select [options]="vnrProducts()" optionLabel="name" optionValue="id" [(ngModel)]="vnrForm.productId" (onChange)="recalcVnrAmount()" [filter]="true" filterBy="name" placeholder="Elegir producto" appendTo="body" styleClass="w" />
          <label>Cantidad</label><p-inputNumber [(ngModel)]="vnrForm.quantity" [min]="1" [showButtons]="true" (onInput)="recalcVnrAmount()" (onBlur)="recalcVnrAmount()" styleClass="w" />
        }
        <label>Importe (S/){{ vnrForm.concept === 'PRODUCTO' ? ' — se autocalcula (editable)' : '' }}</label><p-inputNumber [(ngModel)]="vnrForm.amount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />
        <label>{{ vnrForm.concept === 'PRODUCTO' ? 'Observación' : 'Detalle / motivo' }}</label><input pInputText [(ngModel)]="vnrForm.note" maxlength="200" [placeholder]="vnrForm.concept === 'PRODUCTO' ? 'Opcional' : 'Explica el porqué del sobrante (ej. cobro de penalidad por daño)'" />
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="vnrVisible = false" />
        <p-button label="Regularizar" icon="pi pi-check" [loading]="busy()" (onClick)="saveVnr()" />
      </ng-template>
    </p-dialog>

    <!-- VER detalle de movimiento -->
    <p-dialog [(visible)]="detailModalVisible" [modal]="true" [style]="{ width: '38rem', maxWidth: '96vw' }" header="Detalle del movimiento">
      @if (movDetail(); as x) {
        <div class="vdet">
          <div class="vrow"><span>Fecha / hora</span><b>{{ x.time | date: 'dd/MM/yyyy HH:mm' }}</b></div>
          <div class="vrow"><span>Caja</span><b>#{{ x.sessionNumber ?? '—' }}</b></div>
          <div class="vrow"><span>Registrado por</span><b>{{ x.user || '—' }}</b></div>
          @if (x.kind === 'SALE') {
            @if (x.room) { <div class="vrow"><span>Habitación</span><b>{{ x.room }}</b></div> }
            @if (x.guest) { <div class="vrow"><span>Cliente</span><b>{{ x.guest }}</b></div> }
            @if (x.folio) { <div class="vrow"><span>Folio</span><b>{{ x.folio }}</b></div> }
            @if (x.unregistered) { <div class="vrow"><span>Tipo</span><b class="tag amber">Venta no registrada · {{ verifyLabel(x.verifyStatus || '') }}</b></div> }
            <div class="vrow"><span>Estado</span><b>{{ x.status }}</b></div>
            <div class="vsub">Productos / servicios</div>
            <table class="vtbl"><thead><tr><th>Descripción</th><th class="c">Cant.</th><th class="r">P.Unit</th><th class="r">Subtotal</th></tr></thead>
              <tbody>@for (it of x.items || []; track $index) { <tr><td>{{ it.description }}</td><td class="c">{{ it.quantity }}</td><td class="r">S/ {{ it.unitPrice | number:'1.2-2' }}</td><td class="r">S/ {{ it.subtotal | number:'1.2-2' }}</td></tr> }</tbody>
              <tfoot><tr><td colspan="3" class="r">Total</td><td class="r"><b>S/ {{ x.total | number:'1.2-2' }}</b></td></tr></tfoot>
            </table>
            @if (x.payments?.length) {
              <div class="vsub">Pagos</div>
              @for (p of x.payments!; track $index) {
                <div class="vrow"><span>{{ methodLabel(p.method) }} @if (p.code) { · cód. {{ p.code }} }</span><b>S/ {{ p.amount | number:'1.2-2' }}</b></div>
                @if (p.commission) { <div class="vrow sub"><span>↳ Cobrado en POS (neto + comisión {{ p.commissionPct }}%)</span><b>S/ {{ p.grossCharged | number:'1.2-2' }}</b></div> }
              }
            }
          } @else if (x.reservation) {
            @if (x.reservation; as rv) {
              <!-- FASE 2 · movimiento generado por una reserva/anticipo/devolución -->
              <div class="vrow"><span>Concepto / Tipo</span><b>Hospedaje · Reserva</b></div>
              <div class="vrow"><span>Operación</span><b>{{ rv.kindLabel }}</b></div>
              <div class="vrow"><span>Reserva</span><b>{{ rv.code || '—' }} · {{ rv.client || '—' }}</b></div>
              <div class="vrow"><span>Monto</span><b [class.neg]="x.type === 'OUT'">{{ x.type === 'OUT' ? '-' : '' }}S/ {{ x.amount | number:'1.2-2' }}</b></div>
              <div class="vrow"><span>Método</span><b>{{ methodLabel(rv.method || x.method || 'CASH') }}</b></div>
              @if (x.reference) { <div class="vrow"><span>N° operación</span><b>{{ x.reference }}</b></div> }
              <div class="vrow"><span>Registrado por</span><b>{{ rv.registeredBy || '—' }}</b></div>
              <div class="vrow"><span>Recibido por (responsable)</span><b>{{ rv.receivedBy || '—' }}</b></div>
              @if (rv.linkModeLabel) { <div class="vrow"><span>Vínculo con caja</span><b>{{ rv.linkModeLabel }}</b></div> }
              @if (rv.regularizationReason) { <div class="vrow"><span>Motivo de regularización</span><b>{{ rv.regularizationReason }}</b></div> }
              <div class="vrow"><span>Estado</span><b [class.neg]="x.status === 'ANULADO'">{{ x.status }}</b></div>
              @if (x.status === 'ANULADO') { <div class="vrow"><span>Anulado por</span><b>{{ x.voidedBy || '—' }} · {{ x.voidReason || 's/motivo' }}</b></div> }
              @if (rv.reservationId) { <div class="vrow"><span></span><b><a class="lnk" [routerLink]="['/operations/reservas', rv.reservationId]">Ir a la reserva (anular / corregir)</a></b></div> }
            }
          } @else {
            <div class="vrow"><span>Tipo</span><b>{{ x.type === 'IN' ? 'Ingreso' : 'Egreso' }}</b></div>
            <div class="vrow"><span>Concepto</span><b>{{ x.concept }}</b></div>
            <div class="vrow"><span>Monto</span><b>S/ {{ x.amount | number:'1.2-2' }}</b></div>
            <div class="vrow"><span>Método</span><b>{{ methodLabel(x.method || 'CASH') }}</b></div>
            @if (x.reference) { <div class="vrow"><span>Comprobante</span><b>{{ x.reference }}</b></div> }
            @if (x.note) { <div class="vrow"><span>Observación</span><b>{{ x.note }}</b></div> }
            <div class="vrow"><span>Estado</span><b [class.neg]="x.status === 'ANULADO'">{{ x.status }}</b></div>
            @if (x.status === 'ANULADO') { <div class="vrow"><span>Anulado por</span><b>{{ x.voidedBy || '—' }} · {{ x.voidReason || 's/motivo' }}</b></div> }
          }
          <div class="vsub">Historial de intervenciones</div>
          @if (x.history.length) {
            @for (h of x.history; track h.id) {
              <div class="vhist"><span class="ht">{{ histLabel(h.type) }}</span><span class="hd">{{ h.createdAt | date: 'dd/MM HH:mm' }} · {{ h.user || '—' }}</span>
                @if (h.reason) { <span class="hr">{{ h.reason }}</span> }
                <span class="hj">{{ histChange(h) }}</span>
              </div>
            }
          } @else { <p class="muted sm">Sin correcciones ni anulaciones.</p> }
        </div>
      } @else { <p class="muted">Cargando…</p> }
      <ng-template pTemplate="footer"><p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="detailModalVisible = false" /></ng-template>
    </p-dialog>

    <!-- DEUDAS pendientes al cierre -->
    <p-dialog [(visible)]="deudasVisible" [modal]="true" [style]="{ width: '46rem', maxWidth: '97vw' }" header="Deudas pendientes al cierre">
      @if (detail(); as d) {
        <p class="muted sm">Snapshot de obligaciones del turno al momento del cierre. Aunque se cobren después, permanecen como pendientes de este turno para auditoría.</p>
        <table class="vtbl">
          <thead><tr><th>Hora</th><th>Hab.</th><th>Tipo</th><th>Concepto</th><th>Folio</th><th class="c">Estado</th><th class="r">Importe</th></tr></thead>
          <tbody>
            @for (x of d.deudas || []; track x.saleId) {
              <tr>
                <td>{{ x.time | date: 'HH:mm' }}</td><td>{{ x.room || '—' }}</td>
                <td><span class="tbadge" [style.background]="typeBg(x.tipo)" [style.color]="typeFg(x.tipo)">{{ deudaTipo(x.tipo) }}</span></td>
                <td>{{ x.concepto }}</td><td>{{ x.folio || '—' }}</td>
                <td class="c"><span class="est" [class]="x.estado === 'NO_COBRADA' || x.estado === 'SIN_REGISTRAR' ? 'warn' : 'pend'">{{ deudaEstado(x.estado) }}</span></td>
                <td class="r">S/ {{ x.importe | number: '1.2-2' }}</td>
              </tr>
            } @empty { <tr><td colspan="7" class="empty">Sin deudas pendientes.</td></tr> }
          </tbody>
          <tfoot><tr><td colspan="6" class="r">Total pendiente</td><td class="r"><b>S/ {{ d.cards.deudasPendientes | number: '1.2-2' }}</b></td></tr></tfoot>
        </table>
      }
      <ng-template pTemplate="footer"><p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="deudasVisible = false" /></ng-template>
    </p-dialog>

    <!-- Regularizar / cobrar deuda -->
    <p-dialog [(visible)]="regVisible" [modal]="true" header="Regularizar deuda" [style]="{ width: '32rem', maxWidth: '97vw' }">
      @if (regTarget(); as m) {
        <p class="muted sm">{{ m.description }}@if (m.room) { · Hab. {{ m.room }} }</p>
        <div class="form">
          <label>Importe a regularizar (S/)</label>
          <p-inputNumber [(ngModel)]="regAmount" mode="currency" currency="PEN" locale="es-PE" [min]="0" styleClass="w" />

          <label>¿Cuándo se recibió realmente el pago?</label>
          <div class="modes">
            <label class="mode"><input type="radio" name="regmode" value="HISTORICAL" [(ngModel)]="regMode" /> Ya fue pagado en el turno original</label>
            <label class="mode"><input type="radio" name="regmode" value="NOW" [(ngModel)]="regMode" /> Lo estoy cobrando ahora</label>
          </div>

          @if (regMode === 'HISTORICAL') {
            <label>Caja / turno original</label>
            <p-select [options]="cajaOpts()" optionLabel="label" optionValue="value" [(ngModel)]="regTargetSession" [filter]="true" filterBy="label" placeholder="Elegir la caja donde ocurrió" appendTo="body" styleClass="w" [loading]="cajasLoading()" />
            <label>Fecha y hora del pago</label>
            <p-datepicker [(ngModel)]="regPaidAt" [showTime]="true" hourFormat="12" dateFormat="dd/mm/yy" appendTo="body" styleClass="w" [showIcon]="true" />
          }

          <label>Medio de pago</label>
          <p-select [options]="methodEditOpts" optionLabel="label" optionValue="value" [(ngModel)]="regMethod" (onChange)="onRegMethod()" appendTo="body" styleClass="w" />
          @if (regNeedsCode()) {
            <label>Código de verificación / operación</label>
            <input pInputText [(ngModel)]="regCode" placeholder="N° de operación (obligatorio)" />
          }
          <label>Observación (opcional)</label>
          <input pInputText [(ngModel)]="regNote" maxlength="200" placeholder="Ej. pago al ingreso por Yape, no registrado en caja" />

          @if (regMode === 'HISTORICAL') {
            <p class="infobox"><i class="pi pi-info-circle"></i> Esta acción ajusta la caja y turno originales para fines de auditoría. <b>No se sumará dinero al turno actual.</b></p>
          } @else {
            <p class="infobox now"><i class="pi pi-wallet"></i> El pago ingresará al <b>turno abierto actual</b> con la fecha de hoy.</p>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="regVisible = false" />
        <p-button [label]="regMode === 'HISTORICAL' ? 'Regularizar pago histórico' : 'Registrar cobro'" icon="pi pi-check" [loading]="busy()" [disabled]="!regCanSave()" (onClick)="doRegularize()" />
      </ng-template>
    </p-dialog>

    <!-- Composición de Ajustes de caja -->
    <p-dialog [(visible)]="ajustesVisible" [modal]="true" [style]="{ width: '42rem', maxWidth: '97vw' }" header="Ajustes de caja — composición">
      @if (detail(); as d) {
        <div class="recon-grid" style="margin-bottom:.7rem">
          <div><span>Ingresos</span><strong class="pos">+S/ {{ d.methodBar.ingresos | number: '1.2-2' }}</strong></div>
          <div><span>Egresos</span><strong class="neg">-S/ {{ d.methodBar.egresos | number: '1.2-2' }}</strong></div>
          <div><span>Neto (afecta efectivo)</span><strong>{{ ajusteEfectivo(d) >= 0 ? '+' : '' }}S/ {{ ajusteEfectivo(d) | number: '1.2-2' }}</strong></div>
        </div>
        <p class="muted sm">Los ajustes son movimientos económicos del turno (ingresos, egresos, vuelto, regularización). Los ingresos de efectivo suman al esperado; los virtuales no.</p>
        <table class="vtbl">
          <thead><tr><th>Hora</th><th>Tipo</th><th>Descripción</th><th class="c">Método</th><th class="r">Monto</th></tr></thead>
          <tbody>
            @for (m of ajusteMovs(); track m.id) {
              <tr><td>{{ m.time | date: 'HH:mm' }}</td><td>{{ ajusteTipo(m) }}</td><td>{{ m.description }}</td><td class="c">{{ methodLabel(m.method) }}</td><td class="r">S/ {{ m.amount | number: '1.2-2' }}</td></tr>
            } @empty { <tr><td colspan="5" class="empty">Sin ajustes en este turno.</td></tr> }
          </tbody>
        </table>
      }
      <ng-template pTemplate="footer"><p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="ajustesVisible = false" /></ng-template>
    </p-dialog>

    <!-- Auditar medios de pago virtuales -->
    <p-dialog [(visible)]="auditVisible" [modal]="true" [style]="{ width: '70rem', maxWidth: '98vw' }" header="Auditar medios de pago virtuales">
      @if (vaudit(); as va) {
        <div class="vsum" style="margin-bottom:.5rem">
          <span>Total esperado: <b>S/ {{ va.esperado.total | number: '1.2-2' }}</b></span>
          <span class="ok">Verificado: S/ {{ va.summary.verifiedAmount | number: '1.2-2' }}</span>
          <span class="pend">Pendiente: S/ {{ va.summary.pendingAmount | number: '1.2-2' }}</span>
          <span class="diff" [class.ok]="va.summary.difference === 0">{{ vDiffLabel(va.summary.difference) }}</span>
        </div>
        @if (va.esperado.commissionTotal) {
          <div class="vsum posbar" style="margin-bottom:.5rem"><span>Cobrado en POS (neto + comisión): <b>S/ {{ va.esperado.grossTotal | number: '1.2-2' }}</b></span><span class="muted">Comisión POS retenida: S/ {{ va.esperado.commissionTotal | number: '1.2-2' }}</span></div>
        }
        <p class="muted sm" style="margin:.2rem 0 .6rem">Cada operación se muestra por separado. Si un código se repite se marca <b>Duplicado</b> y puedes <b>Agrupar</b> manualmente (solo visual — no fusiona ni altera los movimientos).</p>

        <!-- Filtros por método + buscador -->
        <div class="afilters">
          <div class="fchips">
            @for (f of methodChips(); track f.key) {
              <button class="fchip" [class.on]="auditMethod() === f.key" (click)="setAuditMethod(f.key)">
                <span class="flbl">{{ f.label }} ({{ f.count }})</span>
                @if (f.key !== 'ALL') { <span class="fver">Verificados: {{ f.verified }}</span> }
              </button>
            }
          </div>
          <div class="asearch"><i class="pi pi-search"></i><input pInputText [ngModel]="auditSearch()" (ngModelChange)="onAuditSearch($event)" placeholder="Buscar nombre, código o hab…" /></div>
        </div>

        <!-- Tabla compacta -->
        <div class="atbl-wrap">
          <table class="atbl">
            <thead>
              <tr>
                <th>Hab.</th><th>Método</th><th>Nombre</th>
                <th class="srt" (click)="toggleHoraSort()">Hora {{ horaSortAsc() ? '↑' : '↓' }}</th>
                <th class="r">Monto</th><th>Código</th><th>Estado</th><th class="r">Acciones</th>
              </tr>
            </thead>
            <tbody>
              @for (row of pagedAudit(); track vAuditKey(row.g)) {
                @if (row.head) {
                  <tr class="grp-head"><td colspan="8"><i class="pi pi-link"></i> Código <b>{{ row.g.code }}</b> agrupado · {{ row.count }} ops · {{ row.verified }} verificadas · Total <b>S/ {{ row.total | number: '1.2-2' }}</b> <button class="grp-btn" (click)="toggleGroupCode(row.g.code)">Desagrupar</button></td></tr>
                }
                <tr [class.dup]="row.g.duplicate" [class.grouped]="isGrouped(row.g)">
                  <td class="hab">{{ row.g.room || '—' }}</td>
                  <td><span class="mtag {{ methodClass(row.g.method) }}">{{ methodLabel(row.g.method) }}</span></td>
                  <td class="nm"><span [title]="row.g.client">{{ row.g.clientShort || row.g.client }}</span>@if (row.g.concept) { <em>{{ row.g.concept }}</em> }</td>
                  <td class="hr">{{ row.g.time | date: 'HH:mm' }}</td>
                  <td class="r amt"><b>S/ {{ row.g.amount | number: '1.2-2' }}</b>@if (row.g.commissionAmount) { <em class="posit">POS {{ row.g.grossAmount | number: '1.2-2' }}</em> }</td>
                  <td class="cod">{{ row.g.code || '—' }}@if (row.g.duplicate) { <span class="dupt">Duplicado</span> <button class="grp-btn" (click)="toggleGroupCode(row.g.code)">{{ isGrouped(row.g) ? 'Desagrupar' : 'Agrupar' }}</button> }</td>
                  <td><span class="est {{ vStateClass(row.g.state) }}">{{ vStateLabel(row.g.state) }}</span></td>
                  <td class="acts">
                    @if (!canEdit) { <span class="muted sm">—</span> }
                    @else if (auditingCode() === vAuditKey(row.g)) {
                      <input pInputText class="codein" [(ngModel)]="auditCodeInput" placeholder="Código" />
                      <button class="ab save" [disabled]="busy()" (click)="confirmSetCode(row.g)">Guardar</button>
                      <button class="ab x" (click)="auditingCode.set('')" title="Cancelar"><i class="pi pi-times"></i></button>
                    } @else {
                      <button class="ab ok" [disabled]="busy() || row.g.state === 'VERIFICADO'" (click)="verifyGroup(row.g)"><i class="pi pi-check"></i> Verificar</button>
                      <button class="ab edit" [disabled]="busy()" (click)="startSetCode(row.g)"><i class="pi pi-pencil"></i> Editar código</button>
                      <button class="ab no" [disabled]="busy() || row.g.state === 'NO_EXISTE'" (click)="markNotFound(row.g)"><i class="pi pi-times"></i> No existente</button>
                    }
                  </td>
                </tr>
              } @empty { <tr><td colspan="8" class="empty">Sin operaciones para este filtro.</td></tr> }
            </tbody>
          </table>
        </div>

        <!-- Paginación -->
        <div class="apag">
          <span>Mostrar
            <select [ngModel]="auditPageSize()" (ngModelChange)="auditPageSize.set(+$event); auditPage.set(0)"><option [ngValue]="0">Todos</option><option [ngValue]="10">10</option><option [ngValue]="20">20</option><option [ngValue]="50">50</option></select>
            de {{ filteredAudit().length }} movimientos
          </span>
          @if (auditPages().length > 1) {
            <div class="apag-nav">
              <button [disabled]="auditPage() === 0" (click)="auditPage.set(auditPage() - 1)">‹</button>
              @for (p of auditPages(); track p) { <button [class.on]="p === auditPage()" (click)="auditPage.set(p)">{{ p + 1 }}</button> }
              <button [disabled]="auditPage() >= auditPages().length - 1" (click)="auditPage.set(auditPage() + 1)">›</button>
            </div>
          }
        </div>
      }
      <ng-template pTemplate="footer"><p-button label="Finalizar auditoría" icon="pi pi-check" (onClick)="finalizeAudit()" /></ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; }
      .muted { color: #8aa0bd; } .empty { text-align: center; padding: 1.5rem; color: #8aa0bd; }
      .audit-gate { position: fixed; inset: 0; z-index: 2500; display: flex; align-items: center; justify-content: center; padding: 1.5rem;
        background: var(--p-content-background, #0b1220); }
      .audit-gate .ag-card { max-width: 420px; text-align: center; padding: 2rem 1.75rem; border-radius: 16px;
        background: var(--p-content-hover-background, #0f1a2b); border: 1px solid var(--p-content-border-color, #24324a); }
      .audit-gate .ag-ico { width: 64px; height: 64px; margin: 0 auto 1rem; border-radius: 50%; display: grid; place-items: center;
        font-size: 1.7rem; background: rgba(59,130,246,0.16); color: #3b82f6; }
      .audit-gate h3 { margin: 0 0 0.5rem; font-size: 1.2rem; color: var(--p-text-color, #e6edf5); }
      .audit-gate p { margin: 0 0 0.6rem; color: var(--p-text-muted-color, #8aa0bd); font-size: 0.9rem; }
      .audit-gate .ag-note { font-size: 0.82rem; }
      .audit-gate .ag-btn { margin-top: 0.5rem; width: 100%; padding: 0.8rem; border: 0; border-radius: 11px; cursor: pointer;
        background: #3b82f6; color: #fff; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; }
      .audit-gate .ag-btn:disabled { opacity: 0.6; cursor: not-allowed; }
      .audit-gate .ag-link { margin-top: 0.75rem; background: transparent; border: 0; color: var(--p-text-muted-color, #8aa0bd); cursor: pointer; font-size: 0.85rem; }
      .audit-gate .ag-link:hover { text-decoration: underline; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
      h1 { margin: 0; font-size: 1.35rem; } .turno { margin: 0.2rem 0 0; color: #8aa0bd; font-size: 0.85rem; }
      .dactions { display: flex; gap: 0.5rem; }
      .mini { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 7px; padding: 0.4rem 0.75rem; font-size: 0.8rem; font-weight: 600; cursor: pointer; } .mini.warn { background: #78350f; color: #fcd34d; border-color: #b45309; }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px,1fr)); gap: 0.7rem; margin-bottom: 1rem; }
      .mc { border: 1px solid #243245; border-radius: 10px; padding: 0.7rem 0.9rem; display: flex; flex-direction: column; gap: 0.2rem; background: #131d2b; } .mc span { font-size: 0.72rem; color: #8aa0bd; } .mc strong { font-size: 1.1rem; }
      .mc.blue strong { color: #60a5fa; } .mc.brown strong { color: #fbbf24; } .mc.teal strong { color: #2dd4bf; } .mc.green strong { color: #34d399; } .mc.purple strong { color: #c4b5fd; } .mc.amber strong { color: #f59e0b; }
      .mc.clickable { cursor: pointer; text-align: left; font: inherit; transition: border-color .15s; } .mc.clickable:hover:not([disabled]) { border-color: #3b5a86; } .mc.clickable[disabled] { cursor: default; opacity: 0.75; } .mc.clickable.active { border-color: #f59e0b; }
      .mc em { font-size: 0.68rem; color: #8aa0bd; font-style: normal; } .mc em .ok { color: #34d399; } .mc em .warn { color: #f59e0b; } .mc em .pend { color: #60a5fa; }
      .mc.total { background: linear-gradient(135deg, rgba(16,185,129,0.18), rgba(15,26,43,0.4)); border-color: rgba(16,185,129,0.5); } .mc.total span { color: #6ee7b7; font-weight: 700; letter-spacing: 0.5px; } .mc.total strong { color: #34d399; font-size: 1.5rem; }
      .mc.red strong { color: #f87171; }
      .audit-badge { font-size: 0.68rem; font-weight: 700; color: #a5b4fc; background: rgba(99,102,241,0.15); border: 1px solid rgba(99,102,241,0.35); border-radius: 999px; padding: 0.15rem 0.6rem; vertical-align: middle; margin-left: 0.5rem; }
      .stpill { font-size: 0.7rem; font-weight: 700; border-radius: 999px; padding: 0.1rem 0.55rem; background: rgba(148,163,184,0.2); color: #cbd5e1; margin-left: 0.4rem; } .stpill.open { background: rgba(16,185,129,0.2); color: #34d399; } .stpill.adj { background: rgba(245,158,11,0.2); color: #fbbf24; }
      .auditbar { display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; flex-wrap: wrap; border: 1px solid #243245; border-left: 3px solid #64748b; border-radius: 10px; padding: 0.55rem 0.9rem; margin-bottom: 0.9rem; background: #101a29; }
      .auditbar.proc { border-left-color: #60a5fa; } .auditbar.obs { border-left-color: #f59e0b; } .auditbar.ok { border-left-color: #34d399; }
      .auditbar .ab-l { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; } .ab-lbl { font-size: 0.85rem; color: #cbd5e1; font-weight: 600; display: flex; align-items: center; gap: 0.35rem; } .ab-by { font-size: 0.76rem; color: #8aa0bd; }
      .auditbar .ab-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; } .auditbar .mini.ok { background: rgba(16,185,129,0.16); color: #6ee7b7; border-color: rgba(16,185,129,0.4); }
      .apill { display: inline-flex; align-items: center; font-size: 0.72rem; font-weight: 700; padding: 0.15rem 0.7rem; border-radius: 999px; }
      .apill.pend { background: rgba(148,163,184,0.16); color: #cbd5e1; } .apill.proc { background: rgba(59,130,246,0.18); color: #60a5fa; } .apill.obs { background: rgba(245,158,11,0.18); color: #fbbf24; } .apill.ok { background: rgba(16,185,129,0.18); color: #34d399; }
      .ab-obs { display: flex; gap: 0.4rem; align-items: flex-start; font-size: 0.82rem; color: #fcd34d; background: rgba(245,158,11,0.08); border: 1px solid rgba(245,158,11,0.25); border-radius: 8px; padding: 0.5rem 0.75rem; margin: -0.4rem 0 0.9rem; }
      .mblock { margin-bottom: 1rem; } .mblock h3, .ablock h3 { margin: 0 0 0.5rem; font-size: 0.9rem; display: flex; align-items: center; gap: 0.4rem; color: #cbd5e1; }
      .mcards { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px,1fr)); gap: 0.6rem; }
      .mcard { border: 1px solid #243245; border-radius: 9px; padding: 0.55rem 0.7rem; background: #131d2b; display: flex; flex-direction: column; gap: 0.15rem; } .mcard span { font-size: 0.72rem; color: #8aa0bd; } .mcard strong { font-size: 1.02rem; }
      .audit2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.8rem; margin-bottom: 1rem; }
      .ablock { border: 1px solid #1c2c44; border-radius: 10px; padding: 0.8rem 0.9rem; background: #131d2b; }
      .ablock .kv { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.25rem 0; font-size: 0.86rem; } .ablock .kv span { color: #8aa0bd; } .ablock .kv.strong { border-top: 1px dashed #1c2c44; margin-top: 0.2rem; padding-top: 0.4rem; } .ablock .kv.strong b { font-size: 1.05rem; }
      .ablock .kv.diff { border-top: 1px solid #1c2c44; margin-top: 0.2rem; padding-top: 0.4rem; } .ablock .kv.diff.pos b { color: #34d399; } .ablock .kv.diff.neg b { color: #f87171; } .ablock .kv.diff.ok b { color: #34d399; }
      .ablock .note { font-size: 0.74rem; color: #8aa0bd; margin: 0.5rem 0 0; display: flex; gap: 0.4rem; }
      @media (max-width: 720px) { .audit2 { grid-template-columns: 1fr; } }
      .ablock.virt { margin-bottom: 1rem; } .ablock.virt h3 { display: flex; align-items: center; gap: 0.4rem; }
      .vsum { display: flex; flex-wrap: wrap; gap: 0.9rem; font-size: 0.82rem; margin: 0.5rem 0; } .vsum .ok { color: #34d399; } .vsum .pend { color: #60a5fa; } .vsum .warn { color: #f59e0b; } .vsum .diff { font-weight: 700; color: #f59e0b; } .vsum .diff.ok { color: #34d399; }
      .vsum.posbar { padding: 0.45rem 0.7rem; background: rgba(96,165,250,0.08); border: 1px solid rgba(96,165,250,0.25); border-radius: 8px; } .vsum.posbar b { color: #93c5fd; }
      .posit { color: #93c5fd; font-style: normal; font-weight: 600; }
      .cpwrap { display: flex; flex-direction: column; gap: 0.4rem; margin: 0.3rem 0 0.2rem; }
      .cphead { display: flex; justify-content: space-between; align-items: center; font-size: 0.85rem; color: #cbd5e1; }
      .cprow { display: grid; grid-template-columns: 9rem 1fr 2rem; gap: 0.4rem; align-items: center; }
      .clrow2 { display: grid; grid-template-columns: 1fr 11rem; gap: 0.5rem; align-items: center; padding: 0.2rem 0; } .clrow2 .cl-desc { font-size: 0.82rem; color: #e2e8f0; }
      .clrow { display: grid; grid-template-columns: 1fr 6.5rem 5.5rem 4.5rem; gap: 0.4rem; align-items: center; padding: 0.15rem 0; }
      .clrow .cl-desc { font-size: 0.82rem; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .clrow .cl-sub { text-align: right; font-size: 0.82rem; font-weight: 700; color: #34d399; font-variant-numeric: tabular-nums; }
      :host ::ng-deep .clrow .p-inputnumber, :host ::ng-deep .clrow .p-inputnumber input { width: 100%; } :host ::ng-deep .clrow .p-inputnumber input { text-align: right; font-size: 0.78rem; padding: 0.25rem 0.4rem; }
      .cprow .del { background: transparent; border: none; color: #f87171; cursor: pointer; }
      :host ::ng-deep .cprow .p-select, :host ::ng-deep .cprow .p-inputnumber, :host ::ng-deep .cprow .p-inputnumber input { width: 100%; }
      .cpcode { width: 100%; margin: 0.1rem 0 0.2rem; }
      .cpsum { display: flex; justify-content: space-between; align-items: center; border-top: 1px dashed #1c2c44; padding-top: 0.4rem; font-size: 0.86rem; } .cpsum b { color: #34d399; } .cpsum.bad b { color: #f87171; }
      .cperr { color: #fca5a5; font-size: 0.78rem; display: flex; gap: 0.35rem; align-items: center; margin: 0.2rem 0 0; }
      .vopt { display: flex; gap: 0.6rem; align-items: flex-start; border: 1px solid #243245; border-radius: 9px; padding: 0.6rem 0.8rem; margin: 0.4rem 0; cursor: pointer; } .vopt.on { border-color: #f87171; background: rgba(248,113,113,0.08); } .vopt input { margin-top: 0.2rem; }
      .agroups { display: flex; flex-direction: column; gap: 0.6rem; max-height: 55vh; overflow-y: auto; }
      .agroup { border: 1px solid #243245; border-radius: 9px; padding: 0.6rem 0.8rem; background: #131d2b; } .agroup.dup { border-color: #b45309; }
      .ag-head { display: flex; align-items: center; gap: 0.8rem; flex-wrap: wrap; } .ag-code { font-size: 0.9rem; } .ag-code .dupt { color: #f59e0b; font-size: 0.7rem; margin-left: 0.4rem; } .ag-amt { color: #8aa0bd; font-size: 0.82rem; margin-left: auto; }
      .ag-items { margin: 0.4rem 0; border-top: 1px dashed #1c2c44; padding-top: 0.35rem; } .ag-it { display: flex; justify-content: space-between; font-size: 0.8rem; padding: 0.1rem 0; color: #cbd5e1; } .ag-it span { color: #8aa0bd; }
      .ag-actions { display: flex; gap: 0.9rem; } .ag-edit { display: flex; gap: 0.5rem; align-items: center; } .ag-ok { color: #34d399; font-weight: 700; font-size: 0.85rem; }
      :host ::ng-deep .ag-edit input[pInputText] { flex: 1; }
      /* Tabla compacta de auditoría virtual */
      .afilters { display: flex; gap: 0.8rem; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 0.6rem; }
      .fchips { display: flex; gap: 0.4rem; flex-wrap: wrap; }
      .fchip { display: flex; flex-direction: column; align-items: flex-start; gap: 0.05rem; background: #131d2b; border: 1px solid #243245; border-radius: 9px; padding: 0.35rem 0.7rem; cursor: pointer; color: #cbd5e1; min-width: 4.5rem; }
      .fchip:hover { border-color: #3b5a86; } .fchip.on { border-color: #60a5fa; background: rgba(96,165,250,0.12); }
      .fchip .flbl { font-size: 0.82rem; font-weight: 700; } .fchip .fver { font-size: 0.68rem; color: #8aa0bd; }
      .asearch { position: relative; display: flex; align-items: center; } .asearch i { position: absolute; left: 0.6rem; color: #8aa0bd; font-size: 0.8rem; }
      :host ::ng-deep .asearch input[pInputText] { padding-left: 1.9rem; min-width: 15rem; font-size: 0.82rem; }
      .atbl-wrap { max-height: 52vh; overflow-y: auto; border: 1px solid #1c2c44; border-radius: 9px; }
      .atbl { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
      .atbl thead th { position: sticky; top: 0; background: #0f1928; color: #8aa0bd; font-weight: 600; text-align: left; padding: 0.5rem 0.6rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.3px; border-bottom: 1px solid #1c2c44; z-index: 1; }
      .atbl th.r, .atbl td.r { text-align: right; } .atbl th.srt { cursor: pointer; user-select: none; } .atbl th.srt:hover { color: #cbd5e1; }
      .atbl tbody td { padding: 0.45rem 0.6rem; border-bottom: 1px solid #16233649; color: #e2e8f0; vertical-align: middle; }
      .atbl tbody tr:hover { background: rgba(96,165,250,0.05); } .atbl tbody tr.dup { background: rgba(180,83,9,0.08); }
      .atbl td.hab { font-weight: 700; color: #cbd5e1; } .atbl td.hr { color: #cbd5e1; font-variant-numeric: tabular-nums; }
      .atbl td.nm span { display: block; font-weight: 600; } .atbl td.nm em { display: block; font-size: 0.72rem; color: #8aa0bd; font-style: normal; }
      .atbl td.amt b { font-variant-numeric: tabular-nums; } .atbl td.amt em { display: block; font-size: 0.68rem; }
      .atbl td.cod { font-variant-numeric: tabular-nums; letter-spacing: 0.4px; } .atbl td.cod .dupt { display: inline-block; color: #fbbf24; background: rgba(245,158,11,0.16); font-size: 0.62rem; font-weight: 700; padding: 0.05rem 0.35rem; border-radius: 999px; margin-left: 0.3rem; }
      .atbl td.cod .grp-btn { margin-left: 0.35rem; background: transparent; border: 1px solid rgba(96,165,250,0.5); color: #93c5fd; border-radius: 6px; padding: 0.05rem 0.4rem; font-size: 0.66rem; cursor: pointer; } .atbl td.cod .grp-btn:hover { background: rgba(96,165,250,0.14); }
      .atbl tbody tr.grouped { background: rgba(96,165,250,0.07); box-shadow: inset 3px 0 0 #60a5fa; }
      .atbl tbody tr.grp-head td { background: rgba(96,165,250,0.14); color: #cbd5e1; font-size: 0.76rem; padding: 0.35rem 0.6rem; border-bottom: 1px solid #1c2c44; } .atbl tbody tr.grp-head .grp-btn { margin-left: 0.5rem; background: transparent; border: 1px solid rgba(148,163,184,0.5); color: #cbd5e1; border-radius: 6px; padding: 0.05rem 0.45rem; font-size: 0.7rem; cursor: pointer; }
      .mtag { display: inline-flex; align-items: center; font-size: 0.72rem; font-weight: 700; padding: 0.12rem 0.5rem; border-radius: 999px; }
      .mtag.yape { background: rgba(168,85,247,0.18); color: #c4b5fd; } .mtag.plin { background: rgba(20,184,166,0.18); color: #2dd4bf; } .mtag.card { background: rgba(96,165,250,0.18); color: #93c5fd; } .mtag.transfer { background: rgba(245,158,11,0.18); color: #fbbf24; } .mtag.other { background: rgba(148,163,184,0.18); color: #cbd5e1; }
      .est.no { color: #f87171; }
      .atbl td.acts { white-space: nowrap; text-align: right; } .atbl td.acts .ab { border: 1px solid transparent; border-radius: 6px; padding: 0.25rem 0.5rem; font-size: 0.72rem; font-weight: 600; cursor: pointer; margin-left: 0.3rem; background: #13243a; color: #cbd5e1; }
      .ab.ok { border-color: rgba(52,211,153,0.5); color: #6ee7b7; } .ab.ok:hover:not(:disabled) { background: rgba(52,211,153,0.14); }
      .ab.edit { border-color: rgba(96,165,250,0.5); color: #93c5fd; } .ab.edit:hover:not(:disabled) { background: rgba(96,165,250,0.14); }
      .ab.no { border-color: rgba(248,113,113,0.5); color: #fca5a5; } .ab.no:hover:not(:disabled) { background: rgba(248,113,113,0.14); }
      .ab.save { border-color: rgba(52,211,153,0.5); color: #6ee7b7; } .ab.x { color: #94a3b8; } .ab:disabled { opacity: 0.4; cursor: not-allowed; }
      :host ::ng-deep .atbl td.acts input.codein { width: 6.5rem; padding: 0.25rem 0.4rem; font-size: 0.75rem; }
      .apag { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-top: 0.6rem; font-size: 0.8rem; color: #8aa0bd; flex-wrap: wrap; }
      .apag select { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 6px; padding: 0.2rem 0.4rem; margin: 0 0.2rem; }
      .apag-nav { display: flex; gap: 0.25rem; } .apag-nav button { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 6px; min-width: 1.9rem; padding: 0.25rem 0.4rem; cursor: pointer; } .apag-nav button.on { border-color: #60a5fa; background: rgba(96,165,250,0.16); color: #93c5fd; } .apag-nav button:disabled { opacity: 0.4; cursor: not-allowed; }
      .vdet { display: flex; flex-direction: column; gap: 0.3rem; } .vrow { display: flex; justify-content: space-between; gap: 1rem; font-size: 0.85rem; padding: 0.15rem 0; } .vrow span { color: #8aa0bd; }
      .vrow.sub { font-size: 0.78rem; padding: 0 0 0.15rem 0; margin-top: -0.1rem; } .vrow.sub span, .vrow.sub b { color: #6b7f9c; font-weight: 500; }
      .vsub { margin-top: 0.6rem; font-size: 0.72rem; text-transform: uppercase; color: #8aa0bd; border-top: 1px dashed #1c2c44; padding-top: 0.45rem; }
      .vtbl { width: 100%; border-collapse: collapse; margin-top: 0.3rem; } .vtbl th, .vtbl td { padding: 0.35rem 0.5rem; border-bottom: 1px solid #16233a; font-size: 0.8rem; text-align: left; } .vtbl .r { text-align: right; } .vtbl .c { text-align: center; } .vtbl th { color: #8aa0bd; font-weight: 600; font-size: 0.7rem; } .vtbl tfoot td { border-bottom: 0; }
      .vhist { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: baseline; font-size: 0.8rem; padding: 0.3rem 0; border-bottom: 1px dashed #16233a; } .vhist .ht { font-weight: 700; color: #c4b5fd; } .vhist .hd { color: #8aa0bd; font-size: 0.74rem; } .vhist .hr { color: #cbd5e1; } .vhist .hj { color: #8aa0bd; font-size: 0.74rem; width: 100%; }
      .tag { border-radius: 6px; padding: 0.1rem 0.5rem; font-size: 0.72rem; font-weight: 700; } .tag.amber { background: rgba(245,158,11,0.16); color: #f59e0b; }
      .sm { font-size: 0.8rem; } .est.ok { color: #34d399; } .est.warn { color: #f59e0b; } .est.pend { color: #60a5fa; }
      .recon { border: 1px solid #1c2c44; border-radius: 10px; padding: 0.7rem 0.9rem; margin-bottom: 0.9rem; background: rgba(139,92,246,0.06); }
      .recon-h { display: flex; align-items: center; justify-content: space-between; gap: 1rem; font-weight: 700; color: #c4b5fd; margin-bottom: 0.5rem; }
      .recon-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.6rem; } .recon-grid > div { display: flex; flex-direction: column; gap: 0.15rem; } .recon-grid span { font-size: 0.72rem; color: #8aa0bd; } .recon-grid strong { font-size: 1.02rem; } .recon-grid .ok { color: #34d399; }
      .recon-list { margin-top: 0.6rem; border-top: 1px dashed #1c2c44; padding-top: 0.5rem; } .rl-t { font-size: 0.74rem; color: #8aa0bd; margin-bottom: 0.3rem; text-transform: uppercase; }
      .rl { display: grid; grid-template-columns: 5rem 9rem 1fr auto auto; gap: 0.6rem; align-items: center; font-size: 0.8rem; padding: 0.2rem 0; } .rl .rt { font-weight: 700; color: #c4b5fd; } .rl .ra { color: #f59e0b; font-weight: 700; } .rl .rb { color: #8aa0bd; font-size: 0.74rem; }
      .pos { color: #34d399; } .neg { color: #f87171; }
      .bar { display: flex; flex-wrap: wrap; gap: 0.9rem; padding: 0.6rem 0.8rem; border: 1px solid #1c2c44; border-radius: 10px; font-size: 0.8rem; color: #8aa0bd; margin-bottom: 0.7rem; }
      .filters { display: flex; align-items: center; gap: 1rem; margin-bottom: 0.6rem; flex-wrap: wrap; font-size: 0.85rem; } .filters .count { color: #8aa0bd; }
      .tbl-wrap { overflow-x: auto; } .tbl { width: 100%; border-collapse: collapse; }
      .tbl th, .tbl td { padding: 0.5rem 0.7rem; border-bottom: 1px solid #16233a; text-align: left; font-size: 0.82rem; } .tbl .r { text-align: right; } .tbl .c { text-align: center; } .tbl .nowrap { white-space: nowrap; }
      .tbl th { color: #8aa0bd; font-weight: 600; font-size: 0.72rem; }
      tr.anulado td { opacity: 0.5; text-decoration: line-through; }
      .tbadge { border-radius: 6px; padding: 0.1rem 0.5rem; font-size: 0.7rem; font-weight: 700; }
      .cort-tag { margin-left: 0.4rem; background: rgba(124,58,237,0.2); color: #c4b5fd; border-radius: 999px; padding: 0.05rem 0.45rem; font-size: 0.65rem; font-weight: 700; }
      .inc-tag { margin-left: 0.4rem; background: rgba(16,185,129,0.2); color: #6ee7b7; border-radius: 999px; padding: 0.05rem 0.45rem; font-size: 0.65rem; font-weight: 700; }
      .est { font-size: 0.72rem; font-weight: 700; color: #34d399; } .est.anul { color: #f87171; }
      .lnk { background: none; border: 0; color: #60a5fa; cursor: pointer; font-size: 0.8rem; padding: 0 0.3rem; } .lnk.red { color: #f87171; } .lnk.green { color: #34d399; font-weight: 700; }
      tr.deuda td { background: rgba(248,113,113,0.05); } .est.warn { color: #f59e0b; }
      .form { display: flex; flex-direction: column; gap: 0.35rem; } .form label { font-size: 0.82rem; color: #8aa0bd; margin-top: 0.4rem; }
      .modes { display: flex; flex-direction: column; gap: 0.35rem; margin-top: 0.2rem; }
      .mode { display: flex; align-items: center; gap: 0.5rem; font-size: 0.86rem; color: #cbd5e1; cursor: pointer; margin: 0; } .mode input { width: auto; }
      .infobox { display: flex; gap: 0.5rem; align-items: flex-start; margin-top: 0.8rem; padding: 0.6rem 0.8rem; border-radius: 8px; font-size: 0.8rem; background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.3); color: #93c5fd; } .infobox.now { background: rgba(16,185,129,0.1); border-color: rgba(16,185,129,0.3); color: #6ee7b7; }
      :host ::ng-deep .w, :host ::ng-deep .form input[pInputText], :host ::ng-deep .form .p-inputnumber, :host ::ng-deep .form .p-inputnumber input, :host ::ng-deep .form .p-select { width: 100%; }
      @media (max-width: 720px) { .recon-grid { grid-template-columns: repeat(2,1fr); } }
    `,
  ],
})
export class CashMovementsPageComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  private readonly finance = inject(FinanceApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly breadcrumb = inject(BreadcrumbService);
  readonly anulacion = inject(AnulacionService);
  private anulBump = 0;
  // Recarga cuando se completa una anulación desde el flujo compartido.
  private readonly _anulWatch = effect(() => { const n = this.anulacion.completed(); if (n !== this.anulBump) { this.anulBump = n; this.reload(); } });

  readonly canEdit = this.auth.can('finance', 'edit');
  /** Rol con caja restringida (Encargado de Operaciones): auditoría obligatoria al entrar a Movimientos. */
  readonly auditRestricted = computed(() => {
    const u = this.auth.user();
    if (u?.isSuperAdmin) return false;
    const r = (u?.roleName ?? '').toLowerCase();
    return r.includes('encargado') && !r.includes('gerente') && !r.includes('admin');
  });
  /** Gate: el Encargado no ve los movimientos de una caja PENDIENTE hasta iniciar su auditoría. */
  readonly auditGateBlocked = computed(() => this.auditRestricted() && this.detail()?.session?.auditStatus === 'PENDIENTE');
  goBack(): void { history.back(); }
  readonly canReopen = this.auth.can('settings', 'edit'); // reabrir es solo Admin/Superadmin
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly detail = signal<CashDetail | null>(null);
  // Breadcrumb legible: «Finanzas › Cajas › Caja #537 › Movimientos» (sin número → «Caja dd/MM»).
  private readonly _crumb = effect(() => {
    const s = this.detail()?.session;
    if (s) this.breadcrumb.set(this.route.snapshot.paramMap.get('id') ?? s.id, s.number != null ? `Caja #${s.number}` : `Caja ${new Date(s.openedAt).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit' })}`);
  }, { allowSignalWrites: true });
  readonly recon = signal<ReconSummary | null>(null);
  private sessionId = '';

  // Signals para que el computed filteredMovements reaccione al cambiar los filtros.
  // Dos niveles: CONCEPTO (nivel 1) + TIPO dependiente (nivel 2).
  readonly conceptoFilter = signal('');
  readonly tipoFilter = signal('');
  readonly methodFilter = signal('');
  readonly conceptoFilterOpts = [
    { label: 'Todos', value: '' }, { label: 'Hospedaje', value: 'HOSPEDAJE' }, { label: 'Productos', value: 'PRODUCTOS' },
    { label: 'Servicios/Penalidades', value: 'SERVPEN' }, { label: 'Ajustes', value: 'AJUSTES' },
  ];
  // Opciones de TIPO dinámicas: solo los tipos realmente presentes bajo el concepto elegido,
  // así cualquier selección filtra de verdad (no ofrece tipos inexistentes que darían 0 filas).
  readonly tipoFilterOpts = computed<{ label: string; value: string }[]>(() => {
    const c = this.conceptoFilter();
    const present = new Set<string>();
    for (const m of this.detail()?.movements ?? []) {
      if (!c || conceptoOf(m) === c) present.add(tipoOf(m));
    }
    const opts = [{ label: 'Todos', value: '' }];
    for (const t of Array.from(present).sort()) opts.push({ label: tipoLabel2(t), value: t });
    return opts;
  });
  readonly methodFilterOpts = [
    { label: 'Todos', value: '' }, { label: 'Efectivo', value: 'CASH' }, { label: 'Transferencia', value: 'TRANSFER' },
    { label: 'Yape', value: 'YAPE' }, { label: 'Plin', value: 'PLIN' }, { label: 'Tarjeta', value: 'CARD' }, { label: 'Vuelto', value: 'VUELTO' },
  ];
  // Cobros por método (cards compactas).
  readonly methodCards = [
    { key: 'CASH', label: 'Efectivo', color: '#34d399' }, { key: 'YAPE', label: 'Yape', color: '#a855f7' },
    { key: 'CARD', label: 'Tarjeta', color: '#60a5fa' }, { key: 'TRANSFER', label: 'Transferencia', color: '#cbd5e1' },
    { key: 'PLIN', label: 'Plin', color: '#34d399' }, { key: 'OTROS', label: 'Otros', color: '#fbbf24' },
  ];
  ajustesVisible = false; // modal de composición de ajustes
  // Auditoría de medios virtuales
  readonly vaudit = signal<VAudit | null>(null);
  auditVisible = false;
  readonly auditingCode = signal<string>(''); // grupo en edición de código (method|code)
  auditCodeInput = '';
  // Filtros/orden/paginación de la tabla de auditoría (persisten entre acciones).
  readonly auditMethod = signal<'ALL' | 'YAPE' | 'PLIN' | 'CARD' | 'TRANSFER'>('ALL');
  readonly auditSearch = signal('');
  readonly horaSortAsc = signal(false); // por defecto: más reciente primero (desc)
  readonly auditPage = signal(0);
  readonly auditPageSize = signal(0); // 0 = "Todos" (por defecto muestra todos los movimientos)
  // Chips de método con conteo total y verificados (derivados de los grupos).
  readonly methodChips = computed(() => {
    const groups = this.vaudit()?.groups ?? [];
    const defs: { key: 'ALL' | 'YAPE' | 'PLIN' | 'CARD' | 'TRANSFER'; label: string }[] = [
      { key: 'ALL', label: 'Todos' }, { key: 'YAPE', label: 'Yape' }, { key: 'PLIN', label: 'Plin' },
      { key: 'CARD', label: 'Tarjeta' }, { key: 'TRANSFER', label: 'Transferencia' },
    ];
    return defs.map((d) => {
      const rows = d.key === 'ALL' ? groups : groups.filter((g) => g.method === d.key);
      return { ...d, count: rows.length, verified: rows.filter((g) => g.state === 'VERIFICADO').length };
    });
  });
  // Grupos filtrados por método + búsqueda, ordenados por hora.
  readonly filteredAudit = computed(() => {
    const groups = this.vaudit()?.groups ?? [];
    const m = this.auditMethod();
    const q = this.auditSearch().trim().toLowerCase();
    const asc = this.horaSortAsc();
    let rows = m === 'ALL' ? groups.slice() : groups.filter((g) => g.method === m);
    if (q) rows = rows.filter((g) => (g.client || '').toLowerCase().includes(q) || (g.code || '').toLowerCase().includes(q) || (g.room || '').toLowerCase().includes(q));
    rows.sort((a, b) => asc ? a.time.localeCompare(b.time) : b.time.localeCompare(a.time));
    return rows;
  });
  // Códigos que el auditor decidió AGRUPAR manualmente (solo visual; nunca fusiona en BD).
  readonly groupedCodes = signal<Set<string>>(new Set());
  toggleGroupCode(code: string | null): void { if (!code) return; const s = new Set(this.groupedCodes()); if (s.has(code)) s.delete(code); else s.add(code); this.groupedCodes.set(s); }
  isGrouped(g: VAuditGroup): boolean { return !!g.code && this.groupedCodes().has(g.code); }
  // Lista de visualización: si hay códigos agrupados, sus filas se juntan (clúster) ANCLADO en la
  // posición del movimiento ORIGINAL (el más antiguo): el original conserva su lugar y el/los
  // duplicado(s) más recientes se apilan justo encima (orden por hora desc dentro del clúster).
  // El resto de movimientos mantiene su orden. head=true marca la cabecera del grupo.
  readonly displayAudit = computed<{ g: VAuditGroup; head: boolean; total: number; count: number; verified: number }[]>(() => {
    const rows = this.filteredAudit();
    const grouped = this.groupedCodes();
    if (!grouped.size) return rows.map((g) => ({ g, head: false, total: 0, count: 0, verified: 0 }));
    const ms = (x: VAuditGroup): number => new Date(x.time).getTime();
    const emitted = new Set<string>();
    const out: { g: VAuditGroup; head: boolean; total: number; count: number; verified: number }[] = [];
    for (const g of rows) {
      if (g.code && grouped.has(g.code)) {
        if (emitted.has(g.code)) continue;
        const cluster = rows.filter((x) => x.code === g.code);
        // El original = el más antiguo del clúster. Se emite el bloque SOLO al llegar a él, para
        // que no se mueva de su posición; los duplicados más recientes (que en la lista aparecen
        // antes) se saltan aquí y se renderizan dentro del clúster, encima del original.
        const original = cluster.reduce((a, x) => (ms(x) <= ms(a) ? x : a), cluster[0]);
        if (g !== original) continue;
        emitted.add(g.code);
        const ordered = [...cluster].sort((a, b) => ms(b) - ms(a)); // reciente → original (desc)
        const total = Math.round(cluster.reduce((a, x) => a + x.amount, 0) * 100) / 100;
        const verified = cluster.filter((x) => x.state === 'VERIFICADO').length;
        ordered.forEach((x, i) => out.push({ g: x, head: i === 0, total, count: cluster.length, verified }));
      } else out.push({ g, head: false, total: 0, count: 0, verified: 0 });
    }
    return out;
  });
  readonly auditPages = computed(() => {
    const size = this.auditPageSize();
    if (!size) return [0]; // "Todos" → una sola página
    const n = Math.ceil(this.displayAudit().length / size);
    return Array.from({ length: Math.max(1, n) }, (_, i) => i);
  });
  readonly pagedAudit = computed(() => {
    const size = this.auditPageSize();
    const rows = this.displayAudit();
    if (!size) return rows; // "Todos": sin recorte
    const start = this.auditPage() * size;
    return rows.slice(start, start + size);
  });

  // VER detalle
  detailModalVisible = false;
  readonly movDetail = signal<MovementDetail | null>(null);
  // DEUDAS
  deudasVisible = false;
  // Regularizar deuda
  regVisible = false;
  readonly regTarget = signal<CashDetailMovement | null>(null);
  regAmount: number | null = null;
  regMethod = 'CASH';
  regCode = '';
  regMode: 'HISTORICAL' | 'NOW' = 'HISTORICAL';
  regTargetSession: string | null = null;
  regPaidAt: Date | null = null;
  regNote = '';
  // Cajas seleccionables como "caja original" (cerradas/ajustadas/abiertas).
  readonly cajas = signal<{ id: string; number: number | null; status: string; openedAt: string; closedAt: string | null; openedByName: string }[]>([]);
  readonly cajasLoading = signal(false);
  readonly cajaOpts = computed(() => this.cajas().map((c) => ({ value: c.id, label: this.cajaLabel(c) })));

  // Corregir
  correctVisible = false;
  readonly correctTarget = signal<CashDetailMovement | null>(null);
  // Anular por línea (Fase D): ¿qué desea anular?
  voidChoiceVisible = false;
  readonly voidTarget = signal<CashDetailMovement | null>(null);
  voidChoice: 'LINE' | 'ALL' = 'LINE';
  voidReason = '';
  readonly voidSiblings = signal(0);
  correctMethod = 'CASH';
  correctMovType: 'IN' | 'OUT' = 'IN';
  correctMovAmount: number | null = null;
  correctMovConcept = '';
  correctReason = '';
  readonly methodEditOpts = [{ label: 'Efectivo', value: 'CASH' }, { label: 'Transferencia', value: 'TRANSFER' }, { label: 'Yape', value: 'YAPE' }, { label: 'Plin', value: 'PLIN' }, { label: 'Tarjeta', value: 'CARD' }];
  // Corrección: desglose de pagos (método/código) + cambio de producto (mismo precio) + habitación/origen.
  readonly correctPays = signal<{ method: string; amount: number; reference: string }[]>([]);
  readonly correctPaid = signal(0); // total COBRADO en la venta (el desglose debe sumar esto)
  readonly correctItems = signal<{ id: string; description: string; productId: string | null; unitPrice: number; quantity: number; newProductId: string | null }[]>([]);
  readonly correctStayId = signal<string | null>(null);
  readonly correctProducts = signal<{ id: string; name: string; salePrice: number }[]>([]);
  readonly correctStays = signal<{ value: string; label: string }[]>([]);
  readonly correctLoadingPays = signal(false);
  /** Opciones de reemplazo: cualquier producto (mismo o distinto precio); la etiqueta muestra la diferencia. */
  swapOptions(it: { productId: string | null; unitPrice: number }): { value: string; label: string }[] {
    const base: { value: string; label: string }[] = [{ value: '', label: '— Mantener producto —' }];
    if (!it.productId) return base;
    return base.concat(
      this.correctProducts()
        .filter((p) => p.id !== it.productId)
        .map((p) => {
          const d = Math.round((Number(p.salePrice) - it.unitPrice) * 100) / 100;
          const diff = d === 0 ? '' : ` · ${d > 0 ? '+' : ''}${d.toFixed(2)}`;
          return { value: p.id, label: `${p.name} (S/ ${Number(p.salePrice).toFixed(2)}${diff})` };
        }),
    );
  }
  /** Diferencia de importe por los cambios de producto seleccionados (nuevo precio − anterior) × cantidad. */
  correctSwapDelta(): number {
    const prods = this.correctProducts();
    return Math.round(this.correctItems().reduce((a, it) => {
      if (!it.newProductId) return a;
      const np = prods.find((p) => p.id === it.newProductId);
      return np ? a + (np.salePrice - it.unitPrice) * it.quantity : a;
    }, 0) * 100) / 100;
  }
  /** Total que el desglose debe sumar: lo cobrado + la diferencia por cambios de producto. */
  correctTargetTotal(): number { return Math.round((this.correctPaid() + this.correctSwapDelta()) * 100) / 100; }
  correctPaysSum(): number { return Math.round(this.correctPays().reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100; }
  private needsCode(m: string): boolean { return m !== 'CASH' && m !== 'VUELTO'; }
  correctPaysError(): string {
    const ps = this.correctPays();
    if (!ps.length) return 'Agrega al menos un pago.';
    for (const p of ps) { if (!(p.amount > 0)) return 'Cada pago debe tener un monto mayor a 0.'; if (this.needsCode(p.method) && !p.reference.trim()) return 'Los pagos con Yape, Plin, Transferencia o Tarjeta requieren su código.'; }
    const target = this.correctTargetTotal();
    if (Math.abs(this.correctPaysSum() - target) > 0.01) {
      return this.correctSwapDelta() !== 0
        ? `El desglose (S/ ${this.correctPaysSum().toFixed(2)}) debe sumar el nuevo total S/ ${target.toFixed(2)} (por el cambio de producto).`
        : `El desglose (S/ ${this.correctPaysSum().toFixed(2)}) debe sumar lo cobrado (S/ ${target.toFixed(2)}).`;
    }
    return '';
  }
  addCorrectPay(): void { const rem = Math.max(0, Math.round((this.correctTargetTotal() - this.correctPaysSum()) * 100) / 100); this.correctPays.set([...this.correctPays(), { method: 'CASH', amount: rem, reference: '' }]); }
  removeCorrectPay(i: number): void { const n = [...this.correctPays()]; n.splice(i, 1); this.correctPays.set(n); }
  readonly movTypeOpts = [{ label: 'Ingreso', value: 'IN' }, { label: 'Egreso', value: 'OUT' }];

  // VNR
  vnrVisible = false;
  vnrForm: { concept: string; productId: string | null; quantity: number; amount: number | null; note: string } = { concept: 'PRODUCTO', productId: null, quantity: 1, amount: null, note: '' };
  // Concepto de la regularización: 'PRODUCTO' descuenta inventario; el resto son conceptos libres (la etiqueta se guarda tal cual).
  readonly vnrConcepts = [
    { value: 'PRODUCTO', label: 'Venta de producto' },
    { value: 'Servicio', label: 'Servicio' },
    { value: 'Penalidad / daño', label: 'Penalidad / daño' },
    { value: 'Propina / redondeo', label: 'Propina / redondeo' },
    { value: 'Otro', label: 'Otro (detallar)' },
  ];
  readonly vnrProducts = signal<{ id: string; name: string; salePrice: number | string }[]>([]);
  private reconWhId = '';

  ngOnInit(): void {
    this.sessionId = this.route.snapshot.paramMap.get('id') ?? '';
    this.reload();
  }

  reload(): void {
    if (!this.sessionId) { this.loading.set(false); return; }
    this.loading.set(true);
    this.finance.sessionDetail(this.sessionId).subscribe({
      next: (r) => { this.detail.set(r.data); this.loading.set(false); if (r.data?.session?.status && r.data.session.status !== 'OPEN') this.loadRecon(this.sessionId); this.loadVAudit(); },
      error: () => { this.loading.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar la caja.' }); },
    });
  }
  private loadVAudit(): void {
    this.http.get<ApiResponse<VAudit>>(`${this.api}/cash/sessions/${this.sessionId}/virtual-audit`).subscribe({ next: (r) => this.vaudit.set(r.data), error: () => this.vaudit.set(null) });
  }
  private loadRecon(id: string): void { this.http.get<ApiResponse<ReconSummary>>(`${this.api}/cash/${id}/reconciliation`).subscribe({ next: (r) => this.recon.set(r.data), error: () => {} }); }

  methodLabel(k: string): string { return METHOD_LABEL[k] ?? k; }
  typeLabel(k: string): string { return TYPE_LABEL[k] ?? k; }
  typeBg(k: string): string { return (TYPE_COLOR[k] ?? ['rgba(148,163,184,0.18)', '#94a3b8'])[0]; }
  typeFg(k: string): string { return (TYPE_COLOR[k] ?? ['rgba(148,163,184,0.18)', '#94a3b8'])[1]; }
  reconType(t: string): string { return ({ VENTA_NO_REGISTRADA: 'Venta no registrada', PERDIDA_COLABORADOR: 'Pérdida atribuida' } as Record<string, string>)[t] ?? t; }
  private isVuelto(m: CashDetailMovement): boolean { return m.method === 'VUELTO' || /vuelto/i.test(m.description || ''); }
  private isAjuste(m: CashDetailMovement): boolean { return m.type === 'INGRESO' || m.type === 'EGRESO' || !!m.unregistered || this.isVuelto(m); }
  conceptoOf(m: CashDetailMovement): string { return conceptoOf(m); }
  tipoOf(m: CashDetailMovement): string { return tipoOf(m); }
  readonly filteredMovements = computed<CashDetailMovement[]>(() => {
    const all = this.detail()?.movements ?? [];
    const concepto = this.conceptoFilter();
    const tipo = this.tipoFilter();
    const method = this.methodFilter();
    return all.filter((m) => {
      if (method && m.method !== method) return false;
      if (concepto && conceptoOf(m) !== concepto) return false;
      if (tipo && tipoOf(m) !== tipo) return false;
      return true;
    });
  });
  onConceptoFilter(v: string): void { this.conceptoFilter.set(v); this.tipoFilter.set(''); }
  setAjustesFilter(tipo: string): void { this.conceptoFilter.set('AJUSTES'); this.tipoFilter.set(tipo === 'REG' ? 'VENTA EXTRAORDINARIA' : tipo); }
  conceptoBg(c: string): string { return (CONCEPTO_COLOR[c] ?? ['rgba(148,163,184,0.2)', '#cbd5e1'])[0]; }
  conceptoFg(c: string): string { return (CONCEPTO_COLOR[c] ?? ['rgba(148,163,184,0.2)', '#cbd5e1'])[1]; }
  conceptoLabel(c: string): string { return CONCEPTO_LABEL[c] ?? c; }
  tipoBg(t: string): string { return (TIPO2_COLOR[t] ?? ['rgba(148,163,184,0.16)', '#cbd5e1'])[0]; }
  tipoFg(t: string): string { return (TIPO2_COLOR[t] ?? ['rgba(148,163,184,0.16)', '#cbd5e1'])[1]; }
  tipoLabel(t: string): string { return tipoLabel2(t); }

  // ── Cabecera / resumen ──
  private readonly DIAS = ['DOM', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];
  private readonly MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  diaTurno(v: string): string { const d = new Date(v); const h = d.getHours() * 60 + d.getMinutes(); const t = h >= 22 * 60 + 30 || h < 6 * 60 ? 'NOCHE' : h < 14 * 60 ? 'MAÑANA' : 'TARDE'; return `${this.DIAS[d.getDay()]} ${String(d.getDate()).padStart(2, '0')} ${this.MESES[d.getMonth()]} · ${t}`; }
  estadoLabel(s: string): string { return ({ OPEN: 'Abierta', CLOSED: 'Cerrada', AJUSTADA: 'Ajustada' } as Record<string, string>)[s] ?? s; }
  methodAmount(d: CashDetail, key: string): number {
    const bm = d.methodBar.byMethod;
    if (key === 'OTROS') { const known = ['CASH', 'YAPE', 'CARD', 'TRANSFER', 'PLIN']; return Math.round(Object.entries(bm).filter(([k]) => !known.includes(k)).reduce((a, [, v]) => a + Number(v), 0) * 100) / 100; }
    return bm[key] || 0;
  }

  // ── Conciliación de efectivo (sin depender de recon; la base no infla el esperado) ──
  efectivoVentas(d: CashDetail): number { return d.methodBar.byMethod['CASH'] || 0; }
  ajusteEfectivo(d: CashDetail): number { return Math.round((d.methodBar.ingresos - d.methodBar.egresos) * 100) / 100; }
  esperadoEntregar(d: CashDetail): number { return Math.round((this.efectivoVentas(d) + this.ajusteEfectivo(d)) * 100) / 100; }
  diferencia(d: CashDetail): number | null { return d.session.closingAmount != null ? Math.round((d.session.closingAmount - this.esperadoEntregar(d)) * 100) / 100 : null; }
  cuadreLabel(diff: number): string { return diff === 0 ? '✓ CUADRADO' : diff > 0 ? `+S/ ${diff.toFixed(2)} SOBRANTE` : `S/ ${(-diff).toFixed(2)} FALTANTE`; }
  ajusteMovs(): CashDetailMovement[] { return (this.detail()?.movements ?? []).filter((m) => this.isAjuste(m)); }
  ajusteTipo(m: CashDetailMovement): string {
    if (this.isVuelto(m)) return 'Vuelto';
    if (m.unregistered) return 'Regularización';
    if (m.type === 'INGRESO') return 'Ingreso';
    if (m.type === 'EGRESO') return 'Egreso';
    return this.typeLabel(m.type);
  }

  // ── Exportar movimientos ──
  exportMovs(d: CashDetail, fmt: 'xlsx' | 'csv'): void {
    const headers = ['Hora', 'Habitación', 'Tipo', 'Descripción', 'Monto', 'Método', 'Estado'];
    // El Monto va como NÚMERO (para que la tabla de Excel lo sume/filtre); el resto como texto.
    const rows = d.movements.map((m) => [
      new Date(m.time).toLocaleString('es-PE'), m.room || '', this.typeLabel(m.type), m.description,
      Math.round((m.amount || 0) * 100) / 100, this.methodLabel(m.method), m.status,
    ]);
    const name = `caja-${d.session.number ?? 'mov'}-movimientos`;
    if (fmt === 'xlsx') {
      downloadXlsxTable(name, `Caja ${d.session.number ?? ''}`.trim(), [
        { header: 'Hora', width: 20 }, { header: 'Habitación', width: 12, align: 'center' },
        { header: 'Tipo', width: 16 }, { header: 'Descripción', width: 42 },
        { header: 'Monto', width: 12, numFmt: '#,##0.00', align: 'right' },
        { header: 'Método', width: 14 }, { header: 'Estado', width: 12 },
      ], rows, `Caja_${d.session.number ?? 'mov'}`)
        .catch(() => this.messages.add({ severity: 'error', summary: 'Exportar', detail: 'No se pudo generar el Excel.' }));
    } else {
      downloadCsv(name, headers, rows.map((r) => r.map((v, i) => (i === 4 ? Number(v).toFixed(2) : v))));
    }
  }

  // ── Auditoría de medios virtuales (tabla compacta + filtros + orden por hora) ──
  openAudit(): void { this.auditingCode.set(''); this.auditCodeInput = ''; this.auditMethod.set('ALL'); this.auditSearch.set(''); this.horaSortAsc.set(false); this.auditPage.set(0); this.auditVisible = true; }
  setAuditMethod(m: 'ALL' | 'YAPE' | 'PLIN' | 'CARD' | 'TRANSFER'): void { this.auditMethod.set(m); this.auditPage.set(0); }
  onAuditSearch(v: string): void { this.auditSearch.set(v); this.auditPage.set(0); }
  toggleHoraSort(): void { this.horaSortAsc.set(!this.horaSortAsc()); }
  methodClass(m: string): string { return ({ YAPE: 'yape', PLIN: 'plin', CARD: 'card', TRANSFER: 'transfer' } as Record<string, string>)[m] ?? 'other'; }
  vAuditKey(g: VAuditGroup): string { return g.items[0]?.paymentId ?? `${g.method}|${g.code ?? ''}`; } // id único por operación
  vStateLabel(s: string): string { return ({ VERIFICADO: 'Verificado', PENDIENTE: 'Pendiente', SIN_CODIGO: 'Sin código', EN_REVISION: 'En revisión', NO_EXISTE: 'No existente' } as Record<string, string>)[s] ?? s; }
  vStateClass(s: string): string { return ({ VERIFICADO: 'ok', PENDIENTE: 'pend', SIN_CODIGO: 'warn', EN_REVISION: 'warn', NO_EXISTE: 'no' } as Record<string, string>)[s] ?? ''; }
  vDiffLabel(diff: number): string { return diff === 0 ? '✓ CUADRADO' : `S/ ${diff.toFixed(2)} DIFERENCIA`; }
  private auditAction(body: { paymentIds?: string[]; movementIds?: string[]; method?: string; code?: string; action: 'VERIFY' | 'SET_CODE' | 'REVIEW' | 'NOT_FOUND'; newCode?: string }): void {
    this.busy.set(true);
    this.http.post<ApiResponse<VAudit>>(`${this.api}/cash/sessions/${this.sessionId}/virtual-audit/verify`, body).subscribe({
      next: (r) => { this.busy.set(false); this.vaudit.set(r.data); this.auditingCode.set(''); }, // el filtro/orden/página se conservan
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo auditar.' }); },
    });
  }
  private targetOf(g: VAuditGroup): { paymentIds?: string[]; movementIds?: string[] } {
    // Cada operación es su propia fila: la acción apunta SIEMPRE a su id exacto (pago o ingreso),
    // nunca por método+código (así verificar/editar una no toca otra que comparta el mismo código).
    const paymentIds = g.items.filter((i) => (i.kind ?? 'PAYMENT') === 'PAYMENT').map((i) => i.paymentId);
    const movementIds = g.items.filter((i) => i.kind === 'MOVEMENT').map((i) => i.paymentId);
    return { paymentIds: paymentIds.length ? paymentIds : undefined, movementIds: movementIds.length ? movementIds : undefined };
  }
  verifyGroup(g: VAuditGroup): void { this.auditAction({ ...this.targetOf(g), action: 'VERIFY' }); }
  markNotFound(g: VAuditGroup): void {
    if (!confirm(`¿Confirmas que esta operación NO existe en el medio de pago correspondiente?\n\n${this.methodLabel(g.method)} · ${g.code || 'sin código'} · S/ ${g.amount.toFixed(2)}`)) return;
    this.auditAction({ ...this.targetOf(g), action: 'NOT_FOUND' });
  }
  startSetCode(g: VAuditGroup): void { this.auditingCode.set(this.vAuditKey(g)); this.auditCodeInput = g.code ?? ''; }
  confirmSetCode(g: VAuditGroup): void {
    if (!this.auditCodeInput.trim()) { this.messages.add({ severity: 'warn', summary: 'Código', detail: 'Ingresa el código.' }); return; }
    // Para grupos sin código, corregimos por los ids (pagos e ingresos); con código, por método+código.
    this.auditAction({ ...this.targetOf(g), action: 'SET_CODE', newCode: this.auditCodeInput.trim() });
  }
  finalizeAudit(): void { this.loadVAudit(); this.auditVisible = false; this.messages.add({ severity: 'success', summary: 'Auditoría', detail: 'Auditoría actualizada.' }); }

  // ── Etapa 3/4 — ventas no registradas y regularizaciones ──
  verifyLabel(v: string): string { return ({ REGULARIZADA: 'Regularizada', POR_VERIFICAR: 'Por verificar', NO_COBRADA: 'No cobrada' } as Record<string, string>)[v] ?? v; }
  verifyClass(v: string): string { return v === 'REGULARIZADA' ? 'ok' : v === 'NO_COBRADA' ? 'warn' : 'pend'; }
  regsTotal(d: CashDetail): number { const r = d.regularizaciones; return r ? r.cobradas.count + r.noCobradas.count + r.porVerificar.count : 0; }

  // ── Etapa 5 — deudas ──
  deudaTipo(t: string): string { return ({ RENOVACION: 'Renovación', HOSPEDAJE: 'Hospedaje', PRODUCTO: 'Producto', SERVICIO: 'Servicio', VENTA_NO_COBRADA: 'Venta no cobrada' } as Record<string, string>)[t] ?? t; }

  // ── Regularizar deuda desde movimientos ──
  regNeedsCode(): boolean { return this.regMethod !== 'CASH'; }
  onRegMethod(): void { if (this.regMethod === 'CASH') this.regCode = ''; }
  regCanSave(): boolean {
    if (!(this.regAmount && this.regAmount > 0)) return false;
    if (this.regNeedsCode() && !this.regCode.trim()) return false;
    if (this.regMode === 'HISTORICAL' && (!this.regTargetSession || !this.regPaidAt)) return false;
    return true;
  }
  private fmtDT(iso: string, withDate = true): string {
    const d = new Date(iso); if (isNaN(d.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
    return withDate ? `${p(d.getDate())}/${p(d.getMonth() + 1)} ${t}` : t;
  }
  cajaLabel(c: { number: number | null; status: string; openedAt: string; closedAt: string | null; openedByName: string }): string {
    const est = c.status === 'OPEN' ? 'Abierta' : c.status === 'AJUSTADA' ? 'Ajustada' : 'Cerrada';
    return `Caja #${c.number ?? '—'} · ${this.fmtDT(c.openedAt)}–${c.closedAt ? this.fmtDT(c.closedAt, false) : '—'} · ${c.openedByName} · ${est}`;
  }
  openRegularize(m: CashDetailMovement): void {
    this.regTarget.set(m);
    this.regAmount = m.amount;
    this.regMethod = 'CASH'; this.regCode = ''; this.regNote = '';
    this.regMode = 'HISTORICAL';
    const d = this.detail();
    this.regTargetSession = d?.session.id ?? null; // por defecto, la caja que se está viendo
    this.regPaidAt = d?.session.openedAt ? new Date(d.session.openedAt) : new Date();
    // Cargar cajas para el selector de "caja original".
    if (!this.cajas().length) {
      this.cajasLoading.set(true);
      this.http.get<ApiResponse<{ id: string; number: number | null; status: string; openedAt: string; closedAt: string | null; openedByName: string }[]>>(`${this.api}/cash/sessions`, { params: { pageSize: '50' } }).subscribe({
        next: (r) => { this.cajas.set(r.data ?? []); this.cajasLoading.set(false); },
        error: () => this.cajasLoading.set(false),
      });
    }
    this.regVisible = true;
  }
  doRegularize(): void {
    const m = this.regTarget(); const d = this.detail();
    if (!m || !d || !this.regCanSave()) return;
    this.busy.set(true);
    this.finance.regularizeDebt(d.session.id, {
      saleId: m.saleId ?? undefined,
      stayId: m.stayId ?? undefined,
      method: this.regMethod,
      amount: this.regAmount!,
      reference: this.regNeedsCode() ? this.regCode.trim() : undefined,
      mode: this.regMode,
      targetSessionId: this.regMode === 'HISTORICAL' ? (this.regTargetSession ?? undefined) : undefined,
      paidAt: this.regMode === 'HISTORICAL' && this.regPaidAt ? this.regPaidAt.toISOString() : undefined,
      note: this.regNote.trim() || undefined,
    }).subscribe({
      next: () => { this.busy.set(false); this.regVisible = false; this.messages.add({ severity: 'success', summary: 'Deuda regularizada', detail: this.regMode === 'HISTORICAL' ? 'Registrada en el turno original.' : 'Cobrada en el turno actual.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo regularizar.' }); },
    });
  }
  deudaEstado(e: string): string { return ({ PENDIENTE: 'Pendiente', PARCIAL: 'Parcial', NO_COBRADA: 'No cobrada', SIN_REGISTRAR: 'Sin registrar' } as Record<string, string>)[e] ?? e; }

  // ── Etapa 2 — VER + historial ──
  histLabel(t: string): string { return ({ CORRECTION: 'Corrección', VOID: 'Anulación', UNREGISTERED_SALE: 'Venta no registrada', REOPEN: 'Reapertura' } as Record<string, string>)[t] ?? t; }
  histChange(h: MovementHistoryEntry): string {
    const b = h.before as Record<string, unknown> | null;
    const a = h.after as Record<string, unknown> | null;
    const fmt = (o: Record<string, unknown> | null) => o ? Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ') : '—';
    if (b && a) return `${fmt(b)} → ${fmt(a)}`;
    if (a) return fmt(a);
    if (b) return fmt(b);
    return '';
  }
  verMovimiento(m: CashDetailMovement): void {
    this.movDetail.set(null);
    this.detailModalVisible = true;
    const params = m.saleId ? { saleId: m.saleId } : { movementId: m.id };
    this.finance.movementDetail(params).subscribe({
      next: (r) => this.movDetail.set(r.data),
      error: () => { this.detailModalVisible = false; this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el detalle.' }); },
    });
  }

  anular(m: CashDetailMovement): void {
    // Check-in / renovación → flujo con consecuencias operativas (modales compartidos, reglas únicas).
    if (m.saleId && m.stayId && m.status === 'NORMAL') {
      const isReno = m.type === 'RENOVACION' || /renovaci|tiempo extra|extensi/i.test(m.description);
      const isCheckin = !isReno && m.type === 'HOSPEDAJE' && /^tarifa/i.test(m.description);
      if (isReno) { this.anulacion.start({ kind: 'RENOVACION', stayId: m.stayId, saleId: m.saleId, roomNumber: m.room, guestName: m.guest, paidAmount: m.amount }); return; }
      if (isCheckin) { this.anulacion.start({ kind: 'CHECKIN', stayId: m.stayId, saleId: m.saleId, roomNumber: m.room, guestName: m.guest, paidAmount: m.amount }); return; }
    }
    if (!m.saleId) {
      const reason = prompt('¿Anular este movimiento? Se conserva para auditoría y se excluye del arqueo.\n\nMotivo (auditoría):', '');
      if (reason === null) return;
      this.finance.deleteMovement(m.id, reason || undefined).subscribe({ next: this.anularOk(), error: this.anularErr() });
      return;
    }
    // Venta: si tiene VARIAS líneas vigentes, preguntar qué anular (nunca asumir "toda la operación").
    const rows = (this.detail()?.movements ?? []).filter((x) => x.saleId === m.saleId && x.status === 'NORMAL' && x.type !== 'DEUDA' && !x.unregistered);
    if (m.unregistered || rows.length <= 1) {
      const reason = prompt('¿Anular esta venta? Se conserva para auditoría y se excluye del arqueo.\n\nMotivo (auditoría):', '');
      if (reason === null) return;
      this.finance.cancelSale(m.saleId, reason || undefined).subscribe({ next: this.anularOk(), error: this.anularErr() });
      return;
    }
    this.voidTarget.set(m); this.voidChoice = 'LINE'; this.voidReason = ''; this.voidSiblings.set(rows.length); this.voidChoiceVisible = true;
  }
  confirmVoidChoice(): void {
    const m = this.voidTarget(); if (!m || !m.saleId) return;
    if (!this.voidReason.trim()) { this.messages.add({ severity: 'warn', summary: 'Motivo', detail: 'El motivo de la anulación es obligatorio.' }); return; }
    const reason = this.voidReason.trim();
    this.busy.set(true);
    const done = () => { this.busy.set(false); this.voidChoiceVisible = false; this.anularOk()(); };
    const fail = (e: HttpErrorResponse) => { this.busy.set(false); this.anularErr()(e); };
    if (this.voidChoice === 'ALL') this.finance.cancelSale(m.saleId, reason).subscribe({ next: done, error: fail });
    else this.finance.voidSaleLine(m.saleId, m.id, reason).subscribe({ next: done, error: fail });
  }
  private anularOk() { return () => { this.messages.add({ severity: 'success', summary: 'Anulado', detail: 'Se anuló y se conserva para auditoría.' }); this.reload(); }; }
  private anularErr() { return (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo anular.' }); }

  openCorrect(m: CashDetailMovement): void {
    this.correctTarget.set(m);
    this.correctReason = '';
    this.correctPays.set([]); this.correctPaid.set(0); this.correctItems.set([]); this.correctStayId.set(null);
    if (m.saleId) {
      this.correctMethod = m.method === 'MIXTO' || m.method === 'PENDIENTE' ? 'CASH' : m.method;
      // Trae las LÍNEAS y el desglose de pagos; carga productos (para cambio mismo precio) y estancias (habitación).
      this.correctLoadingPays.set(true);
      if (!this.correctProducts().length) this.http.get<ApiResponse<{ id: string; name: string; salePrice: number | string }[]>>(`${this.api}/products`, { params: { pageSize: '500', status: 'active' } }).subscribe((r) => this.correctProducts.set((r.data ?? []).map((p) => ({ id: p.id, name: p.name, salePrice: Number(p.salePrice) }))));
      if (!this.correctStays().length) this.http.get<ApiResponse<{ id: string; room?: { number?: string } | null; guest?: { firstName?: string; lastName?: string } | null }[]>>(`${this.api}/stays`, { params: { status: 'OPEN', pageSize: '200' } }).subscribe((r) => this.correctStays.set([{ value: '', label: '— Mantener habitación —' }].concat((r.data ?? []).map((s) => ({ value: s.id, label: `Hab. ${s.room?.number ?? '?'} · ${(s.guest?.firstName ?? '').trim()}` })))));
      this.finance.movementDetail({ saleId: m.saleId }).subscribe({
        next: (r) => {
          const items = (r.data?.items ?? []).filter((it) => !!it.id);
          this.correctItems.set(items.map((it) => ({ id: it.id as string, description: it.description, productId: it.productId ?? null, unitPrice: it.unitPrice, quantity: it.quantity, newProductId: null })));
          const ps = (r.data?.payments ?? []).filter((p) => p.method !== 'VUELTO');
          this.correctPays.set(ps.length ? ps.map((p) => ({ method: p.method, amount: p.amount, reference: p.code ?? '' })) : [{ method: 'CASH', amount: 0, reference: '' }]);
          this.correctPaid.set(Math.round((r.data?.payments ?? []).reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100);
          this.correctLoadingPays.set(false);
        },
        error: () => { this.correctLoadingPays.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar la venta.' }); },
      });
    } else { this.correctMovType = m.type === 'EGRESO' ? 'OUT' : 'IN'; this.correctMovAmount = m.amount; this.correctMovConcept = m.description; }
    this.correctVisible = true;
  }
  doCorrect(): void {
    const m = this.correctTarget(); if (!m) return;
    const reason = this.correctReason.trim() || undefined;
    const done = () => { this.busy.set(false); this.correctVisible = false; this.messages.add({ severity: 'success', summary: 'Corregido', detail: 'Movimiento actualizado.' }); this.reload(); };
    const fail = (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo corregir.' }); };
    if (m.saleId) {
      if (!this.correctReason.trim()) { this.messages.add({ severity: 'warn', summary: 'Motivo', detail: 'El motivo de la corrección es obligatorio.' }); return; }
      const err = this.correctPaysError();
      if (err) { this.messages.add({ severity: 'warn', summary: 'Revisa la corrección', detail: err }); return; }
      this.busy.set(true);
      const items = this.correctItems().map((it) => ({ id: it.id, productId: it.newProductId || undefined }));
      const payments = this.correctPays().map((p) => ({ method: p.method, amount: Math.round(p.amount * 100) / 100, reference: p.reference.trim() || undefined }));
      const stayId = this.correctStayId() || undefined;
      this.finance.correctSaleLines(m.saleId, items, payments, stayId, reason).subscribe({ next: done, error: fail });
    } else {
      this.busy.set(true);
      if (this.correctMovAmount == null || this.correctMovAmount <= 0 || !this.correctMovConcept.trim()) { this.busy.set(false); this.messages.add({ severity: 'warn', summary: 'Datos', detail: 'Monto y concepto requeridos.' }); return; }
      this.finance.editMovement(m.id, { type: this.correctMovType, amount: this.correctMovAmount, concept: this.correctMovConcept.trim(), reason }).subscribe({ next: done, error: fail });
    }
  }

  // ── Auditoría administrativa (Fase B) ──
  audLabel(s?: string): string { return ({ PENDIENTE: 'Pendiente', EN_PROCESO: 'En proceso', OBSERVADA: 'Observada', AUDITADA: 'Auditada' } as Record<string, string>)[s ?? 'PENDIENTE'] ?? 'Pendiente'; }
  audClass(s?: string): string { return ({ PENDIENTE: 'pend', EN_PROCESO: 'proc', OBSERVADA: 'obs', AUDITADA: 'ok' } as Record<string, string>)[s ?? 'PENDIENTE'] ?? 'pend'; }
  doAudit(action: 'START' | 'OBSERVE' | 'FINALIZE'): void {
    const d = this.detail(); if (!d) return;
    let observation: string | undefined;
    if (action === 'OBSERVE') {
      const o = prompt('Observación administrativa (motivo por el que la caja queda Observada):', d.session.auditObservation ?? '');
      if (o === null) return;
      if (!o.trim()) { this.messages.add({ severity: 'warn', summary: 'Observación', detail: 'Indica la observación.' }); return; }
      observation = o.trim();
    }
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/cash/sessions/${d.session.id}/audit`, { action, observation }).subscribe({
      next: () => { this.busy.set(false); this.messages.add({ severity: 'success', summary: 'Auditoría', detail: action === 'FINALIZE' ? 'Caja auditada.' : action === 'OBSERVE' ? 'Caja marcada como Observada.' : 'Auditoría iniciada.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Auditoría', detail: e.error?.error?.message ?? 'No se pudo actualizar la auditoría.' }); },
    });
  }

  reopen(id: string): void {
    if (!confirm('¿Reabrir esta caja? Volverá a estado Abierta.')) return;
    this.finance.reopenSession(id).subscribe({
      next: () => { this.messages.add({ severity: 'success', summary: 'Caja reabierta', detail: '' }); this.reload(); },
      error: (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo reabrir.' }),
    });
  }

  openVnr(): void {
    this.vnrForm = { concept: 'PRODUCTO', productId: null, quantity: 1, amount: null, note: '' };
    if (!this.vnrProducts().length) this.http.get<ApiResponse<{ id: string; name: string; salePrice: number | string }[]>>(`${this.api}/products`, { params: { pageSize: '300', status: 'active' } }).subscribe((r) => this.vnrProducts.set(r.data ?? []));
    this.http.get<ApiResponse<{ id: string; type: string }[]>>(`${this.api}/warehouses`, { params: { pageSize: '100' } }).subscribe((r) => { this.reconWhId = (r.data ?? []).find((w) => w.type === 'RECEPTION')?.id ?? ''; });
    this.vnrVisible = true;
  }
  /** Al cambiar el concepto: si NO es producto, olvida el producto; si vuelve a producto, recalcula. */
  onVnrConcept(): void {
    if (this.vnrForm.concept !== 'PRODUCTO') this.vnrForm.productId = null;
    else this.recalcVnrAmount();
  }
  /** Autocalcula el importe = precio de venta del producto × cantidad (editable después). */
  recalcVnrAmount(): void {
    const prod = this.vnrProducts().find((p) => p.id === this.vnrForm.productId);
    if (!prod) return;
    const qty = this.vnrForm.quantity && this.vnrForm.quantity > 0 ? this.vnrForm.quantity : 1;
    this.vnrForm.amount = Math.round(Number(prod.salePrice) * qty * 100) / 100;
  }
  saveVnr(): void {
    const d = this.detail(); if (!d) return;
    if (!this.vnrForm.amount || this.vnrForm.amount <= 0) { this.messages.add({ severity: 'warn', summary: 'Datos', detail: 'Ingresa el importe.' }); return; }
    const isProduct = this.vnrForm.concept === 'PRODUCTO';
    if (isProduct) {
      if (!this.vnrForm.productId) { this.messages.add({ severity: 'warn', summary: 'Producto', detail: 'Elige el producto.' }); return; }
      if (!this.reconWhId) { this.messages.add({ severity: 'warn', summary: 'Almacén', detail: 'No se encontró el almacén de recepción.' }); return; }
    } else if (!this.vnrForm.note.trim()) {
      this.messages.add({ severity: 'warn', summary: 'Detalle', detail: 'Describe el motivo del sobrante.' }); return;
    }
    this.busy.set(true);
    const body = isProduct
      ? { productId: this.vnrForm.productId, warehouseId: this.reconWhId, quantity: this.vnrForm.quantity, amount: this.vnrForm.amount, note: this.vnrForm.note || undefined }
      : { concept: this.vnrForm.concept, amount: this.vnrForm.amount, note: this.vnrForm.note || undefined };
    this.http.post<ApiResponse<unknown>>(`${this.api}/cash/${d.session.id}/reconciliation/unregistered-sale`, body).subscribe({
      next: () => { this.busy.set(false); this.vnrVisible = false; this.messages.add({ severity: 'success', summary: 'Regularizado', detail: '' }); this.loadRecon(d.session.id); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo regularizar.' }); },
    });
  }

  /** Igual que el botón "Ver" de Finanzas › Cajas: abre el cuadre imprimible en una pestaña nueva. */
  verCuadre(d: CashDetail): void {
    const w = window.open('', '_blank');
    if (!w) { this.messages.add({ severity: 'warn', summary: 'Ventana bloqueada', detail: 'Permite ventanas emergentes para ver/imprimir el cuadre.' }); return; }
    w.document.open(); w.document.write(buildCuadreTicket(d)); w.document.close();
  }
}
