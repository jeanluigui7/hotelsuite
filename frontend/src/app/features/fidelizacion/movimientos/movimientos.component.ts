import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { downloadCsv } from '../../../core/utils/export';

interface Movement {
  id: string; code: string; createdAt: string; guestId: string; guestName: string; document: string | null;
  type: string; typeLabel: string; originType: string; originLabel: string; originId: string | null; originRef: string | null;
  branchId: string | null; branchName: string | null; points: number; redeemableDelta: number; categoryDelta: number;
  redeemableBefore: number; redeemableAfter: number; categoryBefore: number; categoryAfter: number;
  expiresAt: string | null; remainingPoints: number | null; status: string; statusLabel: string; responsible: string; isSystem: boolean;
}
interface LinkedMovement { id: string; code: string; type: string; points: number; createdAt: string }
interface MovementDetail extends Movement {
  eligibleAmount: number | null; multiplier: number | null; rule: unknown; tierAtTime: string | null; reason: string | null;
  masterKeyUsed: boolean; dedupeKey: string | null; reversalOf: LinkedMovement | null; reversals: LinkedMovement[];
  consumedFrom: { lotCode: string; lotId: string; points: number; lotDate: string; lotExpiresAt: string | null }[];
  consumedBy: { code: string; id: string; type: string; points: number; at: string }[];
}
interface Summary { total: number; pointsIn: number; pointsOut: number; reversed: number; byType: { type: string; label: string; count: number; points: number }[] }
interface Opt { value: string; label: string }
interface FilterOptions { types: Opt[]; origins: Opt[]; statuses: Opt[]; users: Opt[]; branches: Opt[] }

const ALL: Opt = { value: '', label: 'Todos' };
const PAGE_SIZES = [{ value: 25, label: '25' }, { value: 50, label: '50' }, { value: 100, label: '100' }];
/** Tono del chip por tipo de movimiento (información, no decoración). */
const TYPE_TONE: Record<string, string> = {
  ACCUMULATION: 'in', BONUS: 'in', REDEMPTION: 'out', EXPIRATION: 'warn', REVERSAL: 'rev', ADJUSTMENT: 'adj', RESET: 'out',
};
const RULE_LABEL: Record<string, string> = {
  pointsPerSol: 'Puntos por S/ 1', rounding: 'Redondeo', baseAmount: 'Base de cálculo', multiplier: 'Multiplicador',
  tier: 'Nivel', rule: 'Regla', promotion: 'Promoción', reward: 'Recompensa',
};

/**
 * Movimientos de puntos (T4): registro centralizado, auditable y de SOLO LECTURA del historial de puntos.
 * Misma fuente que la pestaña «Historial de puntos» de la ficha del cliente. No hay edición ni borrado:
 * las correcciones serán movimientos compensatorios autorizados (clave maestra, T7).
 */
@Component({
  selector: 'app-movimientos-puntos',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, SelectModule],
  template: `
    <section class="mv">
      <header class="head">
        <div>
          <h1><i class="pi pi-history"></i> Movimientos de puntos</h1>
          <p class="muted">Registro único y auditable del Club RIZZOS. Es la misma fuente que el historial de puntos de cada cliente.</p>
        </div>
        <p-button label="Exportar Excel" icon="pi pi-file-excel" severity="secondary" [outlined]="true" [loading]="exporting()" (onClick)="exportCsv()" />
      </header>

      <p class="note"><i class="pi pi-lock"></i><span>Los movimientos confirmados <strong>no se editan ni se eliminan</strong>. Una corrección se registra como un movimiento compensatorio autorizado, que deja trazado el original.</span></p>

      <div class="cards">
        <div class="card"><span>Movimientos</span><strong>{{ summary()?.total ?? 0 | number }}</strong><small>Con los filtros aplicados</small></div>
        <div class="card"><span>Puntos ingresados</span><strong class="gr">+{{ summary()?.pointsIn ?? 0 | number }}</strong><small>Acumulaciones, bonificaciones y ajustes positivos</small></div>
        <div class="card"><span>Puntos descontados</span><strong class="rd">−{{ summary()?.pointsOut ?? 0 | number }}</strong><small>Canjes, vencimientos y ajustes negativos</small></div>
        <div class="card"><span>Revertidos</span><strong>{{ summary()?.reversed ?? 0 | number }}</strong><small>Compensados por una reversión</small></div>
      </div>

      <div class="panel filters">
        <div class="frow">
          <div class="f grow"><label for="mv-q">Buscar</label>
            <span class="srch"><i class="pi pi-search"></i><input id="mv-q" pInputText [(ngModel)]="search" (keyup.enter)="apply()" placeholder="Cliente, DNI, identificador (PM-…) o referencia" /></span>
          </div>
          <div class="f"><label for="mv-from">Desde</label><input id="mv-from" pInputText type="date" [(ngModel)]="from" (change)="apply()" /></div>
          <div class="f"><label for="mv-to">Hasta</label><input id="mv-to" pInputText type="date" [(ngModel)]="to" (change)="apply()" /></div>
        </div>
        <div class="frow">
          <div class="f"><label>Tipo</label><p-select [options]="opts().types" optionLabel="label" optionValue="value" [(ngModel)]="type" (onChange)="apply()" appendTo="body" styleClass="w" /></div>
          <div class="f"><label>Origen</label><p-select [options]="opts().origins" optionLabel="label" optionValue="value" [(ngModel)]="origin" (onChange)="apply()" appendTo="body" styleClass="w" /></div>
          <div class="f"><label>Estado</label><p-select [options]="opts().statuses" optionLabel="label" optionValue="value" [(ngModel)]="status" (onChange)="apply()" appendTo="body" styleClass="w" /></div>
          <div class="f"><label>Responsable</label><p-select [options]="opts().users" optionLabel="label" optionValue="value" [(ngModel)]="user" (onChange)="apply()" appendTo="body" styleClass="w" [filter]="opts().users.length > 8" /></div>
          <div class="f"><label>Sucursal de origen</label><p-select [options]="opts().branches" optionLabel="label" optionValue="value" [(ngModel)]="branch" (onChange)="apply()" appendTo="body" styleClass="w" /></div>
          <div class="f end"><p-button label="Limpiar" icon="pi pi-filter-slash" severity="secondary" [text]="true" (onClick)="clear()" /></div>
        </div>
      </div>

      <div class="panel">
        <div class="tscroll">
          <table class="tbl">
            <thead><tr>
              <th>Identificador</th><th>Fecha y hora</th><th>Cliente</th><th>Documento</th><th>Tipo</th><th>Origen</th><th>Referencia</th>
              <th class="r">Puntos</th><th class="r">Saldo anterior</th><th class="r">Saldo resultante</th><th>Responsable</th><th>Estado</th><th class="r">Acciones</th>
            </tr></thead>
            <tbody>
              @for (m of items(); track m.id) {
                <tr [class.rev]="m.status === 'REVERSED'">
                  <td class="nw mono">{{ m.code }}</td>
                  <td class="nw">{{ m.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                  <td class="name">{{ m.guestName }}</td>
                  <td class="nw">{{ m.document || '—' }}</td>
                  <td><span class="chip" [class]="'chip ' + tone(m.type)">{{ m.typeLabel }}</span></td>
                  <td class="nw">{{ m.originLabel }}</td>
                  <td class="nw">{{ m.originRef || '—' }}</td>
                  <td class="r nw strong" [class.gr]="m.points > 0" [class.rd]="m.points < 0">{{ m.points > 0 ? '+' : '' }}{{ m.points | number }}</td>
                  <td class="r">{{ m.redeemableBefore | number }}</td>
                  <td class="r">{{ m.redeemableAfter | number }}</td>
                  <td class="nw">@if (m.isSystem) { <i class="pi pi-cog sm"></i> }{{ m.responsible }}</td>
                  <td><span class="st" [class.on]="m.status === 'CONFIRMED'">{{ m.statusLabel }}</span></td>
                  <td class="r"><p-button icon="pi pi-eye" [text]="true" [rounded]="true" ariaLabel="Ver detalle" (onClick)="openDetail(m.id)" /></td>
                </tr>
              }
            </tbody>
          </table>
          @if (!loading() && items().length === 0) {
            <div class="empty"><i class="pi pi-history"></i>
              <strong>{{ hasFilters() ? 'Sin movimientos para estos filtros' : 'Aún no hay movimientos de puntos' }}</strong>
              <span>{{ hasFilters() ? 'Prueba con otros filtros o límpialos.' : 'El programa de fidelización no está activo: todavía no se generan, canjean ni vencen puntos.' }}</span>
            </div>
          }
          @if (loading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando movimientos…</span></div> }
        </div>
        <div class="pager">
          <span class="muted sm">{{ rangeText() }}</span>
          <div class="pg">
            <label class="muted sm" for="mv-ps">Filas</label>
            <p-select inputId="mv-ps" [options]="pageSizes" optionLabel="label" optionValue="value" [(ngModel)]="pageSize" (onChange)="apply()" appendTo="body" />
            <p-button icon="pi pi-angle-left" [text]="true" [rounded]="true" ariaLabel="Página anterior" [disabled]="page() <= 1" (onClick)="go(page() - 1)" />
            <span class="sm">Página {{ page() }} de {{ pages() }}</span>
            <p-button icon="pi pi-angle-right" [text]="true" [rounded]="true" ariaLabel="Página siguiente" [disabled]="page() >= pages()" (onClick)="go(page() + 1)" />
          </div>
        </div>
      </div>
    </section>

    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '50rem', maxWidth: '96vw' }" [header]="detail() ? 'Movimiento ' + detail()!.code : 'Movimiento'" [draggable]="false">
      @if (detailLoading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando…</span></div> }
      @if (!detailLoading()) { @if (detail(); as d) {
        <div class="dtop">
          <span class="chip lg" [class]="'chip lg ' + tone(d.type)">{{ d.typeLabel }}</span>
          <strong class="big" [class.gr]="d.points > 0" [class.rd]="d.points < 0">{{ d.points > 0 ? '+' : '' }}{{ d.points | number }} pts</strong>
          <span class="st" [class.on]="d.status === 'CONFIRMED'">{{ d.statusLabel }}</span>
        </div>

        <h4>Operación de origen</h4>
        <dl class="dg">
          <div><dt>Cliente</dt><dd>{{ d.guestName }} <span class="muted sm">{{ d.document }}</span></dd></div>
          <div><dt>Fecha y hora</dt><dd>{{ d.createdAt | date: 'dd/MM/yyyy HH:mm:ss' }}</dd></div>
          <div><dt>Origen</dt><dd>{{ d.originLabel }}</dd></div>
          <div><dt>Referencia</dt><dd>{{ d.originRef || '—' }}</dd></div>
          <div><dt>Sucursal de origen</dt><dd>{{ d.branchName || 'Global (sin sucursal)' }}</dd></div>
          <div><dt>Responsable</dt><dd>{{ d.responsible }}</dd></div>
        </dl>

        <h4>Cálculo (valores congelados al registrar)</h4>
        <dl class="dg">
          <div><dt>Importe elegible</dt><dd>{{ d.eligibleAmount === null ? '—' : ('S/ ' + (d.eligibleAmount | number: '1.2-2')) }}</dd></div>
          <div><dt>Multiplicador</dt><dd>{{ d.multiplier === null ? '—' : ((d.multiplier | number: '1.2-2') + 'x') }}</dd></div>
          <div><dt>Nivel al momento</dt><dd>{{ d.tierAtTime || 'Sin nivel' }}</dd></div>
        </dl>
        <div class="rule"><span class="muted sm">Regla aplicada</span>
          @if (ruleRows(d.rule).length) {
            <dl class="dg">@for (r of ruleRows(d.rule); track r.k) { <div><dt>{{ r.k }}</dt><dd>{{ r.v }}</dd></div> }</dl>
          } @else { <span class="sm">Sin regla registrada (movimiento manual o administrativo).</span> }
        </div>

        <h4>Puntos y saldos</h4>
        <dl class="dg">
          <div><dt>Canjeables</dt><dd>{{ signed(d.redeemableDelta) }} · {{ d.redeemableBefore | number }} → {{ d.redeemableAfter | number }}</dd></div>
          <div><dt>De categoría (nivel)</dt><dd>{{ signed(d.categoryDelta) }} · {{ d.categoryBefore | number }} → {{ d.categoryAfter | number }}</dd></div>
          <div><dt>Vencimiento</dt><dd>{{ d.expiresAt ? (d.expiresAt | date: 'dd/MM/yyyy') : 'No aplica' }}</dd></div>
          @if (d.remainingPoints !== null) { <div><dt>Disponible del lote</dt><dd>{{ d.remainingPoints | number }} pts</dd></div> }
        </dl>

        <h4>Auditoría</h4>
        <dl class="dg">
          <div class="s2"><dt>Motivo</dt><dd>{{ d.reason || '—' }}</dd></div>
          <div><dt>Clave maestra</dt><dd>{{ d.masterKeyUsed ? 'Utilizada' : 'No utilizada' }}</dd></div>
          <div class="s3"><dt>Clave anti-duplicados</dt><dd class="mono sm">{{ d.dedupeKey || '—' }}</dd></div>
        </dl>

        @if (d.reversalOf || d.reversals.length) {
          <h4>Reversión</h4>
          @if (d.reversalOf) { <p class="link">Revierte al movimiento <button type="button" class="lnk" (click)="openDetail(d.reversalOf.id)">{{ d.reversalOf.code }}</button> ({{ signed(d.reversalOf.points) }} pts · {{ d.reversalOf.createdAt | date: 'dd/MM/yyyy HH:mm' }})</p> }
          @for (r of d.reversals; track r.id) { <p class="link">Revertido por <button type="button" class="lnk" (click)="openDetail(r.id)">{{ r.code }}</button> ({{ signed(r.points) }} pts · {{ r.createdAt | date: 'dd/MM/yyyy HH:mm' }})</p> }
        }
        @if (d.consumedFrom.length) {
          <h4>Puntos tomados de (lotes, vencimiento más próximo primero)</h4>
          <ul class="lots">@for (c of d.consumedFrom; track c.lotId) { <li><button type="button" class="lnk" (click)="openDetail(c.lotId)">{{ c.lotCode }}</button> · {{ c.points | number }} pts · vence {{ c.lotExpiresAt ? (c.lotExpiresAt | date: 'dd/MM/yyyy') : 'sin vencimiento' }}</li> }</ul>
        }
        @if (d.consumedBy.length) {
          <h4>Usos de este lote</h4>
          <ul class="lots">@for (c of d.consumedBy; track c.id) { <li><button type="button" class="lnk" (click)="openDetail(c.id)">{{ c.code }}</button> · {{ c.points | number }} pts · {{ c.at | date: 'dd/MM/yyyy HH:mm' }}</li> }</ul>
        }
      } }
      <ng-template pTemplate="footer"><p-button label="Cerrar" (onClick)="detailVisible = false" /></ng-template>
    </p-dialog>
  `,
  styles: [`
    .mv { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .head h1 { margin: 0; font-size: 1.5rem; display: flex; gap: 0.5rem; align-items: center; } .head p { margin: 0.3rem 0 0; }
    .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.8rem; } .mono { font-family: ui-monospace, monospace; }
    .gr { color: #10b981; } .rd { color: #ef4444; } .nw { white-space: nowrap; } .r { text-align: right; } .strong { font-weight: 700; }
    .note { margin: 0; padding: 0.7rem 0.9rem; border-radius: 10px; background: rgba(148,163,184,0.1); border: 1px solid rgba(148,163,184,0.25); font-size: 0.85rem; display: flex; gap: 0.5rem; align-items: flex-start; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.75rem; }
    .card, .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; }
    .card { padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.2rem; }
    .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); } .card strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; } .card small { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); }
    .panel { padding: 1rem; display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .frow { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.75rem; align-items: end; }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .f label { font-size: 0.8rem; font-weight: 600; } .f.grow { grid-column: span 2; } .f.end { align-items: flex-end; }
    .srch { position: relative; display: block; } .srch i { position: absolute; left: 0.75rem; top: 50%; transform: translateY(-50%); color: var(--p-text-muted-color, #94a3b8); }
    .srch input { width: 100%; padding-left: 2.2rem; }
    :host ::ng-deep .w { width: 100%; }
    .tscroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: 0.84rem; font-variant-numeric: tabular-nums; min-width: 82rem; }
    .tbl th { text-align: left; font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); padding: 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); white-space: nowrap; }
    .tbl th.r { text-align: right; }
    .tbl td { padding: 0.45rem 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: middle; }
    .tbl td.name { min-width: 11rem; }
    .tbl tr.rev td:not(:last-child) { opacity: 0.6; }
    .chip { font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; white-space: nowrap; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); }
    .chip.in { background: rgba(16,185,129,0.15); color: #10b981; } .chip.out { background: rgba(239,68,68,0.15); color: #f87171; }
    .chip.warn { background: rgba(234,179,8,0.15); color: #facc15; } .chip.rev { background: rgba(139,92,246,0.15); color: #a78bfa; } .chip.adj { background: rgba(14,165,233,0.15); color: #38bdf8; }
    .chip.lg { font-size: 0.9rem; padding: 0.3rem 0.8rem; }
    .st { font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(139,92,246,0.15); color: #a78bfa; white-space: nowrap; }
    .st.on { background: rgba(16,185,129,0.15); color: #10b981; }
    .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.4rem; padding: 2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
    .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 34rem; font-size: 0.85rem; }
    .pager { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
    .pg { display: flex; align-items: center; gap: 0.4rem; }
    .dtop { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; margin-bottom: 0.5rem; } .big { font-size: 1.4rem; font-variant-numeric: tabular-nums; }
    h4 { margin: 1rem 0 0.5rem; font-size: 0.9rem; }
    .dg { margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.6rem 1rem; }
    .dg dt { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .dg dd { margin: 0.15rem 0 0; font-weight: 600; font-size: 0.86rem; overflow-wrap: anywhere; }
    .s2 { grid-column: span 2; } .s3 { grid-column: span 3; }
    .rule { margin-top: 0.6rem; padding: 0.6rem 0.8rem; border-radius: 10px; background: rgba(148,163,184,0.08); display: flex; flex-direction: column; gap: 0.4rem; }
    .link { margin: 0.25rem 0; font-size: 0.86rem; }
    .lnk { background: none; border: 0; padding: 0; color: var(--p-primary-color, #10b981); font: inherit; font-weight: 700; cursor: pointer; text-decoration: underline; }
    .lnk:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .lots { margin: 0; padding-left: 1.1rem; font-size: 0.86rem; display: flex; flex-direction: column; gap: 0.25rem; }
    @media (max-width: 640px) { .dg { grid-template-columns: 1fr 1fr; } .s3 { grid-column: span 2; } .f.grow { grid-column: auto; } }
  `],
})
export class MovimientosComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(MessageService);
  private readonly route = inject(ActivatedRoute);
  private readonly api = `${environment.apiUrl}/loyalty/movements`;

  readonly items = signal<Movement[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly pages = signal(1);
  readonly loading = signal(false);
  readonly exporting = signal(false);
  readonly summary = signal<Summary | null>(null);
  readonly opts = signal<FilterOptions>({ types: [ALL], origins: [ALL], statuses: [ALL], users: [ALL], branches: [ALL] });
  readonly detail = signal<MovementDetail | null>(null);
  readonly detailLoading = signal(false);
  readonly pageSizes = PAGE_SIZES;

  search = ''; from = ''; to = ''; type = ''; origin = ''; status = ''; user = ''; branch = '';
  pageSize = 25;
  detailVisible = false;

  ngOnInit(): void {
    // Enlace desde otras pantallas (p. ej. historial de canjes): ?search=PM-…
    const q = this.route.snapshot.queryParamMap.get('search');
    if (q) this.search = q;
    this.http.get<ApiResponse<FilterOptions>>(`${this.api}/filters`).subscribe({
      next: (r) => {
        const o = r.data;
        if (o) this.opts.set({ types: [ALL, ...o.types], origins: [ALL, ...o.origins], statuses: [ALL, ...o.statuses], users: [ALL, ...o.users], branches: [ALL, ...o.branches] });
      },
      error: () => {},
    });
    this.load();
  }

  /** Mismos filtros para listado, indicadores y exportación. Fechas: día local completo. */
  private filterParams(): HttpParams {
    let p = new HttpParams();
    const set = (k: string, v: string) => { if (v) p = p.set(k, v); };
    set('search', this.search.trim());
    set('type', this.type); set('originType', this.origin); set('status', this.status); set('userId', this.user);
    // `originBranchId` (no `branchId`: ese lo agrega el interceptor con la sucursal activa).
    set('originBranchId', this.branch);
    if (this.from) set('from', new Date(`${this.from}T00:00:00`).toISOString());
    if (this.to) set('to', new Date(`${this.to}T23:59:59.999`).toISOString());
    return p;
  }

  load(): void {
    this.loading.set(true);
    const params = this.filterParams().set('page', this.page()).set('pageSize', this.pageSize);
    this.http.get<ApiResponse<Movement[]>>(this.api, { params }).subscribe({
      next: (r) => {
        this.items.set(r.data ?? []);
        const total = Number(r.meta?.total ?? 0);
        this.total.set(total);
        this.pages.set(Math.max(1, Math.ceil(total / this.pageSize)));
        this.loading.set(false);
      },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.fail(e, 'No se pudieron cargar los movimientos.'); },
    });
    this.http.get<ApiResponse<Summary>>(`${this.api}/summary`, { params: this.filterParams() }).subscribe({ next: (r) => this.summary.set(r.data ?? null), error: () => {} });
  }

  apply(): void {
    if (this.from && this.to && this.from > this.to) {
      this.toast.add({ severity: 'warn', summary: 'Periodo inválido', detail: 'La fecha «Desde» no puede ser posterior a «Hasta».' });
      return;
    }
    this.page.set(1);
    this.load();
  }
  go(p: number): void { this.page.set(p); this.load(); }
  clear(): void {
    this.search = ''; this.from = ''; this.to = ''; this.type = ''; this.origin = ''; this.status = ''; this.user = ''; this.branch = '';
    this.apply();
  }
  hasFilters(): boolean {
    return !!(this.search.trim() || this.from || this.to || this.type || this.origin || this.status || this.user || this.branch);
  }
  rangeText(): string {
    const t = this.total();
    if (!t) return '0 movimientos';
    const a = (this.page() - 1) * this.pageSize + 1;
    return `${a.toLocaleString('es-PE')}–${Math.min(t, a + this.pageSize - 1).toLocaleString('es-PE')} de ${t.toLocaleString('es-PE')} movimientos`;
  }

  tone(type: string): string { return TYPE_TONE[type] ?? ''; }
  signed(n: number): string { return `${n > 0 ? '+' : ''}${n.toLocaleString('es-PE')}`; }
  /** La regla congelada es un JSON libre: se muestra como pares legibles (sin datos técnicos). */
  ruleRows(rule: unknown): { k: string; v: string }[] {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return [];
    return Object.entries(rule as Record<string, unknown>)
      .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
      .map(([k, v]) => ({ k: RULE_LABEL[k] ?? k, v: typeof v === 'boolean' ? (v ? 'Sí' : 'No') : String(v) }));
  }

  openDetail(id: string): void {
    this.detailVisible = true;
    this.detailLoading.set(true);
    this.http.get<ApiResponse<MovementDetail>>(`${this.api}/${id}`).subscribe({
      next: (r) => { this.detail.set(r.data ?? null); this.detailLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.detailLoading.set(false); this.detailVisible = false; this.fail(e, 'No se pudo cargar el movimiento.'); },
    });
  }

  exportCsv(): void {
    this.exporting.set(true);
    this.http.get<ApiResponse<Movement[]>>(`${this.api}/export`, { params: this.filterParams() }).subscribe({
      next: (r) => {
        this.exporting.set(false);
        const rows = (r.data ?? []).map((m) => [
          m.code, new Date(m.createdAt).toLocaleString('es-PE'), m.guestName, m.document, m.typeLabel, m.originLabel, m.originRef,
          m.branchName ?? 'Global', m.points, m.redeemableBefore, m.redeemableAfter, m.categoryDelta,
          m.expiresAt ? new Date(m.expiresAt).toLocaleDateString('es-PE') : '', m.responsible, m.statusLabel,
        ]);
        if (!rows.length) { this.toast.add({ severity: 'info', summary: 'Sin datos', detail: 'No hay movimientos para exportar con estos filtros.' }); return; }
        downloadCsv(`movimientos-puntos-${new Date().toISOString().slice(0, 10)}`,
          ['Identificador', 'Fecha y hora', 'Cliente', 'Documento', 'Tipo', 'Origen', 'Referencia', 'Sucursal', 'Puntos', 'Saldo anterior', 'Saldo resultante', 'Puntos de categoría', 'Vence', 'Responsable', 'Estado'], rows);
        if (r.meta?.['truncated']) this.toast.add({ severity: 'warn', summary: 'Exportación parcial', detail: `Se exportaron ${rows.length.toLocaleString('es-PE')} de ${Number(r.meta?.total ?? 0).toLocaleString('es-PE')}. Acota el periodo para exportar el resto.` });
      },
      error: (e: HttpErrorResponse) => { this.exporting.set(false); this.fail(e, 'No se pudo exportar.'); },
    });
  }

  private fail(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback, life: 7000 });
  }
}
