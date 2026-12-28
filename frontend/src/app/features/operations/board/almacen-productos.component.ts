import { Component, HostListener, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { ConfirmationService, MessageService } from 'primeng/api';
import { BarcodeScannerComponent } from '../../../shared/barcode-scanner/barcode-scanner.component';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { printPdf } from '../../../core/utils/export';
import { AuthService } from '../../../core/auth/auth.service';
import { InventoryApiService } from '../../inventory/services/inventory-api.service';
import type { Product, Warehouse } from '../../inventory/services/inventory.models';
import { BuscadorArticuloComponent } from '../../../shared/search/buscador-articulo.component';
import { type BuscadorItem, matchesQuery } from '../../../shared/search/articulo-search';
import { ProductPickerComponent, type ProductPickerLine } from '../../../shared/product-picker/product-picker.component';

/** Pending-requests badge: polling period (no realtime channel in the system). */
const PENDING_POLL_MS = 20_000;

interface Req { id: string; status: string; createdAt: string; requestedBy?: string | null; items: { productId: string; name: string; code?: string | null; quantity: number }[]; }
interface SendLine { requestId: string; productId: string; name: string; code: string; solicitado: number; stock: number; requestedBy: string | null; createdAt: string; enviar: number; selected: boolean; }
interface Form {
  id?: string;
  name: string; sku: string; barcode: string; imageUrl: string; brand: string;
  reusable: boolean; categoryId: string | null; productType: string; initialWarehouseId: string | null;
  unit: string; igvType: string; igvPercent: number; taxable: boolean; active: boolean;
  salePrice: number | null; cost: number; reorderPoint: number; receptionReorderPoint: number; stock: number;
}
const PRODUCT_TYPES = [
  { label: 'Producto', value: 'PRODUCTO' }, { label: 'Servicio', value: 'SERVICIO' }, { label: 'Amenity', value: 'AMENITY' }, { label: 'Insumo', value: 'INSUMO' },
];
const UNITS = [
  { label: 'NIU - Unidad (bienes)', value: 'NIU' }, { label: 'ZZ - Servicios', value: 'ZZ' }, { label: 'KGM - Kilogramo', value: 'KGM' }, { label: 'LTR - Litro', value: 'LTR' }, { label: 'BX - Caja', value: 'BX' },
];
const IGV_TYPES = [
  { label: 'Gravado - Operación Onerosa', value: 'GRAVADO' }, { label: 'Exonerado', value: 'EXONERADO' }, { label: 'Inafecto', value: 'INAFECTO' },
];

@Component({
  selector: 'app-almacen-productos',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, SelectModule, InputNumberModule, InputTextModule, BarcodeScannerComponent, BuscadorArticuloComponent, ProductPickerComponent],
  template: `
    <section class="ap">
      <header class="top">
        <div><h1>Almacén de Productos</h1><p class="muted">Gestiona los artículos del almacén de productos</p></div>
      </header>

      <div class="banner"><i class="pi pi-check-circle"></i> <span><strong>Operaciones masivas habilitadas</strong> para Almacén de Productos. Selecciona items en la tabla y usa los botones de operaciones.</span></div>

      <div class="bar">
        <span class="search"><app-buscador-articulo [items]="buscadorItems()" [showStock]="true" placeholder="Buscar por nombre o código…" [value]="search" (queryChange)="search = $event" (select)="onBuscarSelect($event)" /></span>
        <button class="sortb" [class.on]="sortBy === 'sku'" (click)="sortBy = 'sku'"><i class="pi pi-arrow-up"></i> Código</button>
        <button class="sortb" [class.on]="sortBy === 'name'" (click)="sortBy = 'name'"><i class="pi pi-sort-alt"></i> Nombre</button>
        <span class="spacer"></span>
        <button class="act green" (click)="openEnviar()" [attr.aria-label]="pendingCount() ? 'Enviar Productos (' + pendingCount() + ' pendientes)' : 'Enviar Productos'">
          <i class="pi pi-arrows-h"></i> Enviar Productos
          @if (pendingCount() > 0) { <span class="pend-badge" [title]="pendingCount() + ' producto(s) solicitado(s) por Recepción pendientes de envío'">{{ pendingCount() > 99 ? '99+' : pendingCount() }}</span> }
        </button>
        <button class="act green" (click)="openNew()"><i class="pi pi-plus"></i> Nuevo Artículo</button>
      </div>

      <div class="filters">
        <p-select [options]="categoryOptions()" optionLabel="label" optionValue="value" [(ngModel)]="categoryFilter" placeholder="Todas las Categorías" [showClear]="true" styleClass="dk" />
        <p-select [options]="tipoOptions" [(ngModel)]="tipoFilter" placeholder="Todos los Tipos" [showClear]="true" styleClass="dk" />
        <p-select [options]="statusOptions" optionLabel="label" optionValue="value" [(ngModel)]="statusFilter" placeholder="Productos Activos" styleClass="dk" />
      </div>

      <div class="ops">
        <button class="op in" (click)="openMov('IN')"><i class="pi pi-plus"></i> Ingresar</button>
        <button class="op out" (click)="openMov('OUT')" [disabled]="selected().size === 0"><i class="pi pi-trash"></i> Dar de Baja</button>
        <button class="op" (click)="goTransfer()"><i class="pi pi-arrows-h"></i> Transferencia</button>
        <span class="spacer"></span>
        <button class="op" (click)="selectAll()"><i class="pi pi-check-square"></i> Seleccionar Todo</button>
        <button class="op" (click)="print()"><i class="pi pi-print"></i> Imprimir</button>
        <button class="op" [class.on]="lowStockOnly" (click)="lowStockOnly = !lowStockOnly"><i class="pi pi-exclamation-triangle"></i> Bajo Stock</button>
      </div>

      <div class="tablewrap">
        <table class="tbl">
          <thead><tr>
            <th class="ck"><input type="checkbox" [checked]="allSelected()" (change)="toggleAll()" /> TODO</th>
            <th>CÓDIGO</th><th>ARTÍCULO</th><th>CATEGORÍA/TIPO</th><th>PRECIOS (S/)</th><th>STOCK ACTUAL</th><th class="ac">ACCIONES</th>
          </tr></thead>
          <tbody>
            @for (p of filtered(); track p.id) {
              <tr [class.sel]="selected().has(p.id)" [class.low-row]="isLow(p)">
                <td class="ck"><input type="checkbox" [checked]="selected().has(p.id)" (change)="toggle(p.id)" /></td>
                <td class="code"><strong>{{ p.sku || '—' }}</strong><span class="niu">NIU</span></td>
                <td class="art"><span class="ico"><i class="pi pi-box"></i></span> {{ p.name }}</td>
                <td><div>{{ p.category?.name || 'Sin categoría' }}</div><small class="muted">Producto</small></td>
                <td><div>Venta: S/{{ +p.salePrice | number: '1.2-2' }}</div><small class="muted">Compra: S/{{ +(p.cost || 0) | number: '1.2-2' }}</small></td>
                <td><div [class.low]="isLow(p)">{{ p.stock }}</div><small class="muted">Mín: {{ p.reorderPoint }}</small></td>
                <td class="ac">
                  <button class="ia" (click)="openView(p)" title="Ver"><i class="pi pi-eye"></i></button>
                  <button class="ia" (click)="openEdit(p)" title="Editar"><i class="pi pi-pencil"></i></button>
                  <button class="ia tr" (click)="transferOne(p)" title="Transferir" aria-label="Transferir"><i class="pi pi-arrow-right-arrow-left"></i></button>
                  <button class="ia del" (click)="confirmDelete(p)" title="Eliminar"><i class="pi pi-trash"></i></button>
                </td>
              </tr>
            } @empty { <tr><td colspan="7" class="muted center">Sin artículos.</td></tr> }
          </tbody>
        </table>
      </div>
    </section>

    <!-- Nuevo / Editar artículo -->
    <p-dialog [(visible)]="formVisible" [modal]="true" [header]="form.id ? 'Editar Artículo' : 'Nuevo Artículo'" [style]="{ width: '46rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <p class="pf-sub">Modifica la información del artículo. Los campos marcados con <b>*</b> son obligatorios.</p>
      <div class="pf">
        <div class="fld"><label>Código *</label><input pInputText [(ngModel)]="form.sku" placeholder="Ej: AMN-005" /></div>
        <div class="fld"><label>Código de Barras</label>
          <div class="bc"><input pInputText [(ngModel)]="form.barcode" placeholder="EAN-13, EAN-8, UPC, etc." /><button class="bc-cam" type="button" (click)="scanVisible = true" title="Escanear"><i class="pi pi-camera"></i></button></div>
          <app-barcode-scanner [(visible)]="scanVisible" (code)="form.barcode = $event" />
          <small>Código de barras para escaneo rápido (opcional)</small>
        </div>
        <div class="fld"><label>Imagen</label>
          <div class="img-row">
            <div class="img-thumb">@if (form.imageUrl) { <img [src]="form.imageUrl" alt="img" /> } @else { <i class="pi pi-image"></i> }</div>
            <label class="img-btn">Seleccionar archivo<input type="file" accept="image/*" (change)="onImage($event)" hidden /></label>
            <span class="img-name">{{ form.imageUrl ? 'Imagen cargada' : 'Ningún archivo seleccionado' }}</span>
          </div>
        </div>
        <div class="grid2">
          <div class="fld"><label>Nombre *</label><input pInputText [(ngModel)]="form.name" /></div>
          <div class="fld"><label>Marca</label><input pInputText [(ngModel)]="form.brand" placeholder="Marca del producto" /></div>
        </div>
        <label class="chk"><input type="checkbox" [(ngModel)]="form.reusable" /> <span>¿Es reutilizable?</span></label>
        <div class="grid2">
          <div class="fld"><label>Categoría *</label><p-select [options]="categoryOptions()" optionLabel="label" optionValue="value" [(ngModel)]="form.categoryId" [showClear]="true" placeholder="Selecciona" styleClass="w" appendTo="body" /></div>
          <div class="fld"><label>Tipo de Producto</label><p-select [options]="productTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.productType" styleClass="w" appendTo="body" /></div>
        </div>
        <div class="fld"><label>Área Inicial</label>
          <p-select [options]="warehouses()" optionLabel="name" optionValue="id" [(ngModel)]="form.initialWarehouseId" [showClear]="true" placeholder="Almacén por defecto (Productos)" styleClass="w" appendTo="body" />
          <small>Almacén donde se coloca el stock inicial</small>
        </div>
        <div class="grid2">
          <div class="fld"><label>Unidad</label><p-select [options]="units" optionLabel="label" optionValue="value" [(ngModel)]="form.unit" styleClass="w" appendTo="body" /></div>
          <div class="fld"><label>Tipo de IGV</label><p-select [options]="igvTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.igvType" styleClass="w" appendTo="body" /></div>
        </div>
        <div class="fld"><label>Porcentaje IGV (%)</label><p-inputNumber [(ngModel)]="form.igvPercent" [min]="0" [max]="100" [minFractionDigits]="2" styleClass="w" /><small>Por defecto: 18%</small></div>
        <label class="chk"><input type="checkbox" [(ngModel)]="form.taxable" /> <span>¿Es tributable? (Sí)</span></label>
        <label class="chk"><input type="checkbox" [(ngModel)]="form.active" /> <span>¿Está activo? (visible y disponible para venta en esta sucursal)</span></label>
        <div class="grid2">
          <div class="fld"><label>Precio de venta *</label><p-inputNumber [(ngModel)]="form.salePrice" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div>
          <div class="fld"><label>Precio de compra *</label><p-inputNumber [(ngModel)]="form.cost" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div>
        </div>
        <div class="grid2">
          <div class="fld"><label>Stock Mínimo (Almacén)</label><p-inputNumber [(ngModel)]="form.reorderPoint" [min]="0" styleClass="w" /><small>Alerta cuando el stock del almacén baje de este valor</small></div>
          <div class="fld"><label>Stock Mínimo (Recepción)</label><p-inputNumber [(ngModel)]="form.receptionReorderPoint" [min]="0" styleClass="w" /></div>
        </div>
        @if (!form.id) { <div class="fld"><label>Stock inicial</label><p-inputNumber [(ngModel)]="form.stock" [min]="0" styleClass="w" /></div> }
      </div>
      <ng-template pTemplate="footer"><p-button label="Cancelar" [text]="true" (onClick)="formVisible = false" /><p-button label="Guardar" icon="pi pi-check" [loading]="busy()" [disabled]="!form.name || form.salePrice == null || !form.categoryId" (onClick)="save()" /></ng-template>
    </p-dialog>

    <!-- Ingreso / Baja masiva (cantidad por producto) -->
    <p-dialog [(visible)]="movVisible" [modal]="true" [style]="{ width: movType === 'IN' ? '38rem' : '36rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><span class="th"><i class="pi" [class.pi-plus]="movType === 'IN'" [class.pi-minus]="movType === 'OUT'"></i> {{ movType === 'IN' ? 'Ingreso Masivo de Productos' : 'Baja Masiva de Productos' }}</span></ng-template>
      @if (movType === 'IN') {
        <!-- Ingreso: buscador + escáner; cada lectura suma la cantidad por paquete del artículo -->
        <p class="muted">Ingresando {{ inLines().length }} producto(s) al Almacén de Productos. Busca o escanea los artículos; cada selección suma su cantidad por paquete.</p>
        @if (movVisible) {
          <app-product-picker [catalog]="activeProducts()" [(lines)]="inLines" [(notes)]="movRef" step="package" listTitle="Productos a ingresar" [notesMax]="200" />
        }
      } @else {
        <p class="muted">Dando de baja {{ movLines.length }} producto(s) del Almacén de Productos</p>
        @for (l of movLines; track l.productId) {
          <div class="mline">
            <div class="mn">{{ l.name }}<div class="ms">Stock: {{ l.stock }}</div></div>
            <p-inputNumber [(ngModel)]="l.qty" [min]="1" [max]="l.stock" inputStyleClass="mqty" />
            <button class="mx" (click)="removeMovLine(l.productId)"><i class="pi pi-times"></i></button>
          </div>
        }
        <div class="fld"><label>Notas</label><textarea class="ta" rows="2" [(ngModel)]="movRef" placeholder="Notas adicionales (opcional)"></textarea></div>
      }
      <ng-template pTemplate="footer"><p-button label="Cancelar" [text]="true" (onClick)="movVisible = false" /><p-button [label]="movType === 'IN' ? 'Ingresar Productos' : 'Dar de Baja'" icon="pi pi-check" [loading]="busy()" [disabled]="movType === 'IN' ? inLines().length === 0 : movLines.length === 0" (onClick)="applyMov()" /></ng-template>
    </p-dialog>

    <!-- Ver -->
    <p-dialog [(visible)]="viewVisible" [modal]="true" [header]="'Artículo · ' + (viewP?.sku || '')" [style]="{ width: '24rem' }" styleClass="dk-dialog">
      @if (viewP; as p) {
        <div class="kv"><span>Nombre</span><strong>{{ p.name }}</strong></div>
        <div class="kv"><span>Categoría</span><strong>{{ p.category?.name || '—' }}</strong></div>
        <div class="kv"><span>Precio venta</span><strong>S/ {{ +p.salePrice | number: '1.2-2' }}</strong></div>
        <div class="kv"><span>Precio compra</span><strong>S/ {{ +(p.cost || 0) | number: '1.2-2' }}</strong></div>
        <div class="kv"><span>Stock actual</span><strong>{{ p.stock }}</strong></div>
        <div class="kv"><span>Stock mínimo</span><strong>{{ p.reorderPoint }}</strong></div>
      }
      <ng-template pTemplate="footer"><p-button label="Cerrar" [text]="true" (onClick)="viewVisible = false" /></ng-template>
    </p-dialog>

    <!-- Enviar Productos a Recepción (el admin ajusta cantidades y elige qué enviar) -->
    <p-dialog [(visible)]="enviarVisible" [modal]="true" [style]="{ width: '44rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><span class="th"><i class="pi pi-box"></i> Enviar Productos a Recepción</span></ng-template>
      <p class="muted">Selecciona las solicitudes de productos que deseas enviar desde el almacén de productos a recepción.</p>
      <div class="send-bar">
        <span class="cnt">{{ sendCount() }} de {{ sendLines.length }} solicitudes seleccionadas</span>
        <span class="sp"></span>
        <button class="lnk" (click)="selectAllSend()">Seleccionar Todas</button>
        <button class="lnk" (click)="deselectAllSend()">Deseleccionar Todas</button>
        <button class="lnk del" [disabled]="!sendCount()" (click)="deleteSelected()"><i class="pi pi-trash"></i> Eliminar Seleccionados ({{ sendCount() }})</button>
      </div>
      <div class="send-list">
        @for (l of sendLines; track l.requestId + l.productId) {
          <div class="scard" [class.on]="l.selected" [class.warn]="over(l)">
            <input type="checkbox" [(ngModel)]="l.selected" />
            <div class="sc-info">
              <strong>{{ l.name }}</strong>
              <div class="sc-code">Código: {{ l.code }}</div>
              <div class="sc-by">Solicitado por: {{ l.requestedBy || '—' }} · {{ l.createdAt | date: 'dd/MM/yyyy hh:mm a' }}</div>
              @if (over(l)) { <div class="sc-warn"><i class="pi pi-exclamation-triangle"></i> Stock insuficiente - Reduzca la cantidad</div> }
            </div>
            <div class="sc-qty">
              <span class="lbl">Enviar:</span>
              <p-inputNumber [(ngModel)]="l.enviar" [min]="1" [showButtons]="true" buttonLayout="horizontal" inputStyleClass="qq" />
              <div class="sc-sol">Solicitado: {{ l.solicitado }}</div>
              <div class="sc-stock" [class.bad]="over(l)">Stock: {{ l.stock }} disponible</div>
            </div>
            <button class="sc-x" title="Quitar" (click)="removeLine(l)"><i class="pi pi-times"></i></button>
          </div>
        } @empty { <p class="muted">No hay solicitudes pendientes de Recepción.</p> }
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="enviarVisible = false" />
        <p-button label="Enviar Productos ({{ sendCount() }})" icon="pi pi-check" [loading]="busy()" [disabled]="!canSend()" (onClick)="sendSelected()" />
      </ng-template>
    </p-dialog>

    <!-- Transferencia Masiva de Productos -->
    <p-dialog [(visible)]="transferVisible" [modal]="true" [style]="{ width: '38rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><span class="th"><i class="pi pi-arrow-right-arrow-left"></i> Transferencia Masiva de Productos</span></ng-template>
      <p class="muted">Transfiriendo {{ transferLines().length }} producto(s)</p>
      <div class="fld"><label>Área Destino:</label>
        <label class="radio"><input type="radio" name="tarea" value="RECEPTION" [(ngModel)]="transferArea" /> <span>Recepción</span></label>
        <label class="radio"><input type="radio" name="tarea" value="FRIGOBAR" [(ngModel)]="transferArea" /> <span>Productos Limpieza (Frigobar)</span></label>
      </div>
      @if (transferVisible) {
        <app-product-picker [catalog]="activeProducts()" [(lines)]="transferLines" [(notes)]="transferNotes" step="unit" [limitToStock]="true" listTitle="Productos a transferir" [notesMax]="200" />
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="transferVisible = false" />
        <p-button label="Confirmar Transferencia" icon="pi pi-arrow-right-arrow-left" [loading]="busy()" [disabled]="transferLines().length === 0 || transferOverStock()" (onClick)="applyTransfer()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .ap { background: #0b1018; min-height: 100%; margin: -1.5rem; padding: 1.5rem; color: #e6e9ef; }
      h1 { margin: 0; color: #fff; font-size: 1.5rem; } .muted { color: #8b97a8; } .center { text-align: center; }
      .banner { background: rgba(16,185,129,0.1); border: 1px solid #14633f; color: #6ee7b7; border-radius: 10px; padding: 0.7rem 1rem; margin: 0.8rem 0; display: flex; gap: 0.5rem; align-items: center; font-size: 0.85rem; }
      .th { display: inline-flex; align-items: center; gap: 0.5rem; font-weight: 700; } .th .pi { color: #3b82f6; }
      .radio { display: flex; align-items: center; gap: 0.5rem; margin: 0.35rem 0; cursor: pointer; font-weight: 500; }
      .mline { display: flex; align-items: center; gap: 0.7rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.7rem 0.9rem; margin: 0.5rem 0; }
      .mn { flex: 1; font-weight: 700; } .ms { color: #8b97a8; font-size: 0.78rem; font-weight: 400; }
      :host ::ng-deep .mqty { width: 5rem; text-align: center; }
      .mx { background: transparent; border: 0; color: #f87171; cursor: pointer; font-size: 1rem; }
      .ta { width: 100%; background: #0e1626; border: 1px solid #26364f; border-radius: 8px; color: #e6e9ef; padding: 0.6rem; resize: vertical; }
      .pf-sub { color: #8b97a8; font-size: 0.82rem; margin: 0 0 0.8rem; }
      .pf { display: flex; flex-direction: column; gap: 0.7rem; }
      .pf .fld { display: flex; flex-direction: column; gap: 0.3rem; } .pf .fld label { font-size: 0.8rem; color: #cbd5e1; }
      .pf .fld small { color: #8b97a8; font-size: 0.72rem; }
      .pf input:not([type=checkbox]) { width: 100%; }
      .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem; }
      .chk { display: flex; align-items: center; gap: 0.5rem; cursor: pointer; font-size: 0.85rem; }
      .bc { display: flex; gap: 0.4rem; } .bc input { flex: 1; } .bc-cam { background: #13243a; border: 1px solid #274468; color: #a9c7ef; border-radius: 8px; width: 2.6rem; cursor: pointer; }
      .img-row { display: flex; align-items: center; gap: 0.7rem; }
      .img-thumb { width: 46px; height: 46px; border-radius: 8px; background: #0e1626; border: 1px solid #26364f; display: grid; place-items: center; color: #8b97a8; overflow: hidden; } .img-thumb img { width: 100%; height: 100%; object-fit: cover; }
      .img-btn { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 8px; padding: 0.45rem 0.8rem; font-size: 0.8rem; cursor: pointer; }
      .img-name { color: #8b97a8; font-size: 0.8rem; }
      .bar { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.8rem; }
      .search { position: relative; flex: 1 1 260px; min-width: 200px; } .search i { position: absolute; left: 0.7rem; top: 50%; transform: translateY(-50%); color: #6b7a90; }
      .search input { background: #131b27; border: 1px solid #243245; color: #e6e9ef; border-radius: 8px; padding: 0.55rem 0.7rem 0.55rem 2rem; width: 240px; }
      .sortb { background: #0f3d2e; border: 1px solid #14633f; color: #6ee7b7; border-radius: 8px; padding: 0.5rem 0.8rem; cursor: pointer; font-size: 0.82rem; }
      .sortb.on { background: #10b981; color: #04130d; font-weight: 700; }
      .spacer { flex: 1; }
      .act { border: 0; border-radius: 8px; padding: 0.55rem 0.9rem; cursor: pointer; font-weight: 700; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.4rem; }
      .act.green { background: #10b981; color: #04130d; }
      .act { position: relative; }
      .pend-badge { position: absolute; top: -8px; right: -8px; min-width: 21px; height: 21px; padding: 0 5px; border-radius: 999px; background: #dc2626; color: #fff; font-size: 0.7rem; font-weight: 800; line-height: 1; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 0 0 2px #0b1018; pointer-events: none; }
      .act:focus-visible, .op:focus-visible, .ia:focus-visible, .sortb:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
      .filters { display: flex; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.8rem; }
      :host ::ng-deep .dk .p-select { background: #131b27; border-color: #243245; min-width: 220px; }
      .ops { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; margin-bottom: 1rem; }
      .op { background: #131b27; border: 1px solid #243245; color: #cdd8e6; border-radius: 8px; padding: 0.5rem 0.8rem; cursor: pointer; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.4rem; }
      .op.in { border-color: #14633f; color: #6ee7b7; } .op.out { border-color: #7f1d1d; color: #fca5a5; } .op.on { background: #1e3a8a; color: #93c5fd; }
      .op:disabled { opacity: 0.45; cursor: not-allowed; }
      .tablewrap { overflow-x: auto; background: #0e1622; border: 1px solid #1f2a3a; border-radius: 12px; }
      .tbl { width: 100%; border-collapse: collapse; font-size: 0.85rem; min-width: 900px; }
      .tbl th { text-align: left; padding: 0.8rem 1rem; color: #9fb0c3; font-weight: 600; border-bottom: 1px solid #1f2a3a; background: #101a28; font-size: 0.75rem; }
      .tbl td { padding: 0.7rem 1rem; border-bottom: 1px solid #16202e; vertical-align: top; }
      .tbl tr.sel { background: rgba(16,185,129,0.06); }
      .tbl tr.low-row { background: rgba(239,68,68,0.09); }
      .tbl tr.low-row:hover { background: rgba(239,68,68,0.14); }
      .tbl tr.low-row.sel { background: rgba(239,68,68,0.16); }
      .ck { width: 5rem; } .code strong { display: block; } .niu { font-size: 0.7rem; color: #8b97a8; }
      .art { font-weight: 600; } .art .ico { background: #1a2333; padding: 0.3rem; border-radius: 6px; margin-right: 0.4rem; color: #8b97a8; }
      .low { color: #f87171; font-weight: 700; }
      .ac { white-space: nowrap; } th.ac { text-align: right; }
      .ia { background: transparent; border: 0; color: #93b3d1; cursor: pointer; padding: 0.3rem; } .ia.del { color: #f87171; } .ia.tr { color: #6ee7b7; } .ia:hover { color: #fff; }
      .f-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.6rem; } .f-grid .span2 { grid-column: 1 / -1; }
      .fld { display: flex; flex-direction: column; gap: 0.3rem; } label { font-size: 0.82rem; color: #9fb0c3; }
      :host ::ng-deep .fld input, :host ::ng-deep .fld .p-inputnumber, :host ::ng-deep .fld .p-select, :host ::ng-deep .w .p-select { width: 100%; }
      .kv { display: flex; justify-content: space-between; padding: 0.4rem 0; border-bottom: 1px solid #16202e; font-size: 0.9rem; }
      .req { display: flex; align-items: center; justify-content: space-between; gap: 1rem; border: 1px solid #1f2a3a; border-radius: 10px; padding: 0.6rem 0.9rem; margin-bottom: 0.5rem; }
      .rchip { background: #131b27; border: 1px solid #243245; border-radius: 999px; padding: 0.2rem 0.6rem; font-size: 0.78rem; margin-right: 0.3rem; }
      h4 { margin: 0 0 0.6rem; }
      .send-bar { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; margin: 0.6rem 0 0.9rem; }
      .send-bar .cnt { color: #8b97a8; font-size: 0.82rem; } .send-bar .sp { flex: 1; }
      .lnk { background: transparent; border: 1px solid #243245; color: #cdd8e6; border-radius: 8px; padding: 0.35rem 0.7rem; cursor: pointer; font-size: 0.8rem; }
      .lnk.del { color: #f87171; border-color: #5b2626; } .lnk:disabled { opacity: 0.5; cursor: default; }
      .send-list { display: flex; flex-direction: column; gap: 0.55rem; max-height: 52vh; overflow-y: auto; }
      .scard { display: flex; align-items: flex-start; gap: 0.8rem; background: #0b1220; border: 1px solid #1c2c44; border-radius: 12px; padding: 0.8rem 0.9rem; }
      .scard.on { border-color: #2563eb; box-shadow: 0 0 0 1px #2563eb inset; }
      .scard.warn { border-color: #b45309; }
      .scard > input[type=checkbox] { width: 18px; height: 18px; margin-top: 0.2rem; accent-color: #10b981; }
      .sc-info { flex: 1; min-width: 0; } .sc-info strong { font-size: 0.98rem; }
      .sc-code { color: #93a3b8; font-size: 0.78rem; } .sc-by { color: #8b97a8; font-size: 0.75rem; margin-top: 0.15rem; }
      .sc-warn { color: #fbbf24; font-size: 0.78rem; margin-top: 0.3rem; display: flex; align-items: center; gap: 0.35rem; }
      .sc-qty { display: flex; flex-direction: column; align-items: flex-end; gap: 0.25rem; white-space: nowrap; }
      .sc-qty .lbl { color: #8b97a8; font-size: 0.78rem; } :host ::ng-deep .qq { width: 3.6rem; text-align: center; }
      .sc-sol { color: #8b97a8; font-size: 0.76rem; } .sc-stock { color: #34d399; font-size: 0.76rem; } .sc-stock.bad { color: #f87171; }
      .sc-x { background: transparent; border: 0; color: #8b97a8; cursor: pointer; padding: 0.2rem; } .sc-x:hover { color: #f87171; }
      :host ::ng-deep .dk-dialog .p-dialog-content, :host ::ng-deep .dk-dialog .p-dialog-header, :host ::ng-deep .dk-dialog .p-dialog-footer { background: #0e1622; color: #e6e9ef; }
    `,
  ],
})
export class AlmacenProductosComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  private readonly inventory = inject(InventoryApiService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  readonly products = signal<Product[]>([]);
  readonly categories = signal<{ id: string; name: string }[]>([]);
  readonly requests = signal<Req[]>([]);
  readonly selected = signal<Set<string>>(new Set());
  readonly busy = signal(false);
  private warehouseId: string | null = null;

  search = '';
  sortBy: 'sku' | 'name' = 'sku';
  categoryFilter: string | null = null;
  tipoFilter: string | null = null;
  statusFilter = 'active';
  lowStockOnly = false;
  readonly tipoOptions = ['Producto'];
  readonly statusOptions = [{ label: 'Productos Activos', value: 'active' }, { label: 'Inactivos', value: 'inactive' }, { label: 'Todos', value: 'all' }];

  formVisible = false;
  scanVisible = false; // escáner de cámara para el código de barras
  form: Form = this.emptyForm();
  movVisible = false;
  movType: 'IN' | 'OUT' = 'IN';
  movRef = '';
  movLines: { productId: string; name: string; stock: number; qty: number }[] = []; // Baja (OUT)
  /** Ingreso (IN): lines built with the shared product picker (step = units per package). */
  readonly inLines = signal<ProductPickerLine[]>([]);
  viewVisible = false;
  viewP: Product | null = null;
  enviarVisible = false;

  /** Reception requests still waiting to be sent ('REQUESTED' is the only pending status). */
  readonly pending = computed(() => this.requests().filter((r) => r.status === 'REQUESTED'));
  /** Badge: pending item lines (exactly what the "Enviar Productos" modal lists). */
  readonly pendingCount = computed(() => this.pending().reduce((a, r) => a + r.items.length, 0));
  /** Products offered by the pickers (Ingresar / Transferir): active only. */
  readonly activeProducts = computed(() => this.products().filter((p) => p.status === 'active'));

  readonly categoryOptions = computed(() => {
    const map = new Map<string, string>();
    // Base: todas las categorías reales; complementa con las de los productos por si acaso.
    for (const c of this.categories()) map.set(c.id, c.name);
    for (const p of this.products()) if (p.category) map.set(p.category.id, p.category.name);
    return [...map].map(([value, label]) => ({ label, value })).sort((a, b) => a.label.localeCompare(b.label));
  });

  /** Stock bajo: hay un mínimo definido y la cantidad actual está en o por debajo de él. */
  isLow(p: Product): boolean {
    return p.reorderPoint > 0 && p.stock <= p.reorderPoint;
  }

  // Universo para el buscador (nombre · código · categoría · stock). Busca en TODOS los artículos.
  readonly buscadorItems = computed<BuscadorItem[]>(() =>
    this.products().map((p) => ({ id: p.id, name: p.name, code: p.sku ?? null, category: p.category?.name ?? null, stock: p.stock, data: p })),
  );
  onBuscarSelect(it: BuscadorItem): void { this.search = it.id ? it.name : ''; }

  // Método (no computed) para reaccionar a los filtros con props no-signal.
  filtered(): Product[] {
    const list = this.products().filter((p) => {
      if (!matchesQuery({ name: p.name, code: p.sku ?? null, category: p.category?.name ?? null }, this.search)) return false;
      if (this.categoryFilter && p.categoryId !== this.categoryFilter) return false;
      if (this.statusFilter !== 'all' && p.status !== this.statusFilter) return false;
      if (this.lowStockOnly && !this.isLow(p)) return false;
      return true;
    });
    return [...list].sort((a, b) =>
      this.sortBy === 'sku' ? (a.sku ?? '').localeCompare(b.sku ?? '') : a.name.localeCompare(b.name),
    );
  }

  ngOnInit(): void {
    this.reload();
    this.inventory.warehouses.list({ pageSize: 50 }).subscribe((r) => {
      const ws = r.data ?? [];
      this.warehouses.set(ws);
      this.warehouseId = ws.find((w: Warehouse) => w.type === 'PRODUCTS')?.id ?? ws[0]?.id ?? null;
    });
    // Todas las categorías reales (no solo las que ya usan los productos cargados).
    this.http
      .get<{ data?: { id: string; name: string }[] }>(`${this.api}/inventory-categories`, { params: { pageSize: '200', sortBy: 'name' } })
      .subscribe((r) => this.categories.set(r.data ?? []));
    // No realtime channel (websockets/SSE) exists: refresh the pending badge by polling (cheap:
    // only the pending requests endpoint), plus on tab focus/visibility and after every action.
    this.pollTimer = setInterval(() => { if (!document.hidden) this.loadRequests(); }, PENDING_POLL_MS);
  }

  ngOnDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange(): void { if (!document.hidden) this.loadRequests(true); }

  @HostListener('window:focus')
  onWindowFocus(): void { this.loadRequests(true); }

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private requestsInFlight = false;
  private requestsLoadedAt = 0;

  /**
   * Loads the pending reception requests (status=REQUESTED). `soft` skips the call when one is in
   * flight or just finished (focus + visibilitychange usually fire together).
   */
  private loadRequests(soft = false, after?: () => void): void {
    if (soft && (this.requestsInFlight || Date.now() - this.requestsLoadedAt < 3000)) return;
    this.requestsInFlight = true;
    this.http.get<ApiResponse<Req[]>>(`${this.api}/reception-inventory/requests`, { params: { status: 'REQUESTED' } }).subscribe({
      next: (r) => { this.requests.set(r.data ?? []); this.requestsInFlight = false; this.requestsLoadedAt = Date.now(); after?.(); },
      error: () => { this.requestsInFlight = false; },
    });
  }

  private loadProducts(): void {
    this.inventory.products.list({ pageSize: 500, itemType: 'PRODUCT' }).subscribe((r) => this.products.set(r.data ?? []));
  }

  reload(): void {
    this.loadProducts();
    this.loadRequests();
  }

  private emptyForm(): Form {
    return { name: '', sku: '', barcode: '', imageUrl: '', brand: '', reusable: false, categoryId: null, productType: 'PRODUCTO', initialWarehouseId: null, unit: 'NIU', igvType: 'GRAVADO', igvPercent: 18, taxable: true, active: true, salePrice: null, cost: 0, reorderPoint: 0, receptionReorderPoint: 0, stock: 0 };
  }
  readonly productTypes = PRODUCT_TYPES;
  readonly units = UNITS;
  readonly igvTypes = IGV_TYPES;
  readonly warehouses = signal<Warehouse[]>([]);

  onImage(ev: Event): void {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) { this.toast.add({ severity: 'warn', summary: 'Imagen muy grande', detail: 'Máximo 8 MB.' }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const scale = Math.min(1, 800 / Math.max(img.width, img.height));
        c.width = img.width * scale; c.height = img.height * scale;
        c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
        this.form.imageUrl = c.toDataURL('image/jpeg', 0.7);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  // Selección
  toggle(id: string): void { const s = new Set(this.selected()); if (s.has(id)) s.delete(id); else s.add(id); this.selected.set(s); }
  allSelected(): boolean { const f = this.filtered(); return f.length > 0 && f.every((p) => this.selected().has(p.id)); }
  toggleAll(): void { this.selected.set(this.allSelected() ? new Set() : new Set(this.filtered().map((p) => p.id))); }
  selectAll(): void { this.selected.set(new Set(this.filtered().map((p) => p.id))); }

  // CRUD
  openNew(): void { this.form = this.emptyForm(); this.formVisible = true; }
  openEdit(p: Product): void {
    this.form = {
      id: p.id, name: p.name, sku: p.sku ?? '', barcode: p.barcode ?? '', imageUrl: p.imageUrl ?? '', brand: p.brand ?? '',
      reusable: !!p.reusable, categoryId: p.categoryId ?? null, productType: p.productType ?? 'PRODUCTO', initialWarehouseId: null,
      unit: p.unit ?? 'NIU', igvType: p.igvType ?? 'GRAVADO', igvPercent: p.igvPercent != null ? Number(p.igvPercent) : 18,
      taxable: p.taxable ?? true, active: p.status === 'active',
      salePrice: Number(p.salePrice), cost: p.cost != null ? Number(p.cost) : 0,
      reorderPoint: p.reorderPoint, receptionReorderPoint: p.receptionReorderPoint ?? 0, stock: p.stock,
    };
    this.formVisible = true;
  }
  openView(p: Product): void { this.viewP = p; this.viewVisible = true; }

  save(): void {
    if (!this.form.name || this.form.salePrice == null) { this.toast.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Nombre y precio de venta son obligatorios.' }); return; }
    if (!this.form.categoryId) { this.toast.add({ severity: 'warn', summary: 'Falta categoría', detail: 'Selecciona una categoría.' }); return; }
    this.busy.set(true);
    const dto = {
      name: this.form.name, sku: this.form.sku || undefined, barcode: this.form.barcode || undefined,
      imageUrl: this.form.imageUrl || undefined, brand: this.form.brand || undefined, reusable: this.form.reusable,
      categoryId: this.form.categoryId, productType: this.form.productType, unit: this.form.unit,
      igvType: this.form.igvType, igvPercent: this.form.igvPercent, taxable: this.form.taxable,
      salePrice: this.form.salePrice, cost: this.form.cost ?? 0,
      reorderPoint: this.form.reorderPoint, receptionReorderPoint: this.form.receptionReorderPoint,
      status: (this.form.active ? 'active' : 'inactive') as 'active' | 'inactive',
      stock: this.form.id ? undefined : this.form.stock,
      initialWarehouseId: this.form.initialWarehouseId ?? undefined,
    };
    const req$ = this.form.id ? this.inventory.products.update(this.form.id, dto) : this.inventory.products.create(dto);
    req$.subscribe({
      next: () => { this.busy.set(false); this.formVisible = false; this.toast.add({ severity: 'success', summary: 'Guardado', detail: 'Artículo guardado.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }

  confirmDelete(p: Product): void {
    this.confirm.confirm({
      header: 'Eliminar artículo', message: `¿Eliminar "${p.name}"?`, icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.inventory.products.remove(p.id).subscribe({
        next: () => { this.toast.add({ severity: 'success', summary: 'Eliminado', detail: '' }); this.reload(); },
        error: (e: HttpErrorResponse) => this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo eliminar.' }),
      }),
    });
  }

  // Movimientos (Ingresar / Dar de baja) sobre los seleccionados
  openMov(type: 'IN' | 'OUT'): void {
    this.movType = type;
    this.movRef = '';
    if (type === 'IN') {
      // Ingreso: starts EMPTY (no table selection needed); built with the picker (search/scan).
      this.inLines.set([]);
      this.movVisible = true;
      return;
    }
    // Baja: una fila por producto seleccionado, con su cantidad propia.
    const sel = this.products().filter((p) => this.selected().has(p.id))
      .sort((a, b) => (a.sku ?? '').localeCompare(b.sku ?? '')); // ordenar por código, no alfabético
    this.movLines = sel.map((p) => ({ productId: p.id, name: p.name, stock: p.stock, qty: 1 }));
    if (!this.movLines.length) { this.toast.add({ severity: 'warn', summary: 'Sin selección', detail: 'Selecciona al menos un producto.' }); return; }
    this.movVisible = true;
  }
  removeMovLine(id: string): void { this.movLines = this.movLines.filter((l) => l.productId !== id); }
  applyMov(): void {
    const source: { productId: string; qty: number }[] = this.movType === 'IN' ? this.inLines() : this.movLines;
    const lines = source.filter((l) => l.qty > 0);
    if (!lines.length) return;
    this.busy.set(true);
    const byId = new Map(this.products().map((p) => [p.id, p]));
    let done = 0; const errors: string[] = [];
    const send = (i: number): void => {
      if (i >= lines.length) {
        this.busy.set(false); this.movVisible = false; this.selected.set(new Set());
        if (this.movType === 'IN') this.inLines.set([]);
        this.toast.add({ severity: errors.length ? 'warn' : 'success', summary: this.movType === 'IN' ? 'Ingreso' : 'Baja', detail: `${done} producto(s) ${this.movType === 'IN' ? 'ingresado(s)' : 'dado(s) de baja'}${errors.length ? ` · ${errors.length} con error: ${errors[0]}` : ''}` });
        this.reload(); return;
      }
      const l = lines[i];
      const wh = byId.get(l.productId)?.warehouseId ?? this.warehouseId;
      if (!wh) { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Sin almacén', detail: 'No hay almacén de productos.' }); return; }
      const qty = this.movType === 'IN' ? l.qty : -l.qty;
      this.inventory.adjust({ productId: l.productId, warehouseId: wh, quantity: qty, reference: this.movRef || (this.movType === 'IN' ? 'Ingreso' : 'Baja') }).subscribe({
        next: () => { done++; send(i + 1); },
        error: (e: HttpErrorResponse) => { errors.push(e.error?.error?.message ?? 'error'); send(i + 1); },
      });
    };
    send(0);
  }

  // ── Transferencia masiva (a Recepción / Frigobar) ──
  transferVisible = false;
  transferArea: 'RECEPTION' | 'FRIGOBAR' = 'RECEPTION';
  transferNotes = '';
  /** Lines built with the shared product picker (step 1, capped at the warehouse stock). */
  readonly transferLines = signal<ProductPickerLine[]>([]);

  /** Available stock for a transfer line (current product stock; snapshot if not loaded). */
  private transferStock(l: ProductPickerLine): number {
    const p = this.products().find((x) => x.id === l.productId);
    return Math.max(0, p ? p.stock : (l.stock ?? 0));
  }
  readonly transferOverStock = computed(() => this.transferLines().some((l) => l.qty > this.transferStock(l)));

  private openTransfer(lines: ProductPickerLine[]): void {
    this.transferLines.set(lines);
    this.transferArea = 'RECEPTION';
    this.transferNotes = '';
    this.transferVisible = true;
  }

  /** General "Transferencia" button: opens with an EMPTY list (search/scan to add). */
  goTransfer(): void { this.openTransfer([]); }

  /** Row action: opens preloaded with ONLY that product (qty 1); more can be added. */
  transferOne(p: Product): void {
    if ((p.stock ?? 0) <= 0) { this.toast.add({ severity: 'warn', summary: 'Sin stock', detail: `"${p.name}" no tiene stock disponible para transferir.` }); return; }
    this.openTransfer([{ productId: p.id, name: p.name, sku: p.sku ?? null, qty: 1, stock: p.stock }]);
  }

  applyTransfer(): void {
    const lines = this.transferLines().filter((l) => l.qty > 0);
    if (!lines.length) return;
    const over = lines.find((l) => l.qty > this.transferStock(l));
    if (over) { this.toast.add({ severity: 'warn', summary: 'Stock insuficiente', detail: `"${over.name}": la cantidad (${over.qty}) supera el stock disponible (${this.transferStock(over)}).` }); return; }
    const dest = this.transferArea === 'RECEPTION' ? 'Recepción' : 'Productos Limpieza (Frigobar)';
    const reference = this.transferNotes.trim() || undefined;
    const toArea = this.transferArea;
    this.busy.set(true);
    const ok: ProductPickerLine[] = [];
    const failed: { line: ProductPickerLine; msg: string }[] = [];
    const send = (i: number): void => {
      if (i >= lines.length) { this.finishTransfer(dest, ok, failed); return; }
      const l = lines[i];
      this.inventory.transferArea({ productId: l.productId, quantity: l.qty, toArea, reference }).subscribe({
        next: () => { ok.push(l); send(i + 1); },
        error: (e: HttpErrorResponse) => { failed.push({ line: l, msg: e.error?.error?.message ?? 'No se pudo transferir.' }); send(i + 1); },
      });
    };
    send(0);
  }

  /** Reports the result line by line (never a silent partial): keeps only the failed lines open. */
  private finishTransfer(dest: string, ok: ProductPickerLine[], failed: { line: ProductPickerLine; msg: string }[]): void {
    this.busy.set(false);
    const okTxt = ok.map((l) => `${l.name} ×${l.qty}`).join(', ');
    const failTxt = failed.map((f) => `${f.line.name} ×${f.line.qty}: ${f.msg}`).join(' · ');
    if (!failed.length) {
      this.transferVisible = false; this.selected.set(new Set()); this.transferLines.set([]);
      this.toast.add({ severity: 'success', summary: 'Transferencia realizada', detail: `${ok.length} producto(s) enviados a ${dest}.` });
    } else if (!ok.length) {
      this.toast.add({ severity: 'error', summary: 'No se transfirió ningún producto', detail: failTxt, life: 12000 });
    } else {
      // Partial: the successful lines are already moved; leave only the failed ones to fix/retry.
      const failedIds = new Set(failed.map((f) => f.line.productId));
      this.transferLines.set(this.transferLines().filter((l) => failedIds.has(l.productId)));
      this.toast.add({ severity: 'warn', summary: 'Transferencia parcial', detail: `Transferidos a ${dest}: ${okTxt}. NO transferidos: ${failTxt}`, sticky: true });
    }
    if (ok.length) this.reload();
  }

  private esc(s: string | null | undefined): string {
    return (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * Documento A4 de CONTROL DE INVENTARIO (reposición): lista TODOS los productos ACTIVOS del
   * almacén de ESTA sucursal (el stock ya viene por sucursal), en 3 bloques para entrar en una
   * hoja. Columnas por bloque: Producto | Stock | (en blanco para anotar la compra a mano). Los
   * productos con bajo stock (según su Stock Mínimo) se sombrean en rojo.
   */
  print(): void {
    const rows = this.products()
      .filter((p) => p.status === 'active')
      .slice()
      .sort((a, b) => (a.sku ?? '').localeCompare(b.sku ?? '')); // por código, no alfabético
    if (!rows.length) { this.toast.add({ severity: 'info', summary: 'Sin productos', detail: 'No hay productos activos para imprimir.' }); return; }
    const branch = this.auth.activeBranch()?.name ?? 'RIZZOS';
    const totalUnits = rows.reduce((a, p) => a + (p.stock || 0), 0);
    const COLS = 3;
    const per = Math.ceil(rows.length / COLS) || 1; // reparto por columnas (column-major)
    const chunks: Product[][] = [];
    for (let i = 0; i < rows.length; i += per) chunks.push(rows.slice(i, i + per));
    while (chunks.length < COLS) chunks.push([]);
    const block = (items: Product[]): string => `<table class="rl"><thead><tr><th class="pn">Producto</th><th class="st">Stock</th><th class="buy">Comprar</th></tr></thead><tbody>${
      items.map((p) => `<tr class="${this.isLow(p) ? 'low' : ''}"><td class="pn">${this.esc(p.name)}</td><td class="st">${p.stock}</td><td class="buy"></td></tr>`).join('')
    }</tbody></table>`;
    const body = `
      <style>
        .rl-sum { display:flex; gap:18px; font-size:11px; color:#333; margin:0 0 8px; }
        .rl-sum b { color:#111; }
        .rl-grid { display:grid; grid-template-columns:repeat(${COLS}, 1fr); gap:8px; align-items:start; }
        table.rl { width:100%; border-collapse:collapse; }
        table.rl th, table.rl td { border:1px solid #cfd4da; padding:2px 6px; font-size:10px; line-height:1.3; }
        table.rl th { background:#111827; color:#fff; text-align:left; font-size:9px; text-transform:uppercase; letter-spacing:.3px; }
        table.rl th.st, table.rl td.st { text-align:right; width:38px; }
        table.rl th.buy, table.rl td.buy { width:54px; }
        table.rl tr.low td { background:#fdecec; color:#c0392b; font-weight:700; }
        @page { size:A4; margin:9mm; }
      </style>
      <div class="rl-sum"><span>Total Productos: <b>${rows.length}</b></span><span>Total Unidades: <b>${totalUnits}</b></span><span>Almacén: <b>Productos</b></span></div>
      <div class="rl-grid">${chunks.map(block).join('')}</div>`;
    printPdf(`${branch} · Control de Inventario`, body);
  }

  // Enviar a recepción
  // ── Enviar Productos a Recepción (por ítem, con cantidad ajustable) ──
  sendLines: SendLine[] = [];
  openEnviar(): void {
    const byId = new Map(this.products().map((p) => [p.id, p]));
    this.sendLines = this.pending().flatMap((r) =>
      r.items.map((it) => {
        const p = byId.get(it.productId);
        const stock = p?.stock ?? 0;
        return {
          requestId: r.id, productId: it.productId, name: it.name, code: it.code || p?.sku || '—',
          solicitado: it.quantity, stock, requestedBy: r.requestedBy ?? null, createdAt: r.createdAt,
          enviar: it.quantity, selected: it.quantity <= stock, // insuficiente arranca sin marcar
        } as SendLine;
      }),
    );
    this.enviarVisible = true;
  }
  private selectedSend(): SendLine[] { return this.sendLines.filter((l) => l.selected); }
  sendCount(): number { return this.selectedSend().length; }
  over(l: SendLine): boolean { return l.enviar > l.stock; }
  canSend(): boolean { const s = this.selectedSend(); return s.length > 0 && s.every((l) => l.enviar > 0 && l.enviar <= l.stock); }
  selectAllSend(): void { this.sendLines.forEach((l) => (l.selected = true)); }
  deselectAllSend(): void { this.sendLines.forEach((l) => (l.selected = false)); }

  private deleteLines(lines: SendLine[]): void {
    if (!lines.length) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/reception-inventory/requests/delete-items`, { lines: lines.map((l) => ({ requestId: l.requestId, productId: l.productId })) }).subscribe({
      next: () => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Eliminado', detail: '' }); this.afterSendReload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }
  removeLine(l: SendLine): void { if (confirm(`¿Quitar "${l.name}" de las solicitudes?`)) this.deleteLines([l]); }
  deleteSelected(): void { this.deleteLines(this.selectedSend()); }

  sendSelected(): void {
    const lines = this.selectedSend();
    if (!lines.length) return;
    const bad = lines.find((l) => this.over(l) || l.enviar <= 0);
    if (bad) { this.toast.add({ severity: 'warn', summary: 'Revisa las cantidades', detail: `"${bad.name}": la cantidad a enviar supera el stock disponible.` }); return; }
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/reception-inventory/send-items`, { lines: lines.map((l) => ({ requestId: l.requestId, productId: l.productId, quantity: l.enviar })) }).subscribe({
      next: () => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Enviado a recepción', detail: `${lines.length} producto(s) enviados.` }); this.afterSendReload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }
  /** Recarga productos+solicitudes y reconstruye las líneas; cierra si ya no queda nada. */
  private afterSendReload(): void {
    this.loadProducts();
    this.loadRequests(false, () => this.openEnviarRebuild());
  }
  private openEnviarRebuild(): void {
    const byId = new Map(this.products().map((p) => [p.id, p]));
    this.sendLines = this.pending().flatMap((r) => r.items.map((it) => {
      const p = byId.get(it.productId); const stock = p?.stock ?? 0;
      return { requestId: r.id, productId: it.productId, name: it.name, code: it.code || p?.sku || '—', solicitado: it.quantity, stock, requestedBy: r.requestedBy ?? null, createdAt: r.createdAt, enviar: it.quantity, selected: it.quantity <= stock } as SendLine;
    }));
    if (!this.sendLines.length) this.enviarVisible = false;
  }
}
