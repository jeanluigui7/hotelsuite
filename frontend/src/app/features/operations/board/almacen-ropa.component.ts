import { Component, OnInit, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { BarcodeScannerComponent } from '../../../shared/barcode-scanner/barcode-scanner.component';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type { InventoryCategory } from '../../settings/catalogs/catalog.models';
import { AuthService } from '../../../core/auth/auth.service';
import { printPdf } from '../../../core/utils/export';
import { BuscadorArticuloComponent } from '../../../shared/search/buscador-articulo.component';
import { type BuscadorItem, matchesQuery } from '../../../shared/search/articulo-search';

interface Row {
  linenItemId: string;
  code: string;
  name: string;
  type: string;
  color: string | null;
  size: string | null;
  notes: string | null;
  base: number;
  disponible: number;
  transferido: number;
  enUso: number;
  lavanderia: number;
  enProceso: number;
  recibidas: number | null;
  perdidos: number;
  min: number;
  belowStock: boolean;
  barcode: string | null;
  imageUrl: string | null;
  brand: string | null;
  reusable: boolean;
  categoryId: string | null;
  categoryName: string | null;
  unit: string;
  igvType: string;
  igvPercent: number;
  taxable: boolean;
  salePrice: number;
  cost: number;
  reorderPoint: number;
  receptionReorderPoint: number;
  status: string;
}

interface RegLine {
  linenItemId: string;
  name: string;
  type: string;
  color: string | null;
  systemQty: number;
  requestedQty: number;
  diff: number;
  available: number | null;
  shortage: number;
}
interface Reg {
  id: string;
  floor: string;
  shift: string;
  createdAt: string;
  requestedByName: string | null;
  diffCount: number;
  lines: RegLine[];
  canApprove: boolean;
}

interface RecvRow { linenItemId: string; name: string; type: string; pending: number; move: number; }
interface LossRow { id: string; createdAt: string; linenItemId: string; article: string; type: string; quantity: number; room: string; user: string; reference: string; }

const TYPE_LABEL: Record<string, string> = { TOALLA: 'Toallas', SABANA: 'Sabanas', EDREDON: 'Edredones', AMENITY: 'Amenities' };
const SHIFT_LABEL: Record<string, string> = { MANANA: 'Mañana', TARDE: 'Tarde', NOCHE: 'Noche' };

@Component({
  selector: 'app-almacen-ropa',
  standalone: true,
  imports: [DatePipe, FormsModule, ButtonModule, DialogModule, InputNumberModule, InputTextModule, SelectModule, BarcodeScannerComponent, BuscadorArticuloComponent],
  template: `
    <section class="ar">
      <header class="top"><div><h1>Almacén de Ropa</h1><p class="muted">Gestiona los artículos del almacén de ropa</p></div></header>

      <div class="bar">
        <app-buscador-articulo class="search" [items]="buscadorItems()" [showStock]="true" placeholder="Buscar por nombre o código…" [value]="search" (queryChange)="search = $event" (select)="onBuscarSelect($event)" />
        <button class="pill" [class.on]="sortBy === 'code'" (click)="sortBy = 'code'"><i class="pi pi-sort-numeric-down"></i> Código</button>
        <button class="pill" [class.on]="sortBy === 'name'" (click)="sortBy = 'name'"><i class="pi pi-sort-alpha-down"></i> Nombre</button>
        @for (t of types(); track t) {
          <button class="pill" [class.on]="typeFilter === t" (click)="toggleType(t)"><i class="pi pi-inbox"></i> {{ typeLabel(t) }}</button>
        }
        <span class="sp"></span>
        <button class="op regs" (click)="openRegList()"><i class="pi pi-verified"></i> Regularizaciones @if (regCount() > 0) { <span class="rbadge">{{ regCount() }}</span> }</button>
        <button class="op reponer" (click)="openRecepcionar()"><i class="pi pi-arrow-right-arrow-left"></i> Recepcionar Ropa Limpia</button>
        <button class="op enviar" (click)="goEnviar()"><i class="pi pi-arrow-right-arrow-left"></i> Enviar Ropa Solicitada</button>
        <button class="op nuevo" (click)="openNew()"><i class="pi pi-plus"></i> Nuevo Artículo</button>
      </div>

      <div class="ops">
        <button class="op2 in" [disabled]="selectedIds().size !== 1" (click)="openIngresar()"><i class="pi pi-plus"></i> Ingresar</button>
        <button class="op2 tr" [disabled]="selectedIds().size === 0" (click)="openTransfer()"><i class="pi pi-arrow-right-arrow-left"></i> Transferencia @if (selectedIds().size) { <span class="cnt">{{ selectedIds().size }}</span> }</button>
        @if (isAdmin()) {
          <button class="op2 set" [disabled]="selectedIds().size === 0 || busy()" (click)="setear()" title="Nuevo trazado: consolida todo a Disponible (= Base) y pone el resto de columnas en 0"><i class="pi pi-refresh"></i> Setear @if (selectedIds().size) { <span class="cnt">{{ selectedIds().size }}</span> }</button>
        }
        <span class="sp"></span>
        <button class="op2 ghost" (click)="print()"><i class="pi pi-print"></i> Imprimir</button>
        <button class="op2 ghost" [class.on]="lowOnly" (click)="lowOnly = !lowOnly"><i class="pi pi-exclamation-triangle"></i> Bajo Stock</button>
      </div>

      @if (loading()) { <p class="muted">Cargando…</p> }
      @else {
        <div class="tbl-wrap">
          <table class="tbl">
            <thead><tr>
              <th class="ck"><input type="checkbox" [checked]="allSelected()" (change)="toggleAll()" title="Seleccionar todos" /></th><th>CÓDIGO</th><th>ARTÍCULO</th><th>CATEGORÍA/TIPO</th>
              <th class="n">STOCK BASE</th><th class="n">STOCK DISP.</th><th class="n">TRANSF.</th><th class="n">EN USO</th><th class="n">LAVANDERÍA</th><th class="n">EN PROCESO</th><th class="n">RECIBIDAS</th><th class="n">PERDIDOS</th><th class="c">ACCIONES</th>
            </tr></thead>
            <tbody>
              @for (r of paged(); track r.linenItemId) {
                <tr [class.low]="r.belowStock">
                  <td class="ck"><input type="checkbox" [checked]="isSel(r.linenItemId)" (change)="toggleSel(r.linenItemId)" /></td>
                  <td class="code">{{ r.code }}<br /><small class="muted">NIU</small></td>
                  <td class="art"><span class="ico"><i class="pi pi-inbox"></i></span> {{ r.name }}</td>
                  <td>{{ typeLabel(r.type) }}<br /><small class="muted">Producto</small></td>
                  <td class="n"><b>{{ r.base }}</b><br /><small class="muted">Base inventario</small></td>
                  <td class="n disp" [class.zero]="r.disponible === 0">{{ r.disponible }}</td>
                  <td class="n tf">{{ r.transferido }}</td>
                  <td class="n eu">{{ r.enUso }}</td>
                  <td class="n lav">{{ r.lavanderia }}</td>
                  <td class="n">{{ r.enProceso }}</td>
                  <td class="n muted">{{ r.recibidas ?? '—' }}</td>
                  <td class="n">
                    @if (r.perdidos > 0) { <button class="perd" (click)="openLosses(r)" title="Ver detalle de pérdidas (robos)">{{ r.perdidos }} <i class="pi pi-search"></i></button> }
                    @else { 0 }
                  </td>
                  <td class="c acc">
                    <button class="ic" title="Ingresar" (click)="openIngresar(r.linenItemId)"><i class="pi pi-plus"></i></button>
                    <button class="ic" title="Transferir" (click)="openTransfer(r.linenItemId)"><i class="pi pi-arrow-right-arrow-left"></i></button>
                    <button class="ic" title="Editar" (click)="openEdit(r)"><i class="pi pi-pencil"></i></button>
                    <button class="ic del" title="Desactivar" (click)="remove(r)"><i class="pi pi-trash"></i></button>
                  </td>
                </tr>
              } @empty { <tr><td colspan="13" class="empty">Sin artículos de ropa.</td></tr> }
            </tbody>
          </table>
        </div>
        <div class="pager">
          <span class="pg-info">Mostrando {{ pageStart() }}–{{ pageEnd() }} de {{ filtered().length }}</span>
          <span class="sp"></span>
          <button class="pg" [disabled]="page() === 1" (click)="page.set(page() - 1)"><i class="pi pi-chevron-left"></i></button>
          <span class="pg-cur">{{ page() }} / {{ totalPages() }}</span>
          <button class="pg" [disabled]="page() >= totalPages()" (click)="page.set(page() + 1)"><i class="pi pi-chevron-right"></i></button>
          <select class="pg-size" [(ngModel)]="pageSize" (change)="page.set(1)"><option [ngValue]="9999">Todos</option><option [ngValue]="10">10</option><option [ngValue]="25">25</option><option [ngValue]="50">50</option></select>
        </div>
      }
    </section>

    <!-- Ingreso al central (individual) -->
    <p-dialog [(visible)]="movVisible" [modal]="true" header="Ingresar ropa al central" [style]="{ width: '26rem' }">
      <p class="muted">{{ movRow()?.name }} — disponible central: {{ movRow()?.disponible }}</p>
      <div class="fld"><label>Cantidad</label><p-inputNumber [(ngModel)]="qty" [min]="1" [showButtons]="true" buttonLayout="horizontal" /></div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="movVisible = false" />
        <p-button label="Ingresar" icon="pi pi-check" [loading]="busy()" (onClick)="applyIngresar()" />
      </ng-template>
    </p-dialog>

    <!-- Transferencia masiva: filas = ítems, columnas = pisos -->
    <p-dialog [(visible)]="transferVisible" [modal]="true" header="Transferencia Masiva de Ropa" [style]="{ width: '62rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <p class="muted">Indica cuánta cantidad de cada ítem enviar a cada piso. Un mismo ítem puede ir a varios pisos en una sola operación.</p>
      @if (floors().length === 0) {
        <p class="empty">No hay pisos definidos en las habitaciones de esta sucursal.</p>
      } @else {
        <div class="mtx-wrap">
          <table class="mtx">
            <thead><tr><th class="it">Ítem</th><th class="n">Disp.</th>@for (f of floors(); track f) { <th class="n">{{ f }}</th> }</tr></thead>
            <tbody>
              @for (it of transferItems; track it.linenItemId) {
                <tr>
                  <td class="it">{{ it.name }}</td>
                  <td class="n" [class.over]="rowSum(it.linenItemId) > it.disponible">{{ rowSum(it.linenItemId) }}/{{ it.disponible }}</td>
                  @for (f of floors(); track f) {
                    <td class="n"><p-inputNumber [(ngModel)]="matrix[it.linenItemId][f]" [min]="0" [showButtons]="false" inputStyleClass="cellq" /></td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (anyOver()) { <p class="over-msg"><i class="pi pi-exclamation-triangle"></i> Hay ítems cuya suma supera el disponible en central.</p> }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="transferVisible = false" />
        <p-button label="Confirmar Transferencia" icon="pi pi-check" [loading]="busy()" [disabled]="!transferReady()" (onClick)="applyTransfer()" />
      </ng-template>
    </p-dialog>

    <p-dialog [(visible)]="formVisible" [modal]="true" [header]="form.id ? 'Editar Ítem de Ropa' : 'Crear Ítem de Ropa'" [style]="{ width: '46rem', maxWidth: '96vw' }">
      <p class="pf-sub">Registra una prenda reutilizable para control de lavandería, reposiciones y estado.</p>
      <div class="pf">
        <div class="grid2">
          <div class="fld"><label>Código *</label><input pInputText [(ngModel)]="form.code" placeholder="Ej: TOA-001" /><small>Código único de esta unidad de ropa.</small></div>
          <div class="fld"><label>Código de barras (opcional)</label>
            <div class="bc"><input pInputText [(ngModel)]="form.barcode" placeholder="EAN-13, EAN-8, UPC, etc." /><button class="bc-cam" type="button" (click)="scanVisible = true" title="Escanear"><i class="pi pi-camera"></i></button></div>
            <app-barcode-scanner [(visible)]="scanVisible" (code)="form.barcode = $event" />
            <small>Solo si en el futuro deseas escanearla.</small>
          </div>
        </div>
        <div class="fld"><label>Imagen</label>
          <div class="img-row">
            <div class="img-thumb">@if (form.imageUrl) { <img [src]="form.imageUrl" alt="img" /> } @else { <i class="pi pi-image"></i> }</div>
            <label class="img-btn">Seleccionar archivo<input type="file" accept="image/*" (change)="onImage($event)" hidden /></label>
            <span class="img-name">{{ form.imageUrl ? 'Imagen cargada' : 'Ningún archivo seleccionado' }}</span>
          </div>
        </div>
        <div class="grid2">
          <div class="fld"><label>Nombre *</label><input pInputText [(ngModel)]="form.name" placeholder="Ej: Toalla Azul Margarita" /></div>
          <div class="fld"><label>Categoría *</label>
            <p-select [options]="clothingCats()" optionLabel="name" optionValue="id" [(ngModel)]="form.categoryId" (onChange)="onCategoryChange()" placeholder="Selecciona" styleClass="w" appendTo="body" />
            @if (clothingCats().length === 0) { <small class="req">No hay categorías de Ropa. Créalas en Inventario › Configuración › Categorías (Tipo de ítem = Ropa).</small> }
          </div>
        </div>
        <div class="grid2">
          <div class="fld"><label>Tamaño *</label>
            <p-select [options]="sizesForSelected()" [(ngModel)]="form.size" [disabled]="!form.categoryId" placeholder="Selecciona una categoría primero" styleClass="w" appendTo="body" />
            @if (form.categoryId && sizesForSelected().length === 0) { <small class="req">Esta categoría aún no tiene tamaños configurados. Edítala para agregarlos.</small> }
          </div>
          <div class="fld"><label>¿Es reutilizable?</label><label class="chk2 locked"><input type="checkbox" checked disabled /> <span>Sí · Este ítem siempre será reutilizable.</span></label></div>
        </div>
        <div class="fld"><label>Área inicial *</label>
          <p-select [options]="ropaWarehouses()" optionLabel="name" optionValue="id" [(ngModel)]="form.areaId" placeholder="Almacén de Ropa" styleClass="w" appendTo="body" />
          <small>Almacén de ropa de la sede donde se colocará este ítem.</small>
        </div>
        <div class="grid2">
          <div class="fld"><label>Precio de compra *</label><p-inputNumber [(ngModel)]="form.cost" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /><small>Se usa para calcular la penalidad si el cliente se lleva o daña la prenda.</small></div>
          <div class="fld"><label>Precio de alquiler *</label><p-inputNumber [(ngModel)]="form.salePrice" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /><small>Se cobra cuando la prenda se alquila como adicional al cliente.</small></div>
        </div>
        <div class="fld"><label>Observaciones (opcional)</label><input pInputText [(ngModel)]="form.notes" placeholder="Ej.: Uso exclusivo para habitaciones estándar." /></div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" icon="pi pi-times" [text]="true" (onClick)="formVisible = false" />
        <p-button label="Guardar ítem de ropa" icon="pi pi-save" [loading]="busy()" [disabled]="!formValid()" (onClick)="saveItem()" />
      </ng-template>
    </p-dialog>

    <!-- Regularizaciones pendientes (lista) -->
    <p-dialog [(visible)]="regListVisible" [modal]="true" header="Regularizaciones de inventario · Pendientes" [style]="{ width: '46rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      @if (regLoading()) { <p class="muted">Cargando…</p> }
      @else if (regList().length === 0) { <p class="empty"><i class="pi pi-check-circle"></i> No hay regularizaciones pendientes.</p> }
      @else {
        <div class="rlist">
          @for (r of regList(); track r.id) {
            <button class="rcard" (click)="openRegReview(r)">
              <div class="rc-l">
                <div class="rc-fl"><i class="pi pi-building"></i> {{ r.floor }}</div>
                <div class="rc-meta">{{ shiftLabel(r.shift) }} · {{ r.requestedByName || 'Limpieza' }} · {{ r.createdAt | date: 'dd/MM HH:mm' }}</div>
              </div>
              <div class="rc-r">
                <span class="rc-diffs">{{ r.diffCount }} dif.</span>
                @if (!r.canApprove) { <span class="rc-short"><i class="pi pi-exclamation-triangle"></i> Stock insuf.</span> }
                <i class="pi pi-chevron-right"></i>
              </div>
            </button>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" [text]="true" (onClick)="regListVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Revisión de una regularización (aprobar / rechazar) -->
    <p-dialog [(visible)]="regReviewVisible" [modal]="true" [header]="'Revisar regularización · ' + (regSel()?.floor || '')" [style]="{ width: '52rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      @if (regSel(); as r) {
        <div class="rv-head">
          <span><i class="pi pi-user"></i> {{ r.requestedByName || 'Limpieza' }}</span>
          <span><i class="pi pi-clock"></i> {{ shiftLabel(r.shift) }} · {{ r.createdAt | date: 'dd/MM/yyyy HH:mm' }}</span>
        </div>
        <div class="rv-wrap">
          <table class="rv">
            <thead><tr><th class="it">Artículo</th><th class="n">Sistema</th><th class="n">Solicitado</th><th class="n">Diferencia</th><th class="n">Disp. central</th><th>Estado</th></tr></thead>
            <tbody>
              @for (l of r.lines; track l.linenItemId) {
                <tr [class.zero]="l.diff === 0">
                  <td class="it">{{ l.name }}<small class="muted"> · {{ typeLabel(l.type) }}</small></td>
                  <td class="n">{{ l.systemQty }}</td>
                  <td class="n"><b>{{ l.requestedQty }}</b></td>
                  <td class="n" [class.pos]="l.diff > 0" [class.neg]="l.diff < 0">{{ l.diff > 0 ? '+' : '' }}{{ l.diff }}</td>
                  <td class="n muted">{{ l.diff > 0 ? l.available : '—' }}</td>
                  <td>
                    @if (l.diff > 0 && l.shortage > 0) { <span class="badinsuf"><i class="pi pi-times-circle"></i> Faltan {{ l.shortage }}</span> }
                    @else if (l.diff > 0) { <span class="badok"><i class="pi pi-arrow-down"></i> Descuenta central</span> }
                    @else if (l.diff < 0) { <span class="badmerma"><i class="pi pi-minus-circle"></i> Merma (baja REM)</span> }
                    @else { <span class="muted">Sin cambio</span> }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (!r.canApprove) {
          <p class="rv-lock"><i class="pi pi-exclamation-triangle"></i> No se puede aprobar: el Almacén General no tiene stock suficiente para las diferencias positivas. Reponga el central o rechace la solicitud.</p>
        } @else {
          <p class="rv-note-txt"><i class="pi pi-info-circle"></i> Al aprobar: las diferencias positivas se descuentan del Almacén General y suben el REM del piso; las negativas bajan el REM (merma). La fila SUM no se modifica.</p>
        }
        <div class="fld"><label>Motivo (si rechazas, opcional)</label><input pInputText [(ngModel)]="regNote" placeholder="Ej.: conteo incorrecto; volver a verificar." /></div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="regReviewVisible = false" />
        <p-button label="Rechazar" icon="pi pi-times-circle" severity="danger" [outlined]="true" [loading]="busy()" (onClick)="rejectReg()" />
        <p-button label="Aprobar" icon="pi pi-check-circle" severity="success" [loading]="busy()" [disabled]="!regSel()?.canApprove" (onClick)="approveReg()" />
      </ng-template>
    </p-dialog>

    <!-- Recepcionar ropa limpia: baja Lavandería y sube Disponible (no altera el Base). Parcial. -->
    <p-dialog [(visible)]="recvVisible" [modal]="true" header="Recepcionar Ropa Limpia" [style]="{ width: '40rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <p class="muted">Confirma la ropa que vuelve físicamente de lavandería al almacén central. Sube el <b>Disponible</b> y baja la <b>Lavandería</b>; el <b>Stock Base</b> no cambia. Puedes recibir parcialmente.</p>
      @if (recvLoading()) { <p class="muted">Cargando…</p> }
      @else if (recvRows().length === 0) { <p class="empty"><i class="pi pi-check-circle"></i> No hay ropa pendiente en lavandería.</p> }
      @else {
        <div class="recv-wrap">
          <table class="recv">
            <thead><tr><th class="it">Artículo</th><th>Tipo</th><th class="n">En lavandería</th><th class="n">Recibir</th></tr></thead>
            <tbody>
              @for (r of recvRows(); track r.linenItemId) {
                <tr>
                  <td class="it">{{ r.name }}</td>
                  <td class="muted">{{ typeLabel(r.type) }}</td>
                  <td class="n"><b>{{ r.pending }}</b></td>
                  <td class="n"><p-inputNumber [(ngModel)]="r.move" [min]="0" [max]="r.pending" [showButtons]="true" buttonLayout="horizontal" inputStyleClass="cellq" /></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="recvVisible = false" />
        <p-button label="Recepcionar" icon="pi pi-check" [loading]="busy()" [disabled]="!recvReady()" (onClick)="doReceive()" />
      </ng-template>
    </p-dialog>

    <!-- Detalle de Perdidos (robos): histórico, no stock vigente -->
    <p-dialog [(visible)]="lossVisible" [modal]="true" [header]="'Perdidos (robos)' + (lossItemName ? ' · ' + lossItemName : '')" [style]="{ width: '56rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <p class="muted">Registro histórico de prendas robadas. Ya fueron descontadas del Stock Base; esta columna no suma al inventario vigente.</p>
      @if (lossLoading()) { <p class="muted">Cargando…</p> }
      @else if (lossRows().length === 0) { <p class="empty">Sin pérdidas registradas.</p> }
      @else {
        <div class="recv-wrap">
          <table class="recv">
            <thead><tr><th>Fecha/Hora</th><th class="it">Artículo</th><th>Habitación</th><th>Reportado por</th><th class="n">Cant.</th><th>Referencia</th></tr></thead>
            <tbody>
              @for (l of lossRows(); track l.id) {
                <tr>
                  <td>{{ l.createdAt | date: 'dd/MM/yy HH:mm' }}</td>
                  <td class="it"><b>{{ l.article }}</b><small class="muted"> · {{ typeLabel(l.type) }}</small></td>
                  <td>{{ l.room }}</td>
                  <td>{{ l.user }}</td>
                  <td class="n lost">{{ l.quantity }}</td>
                  <td class="muted">{{ l.reference || '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" [text]="true" (onClick)="lossVisible = false" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .ar { padding: 1.4rem; }
      h1 { margin: 0; font-size: 1.5rem; } .muted { color: #8aa0bd; } .empty { text-align: center; padding: 2rem; color: #8aa0bd; }
      .bar, .ops { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin: 0.9rem 0; }
      .search { flex: 1 1 260px; min-width: 200px; }
      .search input { background: transparent; border: 0; color: #e2e8f0; outline: none; }
      .pill { display: inline-flex; align-items: center; gap: 0.4rem; background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 8px; padding: 0.45rem 0.8rem; font-size: 0.8rem; font-weight: 600; cursor: pointer; }
      .pill.on { background: #10b981; color: #04130d; border-color: #10b981; }
      .sp { flex: 1; }
      .op { display: inline-flex; align-items: center; gap: 0.4rem; border: 0; border-radius: 8px; padding: 0.5rem 0.9rem; font-weight: 700; font-size: 0.8rem; cursor: pointer; color: #fff; }
      .op.reponer { background: #3b82f6; } .op.enviar { background: #22c55e; color: #04130d; } .op.nuevo { background: #10b981; color: #04130d; }
      .acc .ic.del:hover { color: #f87171; }
      .chk { display: flex; align-items: center; gap: 0.5rem; margin-top: 0.7rem; cursor: pointer; font-size: 0.85rem; }
      :host ::ng-deep .w { width: 100%; }
      .pager { display: flex; align-items: center; gap: 0.6rem; margin-top: 0.8rem; color: #8aa0bd; font-size: 0.82rem; }
      .pg { background: #13243a; border: 1px solid #274468; color: #cbd5e1; border-radius: 8px; padding: 0.35rem 0.6rem; cursor: pointer; } .pg:disabled { opacity: 0.4; cursor: not-allowed; }
      .pg-cur { font-weight: 700; color: #e2e8f0; }
      .pg-size { background: #0e1626; border: 1px solid #26364f; border-radius: 8px; color: #e2e8f0; padding: 0.3rem; }
      .op2 { display: inline-flex; align-items: center; gap: 0.4rem; border: 1px solid #274468; border-radius: 8px; padding: 0.5rem 0.9rem; font-weight: 700; font-size: 0.8rem; cursor: pointer; background: transparent; color: #cbd5e1; }
      .op2.in { background: #22c55e; color: #04130d; border: 0; } .op2.tr { background: #6366f1; color: #fff; border: 0; } .op2.set { background: #0e1626; border: 1px solid #b45309; color: #fbbf24; } .op2.set:hover:not(:disabled) { background: #78350f; } .op2:disabled { opacity: 0.5; cursor: not-allowed; }
      .op2.ghost.on { background: #78350f; color: #fbbf24; }
      .tbl-wrap { max-height: 68vh; overflow: auto; border: 1px solid #1c2c44; border-radius: 12px; }
      .tbl { width: 100%; border-collapse: collapse; }
      .tbl th, .tbl td { padding: 0.6rem 0.7rem; border-bottom: 1px solid #16233a; text-align: left; font-size: 0.82rem; white-space: nowrap; vertical-align: middle; }
      .tbl th { color: #8aa0bd; font-weight: 600; font-size: 0.7rem; background: #101a2c; position: sticky; top: 0; z-index: 2; }
      .tbl .n { text-align: right; } .tbl .c { text-align: center; }
      .tbl tr.low { background: rgba(248,113,113,0.06); }
      .code { font-weight: 700; color: #cbd5e1; } .code small, .art small, td small { font-weight: 400; }
      .art { display: flex; align-items: center; gap: 0.5rem; font-weight: 600; } .art .ico { background: #16233a; padding: 0.3rem; border-radius: 6px; color: #8aa0bd; }
      .disp { color: #fbbf24; font-weight: 800; } .disp.zero { color: #f87171; }
      .tf { color: #93c5fd; font-weight: 700; } .eu { color: #a78bfa; font-weight: 700; } .lav { color: #c084fc; font-weight: 700; }
      .perd { background: transparent; border: 0; color: #f87171; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.1rem 0.35rem; border-radius: 6px; } .perd:hover { background: rgba(248,113,113,0.14); } .perd .pi { font-size: 0.72rem; }
      .recv-wrap { overflow-x: auto; border: 1px solid #1c2c44; border-radius: 10px; margin-top: 0.6rem; }
      .recv { border-collapse: collapse; width: 100%; }
      .recv th, .recv td { padding: 0.55rem 0.7rem; border-bottom: 1px solid #16233a; font-size: 0.82rem; white-space: nowrap; }
      .recv th { color: #8aa0bd; font-weight: 600; font-size: 0.72rem; background: #101a2c; text-align: right; } .recv th.it { text-align: left; }
      .recv .n { text-align: right; } .recv td.it { font-weight: 600; } .recv td.lost { color: #f87171; font-weight: 800; }
      .acc .ic { background: transparent; border: 0; color: #8aa0bd; cursor: pointer; padding: 0.2rem 0.35rem; } .acc .ic:hover { color: #34d399; }
      .fld { display: flex; flex-direction: column; gap: 0.35rem; margin-top: 0.6rem; } .fld label { font-size: 0.8rem; color: #8aa0bd; }
      .fld input { width: 100%; }
      .cnt { background: #04130d; color: #34d399; border-radius: 999px; font-size: 0.7rem; font-weight: 800; padding: 0.05rem 0.4rem; margin-left: 0.2rem; }
      .mtx-wrap { overflow-x: auto; border: 1px solid #1c2c44; border-radius: 10px; margin-top: 0.6rem; }
      .mtx { border-collapse: collapse; width: 100%; }
      .mtx th, .mtx td { padding: 0.5rem 0.6rem; border-bottom: 1px solid #16233a; font-size: 0.82rem; white-space: nowrap; }
      .mtx th { color: #8aa0bd; font-weight: 600; font-size: 0.72rem; background: #101a2c; text-align: right; }
      .mtx th.it { text-align: left; } .mtx td.it { font-weight: 600; }
      .mtx .n { text-align: right; } .mtx td.n.over { color: #f87171; font-weight: 800; }
      :host ::ng-deep .cellq { width: 4.2rem; text-align: center; }
      .over-msg { color: #f87171; font-size: 0.82rem; margin-top: 0.5rem; display: flex; align-items: center; gap: 0.4rem; }
      :host ::ng-deep .dk-dialog .p-dialog-content, :host ::ng-deep .dk-dialog .p-dialog-header, :host ::ng-deep .dk-dialog .p-dialog-footer { background: #0e1622; color: #e6e9ef; }

      /* Regularizaciones */
      .op.regs { background: #0e1626; border: 1px solid #2f6f4a; color: #7ee2a0; position: relative; }
      .op.regs:hover { background: #12253a; }
      .rbadge { background: #f00018; color: #fff; border-radius: 999px; font-size: 0.7rem; font-weight: 800; padding: 0.05rem 0.45rem; margin-left: 0.15rem; }
      .rlist { display: flex; flex-direction: column; gap: 0.5rem; }
      .rcard { display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; background: #0f1a2b; border: 1px solid #223751; border-radius: 12px; padding: 0.7rem 0.9rem; cursor: pointer; text-align: left; color: #e2e8f0; } .rcard:hover { background: #13243a; border-color: #2f6f4a; }
      .rc-fl { font-weight: 800; display: flex; align-items: center; gap: 0.4rem; } .rc-fl .pi { color: #7ee2a0; }
      .rc-meta { color: #8aa0bd; font-size: 0.76rem; margin-top: 0.15rem; }
      .rc-r { display: flex; align-items: center; gap: 0.6rem; }
      .rc-diffs { background: rgba(0,168,59,0.16); color: #7ee2a0; border-radius: 999px; font-size: 0.72rem; font-weight: 800; padding: 0.1rem 0.55rem; }
      .rc-short { color: #fbbf24; font-size: 0.72rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.25rem; }
      .empty .pi { color: #34d399; margin-right: 0.3rem; }

      .rv-head { display: flex; gap: 1.2rem; flex-wrap: wrap; color: #cbd5e1; font-size: 0.82rem; margin-bottom: 0.6rem; } .rv-head .pi { color: #8aa0bd; margin-right: 0.3rem; }
      .rv-wrap { overflow-x: auto; border: 1px solid #1c2c44; border-radius: 10px; }
      .rv { border-collapse: collapse; width: 100%; }
      .rv th, .rv td { padding: 0.55rem 0.7rem; border-bottom: 1px solid #16233a; font-size: 0.82rem; white-space: nowrap; }
      .rv th { color: #8aa0bd; font-weight: 600; font-size: 0.72rem; background: #101a2c; text-align: right; } .rv th.it { text-align: left; }
      .rv .n { text-align: right; } .rv td.it { font-weight: 600; }
      .rv tr.zero { opacity: 0.5; }
      .rv td.pos { color: #34d399; font-weight: 800; } .rv td.neg { color: #f87171; font-weight: 800; }
      .badinsuf { color: #fca5a5; background: rgba(240,0,24,0.16); border-radius: 999px; font-size: 0.72rem; font-weight: 800; padding: 0.1rem 0.5rem; display: inline-flex; align-items: center; gap: 0.25rem; }
      .badok { color: #7ee2a0; background: rgba(0,168,59,0.16); border-radius: 999px; font-size: 0.72rem; font-weight: 700; padding: 0.1rem 0.5rem; display: inline-flex; align-items: center; gap: 0.25rem; }
      .badmerma { color: #fbbf24; background: rgba(217,119,6,0.16); border-radius: 999px; font-size: 0.72rem; font-weight: 700; padding: 0.1rem 0.5rem; display: inline-flex; align-items: center; gap: 0.25rem; }
      .rv-lock { display: flex; align-items: flex-start; gap: 0.45rem; background: rgba(240,0,24,0.1); border: 1px solid rgba(240,0,24,0.35); border-radius: 10px; padding: 0.6rem 0.8rem; color: #f0c9c9; font-size: 0.8rem; margin: 0.7rem 0 0; } .rv-lock .pi { margin-top: 0.1rem; color: #f87171; }
      .rv-note-txt { display: flex; align-items: flex-start; gap: 0.45rem; background: rgba(0,168,59,0.1); border: 1px solid rgba(0,168,59,0.32); border-radius: 10px; padding: 0.6rem 0.8rem; color: #b7e6c6; font-size: 0.8rem; margin: 0.7rem 0 0; } .rv-note-txt .pi { margin-top: 0.1rem; color: #34d399; }
    `,
  ],
})
export class AlmacenRopaComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(MessageService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly api = environment.apiUrl;

  /** Seteo = ajuste directo del inventario: solo nivel administrativo (Gerente / SuperAdmin). */
  isAdmin(): boolean { return (this.auth.user()?.isSuperAdmin ?? false) || this.auth.can('settings', 'edit'); }

  readonly rows = signal<Row[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly selectedIds = signal<Set<string>>(new Set());
  readonly floors = signal<string[]>([]);

  // ── Regularizaciones de inventario (aprobación admin) ──
  readonly regCount = signal(0);
  readonly regList = signal<Reg[]>([]);
  readonly regLoading = signal(false);
  readonly regSel = signal<Reg | null>(null);
  regListVisible = false;
  regReviewVisible = false;
  regNote = '';

  search = '';
  sortBy: 'code' | 'name' = 'code';
  typeFilter: string | null = null;
  lowOnly = false;

  // Ingreso individual al central
  movVisible = false;
  movItemId: string | null = null;
  qty: number | null = 1;

  // Transferencia masiva (ítems × pisos)
  transferVisible = false;
  transferItems: { linenItemId: string; name: string; disponible: number }[] = [];
  matrix: Record<string, Record<string, number | null>> = {};

  formVisible = false;
  scanVisible = false; // escáner de cámara para el código de barras
  form: {
    id?: string; code: string; barcode: string; imageUrl: string; name: string;
    categoryId: string | null; size: string | null; cost: number; salePrice: number; notes: string; areaId: string | null;
  } = this.emptyForm();
  /** Categorías tipo Ropa (con sus tamaños) y almacenes de ropa (para "Área inicial"). */
  readonly clothingCats = signal<InventoryCategory[]>([]);
  readonly ropaWarehouses = signal<{ id: string; name: string }[]>([]);
  private emptyForm() {
    return { code: '', barcode: '', imageUrl: '', name: '', categoryId: null as string | null, size: null as string | null, cost: 0, salePrice: 0, notes: '', areaId: null as string | null };
  }
  /** Tamaños disponibles = los de la categoría (Ropa) elegida. */
  sizesForSelected(): string[] { return this.clothingCats().find((c) => c.id === this.form.categoryId)?.sizes ?? []; }
  onCategoryChange(): void { this.form.size = null; }
  formValid(): boolean { return !!this.form.code?.trim() && !!this.form.name?.trim() && !!this.form.categoryId && !!this.form.size && !!this.form.areaId; }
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

  ngOnInit(): void {
    this.reload();
    this.loadRegCount();
    // Solo categorías tipo Ropa (con sus tamaños) para el formulario de ítem de ropa.
    this.http.get<ApiResponse<InventoryCategory[]>>(`${this.api}/inventory-categories`, { params: { pageSize: '200', sortBy: 'name' } })
      .subscribe((r) => this.clothingCats.set((r.data ?? []).filter((c) => c.type === 'CLOTHING' && c.status === 'active')));
    // Almacenes de ropa (CLOTHING) para "Área inicial".
    this.http.get<ApiResponse<{ id: string; name: string; type: string }[]>>(`${this.api}/warehouses`, { params: { pageSize: '100', sortBy: 'name' } })
      .subscribe((r) => this.ropaWarehouses.set((r.data ?? []).filter((w) => w.type === 'CLOTHING').map((w) => ({ id: w.id, name: w.name }))));
    // Destinos = subalmacenes configurados del almacén ROPA - LIMPIEZA (pisos o torres según la sede).
    this.http.get<ApiResponse<{ subWarehouses: { id: string; name: string }[] }>>(`${this.api}/subwarehouses/linen-area`)
      .subscribe({ next: (r) => this.floors.set((r.data?.subWarehouses ?? []).map((s) => s.name)), error: () => {} });
  }

  typeLabel(t: string): string { return TYPE_LABEL[t] ?? t; }
  shiftLabel(s: string): string { return SHIFT_LABEL[s] ?? s; }

  // ── Regularizaciones de inventario ──
  loadRegCount(): void {
    this.http.get<ApiResponse<{ count: number }>>(`${this.api}/admin/linen/regularizations/pending-count`)
      .subscribe({ next: (r) => this.regCount.set(r.data?.count ?? 0), error: () => {} });
  }
  openRegList(): void {
    this.regListVisible = true;
    this.regLoading.set(true);
    this.http.get<ApiResponse<Reg[]>>(`${this.api}/admin/linen/regularizations`).subscribe({
      next: (r) => { this.regList.set(r.data ?? []); this.regCount.set((r.data ?? []).length); this.regLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.regLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar.' }); },
    });
  }
  openRegReview(r: Reg): void { this.regSel.set(r); this.regNote = ''; this.regReviewVisible = true; }
  approveReg(): void {
    const r = this.regSel();
    if (!r || !r.canApprove) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/regularizations/${r.id}/approve`, {}).subscribe({
      next: () => { this.busy.set(false); this.regReviewVisible = false; this.toast.add({ severity: 'success', summary: 'Aprobada', detail: `Regularización de ${r.floor} aplicada.` }); this.afterReview(r.id); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo aprobar.' }); this.openRegList(); },
    });
  }
  rejectReg(): void {
    const r = this.regSel();
    if (!r) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/regularizations/${r.id}/reject`, { note: this.regNote?.trim() || undefined }).subscribe({
      next: () => { this.busy.set(false); this.regReviewVisible = false; this.toast.add({ severity: 'info', summary: 'Rechazada', detail: `Regularización de ${r.floor} rechazada.` }); this.afterReview(r.id); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo rechazar.' }); },
    });
  }
  /** Tras aprobar/rechazar: quita la solicitud de la lista, refresca contador y stock del almacén. */
  private afterReview(id: string): void {
    this.regList.set(this.regList().filter((x) => x.id !== id));
    this.regCount.set(this.regList().length);
    this.reload();
  }

  // ── Selección múltiple ──
  isSel(id: string): boolean { return this.selectedIds().has(id); }
  toggleSel(id: string): void { const s = new Set(this.selectedIds()); s.has(id) ? s.delete(id) : s.add(id); this.selectedIds.set(s); }
  allSelected(): boolean { const f = this.filtered(); return f.length > 0 && f.every((r) => this.selectedIds().has(r.linenItemId)); }
  toggleAll(): void {
    const f = this.filtered();
    this.selectedIds.set(this.allSelected() ? new Set() : new Set(f.map((r) => r.linenItemId)));
  }

  toggleType(t: string): void { this.typeFilter = this.typeFilter === t ? null : t; }

  /** Tipos reales presentes (los ítems guardan como `type` el nombre de su categoría). */
  types(): string[] {
    return [...new Set(this.rows().map((r) => r.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  }

  buscadorItems(): BuscadorItem[] {
    return this.rows().map((r) => ({ id: r.linenItemId, name: r.name, code: r.code, category: this.typeLabel(r.type), stock: r.disponible, data: r }));
  }
  onBuscarSelect(it: BuscadorItem): void { this.search = it.id ? it.name : ''; this.page.set(1); }

  filtered(): Row[] {
    return this.rows()
      .filter((r) => !this.typeFilter || r.type === this.typeFilter)
      .filter((r) => !this.lowOnly || r.belowStock)
      .filter((r) => matchesQuery({ name: r.name, code: r.code, category: this.typeLabel(r.type) }, this.search))
      .sort((a, b) => (this.sortBy === 'name' ? a.name.localeCompare(b.name) : a.code.localeCompare(b.code)));
  }

  // ── Paginación ──
  readonly page = signal(1);
  pageSize = 9999; // por defecto: todos (se navega con scroll)
  totalPages(): number { return Math.max(1, Math.ceil(this.filtered().length / this.pageSize)); }
  paged(): Row[] {
    const p = Math.min(this.page(), this.totalPages());
    if (p !== this.page()) queueMicrotask(() => this.page.set(p));
    const start = (p - 1) * this.pageSize;
    return this.filtered().slice(start, start + this.pageSize);
  }
  pageStart(): number { return this.filtered().length === 0 ? 0 : (Math.min(this.page(), this.totalPages()) - 1) * this.pageSize + 1; }
  pageEnd(): number { return Math.min(this.filtered().length, Math.min(this.page(), this.totalPages()) * this.pageSize); }

  reload(): void {
    this.loading.set(true);
    this.http.get<ApiResponse<Row[]>>(`${this.api}/admin/linen/warehouse`).subscribe({
      next: (r) => { this.rows.set(r.data ?? []); this.loading.set(false); },
      error: () => { this.loading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el almacén de ropa.' }); },
    });
  }

  // ── Ingreso individual al central ──
  movRow(): Row | undefined { return this.rows().find((r) => r.linenItemId === this.movItemId); }
  openIngresar(id?: string): void {
    const target = id ?? [...this.selectedIds()][0];
    if (!target) return;
    this.movItemId = target; this.qty = 1; this.movVisible = true;
  }
  applyIngresar(): void {
    const id = this.movItemId;
    if (!id || !this.qty || this.qty <= 0) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/replenish`, { linenItemId: id, quantity: this.qty }).subscribe({
      next: () => { this.busy.set(false); this.movVisible = false; this.toast.add({ severity: 'success', summary: 'Listo', detail: 'Ropa ingresada.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo completar.' }); },
    });
  }

  // ── Transferencia masiva (matriz ítems × pisos) ──
  openTransfer(id?: string): void {
    const ids = id ? [id] : [...this.selectedIds()];
    if (!ids.length) return;
    const byId = new Map(this.rows().map((r) => [r.linenItemId, r]));
    this.transferItems = ids.map((i) => byId.get(i)).filter((r): r is Row => !!r).map((r) => ({ linenItemId: r.linenItemId, name: r.name, disponible: r.disponible }));
    // Inicializa la matriz (cada ítem × cada piso en null).
    this.matrix = {};
    for (const it of this.transferItems) { this.matrix[it.linenItemId] = {}; for (const f of this.floors()) this.matrix[it.linenItemId][f] = null; }
    this.transferVisible = true;
  }
  rowSum(id: string): number { const m = this.matrix[id] ?? {}; return Object.values(m).reduce((a: number, v) => a + (Number(v) || 0), 0); }
  anyOver(): boolean { return this.transferItems.some((it) => this.rowSum(it.linenItemId) > it.disponible); }
  transferReady(): boolean { return !this.anyOver() && this.transferItems.some((it) => this.rowSum(it.linenItemId) > 0); }
  applyTransfer(): void {
    if (!this.transferReady()) return;
    const rows: { linenItemId: string; toFloor: string; quantity: number }[] = [];
    for (const it of this.transferItems) {
      for (const f of this.floors()) {
        const q = Number(this.matrix[it.linenItemId]?.[f]) || 0;
        if (q > 0) rows.push({ linenItemId: it.linenItemId, toFloor: f, quantity: q });
      }
    }
    if (!rows.length) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/transfer-bulk`, { rows }).subscribe({
      next: () => {
        this.busy.set(false); this.transferVisible = false; this.selectedIds.set(new Set());
        this.toast.add({ severity: 'success', summary: 'Transferencia', detail: `${rows.length} envío(s) realizados.` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo transferir.' }); },
    });
  }

  openNew(): void { this.form = this.emptyForm(); this.form.areaId = this.ropaWarehouses()[0]?.id ?? null; this.formVisible = true; }
  openEdit(r: Row): void {
    this.form = {
      id: r.linenItemId, code: r.code ?? '', barcode: r.barcode ?? '', imageUrl: r.imageUrl ?? '', name: r.name,
      categoryId: r.categoryId ?? null, size: r.size ?? null, cost: r.cost ?? 0, salePrice: r.salePrice ?? 0,
      notes: r.notes ?? '', areaId: this.ropaWarehouses()[0]?.id ?? null,
    };
    this.formVisible = true;
  }
  saveItem(): void {
    if (!this.formValid()) { this.toast.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Completa Código, Nombre, Categoría, Tamaño y Área inicial.' }); return; }
    this.busy.set(true);
    // La ropa es siempre reutilizable; el tipo de prenda lo define la Categoría (backend).
    const body = {
      name: this.form.name.trim(),
      code: this.form.code || undefined, barcode: this.form.barcode || undefined, imageUrl: this.form.imageUrl || undefined,
      categoryId: this.form.categoryId, size: this.form.size, reusable: true,
      salePrice: this.form.salePrice, cost: this.form.cost, notes: this.form.notes || undefined,
    };
    const req$ = this.form.id
      ? this.http.put<ApiResponse<unknown>>(`${this.api}/admin/linen/items/${this.form.id}`, body)
      : this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/items`, body);
    req$.subscribe({
      next: () => { this.busy.set(false); this.formVisible = false; this.toast.add({ severity: 'success', summary: 'Guardado', detail: 'Ítem de ropa guardado.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }
  remove(r: Row): void {
    if (!confirm(`¿Desactivar "${r.name}"? Dejará de aparecer en el almacén.`)) return;
    this.http.delete<ApiResponse<unknown>>(`${this.api}/admin/linen/items/${r.linenItemId}`).subscribe({
      next: () => { this.toast.add({ severity: 'success', summary: 'Desactivado', detail: '' }); this.reload(); },
      error: (e: HttpErrorResponse) => this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo desactivar.' }),
    });
  }

  goEnviar(): void { void this.router.navigateByUrl('/operations/transferencia-ropa'); }

  // ── Setear (nuevo trazado): Disponible = Base, el resto de columnas a 0 ──
  setear(): void {
    const ids = [...this.selectedIds()];
    if (!ids.length) return;
    const names = this.rows().filter((r) => ids.includes(r.linenItemId)).map((r) => r.name);
    const label = names.length <= 3 ? names.join(', ') : `${names.length} prendas`;
    if (!confirm(`¿Setear ${label}?\n\nIniciará un NUEVO TRAZADO: el Stock Disponible pasará a igualar el Stock Base y las columnas Transferidas, En uso, Lavandería y Perdidos se pondrán en 0. El Stock Base NO cambia y no se borra el historial del Kardex.`)) return;
    this.busy.set(true);
    this.http.post<ApiResponse<{ count: number }>>(`${this.api}/admin/linen/setear`, { linenItemIds: ids }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.selectedIds.set(new Set());
        this.toast.add({ severity: 'success', summary: 'Seteo aplicado', detail: `${r.data?.count ?? ids.length} prenda(s) reiniciadas a nuevo trazado.` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo setear.' }); },
    });
  }

  // ── Recepcionar ropa limpia (Lavandería → Disponible, parcial, sin alterar Base) ──
  recvVisible = false;
  readonly recvLoading = signal(false);
  readonly recvRows = signal<RecvRow[]>([]);
  openRecepcionar(): void {
    this.recvVisible = true;
    this.recvLoading.set(true);
    this.http.get<ApiResponse<Omit<RecvRow, 'move'>[]>>(`${this.api}/admin/linen/laundry-pending`).subscribe({
      next: (r) => { this.recvRows.set((r.data ?? []).map((x) => ({ ...x, move: x.pending }))); this.recvLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.recvLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar.' }); },
    });
  }
  recvReady(): boolean { return this.recvRows().some((r) => (Number(r.move) || 0) > 0); }
  doReceive(): void {
    const rows = this.recvRows().filter((r) => (Number(r.move) || 0) > 0);
    if (!rows.length) return;
    this.busy.set(true);
    const run = (i: number): void => {
      if (i >= rows.length) {
        this.busy.set(false); this.recvVisible = false;
        this.toast.add({ severity: 'success', summary: 'Recepción registrada', detail: `${rows.length} artículo(s) recibidos al almacén.` });
        this.reload();
        return;
      }
      const r = rows[i];
      this.http.post<ApiResponse<unknown>>(`${this.api}/admin/linen/receive-clean`, { linenItemId: r.linenItemId, quantity: Math.min(Number(r.move) || 0, r.pending) }).subscribe({
        next: () => run(i + 1),
        error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo recibir.' }); },
      });
    };
    run(0);
  }

  // ── Detalle de Perdidos (robos) ──
  lossVisible = false;
  lossItemName = '';
  readonly lossLoading = signal(false);
  readonly lossRows = signal<LossRow[]>([]);
  openLosses(r?: Row): void {
    this.lossItemName = r?.name ?? '';
    this.lossVisible = true;
    this.lossLoading.set(true);
    const params = r ? { params: { linenItemId: r.linenItemId } } : {};
    this.http.get<ApiResponse<LossRow[]>>(`${this.api}/admin/linen/losses`, params).subscribe({
      next: (res) => { this.lossRows.set(res.data ?? []); this.lossLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.lossLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar.' }); },
    });
  }

  print(): void {
    const body = `<table><thead><tr><th>Código</th><th>Artículo</th><th>Tipo</th><th class="num">Base</th><th class="num">Disp</th><th class="num">Transf</th><th class="num">En uso</th><th class="num">Lavand.</th></tr></thead><tbody>${
      this.filtered().map((r) => `<tr><td>${r.code}</td><td>${r.name}</td><td>${this.typeLabel(r.type)}</td><td class="num">${r.base}</td><td class="num">${r.disponible}</td><td class="num">${r.transferido}</td><td class="num">${r.enUso}</td><td class="num">${r.lavanderia}</td></tr>`).join('')
    }</tbody></table>`;
    printPdf('Almacén de Ropa · RIZZOS', body);
  }
}
