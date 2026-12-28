import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { ConfirmationService, MessageService } from 'primeng/api';
import { BarcodeScannerComponent } from '../../../shared/barcode-scanner/barcode-scanner.component';
import { AuthService } from '../../../core/auth/auth.service';
import { CatalogApiService } from '../../settings/catalogs/catalog-api.service';
import type { InventoryCategory } from '../../settings/catalogs/catalog.models';
import { STATUS_OPTIONS } from '../../settings/catalogs/catalog.constants';
import { BuscadorArticuloComponent } from '../../../shared/search/buscador-articulo.component';
import { type BuscadorItem, matchesQuery, normalize } from '../../../shared/search/articulo-search';
import { InventoryApiService } from '../services/inventory-api.service';
import type { Product, ProductUpsert, Warehouse } from '../services/inventory.models';

interface Form {
  id?: string;
  name: string; sku: string; barcodes: string[]; imageUrl: string; brand: string;
  reusable: boolean; categoryId: string | null; productType: string;
  initialWarehouseId: string | null; unit: string; igvType: string; igvPercent: number;
  taxable: boolean; active: boolean; receptionEnabled: boolean; frigobarEnabled: boolean;
  salePrice: number | null; cost: number | null;
  reorderPoint: number; receptionReorderPoint: number; stock: number;
  unitsPerPackage: number | null;
}
function emptyForm(): Form {
  return { name: '', sku: '', barcodes: [''], imageUrl: '', brand: '', reusable: false, categoryId: null, productType: 'PRODUCTO', initialWarehouseId: null, unit: 'NIU', igvType: 'GRAVADO', igvPercent: 18, taxable: true, active: true, receptionEnabled: true, frigobarEnabled: false, salePrice: null, cost: 0, reorderPoint: 0, receptionReorderPoint: 0, stock: 0, unitsPerPackage: 1 };
}
/** Page size used to load the whole catalog (backend max = 500). */
const LOAD_PAGE_SIZE = 500;
/** Natural, numeric-aware compare by código (sku); products without sku go last, ties by name. */
function compareBySku(a: Product, b: Product): number {
  const sa = (a.sku ?? '').trim();
  const sb = (b.sku ?? '').trim();
  if (!sa && sb) return 1;
  if (sa && !sb) return -1;
  const c = sa.localeCompare(sb, 'es', { numeric: true, sensitivity: 'base' });
  return c !== 0 ? c : a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });
}
const PRODUCT_TYPES = [
  { label: 'Producto', value: 'PRODUCTO' }, { label: 'Servicio', value: 'SERVICIO' },
  { label: 'Amenity', value: 'AMENITY' }, { label: 'Insumo', value: 'INSUMO' },
];
const UNITS = [
  { label: 'NIU - Unidad (bienes)', value: 'NIU' }, { label: 'ZZ - Servicios', value: 'ZZ' },
  { label: 'KGM - Kilogramo', value: 'KGM' }, { label: 'LTR - Litro', value: 'LTR' }, { label: 'BX - Caja', value: 'BX' },
];
const IGV_TYPES = [
  { label: 'Gravado - Operación Onerosa', value: 'GRAVADO' }, { label: 'Exonerado', value: 'EXONERADO' }, { label: 'Inafecto', value: 'INAFECTO' },
];

@Component({
  selector: 'app-products',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, TableModule, TagModule, BarcodeScannerComponent, BuscadorArticuloComponent],
  template: `
    <section>
      <header class="cat-head">
        <div><h1>Artículos</h1><p class="muted">Productos vendibles y su stock (almacén Productos).</p></div>
        @if (canCreate) { <p-button label="Nuevo artículo" icon="pi pi-plus" (onClick)="openNew()" /> }
      </header>

      <div class="cat-toolbar art-toolbar">
        <span class="art-search"><app-buscador-articulo [items]="buscadorItems()" [showStock]="true" placeholder="Buscar por nombre, código o categoría…" [value]="search()" (queryChange)="search.set($event)" (select)="onBuscarSelect($event)" /></span>
        <span class="art-count muted">{{ filtered().length }} de {{ items().length }} artículos</span>
      </div>

      <p-table [value]="filtered()" [loading]="loading()" [scrollable]="true" scrollHeight="calc(100vh - 290px)" styleClass="p-datatable-sm">
        <ng-template pTemplate="header">
          <tr><th>Nombre</th><th>SKU</th><th>Categoría</th><th style="width:7rem">Precio</th><th style="width:6rem">Stock</th><th style="width:8rem">Estado</th><th style="width:8rem"></th></tr>
        </ng-template>
        <ng-template pTemplate="body" let-row>
          <tr>
            <td>{{ row.name }}</td><td class="muted">{{ row.sku }}</td><td>{{ row.category?.name ?? '—' }}</td>
            <td>{{ row.salePrice }}</td>
            <td><p-tag [value]="row.stock" [severity]="row.stock > 0 ? 'success' : 'danger'" /></td>
            <td><p-tag [value]="row.status === 'active' ? 'Activo' : 'Inactivo'" [severity]="row.status === 'active' ? 'success' : 'danger'" /></td>
            <td class="cat-actions">
              @if (canEdit) { <p-button icon="pi pi-pencil" [text]="true" (onClick)="openEdit(row)" /> }
              @if (canDelete) { <p-button icon="pi pi-trash" severity="danger" [text]="true" (onClick)="confirmDelete(row)" /> }
            </td>
          </tr>
        </ng-template>
        <ng-template pTemplate="emptymessage"><tr><td colspan="7" class="muted center">Sin artículos.</td></tr></ng-template>
      </p-table>
    </section>

    <p-dialog [(visible)]="dialogVisible" [modal]="true" [style]="{ width: '46rem', maxWidth: '96vw' }" [header]="form.id ? 'Editar Artículo' : 'Nuevo Artículo'">
      <p class="pf-sub">Modifica la información del artículo. Los campos marcados con <b>*</b> son obligatorios.</p>
      <div class="pf">
        <div class="f"><label>Código *</label><input pInputText [(ngModel)]="form.sku" placeholder="Ej: AMN-005" /></div>

        <div class="f"><label>Códigos de Barras</label>
          @for (code of form.barcodes; track $index; let i = $index) {
            <div class="bc">
              <input pInputText [(ngModel)]="form.barcodes[i]" placeholder="EAN-13, EAN-8, UPC, etc." />
              <button class="bc-cam" type="button" (click)="openScan(i)" pTooltip="Escanear" title="Escanear"><i class="pi pi-camera"></i></button>
              <button class="bc-del" type="button" (click)="removeBarcode(i)" pTooltip="Eliminar" title="Eliminar"><i class="pi pi-times"></i></button>
            </div>
          }
          <button class="bc-add" type="button" (click)="addBarcode()"><i class="pi pi-plus"></i> Agregar código</button>
          <app-barcode-scanner [(visible)]="scanVisible" (code)="onScanned($event)" />
          <small>Un producto puede tener varios códigos (p. ej. sabores/presentaciones). Cada código es único y no puede estar en otro producto. Opcional.</small>
        </div>

        <div class="f"><label>Imagen</label>
          <div class="img-row">
            <div class="img-thumb">@if (form.imageUrl) { <img [src]="form.imageUrl" alt="img" /> } @else { <i class="pi pi-image"></i> }</div>
            <label class="img-btn">Seleccionar archivo<input type="file" accept="image/*" (change)="onImage($event)" hidden /></label>
            <span class="img-name">{{ form.imageUrl ? 'Imagen cargada' : 'Ningún archivo seleccionado' }}</span>
          </div>
        </div>

        <div class="grid2">
          <div class="f"><label>Nombre *</label><input pInputText [(ngModel)]="form.name" /></div>
          <div class="f"><label>Marca</label><input pInputText [(ngModel)]="form.brand" placeholder="Marca del producto" /></div>
        </div>

        <label class="chk"><input type="checkbox" [(ngModel)]="form.reusable" /> <span>¿Es reutilizable?</span></label>

        <div class="grid2">
          <div class="f"><label>Categoría *</label><p-select [options]="categories()" optionLabel="name" optionValue="id" [(ngModel)]="form.categoryId" [showClear]="true" placeholder="Selecciona" styleClass="w-full" appendTo="body" /></div>
          <div class="f"><label>Tipo de Producto</label><p-select [options]="productTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.productType" styleClass="w-full" appendTo="body" /></div>
        </div>

        <div class="f"><label>Área Inicial</label>
          <p-select [options]="warehouses()" optionLabel="name" optionValue="id" [(ngModel)]="form.initialWarehouseId" [showClear]="true" placeholder="Almacén por defecto" styleClass="w-full" appendTo="body" />
          <small>Selecciona el almacén donde se colocará este artículo inicialmente</small>
        </div>

        <div class="grid2">
          <div class="f"><label>Unidad</label><p-select [options]="units" optionLabel="label" optionValue="value" [(ngModel)]="form.unit" styleClass="w-full" appendTo="body" /></div>
          <div class="f"><label>Tipo de IGV</label><p-select [options]="igvTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.igvType" styleClass="w-full" appendTo="body" /></div>
        </div>

        <div class="f"><label>Porcentaje IGV (%)</label><p-inputNumber [(ngModel)]="form.igvPercent" [min]="0" [max]="100" [minFractionDigits]="2" styleClass="w-full" /><small>Por defecto: 18%</small></div>

        <label class="chk"><input type="checkbox" [(ngModel)]="form.taxable" /> <span>¿Es tributable? (Sí)</span></label>
        <label class="chk"><input type="checkbox" [(ngModel)]="form.active" /> <span>¿Está activo? (Sí - visible en reportes)</span></label>
        <div class="use-flags">
          <span class="uf-t">Uso del producto</span>
          <label class="chk"><input type="checkbox" [(ngModel)]="form.receptionEnabled" /> <span>Recepción <small>(stock y venta en Recepción)</small></span></label>
          <label class="chk"><input type="checkbox" [(ngModel)]="form.frigobarEnabled" /> <span>Frigobar <small>(Productos Limpieza y dotación de frigobar)</small></span></label>
        </div>

        <div class="grid2">
          <div class="f"><label>Precio de venta *</label><p-inputNumber [(ngModel)]="form.salePrice" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w-full" /></div>
          <div class="f"><label>Precio de compra *</label><p-inputNumber [(ngModel)]="form.cost" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w-full" /></div>
        </div>

        <div class="grid2">
          <div class="f"><label>Stock Mínimo (Almacén)</label><p-inputNumber [(ngModel)]="form.reorderPoint" [min]="0" styleClass="w-full" /><small>Alerta cuando el stock del almacén baje de este valor</small></div>
          <div class="f"><label>Stock Mínimo (Recepción) <span class="badge">Inventario de Ventas</span></label><p-inputNumber [(ngModel)]="form.receptionReorderPoint" [min]="0" styleClass="w-full" /></div>
        </div>

        <div class="f"><label>Cantidad por paquete *</label>
          <p-inputNumber [(ngModel)]="form.unitsPerPackage" [min]="1" [max]="10000" [maxFractionDigits]="0" [useGrouping]="false" styleClass="w-full" />
          @if (packError(); as err) { <small class="err">{{ err }}</small> }
          <small>Solo se usa al ingresar productos: cada selección o escaneo suma esta cantidad. El inventario se cuenta en unidades.</small>
        </div>

        @if (!form.id) { <div class="f"><label>Stock inicial (en el área seleccionada)</label><p-inputNumber [(ngModel)]="form.stock" [min]="0" styleClass="w-full" /></div> }
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="dialogVisible = false" />
        <p-button [label]="form.id ? 'Actualizar' : 'Guardar'" icon="pi pi-check" [loading]="saving()" (onClick)="save()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .pf-sub { color: var(--p-text-muted-color, #8aa0bd); margin: 0 0 1rem; font-size: 0.85rem; }
      .pf { display: flex; flex-direction: column; gap: 0.9rem; }
      .pf .f { display: flex; flex-direction: column; gap: 0.3rem; }
      .pf label { font-size: 0.85rem; font-weight: 600; }
      .pf small { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.76rem; }
      .pf .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      .pf input[pInputText], :host ::ng-deep .pf .w-full { width: 100%; }
      .pf .chk { flex-direction: row; align-items: center; gap: 0.5rem; font-weight: 500; cursor: pointer; }
      .pf .use-flags { display: flex; flex-direction: column; gap: 0.4rem; border: 1px solid var(--p-content-border-color, #26364f); border-radius: 8px; padding: 0.6rem 0.8rem; }
      .pf .use-flags .uf-t { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.03em; text-transform: uppercase; color: var(--p-text-muted-color, #8aa0bd); }
      .pf .use-flags .chk small { color: var(--p-text-muted-color, #8aa0bd); font-weight: 400; }
      .bc { display: flex; gap: 0.4rem; margin-bottom: 0.35rem; } .bc input { flex: 1; }
      .bc-cam { background: var(--p-content-hover-background, #1b2433); border: 1px solid var(--p-content-border-color, #2b3a4f); color: inherit; border-radius: 8px; padding: 0 0.8rem; cursor: pointer; }
      .bc-del { background: transparent; border: 1px solid var(--p-content-border-color, #2b3a4f); color: #f87171; border-radius: 8px; padding: 0 0.7rem; cursor: pointer; }
      .bc-add { align-self: flex-start; background: transparent; border: 1px dashed var(--p-content-border-color, #2b3a4f); color: #60a5fa; border-radius: 8px; padding: 0.4rem 0.8rem; cursor: pointer; font-weight: 600; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.35rem; }
      .img-row { display: flex; align-items: center; gap: 0.7rem; }
      .img-thumb { width: 56px; height: 56px; border-radius: 10px; background: var(--p-content-hover-background, #1b2433); display: grid; place-items: center; overflow: hidden; flex: 0 0 auto; }
      .img-thumb img { width: 100%; height: 100%; object-fit: cover; } .img-thumb i { font-size: 1.3rem; color: #8aa0bd; }
      .img-btn { background: var(--p-content-hover-background, #1b2433); border: 1px solid var(--p-content-border-color, #2b3a4f); border-radius: 8px; padding: 0.5rem 0.9rem; cursor: pointer; font-weight: 600; font-size: 0.85rem; }
      .img-name { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.82rem; }
      .pf small.err { color: #f87171; font-weight: 600; }
      .art-toolbar { align-items: center; flex-wrap: wrap; }
      .art-search { flex: 1 1 320px; max-width: 520px; }
      .art-count { margin: 0; font-size: 0.82rem; }
      .badge { background: rgba(37,99,235,0.2); color: #60a5fa; font-size: 0.66rem; font-weight: 700; padding: 0.1rem 0.45rem; border-radius: 6px; margin-left: 0.3rem; }
    `,
  ],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss'],
})
export class ProductsComponent implements OnInit {
  private readonly inv = inject(InventoryApiService);
  private readonly api = this.inv.products;
  private readonly catalog = inject(CatalogApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);

  readonly items = signal<Product[]>([]);
  readonly categories = signal<InventoryCategory[]>([]);
  readonly warehouses = signal<Warehouse[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly statusOptions = STATUS_OPTIONS;
  readonly productTypes = PRODUCT_TYPES;
  readonly units = UNITS;
  readonly igvTypes = IGV_TYPES;

  /** Live search text (client-side filter over the whole catalog). */
  readonly search = signal('');
  dialogVisible = false;
  form: Form = emptyForm();

  readonly canCreate = this.auth.can('inventory', 'create');
  readonly canEdit = this.auth.can('inventory', 'edit');
  readonly canDelete = this.auth.can('inventory', 'delete');

  ngOnInit(): void {
    this.catalog.inventoryCategories.list({ pageSize: 100, sortBy: 'name' }).subscribe((res) => this.categories.set(res.data ?? []));
    this.inv.warehouses.list({ pageSize: 100, sortBy: 'name' }).subscribe((res) => this.warehouses.set(res.data ?? []));
    this.reload();
  }

  // Universe for the search box (name · código · categoría · stock), same as Almacén de Productos.
  readonly buscadorItems = computed<BuscadorItem[]>(() =>
    this.items().map((p) => ({ id: p.id, name: p.name, code: p.sku ?? null, category: p.category?.name ?? null, stock: p.stock, data: p })),
  );
  onBuscarSelect(it: BuscadorItem): void { this.search.set(it.id ? it.name : ''); }

  /** Whole catalog filtered live (name/sku/category typo-tolerant + barcodes), already sorted by código. */
  readonly filtered = computed<Product[]>(() => {
    const q = this.search();
    const qn = normalize(q);
    if (!qn) return this.items();
    return this.items().filter((p) => {
      if (matchesQuery({ name: p.name, code: p.sku ?? null, category: p.category?.name ?? null }, q)) return true;
      const codes = p.barcodes && p.barcodes.length ? p.barcodes : (p.barcode ? [p.barcode] : []);
      return codes.some((c) => normalize(c).includes(qn));
    });
  });

  /** Inline validation for "Cantidad por paquete" (integer >= 1). */
  packError(): string | null {
    const v = this.form.unitsPerPackage;
    if (v == null) return 'Ingresa la cantidad por paquete.';
    if (!Number.isInteger(v) || v < 1) return 'Debe ser un número entero mayor o igual a 1.';
    if (v > 10000) return 'Máximo 10000 unidades por paquete.';
    return null;
  }

  private loadSeq = 0;
  /** Loads ALL products page by page (500 each) until meta.total is reached; sorts by código ascending. */
  reload(): void {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    const acc: Product[] = [];
    const fetchPage = (page: number): void => {
      this.api.list({ page, pageSize: LOAD_PAGE_SIZE, sortBy: 'name' }).subscribe({
        next: (res) => {
          if (seq !== this.loadSeq) return; // a newer reload superseded this one
          const rows = res.data ?? [];
          acc.push(...rows);
          const total = typeof res.meta?.total === 'number' ? res.meta.total : acc.length;
          if (rows.length === LOAD_PAGE_SIZE && acc.length < total) { fetchPage(page + 1); return; }
          const seen = new Set<string>();
          const unique = acc.filter((p) => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
          this.items.set(unique.sort(compareBySku));
          this.loading.set(false);
        },
        error: () => { if (seq === this.loadSeq) this.loading.set(false); },
      });
    };
    fetchPage(1);
  }

  onImage(ev: Event): void {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { this.messages.add({ severity: 'warn', summary: 'Archivo inválido', detail: 'Selecciona una imagen.' }); return; }
    if (file.size > 8_000_000) { this.messages.add({ severity: 'warn', summary: 'Imagen muy grande', detail: 'Máximo 8 MB.' }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 512, scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
        this.form.imageUrl = c.toDataURL('image/jpeg', 0.7);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  openNew(): void { this.form = emptyForm(); this.dialogVisible = true; }

  addBarcode(): void { this.form.barcodes = [...this.form.barcodes, '']; }
  removeBarcode(i: number): void {
    const n = [...this.form.barcodes]; n.splice(i, 1);
    this.form.barcodes = n.length ? n : ['']; // siempre queda al menos una fila visible
  }
  // Escaneo por cámara: escribe el código en la fila que abrió el escáner.
  scanVisible = false;
  private scanIndex = 0;
  openScan(i: number): void { this.scanIndex = i; this.scanVisible = true; }
  onScanned(code: string): void { const n = [...this.form.barcodes]; n[this.scanIndex] = code; this.form.barcodes = n; }

  openEdit(row: Product): void {
    this.form = {
      id: row.id,
      name: row.name, sku: row.sku ?? '', barcodes: (row.barcodes && row.barcodes.length ? [...row.barcodes] : (row.barcode ? [row.barcode] : [''])), imageUrl: row.imageUrl ?? '', brand: row.brand ?? '',
      reusable: !!row.reusable, categoryId: row.categoryId ?? null, productType: row.productType ?? 'PRODUCTO',
      initialWarehouseId: null, unit: row.unit ?? 'NIU', igvType: row.igvType ?? 'GRAVADO', igvPercent: row.igvPercent != null ? Number(row.igvPercent) : 18,
      taxable: row.taxable ?? true, active: row.status === 'active',
      receptionEnabled: (row as unknown as { receptionEnabled?: boolean }).receptionEnabled ?? (row.status === 'active'), frigobarEnabled: (row as unknown as { frigobarEnabled?: boolean }).frigobarEnabled ?? false,
      salePrice: Number(row.salePrice), cost: row.cost != null ? Number(row.cost) : 0,
      reorderPoint: row.reorderPoint, receptionReorderPoint: row.receptionReorderPoint ?? 0, stock: row.stock,
      unitsPerPackage: row.unitsPerPackage ?? 1,
    };
    this.dialogVisible = true;
  }

  save(): void {
    if (!this.form.name || this.form.salePrice == null) {
      this.messages.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Nombre y precio de venta son obligatorios.' });
      return;
    }
    if (!this.form.categoryId) { this.messages.add({ severity: 'warn', summary: 'Falta categoría', detail: 'Selecciona una categoría.' }); return; }
    const packErr = this.packError();
    if (packErr) { this.messages.add({ severity: 'warn', summary: 'Cantidad por paquete', detail: packErr }); return; }
    const dto: ProductUpsert = {
      name: this.form.name, sku: this.form.sku || undefined, barcodes: this.form.barcodes.map((c) => c.trim()).filter((c) => !!c),
      imageUrl: this.form.imageUrl || undefined, brand: this.form.brand || undefined, reusable: this.form.reusable,
      categoryId: this.form.categoryId, productType: this.form.productType, unit: this.form.unit,
      igvType: this.form.igvType, igvPercent: this.form.igvPercent, taxable: this.form.taxable,
      salePrice: this.form.salePrice, cost: this.form.cost ?? 0,
      reorderPoint: this.form.reorderPoint, receptionReorderPoint: this.form.receptionReorderPoint,
      status: (this.form.active ? 'active' : 'inactive') as 'active' | 'inactive',
      receptionEnabled: this.form.receptionEnabled, frigobarEnabled: this.form.frigobarEnabled,
      unitsPerPackage: this.form.unitsPerPackage ?? 1,
      initialWarehouseId: this.form.initialWarehouseId ?? undefined,
    };
    this.saving.set(true);
    // Stock is only sent on create (initial stock). Editing attributes must never touch stock:
    // existing stock changes exclusively through inventory movements.
    const req$ = this.form.id ? this.api.update(this.form.id, dto) : this.api.create({ ...dto, stock: this.form.stock });
    req$.subscribe({
      next: () => { this.saving.set(false); this.dialogVisible = false; this.messages.add({ severity: 'success', summary: 'Guardado', detail: 'Artículo guardado.' }); this.reload(); },
      error: (err: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }

  confirmDelete(row: Product): void {
    this.confirm.confirm({
      header: 'Eliminar artículo', message: `¿Eliminar "${row.name}"?`, icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => {
        this.api.remove(row.id).subscribe({
          next: () => { this.messages.add({ severity: 'success', summary: 'Eliminado', detail: 'Artículo eliminado.' }); this.reload(); },
          error: (err: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo eliminar.' }),
        });
      },
    });
  }
}
