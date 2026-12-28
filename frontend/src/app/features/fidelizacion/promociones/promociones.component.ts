import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { MultiSelectModule } from 'primeng/multiselect';
import { TextareaModule } from 'primeng/textarea';
import { ConfirmationService, MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';

type Status = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
type Channel = 'LANDING' | 'RECEPTION' | 'WHATSAPP';
type Audience = 'ALL' | 'NEW' | 'RECURRENT' | 'TIERS';
type BenefitType = 'PERCENT_DISCOUNT' | 'FIXED_DISCOUNT' | 'EXTRA_POINTS' | 'POINTS_MULTIPLIER' | 'EXTRA_TIME' | 'FREE_PRODUCT' | 'OTHER';
interface Conds {
  reservationOnly: boolean; advance: { value: number; unit: 'HOURS' | 'DAYS' } | null;
  minDeposit: { value: number; unit: 'PERCENT' | 'AMOUNT' } | null; fullPrepayment: boolean; minRooms: number | null;
  minStay: { value: number; unit: 'NIGHTS' | 'HOURS' } | null; minAmount: number | null; roomTypeIds: string[]; rateIds: string[];
}
interface Schedule { days: number[]; from: string | null; to: string | null }
interface Benefit { type: BenefitType; value: number | null; productId: string | null; serviceConceptId: string | null; description: string | null; productName?: string | null; serviceName?: string | null }
interface Promo {
  id: string; name: string; description: string | null; code: string | null; status: Status; statusLabel: string; phase: string; current: boolean;
  branchId: string | null; branchName: string | null; channels: Channel[]; channelLabels: string[]; audience: Audience; audienceLabel: string;
  tierIds: string[]; tiers: { id: string; name: string; color: string | null }[]; conditionsMatch: 'ALL' | 'ANY'; conditions: Conds;
  roomTypeNames: string[]; rateNames: string[]; benefits: Benefit[]; startsAt: string | null; endsAt: string | null; excludedDates: string[];
  schedule: Schedule; usageLimitTotal: number | null; usageLimitPerGuest: number | null; usageCount: number; usages: number;
  combinableWithPromotions: boolean; combinableWithTierDiscount: boolean; combinableWithRedemptions: boolean; priority: number; updatedAt: string;
}
interface Overview { total: number; active: number; current: number; scheduled: number; drafts: number; usages: number; statuses: Opt[]; channels: Opt[]; audiences: Opt[]; benefitTypes: Opt[] }
interface Opt { value: string; label: string }
interface Catalogs { products: Opt[]; rates: Opt[]; services: Opt[]; roomTypes: Opt[] }
/** Lo que se describe en el resumen (sirve igual para el formulario y para una promoción guardada). */
interface View {
  channels: Channel[]; audience: Audience; tierNames: string[]; conditionsMatch: 'ALL' | 'ANY'; conditions: Conds; roomTypeNames: string[]; rateNames: string[];
  benefits: Benefit[]; startsAt: string | null; endsAt: string | null; excludedDates: string[]; schedule: Schedule;
  usageLimitTotal: number | null; usageLimitPerGuest: number | null; combinableWithPromotions: boolean; combinableWithTierDiscount: boolean;
  combinableWithRedemptions: boolean; priority: number;
}
interface CondForm {
  reservationOnly: boolean; advanceOn: boolean; advanceValue: number | null; advanceUnit: 'HOURS' | 'DAYS';
  depositOn: boolean; depositValue: number | null; depositUnit: 'PERCENT' | 'AMOUNT'; fullPrepayment: boolean;
  roomsOn: boolean; minRooms: number | null; stayOn: boolean; stayValue: number | null; stayUnit: 'NIGHTS' | 'HOURS';
  amountOn: boolean; minAmount: number | null; roomTypesOn: boolean; roomTypeIds: string[]; ratesOn: boolean; rateIds: string[];
}
interface Form {
  id?: string; branchId: string; name: string; description: string; code: string; status: Status; priority: number | null;
  channels: Record<Channel, boolean>; audience: Audience; tierIds: string[]; match: 'ALL' | 'ANY'; cf: CondForm; benefits: Benefit[];
  startsAt: string; endsAt: string; excludedDates: string[]; days: number[]; from: string; to: string;
  usageLimitTotal: number | null; usageLimitPerGuest: number | null; cPromos: boolean; cTier: boolean; cRedemptions: boolean;
}
interface Sim {
  channel: Channel; at: string; isReservation: boolean; advanceHours: number | null; amount: number | null; depositAmount: number | null;
  fullPrepayment: boolean; rooms: number | null; stayValue: number | null; stayUnit: 'NIGHTS' | 'HOURS'; roomTypeId: string | null; rateId: string | null;
  clientType: 'NEW' | 'RECURRENT'; tierId: string | null; includeDrafts: boolean;
}
interface SimResult {
  evaluated: number; estimatedDiscount: number; applied: { id: string; name: string; code: string | null; priority: number; benefits: Benefit[] }[];
  results: { id: string; name: string; code: string | null; statusLabel: string; priority: number; eligible: boolean; applied: boolean; met: string[]; failed: string[] }[];
}

const GLOBAL = '__ALL__';
const ALL: Opt = { value: '', label: 'Todos' };
const CHANNELS: { v: Channel; l: string }[] = [{ v: 'LANDING', l: 'Landing Page' }, { v: 'RECEPTION', l: 'Recepción' }, { v: 'WHATSAPP', l: 'Reservas por WhatsApp' }];
const DAYS = [{ v: 1, l: 'Lu' }, { v: 2, l: 'Ma' }, { v: 3, l: 'Mi' }, { v: 4, l: 'Ju' }, { v: 5, l: 'Vi' }, { v: 6, l: 'Sá' }, { v: 0, l: 'Do' }];
const DAY_NAME = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const BENEFIT_LABEL: Record<BenefitType, string> = {
  PERCENT_DISCOUNT: 'Descuento porcentual', FIXED_DISCOUNT: 'Descuento fijo', EXTRA_POINTS: 'Puntos adicionales', POINTS_MULTIPLIER: 'Multiplicador de puntos',
  EXTRA_TIME: 'Tiempo adicional', FREE_PRODUCT: 'Producto o servicio de cortesía', OTHER: 'Otro beneficio',
};
/** Cómo se pide el valor de cada beneficio. */
const BMETA: Record<BenefitType, { label: string; prefix: string; suffix: string; frac: number; max: number }> = {
  PERCENT_DISCOUNT: { label: 'Porcentaje *', prefix: '', suffix: ' %', frac: 2, max: 100 },
  FIXED_DISCOUNT: { label: 'Monto *', prefix: 'S/ ', suffix: '', frac: 2, max: 1_000_000 },
  EXTRA_POINTS: { label: 'Puntos *', prefix: '+', suffix: ' pts', frac: 0, max: 1_000_000 },
  POINTS_MULTIPLIER: { label: 'Multiplicador *', prefix: '×', suffix: '', frac: 2, max: 10 },
  EXTRA_TIME: { label: 'Minutos *', prefix: '', suffix: ' min', frac: 0, max: 100_000 },
  FREE_PRODUCT: { label: 'Cantidad', prefix: '', suffix: ' und.', frac: 0, max: 1000 },
  OTHER: { label: 'Valor (opcional)', prefix: '', suffix: '', frac: 2, max: 1_000_000 },
};
const PHASE_CLASS: Record<string, string> = { 'En curso': 'ok', Programada: 'info', Pausada: 'warn', Vencida: 'warn', 'Límite alcanzado': 'warn' };
const money = (n: number) => `S/ ${n.toFixed(2)}`;
const fmtDate = (s: string) => s.split('-').reverse().join('/');

/**
 * Promociones y campañas (T6). Motor centralizado e independiente de los puntos que consumirán Reservas,
 * Recepción y Landing. En esta fase NO se aplica en ninguna operación; el simulador es de solo lectura.
 */
@Component({
  selector: 'app-promociones',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, MultiSelectModule, TextareaModule],
  template: `
    <section class="pr">
      <header class="head">
        <div>
          <h1><i class="pi pi-megaphone"></i> Promociones y campañas</h1>
          <p class="muted">Motor único de promociones para Reservas, Recepción y Landing Page, independiente del sistema de puntos.</p>
        </div>
        <div class="hbtns">
          <p-button label="Simular" icon="pi pi-calculator" severity="secondary" [outlined]="true" (onClick)="openSim()" />
          @if (canCreate) { <p-button label="Nueva promoción" icon="pi pi-plus" (onClick)="openNew()" /> }
        </div>
      </header>

      <div class="pills">
        <span class="pill"><i class="pi pi-pause-circle"></i> Aún no se aplican</span>
        <span class="muted sm">Puedes crearlas y activarlas, pero todavía no descuentan nada en reservas, alquileres ni cobros, ni se publican en la Landing Page.</span>
      </div>

      @if (ov(); as o) {
        <div class="cards">
          <div class="card"><span>Promociones</span><strong>{{ o.total }}</strong><small>{{ o.drafts }} en borrador · de esta sucursal y para todas</small></div>
          <div class="card"><span>Activas</span><strong class="gr">{{ o.active }}</strong><small>{{ o.scheduled }} programada(s) para más adelante</small></div>
          <div class="card"><span>En curso hoy</span><strong>{{ o.current }}</strong><small>Activas, vigentes y con usos libres</small></div>
          <div class="card"><span>Usos registrados</span><strong>{{ o.usages | number }}</strong><small>Se registrarán al integrarse con la operación</small></div>
        </div>
      }

      <div class="panel">
        <div class="frow">
          <div class="f grow"><label for="pr-q">Buscar</label><input id="pr-q" pInputText [(ngModel)]="search" (keyup.enter)="load()" placeholder="Nombre, código o descripción" /></div>
          <div class="f"><label>Estado</label><p-select [options]="statusFilter()" optionLabel="label" optionValue="value" [(ngModel)]="fStatus" (onChange)="load()" appendTo="body" styleClass="w" /></div>
          <div class="f"><label>Canal</label><p-select [options]="channelFilter" optionLabel="label" optionValue="value" [(ngModel)]="fChannel" (onChange)="load()" appendTo="body" styleClass="w" /></div>
          <div class="f"><label>Alcance</label><p-select [options]="scopeFilter" optionLabel="label" optionValue="value" [(ngModel)]="fScope" (onChange)="load()" appendTo="body" styleClass="w" /></div>
        </div>
        <div class="tscroll">
          <table class="tbl">
            <thead><tr><th>Promoción</th><th>Canales</th><th>Público</th><th>Condiciones</th><th>Beneficios</th><th>Vigencia y usos</th><th>Estado</th><th>Alcance</th><th class="r acts">Acciones</th></tr></thead>
            <tbody>
              @for (p of items(); track p.id) {
                <tr [class.off]="p.status !== 'ACTIVE'">
                  <td class="name"><strong>{{ p.name }}</strong>@if (p.code) { <span class="code">{{ p.code }}</span> }@if (p.description) { <span class="muted sm clamp">{{ p.description }}</span> }</td>
                  <td>@for (c of p.channelLabels; track c) { <span class="ch">{{ c }}</span> }</td>
                  <td class="sm">{{ p.audience === 'TIERS' ? tierText(p) : p.audienceLabel }}</td>
                  <td class="sm nw">{{ condCount(p) }}</td>
                  <td class="sm">@for (b of p.benefits; track b.type) { <span class="bl">{{ benefitLine(b) }}</span> }</td>
                  <td class="nw sm">{{ validity(p.startsAt, p.endsAt) }}<span class="muted sub">{{ p.usageCount | number }}{{ p.usageLimitTotal ? ' / ' + (p.usageLimitTotal | number) : '' }} uso(s)</span></td>
                  <td class="nw"><span class="ph" [class]="phaseClass(p.phase)">{{ p.phase }}</span><span class="muted sub">Prioridad {{ p.priority }}</span></td>
                  <td class="nw">{{ p.branchName || 'Todas las sucursales' }}</td>
                  <td class="r nw acts"><div class="btns">
                    <p-button icon="pi pi-eye" [text]="true" [rounded]="true" ariaLabel="Ver detalle" (onClick)="openDetail(p)" />
                    @if (canEdit) {
                      <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" ariaLabel="Editar" (onClick)="openEdit(p)" />
                      @if (p.status === 'ACTIVE') { <p-button icon="pi pi-pause" [text]="true" [rounded]="true" severity="warn" ariaLabel="Pausar" (onClick)="setStatus(p, 'PAUSED')" /> }
                      @else if (p.status !== 'ENDED') { <p-button icon="pi pi-play" [text]="true" [rounded]="true" severity="success" ariaLabel="Activar" (onClick)="setStatus(p, 'ACTIVE')" /> }
                    }
                    @if (canDelete) { <p-button icon="pi pi-trash" [text]="true" [rounded]="true" severity="danger" ariaLabel="Eliminar" (onClick)="remove(p)" /> }
                  </div></td>
                </tr>
              }
            </tbody>
          </table>
          @if (!loading() && items().length === 0) {
            <div class="empty"><i class="pi pi-megaphone"></i>
              <strong>{{ hasFilters() ? 'Sin promociones para estos filtros' : 'Aún no hay promociones' }}</strong>
              <span>{{ hasFilters() ? 'Prueba con otros filtros.' : 'Crea la primera: para clientes nuevos, recurrentes o de ciertos niveles, con condiciones como reserva anticipada, adelanto o estadía mínima.' }}</span>
            </div>
          }
          @if (loading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando…</span></div> }
        </div>
        @if (total() > items().length) { <p class="muted sm">Se muestran {{ items().length }} de {{ total() }} promociones; usa los filtros para acotar.</p> }
      </div>
    </section>

    <!-- Crear / editar -->
    <p-dialog [(visible)]="formVisible" [modal]="true" [style]="{ width: '60rem', maxWidth: '96vw' }" [header]="form.id ? 'Editar promoción' : 'Nueva promoción'" [draggable]="false">
      <h4>Información general</h4>
      <div class="grid">
        <div class="f s2"><label for="pf-name">Nombre *</label><input id="pf-name" pInputText [(ngModel)]="form.name" maxlength="100" placeholder="Ej.: Reserva anticipada de fin de semana" /></div>
        <div class="f"><label for="pf-code">Código promocional</label><input id="pf-code" pInputText class="mono" [ngModel]="form.code" (ngModelChange)="form.code = $event.toUpperCase()" maxlength="30" placeholder="Opcional" /></div>
        <div class="f"><label>Estado</label><p-select [options]="statusOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.status" appendTo="body" styleClass="w" /></div>
        <div class="f s2"><label for="pf-desc">Descripción</label><textarea id="pf-desc" pTextarea rows="2" [(ngModel)]="form.description" maxlength="1000"></textarea></div>
        <div class="f"><label>Alcance</label><p-select [options]="branchOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.branchId" (onChange)="onBranch()" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="pf-pri">Prioridad (0–100)</label><p-inputNumber locale="en-US" inputId="pf-pri" [(ngModel)]="form.priority" [min]="0" [max]="100" styleClass="w" /><small class="muted">Mayor número = gana si coinciden varias</small></div>
      </div>

      <h4>Canales participantes *</h4>
      <div class="checks">
        @for (c of CHANNELS; track c.v) { <label><input type="checkbox" [(ngModel)]="form.channels[c.v]" /> {{ c.l }}</label> }
      </div>

      <h4>Público</h4>
      <div class="grid">
        <div class="f s2"><label>¿A quién va dirigida?</label><p-select [options]="audienceOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.audience" appendTo="body" styleClass="w" /></div>
        @if (form.audience === 'TIERS') {
          <div class="f s2"><label>Niveles de fidelización *</label><p-multiSelect [options]="levelOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.tierIds" placeholder="Elegir niveles" display="chip" appendTo="body" styleClass="w" /></div>
        }
      </div>

      <h4>Condiciones</h4>
      <div class="match">
        <span>Deben cumplirse</span>
        <p-select [options]="matchOpts" optionLabel="label" optionValue="value" [(ngModel)]="form.match" appendTo="body" />
        <span class="muted sm">Sin condiciones marcadas, la promoción aplica siempre que se cumplan el público y las restricciones.</span>
      </div>
      <div class="conds">
        <label class="cond"><input type="checkbox" [(ngModel)]="form.cf.reservationOnly" /> <span>Reserva anticipada <small class="muted">(no aplica a alquiler directo en recepción)</small></span></label>
        <div class="cond"><label><input type="checkbox" [(ngModel)]="form.cf.advanceOn" /> Anticipación mínima</label>
          <p-inputNumber locale="en-US" [(ngModel)]="form.cf.advanceValue" [min]="1" [disabled]="!form.cf.advanceOn" styleClass="num" />
          <p-select [options]="advUnits" optionLabel="label" optionValue="value" [(ngModel)]="form.cf.advanceUnit" [disabled]="!form.cf.advanceOn" appendTo="body" /></div>
        <div class="cond"><label><input type="checkbox" [(ngModel)]="form.cf.depositOn" /> Adelanto mínimo</label>
          <p-inputNumber locale="en-US" [(ngModel)]="form.cf.depositValue" [min]="0" [maxFractionDigits]="2" [disabled]="!form.cf.depositOn" styleClass="num" />
          <p-select [options]="depUnits" optionLabel="label" optionValue="value" [(ngModel)]="form.cf.depositUnit" [disabled]="!form.cf.depositOn" appendTo="body" /></div>
        <label class="cond"><input type="checkbox" [(ngModel)]="form.cf.fullPrepayment" /> Pago total anticipado</label>
        <div class="cond"><label><input type="checkbox" [(ngModel)]="form.cf.roomsOn" /> Cantidad mínima de habitaciones</label>
          <p-inputNumber locale="en-US" [(ngModel)]="form.cf.minRooms" [min]="1" [disabled]="!form.cf.roomsOn" styleClass="num" /></div>
        <div class="cond"><label><input type="checkbox" [(ngModel)]="form.cf.stayOn" /> Duración mínima de la estadía</label>
          <p-inputNumber locale="en-US" [(ngModel)]="form.cf.stayValue" [min]="1" [disabled]="!form.cf.stayOn" styleClass="num" />
          <p-select [options]="stayUnits" optionLabel="label" optionValue="value" [(ngModel)]="form.cf.stayUnit" [disabled]="!form.cf.stayOn" appendTo="body" /></div>
        <div class="cond"><label><input type="checkbox" [(ngModel)]="form.cf.amountOn" /> Importe mínimo</label>
          <p-inputNumber locale="en-US" [(ngModel)]="form.cf.minAmount" [min]="0" [maxFractionDigits]="2" prefix="S/ " [disabled]="!form.cf.amountOn" styleClass="num" /></div>
        @if (form.branchId === GLOBAL) {
          <p class="hint"><i class="pi pi-info-circle"></i> Tipos de habitación y tarifas son de cada sucursal: elige una sucursal en «Alcance» para usarlos como condición.</p>
        } @else {
          <div class="cond wide"><label><input type="checkbox" [(ngModel)]="form.cf.roomTypesOn" /> Tipos de habitación</label>
            <p-multiSelect [options]="catalogs().roomTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.cf.roomTypeIds" [disabled]="!form.cf.roomTypesOn" placeholder="Elegir tipos" display="chip" appendTo="body" styleClass="grow" /></div>
          <div class="cond wide"><label><input type="checkbox" [(ngModel)]="form.cf.ratesOn" /> Tarifas participantes</label>
            <p-multiSelect [options]="catalogs().rates" optionLabel="label" optionValue="value" [(ngModel)]="form.cf.rateIds" [disabled]="!form.cf.ratesOn" [filter]="true" placeholder="Elegir tarifas" display="chip" appendTo="body" styleClass="grow" /></div>
        }
        <p class="hint"><i class="pi pi-info-circle"></i> El nivel de fidelización y la primera visita o cliente recurrente se eligen en «Público»; los días y horarios, en «Restricciones».</p>
      </div>

      <h4>Beneficios *</h4>
      <div class="bens">
        @for (b of form.benefits; track b.type; let i = $index) {
          <div class="ben">
            <strong class="bt">{{ BENEFIT_LABEL[b.type] }}</strong>
            @if (b.type === 'FREE_PRODUCT') {
              @if (form.branchId === GLOBAL) { <span class="hint">Elige una sucursal en «Alcance» para vincular el producto o servicio.</span> }
              @else {
                <p-select [options]="catalogs().products" optionLabel="label" optionValue="value" [(ngModel)]="b.productId" [showClear]="true" [filter]="true" placeholder="Producto" appendTo="body" styleClass="grow" />
                <p-select [options]="catalogs().services" optionLabel="label" optionValue="value" [(ngModel)]="b.serviceConceptId" [showClear]="true" [filter]="true" placeholder="o servicio" appendTo="body" styleClass="grow" />
              }
            }
            @if (b.type === 'OTHER') { <input pInputText class="grow" [(ngModel)]="b.description" maxlength="300" placeholder="Describe el beneficio *" /> }
            <p-inputNumber locale="en-US" [(ngModel)]="b.value" [min]="0" [max]="BMETA[b.type].max" [maxFractionDigits]="BMETA[b.type].frac" [prefix]="BMETA[b.type].prefix" [suffix]="BMETA[b.type].suffix" [placeholder]="BMETA[b.type].label" styleClass="num" />
            <p-button icon="pi pi-times" [text]="true" [rounded]="true" severity="danger" ariaLabel="Quitar beneficio" (onClick)="removeBenefit(i)" />
          </div>
        }
        @if (freeBenefitTypes().length) {
          <div class="addb">
            <p-select [options]="freeBenefitTypes()" optionLabel="label" optionValue="value" [(ngModel)]="newBenefit" placeholder="Elegir beneficio" appendTo="body" />
            <p-button label="Agregar beneficio" icon="pi pi-plus" severity="secondary" [outlined]="true" [disabled]="!newBenefit" (onClick)="addBenefit()" />
          </div>
        }
      </div>

      <h4>Restricciones</h4>
      <div class="grid">
        <div class="f"><label for="pf-from">Inicio</label><input id="pf-from" pInputText type="date" [(ngModel)]="form.startsAt" /></div>
        <div class="f"><label for="pf-to">Finalización</label><input id="pf-to" pInputText type="date" [(ngModel)]="form.endsAt" /></div>
        <div class="f s2"><label for="pf-ex">Fechas excluidas</label>
          <div class="exrow"><input id="pf-ex" pInputText type="date" [(ngModel)]="exDate" /><p-button label="Excluir" icon="pi pi-plus" severity="secondary" [outlined]="true" [disabled]="!exDate" (onClick)="addExcluded()" /></div>
          @if (form.excludedDates.length) { <div class="chips">@for (d of form.excludedDates; track d) { <span class="chip">{{ fmtDate(d) }} <button type="button" (click)="removeExcluded(d)" [attr.aria-label]="'Quitar ' + d">×</button></span> }</div> }
        </div>
        <div class="f s2"><span class="lbl">Días participantes <small class="muted">(ninguno marcado = todos)</small></span>
          <div class="days">@for (d of DAYS; track d.v) { <button type="button" [class.on]="form.days.includes(d.v)" [attr.aria-pressed]="form.days.includes(d.v)" (click)="toggleDay(d.v)">{{ d.l }}</button> }</div>
        </div>
        <div class="f"><label for="pf-h1">Horario desde</label><input id="pf-h1" pInputText type="time" [(ngModel)]="form.from" /></div>
        <div class="f"><label for="pf-h2">Horario hasta</label><input id="pf-h2" pInputText type="time" [(ngModel)]="form.to" /></div>
        <div class="f"><label for="pf-lt">Límite total de usos</label><p-inputNumber locale="en-US" inputId="pf-lt" [(ngModel)]="form.usageLimitTotal" [min]="1" placeholder="Sin límite" styleClass="w" /></div>
        <div class="f"><label for="pf-lg">Límite por cliente</label><p-inputNumber locale="en-US" inputId="pf-lg" [(ngModel)]="form.usageLimitPerGuest" [min]="1" placeholder="Sin límite" styleClass="w" /></div>
        <div class="f s2 checks">
          <span class="lbl">Se puede combinar con</span>
          <label><input type="checkbox" [(ngModel)]="form.cPromos" /> Otras promociones</label>
          <label><input type="checkbox" [(ngModel)]="form.cTier" /> Descuento por nivel</label>
          <label><input type="checkbox" [(ngModel)]="form.cRedemptions" /> Canjes de puntos</label>
        </div>
      </div>

      <h4>Resumen antes de guardar</h4>
      @if (formView(); as v) {
        <div class="sumbox">
          <div><span class="lbl">Condiciones ({{ v.conditionsMatch === 'ALL' ? 'deben cumplirse todas' : 'basta con una' }})</span>
            <ul>@for (l of conditionLines(v); track l) { <li>{{ l }}</li> } @empty { <li class="muted">Sin condiciones adicionales</li> }</ul></div>
          <div><span class="lbl">Beneficios</span>
            <ul>@for (b of v.benefits; track b.type) { <li>{{ benefitLine(b) }}</li> } @empty { <li class="rd">Falta agregar al menos un beneficio</li> }</ul></div>
          <div><span class="lbl">Público, canales y restricciones</span>
            <ul>@for (l of restrictionLines(v); track l) { <li>{{ l }}</li> }</ul></div>
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="formVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="busy()" (onClick)="save()" />
      </ng-template>
    </p-dialog>

    <!-- Detalle -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '46rem', maxWidth: '96vw' }" header="Detalle de la promoción" [draggable]="false">
      @if (detail(); as d) {
        <div class="dtop"><strong class="big">{{ d.name }}</strong>@if (d.code) { <span class="code">{{ d.code }}</span> }<span class="ph" [class]="phaseClass(d.phase)">{{ d.phase }}</span></div>
        @if (d.description) { <p>{{ d.description }}</p> }
        <dl class="dg">
          <div><dt>Estado</dt><dd>{{ d.statusLabel }}</dd></div>
          <div><dt>Alcance</dt><dd>{{ d.branchName || 'Todas las sucursales' }}</dd></div>
          <div><dt>Prioridad</dt><dd>{{ d.priority }}</dd></div>
          <div><dt>Usos</dt><dd>{{ d.usageCount | number }}{{ d.usageLimitTotal ? ' de ' + (d.usageLimitTotal | number) : ' (sin límite)' }}</dd></div>
          <div><dt>Usos registrados</dt><dd>{{ d.usages | number }}</dd></div>
          <div><dt>Actualizada</dt><dd>{{ d.updatedAt | date: 'dd/MM/yyyy HH:mm' }}</dd></div>
        </dl>
        @if (viewOf(d); as v) {
          <div class="sumbox">
            <div><span class="lbl">Condiciones ({{ v.conditionsMatch === 'ALL' ? 'todas' : 'basta con una' }})</span>
              <ul>@for (l of conditionLines(v); track l) { <li>{{ l }}</li> } @empty { <li class="muted">Sin condiciones adicionales</li> }</ul></div>
            <div><span class="lbl">Beneficios</span><ul>@for (b of v.benefits; track b.type) { <li>{{ benefitLine(b) }}</li> }</ul></div>
            <div><span class="lbl">Público, canales y restricciones</span><ul>@for (l of restrictionLines(v); track l) { <li>{{ l }}</li> }</ul></div>
          </div>
        }
      }
      <ng-template pTemplate="footer">
        @if (canEdit && detail()) { <p-button label="Editar" icon="pi pi-pencil" severity="secondary" [outlined]="true" (onClick)="editFromDetail()" /> }
        <p-button label="Cerrar" (onClick)="detailVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Simulador -->
    <p-dialog [(visible)]="simVisible" [modal]="true" [style]="{ width: '58rem', maxWidth: '96vw' }" header="Simular promociones" [draggable]="false">
      <p class="hint"><i class="pi pi-info-circle"></i> Prueba un escenario en la sucursal activa para ver qué promociones aplicarían y cuál gana por prioridad. Es solo una simulación: no registra usos ni aplica descuentos.</p>
      <div class="grid">
        <div class="f"><label>Canal</label><p-select [options]="channelOpts" optionLabel="label" optionValue="value" [(ngModel)]="sim.channel" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="sm-at">Fecha y hora</label><input id="sm-at" pInputText type="datetime-local" [(ngModel)]="sim.at" /></div>
        <div class="f"><label>Cliente</label><p-select [options]="clientOpts" optionLabel="label" optionValue="value" [(ngModel)]="sim.clientType" appendTo="body" styleClass="w" /></div>
        <div class="f"><label>Nivel del cliente</label><p-select [options]="levelOpts()" optionLabel="label" optionValue="value" [(ngModel)]="sim.tierId" [showClear]="true" placeholder="Sin nivel" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="sm-amt">Importe</label><p-inputNumber locale="en-US" inputId="sm-amt" [(ngModel)]="sim.amount" [min]="0" [maxFractionDigits]="2" prefix="S/ " styleClass="w" /></div>
        <div class="f"><label for="sm-dep">Adelanto</label><p-inputNumber locale="en-US" inputId="sm-dep" [(ngModel)]="sim.depositAmount" [min]="0" [maxFractionDigits]="2" prefix="S/ " styleClass="w" /></div>
        <div class="f"><label for="sm-rm">Habitaciones</label><p-inputNumber locale="en-US" inputId="sm-rm" [(ngModel)]="sim.rooms" [min]="1" styleClass="w" /></div>
        <div class="f"><label for="sm-st">Duración</label><div class="pair"><p-inputNumber locale="en-US" inputId="sm-st" [(ngModel)]="sim.stayValue" [min]="0" styleClass="num" /><p-select [options]="stayUnits" optionLabel="label" optionValue="value" [(ngModel)]="sim.stayUnit" appendTo="body" /></div></div>
        <div class="f"><label>Tipo de habitación</label><p-select [options]="simCatalogs().roomTypes" optionLabel="label" optionValue="value" [(ngModel)]="sim.roomTypeId" [showClear]="true" placeholder="Cualquiera" appendTo="body" styleClass="w" /></div>
        <div class="f"><label>Tarifa</label><p-select [options]="simCatalogs().rates" optionLabel="label" optionValue="value" [(ngModel)]="sim.rateId" [showClear]="true" [filter]="true" placeholder="Cualquiera" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="sm-adv">Anticipación (horas)</label><p-inputNumber locale="en-US" inputId="sm-adv" [(ngModel)]="sim.advanceHours" [min]="0" styleClass="w" /></div>
        <div class="f checks col">
          <label><input type="checkbox" [(ngModel)]="sim.isReservation" /> Es una reserva</label>
          <label><input type="checkbox" [(ngModel)]="sim.fullPrepayment" /> Pago total anticipado</label>
          <label><input type="checkbox" [(ngModel)]="sim.includeDrafts" /> Incluir borradores</label>
        </div>
      </div>
      @if (simResult(); as r) {
        <div class="simsum" [class.none]="!r.applied.length">
          @if (r.applied.length) {
            <i class="pi pi-check-circle"></i>
            <span>Aplicaría <strong>{{ appliedNames(r) }}</strong>@if (r.estimatedDiscount > 0) { · descuento estimado <strong>{{ money(r.estimatedDiscount) }}</strong> }</span>
          } @else { <i class="pi pi-minus-circle"></i><span>Ninguna promoción aplica a este escenario ({{ r.evaluated }} evaluada(s)).</span> }
        </div>
        @if (r.results.length) {
          <div class="tscroll">
            <table class="tbl mini">
              <thead><tr><th>Promoción</th><th class="r">Prioridad</th><th>Resultado</th><th>Detalle</th></tr></thead>
              <tbody>
                @for (x of r.results; track x.id) {
                  <tr>
                    <td class="name"><strong>{{ x.name }}</strong><span class="muted sm">{{ x.statusLabel }}{{ x.code ? ' · ' + x.code : '' }}</span></td>
                    <td class="r">{{ x.priority }}</td>
                    <td><span class="ph" [class.ok]="x.applied" [class.warn]="x.eligible && !x.applied">{{ x.applied ? 'Aplica' : x.eligible ? 'Desplazada' : 'No aplica' }}</span></td>
                    <td class="sm">
                      @for (m of x.met; track m) { <span class="ok-l">✓ {{ m }}</span> }
                      @for (f of x.failed; track f) { <span class="no-l">✗ {{ f }}</span> }
                      @if (!x.met.length && !x.failed.length) { <span class="muted">Sin condiciones adicionales</span> }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="simVisible = false" />
        <p-button label="Simular" icon="pi pi-calculator" [loading]="simBusy()" (onClick)="runSim()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [`
    .pr { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .head h1 { margin: 0; font-size: 1.5rem; display: flex; gap: 0.5rem; align-items: center; } .head p { margin: 0.3rem 0 0; }
    .hbtns { display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.8rem; } .mono { font-family: ui-monospace, monospace; }
    .gr { color: #10b981; } .rd { color: #ef4444; } .nw { white-space: nowrap; } .r { text-align: right; }
    .pills { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .pill { font-size: 0.75rem; font-weight: 700; padding: 0.25rem 0.65rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); display: inline-flex; gap: 0.3rem; align-items: center; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.75rem; }
    .card, .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; }
    .card { padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.2rem; }
    .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); } .card strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; } .card small { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); }
    .panel { padding: 1rem; display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .frow { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.75rem; align-items: end; }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .f label, .lbl { font-size: 0.8rem; font-weight: 600; } .f.grow { grid-column: span 2; }
    .f small { font-size: 0.72rem; }
    :host ::ng-deep .w, :host ::ng-deep .grow { width: 100%; }
    :host ::ng-deep p-inputnumber { display: block; width: 100%; min-width: 0; }
    :host ::ng-deep p-inputnumber .p-inputnumber-input { width: 100%; min-width: 0; }
    /* Números compactos dentro de filas (condiciones, beneficios, duración del simulador). */
    :host ::ng-deep .cond p-inputnumber, :host ::ng-deep .ben p-inputnumber, :host ::ng-deep .pair p-inputnumber { display: inline-block; width: 8.5rem; flex: 0 0 8.5rem; }
    .sub { display: block; font-size: 0.74rem; margin-top: 0.2rem; }
    .tscroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: 0.84rem; font-variant-numeric: tabular-nums; min-width: 60rem; }
    .tbl.mini { min-width: 40rem; }
    .tbl th { text-align: left; font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); padding: 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); white-space: nowrap; }
    .tbl th.r { text-align: right; }
    .tbl td { padding: 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: middle; }
    .tbl td.name { min-width: 13rem; max-width: 18rem; } .tbl td.name strong { display: block; } .tbl td.name .sm:not(.clamp) { display: block; }
    .clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .tbl tr.off td { opacity: 0.6; } .tbl tr.off td.acts { opacity: 1; }
    .tbl th.acts, .tbl td.acts { position: sticky; right: 0; background: var(--p-content-background, #1e293b); box-shadow: -10px 0 10px -10px rgba(0,0,0,0.5); }
    .btns { display: flex; justify-content: flex-end; gap: 0.1rem; }
    .code { display: inline-block; margin: 0.15rem 0; font-family: ui-monospace, monospace; font-size: 0.72rem; font-weight: 700; padding: 0.05rem 0.4rem; border-radius: 6px; border: 1px dashed var(--p-primary-color, #10b981); color: var(--p-primary-color, #10b981); }
    .ch { display: inline-block; white-space: nowrap; margin: 0 0.2rem 0.2rem 0; font-size: 0.72rem; padding: 0.05rem 0.45rem; border-radius: 999px; background: rgba(148,163,184,0.15); }
    .bl, .ok-l, .no-l { display: block; } .ok-l { color: #10b981; } .no-l { color: #f59e0b; }
    .ph { font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); white-space: nowrap; }
    .ph.ok { background: rgba(16,185,129,0.15); color: #10b981; } .ph.info { background: rgba(59,130,246,0.15); color: #60a5fa; } .ph.warn { background: rgba(245,158,11,0.15); color: #f59e0b; }
    .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.4rem; padding: 2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
    .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 36rem; font-size: 0.85rem; }
    h4 { margin: 1.1rem 0 0.5rem; font-size: 0.9rem; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
    .s2 { grid-column: span 2; } .s4 { grid-column: span 4; }
    .checks { display: flex; flex-direction: row; flex-wrap: wrap; gap: 1rem; align-items: center; } .checks.col { flex-direction: column; align-items: flex-start; gap: 0.4rem; justify-content: flex-end; }
    .checks label, .cond label, label.cond { font-weight: 500; display: flex; gap: 0.4rem; align-items: center; cursor: pointer; font-size: 0.85rem; }
    .match { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-bottom: 0.5rem; font-size: 0.85rem; }
    .conds { display: flex; flex-direction: column; gap: 0.4rem; }
    .cond { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; min-height: 2.5rem; } .cond > label { min-width: 16rem; }
    .cond.wide p-multiselect { flex: 1; min-width: 14rem; }
    .hint { margin: 0; font-size: 0.82rem; color: var(--p-text-muted-color, #94a3b8); display: flex; gap: 0.4rem; align-items: flex-start; }
    .bens { display: flex; flex-direction: column; gap: 0.5rem; }
    .ben { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; padding: 0.45rem 0.6rem; border: 1px solid var(--p-content-border-color, #334155); border-radius: 10px; }
    .ben .bt { min-width: 13rem; font-size: 0.85rem; } .ben p-select, .ben input.grow { flex: 1; min-width: 10rem; }
    .addb { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    .exrow, .pair { display: flex; gap: 0.5rem; align-items: center; } .exrow input { flex: 1; }
    .chips { display: flex; gap: 0.35rem; flex-wrap: wrap; margin-top: 0.3rem; }
    .chip { font-size: 0.76rem; padding: 0.1rem 0.3rem 0.1rem 0.55rem; border-radius: 999px; background: rgba(148,163,184,0.15); display: inline-flex; gap: 0.25rem; align-items: center; }
    .chip button { background: none; border: 0; color: inherit; cursor: pointer; font-size: 0.95rem; line-height: 1; padding: 0 0.2rem; }
    .days { display: flex; gap: 0.3rem; flex-wrap: wrap; }
    .days button { min-width: 2.6rem; padding: 0.45rem 0.5rem; border-radius: 8px; border: 1px solid var(--p-content-border-color, #334155); background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
    .days button.on { background: var(--p-primary-color, #10b981); border-color: var(--p-primary-color, #10b981); color: #fff; }
    .days button:focus-visible, .chip button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .sumbox { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem 1.25rem; padding: 0.75rem 0.9rem; border-radius: 10px; background: rgba(16,185,129,0.08); border: 1px solid rgba(16,185,129,0.3); }
    .sumbox ul { margin: 0.3rem 0 0; padding-left: 1.1rem; font-size: 0.84rem; display: flex; flex-direction: column; gap: 0.15rem; }
    .simsum { margin: 1rem 0 0.75rem; padding: 0.6rem 0.8rem; border-radius: 10px; background: rgba(16,185,129,0.1); border: 1px solid rgba(16,185,129,0.3); display: flex; gap: 0.5rem; align-items: center; font-size: 0.9rem; }
    .simsum.none { background: rgba(148,163,184,0.1); border-color: rgba(148,163,184,0.3); }
    .dtop { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-bottom: 0.5rem; } .big { font-size: 1.2rem; }
    .dg { margin: 0 0 0.75rem; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.6rem 1rem; }
    .dg dt { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .dg dd { margin: 0.15rem 0 0; font-weight: 600; font-size: 0.86rem; overflow-wrap: anywhere; }
    @media (max-width: 760px) {
      .grid { grid-template-columns: 1fr 1fr; } .s4 { grid-column: span 2; } .sumbox { grid-template-columns: 1fr; } .cond > label { min-width: 100%; }
      .dg { grid-template-columns: 1fr 1fr; } .f.grow { grid-column: auto; }
    }
  `],
})
export class PromocionesComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly api = `${environment.apiUrl}/loyalty`;
  readonly GLOBAL = GLOBAL;
  readonly CHANNELS = CHANNELS;
  readonly DAYS = DAYS;
  readonly BENEFIT_LABEL = BENEFIT_LABEL;
  readonly BMETA = BMETA;
  readonly fmtDate = fmtDate;
  readonly money = money;

  readonly ov = signal<Overview | null>(null);
  readonly items = signal<Promo[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly detail = signal<Promo | null>(null);
  readonly catalogs = signal<Catalogs>({ products: [], rates: [], services: [], roomTypes: [] });
  readonly simCatalogs = signal<Catalogs>({ products: [], rates: [], services: [], roomTypes: [] });
  readonly levelOpts = signal<Opt[]>([]);
  readonly simResult = signal<SimResult | null>(null);
  readonly simBusy = signal(false);

  readonly canCreate = this.auth.can('loyalty', 'create');
  readonly canEdit = this.auth.can('loyalty', 'edit');
  readonly canDelete = this.auth.can('loyalty', 'delete');

  readonly statusOpts = computed<Opt[]>(() => this.ov()?.statuses ?? []);
  readonly statusFilter = computed<Opt[]>(() => [ALL, ...this.statusOpts()]);
  readonly audienceOpts = computed<Opt[]>(() => this.ov()?.audiences ?? []);
  readonly channelOpts: Opt[] = CHANNELS.map((c) => ({ value: c.v, label: c.l }));
  readonly channelFilter: Opt[] = [ALL, ...this.channelOpts];
  readonly scopeFilter: Opt[] = [{ value: '', label: 'Esta sucursal y todas' }, { value: 'BRANCH', label: 'Solo esta sucursal' }, { value: 'GLOBAL', label: 'Para todas las sucursales' }];
  readonly matchOpts: Opt[] = [{ value: 'ALL', label: 'todas las condiciones' }, { value: 'ANY', label: 'alguna de las condiciones' }];
  readonly advUnits: Opt[] = [{ value: 'HOURS', label: 'horas' }, { value: 'DAYS', label: 'días' }];
  readonly depUnits: Opt[] = [{ value: 'PERCENT', label: '% del total' }, { value: 'AMOUNT', label: 'soles' }];
  readonly stayUnits: Opt[] = [{ value: 'NIGHTS', label: 'noches' }, { value: 'HOURS', label: 'horas' }];
  readonly clientOpts: Opt[] = [{ value: 'NEW', label: 'Nuevo (primera visita)' }, { value: 'RECURRENT', label: 'Recurrente' }];
  readonly branchOpts = computed<Opt[]>(() => [{ value: GLOBAL, label: 'Todas las sucursales' }, ...this.auth.branches().map((b) => ({ value: b.id, label: b.name }))]);
  /** Beneficios que aún no se agregaron (método: el formulario es mutable vía ngModel). */
  freeBenefitTypes(): Opt[] {
    const used = new Set(this.form.benefits.map((b) => b.type));
    return (Object.keys(BENEFIT_LABEL) as BenefitType[]).filter((t) => !used.has(t)).map((t) => ({ value: t, label: BENEFIT_LABEL[t] }));
  }

  search = ''; fStatus = ''; fChannel = ''; fScope = '';
  formVisible = false;
  detailVisible = false;
  simVisible = false;
  form: Form = this.blank();
  newBenefit: BenefitType | null = null;
  exDate = '';
  sim: Sim = this.blankSim();

  ngOnInit(): void {
    this.loadOverview();
    this.load();
    this.http.get<ApiResponse<{ id: string; name: string; status: string }[]>>(`${this.api}/levels/options`).subscribe({
      next: (r) => this.levelOpts.set((r.data ?? []).map((l) => ({ value: l.id, label: l.name + (l.status === 'active' ? '' : ' (inactivo)') }))),
      error: () => {},
    });
  }

  loadOverview(): void {
    this.http.get<ApiResponse<Overview>>(`${this.api}/promotions/overview`).subscribe({ next: (r) => this.ov.set(r.data ?? null), error: () => {} });
  }
  load(): void {
    this.loading.set(true);
    let p = new HttpParams().set('pageSize', 200);
    if (this.search.trim()) p = p.set('search', this.search.trim());
    if (this.fStatus) p = p.set('status', this.fStatus);
    if (this.fChannel) p = p.set('channel', this.fChannel);
    if (this.fScope) p = p.set('scope', this.fScope);
    this.http.get<ApiResponse<Promo[]>>(`${this.api}/promotions`, { params: p }).subscribe({
      next: (r) => { this.items.set(r.data ?? []); this.total.set(Number(r.meta?.total ?? 0)); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.fail(e, 'No se pudieron cargar las promociones.'); },
    });
  }
  hasFilters(): boolean { return !!(this.search.trim() || this.fStatus || this.fChannel || this.fScope); }

  // ── Presentación (un solo generador de textos para listado, detalle y resumen del formulario) ──
  phaseClass(phase: string): string { return `ph ${PHASE_CLASS[phase] ?? ''}`; }
  validity(from: string | null, to: string | null): string {
    if (!from && !to) return 'Sin vencimiento';
    if (from && to) return `${fmtDate(from)} – ${fmtDate(to)}`;
    return from ? `Desde ${fmtDate(from)}` : `Hasta ${fmtDate(to as string)}`;
  }
  tierText(p: Promo): string { return `Niveles: ${p.tiers.map((t) => t.name).join(', ') || '—'}`; }
  condCount(p: Promo): string {
    const n = this.conditionLines(this.viewOf(p)).length;
    if (!n) return 'Sin condiciones';
    return n === 1 ? '1 condición' : `${n} · ${p.conditionsMatch === 'ALL' ? 'todas' : 'alguna'}`;
  }
  benefitLine(b: Benefit): string {
    const v = b.value ?? 0;
    switch (b.type) {
      case 'PERCENT_DISCOUNT': return `${v} % de descuento`;
      case 'FIXED_DISCOUNT': return `${money(v)} de descuento`;
      case 'EXTRA_POINTS': return `+${v.toLocaleString('en-US')} puntos`;
      case 'POINTS_MULTIPLIER': return `Puntos ×${v}`;
      case 'EXTRA_TIME': return `${v} min adicionales`;
      case 'FREE_PRODUCT': return `Cortesía: ${b.productName || b.serviceName || 'producto o servicio por elegir'}${b.value ? ` ×${b.value}` : ''}`;
      default: return b.description || 'Otro beneficio';
    }
  }
  conditionLines(v: View): string[] {
    const c = v.conditions;
    const out: string[] = [];
    if (c.reservationOnly) out.push('Reserva anticipada (no aplica a alquiler directo)');
    if (c.advance) out.push(`Anticipación mínima de ${c.advance.value} ${c.advance.unit === 'DAYS' ? 'día(s)' : 'hora(s)'}`);
    if (c.minDeposit) out.push(`Adelanto mínimo de ${c.minDeposit.unit === 'PERCENT' ? `${c.minDeposit.value} %` : money(c.minDeposit.value)}`);
    if (c.fullPrepayment) out.push('Pago total anticipado');
    if (c.minRooms) out.push(`Mínimo ${c.minRooms} habitación(es)`);
    if (c.minStay) out.push(`Estadía mínima de ${c.minStay.value} ${c.minStay.unit === 'NIGHTS' ? 'noche(s)' : 'hora(s)'}`);
    if (c.minAmount) out.push(`Importe mínimo de ${money(c.minAmount)}`);
    if (c.roomTypeIds.length) out.push(`Tipos de habitación: ${v.roomTypeNames.join(', ')}`);
    if (c.rateIds.length) out.push(`Tarifas: ${v.rateNames.join(', ')}`);
    return out;
  }
  restrictionLines(v: View): string[] {
    const aud: Record<Audience, string> = { ALL: 'Todos los clientes', NEW: 'Solo clientes nuevos (primera visita)', RECURRENT: 'Solo clientes recurrentes', TIERS: `Niveles: ${v.tierNames.join(', ') || 'por elegir'}` };
    const ch = CHANNELS.filter((c) => v.channels.includes(c.v)).map((c) => c.l);
    const s = v.schedule;
    const days = s.days.length ? DAYS.filter((d) => s.days.includes(d.v)).map((d) => DAY_NAME[d.v]).join(', ') : 'todos los días';
    const comb = [v.combinableWithPromotions && 'otras promociones', v.combinableWithTierDiscount && 'descuento por nivel', v.combinableWithRedemptions && 'canjes'].filter(Boolean);
    const out = [
      aud[v.audience],
      ch.length ? `Canales: ${ch.join(', ')}` : 'Falta elegir al menos un canal',
      `Vigencia: ${this.validity(v.startsAt, v.endsAt).toLowerCase()}`,
      `Días: ${days}${s.from && s.to ? ` · de ${s.from} a ${s.to}` : ''}`,
    ];
    if (v.excludedDates.length) out.push(`Excepto: ${v.excludedDates.map(fmtDate).join(', ')}`);
    if (v.usageLimitTotal || v.usageLimitPerGuest) {
      out.push(`Límite: ${v.usageLimitTotal ? `${v.usageLimitTotal} usos en total` : 'sin tope total'}${v.usageLimitPerGuest ? ` · ${v.usageLimitPerGuest} por cliente` : ''}`);
    }
    out.push(comb.length ? `Se combina con ${comb.join(', ')}` : 'No se combina con otros beneficios');
    out.push(`Prioridad ${v.priority}`);
    return out;
  }
  viewOf(p: Promo): View {
    return { ...p, tierNames: p.tiers.map((t) => t.name) };
  }
  appliedNames(r: SimResult): string { return r.applied.map((a) => `«${a.name}»`).join(' + '); }

  /** Vista del formulario para el resumen en vivo (se reevalúa en cada ciclo de detección de cambios). */
  formView(): View {
    const d = this.toDto();
    const name = (list: Opt[], id: string) => list.find((o) => o.value === id)?.label ?? '—';
    const cat = this.catalogs();
    return {
      ...d, tierNames: d.tierIds.map((id) => name(this.levelOpts(), id)),
      roomTypeNames: d.conditions.roomTypeIds.map((id) => name(cat.roomTypes, id)), rateNames: d.conditions.rateIds.map((id) => name(cat.rates, id)),
      benefits: d.benefits.map((b) => ({ ...b, productName: b.productId ? name(cat.products, b.productId) : null, serviceName: b.serviceConceptId ? name(cat.services, b.serviceConceptId) : null })),
    };
  }

  // ── Formulario ──
  private blank(): Form {
    return {
      branchId: this.auth.activeBranchId() ?? GLOBAL, name: '', description: '', code: '', status: 'DRAFT', priority: 0,
      channels: { LANDING: false, RECEPTION: true, WHATSAPP: false }, audience: 'ALL', tierIds: [], match: 'ALL',
      cf: {
        reservationOnly: false, advanceOn: false, advanceValue: null, advanceUnit: 'DAYS', depositOn: false, depositValue: null, depositUnit: 'PERCENT',
        fullPrepayment: false, roomsOn: false, minRooms: null, stayOn: false, stayValue: null, stayUnit: 'NIGHTS', amountOn: false, minAmount: null,
        roomTypesOn: false, roomTypeIds: [], ratesOn: false, rateIds: [],
      },
      benefits: [], startsAt: '', endsAt: '', excludedDates: [], days: [], from: '', to: '',
      usageLimitTotal: null, usageLimitPerGuest: null, cPromos: false, cTier: false, cRedemptions: false,
    };
  }
  /** Convierte el formulario al cuerpo de la API (solo las condiciones marcadas y con valor). */
  private toDto() {
    const f = this.form;
    const c = f.cf;
    const conditions: Conds = {
      reservationOnly: c.reservationOnly,
      advance: c.advanceOn && c.advanceValue ? { value: c.advanceValue, unit: c.advanceUnit } : null,
      minDeposit: c.depositOn && c.depositValue ? { value: c.depositValue, unit: c.depositUnit } : null,
      fullPrepayment: c.fullPrepayment,
      minRooms: c.roomsOn && c.minRooms ? c.minRooms : null,
      minStay: c.stayOn && c.stayValue ? { value: c.stayValue, unit: c.stayUnit } : null,
      minAmount: c.amountOn && c.minAmount ? c.minAmount : null,
      roomTypeIds: f.branchId !== GLOBAL && c.roomTypesOn ? c.roomTypeIds : [],
      rateIds: f.branchId !== GLOBAL && c.ratesOn ? c.rateIds : [],
    };
    return {
      branchId: f.branchId === GLOBAL ? null : f.branchId, name: f.name.trim(), description: f.description.trim() || null, code: f.code.trim() || null,
      status: f.status, channels: CHANNELS.filter((x) => f.channels[x.v]).map((x) => x.v), audience: f.audience,
      tierIds: f.audience === 'TIERS' ? f.tierIds : [], conditionsMatch: f.match, conditions,
      benefits: f.benefits.map((b) => ({
        type: b.type, value: b.value ?? null, description: b.description?.trim() || null,
        productId: f.branchId === GLOBAL ? null : b.productId || null, serviceConceptId: f.branchId === GLOBAL ? null : b.serviceConceptId || null,
      })),
      startsAt: f.startsAt || null, endsAt: f.endsAt || null, excludedDates: f.excludedDates,
      schedule: { days: f.days, from: f.from || null, to: f.to || null },
      usageLimitTotal: f.usageLimitTotal ?? null, usageLimitPerGuest: f.usageLimitPerGuest ?? null,
      combinableWithPromotions: f.cPromos, combinableWithTierDiscount: f.cTier, combinableWithRedemptions: f.cRedemptions, priority: f.priority ?? 0,
    };
  }
  openNew(): void {
    this.form = this.blank();
    this.afterOpen();
  }
  openEdit(p: Promo): void {
    const c = p.conditions;
    this.form = {
      id: p.id, branchId: p.branchId ?? GLOBAL, name: p.name, description: p.description ?? '', code: p.code ?? '', status: p.status, priority: p.priority,
      channels: { LANDING: p.channels.includes('LANDING'), RECEPTION: p.channels.includes('RECEPTION'), WHATSAPP: p.channels.includes('WHATSAPP') },
      audience: p.audience, tierIds: [...p.tierIds], match: p.conditionsMatch,
      cf: {
        reservationOnly: c.reservationOnly, advanceOn: !!c.advance, advanceValue: c.advance?.value ?? null, advanceUnit: c.advance?.unit ?? 'DAYS',
        depositOn: !!c.minDeposit, depositValue: c.minDeposit?.value ?? null, depositUnit: c.minDeposit?.unit ?? 'PERCENT', fullPrepayment: c.fullPrepayment,
        roomsOn: !!c.minRooms, minRooms: c.minRooms, stayOn: !!c.minStay, stayValue: c.minStay?.value ?? null, stayUnit: c.minStay?.unit ?? 'NIGHTS',
        amountOn: !!c.minAmount, minAmount: c.minAmount, roomTypesOn: c.roomTypeIds.length > 0, roomTypeIds: [...c.roomTypeIds],
        ratesOn: c.rateIds.length > 0, rateIds: [...c.rateIds],
      },
      benefits: p.benefits.map((b) => ({ type: b.type, value: b.value, productId: b.productId, serviceConceptId: b.serviceConceptId, description: b.description })),
      startsAt: p.startsAt ?? '', endsAt: p.endsAt ?? '', excludedDates: [...p.excludedDates], days: [...p.schedule.days],
      from: p.schedule.from ?? '', to: p.schedule.to ?? '', usageLimitTotal: p.usageLimitTotal, usageLimitPerGuest: p.usageLimitPerGuest,
      cPromos: p.combinableWithPromotions, cTier: p.combinableWithTierDiscount, cRedemptions: p.combinableWithRedemptions,
    };
    this.afterOpen();
  }
  private afterOpen(): void {
    this.newBenefit = null; this.exDate = '';
    this.loadCatalogs(this.form.branchId, (c) => this.catalogs.set(c));
    this.formVisible = true;
  }
  onBranch(): void {
    this.form.cf.roomTypeIds = []; this.form.cf.rateIds = [];
    for (const b of this.form.benefits) { b.productId = null; b.serviceConceptId = null; }
    this.loadCatalogs(this.form.branchId, (c) => this.catalogs.set(c));
  }
  private loadCatalogs(branchId: string | null, done: (c: Catalogs) => void): void {
    const empty = { products: [], rates: [], services: [], roomTypes: [] };
    if (!branchId || branchId === GLOBAL) { done(empty); return; }
    // `rewardBranchId` (no `branchId`: ese lo agrega el interceptor con la sucursal activa). Catálogos compartidos con Recompensas.
    this.http.get<ApiResponse<Catalogs>>(`${this.api}/rewards/catalogs`, { params: { rewardBranchId: branchId } }).subscribe({
      next: (r) => done(r.data ?? empty),
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudieron cargar los catálogos de la sucursal.'),
    });
  }
  addBenefit(): void {
    if (!this.newBenefit) return;
    this.form.benefits = [...this.form.benefits, { type: this.newBenefit, value: null, productId: null, serviceConceptId: null, description: '' }];
    this.newBenefit = null;
  }
  removeBenefit(i: number): void { this.form.benefits = this.form.benefits.filter((_, j) => j !== i); }
  addExcluded(): void {
    if (this.exDate && !this.form.excludedDates.includes(this.exDate)) this.form.excludedDates = [...this.form.excludedDates, this.exDate].sort();
    this.exDate = '';
  }
  removeExcluded(d: string): void { this.form.excludedDates = this.form.excludedDates.filter((x) => x !== d); }
  toggleDay(d: number): void {
    this.form.days = this.form.days.includes(d) ? this.form.days.filter((x) => x !== d) : [...this.form.days, d];
  }

  save(): void {
    const dto = this.toDto();
    if (!dto.name) return this.warn('Escribe el nombre de la promoción.');
    if (!dto.channels.length) return this.warn('Elige al menos un canal participante.');
    if (dto.audience === 'TIERS' && !dto.tierIds.length) return this.warn('Elige al menos un nivel de fidelización.');
    if (!dto.benefits.length) return this.warn('Agrega al menos un beneficio.');
    if (dto.startsAt && dto.endsAt && dto.endsAt < dto.startsAt) return this.warn('La finalización no puede ser anterior al inicio.');
    if (!!dto.schedule.from !== !!dto.schedule.to) return this.warn('Indica la hora de inicio y la de fin del horario, o deja ambas vacías.');
    this.busy.set(true);
    const f = this.form;
    const req$ = f.id ? this.http.put<ApiResponse<Promo>>(`${this.api}/promotions/${f.id}`, dto) : this.http.post<ApiResponse<Promo>>(`${this.api}/promotions`, dto);
    req$.subscribe({
      next: (r) => {
        this.busy.set(false);
        this.formVisible = false;
        this.toast.add({ severity: 'success', summary: 'Guardada', detail: `Promoción «${r.data?.name}» guardada.` });
        this.load(); this.loadOverview();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar la promoción.'); },
    });
  }

  // ── Detalle / estado / eliminar ──
  openDetail(p: Promo): void { this.detail.set(p); this.detailVisible = true; }
  editFromDetail(): void { const d = this.detail(); if (!d) return; this.detailVisible = false; this.openEdit(d); }
  setStatus(p: Promo, status: Status): void {
    this.http.patch<ApiResponse<Promo>>(`${this.api}/promotions/${p.id}/status`, { status }).subscribe({
      next: (r) => { this.toast.add({ severity: 'success', summary: r.data?.statusLabel ?? 'Actualizada', detail: `«${p.name}»: ${r.data?.statusLabel?.toLowerCase()}.` }); this.load(); this.loadOverview(); },
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo cambiar el estado.'),
    });
  }
  remove(p: Promo): void {
    this.confirm.confirm({
      header: 'Eliminar promoción', message: `¿Eliminar «${p.name}»? Esta acción no se puede deshacer.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.http.delete<ApiResponse<{ deleted: boolean }>>(`${this.api}/promotions/${p.id}`).subscribe({
        next: () => { this.toast.add({ severity: 'success', summary: 'Eliminada', detail: `«${p.name}» eliminada.` }); this.load(); this.loadOverview(); },
        error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo eliminar.'),
      }),
    });
  }

  // ── Simulador (solo lectura) ──
  private blankSim(): Sim {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    return {
      channel: 'RECEPTION', at: local, isReservation: false, advanceHours: 0, amount: 100, depositAmount: 0, fullPrepayment: false, rooms: 1,
      stayValue: 1, stayUnit: 'NIGHTS', roomTypeId: null, rateId: null, clientType: 'NEW', tierId: null, includeDrafts: true,
    };
  }
  openSim(): void {
    this.simResult.set(null);
    this.loadCatalogs(this.auth.activeBranchId(), (c) => this.simCatalogs.set(c));
    this.simVisible = true;
  }
  runSim(): void {
    const s = this.sim;
    if (!s.at) return this.warn('Indica la fecha y hora del escenario.');
    const v = s.stayValue ?? 0;
    const body = {
      channel: s.channel, at: new Date(s.at).toISOString(), isReservation: s.isReservation, advanceHours: s.advanceHours ?? 0,
      amount: s.amount ?? 0, depositAmount: s.depositAmount ?? 0, fullPrepayment: s.fullPrepayment, rooms: s.rooms ?? 1,
      nights: s.stayUnit === 'NIGHTS' ? v : Math.floor(v / 24), hours: s.stayUnit === 'HOURS' ? v : v * 24,
      roomTypeId: s.roomTypeId || null, rateId: s.rateId || null, clientType: s.clientType, tierId: s.tierId || null, includeDrafts: s.includeDrafts,
    };
    this.simBusy.set(true);
    this.http.post<ApiResponse<SimResult>>(`${this.api}/promotions/simulate`, body).subscribe({
      next: (r) => { this.simResult.set(r.data ?? null); this.simBusy.set(false); },
      error: (e: HttpErrorResponse) => { this.simBusy.set(false); this.fail(e, 'No se pudo simular.'); },
    });
  }

  private warn(detail: string): void { this.toast.add({ severity: 'warn', summary: 'Revisa el formulario', detail }); }
  private fail(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback, life: 7000 });
  }
}
