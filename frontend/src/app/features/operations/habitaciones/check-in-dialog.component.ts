import { Component, ElementRef, EventEmitter, Input, Output, ViewChild, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { forkJoin, map, of, switchMap, type Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { PrintingService } from '../../../core/printing/printing.service';
import { AuthService } from '../../../core/auth/auth.service';
import { buildComandaTicket, type ComandaIdentity, type ComandaData } from '../../settings/tickets/comanda-ticket';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { CatalogApiService } from '../../settings/catalogs/catalog-api.service';
import type { ClientTier, Rate } from '../../settings/catalogs/catalog.models';
import { InventoryApiService } from '../../inventory/services/inventory-api.service';
import type { Product } from '../../inventory/services/inventory.models';
import { FinanceApiService } from '../../finance/services/finance-api.service';
import { OperationsApiService } from '../services/operations-api.service';
import type { CheckInInput, RoomMapItem, Stay } from '../services/operations.models';
import { WaButtonComponent } from '../../whatsapp/chat/wa-button.component';
import type { Reserva, ReservaHuesped, ReservasConfigData, ReservationHoldConflict } from '../reservas/reservas.model';
import { ReservaConflictoDialogComponent } from './reserva-conflicto-dialog.component';
import { namesForSave, type ReniecParts } from '../reniec-name';

type Tab = 'huesped' | 'adicionales' | 'venta' | 'pago';
interface TicketByStay {
  branch: { name: string; address: string; phone: string; logoUrl: string | null };
  credential: { ssid: string; code: string | null; category: string; message: string | null; validMinutes: number | null } | null;
  stay: { room: string | null; rateLabel: string | null; adults: number; checkOutAt: string | null; guest: string };
}
/**
 * Companion row. `guestId` + `srcDoc` come from the reservation unit's assigned guests: the existing
 * guest is reused while the document is not edited (no duplicate-document creation).
 */
interface AddGuest { documentType: string; documentNumber: string; name: string; phone: string; notes: string; guestId?: string | null; srcDoc?: string; }
/** Guest assigned to a reservation unit (the server may include the catalog guestId). */
type ResvGuest = ReservaHuesped & { guestId?: string | null };
type LookupGuest = { id: string; firstName: string; lastName?: string | null; phone?: string | null; blacklisted?: boolean; blacklistReason?: string | null; blacklistMode?: string };
interface PayRow { type: string; amount: number; received: number | null; reference: string; notes: string; }
interface DebtItem { type: string; label: string; amount: number; date: string; }
interface Debts { items: DebtItem[]; total: number; }

const DOC_TYPES = [
  { label: 'DNI', value: 'DNI' },
  { label: 'RUC', value: 'RUC' },
  { label: 'Pasaporte', value: 'PASAPORTE' },
  { label: 'Carnet de Extranjería', value: 'CE' },
  { label: 'DNI Extranjero', value: 'DNI_EXT' },
];
const PAY_TYPES = [
  { value: 'CASH', label: 'Efectivo', commission: 0, ref: false, backend: 'CASH' as const },
  { value: 'CARD_CREDIT', label: 'Tarjeta de crédito', commission: 5, ref: true, backend: 'CARD' as const },
  { value: 'CARD_DEBIT', label: 'Tarjeta de débito', commission: 0, ref: true, backend: 'CARD' as const },
  { value: 'TRANSFER', label: 'Transferencia', commission: 0, ref: true, backend: 'TRANSFER' as const },
  { value: 'YAPE', label: 'Yape', commission: 0, ref: true, backend: 'YAPE' as const },
  { value: 'PLIN', label: 'Plin', commission: 0, ref: true, backend: 'PLIN' as const },
  { value: 'OTHER', label: 'Otros', commission: 0, ref: true, backend: 'OTHER' as const },
];

@Component({
  selector: 'app-check-in-dialog',
  standalone: true,
  imports: [WaButtonComponent, ReservaConflictoDialogComponent, DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, ToggleSwitchModule],
  template: `
    <p-dialog [visible]="visible" (visibleChange)="onVisibleChange($event)" [modal]="true"
              [style]="{ width: '960px', maxWidth: '97vw' }" [header]="dialogHeader()" styleClass="ci-dialog">
      @if (blankMode()) {
        <p class="sub">Registra un nuevo check-in. Elige la habitación disponible y completa los datos del huésped.</p>
        <!-- Habitación (solo disponibles): elección manual, sin preselección -->
        <div class="room-card">
          <div class="change blank"><span>Habitación *</span>
            <p-select [options]="freeRooms()" [(ngModel)]="targetRoomId" optionValue="id" (onChange)="onTargetRoomChange()" placeholder="Selecciona habitación disponible" [filter]="true" filterBy="number" styleClass="w sm">
              <ng-template let-r pTemplate="item">{{ r.number }} - {{ r.roomType.name }}</ng-template>
              <ng-template let-r pTemplate="selectedItem">{{ r.number }} - {{ r.roomType.name }}</ng-template>
            </p-select>
          </div>
        </div>
      } @else {
        @if (reservationId) {
          <p class="sub">Confirma la llegada de la reserva {{ resvInfo()?.codigo ?? '' }} en la habitación {{ room?.roomType?.name }} - {{ room?.number }}. Se respetan la tarifa y el precio pactados; el abono verificado se descuenta y solo se cobra el saldo y los consumos.</p>
        } @else {
          <p class="sub">Selecciona el nuevo estado para la habitación {{ room?.roomType?.name }} - {{ room?.number }}.</p>
        }
        <!-- Habitación actual / cambiar a -->
        <div class="room-card">
          <div><span class="lbl">Habitación Actual</span><strong>{{ room?.number }} - {{ room?.roomType?.name }}</strong></div>
          <div class="change"><span>Cambiar a:</span>
            <p-select [options]="freeRooms()" [(ngModel)]="targetRoomId" optionValue="id" (onChange)="onTargetRoomChange()" styleClass="w sm">
              <ng-template let-r pTemplate="item">{{ r.number }} - {{ r.roomType.name }}</ng-template>
              <ng-template let-r pTemplate="selectedItem">{{ r.number }} - {{ r.roomType.name }}</ng-template>
            </p-select>
          </div>
        </div>
      }

      <!-- Tabs -->
      <div class="tabs">
        <button [class.on]="tab() === 'huesped'" (click)="tab.set('huesped')">Datos del Huésped</button>
        <button [class.on]="tab() === 'adicionales'" (click)="tab.set('adicionales')">Huéspedes Adicionales @if (addGuests().length) { <span class="tbadge">{{ addGuests().length }}</span> }</button>
        <button [class.on]="tab() === 'venta'" (click)="setTab('venta')">Venta Productos (Opcional) @if (lines().length) { <span class="tbadge">{{ lines().length }}</span> }</button>
        <button [class.on]="tab() === 'pago'" (click)="tab.set('pago')">Métodos de Pago</button>
      </div>

      <!-- TAB 1: Datos del huésped -->
      @if (tab() === 'huesped') {
        <div class="grid2">
          @if (reservationId && resvNoGuests()) {
            <div class="resv-noguest span2"><i class="pi pi-info-circle"></i> Esta habitación no tiene huéspedes asignados: confirma quién se hospedará.</div>
          }
          <div class="fld"><label>Documento</label>
            <div class="doc-row">
              <input #docInput pInputText [(ngModel)]="docNumber" placeholder="Número de documento" (ngModelChange)="onDocInput()" (keyup.enter)="lookupDoc(); reniec()" (blur)="lookupDoc()" />
              @if (docType === 'DNI') {
                <button type="button" class="reniec-btn" [disabled]="reniecBusy()" (click)="reniec()" title="Buscar en RENIEC">
                  <i class="pi" [class.pi-search]="!reniecBusy()" [class.pi-spin]="reniecBusy()" [class.pi-spinner]="reniecBusy()"></i> RENIEC
                </button>
              }
              @if (debts().items.length) { <span class="doc-badge" title="Observaciones de deuda"><i class="pi pi-exclamation-triangle"></i> {{ debts().items.length }}</span> }
            </div>
          </div>
          <div class="fld"><label>Tipo de Documento</label><p-select [options]="docTypes" optionLabel="label" optionValue="value" [(ngModel)]="docType" (onChange)="onDocTypeChange()" styleClass="w" /></div>
          @if (isForeign()) {
            <div class="fld"><label>Nacionalidad *</label><input pInputText [(ngModel)]="nationality" placeholder="Ej. Colombiana" /></div>
          }

          @if (debts().total > 0) {
            <div class="debt span2">
              <div class="debt-head"><span><i class="pi pi-exclamation-triangle"></i> CLIENTE CON DEUDA PENDIENTE</span><strong>S/ {{ debts().total | number: '1.2-2' }}</strong></div>
              <ul>
                @for (d of debts().items; track $index) {
                  <li>• {{ d.label }} — <strong>S/ {{ d.amount | number: '1.2-2' }}</strong></li>
                }
              </ul>
            </div>
          }
          @if (isForeign()) {
            <div class="doc-photo span2">
              <div class="dp-head"><i class="pi pi-camera"></i> Foto del documento físico <span class="opt">(opcional)</span></div>
              @if (docPhoto()) {
                <div class="dp-preview">
                  <img [src]="docPhoto()!" alt="Documento" />
                  <button type="button" class="dp-btn re" (click)="retakePhoto()"><i class="pi pi-refresh"></i> Volver a tomar</button>
                </div>
              } @else if (camActive()) {
                <div class="dp-cam">
                  <video #camVideo autoplay playsinline muted></video>
                  <div class="dp-cam-btns">
                    <button type="button" class="dp-btn shot" (click)="takePhoto()"><i class="pi pi-camera"></i> Tomar foto</button>
                    <button type="button" class="dp-btn cancel" (click)="stopCamera()"><i class="pi pi-times"></i> Cancelar</button>
                  </div>
                </div>
              } @else {
                <div class="dp-actions">
                  @if (hasCamera()) { <button type="button" class="dp-btn act" (click)="startCamera()"><i class="pi pi-video"></i> Activar cámara</button> }
                  <button type="button" class="dp-btn act" (click)="pickFile()"><i class="pi pi-camera"></i> Tomar / subir foto</button>
                </div>
                <input #fileInput type="file" accept="image/*" capture="environment" hidden (change)="onFileSelected($event)" />
                <p class="dp-note">Por lineamiento del Ministerio de Turismo, los documentos de extranjeros deben registrarse con la foto del documento físico. Nacionalidad, documento y datos se llenan a mano.</p>
              }
              @if (camError()) { <p class="dp-err"><i class="pi pi-exclamation-triangle"></i> {{ camError() }}</p> }
            </div>
          }
          <div class="fld"><label>Nombre del Huésped</label><input pInputText [(ngModel)]="guestName" placeholder="Nombre completo (se autocompleta)" /></div>
          <div class="fld"><label>Teléfono</label><div class="ph-row"><input pInputText [(ngModel)]="phone" placeholder="Número de contacto" /><app-wa-button size="lg" [phone]="phone" [name]="guestName" [guestId]="foundGuestId" /></div></div>
          <div class="fld"><label>Placa de vehículo (opcional)</label><input pInputText [(ngModel)]="vehiclePlate" placeholder="ABC-123" style="text-transform:uppercase" /></div>
          <div class="fld"><label>Duración / Tarifa</label>
            <p-select [options]="rateOptions()" [(ngModel)]="selectedRateId" optionValue="id" (onChange)="onRate()" placeholder="Seleccionar tarifa" styleClass="w">
              <ng-template let-r pTemplate="item">
                @if (r.id === CUSTOM_RATE) { <span class="rate-it"><i class="pi pi-cog"></i> {{ r.label }}</span> }
                @else { <span class="rate-it">{{ r.label }} @if (isPernocta(r)) { <span class="pn-badge">🌙 Pernoctación</span> } @if (r.special) { <span class="sp-badge">★ Especial</span> } <strong>S/ {{ +r.price | number: '1.2-2' }}</strong></span> }
              </ng-template>
              <ng-template let-r pTemplate="selectedItem">
                @if (r.id === CUSTOM_RATE) { <span><i class="pi pi-cog"></i> {{ r.label }}</span> }
                @else { {{ r.label }} @if (isPernocta(r)) { <span class="pn-badge">🌙 Pernoctación</span> } · S/ {{ +r.price | number: '1.2-2' }} }
              </ng-template>
            </p-select>
          </div>
          <div class="fld"><label>Tier (opcional)</label><p-select [options]="tiers()" optionLabel="name" optionValue="id" [(ngModel)]="selectedTierId" [showClear]="true" (onChange)="onRate()" placeholder="Sin tier" styleClass="w" /></div>

          @if (isPernoctaRate()) {
            <!-- Noches de estadía (día hotelero) -->
            <div class="nights span2">
              <div class="n-head"><span><i class="pi pi-moon"></i> Noches de estadía</span><span class="n-out">Salida: 12:00 hrs</span></div>
              <div class="n-opts">
                @for (n of nightOptions; track n) {
                  <button [class.on]="nights === n && !manualNights" (click)="setNights(n)">{{ n }} {{ n === 1 ? 'noche' : 'noches' }}</button>
                }
                <button class="pers" [class.on]="manualNights" (click)="manualNights = true">Personalizar</button>
              </div>
              @if (manualNights) {
                <div class="n-manual"><label>Noches:</label><p-inputNumber [(ngModel)]="nights" [min]="1" [max]="60" [showButtons]="true" buttonLayout="horizontal" (onInput)="recomputeNights()" /></div>
              }
              <div class="n-dates">
                <div><span>Check-in:</span><strong>{{ now | date: 'dd/MM/yyyy HH:mm' }}</strong></div>
                <div><span>Check-out:</span><strong class="out">{{ checkoutDate() | date: 'dd/MM/yyyy HH:mm' }}</strong></div>
              </div>
              <div class="n-price">
                <div class="np-calc">{{ nights }} {{ nights === 1 ? 'noche' : 'noches' }} × S/ {{ ratePrice() | number: '1.2-2' }} <span class="eq">= S/ {{ nights * ratePrice() | number: '1.2-2' }}</span></div>
                <div class="np-final"><label>Precio final:</label><span class="cur">S/</span><input type="number" [(ngModel)]="finalPrice" min="0" /></div>
              </div>
            </div>

            <!-- Early Check-in (solo pernoctación) -->
            <div class="early span2">
              <div class="e-head"><i class="pi pi-moon"></i> Early Check-in (Opcional)</div>
              <p class="e-desc">Reconoce la pernoctación hasta las {{ CUTOFF_HOUR }}:00 del <b>día siguiente</b> aunque ingrese antes de la hora de corte. El monto (o cortesía) se define en la pestaña "Métodos de Pago".</p>
              <label class="e-chk"><input type="checkbox" [(ngModel)]="applyEarly" (change)="recomputeNights()" /> <span>Aplicar Early Check-in</span></label>
            </div>
          }

          @if (isCustom()) {
            <!-- Configurar Tarifa Personalizada -->
            <div class="custom span2">
              <div class="c-head"><i class="pi pi-cog"></i> Configurar Tarifa Personalizada</div>
              <div class="c-grid">
                <div class="c-fld"><label>Fecha y Hora de Salida</label><input type="datetime-local" [(ngModel)]="checkoutAt" /><small>Check-out: {{ checkoutAt ? (checkoutAt | date: 'dd/MM/yyyy HH:mm') : '—' }}</small></div>
                <div class="c-fld"><label>Precio a Cobrar (S/)</label><div class="c-price"><span>S/</span><input type="number" [(ngModel)]="customPrice" min="0" /></div><small>Ingrese el monto total a cobrar por esta estadía</small></div>
              </div>
              <div class="c-tot"><div><span>Duración estimada:</span><strong>{{ customDurationLabel() }}</strong></div><div class="r"><span>Total a cobrar:</span><strong class="amt">S/ {{ (customPrice || 0) | number: '1.2-2' }}</strong></div></div>
            </div>
          }

          @if (!isCustom()) { <div class="fld"><label>Fecha y hora de salida</label><input type="datetime-local" [(ngModel)]="checkoutAt" /></div> }
          <div class="fld span2"><label>Notas Adicionales</label><textarea [(ngModel)]="notes" rows="3" placeholder="Alergias, preferencias, motivo de estancia, solicitudes especiales..."></textarea></div>
        </div>
      }

      <!-- TAB 2: Huéspedes adicionales -->
      @if (tab() === 'adicionales') {
        <div class="adic">
          <div class="adic-head">
            <div><span class="ti"><i class="pi pi-users"></i></span> <strong>HUÉSPEDES ADICIONALES</strong> <span class="muted">{{ addGuests().length }} registrado(s)</span></div>
            <button class="add-btn" (click)="addGuest()"><i class="pi pi-plus"></i> Agregar Huésped</button>
          </div>
          @for (g of addGuests(); track $index; let i = $index) {
            <div class="adic-row">
              <span class="num">{{ i + 2 }}</span>
              <div class="ag-grid">
                <div class="fld"><label>Tipo</label><p-select [options]="docTypes" optionLabel="value" optionValue="value" [(ngModel)]="g.documentType" styleClass="w sm" /></div>
                <div class="fld"><label>Número</label><input pInputText [(ngModel)]="g.documentNumber" placeholder="Documento" /></div>
                <div class="fld"><label>Nombre</label><input pInputText [(ngModel)]="g.name" placeholder="Automático desde API" /></div>
                <div class="fld"><label>Teléfono</label><input pInputText [(ngModel)]="g.phone" placeholder="Opcional" /></div>
                <div class="fld"><label>Notas</label><input pInputText [(ngModel)]="g.notes" placeholder="Opcional" /></div>
              </div>
              <button class="del" (click)="removeGuest(i)"><i class="pi pi-trash"></i></button>
            </div>
          } @empty { <p class="muted">Sin huéspedes adicionales. Usa "Agregar Huésped".</p> }
        </div>
      }

      <!-- TAB 3: Venta de productos -->
      @if (tab() === 'venta') {
        <div class="venta">
          <div class="vcol">
            <h4>Productos Disponibles</h4>
            <div class="vbox">
              <strong>Seleccionar Producto</strong><p class="muted">Busca y selecciona un producto del inventario</p>
              <div class="vfilters">
                <input #ciScanInput pInputText placeholder="Buscar o escanear código de barras…" [ngModel]="prodSearch" (ngModelChange)="onCiSearchInput($event)" (keyup.enter)="onScanCheckin()" autocomplete="off" />
                <p-select [options]="categoryOptions()" [(ngModel)]="categoryFilter" placeholder="Todas" [showClear]="true" styleClass="w sm" />
              </div>
              <div class="plist">
                @for (p of filteredProducts(); track p.id) {
                  <button class="pcard" (click)="addProduct(p)" [disabled]="p.stock <= 0">
                    <div><div class="pn">{{ p.name }}</div>@if (p.category) { <div class="pc">Categoría: {{ p.category.name }}</div> }</div>
                    <div class="pr"><div class="pp">S/ {{ +p.salePrice | number: '1.2-2' }}</div><div class="ps">Stock: {{ p.stock }}</div><div class="pm">Mín: {{ p.reorderPoint }}</div></div>
                  </button>
                } @empty { <p class="muted">Sin productos.</p> }
              </div>
            </div>
          </div>
          <div class="vcol">
            <h4>Productos Seleccionados</h4>
            @if (lines().length) {
              <table class="seltbl">
                <thead><tr><th>Producto</th><th>Cantidad</th><th>Precio Unit.</th><th>Subtotal</th><th></th></tr></thead>
                <tbody>
                  @for (l of lines(); track l.product.id) {
                    <tr>
                      <td>{{ l.product.name }}</td>
                      <td><p-inputNumber [(ngModel)]="l.quantity" [min]="1" [max]="l.product.stock" [showButtons]="true" buttonLayout="horizontal" (onInput)="touch()" /></td>
                      <td>S/ {{ +l.product.salePrice | number: '1.2-2' }}</td>
                      <td>S/ {{ +l.product.salePrice * l.quantity | number: '1.2-2' }}</td>
                      <td><button class="elim" (click)="removeLine(l.product.id)">Eliminar</button></td>
                    </tr>
                  }
                </tbody>
              </table>
              <div class="vtotal">Total: <strong>S/ {{ totalProductos() | number: '1.2-2' }}</strong></div>
            } @else {
              <div class="empty"><i class="pi pi-box"></i><p>No hay productos seleccionados</p><span class="muted">Selecciona un producto de la lista de la izquierda.</span></div>
            }
          </div>
        </div>
      }

      <!-- TAB 4: Métodos de pago -->
      @if (tab() === 'pago') {
        <div class="pago">
          @if (sinCobro()) {
            <div class="caja-ok"><i class="pi pi-check-circle"></i> <div><strong>Sin cobro</strong><br><span class="muted">La reserva está totalmente pagada y no hay consumos: no se requiere método de pago ni caja abierta.</span></div></div>
          } @else {
            <div class="caja-ok"><i class="pi pi-check-circle"></i> <div><strong>Caja abierta</strong><br><span class="muted">Los pagos pueden ser procesados normalmente.</span></div></div>
          }
          <div class="comp">
            <p class="comp-q">¿Desea generar comprobante electrónico?</p>
            <div class="comp-row"><strong>{{ comprobante ? 'Sí, generar' : 'No, sin comprobante' }}</strong>
              <p-toggleSwitch [(ngModel)]="comprobante" />
              <span class="muted">{{ comprobante ? '✓ Se generará comprobante' : '✕ No se generará ningún comprobante electrónico' }}</span></div>
          </div>

          <div class="pago-grid">
            <div class="resumen">
              <h4>Resumen de Pago</h4>
              <div class="kv"><span>Tarifa seleccionada:</span><strong>{{ rateLabel() }}</strong></div>
              <div class="kv"><span>Precio base:</span><strong>S/ {{ precioBase() | number: '1.2-2' }}</strong></div>
              @if (resvInfo(); as ri) {
                @if (resvPrecioPactado() != null) { <div class="kv resv"><span>Precio pactado en la reserva:</span><strong>S/ {{ resvPrecioPactado() | number: '1.2-2' }}</strong></div> }
                <div class="kv resv"><span>Abono de la reserva {{ ri.codigo }}:</span><strong>− S/ {{ creditoReserva() | number: '1.2-2' }}</strong></div>
                @if (ri.othersCount > 0 || creditCustom != null) {
                  <div class="resv-reparto">
                    <small>Disponible S/ {{ ri.disponible | number: '1.2-2' }} · proporcional a esta habitación S/ {{ creditoSugerido() | number: '1.2-2' }}{{ ri.othersCount > 0 ? ' (quedan ' + ri.othersCount + ' hab. por ingresar)' : '' }}</small>
                    @if (resvCfg()?.repartoAbono?.permitirPersonalizado) {
                      @if (creditCustom == null) {
                        <button type="button" class="link-btn" (click)="creditCustom = creditoSugerido()">Aplicar otro monto</button>
                      } @else {
                        <span class="rp-edit"><span class="cur">S/</span><input type="number" min="0" [max]="creditoMax()" step="0.01" [(ngModel)]="creditCustom" />
                          <button type="button" class="link-btn" (click)="creditCustom = null">Usar proporcional</button></span>
                      }
                    }
                  </div>
                }
                @if (ingresoRegla(); as rg) { <div class="status {{ rg.ok ? 'ok' : 'warn' }}"><i class="pi" [class.pi-info-circle]="rg.ok" [class.pi-lock]="!rg.ok"></i> {{ rg.texto }}</div> }
              }
              @if (isPernoctaRate() && applyEarly) {
                <div class="early-charge">
                  <div class="ec-head"><i class="pi pi-moon"></i> Early Check-in</div>
                  <label class="ec-cort"><input type="checkbox" [(ngModel)]="earlyCortesia" (change)="onEarlyCortesia()" /> Cortesía (S/ 0.00)</label>
                  <div class="ec-amt"><label>Monto Early Check-in</label><span class="cur">S/</span><input type="number" [(ngModel)]="earlyAmount" [disabled]="earlyCortesia" min="0" placeholder="0.00" /></div>
                </div>
                <div class="kv"><span>Early Check-in:</span><strong>S/ {{ (earlyCortesia ? 0 : (earlyAmount || 0)) | number: '1.2-2' }}{{ earlyCortesia ? ' (cortesía)' : '' }}</strong></div>
              }
              <div class="kv"><span>Total Productos:</span><strong>S/ {{ totalProductos() | number: '1.2-2' }}</strong></div>
              @if (commissionTotal() > 0) { <div class="kv comm"><span>💳 Comisión POS:</span><strong>S/ {{ commissionTotal() | number: '1.2-2' }}</strong></div> }
              <div class="kv"><span>Total a pagar:</span><strong>S/ {{ totalAPagar() | number: '1.2-2' }}</strong></div>
              <div class="kv"><span>Total pagado:</span><strong>S/ {{ totalPagado() | number: '1.2-2' }}</strong></div>
              @if (pendiente() > 0.001) {
                <div class="status warn"><i class="pi pi-exclamation-triangle"></i> Pendiente por pagar <span>S/ {{ pendiente() | number: '1.2-2' }}</span></div>
              } @else {
                <div class="status ok"><i class="pi pi-check-circle"></i> Pagado completamente</div>
              }
            </div>

            <div class="metodos">
              <div class="mh"><h4>Métodos de Pago</h4><button class="add-btn" (click)="addPay()"><i class="pi pi-plus"></i> Añadir método de pago</button></div>
              @for (p of pays(); track $index; let i = $index) {
                <div class="mcard">
                  <div class="mtop"><span>Método de pago #{{ i + 1 }}</span><button class="del" (click)="removePay(i)"><i class="pi pi-times"></i></button></div>
                  <div class="m-grid">
                    <div class="fld"><label>Tipo de pago</label>
                      <p-select [options]="payTypes" optionValue="value" [(ngModel)]="p.type" (onChange)="onPayType(i)" styleClass="w" appendTo="body">
                        <ng-template let-t pTemplate="item">{{ t.label }} @if (t.commission) { <span class="cm">(+{{ t.commission }}%)</span> }</ng-template>
                        <ng-template let-t pTemplate="selectedItem">{{ t.label }} @if (t.commission) { <span class="cm">(+{{ t.commission }}%)</span> }</ng-template>
                      </p-select>
                    </div>
                    <div class="fld"><label>{{ payMeta(p.type).commission ? 'Monto (incluye ' + payMeta(p.type).commission + '% comisión)' : 'Monto a cobrar' }}</label>
                      <p-inputNumber [(ngModel)]="p.amount" (onInput)="onPayAmount(i, $event.value)" mode="decimal" [minFractionDigits]="2" [min]="0" /></div>
                    @if (payMeta(p.type).value === 'CASH') {
                      <div class="fld"><label>💰 Con cuánto paga el cliente</label><p-inputNumber [(ngModel)]="p.received" mode="decimal" [minFractionDigits]="2" [min]="0" /></div>
                      <div class="fld"><label>🔁 Vuelto a entregar</label><div class="vuelto">S/ {{ vuelto(p) | number: '1.2-2' }}</div></div>
                    } @else {
                      <div class="fld span2"><label>Código de verificación / operación *</label><input pInputText [(ngModel)]="p.reference" placeholder="N° de operación (obligatorio)" /></div>
                    }
                    <div class="fld span2"><label>Notas</label><input pInputText [(ngModel)]="p.notes" placeholder="Notas adicionales del pago" /></div>
                  </div>
                </div>
              } @empty { <p class="muted">Agrega uno o más métodos de pago.</p> }
            </div>
          </div>
        </div>
      }

      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="onVisibleChange(false)" />
        @if (tab() !== 'pago') { <p-button label="Siguiente" icon="pi pi-arrow-right" iconPos="right" severity="secondary" (onClick)="nextTab()" /> }
        <p-button [label]="reservationId ? 'Confirmar llegada' : 'Confirmar Check-in'" icon="pi pi-check" [loading]="saving()" [disabled]="blacklistInfo()?.mode === 'BLOQUEO'" (onClick)="confirm()" />
      </ng-template>
    </p-dialog>

    <!-- Alerta de LISTA NEGRA: salta al terminar de digitar el documento de un cliente bloqueado. -->
    <p-dialog [visible]="!!blacklistInfo()" (visibleChange)="blacklistInfo.set(null)" [modal]="true" [style]="{ width: '460px', maxWidth: '95vw' }" [closable]="false" styleClass="bl-dialog">
      @if (blacklistInfo(); as bl) {
        <div class="bl-wrap" [class.block]="bl.mode === 'BLOQUEO'">
          <div class="bl-icon"><i class="pi pi-ban"></i></div>
          <h3>{{ bl.mode === 'BLOQUEO' ? 'CLIENTE BLOQUEADO' : 'CLIENTE EN LISTA NEGRA' }}</h3>
          <p class="bl-name">{{ bl.name }}</p>
          <div class="bl-reason"><i class="pi pi-exclamation-triangle"></i> {{ bl.reason }}</div>
          @if (bl.mode === 'BLOQUEO') {
            <p class="bl-msg block">Este cliente tiene <b>bloqueo total</b>. No se permite realizar el check-in.</p>
          } @else {
            <p class="bl-msg">Este cliente está marcado en lista negra (solo aviso). Puedes continuar bajo tu criterio y responsabilidad.</p>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        @if (blacklistInfo()?.mode === 'BLOQUEO') {
          <p-button label="Entendido, no continuar" icon="pi pi-times" severity="danger" (onClick)="onVisibleChange(false)" />
        } @else {
          <p-button label="Cancelar check-in" severity="secondary" [text]="true" (onClick)="onVisibleChange(false)" />
          <p-button label="Entendido, continuar" icon="pi pi-check" severity="warn" (onClick)="blacklistInfo.set(null)" />
        }
      </ng-template>
    </p-dialog>

    <!-- Vuelto del cliente: ¿se entregó o queda pendiente? -->
    <p-dialog [(visible)]="vueltoVisible" [modal]="true" [style]="{ width: '400px' }" [closable]="false" header="💰 Vuelto del cliente">
      <p class="vknote">El cliente debe recibir un vuelto. ¿Se le entregó el vuelto al cliente?</p>
      <div class="vkbox"><span>Vuelto a entregar</span><strong>S/ {{ vueltoAmount | number: '1.2-2' }}</strong></div>
      <ng-template pTemplate="footer">
        <p-button label="Sí, ya se entregó" icon="pi pi-check" severity="success" (onClick)="vueltoDelivered()" />
        <p-button label="Queda pendiente" icon="pi pi-clock" severity="warn" [loading]="savingVuelto()" (onClick)="vueltoPending()" />
      </ng-template>
    </p-dialog>

    <!-- Comanda de Bienvenida: vista previa tras el check-in (no imprime sola) -->
    <p-dialog [(visible)]="comandaVisible" [modal]="true" [style]="{ width: '360px' }" header="Comanda de Bienvenida" [dismissableMask]="true">
      <p class="cmnote">Vista previa. Entrégala al huésped con su acceso WiFi.</p>
      <div class="cmframe">
        @if (comandaUrl()) { <iframe [src]="comandaUrl()!" title="Comanda de Bienvenida" class="cmiframe"></iframe> }
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="comandaVisible = false" />
        <p-button label="Imprimir" icon="pi pi-print" (onClick)="printComanda()" />
      </ng-template>
    </p-dialog>

    <!-- R1-B3 · Alquiler que choca con una reserva: modal obligatorio -->
    <app-reserva-conflicto-dialog [conflict]="holdConflict()" [rentRoomId]="targetRoomId ?? room?.id ?? null"
      (resolved)="onConflictResolved()" (closed)="onConflictClosed()" />

    <!-- Autorización Admin/Gerente para tarifa personalizada bloqueada -->
    <p-dialog [(visible)]="blockAuthVisible" [modal]="true" [style]="{ width: '30rem', maxWidth: '95vw' }" [closable]="false" header="Autorización de tarifa personalizada">
      <p class="vknote">La tarifa personalizada está <b>bloqueada</b> para este tipo de habitación. Como administrador, puedes autorizar esta operación indicando el motivo (quedará registrado).</p>
      <label style="font-size:0.8rem;color:#94a3b8">Motivo de la autorización</label>
      <textarea [(ngModel)]="blockAuthReason" rows="3" style="width:100%;background:#0b1220;border:1px solid #26364f;border-radius:8px;color:#e2e8f0;padding:0.55rem;font:inherit" placeholder="Ej.: huésped frecuente, ajuste puntual autorizado por gerencia…"></textarea>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="cancelCustomRateAuth()" />
        <p-button label="Autorizar y continuar" icon="pi pi-check" severity="warn" (onClick)="confirmCustomRateAuth()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .resv-noguest { grid-column: 1 / -1; display: flex; align-items: center; gap: 0.5rem; background: rgba(59,130,246,0.12); border: 1px solid #2563eb; color: #bfdbfe; border-radius: 10px; padding: 0.65rem 0.85rem; font-size: 0.85rem; font-weight: 600; }
      .resv-reparto { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.6rem; margin: -0.15rem 0 0.4rem; font-size: 0.78rem; color: #94a3b8; }
      .link-btn { background: none; border: 0; padding: 0; color: var(--p-primary-color, #60a5fa); cursor: pointer; font: inherit; text-decoration: underline; }
      .rp-edit { display: inline-flex; align-items: center; gap: 0.35rem; }
      .rp-edit input { width: 6.5rem; background: transparent; border: 1px solid rgba(148, 163, 184, 0.45); border-radius: 6px; color: inherit; padding: 0.2rem 0.4rem; font: inherit; }
      .bl-wrap { text-align: center; padding: 0.5rem 0.3rem; }
      .ph-row { display: flex; gap: 0.4rem; align-items: stretch; }
      .ph-row input { flex: 1; min-width: 0; }
      .bl-icon { width: 58px; height: 58px; margin: 0 auto 0.6rem; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(245,158,11,0.15); color: #fbbf24; font-size: 1.7rem; }
      .bl-wrap.block .bl-icon { background: rgba(248,113,113,0.16); color: #f87171; }
      .bl-wrap h3 { margin: 0 0 0.2rem; font-size: 1.1rem; letter-spacing: 0.5px; color: #fbbf24; }
      .bl-wrap.block h3 { color: #f87171; }
      .bl-name { margin: 0 0 0.7rem; font-weight: 700; font-size: 1.05rem; color: #e5e7eb; text-transform: uppercase; }
      .bl-reason { display: flex; gap: 0.5rem; align-items: flex-start; text-align: left; background: rgba(148,163,184,0.08); border: 1px solid rgba(148,163,184,0.2); border-radius: 10px; padding: 0.6rem 0.75rem; font-size: 0.85rem; color: #cbd5e1; } .bl-reason i { color: #fbbf24; margin-top: 0.1rem; }
      .bl-msg { margin: 0.8rem 0 0; font-size: 0.82rem; color: #94a3b8; } .bl-msg.block { color: #fca5a5; font-weight: 600; }
      .vknote { font-size: 0.86rem; color: #cbd5e1; margin: 0 0 0.8rem; }
      .vkbox { text-align: center; background: linear-gradient(180deg, rgba(120,53,15,0.35), rgba(69,26,3,0.35)); border: 1px solid rgba(217,119,6,0.5); border-radius: 12px; padding: 1rem; }
      .vkbox span { display: block; font-size: 0.8rem; color: #fcd34d; letter-spacing: 0.5px; } .vkbox strong { display: block; font-size: 2rem; font-weight: 800; color: #fbbf24; margin-top: 0.2rem; }
      .cmnote { font-size: 0.8rem; color: #94a3b8; margin: 0 0 0.6rem; }
      .cmframe { display: flex; justify-content: center; background: #eef2f6; border-radius: 8px; padding: 10px; }
      .cmiframe { width: 322px; height: 560px; border: 0; background: #fff; border-radius: 4px; box-shadow: 0 2px 10px rgba(0,0,0,0.12); }
      :host ::ng-deep .ci-dialog .p-dialog-content, :host ::ng-deep .ci-dialog .p-dialog-header, :host ::ng-deep .ci-dialog .p-dialog-footer { background: #0b1220; color: #e6edf5; }
      .sub { color: #8aa0bd; margin: 0 0 1rem; font-size: 0.85rem; }
      .room-card { display: flex; justify-content: space-between; align-items: center; gap: 1rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 1rem 1.25rem; margin-bottom: 1rem; flex-wrap: wrap; }
      .room-card .lbl { display: block; font-size: 0.72rem; color: #8aa0bd; } .room-card strong { font-size: 1.15rem; }
      .change { display: flex; align-items: center; gap: 0.6rem; font-size: 0.85rem; color: #8aa0bd; }
      :host ::ng-deep .w .p-select { width: 100%; } :host ::ng-deep .w.sm .p-select { min-width: 220px; }

      .tabs { display: flex; gap: 0.3rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 4px; margin-bottom: 1.1rem; flex-wrap: wrap; }
      .tabs button { flex: 1; background: transparent; border: 0; color: #8aa0bd; padding: 0.65rem 0.8rem; cursor: pointer; font-size: 0.85rem; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; }
      .tabs button.on { background: #0b1220; color: #fff; font-weight: 700; box-shadow: 0 0 0 1px #1c2c44; }
      .tbadge { background: #10b981; color: #04130d; border-radius: 999px; font-size: 0.68rem; font-weight: 700; padding: 0.05rem 0.4rem; }

      .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem 1.2rem; }
      .fld { display: flex; flex-direction: column; gap: 0.3rem; } .fld.span2 { grid-column: 1 / -1; }
      label { font-size: 0.82rem; color: #cdd8e6; }
      input[pInputText], input[type=datetime-local], textarea { width: 100%; background: #0f1a2b; border: 1px solid #1c2c44; color: #e6edf5; border-radius: 8px; padding: 0.6rem 0.7rem; font: inherit; }
      .rate-it { display: flex; justify-content: space-between; gap: 1rem; width: 100%; }
      .muted { color: #8aa0bd; font-size: 0.82rem; }
      .pn-badge { background: #5b21b6; color: #e9d5ff; font-size: 0.66rem; font-weight: 700; padding: 0.05rem 0.4rem; border-radius: 999px; }
      .nights { background: #fbfbfe; color: #1e1b4b; border: 1px solid #c4b5fd; border-radius: 14px; padding: 1rem; }
      .sp-badge { background: rgba(168,85,247,0.16); color: #a855f7; font-size: 0.66rem; font-weight: 700; padding: 0.05rem 0.4rem; border-radius: 999px; margin-left: 0.3rem; }
      .early { background: linear-gradient(135deg, #2a1a4a, #1c1233); border: 1px solid #6d28d9; border-radius: 14px; padding: 1rem; color: #e9d5ff; }
      .early .e-head { display: flex; align-items: center; gap: 0.5rem; font-weight: 700; color: #fbbf24; }
      .early .e-desc { font-size: 0.8rem; color: #c4b5fd; margin: 0.4rem 0 0.6rem; }
      .early .e-chk { display: flex; align-items: center; gap: 0.5rem; cursor: pointer; }
      .early-charge { background: rgba(124,58,237,0.08); border: 1px solid #c4b5fd; border-radius: 10px; padding: 0.7rem 0.8rem; margin: 0.5rem 0; }
      .early-charge .ec-head { display: flex; align-items: center; gap: 0.4rem; font-weight: 700; color: #7c3aed; font-size: 0.85rem; }
      .early-charge .ec-cort { display: flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; margin: 0.4rem 0; cursor: pointer; }
      .early-charge .ec-amt { display: flex; align-items: center; gap: 0.4rem; } .early-charge .ec-amt label { flex: 1; font-size: 0.82rem; } .early-charge .ec-amt .cur { font-weight: 700; }
      .early-charge .ec-amt input { width: 90px; padding: 0.35rem 0.5rem; border: 1px solid #c4b5fd; border-radius: 6px; }
      .custom { background: #0e1622; border: 1px solid #3a2a12; border-radius: 14px; padding: 1rem; color: #e6efe9; }
      .custom .c-head { display: flex; align-items: center; gap: 0.5rem; font-weight: 700; color: #f59e0b; margin-bottom: 0.7rem; }
      .custom .c-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      .custom .c-fld { display: flex; flex-direction: column; gap: 0.3rem; } .custom .c-fld label { font-size: 0.82rem; color: #f59e0b; }
      .custom .c-fld input, .custom .c-price input { width: 100%; background: #0b1220; border: 1px solid #3a2a12; color: #fff; border-radius: 8px; padding: 0.55rem 0.7rem; }
      .custom .c-fld small { color: #f59e0b; font-size: 0.74rem; }
      .custom .c-price { display: flex; align-items: center; gap: 0.4rem; } .custom .c-price span { color: #f59e0b; font-weight: 700; }
      .custom .c-tot { display: flex; justify-content: space-between; align-items: center; background: #0b1220; border: 1px solid #3a2a12; border-radius: 10px; padding: 0.8rem 1rem; margin-top: 0.8rem; }
      .custom .c-tot .r { text-align: right; } .custom .c-tot span { display: block; font-size: 0.78rem; color: #8aa499; } .custom .c-tot .amt { color: #f59e0b; font-size: 1.3rem; }
      .n-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.7rem; }
      .n-head > span:first-child { color: #6d28d9; font-weight: 700; display: inline-flex; align-items: center; gap: 0.4rem; }
      .n-out { color: #7c3aed; font-size: 0.82rem; }
      .n-opts { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .n-opts button { background: #1e1b4b; color: #c4b5fd; border: 0; border-radius: 10px; padding: 0.55rem 0.9rem; cursor: pointer; font-weight: 700; font-size: 0.85rem; }
      .n-opts button.on { background: #7c3aed; color: #fff; }
      .n-opts button.pers { background: #2e1065; }
      .n-manual { display: flex; align-items: center; gap: 0.6rem; margin-top: 0.6rem; color: #4c1d95; }
      .n-dates { background: #1e1b4b; color: #ddd6fe; border-radius: 10px; padding: 0.7rem 0.9rem; margin-top: 0.7rem; display: flex; flex-direction: column; gap: 0.3rem; }
      .doc-photo { background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 0.8rem 0.9rem; }
      .dp-head { display: flex; align-items: center; gap: 0.45rem; font-weight: 700; color: #e6edf5; font-size: 0.9rem; } .dp-head .pi { color: #34d399; } .dp-head .opt { color: #8aa0bd; font-weight: 600; font-size: 0.8rem; }
      .dp-cam { margin-top: 0.6rem; display: flex; flex-direction: column; gap: 0.5rem; align-items: center; }
      .dp-cam video { width: 100%; max-width: 420px; border-radius: 10px; background: #000; aspect-ratio: 4/3; object-fit: cover; }
      .dp-cam-btns { display: flex; gap: 0.5rem; }
      .dp-preview { margin-top: 0.6rem; display: flex; flex-direction: column; gap: 0.5rem; align-items: center; }
      .dp-preview img { width: 100%; max-width: 420px; border-radius: 10px; border: 2px solid #34d399; }
      .dp-btn { border: 0; border-radius: 9px; padding: 0.55rem 1rem; font-weight: 700; font-size: 0.85rem; cursor: pointer; display: inline-flex; align-items: center; gap: 0.45rem; }
      .dp-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.6rem; }
      .dp-btn.act { background: #13243a; border: 1px solid #274468; color: #a9c7ef; }
      .dp-btn.shot { background: #10b981; color: #04130d; } .dp-btn.re { background: #13243a; border: 1px solid #274468; color: #a9c7ef; } .dp-btn.cancel { background: rgba(255,255,255,0.06); color: #cdd8e6; border: 1px solid #274468; }
      .dp-note { font-size: 0.78rem; color: #8aa0bd; margin: 0.5rem 0 0; }
      .dp-err { display: flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; color: #fca5a5; margin: 0.5rem 0 0; }
      .n-dates > div { display: flex; justify-content: space-between; font-size: 0.85rem; } .n-dates .out { color: #a78bfa; }
      .n-price { background: #ede9fe; border-radius: 10px; padding: 0.7rem 0.9rem; margin-top: 0.6rem; }
      .np-calc { display: flex; justify-content: space-between; color: #4c1d95; font-size: 0.88rem; } .np-calc .eq { font-weight: 700; }
      .np-final { display: flex; align-items: center; gap: 0.4rem; margin-top: 0.5rem; color: #4c1d95; }
      .np-final input { flex: 1; background: #fff; border: 1px solid #c4b5fd; color: #1e1b4b; border-radius: 8px; padding: 0.5rem 0.7rem; font-weight: 700; }
      .np-final .cur { font-weight: 700; }
      .doc-row { display: flex; gap: 0.5rem; align-items: stretch; }
      .doc-row input { flex: 1; }
      .reniec-btn { flex: 0 0 auto; background: #13243a; border: 1px solid #274468; color: #a9c7ef; border-radius: 8px; padding: 0 0.8rem; font-weight: 700; font-size: 0.8rem; cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem; white-space: nowrap; }
      .reniec-btn:hover:not(:disabled) { background: #1a2f4a; } .reniec-btn:disabled { opacity: 0.6; cursor: default; }
      .doc-badge { display: inline-flex; align-items: center; gap: 0.3rem; background: #78350f; color: #fcd34d; border: 1px solid #b45309; border-radius: 8px; padding: 0 0.6rem; font-weight: 700; font-size: 0.85rem; }
      .debt { background: rgba(120,53,15,0.25); border: 1px solid #b45309; border-radius: 10px; padding: 0.8rem 1rem; }
      .debt-head { display: flex; justify-content: space-between; align-items: center; color: #fbbf24; font-weight: 700; }
      .debt ul { margin: 0.5rem 0 0; padding: 0; list-style: none; color: #fcd9a8; font-size: 0.82rem; }
      .debt li { padding: 0.15rem 0; } .debt li strong { color: #fbbf24; }

      .adic-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.8rem; }
      .ti { background: rgba(16,185,129,0.15); color: #10b981; padding: 0.35rem; border-radius: 8px; }
      .add-btn { background: #10b981; color: #04130d; border: 0; border-radius: 8px; padding: 0.5rem 0.9rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; }
      .adic-row { display: flex; align-items: flex-start; gap: 0.8rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 1rem; margin-bottom: 0.6rem; }
      .adic-row .num { width: 1.8rem; height: 1.8rem; border-radius: 50%; background: #142339; color: #34d399; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.8rem; }
      .ag-grid { flex: 1; display: grid; grid-template-columns: repeat(5, 1fr); gap: 0.5rem; }
      .del { background: transparent; border: 0; color: #f87171; cursor: pointer; }

      .venta { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      h4 { margin: 0 0 0.6rem; font-size: 1rem; }
      .vbox { background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 1rem; }
      .vfilters { display: flex; gap: 0.5rem; margin: 0.6rem 0; }
      .plist { display: flex; flex-direction: column; gap: 0.5rem; max-height: 320px; overflow-y: auto; }
      .pcard { display: flex; justify-content: space-between; gap: 1rem; text-align: left; background: #0b1220; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.7rem 0.9rem; cursor: pointer; color: #e6edf5; }
      .pcard:hover:not(:disabled) { border-color: #10b981; } .pcard:disabled { opacity: 0.45; }
      .pn { font-weight: 600; } .pc { font-size: 0.72rem; color: #8aa0bd; } .pr { text-align: right; }
      .pp { color: #34d399; font-weight: 700; } .ps { font-size: 0.72rem; color: #34d399; } .pm { font-size: 0.72rem; color: #8aa0bd; }
      .seltbl { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
      .seltbl th { text-align: left; color: #8aa0bd; font-weight: 600; padding: 0.4rem; border-bottom: 1px solid #1c2c44; }
      .seltbl td { padding: 0.4rem; border-bottom: 1px solid #16202e; }
      .elim { background: transparent; border: 0; color: #f87171; cursor: pointer; font-size: 0.8rem; }
      .vtotal { text-align: right; margin-top: 0.6rem; } .vtotal strong { color: #34d399; font-size: 1.1rem; }
      .empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.4rem; color: #8aa0bd; border: 1px dashed #1c2c44; border-radius: 12px; padding: 3rem 1rem; text-align: center; }
      .empty .pi { font-size: 2rem; }

      .caja-ok { display: flex; align-items: center; gap: 0.6rem; background: rgba(16,185,129,0.1); border: 1px solid #14633f; color: #6ee7b7; border-radius: 10px; padding: 0.8rem 1rem; }
      .comp { border: 1px solid #14633f; border-radius: 10px; padding: 1rem; margin: 0.9rem 0; text-align: center; }
      .comp-q { color: #34d399; font-weight: 700; margin: 0 0 0.6rem; }
      .comp-row { display: flex; align-items: center; justify-content: center; gap: 0.8rem; }
      .pago-grid { display: grid; grid-template-columns: 0.8fr 1.2fr; gap: 1.2rem; }
      .resumen { background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 1rem; align-self: start; }
      .kv { display: flex; justify-content: space-between; padding: 0.4rem 0; font-size: 0.88rem; } .kv.comm strong { color: #fbbf24; } .kv.comm span { color: #fbbf24; }
      .status { margin-top: 0.6rem; padding-top: 0.6rem; border-top: 1px solid #1c2c44; display: flex; align-items: center; gap: 0.4rem; font-weight: 700; }
      .status.ok { color: #34d399; } .status.warn { color: #fbbf24; justify-content: space-between; }
      .mh { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.6rem; }
      .mcard { background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 12px; padding: 1rem; margin-bottom: 0.7rem; }
      .mtop { display: flex; justify-content: space-between; color: #8aa0bd; font-size: 0.85rem; margin-bottom: 0.6rem; }
      .m-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.6rem; } .m-grid .span2 { grid-column: 1 / -1; }
      .cm { color: #fbbf24; } .vuelto { background: #0b1220; border: 1px solid #14633f; color: #34d399; border-radius: 8px; padding: 0.6rem 0.7rem; font-weight: 700; }
      @media (max-width: 760px) { .grid2, .venta, .pago-grid, .m-grid { grid-template-columns: 1fr; } .ag-grid { grid-template-columns: 1fr 1fr; } }
    `,
  ],
})
export class CheckInDialogComponent {
  private readonly catalog = inject(CatalogApiService);
  private readonly ops = inject(OperationsApiService);
  private readonly inventory = inject(InventoryApiService);
  private readonly finance = inject(FinanceApiService);
  private readonly messages = inject(MessageService);
  private readonly http = inject(HttpClient);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly printing = inject(PrintingService);
  private readonly auth = inject(AuthService);
  // Bloqueo de tarifa personalizada: autorización Admin/Gerente con motivo.
  blockAuthVisible = false;
  blockAuthReason = '';
  private lastAddlGuestIds: string[] = [];
  canAuthorizeCustomRate(): boolean { return this.auth.can('settings', 'edit'); }

  // Comanda de bienvenida (vista previa tras el check-in)
  comandaVisible = false;
  comandaHtml = '';
  readonly comandaUrl = signal<SafeResourceUrl | null>(null);
  // Vuelto del cliente (tras el check-in, antes de la comanda)
  vueltoVisible = false;
  vueltoAmount = 0;
  vueltoStayId = '';
  readonly savingVuelto = signal(false);
  private readonly apiUrl = environment.apiUrl;

  private _room: RoomMapItem | null = null;
  @Input() visible = false;
  @Output() visibleChange = new EventEmitter<boolean>();
  @Output() done = new EventEmitter<void>();

  @Input() set room(value: RoomMapItem | null) {
    this._room = value;
    if (value) this.init(value);
  }
  get room(): RoomMapItem | null { return this._room; }
  private _prefillGuestId: string | null = null;
  @Input() set prefillGuestId(v: string | null) {
    this._prefillGuestId = v;
    if (v && this._room) this.loadPrefillGuest();
  }
  get prefillGuestId(): string | null { return this._prefillGuestId; }
  /** Si el check-in cumple una reserva, su id: exime el bloqueo por margen y acredita su prepago. */
  private _reservationId: string | null = null;
  @Input() set reservationId(v: string | null) {
    this._reservationId = v;
    if (this._room) this.loadReservation();
  }
  get reservationId(): string | null { return this._reservationId; }
  /**
   * Fase 2 · unit (ReservationRoom id) whose arrival is confirmed (from the board card). It is only
   * preferred when it is assigned to this room, so the prefill matches the unit the server marks.
   */
  private _resvUnitId: string | null = null;
  @Input() set reservationUnitId(v: string | null) { this._resvUnitId = v || null; }
  get reservationUnitId(): string | null { return this._resvUnitId; }
  /** Fase 2 · the unit being confirmed has no assigned guests: reception must confirm who stays. */
  readonly resvNoGuests = signal(false);
  /** Unit whose guests were already loaded into the form (avoid overwriting manual edits). */
  private resvGuestUnit: string | null = null;

  /** Header: "Confirmar llegada · R-000X" when the check-in fulfils a reservation. */
  dialogHeader(): string {
    if (this.blankMode()) return 'Registrar Check-in';
    if (this._reservationId) { const c = this.resvInfo()?.codigo; return c ? `Confirmar llegada · ${c}` : 'Confirmar llegada'; }
    return 'Cambiar Estado de Habitación';
  }
  /** Reservation fully paid and nothing else to charge: no payment method nor open cash needed. */
  sinCobro(): boolean {
    return !!this._reservationId && !!this.resvInfo() && !!this.selectedRateId && this.precioBase() > 0 && this.baseTotal() <= 0.009 && this.totalPagado() <= 0;
  }

  /** Reserva que se cumple con este check-in (prepago disponible) y Políticas de ingreso. */
  readonly resvInfo = signal<{ codigo: string; disponible: number; thisW: number | null; othersW: number; othersCount: number } | null>(null);
  /** R1-B3 · Abono personalizado para esta habitación (null = proporcional al precio). */
  creditCustom: number | null = null;
  /** R1-B3 · Conflicto con una reserva devuelto por el servidor (abre el modal obligatorio). */
  readonly holdConflict = signal<ReservationHoldConflict | null>(null);
  /** Token idempotente del cobro del check-in (anti doble envío); se reinicia al completar. */
  private checkinOpToken = '';
  readonly resvCfg = signal<ReservasConfigData | null>(null);
  /** Habitación de la reserva que se cumple aquí: tarifa, noches y precio pactado (congelado). */
  readonly resvUnit = signal<{ rateId: string | null; nights: number | null; price: number | null } | null>(null);
  private resvPrefilled = false;
  private loadReservation(): void {
    this.resvInfo.set(null);
    this.resvUnit.set(null);
    this.resvPrefilled = false;
    const id = this._reservationId;
    if (!id) { this.resvNoGuests.set(false); this.resvGuestUnit = null; return; }
    this.ops.reservationGet(id).subscribe({
      next: (res) => {
        const r = res.data as unknown as Reserva | undefined;
        if (r && this._reservationId === id) {
          const roomId = this.targetRoomId ?? this._room?.id ?? null;
          const typeId = this.freeRooms().find((x) => x.id === roomId)?.roomType?.id ?? this._room?.roomType?.id ?? null;
          const open = r.habitaciones.filter((h) => h.estadoUnidad !== 'EN_ESTADIA' && h.estadoUnidad !== 'CANCELADA' && h.estadoUnidad !== 'FINALIZADA');
          // Same matching as the server (markRoomInStay); the board's unitId is preferred only when it
          // is the unit assigned to this room (identical to the server's first choice).
          const byUid = this._resvUnitId ? open.find((h) => h.uid === this._resvUnitId && !!h.roomId && h.roomId === roomId) : undefined;
          const u = byUid ?? open.find((h) => h.roomId && h.roomId === roomId) ?? open.find((h) => !h.roomId && h.roomTypeId === typeId) ?? open.find((h) => !h.roomId) ?? null;
          const others = open.filter((h) => h !== u);
          this.creditCustom = null;
          this.resvInfo.set({
            codigo: r.codigo,
            disponible: Math.max(0, Number(r.prepagoDisponible ?? r.pagado ?? 0)),
            thisW: u?.precio != null ? Number(u.precio) : null,
            othersW: others.reduce((a, h) => a + (Number(h.precio ?? 0) || 0), 0),
            othersCount: others.length,
          });
          this.resvUnit.set(u ? { rateId: u.rateId ?? null, nights: u.noches ?? null, price: u.precio ?? null } : null);
          this.applyResvUnit();
          if (u && u.uid !== this.resvGuestUnit) this.applyResvGuests(u.uid, u.huespedes as ResvGuest[]);
        }
      },
      error: () => this.resvInfo.set(null),
    });
    this.ops.reservationsConfig().subscribe({ next: (res) => this.resvCfg.set((res.data as ReservasConfigData) ?? null), error: () => this.resvCfg.set(null) });
  }
  /** Precarga la tarifa, las noches y el precio pactado de la reserva (una vez, cuando ya hay tarifas). */
  private applyResvUnit(): void {
    const u = this.resvUnit();
    if (!u || this.resvPrefilled || !u.rateId || !this.rates().some((r) => r.id === u.rateId)) return;
    this.resvPrefilled = true;
    this.selectedRateId = u.rateId;
    this.onRate();
    if (this.isPernoctaRate() && u.nights) this.setNights(u.nights);
  }
  /** ¿Se ingresa con la misma tarifa (y noches) de la reserva? Entonces rige su precio pactado. */
  resvPrecioPactado(): number | null {
    const u = this.resvUnit();
    if (!u || u.price == null || this.isCustom() || this.selectedRateId !== u.rateId) return null;
    if (this.isPernoctaRate() && u.nights != null && this.nights !== u.nights) return null;
    return Number(u.price);
  }
  /**
   * Walk-in prefill by guest id. Ignored when the check-in fulfils a reservation: the guests come from
   * the unit (the reservation's responsible is NOT the guest unless assigned to the room).
   */
  private loadPrefillGuest(): void {
    if (!this._prefillGuestId || this._reservationId) return;
    this.catalog.guests.get(this._prefillGuestId).subscribe((res) => {
      const g = res.data;
      if (!g || this._reservationId) return;
      this.docType = g.documentType; this.docNumber = g.documentNumber; this.guestName = `${g.firstName} ${g.lastName ?? ''}`.trim(); this.phone = g.phone ?? '';
      this.foundGuestId = g.id;
      this.lookupDoc(); // debts + blacklist checks
    });
  }

  /**
   * Fase 2 · "Confirmar llegada": loads the guests ASSIGNED to the unit. The first one is the titular
   * (existing guest → foundGuestId + lookupDoc so debts/blacklist run), the rest are companions.
   * Without assigned guests the guest section stays empty with a notice.
   */
  private applyResvGuests(unitUid: string, guests: ResvGuest[]): void {
    this.resvGuestUnit = unitUid;
    const list = (guests ?? []).filter((g) => !!g.guestId || !!(g.documentNumber ?? '').trim() || !!`${g.firstName ?? ''}${g.lastName ?? ''}`.trim());
    // Reset the guest fields (the room may have changed to another unit).
    this.docType = 'DNI'; this.docNumber = ''; this.guestName = ''; this.phone = ''; this.nationality = ''; this.lastReniec = ''; this.reniecParts = null;
    this.foundGuestId = null; this.debts.set({ items: [], total: 0 }); this.blacklistInfo.set(null);
    this.addGuests.set([]);
    this.resvNoGuests.set(list.length === 0);
    if (!list.length) return;
    const [first, ...rest] = list;
    this.fillTitular(first);
    this.addGuests.set(rest.map((g) => {
      const doc = (g.documentNumber ?? '').trim();
      return { documentType: g.documentType || 'DNI', documentNumber: doc, name: `${g.firstName ?? ''} ${g.lastName ?? ''}`.trim(), phone: g.phone ?? '', notes: '', guestId: g.guestId ?? null, srcDoc: doc };
    }));
  }
  private fillTitular(g: ResvGuest): void {
    const doc = (g.documentNumber ?? '').trim();
    this.docType = g.documentType || 'DNI';
    this.docNumber = doc;
    this.guestName = `${g.firstName ?? ''} ${g.lastName ?? ''}`.trim();
    this.phone = g.phone ?? '';
    this.nationality = g.nationality ?? '';
    // Names already separated in the reservation: saved as first/last name if a new guest is created.
    if (doc && (g.firstName ?? '').trim()) this.reniecParts = { doc, firstName: g.firstName ?? '', lastName: g.lastName ?? '', fullName: this.guestName };
    if (doc) { this.lastReniec = doc; this.foundGuestId = g.guestId ?? null; this.lookupDoc(); return; }
    if (g.guestId) {
      // Assigned guest without document in the reservation: complete it from the catalog, then check.
      this.foundGuestId = g.guestId;
      this.catalog.guests.get(g.guestId).subscribe((res) => {
        const cg = res.data;
        if (!cg || this.docNumber) return;
        this.docType = cg.documentType; this.docNumber = cg.documentNumber;
        if (!this.guestName) this.guestName = `${cg.firstName} ${cg.lastName ?? ''}`.trim();
        if (!this.phone) this.phone = cg.phone ?? '';
        this.lookupDoc();
      });
    }
  }
  /** Prepago de la reserva que se descuenta de la tarifa (una sola vez, sin reingreso de caja). */
  creditoReserva(): number {
    if (!this.resvInfo()) return 0;
    if (this.creditCustom != null && this.resvCfg()?.repartoAbono?.permitirPersonalizado) {
      return Math.round(Math.max(0, Math.min(Number(this.creditCustom) || 0, this.creditoMax())) * 100) / 100;
    }
    return this.creditoSugerido();
  }
  /** Tope del abono en esta habitación: lo disponible de la reserva y el precio de la habitación. */
  creditoMax(): number {
    const ri = this.resvInfo();
    return ri ? Math.round(Math.min(ri.disponible, this.precioBase()) * 100) / 100 : 0;
  }
  /**
   * R1-B3 · Reparto proporcional (misma fórmula que el servidor): disponible × precio de esta
   * habitación / precio de las habitaciones aún por ingresar; la última toma todo lo disponible.
   */
  creditoSugerido(): number {
    const ri = this.resvInfo();
    if (!ri) return 0;
    let share: number;
    const thisW = ri.thisW ?? this.precioBase();
    if (ri.othersCount === 0) share = ri.disponible;
    else if (thisW + ri.othersW > 0.009) share = Math.round(((ri.disponible * thisW) / (thisW + ri.othersW)) * 100) / 100;
    else share = Math.round((ri.disponible / (ri.othersCount + 1)) * 100) / 100;
    return Math.min(share, this.creditoMax());
  }
  /**
   * Condiciones de ingreso (Políticas de reservas): por horas, personalizada y 1 noche exigen el pago
   * completo; solo varias noches puede ingresar con saldo, con el mínimo pagado configurado.
   */
  ingresoRegla(): { ok: boolean; saldoPermitido: boolean; minimo: number; texto: string } | null {
    if (!this.resvInfo()) return null;
    const cfg = this.resvCfg();
    const total = Math.round((this.precioBase() + this.totalProductos() + this.earlyCharge()) * 100) / 100;
    const pagado = Math.round((this.creditoReserva() + this.pays().reduce((a, p) => a + this.payNet(p), 0)) * 100) / 100;
    const varias = this.isPernoctaRate() && !this.isCustom() && this.nights >= (cfg?.variasNoches.nochesMinimas ?? 2);
    const exige = this.isCustom() ? (cfg?.ingreso.exigirPagoTotalPersonalizada ?? true)
      : !this.isPernoctaRate() ? (cfg?.ingreso.exigirPagoTotalHoras ?? true)
      : this.nights <= 1 ? (cfg?.ingreso.exigirPagoTotalUnaNoche ?? true)
      : !(cfg?.variasNoches.permitirSaldo ?? false);
    if (exige || !varias) {
      const ok = pagado >= total - 0.009;
      return { ok, saldoPermitido: false, minimo: total, texto: ok ? 'Pago completo: puede ingresar.' : `Debe completar el pago antes del ingreso (faltan S/ ${(total - pagado).toFixed(2)}).` };
    }
    const minimo = Math.round(total * (cfg?.variasNoches.minimoPagadoPct ?? 0)) / 100;
    const ok = pagado >= minimo - 0.009;
    return { ok, saldoPermitido: true, minimo, texto: ok ? `Varias noches: puede ingresar con saldo (pagado S/ ${pagado.toFixed(2)} de S/ ${total.toFixed(2)}).` : `Varias noches: debe tener pagado al menos S/ ${minimo.toFixed(2)} para ingresar con saldo.` };
  }

  readonly docTypes = DOC_TYPES;
  // Copia mutable: las comisiones POS se cargan desde Configuración Operativa (init).
  payTypes = PAY_TYPES.map((t) => ({ ...t }));

  readonly tab = signal<Tab>('huesped');
  /** Modo "Registrar Check-in" (F9/botón): sin habitación preseleccionada, foco en documento. */
  readonly blankMode = signal(false);
  @ViewChild('docInput') private docInput?: ElementRef<HTMLInputElement>;
  @ViewChild('ciScanInput') private ciScanInput?: ElementRef<HTMLInputElement>;
  readonly rates = signal<Rate[]>([]);
  readonly tiers = signal<ClientTier[]>([]);
  readonly freeRooms = signal<RoomMapItem[]>([]);
  readonly products = signal<Product[]>([]);
  readonly lines = signal<{ product: Product; quantity: number }[]>([]);
  readonly addGuests = signal<AddGuest[]>([]);
  readonly pays = signal<PayRow[]>([]);
  readonly debts = signal<Debts>({ items: [], total: 0 });
  readonly reniecBusy = signal(false);
  /** Última respuesta de RENIEC (nombres/apellidos separados) para guardar el titular correctamente. */
  private reniecParts: ReniecParts | null = null;
  readonly saving = signal(false);
  // Lista negra del titular (si aplica): dispara el modal de alerta y, en modo BLOQUEO, impide el check-in.
  readonly blacklistInfo = signal<{ name: string; reason: string; mode: string } | null>(null);
  foundGuestId: string | null = null;

  targetRoomId: string | null = null;
  docType = 'DNI';
  docNumber = '';
  guestName = '';
  phone = '';
  nationality = '';
  vehiclePlate = '';
  // Foto del documento físico (extranjeros): captura por cámara.
  @ViewChild('camVideo') camVideo?: ElementRef<HTMLVideoElement>;
  @ViewChild('fileInput') fileInput?: ElementRef<HTMLInputElement>;
  readonly docPhoto = signal<string | null>(null);
  readonly camActive = signal(false);
  readonly camError = signal('');
  private camStream: MediaStream | null = null;
  /** Documentos de extranjero (no DNI ni RUC): requieren nacionalidad + foto física. */
  isForeign(): boolean { return this.docType !== 'DNI' && this.docType !== 'RUC'; }
  selectedRateId: string | null = null;
  selectedTierId: string | null = null;
  checkoutAt = '';
  notes = '';
  prodSearch = '';
  categoryFilter: string | null = null;
  comprobante = false;
  readonly now = new Date();
  readonly nightOptions = [1, 2, 3, 5, 7];
  nights = 1;
  manualNights = false;
  finalPrice: number | null = null;
  // Tarifa personalizada + early check-in
  readonly CUSTOM_RATE = '__custom__';
  customPrice: number | null = null;
  applyEarly = false;
  earlyAmount: number | null = null;
  earlyCortesia = false;
  readonly rateOptions = computed<Rate[]>(() => [
    ...this.rates(),
    { id: this.CUSTOM_RATE, roomTypeId: '', label: 'Tarifa personalizada', durationMinutes: 0, price: 0, status: 'active' } as Rate,
  ]);
  isCustom(): boolean { return this.selectedRateId === this.CUSTOM_RATE; }

  private init(room: RoomMapItem): void {
    this.blankMode.set(false);
    this.tab.set('huesped');
    this.targetRoomId = room.id;
    this.docType = 'DNI'; this.docNumber = ''; this.guestName = ''; this.phone = ''; this.nationality = ''; this.vehiclePlate = ''; this.lastReniec = '';
    this.stopCamera(); this.docPhoto.set(null); this.camError.set('');
    this.selectedRateId = null; this.selectedTierId = null; this.checkoutAt = ''; this.notes = '';
    this.customPrice = null; this.applyEarly = false; this.finalPrice = null;
    this.earlyAmount = null; this.earlyCortesia = false;
    this.prodSearch = ''; this.categoryFilter = null; this.comprobante = false;
    this.nights = 1; this.manualNights = false; this.finalPrice = null;
    this.lines.set([]); this.addGuests.set([]); this.pays.set([]); this.debts.set({ items: [], total: 0 }); this.foundGuestId = null; this.blacklistInfo.set(null);
    this.reniecParts = null; this.resvGuestUnit = null; this.resvNoGuests.set(false);

    this.loadCommissions();
    this.catalog.rates.list({ roomTypeId: room.roomType.id }).subscribe((res) => { this.rates.set(res.data ?? []); this.applyResvUnit(); });
    this.catalog.clientTiers.list({ pageSize: 100, sortBy: 'name' }).subscribe((res) => this.tiers.set(res.data ?? []));
    this.inventory.products.list({ pageSize: 300, status: 'active', area: 'RECEPTION' }).subscribe((res) => this.products.set(res.data ?? []));
    this.ops.map().subscribe((res) => this.freeRooms.set((res.data ?? []).filter((r) => r.status === 'FREE' || r.id === room.id)));

    this.loadPrefillGuest();
    this.loadReservation();
  }

  /**
   * F9 / botón "Check-in": abre el modal SIN habitación preseleccionada. El campo Habitación
   * arranca vacío (solo disponibles), no se autoselecciona tarifa y el foco va a Documento
   * para teclear o recibir la lectura de la Zebra DS2278.
   */
  openBlank(): void {
    this._room = null;
    this.initBlank();
    this.visible = true;
    this.visibleChange.emit(true);
  }

  private initBlank(): void {
    this.blankMode.set(true);
    this.tab.set('huesped');
    this.targetRoomId = null;
    this.docType = 'DNI'; this.docNumber = ''; this.guestName = ''; this.phone = ''; this.nationality = ''; this.vehiclePlate = ''; this.lastReniec = '';
    this.stopCamera(); this.docPhoto.set(null); this.camError.set('');
    this.selectedRateId = null; this.selectedTierId = null; this.checkoutAt = ''; this.notes = '';
    this.customPrice = null; this.applyEarly = false; this.finalPrice = null;
    this.earlyAmount = null; this.earlyCortesia = false;
    this.prodSearch = ''; this.categoryFilter = null; this.comprobante = false;
    this.nights = 1; this.manualNights = false;
    this.lines.set([]); this.addGuests.set([]); this.pays.set([]); this.debts.set({ items: [], total: 0 });
    this.foundGuestId = null; this.blacklistInfo.set(null); this._reservationId = null; this._resvUnitId = null; this._prefillGuestId = null; this.resvGuestUnit = null; this.resvNoGuests.set(false); this.reniecParts = null; this.resvInfo.set(null); this.resvUnit.set(null); this.resvPrefilled = false;
    // Sin habitación → sin tarifas hasta que se elija una (no hay autoselección de tarifa).
    this.rates.set([]);
    this.loadCommissions();
    this.catalog.clientTiers.list({ pageSize: 100, sortBy: 'name' }).subscribe((res) => this.tiers.set(res.data ?? []));
    this.inventory.products.list({ pageSize: 300, status: 'active', area: 'RECEPTION' }).subscribe((res) => this.products.set(res.data ?? []));
    // El selector muestra ÚNICAMENTE habitaciones disponibles.
    this.ops.map().subscribe((res) => this.freeRooms.set((res.data ?? []).filter((r) => r.status === 'FREE')));
    // Foco automático en Número de documento (listo para teclear o para la Zebra DS2278).
    setTimeout(() => this.docInput?.nativeElement.focus(), 350);
  }

  /** Cambia de pestaña; al entrar a Venta, enfoca el buscador para escanear con la Zebra sin clic. */
  setTab(t: Tab): void {
    this.tab.set(t);
    if (t === 'venta') setTimeout(() => this.ciScanInput?.nativeElement.focus(), 120);
  }

  /**
   * Escaneo en la pestaña Venta del check-in. La Zebra NO necesita enviar Enter: con cada cambio del
   * buscador se espera un breve lapso a que se complete el código y, si coincide EXACTO, se agrega +1;
   * si ya está, aumenta la cantidad. Tras cada lectura limpia el buscador y devuelve el foco.
   */
  onCiSearchInput(v: string): void {
    this.prodSearch = v;
    const code = v.trim();
    if (!code) return;
    // Coincidencia EXACTA inmediata: al completar el código se agrega +1 y se limpia. Sin depender de Enter.
    this.tryExactAddCi(code);
  }
  /** Enter (si la Zebra lo envía): agrega de inmediato. No duplica: si ya se agregó, el campo está vacío. */
  onScanCheckin(): void {
    const code = this.prodSearch.trim();
    if (!code) return;
    if (!this.tryExactAddCi(code) && /^\d{8,}$/.test(code)) this.messages.add({ severity: 'warn', summary: 'No encontrado', detail: `Sin producto con el código "${code}".` });
  }
  /** Coincidencia EXACTA (código de barras o SKU) → agrega/incrementa. Devuelve true si consumió el código. */
  private tryExactAddCi(code: string): boolean {
    const target = this.products().find((p) => this.codesOf(p).some((c) => c.trim() === code))
      ?? this.products().find((p) => (p.sku ?? '').trim().toLowerCase() === code.toLowerCase());
    if (!target) return false; // no es un código exacto: queda como búsqueda/filtro manual
    if (target.stock <= 0) { this.messages.add({ severity: 'warn', summary: 'Sin stock', detail: `${target.name}: sin stock disponible.` }); this.prodSearch = ''; this.refocusCiScan(); return true; }
    this.addProduct(target); // agrega o incrementa cantidad
    this.messages.add({ severity: 'success', summary: 'Escaneado', detail: `${target.name} · S/ ${Number(target.salePrice).toFixed(2)}` });
    this.prodSearch = '';
    this.refocusCiScan();
    return true;
  }
  private refocusCiScan(): void { setTimeout(() => { const el = this.ciScanInput?.nativeElement; if (el) { el.value = ''; el.focus(); } }, 0); }
  /** Todos los códigos de barras del producto (usa `barcodes`; cae al legacy `barcode` si aplica). */
  private codesOf(p: Product): string[] { return p.barcodes ?? (p.barcode ? [p.barcode] : []); }

  /**
   * Al cambiar la habitación destino ("Cambiar a"), las tarifas dependen del tipo de la
   * nueva habitación: se recargan filtradas por su roomType y se limpia la selección.
   */
  onTargetRoomChange(): void {
    const target = this.freeRooms().find((r) => r.id === this.targetRoomId);
    if (!target) return;
    this.selectedRateId = null; this.finalPrice = null; this.customPrice = null;
    this.rates.set([]);
    this.catalog.rates.list({ roomTypeId: target.roomType.id }).subscribe((res) => { this.rates.set(res.data ?? []); this.applyResvUnit(); });
    // Otra habitación: se vuelve a ubicar la habitación de la reserva que le corresponde.
    if (this._reservationId) this.loadReservation();
  }

  /** Busca el huésped por documento: autocompleta nombre/teléfono y carga deudas. */
  lookupDoc(): void {
    const doc = this.docNumber.trim();
    if (!doc) { this.debts.set({ items: [], total: 0 }); this.foundGuestId = null; this.blacklistInfo.set(null); return; }
    this.http.get<ApiResponse<{ guest: { id: string; firstName: string; lastName?: string | null; phone?: string | null; blacklisted?: boolean; blacklistReason?: string | null; blacklistMode?: string } | null; debts: Debts }>>(
      `${this.apiUrl}/guests-lookup`, { params: { documentNumber: doc } },
    ).subscribe((res) => {
      const g = res.data?.guest;
      this.foundGuestId = g?.id ?? null;
      if (g) {
        if (!this.guestName) this.guestName = `${g.firstName} ${g.lastName ?? ''}`.trim();
        if (!this.phone && g.phone) this.phone = g.phone;
        // Lista negra: al reconocer al cliente por su documento, salta el modal de alerta.
        if (g.blacklisted) this.blacklistInfo.set({ name: `${g.firstName} ${g.lastName ?? ''}`.trim(), reason: g.blacklistReason || 'Sin motivo registrado', mode: g.blacklistMode || 'AVISO' });
        else this.blacklistInfo.set(null);
      } else {
        this.blacklistInfo.set(null);
      }
      this.debts.set(res.data?.debts ?? { items: [], total: 0 });
    });
  }

  /** Consulta RENIEC por DNI y autocompleta el nombre del huésped. */
  /** Guard para no reconsultar RENIEC el mismo DNI mientras se sigue escribiendo. */
  private lastReniec = '';
  /**
   * Al terminar de escribir el documento: si es DNI y ya tiene 8 dígitos, consulta
   * automáticamente RENIEC (nombre) y el registro local (deudas / huésped conocido).
   */
  onDocInput(): void {
    const doc = (this.docNumber || '').trim();
    // Protección Zebra/EAN-13: 13 dígitos NO son un documento de identidad (DNI=8, RUC=11).
    // Evita que el escaneo de un producto en el campo de documento se registre como DNI.
    // No se aplica a 8 dígitos (un EAN-8 comparte longitud con el DNI y sería ambiguo).
    if (/^\d{13}$/.test(doc)) {
      this.docNumber = '';
      this.lastReniec = '';
      this.messages.add({ severity: 'warn', summary: 'Código no válido', detail: 'Código no válido para documento de identidad.' });
      return;
    }
    if (this.docType === 'DNI' && /^\d{8}$/.test(doc)) {
      if (doc !== this.lastReniec && !this.reniecBusy()) {
        this.lastReniec = doc;
        this.lookupDoc();
        this.reniec();
      }
    } else {
      this.lastReniec = '';
    }
  }

  reniec(): void {
    const doc = this.docNumber.trim();
    if (this.docType !== 'DNI' || !/^\d{8}$/.test(doc)) {
      this.messages.add({ severity: 'warn', summary: 'DNI inválido', detail: 'Ingresa un DNI de 8 dígitos.' });
      return;
    }
    this.reniecBusy.set(true);
    this.http.get<ApiResponse<{ firstName: string; lastName: string; fullName: string; documentNumber: string }>>(
      `${this.apiUrl}/reniec/dni`, { params: { numero: doc } },
    ).subscribe({
      next: (res) => {
        this.reniecBusy.set(false);
        const d = res.data;
        if (d) {
          this.guestName = d.fullName || `${d.firstName} ${d.lastName}`.trim();
          // Se recuerda la separación de RENIEC para guardar nombres y apellidos por separado.
          this.reniecParts = { doc, firstName: d.firstName ?? '', lastName: d.lastName ?? '', fullName: this.guestName };
          this.messages.add({ severity: 'success', summary: 'RENIEC', detail: this.guestName });
        }
      },
      error: (e: HttpErrorResponse) => {
        this.reniecBusy.set(false);
        this.messages.add({ severity: 'error', summary: 'RENIEC', detail: e.error?.error?.message ?? 'No se pudo consultar el DNI.' });
      },
    });
  }

  // --- Foto del documento físico (extranjeros) por cámara ---
  onDocTypeChange(): void {
    // DNI/RUC no requieren foto ni nacionalidad → se limpian.
    if (!this.isForeign()) { this.stopCamera(); this.docPhoto.set(null); this.camError.set(''); this.nationality = ''; }
  }
  async startCamera(): Promise<void> {
    this.camError.set(''); this.docPhoto.set(null);
    try {
      this.camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      this.camActive.set(true);
      setTimeout(() => { if (this.camVideo && this.camStream) { this.camVideo.nativeElement.srcObject = this.camStream; this.camVideo.nativeElement.play().catch(() => undefined); } }, 60);
    } catch {
      this.camActive.set(false);
      this.camError.set('No se pudo acceder a la cámara. Revisa los permisos del navegador.');
    }
  }
  takePhoto(): void {
    const v = this.camVideo?.nativeElement;
    if (!v || !v.videoWidth) return;
    const scale = Math.min(1, 900 / v.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    this.docPhoto.set(canvas.toDataURL('image/jpeg', 0.65));
    this.stopCamera();
  }
  retakePhoto(): void { this.docPhoto.set(null); }
  stopCamera(): void {
    if (this.camStream) { this.camStream.getTracks().forEach((t) => t.stop()); this.camStream = null; }
    this.camActive.set(false);
  }
  /** La cámara en vivo (getUserMedia) solo funciona en HTTPS/localhost. En HTTP se usa subir foto. */
  hasCamera(): boolean { return typeof navigator !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
  pickFile(): void { this.fileInput?.nativeElement.click(); }
  onFileSelected(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 900 / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (ctx) { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); this.docPhoto.set(canvas.toDataURL('image/jpeg', 0.65)); }
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  // --- Pernoctación / noches de estadía ---
  isPernocta(r: Rate): boolean {
    // La pernoctación la define el flag (el sistema obvia la duración listada). El texto
    // queda como respaldo solo para tarifas antiguas sin el flag.
    return !!r.pernocta || /hotelero|pernocta|pernoctaci/i.test(r.label);
  }
  selectedRate(): Rate | undefined {
    return this.rates().find((r) => r.id === this.selectedRateId);
  }
  isPernoctaRate(): boolean {
    const r = this.selectedRate();
    return !!r && this.isPernocta(r);
  }
  ratePrice(): number {
    return Number(this.selectedRate()?.price ?? 0);
  }
  readonly CUTOFF_HOUR = 12; // hora de corte de pernoctación (12:00)
  /**
   * Salida de pernoctación: hora fija de corte (12:00). Si ingresa después del corte, sale
   * mañana; si ingresa hasta el corte sin early, sale hoy; con early, sale mañana. Cada
   * noche adicional suma un día.
   */
  checkoutDate(): Date {
    const d = new Date(this.now);
    const tod = d.getHours() + d.getMinutes() / 60;
    const offset = tod > this.CUTOFF_HOUR ? 1 : (this.applyEarly ? 1 : 0);
    d.setDate(d.getDate() + offset + (this.nights - 1));
    d.setHours(this.CUTOFF_HOUR, 0, 0, 0);
    return d;
  }
  setNights(n: number): void {
    this.nights = n;
    this.manualNights = false;
    this.recomputeNights();
  }
  recomputeNights(): void {
    this.finalPrice = this.resvPrecioPactado() ?? Math.round(this.nights * this.ratePrice() * 100) / 100;
    this.syncCheckoutInput(this.checkoutDate());
  }
  private syncCheckoutInput(out: Date): void {
    const pad = (n: number): string => String(n).padStart(2, '0');
    this.checkoutAt = `${out.getFullYear()}-${pad(out.getMonth() + 1)}-${pad(out.getDate())}T${pad(out.getHours())}:${pad(out.getMinutes())}`;
  }

  onRate(): void {
    this.applyEarly = false;
    if (this.isCustom()) {
      // Tarifa personalizada: el usuario define salida y precio.
      this.finalPrice = null;
      this.customPrice = this.customPrice ?? 0;
      if (!this.checkoutAt) this.syncCheckoutInput(new Date(Date.now() + 60 * 60_000));
      return;
    }
    const rate = this.selectedRate();
    if (!rate) return;
    if (this.isPernocta(rate)) {
      // Pernoctación = hasta la próxima hora de corte (1). No se deriva de la duración.
      this.nights = 1;
      this.manualNights = false;
      this.recomputeNights();
    } else {
      this.finalPrice = null;
      this.syncCheckoutInput(new Date(Date.now() + rate.durationMinutes * 60_000));
    }
  }

  /** Duración estimada (texto) entre ahora y la salida elegida (tarifa personalizada). */
  customDurationLabel(): string {
    if (!this.checkoutAt) return '—';
    const mins = Math.max(0, Math.round((new Date(this.checkoutAt).getTime() - Date.now()) / 60_000));
    const h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? `${h} hora${h === 1 ? '' : 's'}${m ? ' ' + m + ' min' : ''}` : `${m} min`;
  }
  rateLabel(): string { return this.isCustom() ? 'Tarifa personalizada' : (this.rates().find((r) => r.id === this.selectedRateId)?.label ?? '—'); }
  precioBase(): number {
    if (this.isCustom()) return this.customPrice ?? 0;
    const rate = this.rates().find((r) => r.id === this.selectedRateId);
    if (!rate) return 0;
    // Pernoctación: usa el precio final (noches × tarifa, editable).
    if (this.isPernocta(rate) && this.finalPrice != null) return this.finalPrice;
    // Reserva por horas con la misma tarifa: precio pactado (el servidor aplica el mismo).
    const pactado = this.resvPrecioPactado();
    if (pactado != null) return pactado;
    const tier = this.tiers().find((t) => t.id === this.selectedTierId);
    const disc = tier ? Number(tier.discountPercent) : 0;
    return Math.round(Number(rate.price) * (1 - disc / 100) * 100) / 100;
  }

  // Productos
  categoryOptions(): string[] { return [...new Set(this.products().map((p) => p.category?.name).filter((c): c is string => !!c))].sort(); }
  filteredProducts(): Product[] {
    const q = this.prodSearch.toLowerCase().trim();
    return this.products()
      .filter((p) => {
        const matchesText = !q || p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q) || this.codesOf(p).some((c) => c.toLowerCase().includes(q));
        return matchesText && (!this.categoryFilter || p.category?.name === this.categoryFilter);
      })
      .sort((a, b) => (a.sku ?? '').localeCompare(b.sku ?? '')); // orden por código, no alfabético
  }
  addProduct(p: Product): void {
    const ex = this.lines().find((l) => l.product.id === p.id);
    if (ex) { if (ex.quantity < p.stock) ex.quantity += 1; this.lines.set([...this.lines()]); }
    else this.lines.set([...this.lines(), { product: p, quantity: 1 }]);
  }
  removeLine(id: string): void { this.lines.set(this.lines().filter((l) => l.product.id !== id)); }
  touch(): void { this.lines.set([...this.lines()]); }
  totalProductos(): number { return this.lines().reduce((a, l) => a + Number(l.product.salePrice) * l.quantity, 0); }

  // Huéspedes adicionales
  addGuest(): void { this.addGuests.set([...this.addGuests(), { documentType: 'DNI', documentNumber: '', name: '', phone: '', notes: '' }]); }
  removeGuest(i: number): void { const n = [...this.addGuests()]; n.splice(i, 1); this.addGuests.set(n); }

  // Pagos.
  // El "monto" de cada método es BRUTO: lo que el cliente paga en ese medio, ya incluida
  // la comisión. La parte que cubre la cuenta (neto) = monto / (1 + comisión%). Así el total
  // pagado cubre la cuenta + la comisión POS y no queda un pendiente fantasma.
  payMeta(type: string): (typeof PAY_TYPES)[number] { return this.payTypes.find((t) => t.value === type) ?? this.payTypes[0]; }

  /** Carga las comisiones POS desde Configuración Operativa (fuente única por sucursal). */
  private loadCommissions(): void {
    this.http.get<ApiResponse<{ commissionsEnabled: boolean; pos: Record<string, { enabled: boolean; pct: number }> }>>(`${this.apiUrl}/operations-config`).subscribe((res) => {
      const c = res.data;
      const on = !!c?.commissionsEnabled;
      const pos = c?.pos ?? {};
      const pct = (k: string) => (on && pos[k]?.enabled ? pos[k].pct : 0);
      const map: Record<string, number> = {
        CASH: 0,
        CARD_CREDIT: pct('credit'),
        CARD_DEBIT: pct('debit'),
        TRANSFER: pct('transfer'),
        YAPE: pct('yape'),
        PLIN: pct('plin'),
      };
      this.payTypes = PAY_TYPES.map((t) => ({ ...t, commission: map[t.value] ?? 0 }));
    });
  }
  private payNet(p: PayRow): number { const c = this.payMeta(p.type).commission; return (p.amount || 0) / (1 + c / 100); }
  private sumNetExcept(idx: number): number { return this.pays().reduce((a, p, i) => (i === idx ? a : a + this.payNet(p)), 0); }
  private grossFor(remainingNet: number, comm: number): number { return Math.max(0, Math.round(remainingNet * (1 + comm / 100) * 100) / 100); }

  addPay(): void {
    const remainingNet = Math.max(0, this.baseTotal() - this.pays().reduce((a, p) => a + this.payNet(p), 0));
    this.pays.set([...this.pays(), { type: 'CASH', amount: Math.round(remainingNet * 100) / 100, received: null, reference: '', notes: '' }]);
  }
  removePay(i: number): void { const n = [...this.pays()]; n.splice(i, 1); this.pays.set(n); }

  /** Al cambiar el TIPO, se ajusta el monto (bruto) para que, con su comisión, cubra lo que falta. */
  onPayType(i: number): void {
    const rows = this.pays();
    if (!rows[i]) return;
    rows[i].amount = this.grossFor(this.baseTotal() - this.sumNetExcept(i), this.payMeta(rows[i].type).commission);
    this.pays.set([...rows]);
  }
  /** Al cambiar el monto de un método, el último método absorbe (en bruto) el neto restante. */
  onPayAmount(i: number, val: number | string | null): void {
    const rows = this.pays();
    if (rows[i]) rows[i].amount = Number(val) || 0;
    this.redistribute(i);
  }
  private redistribute(editedIndex: number): void {
    const rows = this.pays();
    if (rows.length < 2) return;
    const last = rows.length - 1;
    if (editedIndex === last) return; // se respeta el valor manual del último
    rows[last].amount = this.grossFor(this.baseTotal() - this.sumNetExcept(last), this.payMeta(rows[last].type).commission);
  }
  /** Cargo manual de early check-in (0 si es cortesía o no aplica). */
  earlyCharge(): number { return this.isPernoctaRate() && this.applyEarly && !this.earlyCortesia ? Math.max(0, this.earlyAmount || 0) : 0; }
  onEarlyCortesia(): void { if (this.earlyCortesia) this.earlyAmount = 0; }
  /** Lo que cobra recepción ahora: tarifa − prepago de la reserva + productos + early. */
  baseTotal(): number { return Math.round((this.precioBase() - this.creditoReserva() + this.totalProductos() + this.earlyCharge()) * 100) / 100; }
  // Comisión = parte del bruto que corresponde a la comisión (monto − neto).
  commissionTotal(): number { return Math.round(this.pays().reduce((a, p) => a + ((p.amount || 0) - this.payNet(p)), 0) * 100) / 100; }
  totalAPagar(): number { return Math.round((this.baseTotal() + this.commissionTotal()) * 100) / 100; }
  totalPagado(): number { return Math.round(this.pays().reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100; }
  pendiente(): number { return Math.round((this.totalAPagar() - this.totalPagado()) * 100) / 100; }
  vuelto(p: PayRow): number { return Math.max(0, Math.round(((p.received ?? 0) - (p.amount || 0)) * 100) / 100); }

  nextTab(): void {
    const order: Tab[] = ['huesped', 'adicionales', 'venta', 'pago'];
    const next = order[Math.min(order.length - 1, order.indexOf(this.tab()) + 1)];
    this.setTab(next);
  }
  onVisibleChange(value: boolean): void { if (!value) this.stopCamera(); this.visible = value; this.visibleChange.emit(value); }

  confirm(): void {
    // En modo "Registrar Check-in" (F9) no hay habitación previa: exige elegir una disponible.
    if (!this.room && !this.targetRoomId) { this.tab.set('huesped'); this.messages.add({ severity: 'warn', summary: 'Falta habitación', detail: 'Selecciona la habitación disponible.' }); return; }
    if (!this.selectedRateId) { this.tab.set('huesped'); this.messages.add({ severity: 'warn', summary: 'Falta tarifa', detail: 'Selecciona una tarifa.' }); return; }
    if (this.isCustom() && (!this.checkoutAt || this.customPrice == null)) { this.tab.set('huesped'); this.messages.add({ severity: 'warn', summary: 'Tarifa personalizada', detail: 'Indica la fecha de salida y el precio a cobrar.' }); return; }
    if (!this.docNumber || !this.guestName) { this.tab.set('huesped'); this.messages.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Completa documento y nombre del huésped.' }); return; }
    // Lista negra con BLOQUEO total: no se permite el check-in (el backend también lo impide).
    if (this.blacklistInfo()?.mode === 'BLOQUEO') {
      this.tab.set('huesped');
      this.messages.add({ severity: 'error', summary: 'Cliente bloqueado', detail: 'Este cliente está en lista negra con bloqueo total. No se permite el check-in.' });
      return;
    }
    // Extranjeros: nacionalidad obligatoria. La foto del documento físico es OPCIONAL.
    if (this.isForeign() && !this.nationality.trim()) {
      this.tab.set('huesped'); this.messages.add({ severity: 'warn', summary: 'Falta nacionalidad', detail: 'Ingresa la nacionalidad del huésped extranjero.' }); return;
    }
    // Early Check-in: si se aplica y no es cortesía, exige un monto para que el cargo
    // quede registrado (antes quedaba la nota pero sin sumar el cargo).
    if (this.isPernoctaRate() && this.applyEarly && !this.earlyCortesia && (this.earlyAmount || 0) <= 0) {
      this.tab.set('pago');
      this.messages.add({ severity: 'warn', summary: 'Early Check-in', detail: 'Ingresa el monto del Early Check-in o márcalo como cortesía.' });
      return;
    }
    // La referencia (código/voucher) es OPCIONAL para los pagos virtuales.
    // Debe registrarse el pago del cliente antes de confirmar.
    // Check-in de una reserva: condiciones de ingreso de las Políticas (sin autorización que las omita).
    const regla = this.ingresoRegla();
    if (regla && !regla.ok) {
      this.tab.set('pago'); this.messages.add({ severity: 'warn', summary: 'Condiciones de ingreso', detail: regla.texto, life: 8000 }); return;
    }
    if (!regla?.saldoPermitido && this.totalAPagar() > 0 && this.totalPagado() <= 0) {
      this.tab.set('pago'); this.messages.add({ severity: 'warn', summary: 'Falta el pago', detail: 'Agrega el método e ingresa con cuánto paga el cliente.' }); return;
    }
    // Efectivo: exige "con cuánto paga el cliente" (recibido) y que cubra el monto a cobrar.
    const badCash = this.pays().find((p) => this.payMeta(p.type).value === 'CASH' && (p.amount || 0) > 0 && (p.received == null || p.received < (p.amount || 0)));
    if (badCash) { this.tab.set('pago'); this.messages.add({ severity: 'warn', summary: 'Falta el efectivo recibido', detail: 'Ingresa con cuánto paga el cliente (debe cubrir el monto a cobrar).' }); return; }
    // Pagos virtuales (no efectivo): el código de verificación/operación es OBLIGATORIO.
    const badRef = this.pays().find((p) => this.payMeta(p.type).value !== 'CASH' && (p.amount || 0) > 0 && !p.reference.trim());
    if (badRef) { this.tab.set('pago'); this.messages.add({ severity: 'warn', summary: 'Falta código de verificación', detail: 'Los pagos con Yape, Plin, Transferencia o Tarjeta requieren el código de operación.' }); return; }

    this.saving.set(true);
    // 1. Resolver los huéspedes adicionales y luego check-in. Un acompañante asignado en la reserva (guestId,
    //    documento sin editar) se usa tal cual; el resto se busca por documento antes de crearlo (evita el
    //    error de documento duplicado cuando el huésped ya existe en el catálogo).
    const resolves: Observable<string | null>[] = this.addGuests()
      .filter((g) => g.documentNumber.trim() || (g.guestId && !g.srcDoc))
      .map((g) => {
        const doc = g.documentNumber.trim();
        if (g.guestId && doc === (g.srcDoc ?? '')) return of(g.guestId);
        return this.http.get<ApiResponse<{ guest: LookupGuest | null }>>(`${this.apiUrl}/guests-lookup`, { params: { documentNumber: doc } }).pipe(
          switchMap((lk) => {
            const found = lk.data?.guest?.id;
            if (found) return of(found);
            return this.catalog.guests
              .create({ documentType: g.documentType, documentNumber: doc, firstName: g.name || doc, lastName: '', phone: g.phone || undefined } as never)
              .pipe(map((r) => (r as { data?: { id: string } } | null)?.data?.id ?? null));
          }),
        );
      });
    forkJoin(resolves.length ? resolves : [of(null)]).subscribe({
      next: (res) => {
        // Sin duplicados y sin repetir al titular como acompañante.
        const addIds = [...new Set(res.filter((x): x is string => !!x && x !== this.foundGuestId))];
        this.doCheckIn(addIds);
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.tab.set('huesped');
        this.messages.add({ severity: 'error', summary: 'Huésped adicional', detail: err.error?.error?.message ?? 'No se pudo registrar un huésped adicional.' });
      },
    });
  }

  private doCheckIn(additionalGuestIds: string[]): void {
    const custom = this.isCustom();
    this.lastAddlGuestIds = additionalGuestIds;
    const input: CheckInInput = {
      roomId: this.targetRoomId ?? this.room!.id,
      rateId: custom ? undefined : this.selectedRateId!,
      customRateReason: custom && this.blockAuthReason.trim() ? this.blockAuthReason.trim() : undefined,
      tierId: this.selectedTierId ?? null,
      additionalGuestIds,
      adults: 1 + additionalGuestIds.length,
      children: 0,
      vehiclePlate: this.vehiclePlate || undefined,
      notes: this.notes || undefined,
      nights: this.isPernoctaRate() ? this.nights : undefined,
      priceOverride: custom ? (this.customPrice ?? 0) : (this.isPernoctaRate() && this.finalPrice != null ? this.finalPrice : undefined),
      earlyCheckin: this.isPernoctaRate() && this.applyEarly ? true : undefined,
      customCheckoutAt: custom && this.checkoutAt ? new Date(this.checkoutAt).toISOString() : undefined,
      reservationId: this.reservationId ?? undefined,
    };
    // Si el documento ya existe en la BD, usamos su id; si no, creamos huésped nuevo.
    if (this.foundGuestId) {
      input.guestId = this.foundGuestId;
      // El huésped puede haber cambiado de teléfono: actualizamos el dato del registro
      // existente (antes se quedaba el teléfono anterior).
      if (this.phone.trim()) {
        this.catalog.guests.update(this.foundGuestId, { phone: this.phone.trim() } as never).subscribe({ error: () => {} });
      }
    } else {
      // Nombres y apellidos por separado cuando vienen de RENIEC sin editar (antes: todo en firstName).
      const names = namesForSave(this.guestName, this.docNumber, this.docType === 'DNI' ? this.reniecParts : null);
      input.newGuest = { documentType: this.docType as never, documentNumber: this.docNumber, firstName: names.firstName, lastName: names.lastName, phone: this.phone || '', email: '', nationality: this.nationality.trim() || undefined, documentPhotoUrl: this.docPhoto() || undefined };
    }
    // R1-B3 · Reserva: el cobro viaja en la MISMA operación; el servidor arma el saldo de la tarifa
    // (precio − abono), reparte el abono y valida las condiciones de ingreso antes de ocupar.
    const resvMode = !!this.reservationId;
    if (resvMode) {
      input.reservationCredit = this.creditCustom != null && this.resvCfg()?.repartoAbono?.permitirPersonalizado ? this.creditoReserva() : undefined;
      input.sale = {
        items: [
          ...(this.earlyCharge() > 0 ? [{ description: 'Early Check-in', unitPrice: this.earlyCharge(), quantity: 1 }] : []),
          ...this.lines().map((l) => ({ productId: l.product.id, quantity: l.quantity })),
        ],
        payments: this.pays().filter((p) => (p.amount || 0) > 0).map((p) => ({ method: this.payMeta(p.type).backend, amount: Math.round(this.payNet(p) * 100) / 100, reference: p.reference?.trim() || undefined })),
        sourceArea: 'RECEPTION',
        opToken: this.checkinOpToken ||= `ci-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    this.ops.checkIn(input).subscribe({
      next: (res) => {
        const stay = res.data as (Stay & { reservationCreditApplied?: number; saleId?: string | null; saleError?: string | null }) | undefined;
        if (resvMode && stay?.id) {
          this.checkinOpToken = '';
          const paid = (input.sale?.payments.length ?? 0) > 0;
          this.waNotify = { stayId: stay.id, sale: false, vuelto: !stay.saleId || this.cashVuelto() <= 0, sent: false };
          this.afterCheckin(stay.id);
          this.markWaStep('sale');
          if (stay.saleError) {
            this.messages.add({
              severity: 'error', sticky: true, summary: '⚠ Cobro NO registrado',
              detail: `La habitación quedó ocupada, pero el cobro no se guardó: ${stay.saleError}. Regístralo desde la estancia (Ticket/Vender) para que figure en la caja.`,
            });
            this.finish('Habitación ocupada — FALTA registrar el cobro.');
          } else {
            this.finish(!stay.saleId ? 'Habitación ocupada. Tarifa cubierta con el abono de la reserva.' : paid ? 'Habitación ocupada. Pago registrado.' : 'Habitación ocupada. Saldo pendiente de cobro.');
          }
          return;
        }
        // El servidor ya registró la parte prepagada de la tarifa (venta RESERVA); aquí va solo el saldo.
        const credit = Math.round(Number(stay?.reservationCreditApplied ?? 0) * 100) / 100;
        const tarifaSaldo = Math.max(0, Math.round((this.precioBase() - credit) * 100) / 100);
        const items = [
          ...(tarifaSaldo > 0 || credit <= 0 ? [{ description: `Tarifa: ${this.rateLabel()}${credit > 0 ? ' · saldo' : ''}`, unitPrice: tarifaSaldo, quantity: 1 }] : []),
          ...(this.earlyCharge() > 0 ? [{ description: 'Early Check-in', unitPrice: this.earlyCharge(), quantity: 1 }] : []),
          ...this.lines().map((l) => ({ productId: l.product.id, quantity: l.quantity })),
        ];
        // La comisión POS (5% tarjeta) NO se registra como ingreso: el campo muestra el bruto (lo que
        // se cobra en el POS), pero al sistema se envía el NETO (payNet) sin la comisión.
        const payments = this.pays().filter((p) => (p.amount || 0) > 0).map((p) => ({ method: this.payMeta(p.type).backend, amount: Math.round(this.payNet(p) * 100) / 100, reference: p.reference?.trim() || undefined }));
        // Se registra SIEMPRE el cargo de la estancia (deja rastro en el folio), con o sin pago.
        if (stay?.id && items.length === 0 && payments.length === 0) {
          // Tarifa cubierta por completo con el prepago de la reserva y sin consumos: nada que cobrar.
          this.waNotify = { stayId: stay.id, sale: false, vuelto: true, sent: false };
          this.afterCheckin(stay.id);
          this.markWaStep('sale');
          this.finish('Habitación ocupada. Tarifa cubierta con el prepago de la reserva.');
        } else if (stay?.id) {
          // WhatsApp del check-in: se envían apenas el cobro y el vuelto quedan registrados.
          this.waNotify = { stayId: stay.id, sale: false, vuelto: this.cashVuelto() <= 0, sent: false };
          this.afterCheckin(stay.id); // modal de vuelto (si aplica) → vista previa de la Comanda de Bienvenida
          this.finance.createSale({ stayId: stay.id, items, payments, sourceArea: 'RECEPTION' }).subscribe({
            next: () => {
              this.markWaStep('sale');
              this.finish(payments.length ? 'Habitación ocupada. Pago registrado.' : 'Habitación ocupada. Cargo pendiente de cobro.');
            },
            error: (e: HttpErrorResponse) => {
              this.markWaStep('sale');
              // El check-in ya ocupó la habitación, pero el cargo/pago NO se registró. NO lo ocultamos:
              // aviso persistente para que recepción lo cobre desde la estancia (si no, queda deuda oculta).
              this.messages.add({
                severity: 'error', sticky: true, summary: '⚠ Cargo NO registrado',
                detail: `La habitación quedó ocupada, pero el cobro no se guardó: ${e.error?.error?.message ?? 'error'}. Registra el cargo desde la estancia (botón Ticket/Vender) para que figure en la caja.`,
              });
              this.finish('Habitación ocupada — FALTA registrar el cargo.');
            },
          });
        } else {
          this.finish('Habitación ocupada.');
        }
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        const msg = err.error?.error?.message ?? 'No se pudo registrar el check-in.';
        // R1-B3 · Choque con una reserva: modal obligatorio con las alternativas permitidas.
        const det = err.error?.error?.details as ReservationHoldConflict | undefined;
        if (err.status === 409 && det?.type === 'RESERVATION_HOLD') {
          this.holdConflict.set(det);
          return;
        }
        // Bloqueo de tarifa personalizada: si el usuario puede autorizar, ofrecer autorización con motivo.
        if (err.status === 403 && /tarifa personalizada bloqueada/i.test(msg) && this.canAuthorizeCustomRate() && !this.blockAuthReason.trim()) {
          this.blockAuthVisible = true;
          return;
        }
        this.blockAuthReason = '';
        this.messages.add({ severity: 'error', summary: 'Error', detail: msg });
      },
    });
  }

  /** R1-B3 · Reserva resuelta en el modal: se reintenta el check-in con los mismos datos. */
  onConflictResolved(): void {
    this.holdConflict.set(null);
    this.confirm();
  }
  /** Se mantuvo la reserva: recepción elige otra habitación o un horario que no la afecte. */
  onConflictClosed(): void {
    this.holdConflict.set(null);
    this.tab.set('huesped');
  }

  /** Confirma la autorización Admin/Gerente y reintenta el check-in con el motivo. */
  confirmCustomRateAuth(): void {
    if (!this.blockAuthReason.trim()) { this.messages.add({ severity: 'warn', summary: 'Motivo requerido', detail: 'Indica el motivo de la autorización.' }); return; }
    this.blockAuthVisible = false;
    this.saving.set(true);
    this.doCheckIn(this.lastAddlGuestIds);
  }
  cancelCustomRateAuth(): void { this.blockAuthVisible = false; this.blockAuthReason = ''; }

  /**
   * Tras el check-in, obtiene el voucher WiFi asignado a la estancia (ruta de impresión autorizada) y
   * arma la Comanda de Bienvenida para mostrarla en vista previa. NO imprime automáticamente.
   */
  /** Vuelto en EFECTIVO pendiente de entregar en el check-in (suma de con-cuánto-paga − cargo). */
  cashVuelto(): number {
    return Math.round(this.pays().filter((p) => this.payMeta(p.type).value === 'CASH').reduce((a, p) => a + this.vuelto(p), 0) * 100) / 100;
  }

  /** Estado del envío inmediato de WhatsApp del último check-in. */
  private waNotify: { stayId: string; sale: boolean; vuelto: boolean; sent: boolean } | null = null;

  /** Marca un paso del check-in como registrado; con cobro y vuelto listos, pide el envío inmediato. */
  private markWaStep(step: 'sale' | 'vuelto'): void {
    const w = this.waNotify;
    if (!w || w.sent) return;
    w[step] = true;
    if (!w.sale || !w.vuelto) return;
    w.sent = true;
    // Si falla, el backend los envía igual a los 60 s (respaldo).
    this.ops.notifyCheckIn(w.stayId).subscribe({ error: () => {} });
  }

  /** Tras el check-in: si hay vuelto en efectivo, pregunta si se entregó; luego muestra la comanda. */
  private afterCheckin(stayId: string): void {
    const v = this.cashVuelto();
    if (v > 0) { this.vueltoStayId = stayId; this.vueltoAmount = v; this.vueltoVisible = true; }
    else this.showComanda(stayId);
  }

  /** "Sí, ya se entregó": el vuelto salió del cajón (no queda saldo). Continúa a la comanda. */
  vueltoDelivered(): void {
    this.vueltoVisible = false;
    this.markWaStep('vuelto');
    this.showComanda(this.vueltoStayId);
  }

  /** "Queda pendiente": crea el saldo de vuelto (efectivo permanece como pasivo en la caja). */
  vueltoPending(): void {
    this.savingVuelto.set(true);
    this.http.post<ApiResponse<unknown>>(`${environment.apiUrl}/change-credits`, { stayId: this.vueltoStayId, amount: this.vueltoAmount }).subscribe({
      next: () => {
        this.savingVuelto.set(false); this.vueltoVisible = false;
        this.markWaStep('vuelto');
        this.messages.add({ severity: 'info', summary: 'Vuelto pendiente', detail: `S/ ${this.vueltoAmount.toFixed(2)} quedó como saldo de la estancia.` });
        this.done.emit();
        this.showComanda(this.vueltoStayId);
      },
      error: (e: HttpErrorResponse) => {
        this.savingVuelto.set(false);
        this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo registrar el vuelto pendiente.' });
      },
    });
  }

  private showComanda(stayId: string): void {
    this.http.get<ApiResponse<TicketByStay>>(`${environment.apiUrl}/wifi-credentials/by-stay/${stayId}/ticket`).subscribe({
      next: (r) => {
        const d = r.data;
        if (!d) return;
        const pad = (n: number): string => String(n).padStart(2, '0');
        const fmt = (dt: Date): string => `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
        const co = d.stay.checkOutAt ? new Date(d.stay.checkOutAt) : null;
        const identity: ComandaIdentity = { tradeName: d.branch.name || 'RIZZOS', address: d.branch.address, landline: d.branch.phone || undefined, logoUrl: d.branch.logoUrl };
        const data: ComandaData = {
          room: d.stay.room ?? '—',
          stayLabel: (d.stay.rateLabel ?? 'ESTADÍA').toUpperCase(),
          persons: d.stay.adults || undefined,
          checkinAt: fmt(new Date()),
          checkoutNote: co ? `HORA LÍMITE DE SALIDA: ${pad(co.getDate())}/${pad(co.getMonth() + 1)} ${pad(co.getHours())}:${pad(co.getMinutes())}` : '',
          wifiSsid: d.credential?.ssid ?? (d.branch.name || 'RIZZOS'),
          wifiCode: d.credential?.code ?? '—',
        };
        const html = buildComandaTicket('BIENVENIDA', identity, data);
        this.comandaHtml = html;
        this.comandaUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl('data:text/html;charset=utf-8,' + encodeURIComponent(html)));
        this.comandaVisible = true;
      },
      error: () => {/* si falla, el check-in ya quedó hecho; solo no se muestra la comanda */},
    });
  }

  printComanda(): void {
    if (this.comandaHtml) this.printing.printViaBrowser(this.comandaHtml);
  }

  private finish(detail: string): void {
    this.saving.set(false);
    this.blockAuthReason = '';
    this.messages.add({ severity: 'success', summary: 'Check-in', detail });
    this.onVisibleChange(false);
    this.done.emit();
  }
}
