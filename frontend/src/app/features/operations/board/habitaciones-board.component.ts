import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, HostListener, OnDestroy, OnInit, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, NgClass, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { DatePickerModule } from 'primeng/datepicker';
import { TooltipModule } from 'primeng/tooltip';
import { DialogModule } from 'primeng/dialog';
import { MessageService } from 'primeng/api';
import { Router, ActivatedRoute } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { PrintingService } from '../../../core/printing/printing.service';
import { profileForRole } from '../../../layout/menu';
import { OperationsApiService } from '../services/operations-api.service';
import { CatalogApiService } from '../../settings/catalogs/catalog-api.service';
import type { RoomType } from '../../settings/catalogs/catalog.models';
import { docLabel, natLabel } from '../services/operations.models';
import type { ActiveStay, CheckoutSummary, FaultCatalogCategory, FaultSeverity, Maintenance, ReportFaultLine, ReservaProxima, RoomMapItem } from '../services/operations.models';
import { AnulacionService } from '../../../shared/anulacion/anulacion.service';
import { CheckInDialogComponent } from '../habitaciones/check-in-dialog.component';
import { ReservasGestionDialogComponent } from '../reservas/reservas-gestion-dialog.component';
import { ReservasReprogramarDialogComponent } from '../reservas/reservas-reprogramar-dialog.component';
import type { Reserva } from '../reservas/reservas.model';
import { ReservaAsignarDialogComponent } from './reserva-asignar-dialog.component';
import { VentaProductosComponent } from './venta-productos.component';
import { ServiciosPenalidadesComponent } from './servicios-penalidades.component';
import { FolioEstanciaComponent } from './folio-estancia.component';
import { FrigobarRepositionComponent } from './frigobar-reposition.component';
import { FrigobarInventoryComponent } from './frigobar-inventory.component';
import { FrigobarInspectionComponent } from './frigobar-inspection.component';
import { roomState } from './room-states';
import { WaButtonComponent } from '../../whatsapp/chat/wa-button.component';
import { WaUnreadService } from '../../whatsapp/services/wa-unread.service';
import { namesForSave, type ReniecParts } from '../reniec-name';

type ViewMode = 'normal' | 'compacta' | 'real';

/** Una línea del formulario "Reportar falla" (en la UI). */
interface FaultLineUI {
  category: string;      // clave de categoría del catálogo
  faultTypeId: string;   // id de la falla elegida
  faultLabel: string;
  severity: FaultSeverity | '';
  observacion: string;
  photo: string | null;
}

@Component({
  selector: 'app-habitaciones-board',
  standalone: true,
  // OnPush: evita que eventos ajenos (polls/HTTP/overlays de otras partes) re-rendericen este
  // tablero enorme. El reloj interno (nowTick, 1 s, señal) garantiza refresco ≤1 s de todo el estado.
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe, NgClass, NgTemplateOutlet, FormsModule, ButtonModule, SelectModule, InputTextModule, InputNumberModule, DatePickerModule, TooltipModule, DialogModule, CheckInDialogComponent, VentaProductosComponent, ServiciosPenalidadesComponent, FolioEstanciaComponent, FrigobarRepositionComponent, FrigobarInspectionComponent, FrigobarInventoryComponent, WaButtonComponent, ReservasGestionDialogComponent, ReservasReprogramarDialogComponent, ReservaAsignarDialogComponent],
  template: `
    <section class="board">
      <header class="top">
        <div class="title-row">
          <h1>Panel Operativo</h1>
          <div class="views">
            <button [class.active]="view() === 'normal'" (click)="view.set('normal')"><i class="pi pi-th-large"></i> Normal</button>
            <button [class.active]="view() === 'compacta'" (click)="view.set('compacta')"><i class="pi pi-bars"></i> Compacta</button>
            <button [class.active]="view() === 'real'" (click)="view.set('real')"><i class="pi pi-image"></i> Real</button>
          </div>
          <div class="actions">
            @if (canCreateRoom()) { <button class="act new" (click)="openNewRoom()"><i class="pi pi-plus"></i> Nueva Habitación</button> }
            <button class="act" (click)="vehiculosVisible = true"><i class="pi pi-car"></i> Vehículos</button>
            <button class="act" (click)="checkInHint()"><i class="pi pi-sign-in"></i> Check-in</button>
            @if (canDeclareStay()) { <button class="act" (click)="declararEstancia()"><i class="pi pi-file-edit"></i> Declarar Estancia</button> }
            <button class="act" (click)="ventaVisible = true"><i class="pi pi-shopping-cart"></i> Venta Productos</button>
            <button class="act primary" (click)="serviciosStayId = null; serviciosVisible = true"><i class="pi pi-tags"></i> Servicios y Penalidades</button>
          </div>
        </div>

        <div class="filters">
          <span class="f"><i class="pi pi-search"></i><input pInputText placeholder="Buscar por número, tipo, DNI o nombre" [(ngModel)]="search" /></span>
          <p-select [options]="floorOptions()" [(ngModel)]="floorFilter" placeholder="Todos los pisos" [showClear]="true" styleClass="dk" />
          <p-select [options]="stateOptions" [(ngModel)]="stateFilter" optionLabel="label" optionValue="value" placeholder="Todos los estados" [showClear]="true" styleClass="dk" />
          <p-select [options]="typeOptions()" [(ngModel)]="typeFilter" placeholder="Todos los tipos" [showClear]="true" styleClass="dk" />
          <p-select [options]="estanciaOptions" [(ngModel)]="estanciaFilter" optionLabel="label" optionValue="value" placeholder="Todas las estancias" [showClear]="true" styleClass="dk" />
          <button class="refresh" (click)="reload()" pTooltip="Actualizar"><i class="pi pi-refresh"></i></button>
        </div>
      </header>

      @if (view() === 'compacta') {
        <!-- Vista compacta: agrupada por piso, tarjetas pequeñas con nº + tipo + menú. -->
        <div class="floor-groups">
          @for (g of floorGroups(); track g.floor) {
            <section class="fg">
              <header class="fg-head"><span class="fg-n">{{ g.floor }}</span> <strong>Piso {{ g.floor }}</strong> <span class="fg-count">({{ g.rooms.length }} {{ g.rooms.length === 1 ? 'habitación' : 'habitaciones' }})</span></header>
              <div class="fg-cards">
                @for (r of g.rooms; track r.id) {
                  <div class="ccard" [style.background]="st(r).gradient" (click)="compactClick(r)" [title]="r.roomType.name + ' · ' + st(r).label">
                    <button class="cc-menu" (click)="toggleMenu(r.id, $event)" title="Acciones"><i class="pi pi-ellipsis-v"></i></button>
                    <span class="cc-num">{{ r.number }}</span>
                    <span class="cc-type">{{ abbr(r.roomType.name) }}</span>
                    @if (menuRoomId() === r.id) {
                      <div class="cc-pop" (click)="$event.stopPropagation()">
                        @if (r.status === 'FREE' || r.status === 'RESERVADA') {
                          @if (showRegistrar(r)) { <button (click)="act(r, 'checkin')"><i class="pi pi-sign-in"></i> Registrar</button> }
                          @if (arrivalOf(r)) { <button (click)="act(r, 'llegada')"><i class="pi pi-user-plus"></i> Confirmar llegada</button> }
                        }
                        @if (r.status === 'OCCUPIED') {
                          <button (click)="act(r, 'folio')"><i class="pi pi-search"></i> Ver folio</button>
                          <button (click)="act(r, 'renovar')"><i class="pi pi-refresh"></i> Renovar</button>
                          <button (click)="act(r, 'ticket')"><i class="pi pi-dollar"></i> Ticket</button>
                          @if (vueltoOf(r.activeStay?.id) > 0) { <button (click)="act(r, 'vuelto')"><i class="pi pi-wallet"></i> Entregar vuelto (S/ {{ vueltoOf(r.activeStay?.id) | number: '1.2-2' }})</button> }
                          <button (click)="act(r, 'checkout')"><i class="pi pi-sign-out"></i> Pre Checkout</button>
                        }
                        @if (isAdminProfile()) { <button (click)="act(r, 'edit')"><i class="pi pi-pencil"></i> Editar</button> }
                        @if (canDeleteRoom() && r.status !== 'OCCUPIED') { <button class="dg" (click)="act(r, 'delete')"><i class="pi pi-trash"></i> Eliminar</button> }
                        <div class="ra-sep"></div>
                        <div class="ra-head sm">Acciones · Hab. {{ r.number }}</div>
                        <ng-container *ngTemplateOutlet="roomActions; context: { r: r }"></ng-container>
                      </div>
                    }
                  </div>
                }
              </div>
            </section>
          } @empty { <p class="muted empty">No hay habitaciones que coincidan con el filtro.</p> }
        </div>
        @if (menuRoomId()) { <div class="cc-backdrop" (click)="menuRoomId.set(null)"></div> }
      } @else {
      <div class="grid" [class.real]="view() === 'real'">
        @for (r of filtered(); track r.id) {
          @if (r.activeStay && (r.status === 'OCCUPIED' || r.status === 'LIMPIEZA_SOLICITADA' || r.status === 'LIMPIEZA_EN_CURSO')) {
            <!-- Tarjeta de habitación ocupada / pernoctando (incluye limpieza de renovación en curso) -->
            <article class="ocard" [class.exp]="isExpired(r.activeStay)" [class.cleaning]="r.activeStay.renewalCleaningStatus === 'SOLICITADA' || r.activeStay.renewalCleaningStatus === 'EN_CURSO'">
              <button class="ra-menu" (click)="toggleActions(r.id, $event)" pTooltip="Acciones de habitación" tooltipPosition="left"><i class="pi pi-ellipsis-h"></i></button>
              @if (actionsRoomId() === r.id) {
                <div class="ra-pop" (click)="$event.stopPropagation()">
                  <div class="ra-head">Acciones · Hab. {{ r.number }}</div>
                  <div class="ra-list"><ng-container *ngTemplateOutlet="roomActions; context: { r: r }"></ng-container></div>
                </div>
              }
              <div class="oc-head">
                <span class="oc-num"># {{ r.number }} <span class="oc-tag">{{ isPernocta(r.activeStay) ? '🌙 PERNOCTANDO' : 'HOSPEDAJE' }}</span></span>
                <span class="oc-piso"><i class="pi pi-building"></i> {{ r.floor || '-' }}º piso</span>
              </div>
              @if (r.frigobarEnabled) {
                <div class="frigo-row"><span class="frigo-ind pulse fg-click" title="Ver stock del frigobar" (click)="openFrigoStock(r); $event.stopPropagation()">❄️ FRIGOBAR</span></div>
              }
              @if (isAdminProfile()) {
                <div class="oc-badges">
                  <span class="ob type">{{ r.roomType.name }}</span>
                  <span class="ob occ">● Ocupada</span>
                  @if (r.activeStay.renewed) { <span class="ob renov">↻ Renovada{{ (r.activeStay.renewalCount || 0) > 1 ? ' ×' + r.activeStay.renewalCount : '' }}</span> }
                  @if (r.activeStay.renewalCleaningStatus === 'SOLICITADA') { <span class="ob limp">🧹 Limpieza solicitada</span> }
                  @if (r.activeStay.renewalCleaningStatus === 'EN_CURSO') { <span class="ob limp-curso">🧹 Limpieza en curso</span> }
                </div>
              }
              <!-- Vuelto pendiente: visible para TODOS los roles (recepción incluida). -->
              @if (vueltoOf(r.activeStay.id) > 0) {
                <div class="oc-badges vrow"><span class="ob vuelto" (click)="openDeliverVuelto(r)" [title]="vueltoLabel(r.activeStay.id)">💰 {{ vueltoLabel(r.activeStay.id) }} S/ {{ vueltoOf(r.activeStay.id) | number: '1.2-2' }}</span></div>
              }
              <div class="oc-timer">
                <span class="t" [class.red]="isExpired(r.activeStay)"><i class="pi pi-clock"></i> {{ remainingLabel(r.activeStay) }}</span>
                @if (isExpired(r.activeStay)) { <span class="exp-badge">Tiempo Expirado</span> }
                <span class="spacer"></span>
                <button class="mini" (click)="openRenovar(r)"><i class="pi pi-refresh"></i> Renovar</button>
                <button class="mini" (click)="ticket(r)"><i class="pi pi-dollar"></i> Ticket</button>
                @if (canChangeRoom()) { <button class="mini" (click)="openChange(r)"><i class="pi pi-arrow-right-arrow-left"></i> Cambiar</button> }
              </div>
              <div class="oc-guest">
                <div class="g-top"><span class="g-name">{{ r.activeStay.guestName }}</span>
                <span class="g-count clickable" (click)="toggleStayEdit(r.activeStay!.id)"><i class="pi pi-users"></i> {{ r.activeStay.guestCount || 1 }}</span>
                @if (stayEditPencil() === r.activeStay.id) { <button class="pencil-y" (click)="openStayEdit(r)" pTooltip="Editar teléfono, placa y acompañantes"><i class="pi pi-pencil"></i></button> }
              </div>
                <div class="g-meta"><span><i class="pi pi-id-card"></i> {{ docLabel(r.activeStay.documentType, r.activeStay.documentNumber) }}</span><span class="g-phone"><i class="pi pi-phone"></i> {{ r.activeStay.phone || '—' }}@if (r.activeStay.phone || waUnread.convForStay(r.activeStay.id)) { <app-wa-button [phone]="r.activeStay.phone" [name]="r.activeStay.guestName" [unread]="waUnread.forStay(r.activeStay.id)" [conversationId]="waUnread.convForStay(r.activeStay.id)" /> }</span></div>
                @if (r.activeStay.nationality || (r.activeStay.documentType && r.activeStay.documentType !== 'DNI' && r.activeStay.documentType !== 'RUC')) { <div class="g-meta nat"><span><i class="pi pi-flag"></i> {{ natLabel(r.activeStay.documentType, r.activeStay.nationality) }}</span></div> }
                <div class="g-dates">
                  <div><span>Entrada</span><strong>{{ r.activeStay.checkInAt | date: 'dd/MM HH:mm' }}</strong></div>
                  <div><span>Salida</span><strong>{{ r.activeStay.plannedCheckoutAt | date: 'dd/MM HH:mm' }}</strong></div>
                </div>
              </div>
              @if (r.activeStay.benefit; as b) {
                <button class="oc-benefit clickable" (click)="openFolio(r)" pTooltip="Ver servicios incluidos del folio">
                  <i class="pi pi-ticket bf-ico"></i>
                  <div class="bf-main">
                    <b>{{ b.multiple ? 'Servicios incluidos' : b.serviceName }}</b>
                    <small>{{ b.date | date: 'dd/MM' }} · {{ b.scheduled ? 'Programado' : (b.deliveredQty + ' de ' + b.includedQty + ' entregados') }}</small>
                  </div>
                  @if (b.scheduled) { <span class="bf-badge prog">Programado</span> }
                  @else if (b.availableQty > 0) { <span class="bf-badge">{{ b.availableQty }} por entregar</span> }
                  @else { <span class="bf-badge done"><i class="pi pi-check"></i> Completo</span> }
                  <i class="pi pi-chevron-right bf-arrow"></i>
                </button>
              }
              <div class="oc-money">
                <span class="chip room"><i class="pi pi-home"></i> S/ {{ +r.activeStay.priceAgreed | number: '1.2-2' }}</span>
                <span class="chip cons"><i class="pi pi-shopping-bag"></i> S/ {{ (r.activeStay.consumosTotal || 0) | number: '1.2-2' }}</span>
                @if ((r.activeStay.pending || 0) > 0) { <span class="chip debe">Debe S/ {{ r.activeStay.pending || 0 | number: '1.2-2' }}</span> }
                @if (r.activeStay.vehiclePlate) { <span class="chip plate"><i class="pi pi-car"></i> {{ r.activeStay.vehiclePlate }}</span> }
                <button class="chip total clickable" (click)="openFolio(r)" pTooltip="Ver folio de estancia"><i class="pi pi-search"></i> Total S/ {{ stayTotal(r.activeStay) | number: '1.2-2' }}</button>
              </div>
              @if (r.activeStay.renewalCleaningStatus === 'SOLICITADA') {
                <div class="oc-cleaninfo sol"><i class="pi pi-clock"></i> Limpieza solicitada · en cola del personal de limpieza</div>
              } @else if (r.activeStay.renewalCleaningStatus === 'EN_CURSO') {
                <div class="oc-cleaninfo cur"><i class="pi pi-spin pi-spinner"></i> Limpieza de renovación en curso…</div>
              }
              @if (r.reservaProxima; as rp) { <ng-container *ngTemplateOutlet="resvChip; context: { rp: rp, full: false }"></ng-container> }
              <div class="oc-foot">
                <button class="cta out" (click)="confirmCheckout(r)"><i class="pi pi-sign-out"></i> Pre Checkout</button>
                @if (isAdminProfile()) { <button class="cta out ghost2" (click)="openEdit(r)"><i class="pi pi-pencil"></i> Editar</button> }
              </div>
            </article>
          } @else {
            <article class="card" [class.has-resv]="!!r.reservaProxima && isReservadaView(r)" [style.background]="st(r).gradient">
              <button class="ra-menu" (click)="toggleActions(r.id, $event)" pTooltip="Acciones de habitación" tooltipPosition="left"><i class="pi pi-ellipsis-h"></i></button>
              @if (actionsRoomId() === r.id) {
                <div class="ra-pop" (click)="$event.stopPropagation()">
                  <div class="ra-head">Acciones · Hab. {{ r.number }}</div>
                  <div class="ra-list"><ng-container *ngTemplateOutlet="roomActions; context: { r: r }"></ng-container></div>
                </div>
              }
              <div class="rc-head">
                <span class="rc-left"><span class="num"># {{ r.number }}</span><span class="piso"><i class="pi pi-building"></i> {{ r.floor || '-' }}º piso</span></span>
                <span class="rc-badges"><span class="rc-type">{{ r.roomType.name }}</span>@if (r.frigobarEnabled) { <span class="frigo-ind sm fg-click" title="Ver stock del frigobar" (click)="openFrigoStock(r); $event.stopPropagation()">❄️ FRIGOBAR</span> }<span class="rc-state">● {{ st(r).badge ?? st(r).label }}</span></span>
              </div>
              <div class="rc-line"></div>
              <div class="rc-body"><i [class]="st(r).icon"></i><div class="caption">{{ st(r).caption }}</div></div>
              @if (r.reservaProxima; as rp) { <ng-container *ngTemplateOutlet="resvChip; context: { rp: rp, full: isReservadaView(r) }"></ng-container> }
              @if (r.frigobarReposition?.pending?.length) {
                <div class="frc">
                  <div class="frc-h"><i class="pi pi-exclamation-triangle"></i><div><b>REPOSICIÓN PENDIENTE</b><small>FRIGOBAR INCOMPLETO</small></div></div>
                  <div class="frc-sub">{{ r.frigobarReposition!.pending.length > 1 ? 'PRODUCTOS FALTANTES:' : 'PRODUCTO FALTANTE:' }}</div>
                  <div class="frc-list">
                    @for (p of r.frigobarReposition!.pending; track p.name) { <div class="frc-l"><span>{{ p.name }}</span><span class="frc-q">×{{ p.qty }}</span></div> }
                  </div>
                  <div class="frc-msg"><i class="pi pi-info-circle"></i> Pendiente por falta de stock</div>
                  <div class="frc-ok"><i class="pi pi-check-circle"></i> La habitación puede alquilarse</div>
                  <button class="frc-btn" (click)="openRepo(r)"><i class="pi pi-box"></i> Ver detalle</button>
                </div>
              }
              @if (r.faults?.open) {
                <div class="flc" [class.crit]="r.blocked">
                  <div class="flc-h">
                    <i class="pi" [class.pi-lock]="r.blocked" [class.pi-exclamation-triangle]="!r.blocked"></i>
                    <div>
                      <b>{{ r.blocked ? 'BLOQUEADA POR FALLA' : 'FALLA REPORTADA' }}</b>
                      <small>{{ r.faults!.label }}@if (r.faults!.open > 1) { · +{{ r.faults!.open - 1 }} más }</small>
                    </div>
                    <span class="sevb" [class.leve]="r.faults!.topSeverity==='LEVE'" [class.inter]="r.faults!.topSeverity==='INTERMEDIA'" [class.crit]="r.faults!.topSeverity==='CRITICA'">{{ sevShort(r.faults!.topSeverity || '') }}</span>
                  </div>
                  @if (r.blocked) { <div class="flc-msg"><i class="pi pi-ban"></i> No se puede alquilar hasta resolver la(s) crítica(s)</div> }
                  <button class="flc-btn" (click)="openFaults(r)"><i class="pi pi-eye"></i> Ver fallas</button>
                </div>
              }
              <div class="rc-foot">
                <span class="rc-attrs">
                  @if (r.attributes?.length) { {{ attrLabel(r) }} } @else { Sin atributos }
                </span>
                <span class="rc-acts">
                  @if (r.status === 'FREE' || r.status === 'RESERVADA') {
                    @if (r.blocked) {
                      <button class="cta sm reg" disabled pTooltip="Habitación bloqueada por falla crítica" style="opacity:.6;cursor:not-allowed"><i class="pi pi-lock"></i> Bloqueada</button>
                    } @else {
                      <!-- Fase 2 · con reserva: CONFIRMADA (pagada) → solo «Confirmar llegada»; el resto → ambos. -->
                      @if (showRegistrar(r)) { <button class="cta sm reg" (click)="openCheckIn(r)"><i class="pi pi-sign-in"></i> Registrar</button> }
                      @if (arrivalOf(r); as rp) { <button class="cta sm arr" (click)="openConfirmArrival(r, rp)" [attr.aria-label]="'Confirmar llegada de la reserva ' + rp.codigo"><i class="pi pi-user-plus"></i> Confirmar llegada</button> }
                    }
                  }
                  @if (isAdminProfile()) { <button class="cta sm light" (click)="openEdit(r)"><i class="pi pi-pencil"></i> Editar</button> }
                  @if (canDeleteRoom()) { <button class="cta sm trash" (click)="deleteRoom(r)" pTooltip="Eliminar habitación"><i class="pi pi-trash"></i></button> }
                </span>
              </div>
            </article>
          }
        } @empty {
          <p class="muted empty">No hay habitaciones que coincidan con el filtro.</p>
        }
      </div>
      @if (actionsRoomId()) { <div class="cc-backdrop" (click)="actionsRoomId.set(null)"></div> }
      }
    </section>

    <!-- R3 · reserva próxima o retrasada asignada a la habitación (tolerancia de llegada). -->
    <!--
      Fase 1 · recuadro de reserva en la card.
      full=false → aviso RESERVA PRÓXIMA (morado) dentro de la card verde/azul/etc. (la card conserva su color).
      full=true  → la habitación libre ya está dentro del margen de protección: card morada RESERVADA y
                   el recuadro toma el color de la condición (verde/celeste/amarillo/gris). Solo visual.
    -->
    <ng-template #resvChip let-rp="rp" let-full="full">
      @if (full) {
        <button type="button" class="rbox" [ngClass]="'c-' + rp.condicion" (click)="goReserva(rp.reservationId); $event.stopPropagation()" [attr.aria-label]="'Ver reserva ' + rp.codigo">
          <span class="rbox-h"><i class="pi" [ngClass]="condIcon(rp)"></i><b>RESERVA {{ rp.condicion === 'LLEGADA_RETRASADA' ? '–' : '-' }} {{ condLabel(rp) }}</b></span>
          <span class="rbox-who">{{ rp.codigo }} · {{ rp.cliente }}</span>
          <dl class="rbox-dl">
            <div><dt>Entrada</dt><dd>{{ rp.entradaAt | date: 'dd/MM HH:mm' }}</dd></div>
            <div><dt>Salida</dt><dd>{{ rp.salidaAt | date: 'dd/MM HH:mm' }}</dd></div>
            <div><dt>Duración</dt><dd>{{ durLabel(rp) }}</dd></div>
            @if (rp.condicion === 'CON_ANTICIPO') {
              <div><dt>Anticipo recibido</dt><dd>S/ {{ rp.pagado | number: '1.2-2' }}</dd></div>
              @if (rp.abonoInsuficiente) { <div><dt>Porcentaje abonado</dt><dd>{{ rp.pctAbonado | number: '1.0-1' }}% <small>(mín. {{ rp.minimoPct }}%)</small></dd></div> }
              <div><dt>Saldo pendiente</dt><dd>S/ {{ rp.saldo | number: '1.2-2' }}</dd></div>
            }
            @if (rp.condicion === 'TENTATIVA') {
              <div><dt>Pendiente de pago</dt><dd>S/ {{ rp.saldo | number: '1.2-2' }}</dd></div>
            }
            @if (rp.condicion === 'LLEGADA_RETRASADA') {
              <div><dt>Desde la entrada</dt><dd>{{ minLabel(rp.minutosRetraso) }}@if (rp.toleranciaMin) { <small> (tol. {{ rp.toleranciaMin }} min)</small> }</dd></div>
              @if (rp.pagado > 0) {
                <div><dt>Abonado</dt><dd>S/ {{ rp.pagado | number: '1.2-2' }}</dd></div>
                <div><dt>Saldo pendiente</dt><dd>S/ {{ rp.saldo | number: '1.2-2' }}</dd></div>
              }
            }
          </dl>
          @if (rp.condicion === 'CON_ANTICIPO' && rp.abonoInsuficiente) { <span class="rbox-warn"><i class="pi pi-exclamation-triangle"></i> ABONO INSUFICIENTE</span> }
          @if (rp.estado === 'EN_TOLERANCIA') { <span class="rbox-note"><i class="pi pi-clock"></i> Retraso {{ rp.minutosRetraso }} min · tolerancia hasta {{ rp.limiteAt | date: 'HH:mm' }}</span> }
          @if (rp.condicion === 'LLEGADA_RETRASADA') { <span class="rbox-note">Superó la tolerancia sin ingresar · la reserva sigue vigente (el No show es manual)</span> }
        </button>
      } @else {
        <button type="button" class="rsv" [class.tol]="rp.estado === 'EN_TOLERANCIA'" [class.out]="rp.estado === 'TOLERANCIA_AGOTADA'" (click)="goReserva(rp.reservationId); $event.stopPropagation()" [attr.aria-label]="'Ver reserva ' + rp.codigo">
          <span class="rsv-h"><i class="pi" [class.pi-calendar]="rp.estado === 'PROXIMA'" [class.pi-clock]="rp.estado === 'EN_TOLERANCIA'" [class.pi-exclamation-triangle]="rp.estado === 'TOLERANCIA_AGOTADA'"></i>
            <b>{{ rp.estado === 'PROXIMA' ? 'RESERVA PRÓXIMA' : rp.estado === 'EN_TOLERANCIA' ? 'RETRASO ' + rp.minutosRetraso + ' MIN' : 'LLEGADA RETRASADA' }}</b></span>
          <small>Entrada {{ rp.entradaAt | date: 'dd/MM HH:mm' }} · {{ rp.codigo }} · {{ rp.cliente }}@if (rp.estadoReserva === 'TENTATIVA') { · tentativa }</small>
          @if (rp.estado === 'PROXIMA') { <small>Se reserva desde las {{ rp.proteccionDesde | date: 'HH:mm' }} (alquileres previos deben salir antes)</small> }
          @if (rp.estado === 'EN_TOLERANCIA') { <small>Tolerancia hasta {{ rp.limiteAt | date: 'HH:mm' }}</small> }
          @if (rp.estado === 'TOLERANCIA_AGOTADA') { <small>{{ rp.minutosRetraso }} min tarde · superó la tolerancia (el No show es manual)</small> }
        </button>
      }
    </ng-template>

    <!-- Menú reutilizable "Acciones de habitación": mismo contenido en vista normal, real y compacta. -->
    <ng-template #roomActions let-r="r">
      <button class="ra-i" (click)="actOn(r, 'cambiar')" [disabled]="!r.activeStay || !canChangeRoom()"><i class="pi pi-arrow-right-arrow-left"></i> Cambiar habitación</button>
      <button class="ra-i" (click)="actOn(r, 'reportar')"><i class="pi pi-exclamation-triangle"></i> Reportar falla</button>
      <button class="ra-i" (click)="actOn(r, 'verfallas')"><i class="pi pi-list"></i> Ver fallas</button>
      @if (r.reservaProxima; as rp) {
        <!-- Fase 2 · acciones sobre la reserva asignada a la habitación (según permisos y estado). -->
        <button class="ra-i" (click)="actOn(r, 'reserva')"><i class="pi pi-calendar"></i> Gestionar reserva <span class="px rv">{{ rp.codigo }}</span></button>
        @if (canOperateResv()) {
          <button class="ra-i" (click)="actOn(r, 'resv-reprogramar')"><i class="pi pi-calendar-clock"></i> Reprogramar reserva</button>
          <button class="ra-i" (click)="actOn(r, 'resv-cambiar')"><i class="pi pi-arrows-h"></i> Cambiar habitación de la reserva</button>
          @if (resvCancelable(rp)) {
            <button class="ra-i dg" (click)="actOn(r, 'resv-cancelar')"><i class="pi pi-times-circle"></i> Cancelar reserva</button>
          }
          @if (resvNoShowAllowed(rp)) {
            <button class="ra-i dg" (click)="actOn(r, 'resv-noshow')"><i class="pi pi-user-minus"></i> Marcar No show</button>
          }
        }
      } @else {
        <button class="ra-i" (click)="actOn(r, 'reserva')"><i class="pi pi-calendar"></i> Gestionar reserva</button>
      }
      <button class="ra-i" (click)="actOn(r, 'limpieza')"><i class="pi pi-sparkles"></i> Solicitar limpieza</button>
      <button class="ra-i" (click)="actOn(r, 'revision')"><i class="pi pi-verified"></i> Programar revisión / limpieza profunda</button>
      @if (r.activeStay) {
        <button class="ra-i" (click)="actOn(r, 'ropa')"><i class="pi pi-inbox"></i> Solicitar ropa adicional</button>
        <button class="ra-i" (click)="actOn(r, 'penalidad')"><i class="pi pi-dollar"></i> Registrar penalidad</button>
      }
      <button class="ra-i prox" disabled pTooltip="Disponible próximamente"><i class="pi pi-ban"></i> Gestionar bloqueo de habitación <span class="px">Próximamente</span></button>
      @if (r.activeStay) {
        <button class="ra-i dg" (click)="actOn(r, 'anular-checkin')" [disabled]="!anulacion.canAnular()"><i class="pi pi-times-circle"></i> Anular check-in</button>
        @if (r.activeStay.renewed) {
          <button class="ra-i dg" (click)="actOn(r, 'anular-renov')" [disabled]="!anulacion.canAnular()"><i class="pi pi-undo"></i> Anular renovación</button>
        }
      }
      <button class="ra-i" (click)="actOn(r, 'nota')"><i class="pi pi-pencil"></i> Agregar nota interna</button>
      <button class="ra-i" (click)="actOn(r, 'historial')"><i class="pi pi-history"></i> Ver historial de la habitación</button>
      <div class="ra-sep"></div>
      <button class="ra-i prox" disabled><i class="pi pi-file-edit"></i> Comprobante · Boleta / Factura / SUNAT <span class="px">No disponible</span></button>
      <button class="ra-i prox" disabled><i class="pi pi-bell"></i> Room service <span class="px">No disponible</span></button>
      <button class="ra-i prox" disabled><i class="pi pi-phone"></i> Llamar a la habitación <span class="px">No disponible</span></button>
    </ng-template>

    <app-check-in-dialog [(visible)]="checkInVisible" [reservationId]="checkInResvId" [reservationUnitId]="checkInUnitId" [room]="selectedRoom" (done)="reload()" />
    <!-- Fase 2 · gestión de la reserva desde el ⋯ de la card (mismos modales que el detalle). -->
    <app-reservas-gestion-dialog (done)="reload()" />
    <app-reservas-reprogramar-dialog (done)="reload()" />
    <app-reserva-asignar-dialog (done)="reload()" />

    <!-- Entregar vuelto pendiente (saldo de la estancia) -->
    <p-dialog [(visible)]="vueltoDeliverVisible" [modal]="true" [style]="{ width: '380px' }" header="💰 Entregar vuelto">
      <p class="vk-note">Entrega en efectivo el vuelto pendiente de la <strong>Hab. {{ vueltoDeliverRoom }}</strong>. Se registrará como egreso en la caja abierta.</p>
      <div class="vk-box"><span>Vuelto a entregar</span><strong>S/ {{ vueltoDeliverAmount | number: '1.2-2' }}</strong></div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="vueltoDeliverVisible = false" />
        <p-button label="Confirmar entrega" icon="pi pi-check" severity="success" [loading]="deliveringVuelto()" (onClick)="confirmDeliverVuelto()" />
      </ng-template>
    </p-dialog>
    <app-venta-productos [(visible)]="ventaVisible" (done)="reload()" />
    <app-servicios-penalidades [(visible)]="serviciosVisible" [preselectStayId]="serviciosStayId" (done)="reload()" />

    <!-- Ver fallas de la habitación (mantenimientos registrados) -->
    <p-dialog [(visible)]="faultsVisible" [modal]="true" [header]="'Fallas · Hab. ' + (faultsRoom?.number || '')" [style]="{ width: '42rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      @if (faultsLoading()) {
        <p class="muted" style="margin:0"><i class="pi pi-spin pi-spinner"></i> Cargando fallas…</p>
      } @else if (!faultsList().length) {
        <p class="muted" style="margin:0">Sin fallas registradas para esta habitación.</p>
      } @else {
        <div class="fl-list">
          @for (m of faultsList(); track m.id) {
            <div class="fl-item" [class.crit]="m.status === 'OPEN' && m.severity === 'CRITICA'">
              <div class="fl-top">
                <strong>{{ m.faultLabel || m.title }}</strong>
                @if (m.severity) { <span class="sevb" [class.leve]="m.severity==='LEVE'" [class.inter]="m.severity==='INTERMEDIA'" [class.crit]="m.severity==='CRITICA'">{{ sevShort(m.severity) }}</span> }
                <span class="fl-badge" [class.open]="m.status === 'OPEN'" [class.done]="m.status === 'DONE'">{{ faultStatusLabel(m.status) }}</span>
              </div>
              @if (m.categoryLabel) { <small class="fl-cat">{{ m.categoryLabel }}</small> }
              @if (m.description) { <small class="fl-desc">{{ m.description }}</small> }
              @if (m.photo) { <img [src]="m.photo" class="fl-ph" alt="foto de la falla" /> }
              <div class="fl-foot">
                <small class="fl-date">{{ m.createdAt | date: 'dd/MM/yyyy HH:mm' }}@if (m.reporterName) { · {{ m.reporterName }} }</small>
                @if (canResolveFault && (m.status === 'OPEN' || m.status === 'IN_PROGRESS')) {
                  <button class="fl-resolve" (click)="openResolveFault(m)"><i class="pi pi-wrench"></i> Resolver</button>
                }
                @else if (m.status === 'DONE' && m.resolverName) {
                  <small class="fl-done"><i class="pi pi-check-circle"></i> {{ m.repairedBy || m.resolverName }}</small>
                }
              </div>
            </div>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Reportar nueva falla" icon="pi pi-plus" [text]="true" (onClick)="faultsVisible = false; faultsRoom && openMantFor(faultsRoom)" />
        <p-button label="Cerrar" severity="secondary" (onClick)="faultsVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Resolver falla (desde Ver fallas) -->
    <p-dialog [(visible)]="resolveFaultVisible" [modal]="true" header="Resolver falla" [style]="{ width: '34rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      @if (resolveFaultItem; as m) {
        <div class="rf">
          <div class="rf-top"><strong>{{ m.faultLabel || m.title }}</strong>@if (m.severity) { <span class="sevb" [class.leve]="m.severity==='LEVE'" [class.inter]="m.severity==='INTERMEDIA'" [class.crit]="m.severity==='CRITICA'">{{ sevShort(m.severity) }}</span> }</div>
          @if (m.description) { <small class="muted">{{ m.description }}</small> }
          <label>Trabajo realizado *</label>
          <textarea pInputText rows="3" [(ngModel)]="resolveFaultForm.notes" placeholder="Describe la reparación…"></textarea>
          <label>Quién reparó</label>
          <input pInputText [(ngModel)]="resolveFaultForm.repairedBy" placeholder="Nombre (interno o externo)" />
          <div class="rf-up-row">
            <label class="fl-up"><i class="pi pi-camera"></i> {{ resolveFaultForm.photo ? 'Cambiar foto' : 'Foto de evidencia' }}<input type="file" accept="image/*" (change)="onResolvePhoto($event)" hidden /></label>
            @if (resolveFaultForm.photo) { <img [src]="resolveFaultForm.photo" class="fl-thumb" alt="evidencia" /> }
          </div>
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="resolveFaultVisible = false" />
        <p-button label="Anular" severity="danger" [outlined]="true" [loading]="savingResolve()" (onClick)="submitResolveFault('CANCELLED')" />
        <p-button label="Registrar resolución" icon="pi pi-check" [loading]="savingResolve()" (onClick)="submitResolveFault('DONE')" />
      </ng-template>
    </p-dialog>

    <!-- Agregar nota interna (observación de la habitación) -->
    <p-dialog [(visible)]="noteVisible" [modal]="true" [header]="'Nota interna · Hab. ' + (noteRoom?.number || '')" [style]="{ width: '34rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <p class="muted" style="margin:0 0 0.6rem">Queda registrada como observación de la habitación.</p>
      <textarea pInputText class="note-ta" rows="4" [(ngModel)]="noteText" placeholder="Escribe la nota…"></textarea>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="noteVisible = false" />
        <p-button label="Guardar nota" icon="pi pi-check" [loading]="savingNote()" [disabled]="!noteText.trim()" (onClick)="saveNote()" />
      </ng-template>
    </p-dialog>
    <!-- Reposición de frigobar pendiente (desde el rack; no bloquea el alquiler) -->
    <app-frigobar-reposition [(visible)]="repoVisible" [reviewId]="repoReviewId" [roomId]="repoRoomId" [roomNumber]="repoRoomNumber" contextLabel="Rack" (confirmed)="reload()" />

    <p-dialog [(visible)]="checkoutVisible" [modal]="true" [header]="'Pre Check-out · Hab. ' + (checkoutRoom?.number || '')" [style]="{ width: '38rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      @if (checkoutData(); as d) {
        <!-- Huésped -->
        <div class="co-guest2">
          <div class="co-g-left">
            <span class="lbl">DETALLES DEL HUÉSPED</span>
            <strong class="co-g-name">{{ checkoutRoom?.activeStay?.guestName }}</strong>
            <div class="co-g-doc">
              <span><i class="pi pi-id-card"></i> {{ checkoutRoom?.activeStay?.documentType || 'DOC' }} {{ checkoutRoom?.activeStay?.documentNumber || '—' }}</span>
              @if (checkoutRoom?.activeStay?.phone) { <span><i class="pi pi-phone"></i> {{ checkoutRoom?.activeStay?.phone }}</span> }
            </div>
          </div>
          <div class="co-g-dates">
            <div class="co-date"><small>Entrada</small><b>{{ checkoutRoom?.activeStay?.checkInAt | date: 'dd/MM HH:mm' }}</b></div>
            <div class="co-date"><small>Salida programada</small><b>{{ d.plannedCheckoutAt | date: 'dd/MM HH:mm' }}</b></div>
          </div>
        </div>
        @if (vueltoOf(checkoutRoom?.activeStay?.id) > 0) {
          <div class="co-vuelto">
            <h3><i class="pi pi-wallet"></i> Vuelto sin entregar</h3>
            <p>Esta estancia tiene <strong class="amt">S/ {{ vueltoOf(checkoutRoom?.activeStay?.id) | number: '1.2-2' }}</strong> de vuelto pendiente. Si continúas sin entregarlo, se cerrará como <b>NO RECLAMADO</b> (ingreso del hotel).</p>
            <p-button label="Entregar vuelto ahora" icon="pi pi-wallet" severity="warn" size="small" [loading]="deliveringVuelto()" (onClick)="deliverFromCheckout()" />
          </div>
        }

        <!-- TIEMPO EXCEDIDO -->
        @if (d.lateCharge > 0) {
          <div class="co-row late">
            <span class="co-ic red"><i class="pi pi-clock"></i></span>
            <div class="co-row-b">
              <div class="co-row-t">Tiempo excedido <span class="co-badge red">Sin cobrar</span></div>
              <small>Salida programada: {{ d.plannedCheckoutAt | date: 'shortTime' }} · Salida actual: {{ checkoutNow | date: 'shortTime' }}</small>
              <small>{{ lateExcedidoLabel(d) }}</small>
            </div>
            <span class="co-amt red">S/ {{ d.lateCharge | number: '1.2-2' }}</span>
          </div>
          <div class="co-banner warn"><i class="pi pi-exclamation-triangle"></i><div>El cliente tiene <b>tiempo excedido</b>. Este monto <b>no se guardará como deuda</b> en su perfil. Puedes cobrarlo ahora o continuar sin cobrar.</div></div>
        }

        <!-- CARGOS POR COBRAR -->
        <div class="co-row">
          <span class="co-ic green"><i class="pi pi-shopping-bag"></i></span>
          <div class="co-row-b">
            <div class="co-row-t">Cargos por cobrar</div>
            <small>Servicios, productos, renovaciones y penalidades.</small>
          </div>
          <span class="co-amt">S/ {{ d.total | number: '1.2-2' }}</span>
        </div>

        <!-- FRIGOBAR (solo si tiene frigobar; SIN_REVISAR bloquea) -->
        @if (d.frigobar?.enabled) {
          <div class="co-row frigo" [class.warn]="d.frigobar!.status === 'SIN_REVISAR'">
            <span class="co-ic blue"><i class="pi pi-inbox"></i></span>
            <div class="co-row-b">
              <div class="co-row-t">Frigobar
                @switch (d.frigobar!.status) {
                  @case ('SIN_REVISAR') { <span class="co-badge yellow">Pendiente de inspección</span> }
                  @case ('CONSUMO_REGISTRADO') { <span class="co-badge blue">Consumo S/ {{ d.frigobar!.consumido | number: '1.2-2' }}</span> }
                  @default { <span class="co-badge green">Revisado</span> }
                }
              </div>
              @switch (d.frigobar!.status) {
                @case ('SIN_REVISAR') { <small>Debe revisar los consumos del frigobar antes de continuar.</small> }
                @case ('REVISADO') { <small>Revisado — sin consumo.</small> }
                @case ('CONSUMO_REGISTRADO') { <small>Consumo cargado a «Cargos por cobrar».</small> }
                @case ('PAGADO') { <small>Revisado — pagado.</small> }
              }
            </div>
            @if (d.frigobar!.status === 'SIN_REVISAR') {
              <button class="co-link" (click)="openCheckoutInsp()">Revisar frigobar <i class="pi pi-angle-right"></i></button>
            } @else { <span class="co-ok"><i class="pi pi-check-circle"></i></span> }
          </div>
          @if (d.frigobar!.status === 'SIN_REVISAR') {
            <div class="co-banner info"><i class="pi pi-info-circle"></i><div>El check-out estará <b>bloqueado</b> hasta completar la inspección del frigobar.</div></div>
          }
        }

        <!-- TOTAL PENDIENTE -->
        <div class="co-total">
          <div><div class="co-total-t">TOTAL PENDIENTE</div><small>Incluye cargos por cobrar. El tiempo excedido no se guarda como deuda.</small></div>
          <span class="co-total-a">S/ {{ d.totalWithLate | number: '1.2-2' }}</span>
        </div>
      } @else {
        <p class="muted">Calculando…</p>
      }
      <ng-template pTemplate="footer">
        <div class="co-actions">
          <button class="co-btn cancel" (click)="checkoutVisible = false"><i class="pi pi-times"></i> Cancelar</button>
          @if ((checkoutData()?.total || 0) > 0 || (checkoutData()?.lateCharge || 0) > 0) {
            <button class="co-btn pay" (click)="goProcesarPago()"><i class="pi pi-wallet"></i><div>Cobrar pendientes<small>Registrar pagos de la estadía</small></div></button>
          }
          <button class="co-btn go" [disabled]="checkoutFrigoBlocked() || checkingOut()" (click)="doCheckout()"><i class="pi pi-sign-in"></i><div>Continuar Check-out<small>{{ checkoutFrigoBlocked() ? 'Complete la inspección del frigobar' : 'Cerrar la estadía' }}</small></div></button>
        </div>
      </ng-template>
    </p-dialog>

    <!-- Inspección de frigobar desde el PRE CHECK-OUT (reusa el modal existente; origen RECEPCION) -->
    <app-frigobar-inspection [(visible)]="coInspVisible" [stayId]="coInspStayId" [roomNumber]="checkoutRoom?.number || ''" origin="RECEPCION" (confirmed)="onCheckoutInspDone()" />

    <!-- Cobro del pendiente de la estancia (deuda de renovación, consumos, recargos) -->
    <p-dialog [(visible)]="payVisible" [modal]="true" [header]="'Cobrar Pendiente · Hab. ' + (checkoutRoom?.number || '')" [style]="{ width: '31rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <div class="pay-form">
        <div class="pay-total">Pendiente <strong>S/ {{ (checkoutData()?.totalWithLate || 0) | number: '1.2-2' }}</strong></div>
        <div class="methods">
          @for (m of payLines; track $index) {
            <div class="method">
              <div class="m-top"><span>Método {{ $index + 1 }}</span>@if (payLines.length > 1) { <button class="x" (click)="removePayLine($index)"><i class="pi pi-times"></i></button> }</div>
              <div class="m-grid">
                <div class="fld"><label>Tipo</label><p-select [options]="payMethods" optionLabel="label" optionValue="value" [(ngModel)]="m.method" styleClass="w" appendTo="body" /></div>
                <div class="fld"><label>Monto (S/)</label><p-inputNumber [(ngModel)]="m.amount" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div>
                @if (m.method === 'CASH') { <div class="fld"><label>Con cuánto paga</label><p-inputNumber [(ngModel)]="m.received" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div> }
                @else { <div class="fld"><label>Código de verificación *</label><input pInputText [(ngModel)]="m.reference" placeholder="N° de operación (obligatorio)" /></div> }
              </div>
            </div>
          }
          <button class="add-pay" (click)="addPayLine()"><i class="pi pi-plus"></i> Agregar método de pago</button>
          <div class="pay-sum"><span>Cobrado ahora: <b>S/ {{ payPaidNow() | number: '1.2-2' }}</b></span>@if (payVuelto() > 0) { <span class="vuelto-r">Vuelto: S/ {{ payVuelto() | number: '1.2-2' }}</span> }</div>
        </div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="payVisible = false" />
        <p-button label="Registrar Cobro" icon="pi pi-check" [loading]="paying()" [disabled]="payPaidNow() <= 0" (onClick)="confirmPay()" />
      </ng-template>
    </p-dialog>

    <p-dialog [(visible)]="vehiculosVisible" [modal]="true" header="Vehículos en estancia" [style]="{ width: '32rem' }" styleClass="dk-dialog">
      @if (vehiculos().length) {
        <table class="veh">
          <thead><tr><th>Placa</th><th>Hab.</th><th>Huésped</th><th>Salida</th></tr></thead>
          <tbody>
            @for (v of vehiculos(); track v.plate + v.room) {
              <tr><td class="pl">{{ v.plate }}</td><td>{{ v.room }}</td><td>{{ v.guest }}</td><td class="muted">{{ v.out | date: 'dd/MM HH:mm' }}</td></tr>
            }
          </tbody>
        </table>
      } @else {
        <p class="muted">No hay vehículos registrados en estancias activas.</p>
      }
      <ng-template pTemplate="footer"><p-button label="Cerrar" [text]="true" (onClick)="vehiculosVisible = false" /></ng-template>
    </p-dialog>

    <p-dialog [(visible)]="changeVisible" [modal]="true" [style]="{ width: '44rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header">
        <div class="ch-head"><h2><i class="pi pi-arrow-right-arrow-left"></i> Cambiar de Habitación</h2>
          <p>Mover a <strong>{{ changeRoom?.activeStay?.guestName }}</strong> desde la habitación <strong>{{ changeRoom?.number }}</strong> a una habitación disponible</p></div>
      </ng-template>
      @if (changeRoom?.activeStay; as s) {
        <div class="ch-info">
          <h3>Información Actual</h3>
          <div class="ch-grid">
            <div><span class="lbl">Huésped:</span><strong>{{ s.guestName }}</strong></div>
            <div><span class="lbl">Habitación actual:</span><strong>{{ changeRoom?.number }} ({{ changeRoom?.roomType?.name }})</strong></div>
            <div><span class="lbl">Check-in:</span><strong>{{ s.checkInAt | date: 'dd/MM HH:mm' }}</strong></div>
            <div><span class="lbl">Check-out programado:</span><strong>{{ s.plannedCheckoutAt | date: 'dd/MM HH:mm' }}</strong></div>
          </div>
        </div>
      }
      <h3 class="ch-sel">Seleccionar Habitación de Destino</h3>
      <div class="ch-list">
        @for (fr of freeRooms(); track fr.id) {
          <button class="ch-room" [class.on]="destRoomId === fr.id" (click)="destRoomId = fr.id">
            <div class="ch-room-h"><span class="hash"># {{ fr.number }}</span> <span class="disp">Disponible</span></div>
            <div class="ch-room-t">{{ fr.roomType.name }} · Piso {{ fr.floor || '-' }}</div>
          </button>
        } @empty { <p class="muted">No hay habitaciones disponibles.</p> }
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" (onClick)="changeVisible = false" />
        <p-button label="Confirmar Cambio" icon="pi pi-arrow-right-arrow-left" [disabled]="!destRoomId" (onClick)="goOriginStep()" />
      </ng-template>
    </p-dialog>

    <!-- Paso 2: estado de la habitación origen -->
    <p-dialog [(visible)]="originVisible" [modal]="true" header="Estado de Habitación Origen" [style]="{ width: '32rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <p class="muted" style="margin:0 0 1rem">Al confirmar el cambio, ¿cómo debe quedar la habitación <strong>{{ changeRoom?.number }}</strong>?</p>
      <button class="orig-opt clean" [disabled]="changing()" (click)="doChange('CLEANING')">
        <span class="oo-ico"><i class="pi pi-sparkles"></i></span>
        <span class="oo-body"><strong>Sucia para limpieza</strong><small>Pasa a pendiente de limpieza</small></span>
      </button>
      <button class="orig-opt free" [disabled]="changing()" (click)="doChange('FREE')">
        <span class="oo-ico"><i class="pi pi-check-circle"></i></span>
        <span class="oo-body"><strong>Disponible</strong><small>Queda libre para nueva ocupación</small></span>
      </button>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [disabled]="changing()" (onClick)="originVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Editar habitación (cualquier estado) -->
    <p-dialog [(visible)]="editVisible" [modal]="true" header="Editar Habitación" [style]="{ width: '34rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <p class="ed-sub">Modifica los detalles de la habitación.</p>
      <div class="ed-form">
        <div class="ed-grid">
          <div class="fld"><label>Número</label><input pInputText [(ngModel)]="editForm.number" placeholder="103" /></div>
          <div class="fld"><label>Piso</label><input pInputText [(ngModel)]="editForm.floor" placeholder="1" /></div>
        </div>
        <div class="fld"><label>Torre / Bloque (subalmacén de ropa)</label>
          <p-select [options]="subwarehouses()" optionLabel="name" optionValue="id" [(ngModel)]="editForm.subWarehouseId" [showClear]="true" placeholder="Sin subalmacén" styleClass="w" appendTo="body" />
          @if (subwarehouses().length === 0) { <small class="muted">No hay subalmacenes. Créalos en el almacén ROPA - LIMPIEZA › Subalmacenes.</small> }
        </div>
        <div class="ed-grid">
          <div class="fld"><label>Tipo de Habitación</label>
            <p-select [options]="roomTypes()" optionLabel="name" optionValue="id" [(ngModel)]="editForm.roomTypeId" placeholder="Selecciona" styleClass="w" appendTo="body" />
          </div>
          <div class="fld"><label>Estado</label>
            @if (editRoom?.status === 'OCCUPIED') {
              <input pInputText value="Ocupada" disabled pTooltip="Una habitación ocupada se gestiona desde el Check-out" />
            } @else {
              <p-select [options]="editStatusOptions" optionLabel="label" optionValue="value" [(ngModel)]="editForm.status" styleClass="w" appendTo="body" />
            }
          </div>
        </div>
        <div class="fld"><label>URL de Imagen</label><input pInputText [(ngModel)]="editForm.imageUrl" placeholder="https://ejemplo.com/habitacion.jpg" /></div>
        <div class="fld">
          <label>Atributos de Habitación</label>
          <p class="ed-attr-help">Los heredados vienen del tipo de habitación; desactívalos si no aplican a esta habitación. Los propios solo afectan a esta habitación.</p>
          <div class="ed-attr-group">
            <span class="ed-attr-cap">Heredados del tipo</span>
            <div class="ed-attrs">
              @for (a of editInherited(); track a.id) {
                <button type="button" class="ed-attr inh" [class.off]="!a.active" (click)="toggleInherited(a.id)" [attr.aria-pressed]="a.active" [pTooltip]="a.active ? 'Desactivar en esta habitación' : 'Volver a activar'">
                  <i class="pi" [class.pi-check]="a.active" [class.pi-ban]="!a.active"></i> {{ a.name }}
                </button>
              }
              @if (!editInherited().length) { <span class="muted">El tipo seleccionado no tiene atributos generales.</span> }
            </div>
          </div>
          <div class="ed-attr-group">
            <span class="ed-attr-cap">Propios de esta habitación</span>
            <div class="ed-attrs">
              @for (a of editOwn(); track a.id) {
                <span class="ed-attr own"><i class="pi pi-star-fill"></i> {{ a.name }}
                  <button type="button" class="ed-attr-x" (click)="removeOwn(a.id)" [attr.aria-label]="'Quitar ' + a.name"><i class="pi pi-times"></i></button>
                </span>
              }
              @if (!editOwn().length) { <span class="muted">Sin atributos propios.</span> }
            </div>
            <div class="ed-attr-add">
              <p-select [options]="editAddOpts()" optionLabel="name" optionValue="id" [(ngModel)]="editAttrPick" [filter]="true" filterBy="name" placeholder="Agregar atributo del catálogo…" styleClass="w" appendTo="body" emptyMessage="No hay más atributos en el menú Atributos" />
              <p-button icon="pi pi-plus" label="Agregar" size="small" [disabled]="!editAttrPick" (onClick)="addOwn()" />
            </div>
          </div>
        </div>
        <label class="ed-toggle">
          <span class="ed-tg-body"><strong><i class="pi pi-snowflake"></i> Fríobar</strong><small>Habilitar control de fríobar para esta habitación</small></span>
          <input type="checkbox" [(ngModel)]="editForm.frigobarEnabled" />
        </label>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" [disabled]="savingEdit()" (onClick)="editVisible = false" />
        <p-button label="Guardar Cambios" icon="pi pi-check" [disabled]="!editForm.number || !editForm.roomTypeId || savingEdit()" [loading]="savingEdit()" (onClick)="saveEdit()" />
      </ng-template>
    </p-dialog>

    <!-- Edición rápida de estancia (recepción): teléfono, placa, acompañantes -->
    <p-dialog [(visible)]="stayEditVisible" [modal]="true" [style]="{ width: '46rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><span class="se-h"><i class="pi pi-pencil"></i> {{ stayEditTitle() }}</span></ng-template>
      <div class="se-grid">
        <div class="se-fld"><label><i class="pi pi-phone"></i> Teléfono del titular</label><input pInputText [(ngModel)]="stayEditPhone" placeholder="Ej: 941384060" /></div>
        <div class="se-fld"><label><i class="pi pi-car"></i> Placa de vehículo</label><input pInputText [(ngModel)]="stayEditPlate" placeholder="ABC-123" style="text-transform:uppercase" /></div>
      </div>

      <div class="se-acomp-head">
        <span><i class="pi pi-users"></i> Acompañantes registrados</span>
        <button class="se-add" (click)="showAcompForm = !showAcompForm"><i class="pi pi-plus"></i> Agregar acompañante</button>
      </div>

      @if (showAcompForm) {
        <div class="se-acomp-form">
          <div class="doc-row">
            <input pInputText [(ngModel)]="acompDoc" placeholder="Documento" (keyup.enter)="reniecAcomp()" />
            <button class="reniec-b" [disabled]="acompBusy()" (click)="reniecAcomp()"><i class="pi" [class.pi-search]="!acompBusy()" [class.pi-spin]="acompBusy()" [class.pi-spinner]="acompBusy()"></i> RENIEC</button>
          </div>
          <input pInputText [(ngModel)]="acompName" placeholder="Nombre completo" />
          <button class="se-add2" [disabled]="!acompDoc.trim() || !acompName.trim()" (click)="addAcomp()"><i class="pi pi-check"></i> Añadir</button>
        </div>
      }

      @if (stayEditGuests().length === 0 && stayEditNew().length === 0) {
        <div class="se-empty"><i class="pi pi-users"></i><span>Sin acompañantes registrados</span></div>
      } @else {
        <div class="se-list">
          @for (g of stayEditGuests(); track g.id) {
            <div class="se-row"><span>{{ g.name }}</span><button class="se-x" (click)="removeExistingGuest(g.id)" pTooltip="Quitar"><i class="pi pi-times"></i></button></div>
          }
          @for (g of stayEditNew(); track g.documentNumber) {
            <div class="se-row nw"><span>{{ g.firstName }} {{ g.lastName }} <small>· {{ g.documentNumber }} (nuevo)</small></span><button class="se-x" (click)="removeNewGuest(g.documentNumber)"><i class="pi pi-times"></i></button></div>
          }
        </div>
      }

      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="stayEditVisible = false" />
        <p-button label="Guardar Cambios" icon="pi pi-save" [loading]="savingStayEdit()" (onClick)="saveStayEdit()" />
      </ng-template>
    </p-dialog>

    <!-- Nueva habitación (admin) -->
    <p-dialog [(visible)]="newRoomVisible" [modal]="true" header="Nueva Habitación" [style]="{ width: '32rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <div class="nr-form">
        <div class="fld"><label>Número</label><input pInputText [(ngModel)]="newRoom.number" placeholder="Ej: 104" /></div>
        <div class="fld"><label>Piso</label><input pInputText [(ngModel)]="newRoom.floor" placeholder="Ej: 1" /></div>
        <div class="fld wide"><label>Torre / Bloque (subalmacén de ropa)</label>
          <p-select [options]="subwarehouses()" optionLabel="name" optionValue="id" [(ngModel)]="newRoom.subWarehouseId" [showClear]="true" placeholder="Sin subalmacén" styleClass="w" appendTo="body" />
        </div>
        <div class="fld wide"><label>Tipo de habitación</label>
          <p-select [options]="roomTypes()" optionLabel="name" optionValue="id" [(ngModel)]="newRoom.roomTypeId" placeholder="Selecciona el tipo" styleClass="w" appendTo="body" />
          @if (roomTypes().length === 0) { <small class="req"><i class="pi pi-exclamation-triangle"></i> No hay tipos de habitación. Créalos en Configuraciones › Tipos de Habitación.</small> }
        </div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="newRoomVisible = false" />
        <p-button label="Crear" icon="pi pi-check" [disabled]="!newRoom.number || !newRoom.roomTypeId || savingRoom()" [loading]="savingRoom()" (onClick)="saveNewRoom()" />
      </ng-template>
    </p-dialog>

    <!-- Opciones de renovación -->
    <p-dialog [(visible)]="renovarVisible" [modal]="true" [style]="{ width: renovarStep === 'options' ? '34rem' : '32rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><div class="rh"><h2>Opciones para Habitación {{ renovarRoom?.number }}</h2><span class="muted">{{ renovarRoom?.activeStay?.guestName }}</span></div></ng-template>

      @if (renovarStep === 'options') {
        <div class="opt-grid">
          <button class="opt red" (click)="pickMode('HOURS')"><i class="pi pi-clock"></i><strong>Tiempo Extra</strong><small>Agregar horas adicionales</small></button>
          <button class="opt amber" (click)="pickMode('NIGHTS')"><i class="pi pi-refresh"></i><strong>Renovación (nueva)</strong><small>Extender estadía (noches)</small></button>
        </div>
      } @else if (renovarRoom?.activeStay) {
        @let s = renovarRoom!.activeStay!;
        <div class="rnv">
          <div class="rnv-kv"><span>Salida actual</span><strong>{{ s.plannedCheckoutAt | date: 'dd/MM/yyyy, h:mm a' }}</strong></div>

          @if (renovarMode === 'NIGHTS') {
            <h4 class="rnv-h">Nueva fecha de salida</h4>
            <p-datepicker [(ngModel)]="renovarDate" [inline]="true" [minDate]="renovarMinDate" dateFormat="dd/mm/yy" (onSelect)="recalcRenovar()" styleClass="w" />
            <div class="rnv-kv"><span>Tarifa por noche</span><strong>S/ {{ nightlyRate() | number: '1.2-2' }}</strong></div>
            <div class="rnv-kv"><span>Noches adicionales</span><strong>{{ renovarUnits() }} noche(s)</strong></div>
          } @else {
            <h4 class="rnv-h">Horas adicionales</h4>
            <div class="hours-row">
              @for (h of [1,2,3,4,6,12]; track h) { <button class="hbtn" [class.on]="renovarHours === h" (click)="renovarHours = h; recalcRenovar()">+{{ h }}h</button> }
            </div>
            <div class="fld"><label>Otra cantidad de horas</label>
              <p-inputNumber [(ngModel)]="renovarHours" [min]="1" [max]="48" [showButtons]="true" buttonLayout="horizontal" suffix=" h" (ngModelChange)="recalcRenovar()" styleClass="w" />
              <small>Ingresa cualquier cantidad de horas (ej. 5), además de los botones rápidos.</small>
            </div>
            <div class="rnv-kv"><span>Tarifa por hora</span><strong>S/ {{ hourlyRate() | number: '1.2-2' }}</strong>@if (hourlyRate() === 0) { <small class="warn">sin tarifa configurada</small> }</div>
            <div class="rnv-kv"><span>Nueva salida</span><strong>{{ renovarNewCheckout() | date: 'dd/MM/yyyy, h:mm a' }}</strong></div>
          }

          <div class="guide">Total calculado (referencia): <b>S/ {{ renovarGuide() | number: '1.2-2' }}</b></div>

          <div class="fld"><label>Monto a cobrar por esta renovación (S/)</label>
            <p-inputNumber [(ngModel)]="renovarAmount" mode="decimal" [minFractionDigits]="2" [min]="0" placeholder="Ingrese el monto total a cobrar..." styleClass="w" />
            <small>El monto es libre; el valor de arriba es solo una guía.</small>
          </div>

          <div class="fld"><label>Forma de pago</label>
            <div class="paymode">
              <label><input type="radio" name="pm" value="FULL" [(ngModel)]="renovarPayMode" (ngModelChange)="onPayModeChange()" /> Cobrar todo ahora</label>
              <label><input type="radio" name="pm" value="PARTIAL" [(ngModel)]="renovarPayMode" (ngModelChange)="onPayModeChange()" /> Pago parcial</label>
              <label><input type="radio" name="pm" value="DEFERRED" [(ngModel)]="renovarPayMode" (ngModelChange)="onPayModeChange()" /> Pago diferido (deuda)</label>
            </div>
          </div>

          @if (renovarPayMode !== 'DEFERRED') {
            <div class="methods">
              @for (m of renovarPays; track $index) {
                <div class="method">
                  <div class="m-top"><span>Método {{ $index + 1 }}</span>@if (renovarPays.length > 1) { <button class="x" (click)="removePay($index)"><i class="pi pi-times"></i></button> }</div>
                  <div class="m-grid">
                    <div class="fld"><label>Tipo</label><p-select [options]="renovarPayMethods" optionLabel="label" optionValue="value" [(ngModel)]="m.method" styleClass="w" appendTo="body" /></div>
                    <div class="fld"><label>Monto (S/)</label><p-inputNumber [(ngModel)]="m.amount" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div>
                    @if (m.method === 'CASH') { <div class="fld"><label>Con cuánto paga</label><p-inputNumber [(ngModel)]="m.received" mode="decimal" [minFractionDigits]="2" [min]="0" styleClass="w" /></div> }
                    @else { <div class="fld"><label>Código de verificación *</label><input pInputText [(ngModel)]="m.reference" placeholder="N° de operación (obligatorio)" /></div> }
                  </div>
                </div>
              }
              <button class="add-pay" (click)="addPay()"><i class="pi pi-plus"></i> Agregar método de pago</button>
              <div class="pay-sum"><span>Cobrado ahora: <b>S/ {{ paidNow() | number: '1.2-2' }}</b></span>@if (renovVuelto() > 0) { <span class="vuelto-r">Vuelto: S/ {{ renovVuelto() | number: '1.2-2' }}</span> }@if (renovarAmount && paidNow() < (renovarAmount || 0)) { <span class="debt">Queda deuda: S/ {{ (renovarAmount || 0) - paidNow() | number: '1.2-2' }}</span> }</div>
            </div>
          }

          <div class="fld"><label>Notas (opcional)</label><input pInputText [(ngModel)]="renovarNotes" placeholder="Notas sobre la renovación..." /></div>
          <label class="rnv-toggle"><span><strong>¿Desea limpieza de renovación?</strong><small>La habitación sigue ocupada; no pasa a Disponible.</small></span><input type="checkbox" [(ngModel)]="renovarCleaning" /></label>
        </div>
      }

      <ng-template pTemplate="footer">
        @if (renovarStep === 'form') { <p-button label="Volver" severity="secondary" [text]="true" icon="pi pi-arrow-left" (onClick)="renovarStep = 'options'" /> }
        <p-button label="Cancelar" severity="secondary" [text]="true" [disabled]="savingRenovar()" (onClick)="renovarVisible = false" />
        @if (renovarStep === 'form') { <p-button label="Confirmar Renovación" icon="pi pi-check" [loading]="savingRenovar()" (onClick)="confirmRenovar()" /> }
      </ng-template>
    </p-dialog>

    <!-- Carga inicial de dotación BASE tras crear habitación -->
    <p-dialog [(visible)]="dotacionVisible" [modal]="true" header="Carga inicial de inventario" [style]="{ width: '30rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <p class="muted" style="margin:0 0 1rem">¿Deseas realizar la carga inicial de <strong>dotación base</strong> para la habitación <strong>{{ createdRoomNumber }}</strong>?</p>
      <div class="dot-opts">
        <button class="dot-opt green" [disabled]="loadingDotacion()" (click)="loadDotacionBase()"><i class="pi pi-box"></i><span><strong>Cargar dotación inicial</strong><small>Deja la habitación con la dotación base de su tipo</small></span></button>
        <button class="dot-opt" [disabled]="loadingDotacion()" (click)="editDotacionInicial()"><i class="pi pi-pencil"></i><span><strong>Editar cantidades antes de confirmar</strong><small>Abre el inventario inicial para ajustar</small></span></button>
        <button class="dot-opt" [disabled]="loadingDotacion()" (click)="dotacionVisible = false"><i class="pi pi-times"></i><span><strong>Crear sin stock</strong><small>La habitación queda sin inventario inicial</small></span></button>
      </div>
    </p-dialog>

    <!-- Reportar falla de la habitación -->
    <p-dialog [(visible)]="mantVisible" [modal]="true" header="Reportar falla" [style]="{ width: '48rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <p class="muted" style="margin:0 0 0.8rem">Reporta una o más fallas de la habitación <strong>{{ mantRoom?.roomType?.name }} - {{ mantRoom?.number }}</strong>. La <strong>gravedad</strong> la define la configuración; las <strong>críticas bloquean el alquiler</strong>.</p>
      @if (faultCatLoading()) {
        <p class="muted"><i class="pi pi-spin pi-spinner"></i> Cargando catálogo de fallas…</p>
      } @else if (!faultCatalog().length) {
        <p class="muted">No hay fallas configuradas. Pídele al administrador que las cargue en <strong>Configuraciones → Ítems de Mantenimiento</strong>.</p>
      } @else {
        <div class="fault-lines">
          @for (line of faultLines; track $index) {
            <div class="fault-line">
              <div class="fl-row">
                <div class="fl-col">
                  <label>Categoría</label>
                  <p-select [options]="faultCatOpts()" optionLabel="label" optionValue="value" [ngModel]="line.category" (onChange)="onLineCategory(line, $event.value)" appendTo="body" styleClass="wsel" placeholder="Elegir categoría" />
                </div>
                <div class="fl-col">
                  <label>Falla</label>
                  <p-select [options]="fallaOpts(line.category)" optionLabel="label" optionValue="value" [ngModel]="line.faultTypeId" (onChange)="onLineFalla(line, $event.value)" appendTo="body" styleClass="wsel" placeholder="Elegir falla" [disabled]="!line.category" />
                </div>
                @if (faultLines.length > 1) {
                  <button class="fl-del" title="Quitar" (click)="removeFaultLine($index)"><i class="pi pi-times"></i></button>
                }
              </div>
              @if (line.severity) {
                <div class="fl-sev">
                  Gravedad:
                  <span class="sevb" [class.leve]="line.severity==='LEVE'" [class.inter]="line.severity==='INTERMEDIA'" [class.crit]="line.severity==='CRITICA'">{{ sevShort(line.severity) }}</span>
                  @if (line.severity==='CRITICA') { <span class="fl-warn"><i class="pi pi-lock"></i> bloquea el alquiler</span> }
                </div>
              }
              <input pInputText [(ngModel)]="line.observacion" placeholder="Observación (opcional)" class="fl-obs" />
              <div class="fl-photo">
                <label class="fl-up"><i class="pi pi-camera"></i> {{ line.photo ? 'Cambiar foto' : 'Adjuntar foto' }}<input type="file" accept="image/*" (change)="onFaultPhoto(line, $event)" hidden /></label>
                @if (line.photo) { <img [src]="line.photo" class="fl-thumb" alt="foto" /> <button class="fl-rmphoto" (click)="line.photo = null" title="Quitar foto"><i class="pi pi-trash"></i></button> }
              </div>
            </div>
          }
        </div>
        <button class="fl-add" (click)="addFaultLine()"><i class="pi pi-plus"></i> Agregar otra falla</button>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="mantVisible = false" />
        <p-button label="Registrar falla" icon="pi pi-flag" [disabled]="!canMant() || savingMant()" [loading]="savingMant()" (onClick)="confirmMantenimiento()" />
      </ng-template>
    </p-dialog>

    <app-folio-estancia [(visible)]="folioVisible" [stayId]="folioStayId" (changed)="reload()" />

    <!-- Stock actual del frigobar (solo lectura; todos los usuarios) -->
    <app-frigobar-inventory [(visible)]="frigoStockVisible" [roomId]="frigoStockRoom?.id || ''" [roomNumber]="frigoStockRoom?.number || ''" (transferred)="reload()" />
  `,
  styles: [
    `
      :host { display: block; }
      .fg-click { cursor: pointer; }
      .fg-click:hover { filter: brightness(1.12); text-decoration: underline; }
      .fg-tbl { width: 100%; border-collapse: collapse; }
      .fg-tbl th, .fg-tbl td { padding: 0.45rem 0.6rem; border-bottom: 1px solid var(--p-content-border-color, #24324a); font-size: 0.88rem; text-align: left; }
      .fg-tbl th { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.03em; }
      .fg-tbl .c { text-align: center; } .fg-tbl .r { text-align: right; }
      .fg-tbl tfoot td { border-top: 2px solid var(--p-content-border-color, #24324a); border-bottom: 0; }
      .fg-sku { color: var(--p-text-muted-color, #8aa0bd); }
      .fg-loc { display: inline-block; padding: 0.1rem 0.5rem; border-radius: 99px; font-size: 0.72rem; font-weight: 700; background: rgba(59,130,246,0.16); color: #3b82f6; }
      .fg-loc.bandeja { background: rgba(236,72,153,0.16); color: #ec4899; }
      .fg-empty { text-align: center; color: var(--p-text-muted-color, #8aa0bd); padding: 1rem 0; }
      .fg-note { margin: 0.75rem 0 0; font-size: 0.78rem; color: var(--p-text-muted-color, #8aa0bd); display: flex; gap: 0.4rem; align-items: flex-start; }
      .board { background: #0b1018; min-height: 100%; margin: -1.5rem; padding: 1.5rem; color: #e6e9ef; }
      h1 { margin: 0; font-size: 1.7rem; color: #fff; }
      .top { margin-bottom: 1.25rem; }
      .title-row { display: flex; align-items: center; gap: 1.25rem; flex-wrap: wrap; justify-content: space-between; }
      .views { display: inline-flex; background: #131b27; border: 1px solid #1f2a3a; border-radius: 10px; padding: 3px; gap: 2px; }
      .views button { background: transparent; border: 0; color: #9fb0c3; padding: 0.45rem 0.85rem; border-radius: 8px; cursor: pointer; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 0.4rem; }
      .views button.active { background: #0f9b6c; color: #fff; }
      .actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .act { background: #131b27; border: 1px solid #243245; color: #cdd8e6; border-radius: 10px; padding: 0.55rem 0.95rem; cursor: pointer; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 0.45rem; }
      .act:hover { border-color: #10b981; }
      .act.primary { background: #7c2d4d; border-color: #b03a68; color: #ffd9e7; }
      .filters { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-top: 1rem; }
      .f { position: relative; display: inline-flex; align-items: center; }
      .f i { position: absolute; left: 0.7rem; color: #6b7a90; }
      .f input { background: #131b27; border: 1px solid #243245; color: #e6e9ef; border-radius: 8px; padding: 0.55rem 0.7rem 0.55rem 2rem; width: 240px; }
      :host ::ng-deep .dk .p-select { background: #131b27; border-color: #243245; }
      :host ::ng-deep .dk .p-select-label { color: #cdd8e6; }
      .refresh { background: #131b27; border: 1px solid #243245; color: #cdd8e6; border-radius: 8px; padding: 0.55rem 0.7rem; cursor: pointer; }

      .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1.1rem; }
      .grid.compacta { grid-template-columns: repeat(4, 1fr); gap: 0.75rem; }
      .grid.real { grid-template-columns: repeat(3, 1fr); }
      @media (max-width: 1100px) { .grid, .grid.real { grid-template-columns: repeat(2, 1fr); } .grid.compacta { grid-template-columns: repeat(3, 1fr); } }
      @media (max-width: 680px) { .grid, .grid.real, .grid.compacta { grid-template-columns: 1fr; } }
      .card { border-radius: 16px; padding: 1.1rem 1.2rem; color: #fff; display: flex; flex-direction: column; gap: 0.5rem; min-height: 230px; box-shadow: 0 8px 22px rgba(0,0,0,0.35); }
      .grid.compacta .card { min-height: 150px; padding: 0.85rem; gap: 0.35rem; }
      .grid.real .card { min-height: 260px; }
      /* Cabecera estilo RIZZOS: número + piso a la izquierda; tipo + estado a la derecha */
      .rc-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; }
      .rc-left { display: inline-flex; align-items: center; gap: 0.6rem; }
      .rc-badges { display: inline-flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; }
      .num { font-size: 1.45rem; font-weight: 800; }
      .piso { font-size: 0.75rem; background: rgba(0,0,0,0.28); padding: 0.22rem 0.6rem; border-radius: 999px; display: inline-flex; align-items: center; gap: 0.3rem; }
      .rc-type { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; background: rgba(0,0,0,0.32); padding: 0.28rem 0.7rem; border-radius: 999px; }
      .rc-state { font-size: 0.78rem; font-weight: 700; background: rgba(255,255,255,0.16); padding: 0.28rem 0.7rem; border-radius: 999px; white-space: nowrap; }
      /* Indicador FRIGOBAR (solo comunica que la habitación tiene frigobar). */
      .frigo-row { margin: 0.3rem 0 0.1rem; }
      .frigo-ind { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.04em; color: #bae6fd; background: rgba(56,189,248,0.16); border: 1px solid rgba(56,189,248,0.4); padding: 0.24rem 0.6rem; border-radius: 999px; white-space: nowrap; }
      .frigo-ind.sm { font-size: 0.66rem; padding: 0.2rem 0.5rem; }
      .frigo-ind.pulse { animation: frigoPulse 1.8s ease-in-out infinite; }
      @keyframes frigoPulse { 0%, 100% { transform: scale(1); box-shadow: 0 0 0 rgba(56,189,248,0); } 50% { transform: scale(1.06); box-shadow: 0 0 12px rgba(56,189,248,0.65); border-color: rgba(125,211,252,0.9); } }
      @media (prefers-reduced-motion: reduce) { .frigo-ind.pulse { animation: none; } }
      .rc-line { height: 1px; background: rgba(255,255,255,0.22); margin: 0.35rem 0; }
      .rc-body { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.5rem; text-align: center; }
      .rc-body > i { font-size: 1.7rem; opacity: 0.9; }
      .grid.compacta .rc-line, .grid.compacta .rc-body > i { display: none; }
      /* Vista compacta agrupada por piso (paneles claros con tarjetas pequeñas). */
      .floor-groups { display: flex; flex-direction: column; gap: 1.1rem; margin-top: 0.5rem; }
      .fg { background: #ffffff; border: 1px solid #e6e9f0; border-radius: 14px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
      .fg-head { display: flex; align-items: center; gap: 0.6rem; padding: 0.8rem 1.1rem; background: #f5f7fa; border-bottom: 1px solid #eceff4; border-radius: 14px 14px 0 0; }
      .fg-n { width: 26px; height: 26px; border-radius: 50%; background: #d1fae5; color: #059669; font-weight: 800; font-size: 0.8rem; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
      .fg-head strong { font-size: 1.05rem; color: #111827; }
      .fg-count { color: #9ca3af; font-size: 0.9rem; }
      .fg-cards { display: flex; flex-wrap: wrap; gap: 1rem; padding: 1.1rem; }
      .ccard { position: relative; width: 150px; min-height: 92px; border-radius: 14px; padding: 0.8rem 0.95rem; color: #fff; cursor: pointer; display: flex; flex-direction: column; box-shadow: 0 2px 6px rgba(0,0,0,0.18); transition: transform 0.1s ease, filter 0.1s ease; }
      .ccard:hover { transform: translateY(-2px); filter: brightness(1.06); }
      .cc-num { font-size: 1.5rem; font-weight: 800; line-height: 1; }
      .cc-type { font-size: 0.72rem; opacity: 0.92; margin-top: 0.25rem; letter-spacing: 0.03em; }
      .cc-menu { position: absolute; top: 0.45rem; right: 0.35rem; background: transparent; border: 0; color: rgba(255,255,255,0.9); cursor: pointer; padding: 0.15rem 0.35rem; border-radius: 6px; line-height: 1; }
      .cc-menu:hover { background: rgba(255,255,255,0.2); }
      .cc-pop { position: absolute; top: 2rem; right: 0.35rem; z-index: 30; background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.22); padding: 0.3rem; min-width: 184px; max-height: min(70vh, 28rem); overflow-y: auto; display: flex; flex-direction: column; }
      .cc-pop button { display: flex; align-items: center; gap: 0.5rem; background: transparent; border: 0; color: #1f2937; padding: 0.5rem 0.6rem; border-radius: 7px; cursor: pointer; font-size: 0.85rem; text-align: left; }
      .cc-pop button:hover { background: #f3f4f6; }
      .cc-pop button.dg { color: #dc2626; }
      .cc-backdrop { position: fixed; inset: 0; z-index: 20; }
      /* Menú "Acciones de habitación" (⋯) en tarjetas normal/real */
      .ocard, .card { position: relative; }
      .ocard .oc-head, .card .rc-head { padding-right: 2.2rem; }
      .ra-menu { position: absolute; top: 0.5rem; right: 0.5rem; z-index: 15; width: 1.9rem; height: 1.9rem; display: inline-flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.22); border: 1px solid rgba(255,255,255,0.25); color: #fff; border-radius: 8px; cursor: pointer; line-height: 1; }
      .ra-menu:hover { background: rgba(0,0,0,0.38); }
      .ra-pop { position: absolute; top: 2.6rem; right: 0.5rem; z-index: 40; width: min(20rem, 88vw); max-height: min(70vh, 30rem); overflow-y: auto; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,0.28); padding: 0.35rem; display: flex; flex-direction: column; }
      .ra-head { font-size: 0.72rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; color: #6b7280; padding: 0.35rem 0.55rem 0.2rem; }
      .ra-list { display: flex; flex-direction: column; }
      .ra-i { display: flex; align-items: center; gap: 0.55rem; width: 100%; background: transparent; border: 0; color: #1f2937; padding: 0.6rem; border-radius: 8px; cursor: pointer; font-size: 0.9rem; text-align: left; }
      .ra-i i { width: 1.1rem; text-align: center; color: #6b7280; flex: 0 0 auto; }
      .ra-i:hover:not(:disabled) { background: #f3f4f6; }
      .ra-i.dg, .ra-i.dg i { color: #dc2626; }
      .ra-i:disabled { opacity: 0.55; cursor: not-allowed; }
      .ra-i.prox, .ra-i.prox i { color: #9ca3af; }
      .ra-i .px { margin-left: auto; font-size: 0.68rem; font-weight: 700; color: #9ca3af; background: #f3f4f6; border-radius: 999px; padding: 0.1rem 0.5rem; }
      .ra-sep { height: 1px; background: #eceef1; margin: 0.3rem 0.4rem; }
      .cc-pop .ra-i { font-size: 0.85rem; padding: 0.5rem 0.6rem; }
      .fl-list { display: flex; flex-direction: column; gap: 0.55rem; }
      .fl-item { border: 1px solid #e5e7eb; border-left: 3px solid #d1d5db; border-radius: 10px; padding: 0.55rem 0.7rem; display: flex; flex-direction: column; gap: 0.2rem; }
      .fl-item.crit { border-left-color: #dc2626; }
      .fl-top { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
      .fl-badge { font-size: 0.7rem; font-weight: 700; border-radius: 999px; padding: 0.1rem 0.55rem; background: #f3f4f6; color: #6b7280; }
      .fl-badge.open { background: #fee2e2; color: #b91c1c; }
      .fl-badge.done { background: #dcfce7; color: #15803d; }
      .fl-desc { color: #4b5563; font-size: 0.82rem; }
      .fl-cat { color: #6b7280; font-size: 0.74rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; }
      .fl-ph { max-width: 120px; max-height: 90px; object-fit: cover; border-radius: 8px; border: 1px solid #e5e7eb; margin-top: 0.2rem; }
      .fl-foot { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.2rem; }
      .fl-date { color: #9ca3af; font-size: 0.74rem; }
      .fl-done { color: #15803d; font-size: 0.74rem; font-weight: 600; display: inline-flex; align-items: center; gap: 0.25rem; }
      .fl-resolve { border: 1px solid #16a34a; background: #dcfce7; color: #15803d; border-radius: 8px; padding: 0.3rem 0.7rem; font-size: 0.78rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.3rem; }
      .fl-resolve:hover { background: #bbf7d0; }
      .rf { display: flex; flex-direction: column; gap: 0.5rem; }
      .rf-top { display: flex; align-items: center; gap: 0.5rem; }
      .rf label { font-size: 0.8rem; font-weight: 700; color: #374151; margin-top: 0.3rem; }
      .rf textarea[pInputText], .rf input[pInputText] { width: 100%; }
      .rf-up-row { display: flex; align-items: center; gap: 0.6rem; margin-top: 0.3rem; }
      .note-ta { width: 100%; resize: vertical; font: inherit; }
      @media (max-width: 680px) { .ccard { width: calc(50% - 0.5rem); } }
      .caption { font-size: 1.05rem; font-weight: 600; }
      .rc-foot { margin-top: auto; display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding-top: 0.6rem; flex-wrap: wrap; }
      /* Bloque de reposición pendiente de frigobar (informativo; NO bloquea el alquiler). */
      .frc { margin: 0.6rem 0; background: rgba(0,0,0,0.28); border: 1px solid rgba(255,255,255,0.16); border-radius: 12px; padding: 0.7rem 0.8rem; color: #fff; text-align: left; }
      .frc-h { display: flex; align-items: center; gap: 0.55rem; } .frc-h > .pi { font-size: 1.3rem; color: #fbbf24; } .frc-h b { display: block; font-size: 0.92rem; } .frc-h small { opacity: 0.8; font-size: 0.72rem; letter-spacing: 0.04em; }
      .frc-sub { margin: 0.55rem 0 0.35rem; font-size: 0.7rem; font-weight: 700; opacity: 0.85; letter-spacing: 0.04em; }
      .frc-list { display: flex; flex-direction: column; gap: 0.3rem; }
      .frc-l { display: flex; justify-content: space-between; gap: 0.5rem; background: rgba(0,0,0,0.25); border-radius: 8px; padding: 0.4rem 0.6rem; font-weight: 600; } .frc-q { font-weight: 800; }
      .frc-msg, .frc-ok { margin-top: 0.4rem; font-size: 0.76rem; display: flex; align-items: center; gap: 0.35rem; } .frc-msg { font-style: italic; color: #fde68a; } .frc-ok { color: #bbf7d0; }
      .frc-btn { margin-top: 0.55rem; width: 100%; background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.22); color: #fff; border-radius: 9px; padding: 0.55rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; }
      /* Banner de falla en la card */
      .rsv { display: flex; flex-direction: column; gap: 0.15rem; width: 100%; margin: 0.5rem 0; padding: 0.5rem 0.7rem; border-radius: 10px; border: 1px solid rgba(221,214,254,0.55); background: rgba(91,33,182,0.82); color: #fff; text-align: left; cursor: pointer; font: inherit; }
      /* Fase 1 · recuadro de condición dentro de la card RESERVADA (fondos claros + texto oscuro: legible) */
      .rbox { display: flex; flex-direction: column; gap: 0.3rem; width: 100%; margin: 0.5rem 0; padding: 0.55rem 0.7rem; border-radius: 10px; border: 1px solid transparent; text-align: left; cursor: pointer; font: inherit; }
      .rbox:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      .rbox.c-CONFIRMADA { background: #bbf7d0; color: #052e16; border-color: #4ade80; }
      .rbox.c-CON_ANTICIPO { background: #bae6fd; color: #082f49; border-color: #38bdf8; }
      .rbox.c-TENTATIVA { background: #fef08a; color: #422006; border-color: #facc15; }
      .rbox.c-LLEGADA_RETRASADA { background: #d1d5db; color: #111827; border-color: #9ca3af; }
      .rbox-h { display: flex; align-items: center; gap: 0.4rem; font-size: 0.78rem; letter-spacing: 0.04em; }
      .rbox-who { font-size: 0.74rem; font-weight: 600; opacity: 0.85; }
      .rbox-dl { margin: 0; display: grid; gap: 0.1rem; }
      .rbox-dl div { display: flex; justify-content: space-between; gap: 0.5rem; font-size: 0.74rem; }
      .rbox-dl dt { opacity: 0.8; } .rbox-dl dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; text-align: right; }
      .rbox-dl small { font-weight: 500; opacity: 0.8; }
      .rbox-warn { align-self: flex-start; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.05em; color: #7f1d1d; background: rgba(254,202,202,0.9); border: 1px solid #f87171; border-radius: 6px; padding: 0.1rem 0.45rem; display: inline-flex; align-items: center; gap: 0.3rem; }
      .rbox-note { font-size: 0.7rem; opacity: 0.85; display: inline-flex; align-items: center; gap: 0.3rem; }
      .rsv small { font-size: 0.72rem; opacity: 0.92; }
      .rsv-h { display: flex; align-items: center; gap: 0.4rem; font-size: 0.78rem; letter-spacing: 0.03em; }
      .rsv.tol { background: rgba(180,83,9,0.7); }
      .rsv.out { background: rgba(185,28,28,0.78); }
      .rsv:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      .flc { margin: 0.6rem 0; background: rgba(0,0,0,0.28); border: 1px solid rgba(255,255,255,0.18); border-radius: 12px; padding: 0.7rem 0.8rem; color: #fff; text-align: left; }
      .flc.crit { background: rgba(127,15,15,0.55); border-color: rgba(248,113,113,0.7); }
      .flc-h { display: flex; align-items: center; gap: 0.55rem; }
      .flc-h i { font-size: 1.1rem; }
      .flc-h div { flex: 1; display: flex; flex-direction: column; }
      .flc-h b { font-size: 0.82rem; letter-spacing: 0.02em; }
      .flc-h small { font-size: 0.75rem; opacity: 0.9; }
      .flc .sevb { font-size: 0.68rem; font-weight: 800; border-radius: 999px; padding: 0.1rem 0.5rem; }
      .flc .sevb.leve { color: #1f2937; background: #cbd5e1; }
      .flc .sevb.inter { color: #7c2d12; background: #fcd34d; }
      .flc .sevb.crit { color: #fff; background: #dc2626; }
      .flc-msg { margin-top: 0.45rem; font-size: 0.76rem; font-weight: 700; display: flex; align-items: center; gap: 0.3rem; color: #fecaca; }
      .flc-btn { margin-top: 0.55rem; width: 100%; background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.22); color: #fff; border-radius: 9px; padding: 0.5rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; }
      .rc-attrs { font-style: italic; font-size: 0.8rem; opacity: 0.85; }
      .rc-acts { display: inline-flex; gap: 0.45rem; }
      .cta.light { background: rgba(255,255,255,0.95); color: #0b1018; }
      .cta.reg { background: #10b981; color: #04130d; }
      .cta.reg:hover { filter: brightness(1.08); }
      /* Fase 2 · «Confirmar llegada» (reserva): lavanda sobre la card morada, distinto de Registrar/Editar. */
      .cta.arr { background: #ddd6fe; color: #3b0764; border: 1px solid #c4b5fd; }
      .cta.arr:hover { filter: brightness(1.06); }
      /* Fase 2 · card con recuadro de reserva: sin alto mínimo ni cuerpo expandido (menos espacio vacío). */
      .card.has-resv { min-height: 0; gap: 0.35rem; }
      .grid.real .card.has-resv { min-height: 0; }
      .card.has-resv .rc-body { flex: 0 0 auto; flex-direction: row; gap: 0.45rem; }
      .card.has-resv .rc-body > i { font-size: 1.15rem; }
      .card.has-resv .caption { font-size: 0.92rem; }
      .card.has-resv .rc-line { margin: 0.15rem 0; }
      .card.has-resv .rbox { margin: 0.2rem 0; }
      .card.has-resv .rc-foot { padding-top: 0.35rem; }
      .card.has-resv .rc-acts { flex-wrap: wrap; justify-content: flex-end; }
      .ra-i .px.rv { color: #5b21b6; background: #ede9fe; }
      .cta.trash { background: rgba(0,0,0,0.28); color: #fecaca; border: 1px solid rgba(239,68,68,0.5); }
      .cta.trash:hover { background: #ef4444; color: #fff; }
      /* En el pie las acciones miden por contenido (no 100%) para no desbordar la card */
      .rc-foot .cta { width: auto; flex: 0 0 auto; padding: 0.5rem 0.85rem; white-space: nowrap; }
      .rc-attrs { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .guest { font-weight: 700; }
      .cap { font-size: 0.8rem; }
      .debe { margin-top: 0.3rem; background: rgba(0,0,0,0.3); color: #fde68a; border: 1px solid rgba(251,191,36,0.5); padding: 0.2rem 0.6rem; border-radius: 999px; font-size: 0.8rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; }
      .muted { opacity: 0.8; }
      .foot { margin-top: auto; }
      .cta { width: 100%; background: rgba(255,255,255,0.92); color: #0b1018; border: 0; border-radius: 10px; padding: 0.6rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.4rem; justify-content: center; }
      .cta.ghost { background: rgba(0,0,0,0.28); color: #fff; }
      .cta:disabled { opacity: 0.6; cursor: default; }
      .foot-row { display: flex; gap: 0.4rem; }
      .foot-row .cta { flex: 1; }
      .cta.sm { flex: 0 0 auto; width: auto; padding: 0.6rem 0.7rem; }
      .act.new { background: #10b981; color: #06281c; border-color: #10b981; font-weight: 700; }
      .nr-form { display: grid; grid-template-columns: 1fr 1fr; gap: 0.9rem; }
      .nr-form .fld { display: flex; flex-direction: column; gap: 0.35rem; } .nr-form .fld.wide { grid-column: 1 / -1; }
      .nr-form label { font-size: 0.82rem; color: #9fb0c3; }
      .nr-form input[pInputText] { width: 100%; }
      :host ::ng-deep .nr-form .w { width: 100%; }
      .nr-form .req { color: #f59e0b; font-size: 0.78rem; display: flex; align-items: center; gap: 0.3rem; }
      .ch-form { display: flex; flex-direction: column; gap: 0.4rem; }
      .ch-form label { font-size: 0.82rem; color: #9fb0c3; margin-top: 0.3rem; }
      :host ::ng-deep .ch-form .w .p-select { width: 100%; }
      .ch-opts { display: flex; flex-direction: column; gap: 0.4rem; }
      .ch-opts .radio { display: flex; align-items: center; gap: 0.5rem; font-size: 0.88rem; cursor: pointer; }
      /* Cambiar de habitación (rediseño) */
      .ch-head h2 { margin: 0; font-size: 1.3rem; color: #fff; display: flex; align-items: center; gap: 0.5rem; } .ch-head h2 .pi { color: #a855f7; }
      .ch-head p { margin: 0.3rem 0 0; color: #8b97a8; font-size: 0.88rem; }
      .ch-info { background: #0b1320; border: 1px solid #1c2738; border-radius: 12px; padding: 1rem 1.2rem; margin-bottom: 1rem; }
      .ch-info h3, .ch-sel { margin: 0 0 0.7rem; font-size: 0.95rem; color: #cdd8e6; }
      .ch-sel { margin-top: 0.4rem; }
      .ch-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.9rem 1.5rem; }
      .ch-grid .lbl { display: block; color: #8b97a8; font-size: 0.78rem; margin-bottom: 0.2rem; } .ch-grid strong { color: #fff; }
      .ch-list { display: flex; flex-direction: column; gap: 0.6rem; max-height: 18rem; overflow-y: auto; padding-right: 0.3rem; }
      .ch-room { text-align: left; background: #0e1622; border: 1px solid #243245; border-radius: 12px; padding: 0.9rem 1.1rem; cursor: pointer; color: #e6e9ef; }
      .ch-room:hover { border-color: #3b4d66; } .ch-room.on { border-color: #a855f7; box-shadow: 0 0 0 2px rgba(168,85,247,0.3); }
      .ch-room-h { display: flex; align-items: center; gap: 0.6rem; } .ch-room-h .hash { font-size: 1.05rem; font-weight: 800; }
      .ch-room-h .disp { font-size: 0.72rem; font-weight: 700; color: #34d399; background: rgba(16,185,129,0.14); border-radius: 999px; padding: 0.1rem 0.55rem; }
      .ch-room-t { color: #8b97a8; font-size: 0.85rem; margin-top: 0.25rem; }
      .orig-opt { width: 100%; display: flex; align-items: center; gap: 0.9rem; text-align: left; background: #0e1622; border: 1px solid #243245; border-radius: 12px; padding: 1rem 1.1rem; cursor: pointer; color: #e6e9ef; margin-bottom: 0.7rem; }
      .orig-opt:hover:not(:disabled) { border-color: #3b4d66; } .orig-opt:disabled { opacity: 0.5; cursor: default; }
      .orig-opt.clean:hover:not(:disabled) { border-color: #f59e0b; } .orig-opt.free:hover:not(:disabled) { border-color: #10b981; }
      .oo-ico { width: 42px; height: 42px; border-radius: 10px; display: grid; place-items: center; flex: 0 0 auto; }
      .orig-opt.clean .oo-ico { background: rgba(245,158,11,0.16); color: #fbbf24; } .orig-opt.free .oo-ico { background: rgba(16,185,129,0.16); color: #34d399; }
      .oo-body strong { display: block; } .oo-body small { color: #8b97a8; }
      .empty { grid-column: 1/-1; text-align: center; padding: 2rem; }
      :host ::ng-deep .dk-dialog .p-dialog-content, :host ::ng-deep .dk-dialog .p-dialog-header, :host ::ng-deep .dk-dialog .p-dialog-footer { background: #0e1622; color: #e6e9ef; }
      .co-pend { background: #2a1410; border: 1px solid #7f1d1d; border-radius: 10px; padding: 0.8rem 0.9rem; margin-bottom: 0.8rem; }
      .co-pend h3 { margin: 0 0 0.3rem; color: #fca5a5; font-size: 1rem; display: flex; align-items: center; gap: 0.4rem; }
      .co-pend p { margin: 0; font-size: 0.85rem; color: #e6e9ef; } .co-pend .amt { color: #f87171; }
      .co-guest { display: flex; flex-direction: column; gap: 0.15rem; background: #0e1622; border: 1px solid #1f2a3a; border-radius: 10px; padding: 0.7rem 0.9rem; margin-bottom: 0.7rem; }
      .co-guest .lbl { font-size: 0.72rem; color: #8b97a8; text-transform: uppercase; letter-spacing: 0.04em; }
      .co-opts { background: #2a1d12; border: 1px solid #6b4f2a; border-radius: 8px; padding: 0.6rem 0.8rem; margin-top: 0.7rem; font-size: 0.78rem; color: #fcd9a8; }
      .co-opts p { margin: 0.2rem 0 0; } .co-opts b { color: #fbbf24; }
      .co-late { background: #2a1d12; border: 1px solid #6b4f2a; color: #fbbf24; padding: 0.5rem 0.7rem; border-radius: 8px; font-size: 0.82rem; margin-bottom: 0.6rem; }
      .co-kv { display: flex; justify-content: space-between; padding: 0.35rem 0; font-size: 0.95rem; }
      .co-kv.total { border-top: 1px solid #243245; margin-top: 0.4rem; padding-top: 0.55rem; font-weight: 700; }
      .co-kv.total.debt strong { color: #fbbf24; }
      /* PRE CHECK-OUT (rediseño por filas con tile de color) */
      .co-guest2 { display: flex; justify-content: space-between; gap: 0.8rem; flex-wrap: wrap; background: #0e1622; border: 1px solid #1f2a3a; border-radius: 12px; padding: 0.7rem 0.9rem; margin-bottom: 0.7rem; }
      .co-g-name { display: block; font-size: 1.05rem; color: #fff; margin: 0.1rem 0; } .co-g-doc { display: flex; gap: 0.9rem; flex-wrap: wrap; color: #9fb0c3; font-size: 0.82rem; } .co-g-doc .pi { color: #6b7f96; }
      .co-g-dates { display: flex; gap: 0.5rem; } .co-date { background: #0b1220; border: 1px solid #22304a; border-radius: 8px; padding: 0.35rem 0.6rem; text-align: center; } .co-date small { display: block; color: #8aa0bd; font-size: 0.64rem; } .co-date b { font-size: 0.9rem; }
      .co-row { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 0.7rem; background: #0e1622; border: 1px solid #1f2a3a; border-radius: 12px; padding: 0.7rem 0.85rem; margin-bottom: 0.5rem; }
      .co-row.late { border-color: #6b2a2a; } .co-row.frigo.warn { border-color: #7a5b1e; }
      .co-ic { width: 2.5rem; height: 2.5rem; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; font-size: 1.2rem; } .co-ic.red { background: rgba(244,63,94,0.16); color: #fb7185; } .co-ic.green { background: rgba(16,185,129,0.16); color: #34d399; } .co-ic.blue { background: rgba(59,130,246,0.18); color: #60a5fa; }
      .co-row-b { min-width: 0; } .co-row-t { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; font-weight: 800; color: #fff; font-size: 1rem; } .co-row-b small { display: block; color: #8aa0bd; font-size: 0.76rem; margin-top: 0.1rem; }
      .co-badge { font-size: 0.66rem; font-weight: 800; padding: 0.15rem 0.5rem; border-radius: 999px; text-transform: none; letter-spacing: 0.02em; } .co-badge.red { background: rgba(244,63,94,0.2); color: #fda4af; } .co-badge.yellow { background: rgba(245,158,11,0.2); color: #fcd34d; } .co-badge.green { background: rgba(16,185,129,0.2); color: #6ee7b7; } .co-badge.blue { background: rgba(59,130,246,0.2); color: #93c5fd; }
      .co-amt { font-size: 1.15rem; font-weight: 800; color: #fff; white-space: nowrap; } .co-amt.red { color: #fb7185; }
      .co-link { background: none; border: 0; color: #60a5fa; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 0.2rem; white-space: nowrap; font-size: 0.92rem; } .co-link:hover { color: #93c5fd; }
      .co-ok { color: #34d399; font-size: 1.4rem; }
      .co-banner { display: flex; gap: 0.5rem; align-items: flex-start; border-radius: 10px; padding: 0.55rem 0.7rem; margin: -0.1rem 0 0.6rem; font-size: 0.78rem; line-height: 1.35; } .co-banner .pi { margin-top: 0.1rem; } .co-banner.warn { background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.35); color: #fcd34d; } .co-banner.info { background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.3); color: #93c5fd; }
      .co-total { display: flex; justify-content: space-between; align-items: center; gap: 0.8rem; background: #0b1220; border: 1px solid #243245; border-radius: 12px; padding: 0.7rem 0.9rem; margin-top: 0.5rem; } .co-total-t { font-size: 0.9rem; font-weight: 800; color: #fff; letter-spacing: 0.02em; } .co-total small { display: block; color: #8aa0bd; font-size: 0.72rem; } .co-total-a { font-size: 1.5rem; font-weight: 800; color: #fb7185; white-space: nowrap; }
      .co-actions { display: flex; gap: 0.5rem; width: 100%; }
      .co-btn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; border-radius: 10px; padding: 0.6rem 0.8rem; font-weight: 800; cursor: pointer; border: 1px solid transparent; } .co-btn div { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.1; } .co-btn small { font-weight: 500; font-size: 0.66rem; opacity: 0.85; }
      .co-btn.cancel { background: transparent; border-color: #2c3a4e; color: #cbd5e1; } .co-btn.cancel:hover { background: #16202e; }
      .co-btn.pay { background: rgba(245,158,11,0.14); border-color: #b45309; color: #fcd34d; } .co-btn.pay:hover { background: rgba(245,158,11,0.24); }
      .co-btn.go { background: #2563eb; color: #fff; } .co-btn.go:hover:not(:disabled) { background: #1d4ed8; } .co-btn.go:disabled { background: #1e2a3d; color: #64748b; cursor: not-allowed; }
      @media (max-width: 560px) { .co-actions { flex-direction: column; } .co-g-dates { width: 100%; } }
      .pay-form { display: flex; flex-direction: column; gap: 0.4rem; } .pay-form label { font-size: 0.82rem; color: #9fb0c3; margin-top: 0.3rem; }
      .pay-form input[pInputText], :host ::ng-deep .pay-form .w { width: 100%; }
      .pay-total { display: flex; justify-content: space-between; align-items: center; background: #10233c; border: 1px solid #274468; border-radius: 8px; padding: 0.5rem 0.8rem; font-size: 0.9rem; } .pay-total strong { color: #fbbf24; }
      .co-warn { color: #fbbf24; font-size: 0.82rem; display: flex; align-items: center; gap: 0.4rem; margin-top: 0.5rem; }
      .plate { background: rgba(0,0,0,0.28); border-radius: 999px; padding: 0.15rem 0.6rem; width: fit-content; margin: 0.15rem auto 0; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; }
      .veh { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
      .veh th, .veh td { text-align: left; padding: 0.45rem 0.5rem; border-bottom: 1px solid #1f2a3a; }
      .veh th { color: #9fb0c3; font-weight: 600; }
      .veh .pl { font-weight: 700; color: #34d399; }

      /* Tarjeta de habitación ocupada / pernoctando */
      .ocard { border-radius: 16px; padding: 1rem; color: #eaf0ff; display: flex; flex-direction: column; gap: 0.7rem;
        background: linear-gradient(160deg, #1e3a8a 0%, #1e40af 55%, #2563eb 100%); border: 2px solid transparent; box-shadow: 0 8px 22px rgba(0,0,0,0.35); }
      .grid.real .ocard { grid-column: span 1; }
      .ocard.exp { border-color: #ef4444; }
      /* Limpieza de renovación solicitada/en curso: la card se pone fucsia para diferenciarla. */
      .ocard.cleaning { background: linear-gradient(160deg, #86198f 0%, #a21caf 55%, #c026d3 100%); box-shadow: 0 8px 22px rgba(192,38,211,0.35); }
      .ocard.cleaning.exp { border-color: #ef4444; }
      .oc-head { display: flex; align-items: center; justify-content: space-between; }
      .oc-num { font-size: 1.3rem; font-weight: 800; display: inline-flex; align-items: center; gap: 0.5rem; }
      .oc-tag { font-size: 0.72rem; font-weight: 800; color: #fbbf24; background: rgba(0,0,0,0.25); padding: 0.15rem 0.55rem; border-radius: 999px; }
      .oc-piso { font-size: 0.75rem; background: rgba(0,0,0,0.28); padding: 0.2rem 0.6rem; border-radius: 999px; }
      .oc-badges { display: flex; gap: 0.4rem; flex-wrap: wrap; }
      .ob { font-size: 0.72rem; font-weight: 700; padding: 0.25rem 0.6rem; border-radius: 999px; background: rgba(0,0,0,0.25); }
      .ob.type { background: rgba(124,58,237,0.55); }
      .ob.renov { background: rgba(16,185,129,0.85); color: #04130d; }
      .ob.vuelto { background: rgba(251,191,36,0.9); color: #3a2a05; cursor: pointer; }
      .oc-badges.vrow { margin: 0.35rem 0 0; }
      .co-vuelto { background: rgba(251,191,36,0.1); border: 1px solid rgba(217,119,6,0.5); border-radius: 10px; padding: 0.7rem 0.9rem; margin-bottom: 0.8rem; } .co-vuelto h3 { margin: 0 0 0.3rem; font-size: 0.95rem; color: #f59e0b; display: flex; align-items: center; gap: 0.4rem; } .co-vuelto p { margin: 0 0 0.6rem; font-size: 0.83rem; color: #cbd5e1; } .co-vuelto .amt { color: #fbbf24; }
      .vk-note { font-size: 0.86rem; color: #cbd5e1; margin: 0 0 0.8rem; }
      .vk-box { text-align: center; background: linear-gradient(180deg, rgba(120,53,15,0.35), rgba(69,26,3,0.35)); border: 1px solid rgba(217,119,6,0.5); border-radius: 12px; padding: 1rem; }
      .vk-box span { display: block; font-size: 0.8rem; color: #fcd34d; } .vk-box strong { display: block; font-size: 2rem; font-weight: 800; color: #fbbf24; margin-top: 0.2rem; }
      .ob.limp { background: rgba(245,158,11,0.85); color: #2a1a04; }
      .ob.limp-curso { background: rgba(59,130,246,0.85); color: #fff; }
      .oc-cleaninfo { border-radius: 10px; padding: 0.55rem 0.7rem; font-size: 0.8rem; font-weight: 700; display: flex; align-items: center; gap: 0.45rem; }
      .oc-cleaninfo.sol { background: rgba(245,158,11,0.16); color: #fbbf24; border: 1px solid rgba(245,158,11,0.35); }
      .oc-cleaninfo.cur { background: rgba(59,130,246,0.18); color: #93c5fd; border: 1px solid rgba(59,130,246,0.4); }
      .oc-clean { display: flex; gap: 0.5rem; }
      .oc-clean .cta.out { flex: 1; width: auto; background: rgba(255,255,255,0.92); color: #0b1018; border: 0; border-radius: 10px; padding: 0.55rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; }
      .oc-clean .cta.out.clean-start { background: #3b82f6; color: #fff; }
      .oc-clean .cta.out.clean-reject { background: rgba(0,0,0,0.3); color: #fecaca; border: 1px solid rgba(239,68,68,0.5); flex: 0 0 auto; }
      .oc-clean .cta.out.clean-ok { background: #f59e0b; color: #2a1a04; }
      .oc-clean { flex-direction: column; align-items: stretch; }
      .clean-prog { width: 100%; }
      .cp-top { font-size: 0.72rem; color: #cdd8e6; margin-bottom: 0.25rem; }
      .cp-bar { height: 6px; background: rgba(255,255,255,0.18); border-radius: 999px; overflow: hidden; }
      .cp-bar span { display: block; height: 100%; background: #3b82f6; transition: width 0.2s; }
      .rnv { display: flex; flex-direction: column; gap: 0.8rem; }
      .rnv-kv { display: flex; justify-content: space-between; font-size: 0.88rem; color: #9fb0c3; }
      .rnv .fld { display: flex; flex-direction: column; gap: 0.35rem; } .rnv label { font-size: 0.82rem; color: #9fb0c3; }
      :host ::ng-deep .rnv .w, :host ::ng-deep .rnv .p-inputnumber { width: 100%; }
      .rnv-toggle { display: flex; align-items: center; justify-content: space-between; gap: 1rem; background: #131b27; border: 1px solid #243245; border-radius: 10px; padding: 0.7rem 0.9rem; cursor: pointer; }
      .rnv-toggle span { display: flex; flex-direction: column; } .rnv-toggle strong { font-size: 0.9rem; } .rnv-toggle small { color: #9fb0c3; font-size: 0.76rem; }
      .rnv-toggle input { width: 20px; height: 20px; accent-color: #10b981; }
      .rh h2 { margin: 0; font-size: 1.2rem; } .rh .muted { font-size: 0.85rem; }
      .opt-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      .opt { display: flex; flex-direction: column; align-items: center; gap: 0.3rem; border: 0; border-radius: 14px; padding: 1.6rem 1rem; cursor: pointer; color: #fff; }
      .opt i { font-size: 1.6rem; margin-bottom: 0.3rem; } .opt strong { font-size: 1.15rem; } .opt small { opacity: 0.9; }
      .opt.red { background: #ef4444; } .opt.amber { background: #f0a905; } .opt:hover { filter: brightness(1.06); }
      .rnv-h { margin: 0.3rem 0 0; color: #cdd8e6; font-size: 0.92rem; }
      .hours-row { display: flex; flex-wrap: wrap; gap: 0.4rem; }
      .hbtn { background: #131b27; border: 1px solid #243245; color: #cdd8e6; border-radius: 8px; padding: 0.45rem 0.8rem; cursor: pointer; font-weight: 700; }
      .hbtn.on { background: #10b981; color: #04130d; border-color: transparent; }
      .guide { background: rgba(37,99,235,0.12); border: 1px solid rgba(37,99,235,0.4); border-radius: 8px; padding: 0.5rem 0.7rem; font-size: 0.85rem; color: #93c5fd; } .guide b { color: #fff; }
      .warn { color: #fbbf24; font-size: 0.72rem; margin-left: 0.3rem; }
      .paymode { display: flex; flex-direction: column; gap: 0.3rem; } .paymode label { display: flex; align-items: center; gap: 0.45rem; font-size: 0.88rem; cursor: pointer; }
      .methods { display: flex; flex-direction: column; gap: 0.6rem; }
      .method { background: #0c1420; border: 1px solid #243245; border-radius: 10px; padding: 0.6rem 0.7rem; }
      .m-top { display: flex; justify-content: space-between; color: #9fb0c3; font-size: 0.78rem; margin-bottom: 0.4rem; } .m-top .x { background: transparent; border: 0; color: #f87171; cursor: pointer; }
      .m-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
      .add-pay { background: transparent; border: 1px dashed #2c3a4f; color: #93b3d1; border-radius: 8px; padding: 0.5rem; cursor: pointer; font-weight: 600; }
      .pay-sum { display: flex; justify-content: space-between; gap: 0.6rem; flex-wrap: wrap; font-size: 0.84rem; color: #9fb0c3; } .pay-sum b { color: #34d399; } .pay-sum .debt { color: #fbbf24; } .pay-sum .vuelto-r { color: #34d399; font-weight: 700; }
      .oc-timer { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; background: rgba(0,0,0,0.22); border-radius: 10px; padding: 0.5rem 0.7rem; }
      .oc-timer .t { font-weight: 800; font-size: 1rem; display: inline-flex; align-items: center; gap: 0.35rem; } .oc-timer .t.red { color: #fca5a5; }
      .exp-badge { background: #dc2626; color: #fff; font-size: 0.7rem; font-weight: 700; padding: 0.15rem 0.5rem; border-radius: 6px; }
      .oc-timer .spacer { flex: 1; }
      .mini { background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); color: #eaf0ff; border-radius: 8px; padding: 0.3rem 0.55rem; cursor: pointer; font-size: 0.74rem; display: inline-flex; align-items: center; gap: 0.3rem; }
      .mini:hover:not(:disabled) { background: rgba(0,0,0,0.45); } .mini:disabled { opacity: 0.5; }
      .oc-guest { background: rgba(0,0,0,0.2); border-radius: 12px; padding: 0.8rem; }
      .g-top { display: flex; align-items: center; justify-content: space-between; }
      .g-name { font-size: 1.05rem; font-weight: 800; }
      .g-count { background: rgba(124,58,237,0.6); border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.75rem; font-weight: 700; }
      .g-count.clickable { cursor: pointer; } .g-count.clickable:hover { background: rgba(124,58,237,0.9); }
      .pencil-y { margin-left: 0.4rem; background: #f59e0b; color: #1a1206; border: 0; border-radius: 7px; width: 1.7rem; height: 1.7rem; cursor: pointer; font-size: 0.8rem; display: inline-flex; align-items: center; justify-content: center; }
      .pencil-y:hover { background: #fbbf24; }
      .se-h { display: inline-flex; align-items: center; gap: 0.5rem; font-weight: 700; } .se-h .pi { color: #10b981; }
      .se-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-bottom: 1rem; }
      .se-fld { display: flex; flex-direction: column; gap: 0.4rem; } .se-fld label { font-size: 0.72rem; color: #34d399; font-weight: 700; letter-spacing: 0.4px; display: inline-flex; gap: 0.35rem; align-items: center; }
      .se-fld input { width: 100%; }
      .se-acomp-head { display: flex; align-items: center; justify-content: space-between; margin: 0.5rem 0; }
      .se-acomp-head > span { font-weight: 700; color: #34d399; display: inline-flex; gap: 0.4rem; align-items: center; }
      .se-add, .se-add2 { background: #10b981; color: #04130d; border: 0; border-radius: 8px; padding: 0.5rem 0.9rem; font-weight: 700; font-size: 0.8rem; cursor: pointer; display: inline-flex; gap: 0.4rem; align-items: center; }
      .se-add2:disabled { opacity: 0.5; cursor: not-allowed; }
      .se-acomp-form { display: flex; flex-direction: column; gap: 0.5rem; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.8rem; margin-bottom: 0.7rem; }
      .se-acomp-form input { width: 100%; }
      .doc-row { display: flex; gap: 0.5rem; } .doc-row input { flex: 1; }
      .reniec-b { background: #13243a; border: 1px solid #274468; color: #a9c7ef; border-radius: 8px; padding: 0 0.8rem; font-weight: 700; font-size: 0.78rem; cursor: pointer; white-space: nowrap; }
      .se-empty { display: flex; flex-direction: column; align-items: center; gap: 0.4rem; color: #64748b; border: 1px dashed #26364f; border-radius: 12px; padding: 2rem; } .se-empty .pi { font-size: 1.8rem; }
      .se-list { display: flex; flex-direction: column; gap: 0.4rem; }
      .se-row { display: flex; align-items: center; justify-content: space-between; background: #0f1a2b; border: 1px solid #1c2c44; border-radius: 10px; padding: 0.6rem 0.9rem; }
      .se-row.nw { border-color: #14633f; } .se-row small { color: #8aa0bd; }
      .se-x { background: transparent; border: 0; color: #f87171; cursor: pointer; }
      .g-meta { display: flex; gap: 1rem; font-size: 0.8rem; opacity: 0.9; margin-top: 0.3rem; flex-wrap: wrap; }
      .g-phone { display: inline-flex; align-items: center; gap: 0.3rem; }
      .g-dates { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-top: 0.6rem; }
      .g-dates > div { background: rgba(0,0,0,0.25); border-radius: 8px; padding: 0.45rem 0.6rem; }
      .g-dates span { font-size: 0.68rem; opacity: 0.75; display: block; } .g-dates strong { font-size: 0.85rem; }
      .oc-benefit { display: flex; align-items: center; gap: 0.55rem; width: 100%; margin: 0.55rem 0 0; padding: 0.55rem 0.7rem; border-radius: 12px; border: 1px solid #2563eb; background: rgba(37,99,235,0.14); color: #dbe5ff; cursor: pointer; text-align: left; }
      .oc-benefit .bf-ico { font-size: 1.2rem; color: #7cc0ff; }
      .oc-benefit .bf-main { flex: 1; min-width: 0; } .oc-benefit .bf-main b { display: block; font-size: 0.9rem; color: #fff; } .oc-benefit .bf-main small { color: #9fc0e8; font-size: 0.75rem; }
      .oc-benefit .bf-badge { font-size: 0.72rem; font-weight: 800; border-radius: 999px; padding: 0.18rem 0.55rem; background: #f59e0b; color: #241a05; white-space: nowrap; }
      .oc-benefit .bf-badge.prog { background: #334155; color: #cbd5e1; } .oc-benefit .bf-badge.done { background: rgba(16,185,129,0.22); color: #6ee7b7; }
      .oc-benefit .bf-arrow { color: #9fc0e8; font-size: 0.8rem; }
      .oc-money { display: flex; gap: 0.4rem; flex-wrap: wrap; align-items: center; }
      .chip { font-size: 0.78rem; font-weight: 700; padding: 0.3rem 0.6rem; border-radius: 8px; background: rgba(0,0,0,0.28); display: inline-flex; align-items: center; gap: 0.3rem; }
      .chip.cons { color: #6ee7b7; } .chip.debe { background: rgba(251,191,36,0.2); color: #fde68a; border: 1px solid rgba(251,191,36,0.5); }
      .chip.total { margin-left: auto; background: rgba(0,0,0,0.4); }
      .oc-foot { display: flex; gap: 0.5rem; }
      .oc-foot .cta.out { flex: 1; width: auto; min-width: 0; background: rgba(255,255,255,0.92); color: #0b1018; border: 0; border-radius: 10px; padding: 0.65rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; white-space: nowrap; }
      .oc-foot .cta.out.ghost2 { flex: 0 0 auto; width: auto; background: rgba(0,0,0,0.3); color: #fff; }
      .chip.total.clickable { cursor: pointer; border: 0; }
      .chip.total.clickable:hover { background: rgba(0,0,0,0.55); }
      .est-rows { display: flex; flex-direction: column; gap: 0.6rem; }
      .est-r { display: flex; align-items: center; gap: 0.7rem; background: #131b27; border: 1px solid #243245; color: #e6e9ef; border-radius: 10px; padding: 0.9rem 1rem; cursor: pointer; font-size: 0.95rem; text-align: left; }
      .est-r:hover:not(:disabled) { background: #1a2333; } .est-r:disabled { opacity: 0.5; cursor: not-allowed; }
      .est-r .d { width: 12px; height: 12px; border-radius: 50%; flex: 0 0 auto; }
      .d.green { background: #10b981; } .d.purple { background: #a855f7; } .d.blue { background: #3b82f6; } .d.amber { background: #f59e0b; } .d.red { background: #ef4444; }
      .foot-row.end { justify-content: flex-end; }
      .estado-btn { background: rgba(255,255,255,0.92); color: #0b1018; font-weight: 700; flex: 0 0 auto; }
      /* Editar habitación */
      .ed-sub { margin: 0 0 1.1rem; color: #9fb0c3; font-size: 0.86rem; }
      .ed-form { display: flex; flex-direction: column; gap: 1rem; }
      .ed-form .ed-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      .ed-form .fld { display: flex; flex-direction: column; gap: 0.35rem; }
      .ed-form label { font-size: 0.82rem; color: #9fb0c3; font-weight: 600; }
      .ed-form input[pInputText] { width: 100%; }
      :host ::ng-deep .ed-form .w { width: 100%; }
      .ed-attrs { display: flex; flex-wrap: wrap; gap: 0.4rem; }
      .ed-attr-help { margin: 0 0 0.5rem; font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); }
      .ed-attr-group { display: flex; flex-direction: column; gap: 0.35rem; margin-bottom: 0.6rem; }
      .ed-attr-cap { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--p-text-muted-color, #94a3b8); }
      .ed-attr.inh { cursor: pointer; display: inline-flex; align-items: center; gap: 0.3rem; font-family: inherit; }
      .ed-attr.inh.off { opacity: 0.55; text-decoration: line-through; border-style: dashed; }
      .ed-attr.own { display: inline-flex; align-items: center; gap: 0.3rem; background: rgba(245,158,11,0.16); border-color: rgba(245,158,11,0.55); color: #fcd34d; }
      .ed-attr-x { background: none; border: 0; color: inherit; cursor: pointer; padding: 0 0 0 0.15rem; display: inline-flex; }
      .ed-attr-x:focus-visible, .ed-attr.inh:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
      .ed-attr-add { display: flex; gap: 0.5rem; align-items: center; }
      .ed-attr-add .w { flex: 1; min-width: 0; }
      .ed-attr { background: #1a2333; border: 1px solid #2c3a4f; color: #cdd7e4; border-radius: 999px; padding: 0.25rem 0.7rem; font-size: 0.72rem; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; }
      .ed-toggle { display: flex; align-items: center; justify-content: space-between; gap: 1rem; background: #131b27; border: 1px solid #243245; border-radius: 12px; padding: 0.9rem 1rem; cursor: pointer; }
      .ed-tg-body { display: flex; flex-direction: column; gap: 0.2rem; }
      .ed-tg-body strong { color: #e6e9ef; font-size: 0.95rem; display: flex; align-items: center; gap: 0.45rem; }
      .ed-tg-body small { color: #9fb0c3; font-size: 0.78rem; }
      .ed-toggle input { width: 20px; height: 20px; accent-color: #10b981; cursor: pointer; }
      .dot-opts { display: flex; flex-direction: column; gap: 0.6rem; }
      .dot-opt { display: flex; align-items: center; gap: 0.8rem; text-align: left; background: #131b27; border: 1px solid #243245; color: #e6e9ef; border-radius: 12px; padding: 0.9rem 1rem; cursor: pointer; }
      .dot-opt:hover:not(:disabled) { background: #1a2333; } .dot-opt:disabled { opacity: 0.5; cursor: not-allowed; }
      .dot-opt.green { border-color: #14633f; } .dot-opt.green i { color: #34d399; }
      .dot-opt i { font-size: 1.2rem; color: #93b3d1; flex: 0 0 auto; }
      .dot-opt span { display: flex; flex-direction: column; } .dot-opt strong { font-size: 0.95rem; } .dot-opt small { color: #9fb0c3; font-size: 0.78rem; }
      .fault-lines { display: flex; flex-direction: column; gap: 0.7rem; }
      .fault-line { background: #131b27; border: 1px solid #243245; border-radius: 10px; padding: 0.7rem 0.8rem; display: flex; flex-direction: column; gap: 0.5rem; }
      .fl-row { display: flex; gap: 0.6rem; align-items: flex-end; }
      .fl-col { flex: 1; display: flex; flex-direction: column; gap: 0.3rem; }
      .fl-col label { font-size: 0.78rem; color: #9fb0c3; font-weight: 600; }
      .fl-del { flex: 0 0 auto; border: 0; background: transparent; color: #f87171; cursor: pointer; padding: 0.5rem; border-radius: 8px; }
      .fl-del:hover { background: #2a1620; }
      .fl-sev { display: flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; color: #9fb0c3; }
      .sevb { font-size: 0.72rem; font-weight: 800; border-radius: 999px; padding: 0.12rem 0.6rem; }
      .sevb.leve { color: #374151; background: #cbd5e1; }
      .sevb.inter { color: #7c2d12; background: #fcd34d; }
      .sevb.crit { color: #fff; background: #dc2626; }
      .fl-warn { color: #f87171; font-size: 0.76rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.25rem; }
      .fl-obs { width: 100%; background: #0b1220; border: 1px solid #243245; color: #e6e9ef; border-radius: 8px; padding: 0.5rem 0.6rem; }
      .fl-photo { display: flex; align-items: center; gap: 0.6rem; }
      .fl-up { display: inline-flex; align-items: center; gap: 0.4rem; background: #1a2333; border: 1px solid #2c3a4f; color: #cdd7e4; border-radius: 8px; padding: 0.4rem 0.7rem; font-size: 0.8rem; cursor: pointer; }
      .fl-up:hover { background: #22304a; }
      .fl-thumb { width: 42px; height: 42px; object-fit: cover; border-radius: 6px; border: 1px solid #2c3a4f; }
      .fl-rmphoto { border: 0; background: transparent; color: #f87171; cursor: pointer; padding: 0.3rem; }
      .fl-add { margin-top: 0.7rem; border: 1px dashed #2c3a4f; background: transparent; color: #93b3d1; border-radius: 8px; padding: 0.5rem 0.8rem; cursor: pointer; font-size: 0.85rem; font-weight: 600; }
      .fl-add:hover { background: #131b27; }
      :host ::ng-deep .wsel { width: 100%; }
      .est-note { background: #2a1d12; border: 1px solid #6b4f2a; color: #fbbf24; border-radius: 8px; padding: 0.5rem 0.7rem; font-size: 0.8rem; margin: 0; }
    `,
  ],
})
export class HabitacionesBoardComponent implements OnInit, OnDestroy {
  readonly docLabel = docLabel;
  readonly natLabel = natLabel;
  private readonly ops = inject(OperationsApiService);
  readonly waUnread = inject(WaUnreadService);
  private readonly toast = inject(MessageService);
  private readonly router = inject(Router);
  /** R3 · abre el detalle de la reserva (No show, avisos, check-in). */
  goReserva(id: string): void { void this.router.navigate(['/operations/reservas', id]); }
  private readonly route = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly printing = inject(PrintingService);
  private readonly auth = inject(AuthService);
  private readonly catalog = inject(CatalogApiService);
  private readonly http = inject(HttpClient);
  /** Flujo único de anulación (check-in / renovación). Expuesto al template para gatear por permiso. */
  readonly anulacion = inject(AnulacionService);
  private _lastAnul = 0;
  /** Al completarse una anulación desde el menú de acciones, recarga el mapa. */
  private readonly _anulEffect = effect(() => {
    const n = this.anulacion.completed();
    if (n !== this._lastAnul) { this._lastAnul = n; if (n > 0) this.reload(); }
  });
  private readonly apiUrl = environment.apiUrl;
  readonly nowTick = signal(Date.now());

  // Frigobar: stock actual (solo lectura, desde la card)
  frigoStockVisible = false;
  frigoStockRoom: { id: string; number: string } | null = null;

  openFrigoStock(r: { id: string; number: string }): void {
    this.frigoStockRoom = { id: r.id, number: r.number };
    this.frigoStockVisible = true;
  }

  // Nueva habitación (admin)
  readonly roomTypes = signal<RoomType[]>([]);
  readonly savingRoom = signal(false);
  newRoomVisible = false;
  // Renovación de estancia
  renovarVisible = false;
  renovarStep: 'options' | 'form' = 'options';
  renovarMode: 'NIGHTS' | 'HOURS' = 'NIGHTS';
  renovarRoom: RoomMapItem | null = null;
  renovarDate: Date | null = null;
  renovarMinDate: Date | null = null;
  renovarHours = 1;
  renovarAmount: number | null = null;
  renovarPayMode: 'FULL' | 'PARTIAL' | 'DEFERRED' = 'FULL';
  renovarPays: { method: string; amount: number | null; received: number | null; reference: string }[] = [];
  renovarNotes = '';
  renovarCleaning = false;
  readonly savingRenovar = signal(false);
  readonly renovarPayMethods = [
    { label: 'Efectivo', value: 'CASH' }, { label: 'Tarjeta', value: 'CARD' },
    { label: 'Transferencia', value: 'TRANSFER' }, { label: 'Yape', value: 'YAPE' }, { label: 'Plin', value: 'PLIN' }, { label: 'Otros', value: 'OTHER' },
  ];
  // Carga inicial de dotación tras crear habitación
  dotacionVisible = false;
  createdRoomId: string | null = null;
  createdRoomNumber = '';
  readonly loadingDotacion = signal(false);
  newRoom: { number: string; floor: string; roomTypeId: string | null; subWarehouseId: string | null } = { number: '', floor: '', roomTypeId: null, subWarehouseId: null };
  /** Subalmacenes de ropa (pisos/torres) del almacén ROPA - LIMPIEZA, para el combo Torre/Bloque. */
  readonly subwarehouses = signal<{ id: string; name: string }[]>([]);
  readonly busyStay = signal<string | null>(null);
  readonly receptionPerms = signal<{ allowChangeRoom: boolean; allowWriteOff: boolean; allowViewCash: boolean; declareStay: boolean }>({ allowChangeRoom: false, allowWriteOff: false, allowViewCash: true, declareStay: false });
  /** El switch "Declarar Estancias" (Configuración Operativa) controla la visibilidad del botón. */
  canDeclareStay(): boolean { return this.isAdminProfile() || this.receptionPerms().declareStay; }
  declararEstancia(): void {
    this.toast.add({ severity: 'info', summary: 'Declarar Estancia', detail: 'Función en desarrollo. Próximamente podrás registrar estancias de contingencia.' });
  }
  private clock?: ReturnType<typeof setInterval>;

  /** Perfil del usuario (admin pasa todas las restricciones de recepción). */
  isAdminProfile(): boolean {
    const u = this.auth.user();
    return profileForRole(u?.roleName, u?.isSuperAdmin ?? false) === 'admin';
  }
  /** Crear/eliminar habitaciones usa permisos dedicados (el Gerente no los tiene; Super Admin sí). */
  canCreateRoom(): boolean { return this.auth.can('rooms', 'create'); }
  canDeleteRoom(): boolean { return this.auth.can('rooms', 'delete'); }

  // ── Edición rápida de estancia (teléfono, placa, acompañantes) ──
  readonly stayEditPencil = signal<string | null>(null);
  stayEditVisible = false;
  readonly savingStayEdit = signal(false);
  stayEditStayId = '';
  private stayEditTitleStr = '';
  stayEditPhone = '';
  stayEditPlate = '';
  readonly stayEditGuests = signal<{ id: string; name: string }[]>([]);
  readonly stayEditNew = signal<{ documentType: string; documentNumber: string; firstName: string; lastName: string }[]>([]);
  /** Separación de RENIEC del acompañante consultado (para guardar nombres y apellidos por separado). */
  private acompParts: ReniecParts | null = null;
  showAcompForm = false;
  acompDoc = '';
  acompName = '';
  readonly acompBusy = signal(false);

  stayEditTitle(): string { return this.stayEditTitleStr; }

  /** Al hacer clic en el contador de huéspedes se muestra el lápiz de edición. */
  toggleStayEdit(stayId: string): void {
    this.stayEditPencil.set(this.stayEditPencil() === stayId ? null : stayId);
  }

  openStayEdit(r: RoomMapItem): void {
    const s = r.activeStay;
    if (!s) return;
    this.stayEditStayId = s.id;
    this.stayEditTitleStr = `Habitación ${r.number} · ${s.guestName}`;
    this.stayEditPhone = s.phone ?? '';
    this.stayEditPlate = s.vehiclePlate ?? '';
    this.stayEditGuests.set([]);
    this.stayEditNew.set([]);
    this.showAcompForm = false;
    this.acompDoc = ''; this.acompName = '';
    this.stayEditVisible = true;
    // Carga los acompañantes actuales de la estancia.
    this.http.get<{ data?: { additionalGuests?: { id: string; name: string }[] } }>(`${this.apiUrl}/stays/${s.id}`).subscribe({
      next: (res) => this.stayEditGuests.set(res.data?.additionalGuests ?? []),
      error: () => {},
    });
  }

  reniecAcomp(): void {
    const doc = this.acompDoc.trim();
    if (doc.length !== 8) { this.toast.add({ severity: 'warn', summary: 'DNI inválido', detail: 'El DNI debe tener 8 dígitos.' }); return; }
    this.acompBusy.set(true);
    this.http.get<{ data?: { fullName?: string; firstName?: string; lastName?: string } }>(`${this.apiUrl}/reniec/dni`, { params: { numero: doc } }).subscribe({
      next: (res) => { this.acompBusy.set(false); const n = res.data?.fullName || res.data?.firstName; if (n) { this.acompName = n; this.acompParts = { doc, firstName: res.data?.firstName ?? '', lastName: res.data?.lastName ?? '', fullName: n }; } else this.toast.add({ severity: 'info', summary: 'RENIEC', detail: 'Sin resultados.' }); },
      error: () => { this.acompBusy.set(false); this.toast.add({ severity: 'error', summary: 'RENIEC', detail: 'No se pudo consultar.' }); },
    });
  }

  addAcomp(): void {
    const doc = this.acompDoc.trim(); const name = this.acompName.trim();
    if (!doc || !name) return;
    const names = namesForSave(name, doc, this.acompParts);
    this.stayEditNew.update((l) => [...l, { documentType: 'DNI', documentNumber: doc, firstName: names.firstName, lastName: names.lastName }]);
    this.acompDoc = ''; this.acompName = ''; this.showAcompForm = false;
  }

  removeNewGuest(doc: string): void { this.stayEditNew.update((l) => l.filter((g) => g.documentNumber !== doc)); }

  private stayEditRemove = new Set<string>();
  removeExistingGuest(id: string): void {
    this.stayEditRemove.add(id);
    this.stayEditGuests.update((l) => l.filter((g) => g.id !== id));
  }

  saveStayEdit(): void {
    this.savingStayEdit.set(true);
    this.ops.updateStayDetails(this.stayEditStayId, {
      phone: this.stayEditPhone.trim(),
      vehiclePlate: this.stayEditPlate.trim(),
      addGuests: this.stayEditNew(),
      removeGuestIds: [...this.stayEditRemove],
    }).subscribe({
      next: () => {
        this.savingStayEdit.set(false); this.stayEditVisible = false; this.stayEditPencil.set(null);
        this.stayEditRemove.clear();
        this.toast.add({ severity: 'success', summary: 'Actualizado', detail: 'Datos de la estancia guardados.' });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.savingStayEdit.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }
  /** "El recepcionista puede cambiar de habitación si el admin habilita esa opción". */
  canChangeRoom(): boolean {
    return this.isAdminProfile() || this.receptionPerms().allowChangeRoom;
  }
  /** Recepción NO puede pasar una habitación en limpieza a Disponible (solo limpieza/admin). */
  canSetFree(status: string): boolean {
    return this.isAdminProfile() || status !== 'CLEANING';
  }

  readonly rooms = signal<RoomMapItem[]>([]);
  readonly view = signal<ViewMode>('normal');
  /** Menú (⋮) abierto en la vista compacta. */
  readonly menuRoomId = signal<string | null>(null);
  /** Menú "Acciones de habitación" (⋯) abierto en las tarjetas normal/real. */
  readonly actionsRoomId = signal<string | null>(null);
  search = '';
  floorFilter: string | null = null;
  stateFilter: string | null = null;
  estanciaFilter: string | null = null;
  readonly estanciaOptions = [
    { label: 'Pernoctación', value: 'PERNOCTA' },
    { label: 'Estadía corta', value: 'CORTA' },
  ];
  typeFilter: string | null = null;

  checkInVisible = false;
  ventaVisible = false;
  serviciosVisible = false;
  /** Estancia preseleccionada al abrir Servicios/Penalidades desde el menú de acciones (ropa/penalidad). */
  serviciosStayId: string | null = null;
  // ── "Ver fallas" (mantenimientos de la habitación) ──
  faultsVisible = false;
  faultsRoom: RoomMapItem | null = null;
  readonly faultsLoading = signal(false);
  readonly faultsList = signal<Maintenance[]>([]);
  // Resolver falla desde "Ver fallas" (solo Admin + personal de Mantenimiento).
  readonly canResolveFault = this.auth.can('maintenance', 'approve');
  resolveFaultVisible = false;
  resolveFaultItem: Maintenance | null = null;
  resolveFaultForm: { notes: string; repairedBy: string; photo: string | null } = { notes: '', repairedBy: '', photo: null };
  readonly savingResolve = signal(false);
  // ── "Agregar nota interna" (observación de la habitación) ──
  noteVisible = false;
  noteRoom: RoomMapItem | null = null;
  noteText = '';
  readonly savingNote = signal(false);
  repoVisible = false;
  repoReviewId: string | null = null;
  repoRoomId: string | null = null;
  repoRoomNumber = '';
  checkoutVisible = false;
  vehiculosVisible = false;
  readonly checkingOut = signal(false);
  checkoutRoom: RoomMapItem | null = null;
  readonly checkoutData = signal<CheckoutSummary | null>(null);
  checkoutNow = new Date();
  // Inspección de frigobar desde el PRE CHECK-OUT (reusa el modal existente)
  coInspVisible = false;
  coInspStayId: string | null = null;
  selectedRoom: RoomMapItem | null = null;
  changeVisible = false;
  originVisible = false;
  changeRoom: RoomMapItem | null = null;
  destRoomId: string | null = null;
  readonly changing = signal(false);
  folioVisible = false;
  folioStayId: string | null = null;
  estadoVisible = false;
  estadoRoom: RoomMapItem | null = null;
  readonly savingEstado = signal(false);

  // Editar habitación (cualquier estado)
  editVisible = false;
  editRoom: RoomMapItem | null = null;
  readonly savingEdit = signal(false);
  editForm: { number: string; floor: string; tower: string; subWarehouseId: string | null; roomTypeId: string | null; status: string; imageUrl: string; frigobarEnabled: boolean } = {
    number: '', floor: '', tower: '', subWarehouseId: null, roomTypeId: null, status: 'FREE', imageUrl: '', frigobarEnabled: false,
  };
  readonly editStatusOptions = [
    { label: 'Disponible', value: 'FREE' },
    { label: 'Reservada', value: 'RESERVADA' },
    { label: 'Ocupada', value: 'OCUPADA' },
    { label: 'Limpieza solicitada', value: 'LIMPIEZA_SOLICITADA' },
    { label: 'Limpieza en espera', value: 'CLEANING' },
    { label: 'Limpieza en curso', value: 'LIMPIEZA_EN_CURSO' },
    { label: 'Mantenimiento', value: 'MAINTENANCE' },
  ];

  // Registro de mantenimiento
  mantVisible = false;
  mantRoom: RoomMapItem | null = null;
  readonly savingMant = signal(false);
  readonly faultCatalog = signal<FaultCatalogCategory[]>([]);
  readonly faultCatLoading = signal(false);
  faultLines: FaultLineUI[] = [];
  private timer?: ReturnType<typeof setInterval>;

  readonly stateOptions = [
    { label: 'Disponible', value: 'FREE' },
    { label: 'Ocupada', value: 'OCCUPIED' },
    { label: 'Reservada', value: 'RESERVADA' },
    { label: 'Limpieza', value: 'CLEANING' },
    { label: 'Mantenimiento', value: 'MAINTENANCE' },
  ];

  readonly floorOptions = computed(() =>
    [...new Set(this.rooms().map((r) => r.floor).filter((f): f is string => !!f))].sort(),
  );
  readonly typeOptions = computed(() => [...new Set(this.rooms().map((r) => r.roomType.name))].sort());
  readonly freeRooms = computed(() => this.rooms().filter((r) => r.status === 'FREE'));

  readonly vehiculos = computed(() =>
    this.rooms()
      .filter((r) => r.activeStay?.vehiclePlate)
      .map((r) => ({
        plate: r.activeStay!.vehiclePlate as string,
        room: r.number,
        guest: r.activeStay!.guestName,
        out: r.activeStay!.plannedCheckoutAt,
      })),
  );

  // Método (no computed) para que reaccione a los filtros con ngModel (props no-signal).
  filtered(): RoomMapItem[] {
    let list = this.rooms();
    if (this.search) {
      const q = this.search.toLowerCase().trim();
      list = list.filter((r) =>
        r.number.toLowerCase().includes(q) ||
        (r.roomType.name ?? '').toLowerCase().includes(q) ||
        (r.activeStay?.documentNumber ?? '').toLowerCase().includes(q) ||
        (r.activeStay?.guestName ?? '').toLowerCase().includes(q),
      );
    }
    if (this.floorFilter) list = list.filter((r) => r.floor === this.floorFilter);
    if (this.stateFilter) {
      const sf = this.stateFilter;
      // CLEANING agrupa toda la familia de limpieza (en espera / solicitada / en curso / repaso).
      const cleaning = ['CLEANING', 'LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO', 'REQUIERE_REPASO'];
      // RESERVADA incluye las libres que ya entraron al margen de protección (se ven moradas); FREE las excluye.
      list = sf === 'CLEANING'
        ? list.filter((r) => cleaning.includes(r.status))
        : sf === 'RESERVADA'
          ? list.filter((r) => this.isReservadaView(r))
          : sf === 'FREE'
            ? list.filter((r) => r.status === 'FREE' && !this.isReservadaView(r))
            : list.filter((r) => r.status === sf);
    }
    if (this.typeFilter) list = list.filter((r) => r.roomType.name === this.typeFilter);
    if (this.estanciaFilter) {
      const wantPern = this.estanciaFilter === 'PERNOCTA';
      list = list.filter((r) => (r.activeStay ? this.isPernocta(r.activeStay) === wantPern : false));
    }
    return list;
  }

  /** Vista compacta: habitaciones filtradas agrupadas por piso (ordenadas). */
  floorGroups(): { floor: string; rooms: RoomMapItem[] }[] {
    const map = new Map<string, RoomMapItem[]>();
    for (const r of this.filtered()) {
      const f = r.floor || '-';
      if (!map.has(f)) map.set(f, []);
      map.get(f)!.push(r);
    }
    return [...map.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'es', { numeric: true }))
      .map(([floor, rooms]) => ({ floor, rooms: rooms.sort((x, y) => x.number.localeCompare(y.number, 'es', { numeric: true })) }));
  }

  /** Abreviatura del tipo para la tarjeta compacta (DOBL, MATR…). */
  abbr(name: string): string { return (name || '').replace(/[^a-zA-ZÀ-ÿ]/g, '').slice(0, 4).toUpperCase(); }

  toggleMenu(id: string, ev: Event): void {
    ev.stopPropagation();
    this.menuRoomId.update((cur) => (cur === id ? null : id));
  }

  /** Click en la tarjeta compacta: acción principal según estado. */
  compactClick(r: RoomMapItem): void {
    if (this.menuRoomId()) { this.menuRoomId.set(null); return; }
    if (r.status === 'FREE' || r.status === 'RESERVADA') {
      // Reserva pagada (CONFIRMADA): la acción principal es «Confirmar llegada», no un alquiler nuevo.
      const rp = this.arrivalOf(r);
      if (rp && !this.showRegistrar(r)) this.openConfirmArrival(r, rp);
      else this.openCheckIn(r);
    } else if (r.status === 'OCCUPIED') this.openFolio(r);
  }

  /** Acciones del menú (⋮) de la tarjeta compacta. */
  act(r: RoomMapItem, action: 'checkin' | 'llegada' | 'folio' | 'renovar' | 'ticket' | 'checkout' | 'edit' | 'delete' | 'vuelto'): void {
    this.menuRoomId.set(null);
    switch (action) {
      case 'checkin': this.openCheckIn(r); break;
      case 'llegada': { const rp = this.arrivalOf(r); if (rp) this.openConfirmArrival(r, rp); break; }
      case 'folio': this.openFolio(r); break;
      case 'renovar': this.openRenovar(r); break;
      case 'ticket': this.ticket(r); break;
      case 'checkout': this.confirmCheckout(r); break;
      case 'edit': this.openEdit(r); break;
      case 'delete': this.deleteRoom(r); break;
      case 'vuelto': this.openDeliverVuelto(r); break;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Menú "Acciones de habitación" (⋯) — reutiliza los flujos existentes.
  // El panel es markup estático: NO hace consultas por tarjeta; cada formulario
  // o dato se carga sólo al pulsar una acción habilitada.
  // ─────────────────────────────────────────────────────────────────────────
  toggleActions(id: string, ev: Event): void {
    ev.stopPropagation();
    this.menuRoomId.set(null);
    this.actionsRoomId.update((cur) => (cur === id ? null : id));
  }

  /** Dispatcher del menú de acciones. Conecta cada ítem con su flujo/formulario ya existente. */
  actOn(
    r: RoomMapItem,
    action:
      | 'cambiar' | 'reportar' | 'verfallas' | 'reserva' | 'limpieza' | 'revision'
      | 'ropa' | 'penalidad' | 'anular-checkin' | 'anular-renov' | 'nota' | 'historial'
      | 'resv-reprogramar' | 'resv-cambiar' | 'resv-cancelar' | 'resv-noshow',
  ): void {
    this.actionsRoomId.set(null);
    this.menuRoomId.set(null);
    const s = r.activeStay;
    switch (action) {
      case 'cambiar':
        if (!this.canChangeRoom()) { this.noPerm(); return; }
        this.openChange(r); break;
      case 'reportar': this.openMantFor(r); break;
      case 'verfallas': this.openFaults(r); break;
      case 'reserva':
        if (r.reservaProxima) this.goReserva(r.reservaProxima.reservationId);
        else void this.router.navigate(['/operations/reservas']);
        break;
      case 'resv-reprogramar':
      case 'resv-cambiar':
      case 'resv-cancelar':
      case 'resv-noshow':
        this.resvAction(r, action);
        break;
      case 'limpieza': this.requestCleaning(r); break;
      case 'revision': void this.router.navigate(['/operations/revision-periodica']); break;
      case 'ropa':
      case 'penalidad':
        if (!s) return;
        this.serviciosStayId = s.id; this.serviciosVisible = true; break;
      case 'anular-checkin':
        if (!s) return;
        this.anulacion.start({ kind: 'CHECKIN', stayId: s.id, roomNumber: r.number, guestName: s.guestName, paidAmount: this.stayTotal(s) });
        break;
      case 'anular-renov':
        if (!s) return;
        this.anulacion.start({ kind: 'RENOVACION', stayId: s.id, roomNumber: r.number, guestName: s.guestName });
        break;
      case 'nota': this.openNote(r); break;
      case 'historial': void this.router.navigate(['/operations/estancias']); break;
    }
  }

  private noPerm(): void {
    this.toast.add({ severity: 'warn', summary: 'Sin permiso', detail: 'No tienes habilitada esta acción.' });
  }

  /** "Reportar falla" para una habitación concreta (igual que el flujo de mantenimiento existente). */
  openMantFor(r: RoomMapItem): void {
    this.mantRoom = r;
    this.faultLines = [this.blankFaultLine()];
    this.mantVisible = true;
    this.loadFaultCatalog();
  }

  private blankFaultLine(): FaultLineUI {
    return { category: '', faultTypeId: '', faultLabel: '', severity: '', observacion: '', photo: null };
  }

  private loadFaultCatalog(): void {
    if (this.faultCatalog().length || this.faultCatLoading()) return;
    this.faultCatLoading.set(true);
    this.ops.faultCatalog().subscribe({
      next: (res) => { this.faultCatalog.set(res.data ?? []); this.faultCatLoading.set(false); },
      error: () => { this.faultCatLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudo cargar el catálogo de fallas.' }); },
    });
  }

  /** Categorías para el p-select (value=clave, label=etiqueta visible). */
  faultCatOpts(): { label: string; value: string }[] {
    return this.faultCatalog().map((c) => ({ label: c.categoryLabel, value: c.category }));
  }

  /** Fallas de una categoría para el p-select (muestra la gravedad). */
  fallaOpts(catKey: string): { label: string; value: string; severity: FaultSeverity }[] {
    const cat = this.faultCatalog().find((c) => c.category === catKey);
    return (cat?.fallas ?? []).map((f) => ({ label: `${f.label}  ·  ${this.sevShort(f.severity)}`, value: f.id, severity: f.severity }));
  }

  onLineCategory(line: FaultLineUI, catKey: string): void {
    line.category = catKey;
    line.faultTypeId = ''; line.faultLabel = ''; line.severity = '';
  }

  onLineFalla(line: FaultLineUI, faultTypeId: string): void {
    const cat = this.faultCatalog().find((c) => c.category === line.category);
    const f = cat?.fallas.find((x) => x.id === faultTypeId);
    line.faultTypeId = faultTypeId;
    line.faultLabel = f?.label ?? '';
    line.severity = f?.severity ?? '';
  }

  addFaultLine(): void { this.faultLines = [...this.faultLines, this.blankFaultLine()]; }
  removeFaultLine(i: number): void { this.faultLines = this.faultLines.filter((_, idx) => idx !== i); if (!this.faultLines.length) this.faultLines = [this.blankFaultLine()]; }

  onFaultPhoto(line: FaultLineUI, ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) { this.toast.add({ severity: 'warn', summary: 'Imagen muy grande', detail: 'La foto no debe superar 3 MB.' }); input.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { line.photo = reader.result as string; this.faultLines = [...this.faultLines]; };
    reader.readAsDataURL(file);
  }

  sevShort(s: FaultSeverity | '' | null | undefined): string {
    const map: Record<string, string> = { LEVE: 'Leve', INTERMEDIA: 'Intermedia', CRITICA: 'Crítica' };
    return map[s ?? ''] ?? '';
  }

  /** "Ver fallas": lista los mantenimientos registrados de la habitación (carga bajo demanda). */
  openFaults(r: RoomMapItem): void {
    this.faultsRoom = r;
    this.faultsList.set([]);
    this.faultsVisible = true;
    this.faultsLoading.set(true);
    this.ops.maintenances.list({ pageSize: 100, sortBy: 'createdAt', sortDir: 'desc' }).subscribe({
      next: (res) => {
        const all = res.data ?? [];
        this.faultsList.set(all.filter((m) => m.roomId === r.id || (!!m.roomNumber && m.roomNumber === r.number)));
        this.faultsLoading.set(false);
      },
      error: () => { this.faultsLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudieron cargar las fallas.' }); },
    });
  }

  faultStatusLabel(s: Maintenance['status']): string {
    return { OPEN: 'Abierta', IN_PROGRESS: 'En progreso', DONE: 'Resuelta', CANCELLED: 'Anulada' }[s] ?? s;
  }

  openResolveFault(m: Maintenance): void {
    this.resolveFaultItem = m;
    this.resolveFaultForm = { notes: '', repairedBy: '', photo: null };
    this.resolveFaultVisible = true;
  }

  onResolvePhoto(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) { this.toast.add({ severity: 'warn', summary: 'Imagen muy grande', detail: 'La foto no debe superar 3 MB.' }); input.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { this.resolveFaultForm.photo = reader.result as string; };
    reader.readAsDataURL(file);
  }

  submitResolveFault(status: 'DONE' | 'CANCELLED'): void {
    const m = this.resolveFaultItem;
    if (!m) return;
    if (status === 'DONE' && !this.resolveFaultForm.notes.trim()) {
      this.toast.add({ severity: 'warn', summary: 'Falta el trabajo realizado', detail: 'Describe la reparación antes de registrar.' });
      return;
    }
    this.savingResolve.set(true);
    this.ops.resolveFault(m.id, {
      resolutionNotes: this.resolveFaultForm.notes.trim() || 'Falla anulada.',
      repairedBy: this.resolveFaultForm.repairedBy.trim() || undefined,
      resolutionPhoto: this.resolveFaultForm.photo || undefined,
      status,
    }).subscribe({
      next: (res) => {
        this.savingResolve.set(false);
        this.resolveFaultVisible = false;
        const still = res.data?.stillBlocked;
        this.toast.add({
          severity: 'success',
          summary: status === 'CANCELLED' ? 'Falla anulada' : 'Falla resuelta',
          detail: still ? 'Quedan otras críticas abiertas: la habitación sigue bloqueada.' : 'Habitación liberada del bloqueo por falla.',
        });
        if (this.faultsRoom) this.openFaults(this.faultsRoom);
        this.reload();
      },
      error: (err: HttpErrorResponse) => { this.savingResolve.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo resolver.' }); },
    });
  }

  /** "Solicitar limpieza": crea una tarea de limpieza para la habitación. */
  requestCleaning(r: RoomMapItem): void {
    if (!confirm(`¿Solicitar limpieza para la Hab. ${r.number}?`)) return;
    this.ops.createTask({ roomId: r.id }).subscribe({
      next: () => { this.toast.add({ severity: 'success', summary: 'Limpieza solicitada', detail: `Hab. ${r.number} en cola de limpieza.` }); this.reload(); },
      error: (err: HttpErrorResponse) => this.toast.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo solicitar la limpieza.' }),
    });
  }

  /** "Agregar nota interna": abre el formulario de observación de la habitación. */
  openNote(r: RoomMapItem): void {
    this.noteRoom = r;
    this.noteText = '';
    this.noteVisible = true;
  }

  saveNote(): void {
    const r = this.noteRoom;
    const body = this.noteText.trim();
    if (!r || !body) return;
    this.savingNote.set(true);
    this.ops.observations.create({ roomId: r.id, title: `Nota · Hab. ${r.number}`, body, status: 'OPEN' } as never).subscribe({
      next: () => { this.savingNote.set(false); this.noteVisible = false; this.toast.add({ severity: 'success', summary: 'Nota guardada', detail: `Hab. ${r.number}` }); },
      error: (err: HttpErrorResponse) => { this.savingNote.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar la nota.' }); },
    });
  }

  ngOnInit(): void {
    // El perfil de LIMPIEZA no opera el board general (check-in/checkout/ventas): se redirige a su
    // pantalla de Gestión de Limpieza aunque llegue por URL.
    const u = this.auth.user();
    if (profileForRole(u?.roleName, u?.isSuperAdmin ?? false) === 'limpieza') {
      this.router.navigate(['/operations/gestion-limpieza']);
      return;
    }
    // Filtros desde la URL (p.ej. redirección desde el Dashboard). Se escucha cada cambio de query
    // params: volver a la misma ruta SIN parámetros (atajo «Panel Operativo») restablece «Todos».
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((qp) => {
      this.stateFilter = qp.get('estado') || null;
      this.estanciaFilter = qp.get('estancia') || null;
      if (qp.has('todos')) {
        // «Panel Operativo» shortcut: show every card (clears manual filters too), then strip the param.
        this.search = '';
        this.floorFilter = null;
        this.typeFilter = null;
        this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
      }
      this.cdr.markForCheck();
    });
    this.reload();
    // Tipos (con atributos) para el alta y la edición de habitaciones — disponible para todos los perfiles.
    this.catalog.roomTypes.list({ pageSize: 100, sortBy: 'name' }).subscribe((res) => this.roomTypes.set(res.data ?? []));
    this.loadSubwarehouses();
    this.timer = setInterval(() => this.reload(), 15_000);
    this.clock = setInterval(() => this.nowTick.set(Date.now()), 1000);
  }

  /** Subalmacenes de ropa (pisos/torres) para el combo Torre/Bloque de la habitación. */
  loadSubwarehouses(): void {
    this.http.get<ApiResponse<{ subWarehouses: { id: string; name: string }[] }>>(`${this.apiUrl}/subwarehouses/linen-area`)
      .subscribe({ next: (r) => this.subwarehouses.set(r.data?.subWarehouses ?? []), error: () => {} });
  }

  openNewRoom(): void {
    this.newRoom = { number: '', floor: '', roomTypeId: this.roomTypes()[0]?.id ?? null, subWarehouseId: null };
    this.newRoomVisible = true;
  }

  saveNewRoom(): void {
    if (!this.newRoom.number || !this.newRoom.roomTypeId) return;
    this.savingRoom.set(true);
    this.ops.rooms.create({ roomTypeId: this.newRoom.roomTypeId, number: this.newRoom.number.trim(), floor: this.newRoom.floor.trim() || undefined, tower: this.subwarehouses().find((s) => s.id === this.newRoom.subWarehouseId)?.name ?? '', subWarehouseId: this.newRoom.subWarehouseId ?? null } as never).subscribe({
      next: (res) => {
        this.savingRoom.set(false);
        this.newRoomVisible = false;
        const room = (res as { data?: { id: string } } | null)?.data;
        this.toast.add({ severity: 'success', summary: 'Habitación creada', detail: `Hab. ${this.newRoom.number} agregada.` });
        this.reload();
        // Preguntar por la carga inicial de dotación base.
        this.createdRoomId = room?.id ?? null;
        this.createdRoomNumber = this.newRoom.number.trim();
        if (this.createdRoomId) this.dotacionVisible = true;
      },
      error: (err) => { this.savingRoom.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo crear la habitación' }); },
    });
  }

  // ---- Carga inicial de dotación al crear habitación ----
  loadDotacionBase(): void {
    if (!this.createdRoomId) return;
    this.loadingDotacion.set(true);
    this.http.post(`${this.apiUrl}/rooms/${this.createdRoomId}/inventory/load-base`, {}).subscribe({
      next: () => { this.loadingDotacion.set(false); this.dotacionVisible = false; this.toast.add({ severity: 'success', summary: 'Dotación cargada', detail: `Hab. ${this.createdRoomNumber} con su dotación base.` }); },
      error: (err: { error?: { error?: { message?: string } } }) => { this.loadingDotacion.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo cargar la dotación' }); },
    });
  }
  editDotacionInicial(): void {
    const id = this.createdRoomId;
    this.dotacionVisible = false;
    if (id) void this.router.navigate(['/inventory/inventario-inicial'], { queryParams: { room: id } });
  }
  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.clock) clearInterval(this.clock);
  }

  st(r: RoomMapItem) {
    return roomState(this.isReservadaView(r) ? 'RESERVADA' : r.status);
  }

  /**
   * Fase 1 · la card se muestra RESERVADA (morada) si la habitación está LIBRE y ya entró al margen de
   * protección de su reserva (entrada − margen), o si se marcó Reservada a mano. Ocupada / en limpieza /
   * mantenimiento conservan su estado operativo hasta quedar libres. Solo visual: no cambia disponibilidad.
   */
  isReservadaView(r: RoomMapItem): boolean {
    if (r.status === 'RESERVADA') return true;
    return r.status === 'FREE' && !!r.reservaProxima?.protegida;
  }
  condLabel(rp: ReservaProxima): string {
    return rp.condicion === 'CONFIRMADA' ? 'CONFIRMADA' : rp.condicion === 'CON_ANTICIPO' ? 'CON ANTICIPO' : rp.condicion === 'TENTATIVA' ? 'TENTATIVA' : 'LLEGADA RETRASADA';
  }
  condIcon(rp: ReservaProxima): string {
    return rp.condicion === 'CONFIRMADA' ? 'pi-check-circle' : rp.condicion === 'CON_ANTICIPO' ? 'pi-wallet' : rp.condicion === 'TENTATIVA' ? 'pi-hourglass' : 'pi-user-minus';
  }
  minLabel(min: number): string {
    const h = Math.floor(Math.max(0, min) / 60);
    const m = Math.max(0, min) % 60;
    return h ? `${h} h${m ? ' ' + m + ' min' : ''}` : `${m} min`;
  }
  durLabel(rp: ReservaProxima): string {
    if (rp.modalidad === 'PERNOCTE') {
      const n = Math.max(1, Math.round(rp.duracionMin / 1440));
      return `${n} noche${n > 1 ? 's' : ''}`;
    }
    return this.minLabel(rp.duracionMin);
  }

  // --- Tarjeta de habitación ocupada ---
  isPernocta(s: ActiveStay): boolean {
    return (s.durationMinutes ?? 0) >= 1440;
  }

  isExpired(s: ActiveStay): boolean {
    return new Date(s.plannedCheckoutAt).getTime() - this.nowTick() < 0;
  }
  remainingLabel(s: ActiveStay): string {
    const ms = new Date(s.plannedCheckoutAt).getTime() - this.nowTick();
    const neg = ms < 0;
    const t = Math.abs(ms);
    const h = Math.floor(t / 3_600_000);
    const m = Math.floor((t % 3_600_000) / 60_000);
    const sec = Math.floor((t % 60_000) / 1000);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${neg ? '-' : ''}${p(h)}:${p(m)}:${p(sec)}`;
  }
  stayTotal(s: ActiveStay): number {
    return Math.round((Number(s.priceAgreed) + (s.consumosTotal ?? 0)) * 100) / 100;
  }

  openRenovar(r: RoomMapItem): void {
    if (!r.activeStay) return;
    this.renovarRoom = r;
    this.renovarStep = 'options';
    this.renovarCleaning = false;
    this.renovarNotes = '';
    this.renovarVisible = true;
  }

  pickMode(mode: 'NIGHTS' | 'HOURS'): void {
    this.renovarMode = mode;
    const co = new Date(this.renovarRoom!.activeStay!.plannedCheckoutAt);
    if (mode === 'NIGHTS') {
      this.renovarMinDate = new Date(co.getFullYear(), co.getMonth(), co.getDate() + 1);
      this.renovarDate = new Date(this.renovarMinDate);
    } else {
      this.renovarHours = 1;
    }
    this.renovarPayMode = 'FULL';
    this.renovarPays = [{ method: 'CASH', amount: null, received: null, reference: '' }];
    this.recalcRenovar();
    this.renovarStep = 'form';
  }

  /** Tarifa POR NOCHE (día hotelero). priceAgreed = tarifa × noches de la reserva, así que se divide
   *  entre las noches para no duplicar el cobro inicial (ej. reserva de 3 días a S/50 = S/150 → S/50/noche). */
  nightlyRate(): number {
    const s = this.renovarRoom?.activeStay;
    if (!s) return 0;
    const price = Number(s.priceAgreed ?? 0);
    const nights = Math.max(1, Math.round(Number(s.durationMinutes ?? 1440) / 1440));
    return Math.round((price / nights) * 100) / 100;
  }
  hourlyRate(): number {
    const rt = this.roomTypes().find((t) => t.id === this.renovarRoom?.roomType.id);
    return rt?.extraHourPrice != null ? Number(rt.extraHourPrice) : 0;
  }
  renovarUnits(): number {
    if (this.renovarMode !== 'NIGHTS' || !this.renovarDate) return 0;
    const co = new Date(this.renovarRoom!.activeStay!.plannedCheckoutAt);
    const a = new Date(co.getFullYear(), co.getMonth(), co.getDate()).getTime();
    const b = new Date(this.renovarDate.getFullYear(), this.renovarDate.getMonth(), this.renovarDate.getDate()).getTime();
    return Math.max(1, Math.round((b - a) / 86_400_000));
  }
  renovarNewCheckout(): Date {
    const co = new Date(this.renovarRoom!.activeStay!.plannedCheckoutAt);
    if (this.renovarMode === 'HOURS') return new Date(co.getTime() + (this.renovarHours || 0) * 3_600_000);
    const d = this.renovarDate ?? co;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), co.getHours(), co.getMinutes());
  }
  renovarGuide(): number {
    return this.renovarMode === 'NIGHTS' ? Math.round(this.renovarUnits() * this.nightlyRate() * 100) / 100 : Math.round((this.renovarHours || 0) * this.hourlyRate() * 100) / 100;
  }
  recalcRenovar(): void { this.renovarAmount = this.renovarGuide() || null; this.onPayModeChange(); }
  paidNow(): number { return Math.round(this.renovarPays.reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100; }
  /** Vuelto a entregar en efectivo (con cuánto paga − monto), sumado sobre los pagos en efectivo. */
  renovVuelto(): number {
    return Math.round(this.renovarPays.reduce((a, p) => a + (p.method === 'CASH' ? Math.max(0, (p.received || 0) - (p.amount || 0)) : 0), 0) * 100) / 100;
  }

  onPayModeChange(): void {
    if (this.renovarPayMode === 'FULL' && this.renovarPays.length) {
      this.renovarPays[0].amount = this.renovarAmount ?? 0;
      this.renovarPays = [this.renovarPays[0]];
    }
  }
  addPay(): void { this.renovarPays.push({ method: 'CASH', amount: null, received: null, reference: '' }); }
  removePay(i: number): void { this.renovarPays.splice(i, 1); }

  confirmRenovar(): void {
    const r = this.renovarRoom;
    if (!r?.activeStay) return;
    if (!this.renovarAmount || this.renovarAmount <= 0) { this.toast.add({ severity: 'warn', summary: 'Falta el monto', detail: 'Ingresa el monto a cobrar.' }); return; }
    const payments = this.renovarPayMode === 'DEFERRED'
      ? []
      : this.renovarPays.filter((p) => (p.amount || 0) > 0).map((p) => ({ method: p.method, amount: p.amount as number, reference: p.reference?.trim() || undefined }));
    if (this.renovarPayMode !== 'DEFERRED' && !payments.length) { this.toast.add({ severity: 'warn', summary: 'Falta el pago', detail: 'Ingresa al menos un método con monto, o elige Pago diferido.' }); return; }
    // Pago virtual (no efectivo): el código de verificación es OBLIGATORIO.
    if (payments.some((p) => p.method !== 'CASH' && !p.reference)) { this.toast.add({ severity: 'warn', summary: 'Falta código de verificación', detail: 'Los pagos con Yape, Plin, Transferencia o Tarjeta requieren el código de operación.' }); return; }
    this.savingRenovar.set(true);
    this.ops.renew(r.activeStay.id, {
      mode: this.renovarMode,
      newCheckoutAt: this.renovarNewCheckout().toISOString(),
      amount: this.renovarAmount,
      payments,
      notes: this.renovarNotes || undefined,
      requestCleaning: this.renovarCleaning,
    }).subscribe({
      next: () => {
        this.savingRenovar.set(false); this.renovarVisible = false;
        const pend = (this.renovarAmount || 0) - this.paidNow();
        const extra = this.renovarPayMode === 'DEFERRED' ? ' (deuda)' : pend > 0.001 ? ` (queda S/ ${pend.toFixed(2)})` : ' (cobrada)';
        this.toast.add({ severity: 'success', summary: 'Renovada', detail: `Hab. ${r.number}: salida extendida${extra}.` });
        this.reload();
      },
      error: (err) => { this.savingRenovar.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo renovar' }); },
    });
  }

  /** Ciclo de limpieza de renovación: iniciar / finalizar / rechazar. La habitación sigue ocupada. */
  renewalCleaning(r: RoomMapItem, action: 'start' | 'advance' | 'finish' | 'reject'): void {
    if (!r.activeStay) return;
    this.busyStay.set(r.activeStay.id);
    const msg = { start: 'Limpieza iniciada', advance: 'Paso registrado', finish: 'Limpieza finalizada', reject: 'Limpieza rechazada' }[action];
    this.ops.renewalCleaning(r.activeStay.id, action).subscribe({
      next: () => { this.busyStay.set(null); this.toast.add({ severity: 'success', summary: msg, detail: `Hab. ${r.number} sigue ocupada.` }); this.reload(); },
      error: (err) => { this.busyStay.set(null); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo actualizar' }); },
    });
  }

  openFolio(r: RoomMapItem): void {
    if (!r.activeStay) return;
    this.folioStayId = r.activeStay.id;
    this.folioVisible = true;
  }

  openEstado(r: RoomMapItem): void {
    this.estadoRoom = r;
    this.estadoVisible = true;
  }

  // ---- Editar habitación (cualquier estado) ----
  openEdit(r: RoomMapItem): void {
    this.editRoom = r;
    this.editForm = {
      number: r.number,
      floor: r.floor ?? '',
      tower: r.tower ?? '',
      subWarehouseId: null,
      roomTypeId: r.roomType.id,
      status: r.status,
      imageUrl: r.imageUrl ?? '',
      frigobarEnabled: !!r.frigobarEnabled,
    };
    this.editAttrAdd.set([]);
    this.editAttrRemove.set([]);
    this.editAttrPick = null;
    this.loadAttrCatalog();
    this.http.get<ApiResponse<{ add: string[]; remove: string[] }>>(`${this.apiUrl}/rooms/${r.id}/attributes`)
      .subscribe({ next: (res) => { if (this.editRoom?.id === r.id) { this.editAttrAdd.set(res.data?.add ?? []); this.editAttrRemove.set(res.data?.remove ?? []); } }, error: () => {} });
    this.editVisible = true;
    // Precarga el subalmacén de ropa al que está asignada la habitación.
    this.http.get<ApiResponse<{ subWarehouseId: string | null }>>(`${this.apiUrl}/subwarehouses/room-assignment`, { params: { roomId: r.id } })
      .subscribe({ next: (res) => { if (this.editRoom?.id === r.id) this.editForm.subWarehouseId = res.data?.subWarehouseId ?? null; }, error: () => {} });
  }

  // ---- Atributos de la habitación: heredados del tipo + propios (catálogo = menú Atributos) ----
  readonly attrCatalog = signal<{ id: string; name: string; status: string }[]>([]);
  readonly editAttrAdd = signal<string[]>([]);
  readonly editAttrRemove = signal<string[]>([]);
  editAttrPick: string | null = null;

  loadAttrCatalog(): void {
    if (this.attrCatalog().length) return;
    this.catalog.roomAttributes.list({ pageSize: 200, sortBy: 'name' }).subscribe({ next: (res) => this.attrCatalog.set(res.data ?? []), error: () => {} });
  }
  private editTypeAttrs(): { id: string; name: string }[] {
    return this.roomTypes().find((t) => t.id === this.editForm.roomTypeId)?.attributes ?? [];
  }
  /** Heredados del tipo seleccionado, con su estado en esta habitación. */
  editInherited(): { id: string; name: string; active: boolean }[] {
    const off = new Set(this.editAttrRemove());
    return this.editTypeAttrs().map((a) => ({ id: a.id, name: a.name, active: !off.has(a.id) }));
  }
  /** Propios: agregados a esta habitación y que el tipo no trae. */
  editOwn(): { id: string; name: string }[] {
    const inType = new Set(this.editTypeAttrs().map((a) => a.id));
    const byId = new Map(this.attrCatalog().map((a) => [a.id, a.name]));
    return this.editAttrAdd().filter((id) => !inType.has(id)).map((id) => ({ id, name: byId.get(id) ?? 'Atributo' }));
  }
  /** Catálogo activo menos lo que la habitación ya tiene (heredado o propio). */
  editAddOpts(): { id: string; name: string }[] {
    const taken = new Set([...this.editTypeAttrs().map((a) => a.id), ...this.editAttrAdd()]);
    return this.attrCatalog().filter((a) => a.status !== 'inactive' && !taken.has(a.id));
  }
  toggleInherited(id: string): void {
    const cur = this.editAttrRemove();
    this.editAttrRemove.set(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  }
  addOwn(): void {
    const id = this.editAttrPick;
    if (id && !this.editAttrAdd().includes(id)) this.editAttrAdd.set([...this.editAttrAdd(), id]);
    this.editAttrPick = null;
  }
  removeOwn(id: string): void {
    this.editAttrAdd.set(this.editAttrAdd().filter((x) => x !== id));
  }

  /** Resumen de atributos para el pie de la tarjeta. */
  attrLabel(r: RoomMapItem): string {
    const names = (r.attributes ?? []).map((a) => a.name);
    if (names.length <= 3) return names.join(' · ');
    return `${names.slice(0, 3).join(' · ')} +${names.length - 3}`;
  }

  saveEdit(): void {
    const r = this.editRoom;
    if (!r || !this.editForm.number || !this.editForm.roomTypeId) return;
    this.savingEdit.set(true);
    // 1) Guardar datos de la habitación (número, piso, tipo, imagen, fríobar).
    this.ops.rooms
      .update(r.id, {
        roomTypeId: this.editForm.roomTypeId,
        number: this.editForm.number.trim(),
        floor: this.editForm.floor.trim() || undefined,
        // La Torre/Bloque ahora es el subalmacén elegido: se guarda su nombre para agrupar en Cobertura.
        tower: this.subwarehouses().find((s) => s.id === this.editForm.subWarehouseId)?.name ?? '',
        subWarehouseId: this.editForm.subWarehouseId ?? null,
        imageUrl: this.editForm.imageUrl.trim(),
        frigobarEnabled: this.editForm.frigobarEnabled,
        // Ajustes de atributos de ESTA habitación (no toca el tipo ni otras habitaciones).
        attributes: {
          add: this.editOwn().map((a) => a.id),
          remove: this.editInherited().filter((a) => !a.active).map((a) => a.id),
        },
      } as never)
      .subscribe({
        next: () => this.applyEditStatus(r),
        error: (err) => { this.savingEdit.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo guardar la habitación' }); },
      });
  }

  /** Tras guardar datos, aplica el cambio de estado si corresponde (con las reglas del negocio). */
  private applyEditStatus(r: RoomMapItem): void {
    const next = this.editForm.status;
    // En habitaciones ocupadas el estado no se cambia manualmente (se gestiona en check-out).
    if (r.status === 'OCCUPIED' || next === r.status) { this.finishEdit(r); return; }
    // "Ocupada" no es un estado manual: abre el check-in (requiere huésped).
    if (next === 'OCUPADA') { this.savingEdit.set(false); this.editVisible = false; this.openCheckIn(r); return; }
    // "Mantenimiento" abre el registro de mantenimiento (no fija el estado directamente).
    if (next === 'MAINTENANCE') {
      this.savingEdit.set(false); this.editVisible = false;
      this.openMantFor(r);
      return;
    }
    // Recepción no puede pasar una habitación en limpieza a Disponible.
    if (next === 'FREE' && !this.canSetFree(r.status)) {
      this.savingEdit.set(false);
      this.toast.add({ severity: 'warn', summary: 'No permitido', detail: 'Una habitación en limpieza solo la libera Limpieza o el Administrador.' });
      return;
    }
    this.ops.changeRoomStatus(r.id, next as RoomMapItem['status']).subscribe({
      next: () => this.finishEdit(r),
      error: (err) => { this.savingEdit.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo cambiar el estado' }); },
    });
  }

  private finishEdit(r: RoomMapItem): void {
    this.savingEdit.set(false);
    this.editVisible = false;
    this.toast.add({ severity: 'success', summary: 'Habitación actualizada', detail: `Hab. ${r.number}` });
    this.reload();
  }

  applyEstado(value: 'FREE' | 'RESERVADA' | 'OCUPADA' | 'LIMPIEZA_SOLICITADA' | 'MAINTENANCE'): void {
    const r = this.estadoRoom;
    if (!r) return;
    // "Ocupada" no es un estado manual: abre el check-in (requiere huésped).
    if (value === 'OCUPADA') { this.estadoVisible = false; this.openCheckIn(r); return; }
    // Recepción no puede pasar una habitación en limpieza a Disponible.
    if (value === 'FREE' && !this.canSetFree(r.status)) {
      this.toast.add({ severity: 'warn', summary: 'No permitido', detail: 'Una habitación en limpieza solo la libera Limpieza o el Administrador.' });
      return;
    }
    this.savingEstado.set(true);
    this.ops.changeRoomStatus(r.id, value).subscribe({
      next: () => { this.savingEstado.set(false); this.estadoVisible = false; this.toast.add({ severity: 'success', summary: 'Estado actualizado', detail: `Hab. ${r.number}` }); this.reload(); },
      error: (err) => { this.savingEstado.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo cambiar el estado' }); },
    });
  }

  deleteRoom(r: RoomMapItem): void {
    if (!this.isAdminProfile()) return;
    if (!confirm(`¿Eliminar la habitación ${r.number}? Esta acción no se puede deshacer.`)) return;
    this.ops.rooms.remove(r.id).subscribe({
      next: () => { this.toast.add({ severity: 'success', summary: 'Habitación eliminada', detail: `Hab. ${r.number}` }); this.reload(); },
      error: (err) => { this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo eliminar la habitación' }); },
    });
  }

  // ---- Registro de mantenimiento ----
  openMantenimiento(): void {
    const r = this.estadoRoom;
    this.estadoVisible = false;
    if (r) this.openMantFor(r);
  }

  /** Habilita "Registrar falla": al menos una línea con falla elegida. */
  canMant(): boolean {
    return this.faultLines.some((l) => !!l.faultTypeId);
  }

  confirmMantenimiento(): void {
    const r = this.mantRoom;
    if (!r || !this.canMant()) return;
    const fallas: ReportFaultLine[] = this.faultLines
      .filter((l) => !!l.faultTypeId)
      .map((l) => ({ faultTypeId: l.faultTypeId, observation: l.observacion || undefined, photo: l.photo || undefined }));
    this.savingMant.set(true);
    this.ops.reportFaults(r.id, fallas).subscribe({
      next: (res) => {
        this.savingMant.set(false);
        this.mantVisible = false;
        const blocked = res.data?.blocked;
        this.toast.add({
          severity: blocked ? 'warn' : 'success',
          summary: blocked ? 'Falla crítica · habitación bloqueada' : 'Falla registrada',
          detail: blocked
            ? `Se registró ${fallas.length} falla(s). La habitación quedó BLOQUEADA hasta resolver la(s) crítica(s).`
            : `Se registró ${fallas.length} falla(s).`,
        });
        this.reload();
      },
      error: (err) => { this.savingMant.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo registrar la falla' }); },
    });
  }

  ticket(r: RoomMapItem): void {
    const s = r.activeStay;
    if (!s) return;
    const branch = this.auth.activeBranch()?.name ?? 'RIZZOS';
    const fmt = (n: number): string => n.toFixed(2);
    const html = `
      <div style="font-family:monospace;width:280px">
        <h3 style="text-align:center;margin:0 0 4px">${branch}</h3>
        <div style="text-align:center;font-size:12px">Ticket de estancia</div><hr>
        <div>Hab.: ${r.number} (${r.roomType.name})</div>
        <div>Huésped: ${s.guestName}</div>
        <div>Doc: ${docLabel(s.documentType, s.documentNumber)}</div>${s.nationality ? `<div>Nacionalidad: ${s.nationality}</div>` : ''}
        <div>Entrada: ${new Date(s.checkInAt).toLocaleString('es-PE')}</div>
        <div>Salida: ${new Date(s.plannedCheckoutAt).toLocaleString('es-PE')}</div><hr>
        <div>Habitación: S/ ${fmt(Number(s.priceAgreed))}</div>
        <div>Consumos: S/ ${fmt(s.consumosTotal ?? 0)}</div>
        ${(s.pending ?? 0) > 0 ? `<div>Pendiente: S/ ${fmt(s.pending ?? 0)}</div>` : ''}
        <div style="font-weight:bold">TOTAL: S/ ${fmt(this.stayTotal(s))}</div><hr>
        <div style="text-align:center;font-size:11px">¡Gracias por su preferencia!</div>
      </div>`;
    this.printing.printViaBrowser(html);
  }

  reload(): void {
    this.ops.map().subscribe((res) => this.rooms.set(res.data ?? []));
    this.ops.receptionPermissions().subscribe((res) => { if (res.data) this.receptionPerms.set(res.data); });
    this.http.get<ApiResponse<{ stayId: string; room: string | null; remaining: number; hasRefund?: boolean }[]>>(`${this.apiUrl}/change-credits/pending`).subscribe({
      next: (res) => { const m: Record<string, number> = {}; const rf: Record<string, boolean> = {}; for (const c of res.data ?? []) { m[c.stayId] = c.remaining; if (c.hasRefund) rf[c.stayId] = true; } this.vueltoByStay.set(m); this.refundByStay.set(rf); },
      error: () => {/* sin caja/permiso: no pinta vueltos */},
    });
  }

  // ── Vuelto / devolución pendiente (saldo de la estancia) ──
  readonly vueltoByStay = signal<Record<string, number>>({});
  readonly refundByStay = signal<Record<string, boolean>>({});
  /** Etiqueta del saldo pendiente: "Devolución" si incluye una devolución por servicio rechazado. */
  vueltoLabel(stayId?: string | null): string { return stayId && this.refundByStay()[stayId] ? 'Devolución pendiente' : 'Vuelto pendiente'; }
  vueltoDeliverVisible = false;
  vueltoDeliverStayId = '';
  vueltoDeliverRoom = '';
  vueltoDeliverAmount = 0;
  readonly deliveringVuelto = signal(false);

  vueltoOf(stayId: string | undefined | null): number { return stayId ? (this.vueltoByStay()[stayId] ?? 0) : 0; }

  openDeliverVuelto(r: RoomMapItem): void {
    const stayId = r.activeStay?.id;
    if (!stayId) return;
    this.vueltoDeliverStayId = stayId;
    this.vueltoDeliverRoom = r.number;
    this.vueltoDeliverAmount = this.vueltoOf(stayId);
    this.vueltoDeliverVisible = true;
  }

  /** Entrega el vuelto pendiente desde el diálogo de check-out (antes de cerrar la estancia). */
  deliverFromCheckout(): void {
    const stayId = this.checkoutRoom?.activeStay?.id;
    if (!stayId) return;
    this.deliveringVuelto.set(true);
    this.http.post<ApiResponse<{ delivered: number }>>(`${this.apiUrl}/change-credits/by-stay/${stayId}/deliver`, {}).subscribe({
      next: (res) => { this.deliveringVuelto.set(false); this.toast.add({ severity: 'success', summary: 'Vuelto entregado', detail: `S/ ${(res.data?.delivered ?? 0).toFixed(2)}` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.deliveringVuelto.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo entregar el vuelto.' }); },
    });
  }

  confirmDeliverVuelto(): void {
    this.deliveringVuelto.set(true);
    this.http.post<ApiResponse<{ delivered: number }>>(`${this.apiUrl}/change-credits/by-stay/${this.vueltoDeliverStayId}/deliver`, {}).subscribe({
      next: (res) => {
        this.deliveringVuelto.set(false); this.vueltoDeliverVisible = false;
        this.toast.add({ severity: 'success', summary: 'Vuelto entregado', detail: `S/ ${(res.data?.delivered ?? this.vueltoDeliverAmount).toFixed(2)} entregado(s).` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.deliveringVuelto.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo entregar el vuelto.' }); },
    });
  }

  /** «Registrar»: alquiler nuevo e independiente (walk-in). Valida conflictos con reservas en el servidor. */
  openCheckIn(r: RoomMapItem): void {
    this.checkInResvId = null;
    this.checkInUnitId = null;
    // Copia: fuerza a que el modal se reinicialice aunque sea la misma card (sin datos de una reserva previa).
    this.selectedRoom = { ...r };
    this.checkInVisible = true;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Fase 2 · «Confirmar llegada» y gestión de la reserva desde la card.
  // ─────────────────────────────────────────────────────────────────────────
  /** Reserva cuyo recuadro muestra la card (libre/reservada dentro del margen de protección). */
  checkInResvId: string | null = null;
  checkInUnitId: string | null = null;
  @ViewChild(ReservasGestionDialogComponent) private gestionDlg?: ReservasGestionDialogComponent;
  @ViewChild(ReservasReprogramarDialogComponent) private reprogramarDlg?: ReservasReprogramarDialogComponent;
  @ViewChild(ReservaAsignarDialogComponent) private asignarDlg?: ReservaAsignarDialogComponent;
  private readonly resvLoading = signal(false);

  /** La card muestra el recuadro de la reserva y la habitación puede recibirla: se ofrece «Confirmar llegada». */
  arrivalOf(r: RoomMapItem): ReservaProxima | null {
    if (r.status !== 'FREE' && r.status !== 'RESERVADA') return null;
    const rp = r.reservaProxima;
    return rp && this.isReservadaView(r) ? rp : null;
  }
  /** «Registrar» se oculta solo si la reserva está CONFIRMADA (totalmente pagada): ahí corresponde confirmar la llegada. */
  showRegistrar(r: RoomMapItem): boolean {
    const rp = this.arrivalOf(r);
    return !rp || rp.condicion !== 'CONFIRMADA';
  }
  /** Unidad (ReservationRoom) de la reserva en esta habitación, si el mapa la informa. */
  private unitIdOf(rp: ReservaProxima): string | null {
    return (rp as ReservaProxima & { unitId?: string | null }).unitId ?? null;
  }
  /** Mismo modal de check-in en modo reserva: tarifa/precio pactados, abono acreditado, huéspedes asignados. */
  openConfirmArrival(r: RoomMapItem, rp: ReservaProxima): void {
    this.checkInResvId = rp.reservationId;
    this.checkInUnitId = this.unitIdOf(rp);
    this.selectedRoom = { ...r };
    this.checkInVisible = true;
  }
  /** Operaciones sobre reservas: mismo permiso que el módulo Reservas (el servidor valida igual). */
  canOperateResv(): boolean { return this.auth.can('operations', 'edit'); }
  private resvInStay(rp: ReservaProxima): boolean {
    return rp.estadoReserva === 'EN_ESTADIA' || rp.estadoReserva === 'IN_STAY';
  }
  resvCancelable(rp: ReservaProxima): boolean { return !this.resvInStay(rp); }
  /** No show definitivo (manual): tras la hora de entrada y si está CONFIRMADA o recibió dinero. */
  resvNoShowAllowed(rp: ReservaProxima): boolean {
    if (this.resvInStay(rp)) return false;
    const paso = Date.now() >= new Date(rp.entradaAt).getTime();
    return paso && (rp.estadoReserva === 'CONFIRMADA' || (rp.pagado ?? 0) > 0.009);
  }

  /** Carga la reserva completa y abre el modal existente que corresponde. */
  private resvAction(r: RoomMapItem, action: 'resv-reprogramar' | 'resv-cambiar' | 'resv-cancelar' | 'resv-noshow'): void {
    const rp = r.reservaProxima;
    if (!rp) return;
    if (!this.canOperateResv()) { this.noPerm(); return; }
    if (this.resvLoading()) return;
    this.resvLoading.set(true);
    this.ops.reservationGet(rp.reservationId).subscribe({
      next: (res) => {
        this.resvLoading.set(false);
        const resv = res.data as unknown as Reserva | undefined;
        if (!resv) { this.toast.add({ severity: 'error', summary: 'Reserva', detail: 'No se encontró la reserva.' }); return; }
        const enEstadia = resv.estadoReserva === 'EN_ESTADIA' || resv.habitaciones.some((h) => h.estadoUnidad === 'EN_ESTADIA');
        const abierta = resv.estadoReserva === 'TENTATIVA' || resv.estadoReserva === 'CONFIRMADA';
        if (action === 'resv-cambiar') {
          const own = this.unitIdOf(rp);
          const unit = resv.habitaciones.find((h) => own && h.uid === own) ?? resv.habitaciones.find((h) => h.roomId === r.id && (h.estadoUnidad === 'RESERVADA' || h.estadoUnidad === 'ASIGNADA'));
          if (!abierta || !unit || (unit.estadoUnidad !== 'RESERVADA' && unit.estadoUnidad !== 'ASIGNADA')) {
            this.toast.add({ severity: 'warn', summary: 'Cambiar habitación', detail: 'Esta habitación de la reserva ya no admite cambios (ingresó, se canceló o finalizó).' });
            return;
          }
          this.asignarDlg?.open(resv, unit);
        } else if (action === 'resv-reprogramar') {
          if (!abierta || enEstadia) { this.toast.add({ severity: 'warn', summary: 'Reprogramar', detail: 'Solo se reprograman reservas tentativas o confirmadas sin habitaciones en estadía.' }); return; }
          this.reprogramarDlg?.open(resv);
        } else {
          if (!abierta || enEstadia) {
            this.toast.add({ severity: 'warn', summary: 'Reserva', detail: 'La reserva tiene habitaciones en estadía o ya no está vigente: gestiónala desde su detalle.' });
            return;
          }
          if (action === 'resv-noshow') {
            const paso = Date.now() >= new Date(resv.entradaAt).getTime();
            if (!paso || !(resv.estadoReserva === 'CONFIRMADA' || (resv.pagado ?? 0) > 0.009)) {
              this.toast.add({ severity: 'warn', summary: 'No show', detail: 'El No show solo procede tras la hora de entrada y si la reserva está confirmada o recibió dinero.' });
              return;
            }
            this.gestionDlg?.open(resv, 'NO_SHOW');
          } else {
            this.gestionDlg?.open(resv, 'CANCELACION_CLIENTE');
          }
        }
        this.cdr.markForCheck();
      },
      error: (e: HttpErrorResponse) => {
        this.resvLoading.set(false);
        this.toast.add({ severity: 'error', summary: 'Reserva', detail: e.error?.error?.message ?? 'No se pudo cargar la reserva.' });
      },
    });
  }

  /** Abre el detalle de reposición pendiente de frigobar (parcial; no bloquea el alquiler). */
  openRepo(r: RoomMapItem): void {
    // Faltante = Dotación Base − stock actual: se repone por habitación (puede no haber revisión, p. ej. tras una transferencia).
    if (!r.frigobarReposition) return;
    this.repoRoomId = r.id;
    this.repoReviewId = r.frigobarReposition.reviewId ?? null;
    this.repoRoomNumber = r.number;
    this.repoVisible = true;
  }

  @ViewChild(CheckInDialogComponent) private checkInDlg?: CheckInDialogComponent;

  /**
   * Atajos de teclado para agilizar recepción (no restringen el uso normal con mouse/teclado):
   *  F9  → Registrar Check-in (modal en blanco, sin habitación preseleccionada, foco en documento).
   *  F10 → Venta de Productos / Venta Directa (foco en el buscador para escanear con la Zebra).
   */
  @HostListener('document:keydown', ['$event'])
  onGlobalKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.actionsRoomId() || this.menuRoomId()) { this.actionsRoomId.set(null); this.menuRoomId.set(null); }
      return;
    }
    if (e.key === 'F9') {
      e.preventDefault();
      if (this.checkInVisible || this.ventaVisible) return; // ya hay un modal abierto
      this.openCheckInBlank();
    } else if (e.key === 'F10') {
      e.preventDefault();
      if (this.ventaVisible || this.checkInVisible) return;
      this.ventaVisible = true; // (onShow)=load() enfoca el buscador/escáner
    }
  }

  /** Abre el check-in en modo "Registrar" (sin habitación fijada); el foco va al documento. */
  openCheckInBlank(): void {
    this.selectedRoom = null; // que el binding [room] no reinicialice con una habitación
    this.checkInResvId = null; this.checkInUnitId = null;
    this.checkInDlg?.openBlank();
  }

  /** Botón global Check-in: abre el modal en blanco (elección manual de habitación disponible). */
  checkInHint(): void {
    if (!this.freeRooms().length) { this.toast.add({ severity: 'info', summary: 'Check-in', detail: 'No hay habitaciones disponibles para registrar.' }); return; }
    this.openCheckInBlank();
  }

  // Cobro del pendiente de la estancia.
  payVisible = false;
  readonly paying = signal(false);
  // Cobro MIXTO: una o varias líneas de pago (mismo patrón que la renovación).
  payLines: { method: string; amount: number | null; received: number | null; reference: string }[] = [];
  readonly payMethods = [
    { label: 'Efectivo', value: 'CASH' }, { label: 'Tarjeta', value: 'CARD' }, { label: 'Transferencia', value: 'TRANSFER' }, { label: 'Yape', value: 'YAPE' }, { label: 'Plin', value: 'PLIN' }, { label: 'Otros', value: 'OTHER' },
  ];
  payPaidNow(): number { return Math.round(this.payLines.reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100; }
  /** Vuelto a entregar en efectivo (con cuánto paga − monto) sobre los pagos en efectivo. */
  payVuelto(): number {
    return Math.round(this.payLines.reduce((a, p) => a + (p.method === 'CASH' ? Math.max(0, (p.received || 0) - (p.amount || 0)) : 0), 0) * 100) / 100;
  }
  addPayLine(): void { this.payLines.push({ method: 'CASH', amount: null, received: null, reference: '' }); }
  removePayLine(i: number): void { this.payLines.splice(i, 1); }
  goProcesarPago(): void {
    // Primera línea precargada con el total pendiente (el usuario puede dividirlo en varios métodos).
    this.payLines = [{ method: 'CASH', amount: this.checkoutData()?.totalWithLate || null, received: null, reference: '' }];
    this.payVisible = true;
  }
  confirmPay(): void {
    const stayId = this.checkoutRoom?.activeStay?.id;
    if (!stayId) return;
    const payments = this.payLines.filter((p) => (p.amount || 0) > 0).map((p) => ({ method: p.method, amount: p.amount as number, reference: p.reference?.trim() || undefined }));
    if (!payments.length) { this.toast.add({ severity: 'warn', summary: 'Falta el pago', detail: 'Ingresa al menos un método con monto.' }); return; }
    // Pago virtual (no efectivo): el código de verificación es OBLIGATORIO.
    if (payments.some((p) => p.method !== 'CASH' && !p.reference)) { this.toast.add({ severity: 'warn', summary: 'Falta código de verificación', detail: 'Los pagos con Yape, Plin, Transferencia o Tarjeta requieren el código de operación.' }); return; }
    const amount = this.payPaidNow();
    this.paying.set(true);
    this.ops.payStay(stayId, { payments }).subscribe({
      next: () => {
        this.paying.set(false);
        this.payVisible = false;
        this.toast.add({ severity: 'success', summary: 'Cobro registrado', detail: `S/ ${amount.toFixed(2)}` });
        // Refresca el pendiente del checkout y el mapa.
        this.ops.checkoutSummary(stayId).subscribe((res) => this.checkoutData.set(res.data));
        this.reload();
      },
      error: (err) => { this.paying.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo registrar el cobro' }); },
    });
  }

  openChange(r: RoomMapItem): void {
    if (!r.activeStay) return;
    this.changeRoom = r;
    this.destRoomId = null;
    this.changeVisible = true;
  }

  /** Paso 1 → Paso 2: pregunta cómo queda la habitación origen. */
  goOriginStep(): void {
    if (!this.destRoomId) return;
    this.changeVisible = false;
    this.originVisible = true;
  }

  doChange(originStatus: 'CLEANING' | 'FREE'): void {
    const r = this.changeRoom;
    if (!r?.activeStay || !this.destRoomId) return;
    this.changing.set(true);
    this.ops.changeRoom(r.activeStay.id, this.destRoomId, originStatus).subscribe({
      next: () => {
        this.changing.set(false);
        this.originVisible = false;
        this.toast.add({ severity: 'success', summary: 'Cambio realizado', detail: `Huésped movido. Hab. ${r.number} → ${originStatus === 'CLEANING' ? 'pendiente de limpieza' : 'disponible'}.` });
        this.reload();
      },
      error: (err) => {
        this.changing.set(false);
        this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo cambiar' });
      },
    });
  }

  confirmCheckout(r: RoomMapItem): void {
    if (!r.activeStay) return;
    this.checkoutRoom = r;
    this.checkoutData.set(null);
    this.checkoutNow = new Date();
    this.checkoutVisible = true;
    this.ops.checkoutSummary(r.activeStay.id).subscribe((res) => this.checkoutData.set(res.data));
  }

  /** "1 h 05 min (se cobra 1 hora)" para el tiempo excedido. */
  lateExcedidoLabel(d: CheckoutSummary): string {
    const planned = new Date(d.plannedCheckoutAt).getTime();
    const mins = Math.max(0, Math.round((this.checkoutNow.getTime() - planned) / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const dur = h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
    return `${dur} (se cobra ${d.lateHours} ${d.lateHours === 1 ? 'hora' : 'horas'})`;
  }
  /** Único bloqueo del check-out: frigobar con inspección pendiente. */
  checkoutFrigoBlocked(): boolean {
    const f = this.checkoutData()?.frigobar;
    return !!f?.enabled && f.status === 'SIN_REVISAR';
  }
  /** Abre el modal de inspección existente para el frigobar de la estancia en check-out. */
  openCheckoutInsp(): void {
    const stayId = this.checkoutRoom?.activeStay?.id;
    if (!stayId) return;
    this.coInspStayId = stayId;
    this.coInspVisible = true;
  }
  /** Tras inspeccionar, refresca el resumen: el consumo aparece en CARGOS POR COBRAR y se desbloquea. */
  onCheckoutInspDone(): void {
    const stayId = this.checkoutRoom?.activeStay?.id;
    if (stayId) this.ops.checkoutSummary(stayId).subscribe((res) => this.checkoutData.set(res.data));
    this.reload();
  }

  doCheckout(): void {
    const r = this.checkoutRoom;
    if (!r?.activeStay) return;
    this.checkingOut.set(true);
    this.ops.checkOut(r.activeStay.id, 'CLEANING').subscribe({
      next: () => {
        this.checkingOut.set(false);
        this.checkoutVisible = false;
        this.toast.add({ severity: 'success', summary: 'Check-out', detail: `Habitación ${r.number} → Limpieza en espera` });
        this.reload();
      },
      error: (err) => {
        this.checkingOut.set(false);
        this.toast.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message ?? 'No se pudo cerrar' });
      },
    });
  }
}
