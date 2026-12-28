import { Component, EventEmitter, Input, Output, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { FormsModule } from '@angular/forms';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { PrintingService } from '../../../core/printing/printing.service';
import { dayOf, shiftOf } from '../../finance/services/cuadre-ticket';
import { FrigobarRepositionComponent } from './frigobar-reposition.component';

interface FrigoItem { productId: string | null; name: string; code: string; imageUrl: string | null; location: string; quantity: number; baseQty?: number; pendingQty?: number; unitPrice: number; receptionEnabled: boolean; frigobarEnabled: boolean; }
interface FrigoStock { room: { id: string; number: string; frigobarEnabled: boolean }; items: FrigoItem[]; totalUnits: number; pendingUnits?: number; occupied: boolean; warehouses: { recepcion: { id: string; name: string } | null; limpieza: { id: string; name: string } | null }; }
interface HistRow { id: string; createdAt: string; user: string; product: string; quantity: number; from: string; to: string; type: string; typeLabel: string; stockBefore: number; stockAfter: number; }
type Destino = 'RECEPCION' | 'LIMPIEZA';
interface TLine { productId: string; name: string; available: number; eligibleRecepcion: boolean; eligibleLimpieza: boolean; qty: number; }

/**
 * Modal de inventario del frigobar de una habitación. Permite:
 *  - ver el stock actual (con checkbox por producto),
 *  - transferir productos seleccionados a un almacén (Recepción / Limpieza) con ticket obligatorio,
 *  - ver el historial de movimientos del frigobar,
 *  - reponer el faltante vs la Dotación Base (p. ej. tras una transferencia interna).
 * La transferencia NO es consumo ni venta; baja el frigobar y sube el almacén destino.
 * Los productos de la Dotación Base se listan aunque estén en 0 (con su faltante).
 */
@Component({
  selector: 'app-frigobar-inventory',
  standalone: true,
  imports: [DatePipe, DialogModule, ButtonModule, SelectModule, FormsModule, FrigobarRepositionComponent],
  template: `
    <p-dialog [visible]="visible" (visibleChange)="onVis($event)" [modal]="true" [style]="{ width: view() === 'history' ? '54rem' : '34rem', maxWidth: '96vw' }" styleClass="fi-dialog" [dismissableMask]="false">
      <ng-template pTemplate="header">
        <div class="fi-head">
          <div><b>❄️ Frigobar · Hab. {{ roomNumber || (stock()?.room?.number ?? '') }}</b>@if (view() !== 'list') { <small>{{ view() === 'history' ? 'Historial de movimientos' : (view() === 'ticket' ? 'Ticket de transferencia' : 'Transferencia interna') }}</small> }</div>
          @if (view() === 'list') { <button class="fi-hist" title="Historial de movimientos" (click)="openHistory()"><i class="pi pi-history"></i></button> }
        </div>
      </ng-template>

      @if (loading()) { <p class="muted fi-pad"><i class="pi pi-spin pi-spinner"></i> Cargando…</p> }

      <!-- VISTA LISTA -->
      @else if (view() === 'list') {
        @if (!stock() || stock()!.items.length === 0) {
          <p class="muted fi-pad">Sin productos en el frigobar de esta habitación.</p>
        } @else {
          @if (stock()!.occupied) { <p class="fi-warn"><i class="pi pi-lock"></i> Habitación ocupada: no se pueden transferir productos del frigobar.</p> }
          @if ((stock()!.pendingUnits ?? 0) > 0) { <p class="fi-pend"><i class="pi pi-exclamation-triangle"></i> Pendiente de reposición: <b>{{ stock()!.pendingUnits }}</b> unidad(es) para completar la Dotación Base.</p> }
          <table class="fi-tbl">
            <thead><tr><th class="ck"></th><th>Producto</th><th class="c">Ubicación</th><th class="c">Cantidad</th></tr></thead>
            <tbody>
              @for (it of stock()!.items; track it.name) {
                <tr [class.sel]="isSel(it)" [class.off]="it.quantity <= 0" (click)="toggle(it)">
                  <td class="ck"><input type="checkbox" [checked]="isSel(it)" [disabled]="it.quantity <= 0 || stock()!.occupied" (click)="$event.stopPropagation()" (change)="toggle(it)" /></td>
                  <td>{{ it.name }}@if (it.code) { <small class="fi-sku"> · {{ it.code }}</small> }@if ((it.pendingQty ?? 0) > 0) { <span class="fi-faltan">Faltan {{ it.pendingQty }}</span> }</td>
                  <td class="c"><span class="fi-loc" [class.bandeja]="it.location === 'BANDEJA'">{{ it.location === 'BANDEJA' ? 'Bandeja' : 'Frigobar' }}</span></td>
                  <td class="c"><b>{{ it.quantity }}</b>@if (it.baseQty) { <small class="fi-sku"> / {{ it.baseQty }}</small> }</td>
                </tr>
              }
            </tbody>
            <tfoot><tr><td colspan="3" class="r"><b>Total de unidades</b></td><td class="c"><b>{{ stock()!.totalUnits }}</b></td></tr></tfoot>
          </table>
        }
      }

      <!-- VISTA TRANSFERENCIA -->
      @else if (view() === 'transfer') {
        <div class="fi-of"><span class="fi-lbl">Origen</span><div class="fi-fixed"><i class="pi pi-building"></i> <b>Frigobar · Hab. {{ roomNumber }}</b> <span class="fi-lock"><i class="pi pi-lock"></i> Fijo</span></div></div>
        <div class="fi-of"><span class="fi-lbl">Destino</span>
          <p-select [options]="destinoOpts()" optionLabel="label" optionValue="value" [(ngModel)]="destino" placeholder="Seleccionar almacén" appendTo="body" styleClass="w" />
        </div>
        <h4 class="fi-sec">Productos a transferir</h4>
        <div class="fi-list">
          @for (l of tlines(); track l.productId) {
            <div class="fi-row" [class.bad]="!eligible(l)">
              <span class="fi-n">{{ l.name }}<small>Stock: {{ l.available }}@if (!eligible(l) && destino) { · <span class="fi-ne">no habilitado en destino</span> }</small></span>
              <span class="fi-step">
                <button class="st" type="button" [disabled]="l.qty <= 1" (click)="dec(l)">−</button>
                <b>{{ l.qty }}</b>
                <button class="st" type="button" [disabled]="l.qty >= l.available" (click)="inc(l)">+</button>
              </span>
              <span class="fi-left">Quedan <b>{{ l.available - l.qty }}</b></span>
            </div>
          }
        </div>
        <div class="fi-total">Total a transferir: <b>{{ totalQty() }}</b> unidad(es)</div>
        <p class="fi-note"><i class="pi pi-info-circle"></i> Los productos retirados quedarán pendientes de reposición en la habitación de origen.</p>
      }

      <!-- VISTA TICKET -->
      @else if (view() === 'ticket') {
        <div class="fi-ticket">
          <div class="tk">
            <div class="tk-tt">TRANSFERENCIA INTERNA</div>
            <div class="tk-sep"></div>
            <div class="tk-kv">ORIGEN: <b>FRIGOBAR HAB. {{ roomNumber }}</b></div>
            <div class="tk-kv">DESTINO: <b>{{ destinoLabel() }}</b></div>
            <div class="tk-sep"></div>
            <div class="tk-h">PRODUCTOS</div>
            @for (l of toTransfer(); track l.productId) { <div class="tk-l"><span>{{ l.qty }}</span><span>{{ l.name }}</span></div> }
            <div class="tk-sep"></div>
            <div class="tk-kv">TRANSFERIDO POR: <b>{{ userName() }}</b></div>
            <div class="tk-kv">TURNO: <b>{{ turno() }}</b></div>
            <div class="tk-kv">{{ now | date: 'dd/MM/yyyy · hh:mm a' }}</div>
          </div>
        </div>
      }

      <!-- VISTA HISTORIAL -->
      @else if (view() === 'history') {
        @if (hist().length === 0) { <p class="muted fi-pad">Sin movimientos registrados.</p> }
        @else {
          <div class="fi-hwrap">
            <table class="fi-htbl">
              <thead><tr><th>Fecha/Hora</th><th>Usuario</th><th>Turno</th><th>Producto</th><th class="c">Cant.</th><th>Origen</th><th>Destino</th><th>Tipo</th><th class="c">Antes→Después</th></tr></thead>
              <tbody>
                @for (h of hist(); track h.id) {
                  <tr>
                    <td>{{ h.createdAt | date: 'dd/MM/yy HH:mm' }}</td>
                    <td>{{ h.user }}</td>
                    <td>{{ turnoOf(h.createdAt) }}</td>
                    <td>{{ h.product }}</td>
                    <td class="c" [class.neg]="h.quantity < 0" [class.pos]="h.quantity > 0">{{ h.quantity > 0 ? '+' : '' }}{{ h.quantity }}</td>
                    <td>{{ h.from }}</td>
                    <td>{{ h.to }}</td>
                    <td><span class="fi-tag">{{ h.typeLabel }}</span></td>
                    <td class="c">{{ h.stockBefore }} → {{ h.stockAfter }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }

      <ng-template pTemplate="footer">
        @switch (view()) {
          @case ('list') {
            <p-button label="Cerrar" [text]="true" (onClick)="onVis(false)" />
            @if ((stock()?.pendingUnits ?? 0) > 0) { <p-button [label]="'Reponer (' + stock()!.pendingUnits + ')'" icon="pi pi-box" severity="info" (onClick)="openRepo()" /> }
            <p-button [label]="'Transferir' + (selCount() ? ' (' + selCount() + ')' : '')" icon="pi pi-arrow-right-arrow-left" severity="warn" [disabled]="selCount() === 0 || (stock()?.occupied ?? false)" (onClick)="startTransfer()" />
          }
          @case ('transfer') {
            <p-button label="Cancelar" [text]="true" (onClick)="view.set('list')" />
            <p-button label="Continuar" icon="pi pi-print" severity="warn" [disabled]="!canContinue()" (onClick)="goTicket()" />
          }
          @case ('ticket') {
            <p-button label="Volver" [text]="true" (onClick)="view.set('transfer')" />
            <p-button label="Imprimir ticket" icon="pi pi-print" severity="warn" (onClick)="printTicket()" />
            <p-button label="Finalizar transferencia" icon="pi pi-check" severity="success" [loading]="busy()" [disabled]="!printed()" (onClick)="finalize()" />
            @if (!printed()) { <small class="fi-hint">Imprime el ticket para habilitar</small> }
          }
          @case ('history') {
            <p-button label="Volver" [text]="true" (onClick)="view.set('list')" />
          }
        }
      </ng-template>
    </p-dialog>
    <!-- Reposición por habitación: faltante = Dotación Base − stock actual (desde Productos Limpieza o Recepción). -->
    <app-frigobar-reposition [(visible)]="repoVisible" [roomId]="roomId || null" [roomNumber]="roomNumber || (stock()?.room?.number ?? '')" contextLabel="Frigobar" (confirmed)="onRepoDone()" />
  `,
  styles: [
    `
      :host ::ng-deep .fi-dialog .p-dialog-content, :host ::ng-deep .fi-dialog .p-dialog-header, :host ::ng-deep .fi-dialog .p-dialog-footer { background: #0e1a14; color: #e6efe9; }
      :host ::ng-deep .w { width: 100%; }
      .muted { color: #8aa499; } .fi-pad { padding: 0.8rem 0.2rem; }
      .fi-head { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; width: 100%; } .fi-head b { display: block; } .fi-head small { color: #8aa499; font-size: 0.72rem; }
      .fi-hist { background: #0e241c; border: 1px solid #1f3a2c; color: #b9f0d6; border-radius: 8px; padding: 0.4rem 0.55rem; cursor: pointer; } .fi-hist:hover { background: #16324a; }
      .fi-warn { display: flex; align-items: center; gap: 0.4rem; background: rgba(234,179,8,0.12); border: 1px solid rgba(234,179,8,0.4); color: #f5e0a3; border-radius: 10px; padding: 0.55rem 0.7rem; font-size: 0.8rem; margin-bottom: 0.6rem; } .fi-warn .pi { color: #eab308; }
      .fi-tbl { width: 100%; border-collapse: collapse; }
      .fi-tbl th { color: #8aa499; font-weight: 700; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.03em; padding: 0.4rem 0.5rem; border-bottom: 1px solid #1f3a2c; text-align: left; }
      .fi-tbl td { padding: 0.5rem 0.5rem; border-bottom: 1px solid #14251d; vertical-align: middle; font-size: 0.86rem; }
      .fi-tbl .c { text-align: center; } .fi-tbl .r { text-align: right; } .fi-tbl .ck { width: 2rem; }
      .fi-tbl tbody tr { cursor: pointer; } .fi-tbl tbody tr:hover { background: rgba(255,255,255,0.03); }
      .fi-tbl tbody tr.sel { background: rgba(37,99,235,0.14); } .fi-tbl tbody tr.off { opacity: 0.5; cursor: not-allowed; }
      .fi-tbl input[type=checkbox] { width: 1.05rem; height: 1.05rem; accent-color: #2563eb; }
      .fi-sku { color: #8aa499; }
      .fi-faltan { margin-left: 0.4rem; font-size: 0.68rem; font-weight: 800; color: #fbbf24; background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.35); border-radius: 999px; padding: 0.05rem 0.45rem; white-space: nowrap; }
      .fi-pend { display: flex; align-items: center; gap: 0.4rem; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.35); color: #fde68a; border-radius: 10px; padding: 0.55rem 0.7rem; font-size: 0.8rem; margin-bottom: 0.6rem; } .fi-pend .pi { color: #f59e0b; } .fi-loc { font-size: 0.74rem; font-weight: 700; color: #93c5fd; } .fi-loc.bandeja { color: #fbbf24; }
      .fi-of { display: flex; flex-direction: column; gap: 0.3rem; margin-bottom: 0.6rem; } .fi-lbl { font-size: 0.78rem; color: #9fb0c3; }
      .fi-fixed { display: flex; align-items: center; gap: 0.4rem; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 9px; padding: 0.6rem 0.7rem; } .fi-fixed .pi-building { color: #5fd0a3; } .fi-fixed b { color: #fff; }
      .fi-lock { margin-left: auto; display: inline-flex; align-items: center; gap: 0.25rem; background: #17213F; border: 1px solid #2f4f6b; color: #9fb0c3; font-size: 0.68rem; font-weight: 800; border-radius: 999px; padding: 0.12rem 0.5rem; } .fi-lock .pi { font-size: 0.62rem; }
      .fi-sec { margin: 0.8rem 0 0.4rem; font-size: 0.84rem; color: #cbd5e1; font-weight: 700; }
      .fi-list { display: flex; flex-direction: column; gap: 0.4rem; }
      .fi-row { display: grid; grid-template-columns: 1fr auto auto; gap: 0.7rem; align-items: center; background: #0f1e28; border: 1px solid #24455a; border-radius: 10px; padding: 0.5rem 0.7rem; } .fi-row.bad { border-color: #7f1d1d; background: rgba(127,29,29,0.14); }
      .fi-n { display: flex; flex-direction: column; } .fi-n small { color: #8aa499; font-size: 0.74rem; } .fi-ne { color: #f87171; }
      .fi-step { display: inline-flex; align-items: center; gap: 0.3rem; } .fi-step .st { width: 2.4rem; height: 2.4rem; border: 1px solid #2f4f6b; background: #0b1410; color: #eaf2ec; border-radius: 8px; cursor: pointer; font-weight: 800; font-size: 1.2rem; } .fi-step .st:disabled { opacity: 0.35; cursor: not-allowed; } .fi-step b { min-width: 1.6rem; text-align: center; font-size: 1.05rem; }
      .fi-left { color: #9fb0c3; font-size: 0.8rem; } .fi-left b { color: #fff; }
      .fi-total { margin-top: 0.8rem; text-align: right; color: #cdd8e6; } .fi-total b { color: #34d399; font-size: 1.05rem; }
      .fi-note { display: flex; align-items: flex-start; gap: 0.4rem; margin-top: 0.6rem; background: rgba(234,179,8,0.1); border: 1px solid rgba(234,179,8,0.32); border-radius: 10px; padding: 0.55rem 0.7rem; color: #f5e0a3; font-size: 0.8rem; } .fi-note .pi { margin-top: 0.1rem; color: #eab308; }
      .fi-hint { color: #8aa499; font-size: 0.72rem; align-self: center; margin-left: 0.3rem; }
      .fi-ticket { display: flex; justify-content: center; padding: 0.6rem 0; }
      .tk { width: 260px; background: #fff; color: #111; border-radius: 6px; padding: 1rem 1.1rem; font-family: 'Courier New', monospace; font-size: 0.82rem; }
      .tk-tt { text-align: center; font-weight: 800; font-size: 1rem; } .tk-sep { border-top: 1px dashed #999; margin: 0.5rem 0; } .tk-kv { margin: 0.15rem 0; } .tk-h { font-weight: 800; margin: 0.2rem 0; } .tk-l { display: grid; grid-template-columns: 1.6rem 1fr; gap: 0.4rem; }
      .fi-hwrap { overflow-x: auto; } .fi-htbl { width: 100%; border-collapse: collapse; min-width: 640px; font-size: 0.8rem; }
      .fi-htbl th { color: #8aa499; font-weight: 700; font-size: 0.68rem; text-transform: uppercase; padding: 0.45rem 0.5rem; border-bottom: 1px solid #1f3a2c; text-align: left; position: sticky; top: 0; background: #0e1a14; }
      .fi-htbl td { padding: 0.45rem 0.5rem; border-bottom: 1px solid #14251d; color: #dbe7f0; } .fi-htbl .c { text-align: center; }
      .fi-htbl td.neg { color: #f87171; font-weight: 700; } .fi-htbl td.pos { color: #34d399; font-weight: 700; }
      .fi-tag { font-size: 0.7rem; font-weight: 700; background: #17213F; border-radius: 999px; padding: 0.1rem 0.5rem; color: #cdd8e6; }
    `,
  ],
})
export class FrigobarInventoryComponent {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  private readonly toast = inject(MessageService);
  private readonly auth = inject(AuthService);
  private readonly printing = inject(PrintingService);

  @Input() roomId = '';
  @Input() roomNumber = '';
  private _visible = false;
  @Input()
  get visible(): boolean { return this._visible; }
  set visible(v: boolean) { if (v === this._visible) return; this._visible = v; if (v) this.open(); }
  @Output() visibleChange = new EventEmitter<boolean>();
  /** Emite tras una transferencia o reposición exitosa (el padre puede recargar el mapa). */
  @Output() transferred = new EventEmitter<void>();

  readonly stock = signal<FrigoStock | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly view = signal<'list' | 'transfer' | 'ticket' | 'history'>('list');
  readonly selected = signal<Set<string>>(new Set());
  readonly tlines = signal<TLine[]>([]);
  destino: Destino | null = null;
  readonly printed = signal(false);
  readonly hist = signal<HistRow[]>([]);
  private opToken = '';
  now = new Date();

  readonly userName = computed(() => this.auth.user()?.name ?? '—');
  readonly turno = computed(() => `${dayOf(this.now)} - ${shiftOf(this.now)}`);
  /** Turno de un movimiento del historial, derivado de su fecha/hora. */
  turnoOf(ts: string): string { return `${dayOf(ts)} - ${shiftOf(ts)}`; }
  readonly destinoLabel = computed(() => (this.destino === 'LIMPIEZA' ? (this.stock()?.warehouses?.limpieza?.name ?? 'ALMACÉN LIMPIEZA') : (this.stock()?.warehouses?.recepcion?.name ?? 'ALMACÉN RECEPCIÓN')).toUpperCase());
  readonly toTransfer = computed(() => this.tlines().filter((l) => l.qty > 0 && this.eligible(l)));
  selCount(): number { return this.selected().size; }
  totalQty(): number { return this.toTransfer().reduce((s, l) => s + l.qty, 0); }

  onVis(v: boolean): void { this._visible = v; this.visibleChange.emit(v); if (!v) this.reset(); }
  private reset(): void { this.view.set('list'); this.selected.set(new Set()); this.tlines.set([]); this.destino = null; this.printed.set(false); this.opToken = ''; }

  private open(): void {
    this.reset();
    this.loadStock();
  }
  private loadStock(): void {
    this.stock.set(null);
    this.loading.set(true);
    this.http.get<ApiResponse<FrigoStock>>(`${this.api}/frigobar/room/${this.roomId}/stock`).subscribe({
      next: (r) => { this.stock.set(r.data ?? null); this.loading.set(false); },
      error: () => { this.stock.set(null); this.loading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el frigobar.' }); },
    });
  }

  // ── Reposición por habitación (Dotación Base − stock actual) ──
  repoVisible = false;
  openRepo(): void { if (this.roomId) this.repoVisible = true; }
  /** Tras reponer: recarga el stock del frigobar y avisa al padre (recarga del mapa / card). */
  onRepoDone(): void { this.loadStock(); this.transferred.emit(); }

  isSel(it: FrigoItem): boolean { return !!it.productId && this.selected().has(it.productId); }
  toggle(it: FrigoItem): void {
    if (it.quantity <= 0 || !it.productId || this.stock()?.occupied) return;
    const s = new Set(this.selected());
    s.has(it.productId) ? s.delete(it.productId) : s.add(it.productId);
    this.selected.set(s);
  }

  destinoOpts(): { label: string; value: Destino }[] {
    const w = this.stock()?.warehouses;
    const out: { label: string; value: Destino }[] = [];
    if (w?.recepcion) out.push({ label: w.recepcion.name, value: 'RECEPCION' });
    if (w?.limpieza) out.push({ label: w.limpieza.name, value: 'LIMPIEZA' });
    return out;
  }
  eligible(l: TLine): boolean { return this.destino === 'LIMPIEZA' ? l.eligibleLimpieza : this.destino === 'RECEPCION' ? l.eligibleRecepcion : true; }
  canContinue(): boolean { return !!this.destino && this.toTransfer().length > 0; }
  inc(l: TLine): void { if (l.qty < l.available) { l.qty++; this.tlines.set([...this.tlines()]); } }
  dec(l: TLine): void { if (l.qty > 1) { l.qty--; this.tlines.set([...this.tlines()]); } }

  startTransfer(): void {
    const items = (this.stock()?.items ?? []).filter((it) => it.productId && this.selected().has(it.productId) && it.quantity > 0);
    if (!items.length) return;
    const opts = this.destinoOpts();
    this.destino = opts[0]?.value ?? null;
    this.tlines.set(items.map((it) => ({ productId: it.productId as string, name: it.name, available: it.quantity, eligibleRecepcion: it.receptionEnabled, eligibleLimpieza: it.frigobarEnabled, qty: 1 })));
    this.view.set('transfer');
  }

  goTicket(): void {
    if (!this.canContinue()) return;
    this.now = new Date();
    this.opToken = (crypto as Crypto & { randomUUID?: () => string }).randomUUID?.() ?? `fg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.printed.set(false);
    this.view.set('ticket');
  }

  printTicket(): void {
    const rows = this.toTransfer().map((l) => `<div style="display:flex"><span style="width:26px">${l.qty}</span><span>${this.esc(l.name)}</span></div>`).join('');
    const html = `<div style="font-family:'Courier New',monospace;font-size:12px;width:280px;margin:0 auto;padding:8px">`
      + `<div style="text-align:center;font-weight:800;font-size:14px">TRANSFERENCIA INTERNA</div><hr>`
      + `<div>ORIGEN: <b>FRIGOBAR HAB. ${this.esc(this.roomNumber)}</b></div><div>DESTINO: <b>${this.esc(this.destinoLabel())}</b></div><hr>`
      + `<div style="font-weight:800">PRODUCTOS</div>${rows}<hr>`
      + `<div>TRANSFERIDO POR: <b>${this.esc(this.userName())}</b></div><div>TURNO: <b>${this.esc(this.turno())}</b></div><div>${this.now.toLocaleString('es-PE')}</div>`
      + `</div>`;
    this.printing.printViaBrowser(html);
    this.printed.set(true);
  }
  private esc(s: string): string { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] ?? c)); }

  finalize(): void {
    if (!this.printed() || !this.destino || !this.toTransfer().length) return;
    this.busy.set(true);
    const body = { destino: this.destino, opToken: this.opToken, lines: this.toTransfer().map((l) => ({ productId: l.productId, quantity: l.qty })) };
    this.http.post<ApiResponse<{ moved: number; warehouse: string; duplicated: boolean }>>(`${this.api}/frigobar/room/${this.roomId}/transfer`, body).subscribe({
      next: (r) => {
        this.busy.set(false);
        const d = r.data;
        if (d?.duplicated) this.toast.add({ severity: 'info', summary: 'Ya registrada', detail: 'Esta transferencia ya se había registrado (no se duplicó).' });
        else this.toast.add({ severity: 'success', summary: 'Transferencia realizada', detail: `${d?.moved ?? 0} unidad(es) → ${d?.warehouse ?? ''}.` });
        this.transferred.emit();
        this.onVis(false);
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo transferir.' }); },
    });
  }

  openHistory(): void {
    this.view.set('history');
    this.hist.set([]);
    this.http.get<ApiResponse<{ movements: HistRow[] }>>(`${this.api}/frigobar/room/${this.roomId}/history`).subscribe({
      next: (r) => this.hist.set(r.data?.movements ?? []),
      error: (e: HttpErrorResponse) => this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar el historial.' }),
    });
  }
}
