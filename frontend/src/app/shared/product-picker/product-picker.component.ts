import { AfterViewInit, Component, ElementRef, computed, inject, input, model, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { MessageService } from 'primeng/api';
import type { Product } from '../../features/inventory/services/inventory.models';
import { type BuscadorItem, searchItems } from '../search/articulo-search';

/** One row of the list being built (one row per product). */
export interface ProductPickerLine {
  productId: string;
  name: string;
  sku: string | null;
  qty: number;
  /** Stock snapshot when the line was added (fallback when the product is not in the catalog). */
  stock?: number | null;
}

/**
 * How much each selection / scan adds:
 * - 'unit'    → +1 (Solicitar, Transferir).
 * - 'package' → +product.unitsPerPackage (Ingresar; 1 when not configured).
 */
export type ProductPickerStep = 'unit' | 'package';

const HINT_UNIT = 'Cada lectura suma +1 unidad del producto.';
const HINT_PACKAGE = 'Cada lectura suma la cantidad por paquete configurada en el artículo.';

/**
 * Reusable product picker (search + barcode gun + list with quantities + summary + notes).
 * Extracted from Reception's "Solicitar Productos" modal; same look and behaviour:
 * - Exact barcode (then SKU) match on every keystroke adds the product (scanner gun).
 * - Enter: exact match, or warns on unknown numeric code, or adds the top suggestion.
 * - Fuzzy suggestions (articulo-search) with name · sku · category · stock.
 * - One row per product (deduped); qty editable (min 1), remove row, clear list.
 * Optional per-line max (stock) with "Stock disponible: N" and clamping + message.
 *
 * Meant to be rendered inside `@if (dialogVisible) { ... }` so its transient state
 * (search, last scan) resets and it autofocuses on every open.
 */
@Component({
  selector: 'app-product-picker',
  standalone: true,
  imports: [FormsModule, InputNumberModule, InputTextModule],
  template: `
    <div class="scan-banner">
      <div class="sb-l"><i class="pi pi-barcode"></i>
        <div><b>Escanear con pistola</b> <span class="sb-on"><i class="pi pi-bolt"></i> Escaneo activo</span>
          <div class="sb-sub">{{ hint() }}</div></div>
      </div>
      @if (lastScan()) { <div class="sb-r"><i class="pi pi-check-circle"></i> <div><span class="sb-hora">Última lectura</span><div class="sb-last">{{ lastScan() }}</div></div></div> }
    </div>

    <div class="rq-search">
      <span class="rq-inp"><i class="pi pi-search"></i>
        <input #scanInput pInputText [placeholder]="placeholder()" [ngModel]="search()" (ngModelChange)="onSearch($event)" (keyup.enter)="onScan()" autocomplete="off" />
        @if (search()) { <button type="button" class="rq-clr" (click)="clearSearch()" title="Limpiar"><i class="pi pi-times"></i></button> }
      </span>
      <button type="button" class="rq-add" [disabled]="!suggestions().length" (click)="addTop()"><i class="pi pi-plus"></i> Agregar producto</button>
    </div>
    @if (search() && suggestions().length) {
      <div class="rq-sugg">
        @for (s of suggestions(); track s.id) {
          <button type="button" class="sugg" (click)="add(s.product)"><span class="sg-n">{{ s.product.name }}</span><span class="sg-c">{{ s.product.sku || '—' }}@if (s.product.category?.name) { · {{ s.product.category?.name }} } · stock {{ s.stock }}@if (s.step > 1) { · paquete ×{{ s.step }} }</span></button>
        }
      </div>
    }

    <div class="rq-h2">{{ listTitle() }} @if (lines().length) { <button type="button" class="rq-limp" (click)="clear()"><i class="pi pi-trash"></i> Limpiar lista</button> }</div>
    <div class="rq-list">
      @for (l of lines(); track l.productId) {
        <div class="rq-row" [class.over]="isOver(l)">
          <div class="rq-n"><span class="rq-ico"><i class="pi pi-box"></i></span><div><b>{{ l.name }}</b><small>{{ l.sku || '—' }}</small>
            @if (limitToStock()) { <small class="rq-stk" [class.bad]="isOver(l)">Stock disponible: {{ maxOf(l) ?? 0 }}@if (isOver(l)) { — reduzca la cantidad }</small> }
          </div></div>
          <p-inputNumber [ngModel]="l.qty" (ngModelChange)="setQty(l.productId, $event)" [min]="1" [max]="maxOf(l) ?? undefined" [showButtons]="true" buttonLayout="horizontal" inputStyleClass="rq-qty" />
          <button type="button" class="rq-x" (click)="remove(l.productId)" title="Quitar"><i class="pi pi-trash"></i></button>
        </div>
      } @empty { <p class="rq-empty">{{ emptyText() }}</p> }
    </div>

    <div class="rq-sum">
      <span><i class="pi pi-box"></i> Productos agregados: <b>{{ lines().length }}</b></span>
      <span class="rq-sep"></span>
      <span><i class="pi pi-chart-bar"></i> Total unidades: <b>{{ totalUnits() }}</b></span>
    </div>
    @if (showNotes()) {
      <div class="rq-notes"><span>{{ notesLabel() }}</span><textarea [ngModel]="notes()" (ngModelChange)="notes.set($event)" rows="2" [attr.maxlength]="notesMax()" [placeholder]="notesPlaceholder()"></textarea><small class="rq-cnt">{{ (notes() || '').length }}/{{ notesMax() }}</small></div>
    }
  `,
  styles: [
    `
      :host { display: block; }
      .scan-banner { display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; flex-wrap: wrap; background: rgba(16,185,129,0.08); border: 1px solid rgba(16,185,129,0.4); border-radius: 12px; padding: 0.7rem 0.9rem; margin-bottom: 0.8rem; }
      .sb-l { display: flex; align-items: flex-start; gap: 0.6rem; } .sb-l > .pi { color: #34d399; font-size: 1.3rem; margin-top: 0.1rem; }
      .sb-l b { color: #e6f7ef; } .sb-sub { color: #8aa89b; font-size: 0.78rem; margin-top: 0.15rem; }
      .sb-on { display: inline-flex; align-items: center; gap: 0.25rem; background: #10b981; color: #04130d; border-radius: 999px; padding: 0.05rem 0.5rem; font-size: 0.68rem; font-weight: 800; margin-left: 0.35rem; }
      .sb-r { display: flex; align-items: center; gap: 0.5rem; color: #6ee7b7; } .sb-r .pi { color: #34d399; font-size: 1.2rem; } .sb-hora { font-size: 0.72rem; color: #8aa89b; } .sb-last { font-weight: 800; color: #d1fae5; font-size: 0.9rem; }
      .rq-search { display: flex; gap: 0.5rem; margin-bottom: 0.5rem; }
      .rq-inp { flex: 1; display: flex; align-items: center; gap: 0.5rem; background: #0b1220; border: 1px solid #26364f; border-radius: 10px; padding: 0.55rem 0.8rem; color: #8aa0bd; } .rq-inp input { flex: 1; background: transparent; border: 0; color: #e2e8f0; outline: none; font: inherit; }
      .rq-inp:focus-within { border-color: #60a5fa; box-shadow: 0 0 0 1px #60a5fa; }
      .rq-clr { background: transparent; border: 0; color: #8aa0bd; cursor: pointer; }
      .rq-add { background: linear-gradient(180deg, #2f6bf0, #2158d8); color: #fff; border: 0; border-radius: 10px; padding: 0.5rem 0.9rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.85rem; white-space: nowrap; } .rq-add:disabled { opacity: 0.45; cursor: not-allowed; }
      .rq-sugg { display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.7rem; max-height: 12rem; overflow-y: auto; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.3rem; background: #0b1220; }
      .sugg { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; background: transparent; border: 0; border-radius: 8px; padding: 0.5rem 0.7rem; cursor: pointer; text-align: left; color: #e2e8f0; } .sugg:hover { background: #13243a; }
      .sg-n { font-weight: 600; } .sg-c { color: #8aa0bd; font-size: 0.78rem; }
      .rq-h2 { display: flex; align-items: center; justify-content: space-between; font-weight: 800; color: #fff; margin: 0.3rem 0 0.5rem; }
      .rq-limp { background: transparent; border: 0; color: #93a4bd; cursor: pointer; font-size: 0.8rem; display: inline-flex; align-items: center; gap: 0.3rem; } .rq-limp:hover { color: #f87171; }
      .rq-list { display: flex; flex-direction: column; gap: 0.5rem; max-height: 34vh; overflow-y: auto; }
      .rq-row { display: flex; align-items: center; gap: 0.7rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.55rem 0.8rem; }
      .rq-row.over { border-color: #b45309; }
      .rq-n { flex: 1; display: flex; align-items: center; gap: 0.5rem; font-weight: 600; min-width: 0; } .rq-ico { background: #16233a; padding: 0.3rem; border-radius: 6px; color: #8b97a8; }
      .rq-n small { display: block; color: #8aa0bd; font-size: 0.72rem; font-weight: 400; }
      .rq-n small.rq-stk { color: #34d399; font-weight: 600; } .rq-n small.rq-stk.bad { color: #f87171; }
      :host ::ng-deep .rq-qty { width: 5rem; text-align: center; }
      .rq-x { background: transparent; border: 0; color: #f87171; cursor: pointer; }
      .rq-empty { color: #8aa0bd; text-align: center; padding: 1rem; font-size: 0.85rem; }
      .rq-sum { display: flex; align-items: center; gap: 0.8rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.6rem 0.9rem; margin-top: 0.7rem; font-size: 0.9rem; } .rq-sum b { color: #fff; } .rq-sum .pi { color: #60a5fa; margin-right: 0.2rem; } .rq-sep { flex: 1; border-left: 1px solid #26364f; align-self: stretch; }
      .rq-notes { display: flex; align-items: flex-start; gap: 0.7rem; margin-top: 0.6rem; position: relative; } .rq-notes span { color: #8aa0bd; font-size: 0.85rem; min-width: 3.4rem; margin-top: 0.4rem; }
      .rq-notes textarea { flex: 1; width: 100%; background: #0b1220; border: 1px solid #26364f; color: #e2e8f0; border-radius: 8px; padding: 0.5rem 0.7rem; font: inherit; resize: vertical; }
      .rq-cnt { position: absolute; right: 0.2rem; bottom: -1.1rem; color: #64748b; font-size: 0.72rem; }
      .rq-add:focus-visible, .sugg:focus-visible, .rq-limp:focus-visible, .rq-x:focus-visible, .rq-clr:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
      .rq-notes textarea:focus-visible { outline: 2px solid #60a5fa; outline-offset: 1px; }
    `,
  ],
})
export class ProductPickerComponent implements AfterViewInit {
  private readonly toast = inject(MessageService);

  /** Products that can be picked (the parent decides the scope: active, area, etc.). */
  readonly catalog = input<Product[]>([]);
  /** Lines being built (two-way: `[(lines)]="mySignal"`). */
  readonly lines = model<ProductPickerLine[]>([]);
  /** Notes (two-way: `[(notes)]="myNotes"`). */
  readonly notes = model<string>('');
  /** Increment per selection/scan (also the initial qty of a new line). */
  readonly step = input<ProductPickerStep>('unit');
  /** Scan banner subtitle; defaults according to `step`. */
  readonly scanHint = input<string | null>(null);
  /** When true, each line is capped at the product stock and shows "Stock disponible: N". */
  readonly limitToStock = input(false);
  /** Which stock number to show (suggestions) and to use as max (limitToStock). */
  readonly stockOf = input<(p: Product) => number>((p) => p.stock ?? 0);
  readonly listTitle = input('Productos en la solicitud');
  readonly emptyText = input('Aún no hay productos. Búscalos arriba o escanéalos con la pistola.');
  readonly placeholder = input('Buscar productos por nombre o código…');
  readonly showNotes = input(true);
  readonly notesLabel = input('Notas');
  readonly notesPlaceholder = input('Notas adicionales (opcional)');
  readonly notesMax = input(300);
  readonly autofocus = input(true);

  readonly search = signal('');
  readonly lastScan = signal<string | null>(null);
  private readonly scanInput = viewChild<ElementRef<HTMLInputElement>>('scanInput');

  readonly hint = computed(() => this.scanHint() ?? (this.step() === 'package' ? HINT_PACKAGE : HINT_UNIT));
  private readonly byId = computed(() => new Map(this.catalog().map((p) => [p.id, p])));
  readonly totalUnits = computed(() => this.lines().reduce((a, l) => a + (l.qty || 0), 0));

  /** Suggestions by name / SKU / barcode (fuzzy, same criteria as the warehouse searches). */
  readonly suggestions = computed<{ id: string; product: Product; stock: number; step: number }[]>(() => {
    const q = this.search().trim();
    if (!q) return [];
    const stockOf = this.stockOf();
    const items: BuscadorItem[] = this.catalog().map((p) => ({
      id: p.id, name: p.name,
      code: [p.sku, ...this.codesOf(p)].filter(Boolean).join(' '),
      category: p.category?.name ?? null, stock: stockOf(p), data: p,
    }));
    return searchItems(items, q, 8).map((i) => {
      const product = i.data as Product;
      return { id: i.id, product, stock: i.stock ?? 0, step: this.step() === 'package' ? this.stepOf(product) : 1 };
    });
  });

  ngAfterViewInit(): void {
    if (this.autofocus()) setTimeout(() => this.focus(), 300);
  }

  /** Puts the cursor in the search/scan input. */
  focus(): void { this.scanInput()?.nativeElement.focus(); }

  private codesOf(p: Product): string[] { return p.barcodes ?? (p.barcode ? [p.barcode] : []); }

  /** Units added per selection/scan for a product. */
  stepOf(p: Product): number {
    if (this.step() !== 'package') return 1;
    const n = Math.floor(Number(p.unitsPerPackage ?? 1));
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  /** Max qty for a line (stock) or null when unlimited. */
  maxOf(l: ProductPickerLine): number | null {
    if (!this.limitToStock()) return null;
    const p = this.byId().get(l.productId);
    if (p) return Math.max(0, this.stockOf()(p));
    return Math.max(0, l.stock ?? 0);
  }
  isOver(l: ProductPickerLine): boolean { const m = this.maxOf(l); return m != null && l.qty > m; }
  /** True when any line exceeds its max (parent can block confirming). */
  hasOverStock(): boolean { return this.lines().some((l) => this.isOver(l)); }

  onSearch(v: string): void {
    this.search.set(v ?? '');
    const code = (v ?? '').trim();
    if (code) this.tryExactAdd(code); // scanner gun: on the exact code, adds a step
  }

  onScan(): void {
    const code = this.search().trim();
    if (!code) return;
    if (!this.tryExactAdd(code)) {
      // Looks like a barcode but unknown → warn; plain text stays as a filter / adds the top match.
      if (/^\d{6,}$/.test(code)) this.toast.add({ severity: 'warn', summary: 'Producto no encontrado', detail: `Sin producto con el código "${code}".` });
      else if (this.suggestions().length) this.addTop();
    }
  }

  /** EXACT match (barcode, then SKU) → adds a step. */
  private tryExactAdd(code: string): boolean {
    const cat = this.catalog();
    const prod = cat.find((p) => this.codesOf(p).some((c) => c.trim() === code))
      ?? cat.find((p) => (p.sku ?? '').trim().toLowerCase() === code.toLowerCase());
    if (!prod) return false;
    this.add(prod, true);
    return true;
  }

  /** Adds a product (+step if it already exists; new row otherwise). Caps at stock when limited. */
  add(p: Product, scanned = false): void {
    const step = this.stepOf(p);
    const lines = [...this.lines()];
    const idx = lines.findIndex((l) => l.productId === p.id);
    const cur = idx >= 0 ? lines[idx].qty : 0;
    let next = cur + step;
    if (this.limitToStock()) {
      const max = Math.max(0, this.stockOf()(p));
      if (cur >= max) {
        this.toast.add({ severity: 'warn', summary: 'Stock insuficiente', detail: max <= 0 ? `"${p.name}" no tiene stock disponible.` : `"${p.name}": solo hay ${max} disponible(s).` });
        this.resetInput();
        return;
      }
      if (next > max) {
        next = max;
        this.toast.add({ severity: 'warn', summary: 'Stock insuficiente', detail: `"${p.name}": se ajustó al stock disponible (${max}).` });
      }
    }
    if (idx >= 0) lines[idx] = { ...lines[idx], qty: next };
    else lines.push({ productId: p.id, name: p.name, sku: p.sku ?? null, qty: next, stock: this.stockOf()(p) });
    this.lines.set(lines);
    if (scanned) this.lastScan.set(`${p.name} (+${next - cur})`);
    this.resetInput();
  }

  addTop(): void { const s = this.suggestions(); if (s.length) this.add(s[0].product); }

  setQty(id: string, q: number | null): void {
    let value = Math.max(1, Math.floor(Number(q) || 1));
    const line = this.lines().find((l) => l.productId === id);
    if (!line) return;
    const max = this.maxOf(line);
    if (max != null && value > max) {
      value = Math.max(1, max);
      this.warnStock(line.productId, `"${line.name}": solo hay ${max} disponible(s).`);
    }
    this.lines.set(this.lines().map((l) => (l.productId === id ? { ...l, qty: value } : l)));
  }

  /** Stock warning, throttled per product so typing "150" does not stack toasts. */
  private lastWarn: { id: string; at: number } | null = null;
  private warnStock(id: string, detail: string): void {
    const now = Date.now();
    if (this.lastWarn && this.lastWarn.id === id && now - this.lastWarn.at < 2000) return;
    this.lastWarn = { id, at: now };
    this.toast.add({ severity: 'warn', summary: 'Stock insuficiente', detail });
  }

  remove(id: string): void { this.lines.set(this.lines().filter((l) => l.productId !== id)); }
  clear(): void { this.lines.set([]); }
  clearSearch(): void { this.search.set(''); this.focus(); }

  private resetInput(): void {
    this.search.set('');
    setTimeout(() => { const el = this.scanInput()?.nativeElement; if (el) { el.value = ''; el.focus(); } }, 0);
  }
}
