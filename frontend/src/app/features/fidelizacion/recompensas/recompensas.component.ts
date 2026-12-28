import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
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

type RewardType = 'POINTS_TO_CASH' | 'FIXED_DISCOUNT' | 'PERCENT_DISCOUNT' | 'FREE_PRODUCT' | 'EXTRA_TIME' | 'FREE_STAY' | 'OTHER';
interface Compat { withPromotions: boolean; withTierDiscount: boolean; withOtherRewards: boolean }
interface Reward {
  id: string; name: string; description: string | null; type: RewardType; typeLabel: string; pointsCost: number;
  value: number | null; benefit: string; branchId: string | null; branchName: string | null;
  productId: string | null; productName: string | null; rateId: string | null; rateName: string | null;
  serviceConceptId: string | null; serviceName: string | null; roomTypeId: string | null; roomTypeName: string | null;
  tierIds: string[]; tiers: { id: string; name: string; color: string | null }[];
  validFrom: string | null; validTo: string | null; available: boolean;
  usageLimitTotal: number | null; usageLimitPerGuest: number | null; usageCount: number;
  restrictions: string | null; compatibility: Compat; status: 'active' | 'inactive'; redemptions: number;
  availableNow: boolean; availability: string; updatedAt: string;
}
interface Overview {
  total: number; active: number; availableNow: number; redemptions: number; pointsRedeemed: number;
  programStatus: string; redemptionEnabled: boolean; types: Opt[];
}
interface Redemption {
  id: string; createdAt: string; guestName: string; document: string; rewardName: string; rewardTypeLabel: string;
  pointsUsed: number; valueGranted: number | null; status: string; statusLabel: string; operationRef: string | null;
  movementCode: string; responsible: string;
}
interface Opt { value: string; label: string }
interface Catalogs { products: Opt[]; rates: Opt[]; services: Opt[]; roomTypes: Opt[] }
interface Form {
  id?: string; branchId: string; name: string; description: string; type: RewardType; pointsCost: number | null; value: number | null;
  productId: string | null; rateId: string | null; serviceConceptId: string | null; roomTypeId: string | null; tierIds: string[];
  validFrom: string; validTo: string; available: boolean; usageLimitTotal: number | null; usageLimitPerGuest: number | null;
  restrictions: string; compatibility: Compat; status: 'active' | 'inactive';
}
type Tab = 'catalogo' | 'canjes';

const GLOBAL = '__ALL__';
const ALL: Opt = { value: '', label: 'Todos' };
/** Cómo se pide el valor según el tipo (unidad visible y obligatoriedad). */
const VALUE_META: Record<RewardType, { label: string; suffix: string; prefix: string; required: boolean; max: number; frac: number }> = {
  POINTS_TO_CASH: { label: 'Equivale a (soles)', prefix: 'S/ ', suffix: '', required: true, max: 1_000_000, frac: 2 },
  FIXED_DISCOUNT: { label: 'Monto del descuento', prefix: 'S/ ', suffix: '', required: true, max: 1_000_000, frac: 2 },
  PERCENT_DISCOUNT: { label: 'Porcentaje de descuento', prefix: '', suffix: ' %', required: true, max: 100, frac: 2 },
  FREE_PRODUCT: { label: 'Cantidad', prefix: '', suffix: ' und.', required: false, max: 1000, frac: 0 },
  EXTRA_TIME: { label: 'Minutos adicionales', prefix: '', suffix: ' min', required: true, max: 100_000, frac: 0 },
  FREE_STAY: { label: 'Cantidad (estadías)', prefix: '', suffix: ' und.', required: false, max: 100, frac: 0 },
  OTHER: { label: 'Valor (opcional)', prefix: '', suffix: '', required: false, max: 1_000_000, frac: 2 },
};

/**
 * Recompensas y canjes (T5). Catálogo configurable por sucursal (o para todas) y el historial de canjes,
 * atado al historial de puntos. NO ejecuta canjes: eso se habilita al activar el programa.
 */
@Component({
  selector: 'app-recompensas',
  standalone: true,
  imports: [FormsModule, RouterLink, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, MultiSelectModule, TextareaModule],
  template: `
    <section class="rw">
      <header class="head">
        <div>
          <h1><i class="pi pi-gift"></i> Recompensas y canjes</h1>
          <p class="muted">Catálogo de beneficios que los clientes podrán obtener con sus puntos, y el historial de canjes.</p>
        </div>
        @if (tab() === 'catalogo' && canCreate) { <p-button label="Nueva recompensa" icon="pi pi-plus" (onClick)="openNew()" /> }
      </header>

      @if (ov(); as o) {
        <div class="pills">
          <span class="pill" [class.ok]="o.programStatus === 'ACTIVE'"><i class="pi" [class.pi-check-circle]="o.programStatus === 'ACTIVE'" [class.pi-pause-circle]="o.programStatus !== 'ACTIVE'"></i> Programa {{ o.programStatus === 'ACTIVE' ? 'activo' : o.programStatus === 'SUSPENDED' ? 'suspendido' : 'no iniciado' }}</span>
          <span class="pill" [class.ok]="o.redemptionEnabled"><i class="pi" [class.pi-check-circle]="o.redemptionEnabled" [class.pi-pause-circle]="!o.redemptionEnabled"></i> Canje {{ o.redemptionEnabled ? 'habilitado' : 'deshabilitado' }}</span>
          <span class="muted sm">Una recompensa activa todavía no se puede canjear: el canje real se habilita desde Fidelización › Configuración.</span>
        </div>
        <div class="cards">
          <div class="card"><span>Recompensas</span><strong>{{ o.total }}</strong><small>De esta sucursal y para todas</small></div>
          <div class="card"><span>Activas</span><strong class="gr">{{ o.active }}</strong><small>Publicadas en el catálogo</small></div>
          <div class="card"><span>Disponibles hoy</span><strong>{{ o.availableNow }}</strong><small>Activas, vigentes y con usos libres</small></div>
          <div class="card"><span>Canjes registrados</span><strong>{{ o.redemptions | number }}</strong><small>{{ o.pointsRedeemed | number }} puntos canjeados</small></div>
        </div>
      }

      <div class="tabs" role="tablist">
        <button type="button" role="tab" [class.on]="tab() === 'catalogo'" [attr.aria-selected]="tab() === 'catalogo'" (click)="tab.set('catalogo')"><i class="pi pi-th-large"></i> Catálogo</button>
        <button type="button" role="tab" [class.on]="tab() === 'canjes'" [attr.aria-selected]="tab() === 'canjes'" (click)="openCanjes()"><i class="pi pi-history"></i> Historial de canjes</button>
      </div>

      @if (tab() === 'catalogo') {
        <div class="panel">
          <div class="frow">
            <div class="f grow"><label for="rw-q">Buscar</label><input id="rw-q" pInputText [(ngModel)]="search" (keyup.enter)="load()" placeholder="Nombre o descripción" /></div>
            <div class="f"><label>Tipo</label><p-select [options]="typeFilter()" optionLabel="label" optionValue="value" [(ngModel)]="fType" (onChange)="load()" appendTo="body" styleClass="w" /></div>
            <div class="f"><label>Estado</label><p-select [options]="statusFilter" optionLabel="label" optionValue="value" [(ngModel)]="fStatus" (onChange)="load()" appendTo="body" styleClass="w" /></div>
            <div class="f"><label>Alcance</label><p-select [options]="scopeFilter" optionLabel="label" optionValue="value" [(ngModel)]="fScope" (onChange)="load()" appendTo="body" styleClass="w" /></div>
          </div>
          <div class="tscroll">
            <table class="tbl">
              <thead><tr><th>Recompensa</th><th class="r">Puntos</th><th>Beneficio</th><th>Vinculado a</th><th>Niveles</th><th>Vigencia</th><th>Disponibilidad</th><th class="r">Usos</th><th>Alcance</th><th class="r acts">Acciones</th></tr></thead>
              <tbody>
                @for (r of items(); track r.id) {
                  <tr [class.off]="r.status !== 'active'">
                    <td class="name"><strong>{{ r.name }}</strong><span class="muted sm">{{ r.typeLabel }}</span>@if (r.description) { <span class="muted sm clamp">{{ r.description }}</span> }</td>
                    <td class="r nw strong">{{ r.pointsCost | number }}</td>
                    <td class="nw">{{ r.benefit }}</td>
                    <td>{{ link(r) || '—' }}</td>
                    <td>@if (r.tiers.length) { @for (t of r.tiers; track t.id) { <span class="tier" [style.--lv]="t.color || '#64748b'">{{ t.name }}</span> } } @else { <span class="muted sm">Todos</span> }</td>
                    <td class="nw sm">{{ validity(r) }}</td>
                    <td><span class="av" [class.ok]="r.availableNow">{{ r.availability }}</span></td>
                    <td class="r nw">{{ r.usageCount | number }}{{ r.usageLimitTotal ? ' / ' + (r.usageLimitTotal | number) : '' }}</td>
                    <td class="nw">{{ r.branchName || 'Todas las sucursales' }}</td>
                    <td class="r nw acts"><div class="btns">
                      <p-button icon="pi pi-eye" [text]="true" [rounded]="true" ariaLabel="Ver detalle" (onClick)="openDetail(r)" />
                      @if (canEdit) {
                        <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" ariaLabel="Editar" (onClick)="openEdit(r)" />
                        <p-button [icon]="r.status === 'active' ? 'pi pi-pause' : 'pi pi-play'" [text]="true" [rounded]="true" [severity]="r.status === 'active' ? 'warn' : 'success'" [ariaLabel]="r.status === 'active' ? 'Desactivar' : 'Activar'" (onClick)="toggle(r)" />
                      }
                      @if (canDelete) { <p-button icon="pi pi-trash" [text]="true" [rounded]="true" severity="danger" ariaLabel="Eliminar" (onClick)="remove(r)" /> }
                    </div></td>
                  </tr>
                }
              </tbody>
            </table>
            @if (!loading() && items().length === 0) {
              <div class="empty"><i class="pi pi-gift"></i>
                <strong>{{ hasFilters() ? 'Sin recompensas para estos filtros' : 'Aún no hay recompensas' }}</strong>
                <span>{{ hasFilters() ? 'Prueba con otros filtros.' : 'Crea la primera: conversión a soles, descuentos, cortesías, tiempo adicional u otros beneficios.' }}</span>
              </div>
            }
            @if (loading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando…</span></div> }
          </div>
          @if (total() > items().length) { <p class="muted sm">Se muestran {{ items().length }} de {{ total() }} recompensas; usa los filtros para acotar.</p> }
        </div>
      } @else {
        <div class="panel">
          <div class="frow">
            <div class="f grow"><label for="rd-q">Buscar</label><input id="rd-q" pInputText [(ngModel)]="rSearch" (keyup.enter)="loadRedemptions()" placeholder="Cliente, DNI, recompensa o movimiento (PM-…)" /></div>
            <div class="f"><label for="rd-from">Desde</label><input id="rd-from" pInputText type="date" [(ngModel)]="rFrom" (change)="loadRedemptions()" /></div>
            <div class="f"><label for="rd-to">Hasta</label><input id="rd-to" pInputText type="date" [(ngModel)]="rTo" (change)="loadRedemptions()" /></div>
            <div class="f"><label>Estado</label><p-select [options]="redStatusFilter" optionLabel="label" optionValue="value" [(ngModel)]="rStatus" (onChange)="loadRedemptions()" appendTo="body" styleClass="w" /></div>
          </div>
          <div class="tscroll">
            <table class="tbl">
              <thead><tr><th>Fecha</th><th>Cliente</th><th>Recompensa</th><th class="r">Puntos</th><th class="r">Valor otorgado</th><th>Movimiento</th><th>Operación</th><th>Responsable</th><th>Estado</th></tr></thead>
              <tbody>
                @for (c of redemptions(); track c.id) {
                  <tr>
                    <td class="nw">{{ c.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                    <td class="name"><strong>{{ c.guestName }}</strong><span class="muted sm">{{ c.document }}</span></td>
                    <td class="name"><strong>{{ c.rewardName }}</strong><span class="muted sm">{{ c.rewardTypeLabel }}</span></td>
                    <td class="r nw rd">−{{ c.pointsUsed | number }}</td>
                    <td class="r nw">{{ c.valueGranted === null ? '—' : ('S/ ' + (c.valueGranted | number: '1.2-2')) }}</td>
                    <td class="nw"><a class="lnk mono" [routerLink]="['/fidelizacion/movimientos']" [queryParams]="{ search: c.movementCode }">{{ c.movementCode }}</a></td>
                    <td class="nw">{{ c.operationRef || '—' }}</td>
                    <td class="nw">{{ c.responsible }}</td>
                    <td><span class="st" [class.on]="c.status !== 'REVERSED'">{{ c.statusLabel }}</span></td>
                  </tr>
                }
              </tbody>
            </table>
            @if (!rLoading() && redemptions().length === 0) {
              <div class="empty"><i class="pi pi-history"></i><strong>Aún no hay canjes</strong>
                <span>Cada canje quedará aquí unido a su movimiento en el historial de puntos. Los canjes reales se habilitan al activar el programa.</span>
              </div>
            }
            @if (rLoading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando…</span></div> }
          </div>
          @if (rTotal() > redemptions().length) { <p class="muted sm">Se muestran los {{ redemptions().length }} canjes más recientes de {{ rTotal() }}.</p> }
        </div>
      }
    </section>

    <!-- Crear / editar -->
    <p-dialog [(visible)]="formVisible" [modal]="true" [style]="{ width: '52rem', maxWidth: '96vw' }" [header]="form.id ? 'Editar recompensa' : 'Nueva recompensa'" [draggable]="false">
      <p class="sum"><i class="pi pi-gift"></i> {{ formSummary() }}</p>
      <h4>Datos generales</h4>
      <div class="grid">
        <div class="f s2"><label for="rf-name">Nombre *</label><input id="rf-name" pInputText [(ngModel)]="form.name" maxlength="100" /></div>
        <div class="f s2"><label>Tipo de recompensa *</label><p-select [options]="typeOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.type" (onChange)="onType()" appendTo="body" styleClass="w" /></div>
        <div class="f s4"><label for="rf-desc">Descripción</label><textarea id="rf-desc" pTextarea rows="2" [(ngModel)]="form.description" maxlength="1000"></textarea></div>
        <div class="f"><label for="rf-pts">Puntos necesarios *</label><p-inputNumber locale="en-US" inputId="rf-pts" [(ngModel)]="form.pointsCost" [min]="1" [useGrouping]="true" styleClass="w" /></div>
        <div class="f"><label for="rf-val">{{ vm().label }}{{ vm().required ? ' *' : '' }}</label><p-inputNumber locale="en-US" inputId="rf-val" [(ngModel)]="form.value" [min]="0" [max]="vm().max" [minFractionDigits]="0" [maxFractionDigits]="vm().frac" [prefix]="vm().prefix" [suffix]="vm().suffix" styleClass="w" /></div>
        <div class="f"><label>Estado</label><p-select [options]="statusOpts" optionLabel="label" optionValue="value" [(ngModel)]="form.status" appendTo="body" styleClass="w" /></div>
        <div class="f"><label>Alcance</label><p-select [options]="branchOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.branchId" (onChange)="onBranch()" appendTo="body" styleClass="w" /></div>
      </div>

      @if (needsLink()) {
        <h4>Producto, tarifa o servicio relacionado</h4>
        @if (form.branchId === GLOBAL) {
          <p class="hint"><i class="pi pi-info-circle"></i> Los productos, tarifas, servicios y tipos de habitación son de cada sucursal. Elige una sucursal en «Alcance» para vincularlos.</p>
        } @else {
          <div class="grid">
            @if (form.type === 'FREE_PRODUCT') {
              <div class="f s2"><label>Producto de cortesía</label><p-select [options]="catalogs().products" optionLabel="label" optionValue="value" [(ngModel)]="form.productId" [showClear]="true" [filter]="true" placeholder="Elegir producto" appendTo="body" styleClass="w" /></div>
              <div class="f s2"><label>o servicio de cortesía</label><p-select [options]="catalogs().services" optionLabel="label" optionValue="value" [(ngModel)]="form.serviceConceptId" [showClear]="true" [filter]="true" placeholder="Elegir servicio" appendTo="body" styleClass="w" /></div>
            }
            @if (form.type === 'FREE_STAY') {
              <div class="f s2"><label>Tarifa</label><p-select [options]="catalogs().rates" optionLabel="label" optionValue="value" [(ngModel)]="form.rateId" [showClear]="true" [filter]="true" placeholder="Elegir tarifa" appendTo="body" styleClass="w" /></div>
              <div class="f s2"><label>o tipo de habitación</label><p-select [options]="catalogs().roomTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.roomTypeId" [showClear]="true" placeholder="Elegir tipo" appendTo="body" styleClass="w" /></div>
            }
            @if (form.type === 'OTHER' || form.type === 'EXTRA_TIME') {
              <div class="f s2"><label>Servicio relacionado (opcional)</label><p-select [options]="catalogs().services" optionLabel="label" optionValue="value" [(ngModel)]="form.serviceConceptId" [showClear]="true" [filter]="true" placeholder="Ninguno" appendTo="body" styleClass="w" /></div>
              <div class="f s2"><label>Tipo de habitación (opcional)</label><p-select [options]="catalogs().roomTypes" optionLabel="label" optionValue="value" [(ngModel)]="form.roomTypeId" [showClear]="true" placeholder="Ninguno" appendTo="body" styleClass="w" /></div>
            }
          </div>
        }
      }

      <h4>Participación, vigencia y límites</h4>
      <div class="grid">
        <div class="f s2"><label>Niveles participantes</label><p-multiSelect [options]="levelOpts()" optionLabel="label" optionValue="value" [(ngModel)]="form.tierIds" placeholder="Todos los niveles" display="chip" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="rf-from">Vigente desde</label><input id="rf-from" pInputText type="date" [(ngModel)]="form.validFrom" /></div>
        <div class="f"><label for="rf-to">Vigente hasta</label><input id="rf-to" pInputText type="date" [(ngModel)]="form.validTo" /></div>
        <div class="f"><label for="rf-lt">Límite total de usos</label><p-inputNumber locale="en-US" inputId="rf-lt" [(ngModel)]="form.usageLimitTotal" [min]="1" placeholder="Sin límite" styleClass="w" /></div>
        <div class="f"><label for="rf-lg">Límite por cliente</label><p-inputNumber locale="en-US" inputId="rf-lg" [(ngModel)]="form.usageLimitPerGuest" [min]="1" placeholder="Sin límite" styleClass="w" /></div>
        <div class="f s2 chk"><label><input type="checkbox" [(ngModel)]="form.available" /> Disponible para canje (se puede pausar sin desactivarla)</label></div>
      </div>

      <h4>Restricciones y compatibilidad</h4>
      <div class="grid">
        <div class="f s4"><label for="rf-res">Restricciones</label><textarea id="rf-res" pTextarea rows="2" [(ngModel)]="form.restrictions" maxlength="2000" placeholder="Ej.: no válido en feriados; solo habitaciones estándar"></textarea></div>
        <div class="f s4 checks">
          <span class="lbl">Se puede combinar con</span>
          <label><input type="checkbox" [(ngModel)]="form.compatibility.withPromotions" /> Promociones</label>
          <label><input type="checkbox" [(ngModel)]="form.compatibility.withTierDiscount" /> Descuento por nivel</label>
          <label><input type="checkbox" [(ngModel)]="form.compatibility.withOtherRewards" /> Otras recompensas</label>
        </div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="formVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="busy()" (onClick)="save()" />
      </ng-template>
    </p-dialog>

    <!-- Detalle -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '44rem', maxWidth: '96vw' }" header="Detalle de la recompensa" [draggable]="false">
      @if (detail(); as d) {
        <div class="dtop"><strong class="big">{{ d.name }}</strong><span class="st" [class.on]="d.status === 'active'">{{ d.status === 'active' ? 'Activa' : 'Inactiva' }}</span><span class="av" [class.ok]="d.availableNow">{{ d.availability }}</span></div>
        @if (d.description) { <p>{{ d.description }}</p> }
        <dl class="dg">
          <div><dt>Tipo</dt><dd>{{ d.typeLabel }}</dd></div>
          <div><dt>Puntos necesarios</dt><dd>{{ d.pointsCost | number }}</dd></div>
          <div><dt>Beneficio</dt><dd>{{ d.benefit }}</dd></div>
          <div><dt>Alcance</dt><dd>{{ d.branchName || 'Todas las sucursales' }}</dd></div>
          <div><dt>Vinculado a</dt><dd>{{ link(d) || '—' }}</dd></div>
          <div><dt>Niveles</dt><dd>{{ d.tiers.length ? tierNames(d) : 'Todos' }}</dd></div>
          <div><dt>Vigencia</dt><dd>{{ validity(d) }}</dd></div>
          <div><dt>Usos</dt><dd>{{ d.usageCount | number }}{{ d.usageLimitTotal ? ' de ' + (d.usageLimitTotal | number) : ' (sin límite)' }}</dd></div>
          <div><dt>Límite por cliente</dt><dd>{{ d.usageLimitPerGuest ?? 'Sin límite' }}</dd></div>
          <div class="s3"><dt>Compatibilidad</dt><dd>{{ compatText(d.compatibility) }}</dd></div>
          <div class="s3"><dt>Restricciones</dt><dd>{{ d.restrictions || 'Sin restricciones' }}</dd></div>
          <div><dt>Canjes registrados</dt><dd>{{ d.redemptions | number }}</dd></div>
          <div><dt>Actualizada</dt><dd>{{ d.updatedAt | date: 'dd/MM/yyyy HH:mm' }}</dd></div>
        </dl>
      }
      <ng-template pTemplate="footer">
        @if (canEdit && detail()) { <p-button label="Editar" icon="pi pi-pencil" severity="secondary" [outlined]="true" (onClick)="editFromDetail()" /> }
        <p-button label="Cerrar" (onClick)="detailVisible = false" />
      </ng-template>
    </p-dialog>
  `,
  styles: [`
    .rw { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .head h1 { margin: 0; font-size: 1.5rem; display: flex; gap: 0.5rem; align-items: center; } .head p { margin: 0.3rem 0 0; }
    .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.8rem; } .mono { font-family: ui-monospace, monospace; }
    .gr { color: #10b981; } .rd { color: #ef4444; } .nw { white-space: nowrap; } .r { text-align: right; } .strong { font-weight: 700; }
    .pills { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .pill { font-size: 0.75rem; font-weight: 700; padding: 0.25rem 0.65rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); display: inline-flex; gap: 0.3rem; align-items: center; }
    .pill.ok { background: rgba(16,185,129,0.15); color: #10b981; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.75rem; }
    .card, .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; }
    .card { padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.2rem; }
    .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); } .card strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; } .card small { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .panel { padding: 1rem; display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .frow { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.75rem; align-items: end; }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .f label, .lbl { font-size: 0.8rem; font-weight: 600; } .f.grow { grid-column: span 2; }
    :host ::ng-deep .w { width: 100%; }
    :host ::ng-deep p-inputnumber { display: block; width: 100%; min-width: 0; }
    :host ::ng-deep p-inputnumber .p-inputnumber-input { width: 100%; min-width: 0; }
    .tscroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: 0.84rem; font-variant-numeric: tabular-nums; min-width: 64rem; }
    .tbl th { text-align: left; font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); padding: 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); white-space: nowrap; }
    .tbl th.r { text-align: right; }
    .tbl td { padding: 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: middle; }
    .tbl td.name { min-width: 13rem; max-width: 18rem; } .tbl td.name strong { display: block; } .tbl td.name .sm:not(.clamp) { display: block; }
    .clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .tbl tr.off td { opacity: 0.6; } .tbl tr.off td.acts { opacity: 1; }
    /* Acciones fijas a la derecha: visibles aunque la tabla se desplace en pantallas angostas. */
    .tbl th.acts, .tbl td.acts { position: sticky; right: 0; background: var(--p-content-background, #1e293b); box-shadow: -10px 0 10px -10px rgba(0,0,0,0.5); }
    .btns { display: flex; justify-content: flex-end; gap: 0.1rem; }
    .tier { --lv: #64748b; display: inline-block; white-space: nowrap; margin: 0 0.2rem 0.2rem 0; font-size: 0.72rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; color: var(--lv); background: color-mix(in srgb, var(--lv) 16%, transparent); }
    .st, .av { font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); white-space: nowrap; }
    .st.on, .av.ok { background: rgba(16,185,129,0.15); color: #10b981; }
    .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.4rem; padding: 2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
    .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 34rem; font-size: 0.85rem; }
    .lnk { color: var(--p-primary-color, #10b981); font-weight: 700; }
    .sum { margin: 0 0 0.5rem; padding: 0.6rem 0.8rem; border-radius: 10px; background: rgba(16,185,129,0.1); border: 1px solid rgba(16,185,129,0.3); font-size: 0.88rem; display: flex; gap: 0.5rem; align-items: center; }
    h4 { margin: 1rem 0 0.5rem; font-size: 0.9rem; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
    .s2 { grid-column: span 2; } .s3 { grid-column: span 3; } .s4 { grid-column: span 4; }
    .chk { justify-content: flex-end; } .chk label, .checks label { font-weight: 500; display: flex; gap: 0.4rem; align-items: center; cursor: pointer; font-size: 0.85rem; }
    .checks { flex-direction: row; flex-wrap: wrap; gap: 1rem; align-items: center; }
    .hint { margin: 0; font-size: 0.82rem; color: var(--p-text-muted-color, #94a3b8); display: flex; gap: 0.4rem; align-items: flex-start; }
    .dtop { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-bottom: 0.5rem; } .big { font-size: 1.2rem; }
    .dg { margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.6rem 1rem; }
    .dg dt { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .dg dd { margin: 0.15rem 0 0; font-weight: 600; font-size: 0.86rem; overflow-wrap: anywhere; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr 1fr; } .s4, .s3 { grid-column: span 2; } .dg { grid-template-columns: 1fr 1fr; } .f.grow { grid-column: auto; } }
  `],
})
export class RecompensasComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly api = `${environment.apiUrl}/loyalty`;
  readonly GLOBAL = GLOBAL;

  readonly tab = signal<Tab>('catalogo');
  readonly ov = signal<Overview | null>(null);
  readonly items = signal<Reward[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly detail = signal<Reward | null>(null);
  readonly redemptions = signal<Redemption[]>([]);
  readonly rTotal = signal(0);
  readonly rLoading = signal(false);
  readonly catalogs = signal<Catalogs>({ products: [], rates: [], services: [], roomTypes: [] });
  readonly levelOpts = signal<Opt[]>([]);
  readonly formType = signal<RewardType>('POINTS_TO_CASH');

  readonly canCreate = this.auth.can('loyalty', 'create');
  readonly canEdit = this.auth.can('loyalty', 'edit');
  readonly canDelete = this.auth.can('loyalty', 'delete');

  readonly typeOpts = computed<Opt[]>(() => this.ov()?.types ?? []);
  readonly typeFilter = computed<Opt[]>(() => [ALL, ...this.typeOpts()]);
  readonly statusFilter: Opt[] = [ALL, { value: 'active', label: 'Activas' }, { value: 'inactive', label: 'Inactivas' }];
  readonly scopeFilter: Opt[] = [{ value: '', label: 'Esta sucursal y todas' }, { value: 'BRANCH', label: 'Solo esta sucursal' }, { value: 'GLOBAL', label: 'Para todas las sucursales' }];
  readonly redStatusFilter: Opt[] = [ALL, { value: 'REGISTERED', label: 'Registrado' }, { value: 'APPLIED', label: 'Aplicado' }, { value: 'REVERSED', label: 'Revertido' }];
  readonly statusOpts: Opt[] = [{ value: 'inactive', label: 'Inactiva (borrador)' }, { value: 'active', label: 'Activa' }];
  readonly branchOpts = computed<Opt[]>(() => [{ value: GLOBAL, label: 'Todas las sucursales' }, ...this.auth.branches().map((b) => ({ value: b.id, label: b.name }))]);
  readonly vm = computed(() => VALUE_META[this.formType()]);

  search = ''; fType = ''; fStatus = ''; fScope = '';
  rSearch = ''; rFrom = ''; rTo = ''; rStatus = '';
  formVisible = false;
  detailVisible = false;
  form: Form = this.blank();
  private redemptionsLoaded = false;

  ngOnInit(): void {
    this.loadOverview();
    this.load();
    this.http.get<ApiResponse<{ id: string; name: string; status: string }[]>>(`${this.api}/levels/options`).subscribe({
      next: (r) => this.levelOpts.set((r.data ?? []).map((l) => ({ value: l.id, label: l.name + (l.status === 'active' ? '' : ' (inactivo)') }))),
      error: () => {},
    });
  }

  loadOverview(): void {
    this.http.get<ApiResponse<Overview>>(`${this.api}/rewards/overview`).subscribe({ next: (r) => this.ov.set(r.data ?? null), error: () => {} });
  }
  load(): void {
    this.loading.set(true);
    let p = new HttpParams().set('pageSize', 200);
    if (this.search.trim()) p = p.set('search', this.search.trim());
    if (this.fType) p = p.set('type', this.fType);
    if (this.fStatus) p = p.set('status', this.fStatus);
    if (this.fScope) p = p.set('scope', this.fScope);
    this.http.get<ApiResponse<Reward[]>>(`${this.api}/rewards`, { params: p }).subscribe({
      next: (r) => { this.items.set(r.data ?? []); this.total.set(Number(r.meta?.total ?? 0)); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.fail(e, 'No se pudieron cargar las recompensas.'); },
    });
  }
  hasFilters(): boolean { return !!(this.search.trim() || this.fType || this.fStatus || this.fScope); }

  openCanjes(): void {
    this.tab.set('canjes');
    if (!this.redemptionsLoaded) this.loadRedemptions();
  }
  loadRedemptions(): void {
    this.redemptionsLoaded = true;
    this.rLoading.set(true);
    let p = new HttpParams().set('pageSize', 200);
    if (this.rSearch.trim()) p = p.set('search', this.rSearch.trim());
    if (this.rStatus) p = p.set('status', this.rStatus);
    if (this.rFrom) p = p.set('from', new Date(`${this.rFrom}T00:00:00`).toISOString());
    if (this.rTo) p = p.set('to', new Date(`${this.rTo}T23:59:59.999`).toISOString());
    this.http.get<ApiResponse<Redemption[]>>(`${this.api}/redemptions`, { params: p }).subscribe({
      next: (r) => { this.redemptions.set(r.data ?? []); this.rTotal.set(Number(r.meta?.total ?? 0)); this.rLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.rLoading.set(false); this.fail(e, 'No se pudo cargar el historial de canjes.'); },
    });
  }

  // ── Presentación ──
  link(r: Reward): string {
    return [r.productName, r.serviceName, r.rateName, r.roomTypeName].filter(Boolean).join(' · ');
  }
  validity(r: Reward): string {
    const f = (s: string) => s.split('-').reverse().join('/');
    if (!r.validFrom && !r.validTo) return 'Sin vencimiento';
    if (r.validFrom && r.validTo) return `${f(r.validFrom)} – ${f(r.validTo)}`;
    return r.validFrom ? `Desde ${f(r.validFrom)}` : `Hasta ${f(r.validTo as string)}`;
  }
  tierNames(r: Reward): string { return r.tiers.map((t) => t.name).join(', '); }
  compatText(c: Compat): string {
    const parts = [c.withPromotions && 'promociones', c.withTierDiscount && 'descuento por nivel', c.withOtherRewards && 'otras recompensas'].filter(Boolean);
    return parts.length ? `Se combina con ${parts.join(', ')}` : 'No se combina con otros beneficios';
  }
  needsLink(): boolean { return ['FREE_PRODUCT', 'FREE_STAY', 'OTHER', 'EXTRA_TIME'].includes(this.form.type); }
  formSummary(): string {
    const f = this.form;
    const name = f.name.trim() || 'Recompensa';
    const pts = f.pointsCost ? `${f.pointsCost.toLocaleString('en-US')} pts` : '¿puntos?';
    const typ = this.typeOpts().find((t) => t.value === f.type)?.label ?? '';
    const m = VALUE_META[f.type];
    const val = f.value ? ` de ${m.prefix}${f.value}${m.suffix}` : '';
    const scope = f.branchId === GLOBAL ? 'todas las sucursales' : (this.auth.branches().find((b) => b.id === f.branchId)?.name ?? 'sucursal');
    return `«${name}»: ${typ}${val} por ${pts} · ${scope}`;
  }

  // ── Formulario ──
  private blank(): Form {
    return {
      branchId: this.auth.activeBranchId() ?? GLOBAL, name: '', description: '', type: 'POINTS_TO_CASH', pointsCost: null, value: null,
      productId: null, rateId: null, serviceConceptId: null, roomTypeId: null, tierIds: [], validFrom: '', validTo: '', available: true,
      usageLimitTotal: null, usageLimitPerGuest: null, restrictions: '', compatibility: { withPromotions: false, withTierDiscount: false, withOtherRewards: false }, status: 'inactive',
    };
  }
  openNew(): void {
    this.form = this.blank();
    this.formType.set(this.form.type);
    this.loadCatalogs();
    this.formVisible = true;
  }
  openEdit(r: Reward): void {
    this.form = {
      id: r.id, branchId: r.branchId ?? GLOBAL, name: r.name, description: r.description ?? '', type: r.type, pointsCost: r.pointsCost, value: r.value,
      productId: r.productId, rateId: r.rateId, serviceConceptId: r.serviceConceptId, roomTypeId: r.roomTypeId,
      tierIds: [...r.tierIds], validFrom: r.validFrom ?? '', validTo: r.validTo ?? '', available: r.available,
      usageLimitTotal: r.usageLimitTotal, usageLimitPerGuest: r.usageLimitPerGuest, restrictions: r.restrictions ?? '',
      compatibility: { ...r.compatibility }, status: r.status,
    };
    this.formType.set(r.type);
    this.loadCatalogs();
    this.formVisible = true;
  }
  onType(): void {
    this.formType.set(this.form.type);
    this.form.value = null;
    this.form.productId = null; this.form.rateId = null; this.form.serviceConceptId = null; this.form.roomTypeId = null;
  }
  onBranch(): void {
    this.form.productId = null; this.form.rateId = null; this.form.serviceConceptId = null; this.form.roomTypeId = null;
    this.loadCatalogs();
  }
  private loadCatalogs(): void {
    if (this.form.branchId === GLOBAL) { this.catalogs.set({ products: [], rates: [], services: [], roomTypes: [] }); return; }
    // `rewardBranchId` (no `branchId`: ese lo agrega el interceptor con la sucursal activa).
    this.http.get<ApiResponse<Catalogs>>(`${this.api}/rewards/catalogs`, { params: { rewardBranchId: this.form.branchId } }).subscribe({
      next: (r) => this.catalogs.set(r.data ?? { products: [], rates: [], services: [], roomTypes: [] }),
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudieron cargar los catálogos de la sucursal.'),
    });
  }
  save(): void {
    const f = this.form;
    const m = VALUE_META[f.type];
    if (!f.name.trim()) return this.warn('Escribe el nombre de la recompensa.');
    if (!f.pointsCost) return this.warn('Indica los puntos necesarios.');
    if (m.required && !f.value) return this.warn(`Indica: ${m.label.toLowerCase()}.`);
    if (f.validFrom && f.validTo && f.validTo < f.validFrom) return this.warn('La vigencia «hasta» no puede ser anterior a «desde».');
    const dto = {
      branchId: f.branchId === GLOBAL ? null : f.branchId, name: f.name.trim(), description: f.description.trim() || null, type: f.type,
      pointsCost: f.pointsCost, value: f.value ?? null, productId: f.productId || null, rateId: f.rateId || null,
      serviceConceptId: f.serviceConceptId || null, roomTypeId: f.roomTypeId || null, tierIds: f.tierIds,
      validFrom: f.validFrom || null, validTo: f.validTo || null, available: f.available,
      usageLimitTotal: f.usageLimitTotal ?? null, usageLimitPerGuest: f.usageLimitPerGuest ?? null,
      restrictions: f.restrictions.trim() || null, compatibility: f.compatibility, status: f.status,
    };
    this.busy.set(true);
    const req$ = f.id ? this.http.put<ApiResponse<Reward>>(`${this.api}/rewards/${f.id}`, dto) : this.http.post<ApiResponse<Reward>>(`${this.api}/rewards`, dto);
    req$.subscribe({
      next: (r) => {
        this.busy.set(false);
        this.formVisible = false;
        this.toast.add({ severity: 'success', summary: 'Guardada', detail: `Recompensa «${r.data?.name}» guardada.` });
        this.load(); this.loadOverview();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar la recompensa.'); },
    });
  }

  // ── Detalle / estado / eliminar ──
  openDetail(r: Reward): void { this.detail.set(r); this.detailVisible = true; }
  editFromDetail(): void { const d = this.detail(); if (!d) return; this.detailVisible = false; this.openEdit(d); }
  toggle(r: Reward): void {
    const status = r.status === 'active' ? 'inactive' : 'active';
    this.http.patch<ApiResponse<Reward>>(`${this.api}/rewards/${r.id}/status`, { status }).subscribe({
      next: () => { this.toast.add({ severity: 'success', summary: status === 'active' ? 'Activada' : 'Desactivada', detail: `«${r.name}» ${status === 'active' ? 'activada' : 'desactivada'}.` }); this.load(); this.loadOverview(); },
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo cambiar el estado.'),
    });
  }
  remove(r: Reward): void {
    this.confirm.confirm({
      header: 'Eliminar recompensa', message: `¿Eliminar «${r.name}»? Esta acción no se puede deshacer.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.http.delete<ApiResponse<{ deleted: boolean }>>(`${this.api}/rewards/${r.id}`).subscribe({
        next: () => { this.toast.add({ severity: 'success', summary: 'Eliminada', detail: `«${r.name}» eliminada.` }); this.load(); this.loadOverview(); },
        error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo eliminar.'),
      }),
    });
  }

  private warn(detail: string): void { this.toast.add({ severity: 'warn', summary: 'Revisa el formulario', detail }); }
  private fail(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback, life: 7000 });
  }
}
