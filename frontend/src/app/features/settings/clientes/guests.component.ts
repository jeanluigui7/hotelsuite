import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { CatalogApiService } from '../catalogs/catalog-api.service';
import type { DocumentType, Guest } from '../catalogs/catalog.models';
import { DOCUMENT_TYPE_OPTIONS, STATUS_OPTIONS } from '../catalogs/catalog.constants';
import { downloadCsv } from '../../../core/utils/export';
import { WaButtonComponent } from '../../whatsapp/chat/wa-button.component';
import { normalizeWaPhone } from '../../whatsapp/chat/wa-phone';

/**
 * Clientes (módulo «Clientes y Fidelización»).
 * - `reservas` del API = estadías no anuladas como titular → se rotula «Estadías».
 * - `points` = saldo REAL de fidelización (historial de movimientos). Reemplaza la estimación anterior
 *   (1 punto por sol de gasto, nunca almacenada). Empieza en 0: sin acumulación retroactiva.
 */
interface GuestRow {
  id: string; documentType: string; documentNumber: string; firstName: string; lastName: string | null;
  phone: string | null; email: string | null; nationality: string | null; notes: string | null; status: string;
  reservas: number; gastoTotal: number; promedio: number; points: number; lastStay: string | null;
  tierId: string | null; tierName: string | null; tierColor: string | null;
  blacklisted: boolean; blacklistReason: string | null; blacklistedAt: string | null; blacklistedBy: string | null;
}
interface Stats {
  totalClientes: number | null; clientesConEstadias: number | null; activosMes: number | null;
  puntosDistribuidos: number; puntosDisponibles: number; puntosCanjeados: number; puntosVencidos: number;
  ingresosTotales: number | null; promedioPorCliente: number; programStatus?: string;
}
interface BlacklistRow { id: string; documentNumber: string; firstName: string; lastName: string | null; reason: string | null; mode: string; at: string | null; by: string | null; }
interface ProfileStay {
  id: string; role: 'TITULAR' | 'ACOMPANANTE'; status: string; checkInAt: string; checkOutAt: string | null; plannedCheckoutAt: string;
  durationMinutes: number; priceAgreed: number; folioCode: string | null; renewals: number; branch: string | null; room: string | null; rate: string | null;
}
interface Profile {
  guest: {
    id: string; documentType: string; documentNumber: string; firstName: string; lastName: string | null; phone: string | null; email: string | null;
    nationality: string | null; notes: string | null; status: string; createdAt: string;
    blacklisted: boolean; blacklistReason: string | null; blacklistMode: string; blacklistedAt: string | null; blacklistedBy: string | null;
  };
  summary: { estadias: number; gastoTotal: number; promedio: number; lastStay: string | null };
  stays: ProfileStay[];
  loyalty: {
    programActive: boolean; programStatus: string; hasAccount: boolean; points: number; categoryPoints: number;
    lifetimeEarned: number; lifetimeRedeemed: number; lifetimeExpired: number;
    tierId: string | null; tierName: string | null; tierColor: string | null; tierSince: string | null;
    equivalenceSoles: number | null; pointsPerSol: number | null;
  };
}
/** Canje del cliente (unido a su movimiento de puntos). */
interface RedemptionRow {
  id: string; createdAt: string; rewardName: string; rewardTypeLabel: string; pointsUsed: number; valueGranted: number | null;
  movementCode: string; responsible: string; statusLabel: string;
}
/** Fila del historial de puntos: misma fuente que Fidelización › Movimientos de puntos. */
interface LoyaltyMovementRow {
  id: string; code: string; createdAt: string; typeLabel: string; originLabel: string; originRef: string | null;
  branchName: string | null; points: number; redeemableBefore: number; redeemableAfter: number;
  expiresAt: string | null; status: string; responsible: string;
}
type DetailTab = 'general' | 'estadias' | 'fidelizacion' | 'historial' | 'canjes';
interface Form { id?: string; documentType: DocumentType; documentNumber: string; firstName: string; lastName: string; nationality: string; phone: string; email: string; notes: string; status: 'active' | 'inactive'; }
const EMPTY: Form = { documentType: 'DNI', documentNumber: '', firstName: '', lastName: '', nationality: '', phone: '', email: '', notes: '', status: 'active' };

@Component({
  selector: 'app-guests',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, SelectModule, TableModule, TagModule, WaButtonComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <div><h1><i class="pi pi-users"></i> Clientes</h1><p class="muted">Base de clientes, historial de estadías y fidelización</p></div>
        <div class="hactions">
          <p-button label="Ver Lista Negra" icon="pi pi-ban" severity="danger" [outlined]="true" (onClick)="openBlacklist()" />
          @if (canExport) { <p-button label="Exportar Excel" icon="pi pi-file-excel" severity="secondary" (onClick)="exportXlsx()" /> }
          @if (canCreate) { <p-button label="Nuevo cliente" icon="pi pi-plus" (onClick)="openNew()" /> }
        </div>
      </header>

      <!-- Indicadores (Total de clientes, activos e ingresos: solo administración) -->
      <div class="cards">
        @if (canSeeGlobals) {
          <div class="card"><div class="ci"><span>Total Clientes</span><i class="pi pi-users"></i></div><div class="cv">{{ stats()?.totalClientes ?? 0 | number }}</div><div class="cf">{{ stats()?.clientesConEstadias ?? 0 | number }} con al menos una estadía</div></div>
          <div class="card"><div class="ci"><span>Activos este mes</span><i class="pi pi-calendar"></i></div><div class="cv">{{ stats()?.activosMes ?? 0 | number }}</div><div class="cf">Clientes con check-in en el mes</div></div>
          <div class="card"><div class="ci"><span>Ingresos Totales</span><i class="pi pi-dollar"></i></div><div class="cv">S/ {{ stats()?.ingresosTotales ?? 0 | number: '1.2-2' }}</div><div class="cf">Hospedaje de todos los clientes</div></div>
        }
        <div class="card"><div class="ci"><span>Promedio por Cliente</span><i class="pi pi-chart-line"></i></div><div class="cv">S/ {{ stats()?.promedioPorCliente ?? 0 | number: '1.2-2' }}</div><div class="cf">Gasto promedio por cliente con estadías</div></div>
      </div>

      <div class="panel pts">
        <div class="pts-h">
          <div><h3><i class="pi pi-star"></i> Puntos de fidelización</h3><span class="muted sm">Saldos reales del historial de movimientos de puntos.</span></div>
          @if (stats()?.programStatus === 'ACTIVE') { <span class="state on"><i class="pi pi-check-circle"></i> Programa activo</span> }
          @else { <span class="state off"><i class="pi pi-pause-circle"></i> Programa no activo</span> }
        </div>
        <div class="pts-g">
          <div><span>Distribuidos (histórico)</span><strong>{{ stats()?.puntosDistribuidos ?? 0 | number }}</strong><small>Total generado desde el inicio del programa</small></div>
          <div><span>Disponibles</span><strong class="gr">{{ stats()?.puntosDisponibles ?? 0 | number }}</strong><small>Saldo canjeable actual de los clientes</small></div>
          <div><span>Canjeados</span><strong>{{ stats()?.puntosCanjeados ?? 0 | number }}</strong><small>Usados en recompensas</small></div>
          <div><span>Vencidos</span><strong>{{ stats()?.puntosVencidos ?? 0 | number }}</strong><small>Caducados según la configuración</small></div>
        </div>
      </div>

      <!-- Filtros -->
      <div class="panel filters">
        <h3>Filtros y Búsqueda</h3>
        <div class="frow">
          <div class="fcol grow"><label>Buscar</label><input pInputText placeholder="Nombre, DNI, celular, nacionalidad…" [(ngModel)]="search" (ngModelChange)="onSearchChange()" (keyup.enter)="reload()" /></div>
          <div class="fcol"><label>Estado</label><p-select [options]="statusFilterOpts" optionLabel="label" optionValue="value" [(ngModel)]="fStatus" (onChange)="refilter()" appendTo="body" styleClass="w" /></div>
          <div class="fcol"><label>Nivel de fidelización</label><p-select [options]="tierOpts()" optionLabel="label" optionValue="value" [(ngModel)]="fTier" (onChange)="refilter()" appendTo="body" styleClass="w" /></div>
          <div class="fcol"><label>Puntos</label><p-select [options]="pointsOpts" optionLabel="label" optionValue="value" [(ngModel)]="fPoints" (onChange)="refilter()" appendTo="body" styleClass="w" /></div>
          <div class="fcol"><label>Ordenar por</label><p-select [options]="sortOpts" optionLabel="label" optionValue="value" [(ngModel)]="sortBy" (onChange)="reload()" appendTo="body" styleClass="w" /></div>
          <div class="fcol"><label>Orden</label><p-select [options]="orderOpts" optionLabel="label" optionValue="value" [(ngModel)]="sortDir" (onChange)="reload()" appendTo="body" styleClass="w" /></div>
          <div class="fcol end"><p-button label="Limpiar Filtros" severity="secondary" icon="pi pi-filter-slash" (onClick)="clearFilters()" /></div>
        </div>
      </div>

      <!-- Tabla -->
      <div class="panel">
        <div class="ph"><h3>Lista de Clientes</h3><span class="muted sm">{{ total() | number }} cliente(s)</span></div>
        <p-table [value]="items()" [loading]="loading()" [lazy]="true" [paginator]="true" [rows]="pageSize" [first]="firstRow" [totalRecords]="total()"
                 (onLazyLoad)="onLazy($event)" [rowsPerPageOptions]="[10, 20, 50]" [scrollable]="true" [tableStyle]="{ 'min-width': '76rem' }" styleClass="p-datatable-sm gt">
          <ng-template pTemplate="header">
            <tr>
              <th>Cliente</th><th>Documento</th><th>Celular</th><th>Nacionalidad</th><th>Nivel</th>
              <th class="c">Puntos disp.</th><th class="c" title="Estadías no anuladas como titular">Estadías</th><th>Gasto Total</th><th>Última Estancia</th><th class="c">Estado</th><th class="c">Acciones</th>
            </tr>
          </ng-template>
          <ng-template pTemplate="body" let-r>
            <tr>
              <td><strong class="cname">{{ r.firstName }} {{ r.lastName }}</strong></td>
              <td class="nowrap">{{ r.documentType }} {{ r.documentNumber }}</td>
              <td class="nowrap">{{ r.phone || '—' }}</td>
              <td>{{ r.nationality || '—' }}</td>
              <td class="nowrap">@if (r.tierName) { <span class="tier" [style.--tc]="r.tierColor || '#64748b'"><i class="pi pi-crown"></i> {{ r.tierName }}</span> } @else { <span class="muted sm">Sin nivel</span> }</td>
              <td class="c mono">{{ r.points | number }}</td>
              <td class="c">{{ r.reservas }}</td>
              <td class="nowrap"><strong>S/ {{ r.gastoTotal | number: '1.2-2' }}</strong>@if (r.reservas > 0) { <span class="sub">Promedio: S/ {{ r.promedio | number: '1.2-2' }}</span> }</td>
              <td>{{ r.lastStay ? (r.lastStay | date: 'd/M/y') : '—' }}</td>
              <td class="c">
                @if (r.blacklisted) { <p-tag value="Bloqueado" severity="danger" /> }
                @else { <p-tag [value]="r.status === 'active' ? 'Activo' : 'Inactivo'" [severity]="r.status === 'active' ? 'success' : 'secondary'" /> }
              </td>
              <td class="c nowrap acts">
                <button class="ic" (click)="openDetails(r)" title="Ver detalles"><i class="pi pi-eye"></i></button>
                <span class="wa-wrap" [title]="waHint(r)"><app-wa-button [phone]="r.phone" [name]="fullName(r)" [guestId]="r.id" [disabledHint]="waHint(r)" /></span>
                @if (canEdit) { <button class="ic" (click)="openEdit(r)" title="Editar"><i class="pi pi-pencil"></i></button> }
                @if (canBlacklistAdd && !r.blacklisted) { <button class="ic ban" (click)="openAddBlacklist(r)" title="Agregar a Lista Negra"><i class="pi pi-ban"></i></button> }
              </td>
            </tr>
          </ng-template>
          <ng-template pTemplate="emptymessage"><tr><td colspan="11" class="muted center">Sin clientes.</td></tr></ng-template>
        </p-table>
      </div>
    </section>

    <!-- Detalle del cliente (pestañas) -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '56rem', maxWidth: '96vw' }" [header]="detailHeader()" [dismissableMask]="true">
      @if (detailLoading()) { <p class="muted center pad"><i class="pi pi-spin pi-spinner"></i> Cargando ficha…</p> }
      @if (profile(); as p) {
        <div class="dtabs" role="tablist">
          @for (t of detailTabs; track t.id) {
            <button type="button" role="tab" [class.on]="dtab() === t.id" [attr.aria-selected]="dtab() === t.id" (click)="selectTab(t.id)"><i class="pi" [class]="t.icon"></i> {{ t.label }}</button>
          }
        </div>

        @switch (dtab()) {
          @case ('general') {
            <div class="dgrid">
              <div><span>Tipo de documento</span><strong>{{ p.guest.documentType }}</strong></div>
              <div><span>Número de documento</span><strong>{{ p.guest.documentNumber }}</strong></div>
              <div><span>Nombres</span><strong>{{ p.guest.firstName }}</strong></div>
              <div><span>Apellidos</span><strong>{{ p.guest.lastName || '—' }}</strong></div>
              <div><span>Nacionalidad</span><strong>{{ p.guest.nationality || '—' }}</strong></div>
              <div><span>Celular</span><strong class="phone-row">{{ p.guest.phone || '—' }} <span [title]="waHintPhone(p.guest.phone)"><app-wa-button [phone]="p.guest.phone" [name]="p.guest.firstName + ' ' + (p.guest.lastName || '')" [guestId]="p.guest.id" [disabledHint]="waHintPhone(p.guest.phone)" /></span></strong></div>
              <div><span>Correo electrónico</span><strong>{{ p.guest.email || '—' }}</strong></div>
              <div><span>Estado</span><strong>{{ p.guest.blacklisted ? 'Bloqueado' : (p.guest.status === 'active' ? 'Activo' : 'Inactivo') }}</strong></div>
              <div><span>Cliente desde</span><strong>{{ p.guest.createdAt | date: 'd/M/y' }}</strong></div>
              <div><span>Datos de facturación</span><strong>{{ p.guest.documentType === 'RUC' ? 'RUC ' + p.guest.documentNumber : 'Boleta con ' + p.guest.documentType + ' ' + p.guest.documentNumber }}</strong></div>
              <div class="span2"><span>Notas internas</span><strong class="notes">{{ p.guest.notes || '—' }}</strong></div>
            </div>
            @if (!p.guest.lastName && p.guest.documentType === 'DNI') {
              <div class="hint"><i class="pi pi-info-circle"></i> Apellidos vacíos: es posible que el nombre completo esté guardado en «Nombres». Puedes corregirlo desde <b>Editar › Completar desde RENIEC</b>.</div>
            }
            @if (p.guest.blacklisted) { <div class="dban"><i class="pi pi-ban"></i> <div><strong>En Lista Negra ({{ p.guest.blacklistMode === 'BLOQUEO' ? 'bloqueo total' : 'solo aviso' }})</strong><span>{{ p.guest.blacklistReason }}</span><span class="sub">Bloqueado {{ p.guest.blacklistedAt ? (p.guest.blacklistedAt | date: 'd/M/y') : '' }}{{ p.guest.blacklistedBy ? ' · ' + p.guest.blacklistedBy : '' }}</span></div></div> }
          }
          @case ('estadias') {
            <div class="kpis">
              <div><span>Estadías</span><strong>{{ p.summary.estadias }}</strong></div>
              <div><span>Gasto acumulado</span><strong>S/ {{ p.summary.gastoTotal | number: '1.2-2' }}</strong></div>
              <div><span>Promedio</span><strong>S/ {{ p.summary.promedio | number: '1.2-2' }}</strong></div>
              <div><span>Última estancia</span><strong>{{ p.summary.lastStay ? (p.summary.lastStay | date: 'd/M/y') : '—' }}</strong></div>
            </div>
            <p class="muted sm">Las cifras cuentan las estadías como titular (no anuladas). El historial incluye también aquellas en las que figuró como acompañante.</p>
            <div class="tscroll">
              <table class="mini">
                <thead><tr><th>Ingreso</th><th>Salida</th><th>Sucursal</th><th>Hab.</th><th>Tarifa</th><th>Rol</th><th class="r">Importe</th><th>Folio</th><th>Estado</th></tr></thead>
                <tbody>
                  @for (s of p.stays; track s.id) {
                    <tr [class.cancel]="s.status === 'CANCELLED'">
                      <td class="nowrap">{{ s.checkInAt | date: 'd/M/y HH:mm' }}</td>
                      <td class="nowrap">{{ (s.checkOutAt || s.plannedCheckoutAt) | date: 'd/M/y HH:mm' }}@if (!s.checkOutAt && s.status === 'OPEN') { <span class="sub">programada</span> }</td>
                      <td>{{ s.branch || '—' }}</td>
                      <td>{{ s.room || '—' }}</td>
                      <td>{{ s.rate || '—' }}@if (s.renewals > 0) { <span class="sub">{{ s.renewals }} renovación(es)</span> }</td>
                      <td>{{ s.role === 'TITULAR' ? 'Titular' : 'Acompañante' }}</td>
                      <td class="r nowrap">S/ {{ s.priceAgreed | number: '1.2-2' }}</td>
                      <td class="mono">{{ s.folioCode || '—' }}</td>
                      <td><span class="st" [class]="'st-' + s.status">{{ stayStatus(s.status) }}</span></td>
                    </tr>
                  } @empty { <tr><td colspan="9" class="muted center">Sin estadías registradas.</td></tr> }
                </tbody>
              </table>
            </div>
            @if (p.stays.length >= 100) { <p class="muted sm">Se muestran las 100 estadías más recientes.</p> }
          }
          @case ('fidelizacion') {
            @if (!p.loyalty.programActive) {
              <div class="loy-off"><i class="pi pi-pause-circle"></i><div><strong>Programa de fidelización no activo</strong><span>Los niveles, saldos y vencimientos se mostrarán aquí cuando el programa se inicie formalmente desde Fidelización › Configuración.</span></div></div>
            }
            <div class="dgrid three">
              <div><span>Nivel actual</span><strong>@if (p.loyalty.tierColor) {<i class="dot" [style.background]="p.loyalty.tierColor"></i>}{{ p.loyalty.tierName || 'Sin nivel' }}</strong></div>
              <div><span>Progreso al siguiente nivel</span><strong>—</strong></div>
              <div><span>Multiplicador</span><strong>—</strong></div>
              <div><span>Saldo disponible</span><strong class="gr">{{ p.loyalty.points | number }} pts</strong></div>
              <div><span>Equivalencia en soles</span><strong>{{ p.loyalty.equivalenceSoles === null ? '—' : ('S/ ' + (p.loyalty.equivalenceSoles | number: '1.2-2')) }}</strong></div>
              <div><span>Puntos históricos</span><strong>{{ p.loyalty.lifetimeEarned | number }}</strong></div>
              <div><span>Canjeados</span><strong>{{ p.loyalty.lifetimeRedeemed | number }}</strong></div>
              <div><span>Vencidos</span><strong>{{ p.loyalty.lifetimeExpired | number }}</strong></div>
              <div><span>Próximos a vencer</span><strong>0</strong></div>
            </div>
            <p class="muted sm">Beneficios del nivel: se configuran en Fidelización › Niveles de fidelización.</p>
          }
          @case ('historial') {
            @if (movLoading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando movimientos…</span></div> }
            @else if (movs().length === 0) {
              <div class="empty"><i class="pi pi-history"></i><strong>Sin movimientos de puntos</strong><span>Este historial y Fidelización › Movimientos de puntos consultan la misma fuente auditable.@if (!p.loyalty.programActive) { Aún no hay movimientos porque el programa no está activo.}</span></div>
            } @else {
              <div class="tscroll">
                <table class="mini">
                  <thead><tr><th>Código</th><th>Fecha</th><th>Tipo</th><th>Origen</th><th>Sucursal</th><th class="r">Puntos</th><th class="r">Saldo</th><th>Vence</th><th>Estado</th><th>Responsable</th></tr></thead>
                  <tbody>
                    @for (m of movs(); track m.id) {
                      <tr>
                        <td class="nw">{{ m.code }}</td><td class="nw">{{ m.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                        <td>{{ m.typeLabel }}</td><td>{{ m.originLabel }}@if (m.originRef) { <span class="muted sm">· {{ m.originRef }}</span> }</td>
                        <td>{{ m.branchName || '—' }}</td>
                        <td class="r nw" [class.gr]="m.points > 0" [class.rd]="m.points < 0">{{ m.points > 0 ? '+' : '' }}{{ m.points | number }}</td>
                        <td class="r nw">{{ m.redeemableBefore | number }} → {{ m.redeemableAfter | number }}</td>
                        <td class="nw">{{ m.expiresAt ? (m.expiresAt | date: 'dd/MM/yyyy') : '—' }}</td>
                        <td>{{ m.status === 'REVERSED' ? 'Revertido' : 'Vigente' }}</td><td>{{ m.responsible }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
              @if (movTotal() > movs().length) { <p class="muted sm">Se muestran los {{ movs().length }} movimientos más recientes de {{ movTotal() }}.</p> }
            }
          }
          @case ('canjes') {
            @if (redLoading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando canjes…</span></div> }
            @else if (reds().length === 0) {
              <div class="empty"><i class="pi pi-gift"></i><strong>Sin canjes</strong><span>Las recompensas y beneficios utilizados por el cliente aparecerán aquí, cada uno unido a su movimiento de puntos.</span></div>
            } @else {
              <div class="tscroll">
                <table class="mini">
                  <thead><tr><th>Fecha</th><th>Recompensa</th><th class="r">Puntos</th><th class="r">Valor</th><th>Movimiento</th><th>Responsable</th><th>Estado</th></tr></thead>
                  <tbody>
                    @for (c of reds(); track c.id) {
                      <tr>
                        <td class="nw">{{ c.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                        <td>{{ c.rewardName }} <span class="muted sm">{{ c.rewardTypeLabel }}</span></td>
                        <td class="r nw rd">−{{ c.pointsUsed | number }}</td>
                        <td class="r nw">{{ c.valueGranted === null ? '—' : ('S/ ' + (c.valueGranted | number: '1.2-2')) }}</td>
                        <td class="nw">{{ c.movementCode }}</td><td class="nw">{{ c.responsible }}</td><td>{{ c.statusLabel }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          }
        }
      }
      <ng-template pTemplate="footer">
        @if (canEdit && profile()) { <p-button label="Editar" icon="pi pi-pencil" severity="secondary" [outlined]="true" (onClick)="editFromDetail()" /> }
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="detailVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Agregar a Lista Negra -->
    <p-dialog [(visible)]="banVisible" [modal]="true" [style]="{ width: '30rem', maxWidth: '96vw' }" header="🚫 Agregar a Lista Negra">
      <p class="muted sm">El cliente no podrá registrarse en ninguna habitación.</p>
      @if (banTarget(); as t) { <div class="banwho"><strong>{{ t.firstName }} {{ t.lastName }}</strong><span>{{ t.documentType }}: {{ t.documentNumber }}</span></div> }
      <div class="form">
        <label>Motivo del bloqueo *</label>
        <textarea [(ngModel)]="banReason" rows="4" placeholder="Ej: Daño a propiedad del hotel, comportamiento inapropiado, incumplimiento de normas, etc."></textarea>
      </div>
      <div class="form">
        <label>Modo en el check-in</label>
        <div class="modesel">
          <button type="button" [class.on]="banMode === 'AVISO'" (click)="banMode = 'AVISO'"><i class="pi pi-exclamation-triangle"></i> Solo aviso</button>
          <button type="button" class="blk" [class.on]="banMode === 'BLOQUEO'" (click)="banMode = 'BLOQUEO'"><i class="pi pi-ban"></i> Bloqueo total</button>
        </div>
        <p class="muted sm">Aviso: muestra la alerta al digitar el documento pero permite continuar. Bloqueo: impide el check-in por completo.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" icon="pi pi-times" (onClick)="banVisible = false" />
        <p-button label="Agregar a Lista Negra" icon="pi pi-ban" severity="danger" [loading]="saving()" (onClick)="doAddBlacklist()" />
      </ng-template>
    </p-dialog>

    <!-- Ver Lista Negra -->
    <p-dialog [(visible)]="blacklistVisible" [modal]="true" [style]="{ width: '42rem', maxWidth: '96vw' }" header="🚫 Lista Negra de Clientes">
      <p class="muted sm">Clientes que tienen prohibido el acceso al hotel.</p>
      @if (blacklist().length === 0) { <p class="muted center" style="padding:1.5rem">No hay clientes en la lista negra.</p> }
      @for (b of blacklist(); track b.id) {
        <div class="blrow">
          <div><strong>{{ b.firstName }} {{ b.lastName }}</strong>
            <span class="bmode" [class.block]="b.mode === 'BLOQUEO'">{{ b.mode === 'BLOQUEO' ? '⛔ Bloqueo total' : '⚠️ Solo aviso' }}</span>
            <span class="sub">DNI: {{ b.documentNumber }}</span>
            <span class="bmot"><i class="pi pi-exclamation-triangle"></i> {{ b.reason }}</span>
            <span class="sub">Bloqueado: {{ b.at ? (b.at | date: 'd/M/y') : '—' }}{{ b.by ? ' · ' + b.by : '' }}</span>
          </div>
          <div class="blact">
            @if (canUnblacklist) {
              <button class="modetgl" [disabled]="saving()" (click)="toggleMode(b)">{{ b.mode === 'BLOQUEO' ? 'Cambiar a aviso' : 'Cambiar a bloqueo' }}</button>
              <p-button label="Quitar" icon="pi pi-check-circle" severity="success" [outlined]="true" size="small" [loading]="saving()" (onClick)="doRemoveBlacklist(b)" />
            }
          </div>
        </div>
      }
      <ng-template pTemplate="footer"><p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="blacklistVisible = false" /></ng-template>
    </p-dialog>

    <!-- Crear / Editar (admin) -->
    <p-dialog [(visible)]="dialogVisible" [modal]="true" [style]="{ width: '560px', maxWidth: '96vw' }" [header]="form.id ? 'Editar cliente' : 'Nuevo cliente'">
      <div class="form g2">
        <div><label>Tipo de documento</label><p-select [options]="docTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.documentType" appendTo="body" styleClass="w" /></div>
        <div><label>Número</label><input pInputText [(ngModel)]="form.documentNumber" /></div>
        @if (form.documentType === 'DNI') {
          <div class="span2 reniec-row">
            <p-button label="Completar desde RENIEC" icon="pi pi-search" severity="secondary" [outlined]="true" size="small" [loading]="reniecBusy()" [disabled]="!dniReady()" (onClick)="fillFromReniec()" />
            <span class="muted sm">Propone nombres y apellidos por separado. Revisa y pulsa Guardar para confirmar.</span>
          </div>
        }
        <div><label>Nombres</label><input pInputText [(ngModel)]="form.firstName" /></div>
        <div><label>Apellidos</label><input pInputText [(ngModel)]="form.lastName" /></div>
        <div><label>Nacionalidad</label><input pInputText [(ngModel)]="form.nationality" placeholder="Ej: Peruana" /></div>
        <div><label>Celular</label><input pInputText [(ngModel)]="form.phone" /></div>
        <div class="span2"><label>Correo electrónico</label><input pInputText type="email" [(ngModel)]="form.email" /></div>
        <div class="span2"><label>Notas internas</label><input pInputText [(ngModel)]="form.notes" /></div>
        <div><label>Estado</label><p-select [options]="statusOptions" optionLabel="label" optionValue="value" [(ngModel)]="form.status" appendTo="body" styleClass="w" /></div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="dialogVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="saving()" (onClick)="save()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; max-width: 1360px; }
      .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.82rem; } .pad { padding: 2rem 0; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
      .head h1 { margin: 0; font-size: 1.4rem; display: inline-flex; align-items: center; gap: 0.5rem; } .head p { margin: 0.2rem 0 0; }
      .hactions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 0.8rem; margin-bottom: 0.8rem; }
      .card { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1rem 1.1rem; }
      .card .ci { display: flex; justify-content: space-between; align-items: center; color: var(--p-text-muted-color, #94a3b8); font-size: 0.82rem; } .card .ci i { opacity: 0.7; }
      .card .cv { font-size: 1.6rem; font-weight: 800; margin: 0.2rem 0; font-variant-numeric: tabular-nums; }
      .card .cf { font-size: 0.76rem; color: var(--p-text-muted-color, #94a3b8); }
      .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1rem 1.1rem; margin-bottom: 1rem; }
      .panel h3 { margin: 0 0 0.7rem; font-size: 1rem; } .ph { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 0.4rem; } .ph h3 { margin: 0; }
      .pts-h { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 0.7rem; } .pts-h > div { display: flex; flex-direction: column; } .pts-h h3 { margin: 0 0 0.15rem; display: flex; gap: 0.4rem; align-items: center; } .pts-h h3 i { color: #f59e0b; }
      .state { font-size: 0.74rem; font-weight: 700; padding: 0.2rem 0.6rem; border-radius: 999px; display: inline-flex; gap: 0.3rem; align-items: center; } .state.off { background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); }
      .state.on { background: rgba(16,185,129,0.15); color: #10b981; }
      .pts-g { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.6rem; }
      .pts-g > div { display: flex; flex-direction: column; gap: 0.1rem; padding: 0.6rem 0.8rem; border-radius: 10px; background: rgba(148,163,184,0.07); }
      .pts-g span { font-size: 0.76rem; color: var(--p-text-muted-color, #94a3b8); } .pts-g strong { font-size: 1.3rem; font-variant-numeric: tabular-nums; } .pts-g small { font-size: 0.7rem; color: var(--p-text-muted-color, #94a3b8); }
      .gr { color: #10b981; } .rd { color: #ef4444; } .nw { white-space: nowrap; }
      .dot { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 50%; margin-right: 0.35rem; vertical-align: middle; }
      .filters .frow { display: grid; grid-template-columns: 2fr repeat(5, minmax(120px, 1fr)) auto; gap: 0.7rem; align-items: end; }
      .fcol { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .fcol label { font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); } .fcol.end { align-self: end; }
      .cname { font-weight: 600; display: block; min-width: 11rem; } .sub { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); display: block; }
      .tier { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.75rem; font-weight: 700; padding: 0.12rem 0.5rem; border-radius: 999px; color: var(--tc); background: color-mix(in srgb, var(--tc) 16%, transparent); }
      .mono { font-family: monospace; } .c { text-align: center; } .r { text-align: right; } .nowrap { white-space: nowrap; }
      .acts { display: flex; align-items: center; justify-content: center; gap: 0.1rem; }
      .wa-wrap { display: inline-flex; }
      .ic { background: none; border: 0; cursor: pointer; color: var(--p-text-muted-color, #94a3b8); padding: 0 0.35rem; font-size: 1rem; } .ic:hover { color: var(--p-primary-color, #3b82f6); } .ic.ban:hover { color: #ef4444; }
      .ic:focus-visible { outline: 2px solid var(--p-primary-color, #3b82f6); outline-offset: 2px; border-radius: 4px; }
      .center { text-align: center; }
      .form { display: flex; flex-direction: column; gap: 0.35rem; } .form label { font-size: 0.82rem; color: var(--p-text-muted-color, #94a3b8); margin-top: 0.4rem; }
      .form textarea { resize: vertical; font: inherit; padding: 0.6rem 0.7rem; border-radius: 8px; border: 1px solid var(--p-content-border-color, #334155); background: var(--p-content-background, #0f172a); color: inherit; }
      .form.g2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 0.8rem; } .form.g2 .span2 { grid-column: 1 / -1; } .form.g2 label { margin-top: 0; }
      .reniec-row { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
      .banwho { background: var(--p-content-border-color, #334155); border-radius: 8px; padding: 0.7rem 0.9rem; margin: 0.5rem 0; } .banwho strong { display: block; }
      .dtabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); margin-bottom: 1rem; overflow-x: auto; }
      .dtabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.55rem 0.8rem; font: inherit; font-size: 0.86rem; font-weight: 600; cursor: pointer; white-space: nowrap; display: inline-flex; gap: 0.35rem; align-items: center; }
      .dtabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
      .dtabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: -2px; }
      .dgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem 1.2rem; } .dgrid.three { grid-template-columns: repeat(3, 1fr); margin-top: 0.8rem; }
      .dgrid > div { display: flex; flex-direction: column; gap: 0.1rem; } .dgrid span { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .dgrid .span2 { grid-column: 1 / -1; }
      .phone-row { display: inline-flex; align-items: center; gap: 0.3rem; } .notes { white-space: pre-wrap; font-weight: 500; }
      .hint { margin-top: 0.9rem; font-size: 0.8rem; padding: 0.6rem 0.8rem; border-radius: 8px; background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.3); display: flex; gap: 0.5rem; align-items: flex-start; }
      .dban { display: flex; gap: 0.6rem; align-items: flex-start; margin-top: 0.9rem; background: rgba(239,68,68,0.08); border: 1px solid rgba(239,68,68,0.3); border-radius: 8px; padding: 0.7rem; color: #ef4444; } .dban span { display: block; color: inherit; }
      .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.6rem; margin-bottom: 0.5rem; }
      .kpis > div { display: flex; flex-direction: column; padding: 0.6rem 0.8rem; border-radius: 10px; background: rgba(148,163,184,0.07); } .kpis span { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .kpis strong { font-size: 1.15rem; font-variant-numeric: tabular-nums; }
      .tscroll { overflow-x: auto; max-height: 48vh; overflow-y: auto; }
      table.mini { width: 100%; border-collapse: collapse; font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      table.mini th { text-align: left; font-weight: 600; font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); padding: 0.45rem 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); position: sticky; top: 0; background: var(--p-content-background, #1e293b); }
      table.mini td { padding: 0.45rem 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: top; } table.mini tr.cancel td { opacity: 0.55; }
      .st { font-size: 0.7rem; font-weight: 700; padding: 0.1rem 0.45rem; border-radius: 999px; background: rgba(148,163,184,0.15); }
      .st-OPEN { background: rgba(59,130,246,0.16); color: #60a5fa; } .st-CLOSED { background: rgba(16,185,129,0.15); color: #10b981; } .st-CANCELLED { background: rgba(239,68,68,0.14); color: #f87171; }
      .loy-off { display: flex; gap: 0.7rem; align-items: flex-start; padding: 0.8rem 0.9rem; border-radius: 10px; background: rgba(148,163,184,0.08); border: 1px dashed rgba(148,163,184,0.35); }
      .loy-off i { font-size: 1.3rem; color: var(--p-text-muted-color, #94a3b8); } .loy-off span { display: block; font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); margin-top: 0.15rem; }
      .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.35rem; padding: 2.2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
      .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 32rem; font-size: 0.84rem; }
      .blrow { display: flex; justify-content: space-between; align-items: center; gap: 1rem; border: 1px solid rgba(239,68,68,0.3); border-radius: 10px; padding: 0.8rem 1rem; margin-bottom: 0.6rem; }
      .blrow strong { display: block; color: #ef4444; } .bmot { display: block; font-size: 0.8rem; margin: 0.2rem 0; }
      .bmode { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; margin: 0.15rem 0; background: rgba(245,158,11,0.18); color: #fbbf24; } .bmode.block { background: rgba(239,68,68,0.2); color: #fca5a5; }
      .blact { display: flex; flex-direction: column; gap: 0.4rem; align-items: flex-end; }
      .modetgl { background: transparent; border: 1px solid rgba(148,163,184,0.4); color: #cbd5e1; border-radius: 7px; padding: 0.3rem 0.6rem; font-size: 0.75rem; cursor: pointer; white-space: nowrap; } .modetgl:hover:not(:disabled) { border-color: #64748b; } .modetgl:disabled { opacity: 0.5; cursor: not-allowed; }
      .modesel { display: flex; gap: 0.5rem; } .modesel button { flex: 1; background: transparent; border: 1px solid rgba(148,163,184,0.35); color: #94a3b8; border-radius: 8px; padding: 0.5rem; font-size: 0.82rem; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 0.35rem; }
      .modesel button.on { border-color: #f59e0b; background: rgba(245,158,11,0.14); color: #fbbf24; } .modesel button.blk.on { border-color: #ef4444; background: rgba(239,68,68,0.16); color: #fca5a5; }
      :host ::ng-deep .w, :host ::ng-deep .form input[pInputText], :host ::ng-deep .form .p-select { width: 100%; }
      :host ::ng-deep .gt .p-datatable-tbody > tr > td { font-size: 0.85rem; }
      @media (max-width: 1180px) { .filters .frow { grid-template-columns: repeat(3, 1fr); } .filters .fcol.grow { grid-column: 1 / -1; } }
      @media (max-width: 820px) {
        .filters .frow { grid-template-columns: 1fr 1fr; } .form.g2, .dgrid, .dgrid.three { grid-template-columns: 1fr; }
        .pts-g, .kpis { grid-template-columns: 1fr 1fr; }
      }
    `,
  ],
})
export class GuestsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;
  private readonly api = inject(CatalogApiService).guests;
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MessageService);

  readonly items = signal<GuestRow[]>([]);
  readonly total = signal(0);
  readonly stats = signal<Stats | null>(null);
  readonly blacklist = signal<BlacklistRow[]>([]);
  readonly profile = signal<Profile | null>(null);
  readonly detailLoading = signal(false);
  readonly movs = signal<LoyaltyMovementRow[]>([]);
  readonly movTotal = signal(0);
  readonly movLoading = signal(false);
  private movsFor: string | null = null;
  readonly reds = signal<RedemptionRow[]>([]);
  readonly redLoading = signal(false);
  private redsFor: string | null = null;
  readonly detailHeader = signal('Detalle del cliente');
  readonly dtab = signal<DetailTab>('general');
  readonly banTarget = signal<GuestRow | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly reniecBusy = signal(false);
  readonly tierOpts = signal<{ label: string; value: string }[]>([{ label: 'Todos', value: '' }]);
  readonly statusOptions = STATUS_OPTIONS;
  readonly docTypes = DOCUMENT_TYPE_OPTIONS;

  readonly detailTabs: { id: DetailTab; label: string; icon: string }[] = [
    { id: 'general', label: 'General', icon: 'pi-id-card' },
    { id: 'estadias', label: 'Estadías', icon: 'pi-building' },
    { id: 'fidelizacion', label: 'Fidelización y puntos', icon: 'pi-star' },
    { id: 'historial', label: 'Historial de puntos', icon: 'pi-history' },
    { id: 'canjes', label: 'Canjes', icon: 'pi-gift' },
  ];

  search = '';
  sortBy = 'spend';
  sortDir: 'asc' | 'desc' = 'desc';
  fStatus = '';
  fTier = '';
  fPoints = '';
  pageSize = 20;
  firstRow = 0;

  detailVisible = false;
  banVisible = false; banReason = ''; banMode: 'AVISO' | 'BLOQUEO' = 'AVISO';
  blacklistVisible = false;
  dialogVisible = false;
  form: Form = { ...EMPTY };

  readonly canCreate = this.auth.can('settings', 'create');
  readonly canEdit = this.auth.can('settings', 'edit');
  readonly canExport = this.auth.can('settings', 'view');
  readonly canBlacklistAdd = this.auth.can('operations', 'edit') || this.auth.can('settings', 'edit');
  readonly canUnblacklist = this.auth.can('settings', 'edit');
  // Total de clientes, activos e ingresos totales: solo administración (recepción no ve estos globales).
  readonly canSeeGlobals = this.auth.can('settings', 'view');

  readonly sortOpts = [
    { label: 'Gasto Total', value: 'spend' }, { label: 'Nombre', value: 'name' },
    { label: 'Última estancia', value: 'lastStay' }, { label: 'Estadías', value: 'reservations' }, { label: 'Puntos', value: 'points' },
  ];
  readonly orderOpts = [
    { label: 'Mayor a Menor', value: 'desc' }, { label: 'Menor a Mayor', value: 'asc' },
    { label: 'A - Z', value: 'asc' }, { label: 'Z - A', value: 'desc' },
  ];
  readonly statusFilterOpts = [
    { label: 'Todos', value: '' }, { label: 'Activo', value: 'active' }, { label: 'Inactivo', value: 'inactive' }, { label: 'Bloqueado', value: 'blacklisted' },
  ];
  readonly pointsOpts = [
    { label: 'Todos', value: '' }, { label: 'Con puntos disponibles', value: 'yes' }, { label: 'Sin puntos', value: 'no' },
  ];

  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void { this.loadStats(); this.loadTiers(); }

  loadStats(): void {
    this.http.get<ApiResponse<Stats>>(`${this.apiUrl}/guests/stats`).subscribe((r) => this.stats.set(r.data ?? null));
  }

  /** Niveles para el filtro «Nivel de fidelización». */
  private loadTiers(): void {
    // Niveles GLOBALES del Club RIZZOS (la cuenta de fidelización referencia estos niveles).
    this.http.get<ApiResponse<{ id: string; name: string; status: string }[]>>(`${this.apiUrl}/loyalty/levels/options`).subscribe({
      next: (r) => this.tierOpts.set([{ label: 'Todos', value: '' }, ...(r.data ?? []).map((t) => ({ label: t.name + (t.status === 'active' ? '' : ' (inactivo)'), value: t.id }))]),
      error: () => {},
    });
  }

  onLazy(ev: { first?: number; rows?: number | null }): void {
    this.firstRow = ev.first ?? 0;
    this.pageSize = ev.rows ?? 20;
    this.reload();
  }
  onSearchChange(): void { if (this.searchTimer) clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.refilter(), 350); }
  /** Un filtro cambió: vuelve a la primera página. */
  refilter(): void { this.firstRow = 0; this.reload(); }
  clearFilters(): void { this.search = ''; this.sortBy = 'spend'; this.sortDir = 'desc'; this.fStatus = ''; this.fTier = ''; this.fPoints = ''; this.refilter(); }

  private filterParams(): Record<string, string> {
    const p: Record<string, string> = { sortBy: this.sortBy, sortDir: this.sortDir };
    if (this.search) p['search'] = this.search;
    if (this.fStatus) p['status'] = this.fStatus;
    if (this.fTier) p['tierId'] = this.fTier;
    if (this.fPoints) p['hasPoints'] = this.fPoints;
    return p;
  }

  reload(): void {
    this.loading.set(true);
    const page = Math.floor(this.firstRow / this.pageSize) + 1;
    const params = { ...this.filterParams(), page: String(page), pageSize: String(this.pageSize) };
    this.http.get<ApiResponse<GuestRow[]>>(`${this.apiUrl}/guests`, { params }).subscribe({
      next: (r) => { this.items.set(r.data ?? []); this.total.set(r.meta?.total ?? (r.data?.length ?? 0)); this.loading.set(false); },
      error: () => this.loading.set(false),
    });
  }

  fullName(r: { firstName: string; lastName: string | null }): string { return `${r.firstName} ${r.lastName ?? ''}`.trim(); }
  waHint(r: GuestRow): string { return this.waHintPhone(r.phone); }
  /** Explica por qué el acceso directo a WhatsApp está deshabilitado ('' si está disponible). */
  waHintPhone(phone: string | null): string {
    if (!phone?.trim()) return 'El cliente no tiene celular registrado';
    return normalizeWaPhone(phone) ? '' : 'El celular registrado no es un número válido de WhatsApp';
  }
  stayStatus(s: string): string { return s === 'OPEN' ? 'En curso' : s === 'CLOSED' ? 'Finalizada' : s === 'CANCELLED' ? 'Anulada' : s; }

  // ── Detalle (pestañas) ──
  openDetails(r: GuestRow): void {
    this.dtab.set('general');
    this.profile.set(null);
    this.movs.set([]);
    this.movTotal.set(0);
    this.movsFor = null;
    this.reds.set([]);
    this.redsFor = null;
    this.detailHeader.set(this.fullName(r));
    this.detailVisible = true;
    this.detailLoading.set(true);
    this.http.get<ApiResponse<Profile>>(`${this.apiUrl}/guests/${r.id}/profile`).subscribe({
      next: (res) => { this.profile.set(res.data ?? null); this.detailLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.detailLoading.set(false); this.detailVisible = false; this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar la ficha.' }); },
    });
  }
  /** Al abrir la pestaña Historial carga los movimientos (misma fuente que el submenú). */
  selectTab(t: DetailTab): void {
    this.dtab.set(t);
    const id = this.profile()?.guest.id;
    if (t === 'canjes' && id && this.redsFor !== id) this.loadRedemptions(id);
    if (t !== 'historial' || !id || this.movsFor === id) return;
    this.movsFor = id;
    this.movLoading.set(true);
    this.http.get<ApiResponse<LoyaltyMovementRow[]>>(`${this.apiUrl}/guests/${id}/loyalty-movements`, { params: { pageSize: 50 } }).subscribe({
      next: (res) => { this.movs.set(res.data ?? []); this.movTotal.set(res.meta?.total ?? (res.data?.length ?? 0)); this.movLoading.set(false); },
      error: () => { this.movLoading.set(false); this.movsFor = null; this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el historial de puntos.' }); },
    });
  }
  /** Canjes del cliente: misma fuente que Fidelización › Recompensas › Historial de canjes. */
  private loadRedemptions(id: string): void {
    this.redsFor = id;
    this.redLoading.set(true);
    this.http.get<ApiResponse<RedemptionRow[]>>(`${this.apiUrl}/guests/${id}/loyalty-redemptions`, { params: { pageSize: 50 } }).subscribe({
      next: (res) => { this.reds.set(res.data ?? []); this.redLoading.set(false); },
      error: () => { this.redLoading.set(false); this.redsFor = null; this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudieron cargar los canjes.' }); },
    });
  }
  editFromDetail(): void {
    const p = this.profile();
    if (!p) return;
    const g = p.guest;
    this.detailVisible = false;
    this.form = { id: g.id, documentType: g.documentType as DocumentType, documentNumber: g.documentNumber, firstName: g.firstName, lastName: g.lastName ?? '', nationality: g.nationality ?? '', phone: g.phone ?? '', email: g.email ?? '', notes: g.notes ?? '', status: g.status as 'active' | 'inactive' };
    this.dialogVisible = true;
  }

  // ── Lista Negra ──
  openBlacklist(): void {
    this.blacklistVisible = true;
    this.http.get<ApiResponse<BlacklistRow[]>>(`${this.apiUrl}/guests/blacklist`).subscribe((r) => this.blacklist.set(r.data ?? []));
  }
  openAddBlacklist(r: GuestRow): void { this.banTarget.set(r); this.banReason = ''; this.banMode = 'AVISO'; this.banVisible = true; }
  doAddBlacklist(): void {
    const t = this.banTarget();
    if (!t) return;
    if (this.banReason.trim().length < 3) { this.toast.add({ severity: 'warn', summary: 'Motivo', detail: 'Indica el motivo del bloqueo.' }); return; }
    this.saving.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.apiUrl}/guests/${t.id}/blacklist`, { reason: this.banReason.trim(), mode: this.banMode }).subscribe({
      next: () => { this.saving.set(false); this.banVisible = false; this.toast.add({ severity: 'success', summary: 'Bloqueado', detail: 'Cliente agregado a Lista Negra.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo bloquear.' }); },
    });
  }
  /** Admin: cambia el modo AVISO/BLOQUEO de un cliente ya en lista negra. */
  toggleMode(b: BlacklistRow): void {
    const mode = b.mode === 'BLOQUEO' ? 'AVISO' : 'BLOQUEO';
    this.saving.set(true);
    this.http.patch<ApiResponse<unknown>>(`${this.apiUrl}/guests/${b.id}/blacklist-mode`, { mode }).subscribe({
      next: () => { this.saving.set(false); this.blacklist.set(this.blacklist().map((x) => x.id === b.id ? { ...x, mode } : x)); this.toast.add({ severity: 'success', summary: 'Modo actualizado', detail: mode === 'BLOQUEO' ? 'Ahora bloquea el check-in.' : 'Ahora solo avisa.' }); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cambiar el modo.' }); },
    });
  }
  doRemoveBlacklist(b: BlacklistRow): void {
    this.saving.set(true);
    this.http.request<ApiResponse<unknown>>('delete', `${this.apiUrl}/guests/${b.id}/blacklist`).subscribe({
      next: () => { this.saving.set(false); this.toast.add({ severity: 'success', summary: 'Desbloqueado', detail: '' }); this.blacklist.set(this.blacklist().filter((x) => x.id !== b.id)); this.reload(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo quitar.' }); },
    });
  }

  // ── Exportar (admin): respeta búsqueda, filtros y orden actuales ──
  exportXlsx(): void {
    this.http.get<ApiResponse<GuestRow[]>>(`${this.apiUrl}/guests/export`, { params: this.filterParams() }).subscribe({
      next: (r) => {
        const rows = (r.data ?? []).map((g) => [
          `${g.documentType} ${g.documentNumber}`, g.firstName, g.lastName ?? '', g.phone ?? '', g.email ?? '', g.nationality ?? '',
          g.tierName ?? '', g.points, g.reservas, g.gastoTotal.toFixed(2), g.promedio.toFixed(2), g.lastStay ? new Date(g.lastStay).toLocaleDateString('es-PE') : '',
          g.blacklisted ? 'Bloqueado' : (g.status === 'active' ? 'Activo' : 'Inactivo'),
        ]);
        downloadCsv(`clientes-${new Date().toISOString().slice(0, 10)}`, ['Documento', 'Nombres', 'Apellidos', 'Celular', 'Correo', 'Nacionalidad', 'Nivel', 'Puntos disponibles', 'Estadías', 'Gasto Total', 'Gasto Promedio', 'Última Estancia', 'Estado'], rows);
      },
      error: (e: HttpErrorResponse) => this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo exportar.' }),
    });
  }

  // ── Crear / Editar (admin) ──
  openNew(): void { this.form = { ...EMPTY }; this.dialogVisible = true; }
  openEdit(r: GuestRow): void {
    this.form = { id: r.id, documentType: r.documentType as DocumentType, documentNumber: r.documentNumber, firstName: r.firstName, lastName: r.lastName ?? '', nationality: r.nationality ?? '', phone: r.phone ?? '', email: r.email ?? '', notes: r.notes ?? '', status: r.status as 'active' | 'inactive' };
    this.dialogVisible = true;
  }
  dniReady(): boolean { return /^\d{8}$/.test(this.form.documentNumber.trim()); }
  /** Propone nombres y apellidos separados desde RENIEC; el usuario confirma con Guardar (sin reglas automáticas). */
  fillFromReniec(): void {
    const doc = this.form.documentNumber.trim();
    if (!/^\d{8}$/.test(doc)) return;
    this.reniecBusy.set(true);
    this.http.get<ApiResponse<{ firstName: string; lastName: string; fullName: string }>>(`${this.apiUrl}/reniec/dni`, { params: { numero: doc } }).subscribe({
      next: (res) => {
        this.reniecBusy.set(false);
        const d = res.data;
        if (!d?.firstName) { this.toast.add({ severity: 'info', summary: 'RENIEC', detail: 'Sin resultados para ese DNI.' }); return; }
        this.form.firstName = d.firstName;
        this.form.lastName = d.lastName ?? '';
        this.toast.add({ severity: 'info', summary: 'RENIEC', detail: 'Nombres y apellidos propuestos. Revisa y pulsa Guardar.' });
      },
      error: (e: HttpErrorResponse) => { this.reniecBusy.set(false); this.toast.add({ severity: 'error', summary: 'RENIEC', detail: e.error?.error?.message ?? 'No se pudo consultar el DNI.' }); },
    });
  }
  save(): void {
    const { id, ...dto } = this.form;
    this.saving.set(true);
    const req$ = id ? this.api.update(id, dto as Partial<Guest>) : this.api.create(dto as Partial<Guest>);
    req$.subscribe({
      next: () => { this.saving.set(false); this.dialogVisible = false; this.toast.add({ severity: 'success', summary: 'Guardado', detail: 'Cliente guardado.' }); this.reload(); this.loadStats(); },
      error: (err: HttpErrorResponse) => { this.saving.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }
}
