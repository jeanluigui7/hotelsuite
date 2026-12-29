import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { MultiSelectModule } from 'primeng/multiselect';
import { TextareaModule } from 'primeng/textarea';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';

type Tab = 'general' | 'acumulacion' | 'canje' | 'caducidad' | 'admin' | 'historial';
type Op = 'RENTAL' | 'RENEWAL' | 'RESERVATION' | 'PRODUCT_SALE' | 'SERVICE';
interface General { programStatus: string; startAt: string | null; accrualEnabled: boolean; redemptionEnabled: boolean; levelsEnabled: boolean; tierDiscountsEnabled: boolean; showBadges: boolean }
interface Redemption { pointsPerSol: number | null; minPoints: number; maxPointsPerOperation: number | null; maxPercentOfAmount: number; combinableWithDiscounts: boolean; combinableWithPromotions: boolean }
interface Expiration { mode: 'NONE' | 'FROM_ACCRUAL' | 'INACTIVITY' | 'FIXED_DATE' | 'CALENDAR_YEAR_END'; validityMonths: number | null; inactivityMonths: number | null; fixedDate: string | null; warnDaysBefore: number }
interface Branch {
  accrual: {
    pointsPerSol: number | null; operations: Record<Op, boolean>; applyTierMultiplier: boolean; rounding: 'FLOOR' | 'ROUND' | 'CEIL';
    maxPointsPerOperation: number | null; maxPointsPerDay: number | null; baseAmount: 'NET_PAID' | 'LIST_PRICE';
    excludeDiscountedAmount: boolean; excludePromotionAmount: boolean; excludeRedeemedAmount: boolean;
    participatingRateIds: string[]; participatingProductIds: string[]; participatingServiceIds: string[];
  };
  redemption: { excludedRateIds: string[]; excludedProductIds: string[]; excludedServiceIds: string[] };
  benefits: { rewardsAvailable: boolean; promotionsAvailable: boolean };
}
interface Readiness { items: { key: string; label: string; ok: boolean }[]; ready: boolean; canStart: boolean; blockedReason: string }
interface MasterKey { configured: boolean; updatedAt: string | null; updatedByName: string | null; locked: boolean; lockedUntil: string | null; failedAttempts: number }
interface ConfigResponse { global: { general: General; redemption: Redemption; expiration: Expiration }; branchId: string | null; branch: Branch; readiness: Readiness; masterKey: MasterKey }
interface Opt { value: string; label: string }
interface Catalogs { products: Opt[]; rates: Opt[]; services: Opt[]; roomTypes: Opt[] }
interface GuestHit { id: string; firstName: string; lastName: string | null; documentType: string; documentNumber: string }
interface ResetPreview {
  scopeLabel: string; targetLabel: string; accounts: number; affectedAccounts: number; pointsToReset: { redeemable: number; category: number };
  byTier: { tierName: string; accounts: number; redeemable: number; category: number }[];
  sample: { guestId: string; name: string; document: string; tierName: string | null; redeemable: number; category: number }[];
  wouldCreate: string; keeps: string[];
}
interface AdjPreview {
  guest: { name: string; document: string; tierName: string | null }; target: 'REDEEMABLE' | 'CATEGORY'; points: number;
  current: { redeemable: number; category: number }; next: { redeemable: number; category: number }; valid: boolean; message: string | null; movement: string;
}
interface HistoryRow { id: string; createdAt: string; activity: string; reference: string | null; detail: string | null; userName: string; changes: { campo: string; antes: string; despues: string }[] }

const OPS: { v: Op; l: string }[] = [
  { v: 'RENTAL', l: 'Alquiler' }, { v: 'RENEWAL', l: 'Renovación' }, { v: 'RESERVATION', l: 'Reserva' },
  { v: 'PRODUCT_SALE', l: 'Venta de productos' }, { v: 'SERVICE', l: 'Servicios' },
];
const HISTORY_LABEL: Record<string, string> = {
  LOYALTY_CONFIG_UPDATE: 'Configuración', LOYALTY_LEVEL_RULES: 'Reglas de nivel', LOYALTY_MASTER_KEY_SET: 'Clave maestra',
  LOYALTY_MASTER_KEY_USE: 'Uso de clave', LOYALTY_MASTER_KEY_FAIL: 'Clave incorrecta',
};

/**
 * Configuración de fidelización (T7). Secciones por pestañas. Guardar NO conecta nada con la operación;
 * la administración avanzada (inicio, suspensión, reinicios, ajustes) es solo vista previa en esta fase.
 */
@Component({
  selector: 'app-fid-configuracion',
  standalone: true,
  imports: [FormsModule, RouterLink, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, MultiSelectModule, TextareaModule, ToggleSwitchModule],
  template: `
    <section class="cf">
      <header class="head">
        <div>
          <h1><i class="pi pi-cog"></i> Configuración de fidelización</h1>
          <p class="muted">Parámetros del Club RIZZOS. Guardarlos no conecta nada con check-in, Caja ni Folio: las reglas quedan listas para cuando se apruebe la puesta en marcha.</p>
        </div>
        @if (data(); as d) { <span class="pill" [class.ok]="d.global.general.programStatus === 'ACTIVE'"><i class="pi pi-flag"></i> Programa {{ statusText(d.global.general.programStatus) }}</span> }
      </header>

      <div class="tabs" role="tablist">
        @for (t of TABS; track t.id) {
          <button type="button" role="tab" [class.on]="tab() === t.id" [attr.aria-selected]="tab() === t.id" (click)="selectTab(t.id)"><i class="pi" [class]="t.icon"></i> {{ t.label }}</button>
        }
      </div>

      @if (!data()) { <div class="panel empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando configuración…</span></div> }
      @else {
        @switch (tab()) {
          @case ('general') {
            <div class="panel">
              <p class="note"><i class="pi pi-info-circle"></i> La activación de fidelización es independiente de WhatsApp, impresión y Landing Page. El inicio formal del programa se hace en «Administración avanzada».</p>
              <div class="sw">
                <div class="row"><div><strong>Acumulación de puntos</strong><small>Los clientes sumarán puntos en las operaciones participantes.</small></div><p-toggleswitch [(ngModel)]="gen.accrualEnabled" [disabled]="!canEdit" /></div>
                <div class="row"><div><strong>Canje de puntos</strong><small>Los clientes podrán usar sus puntos en recompensas.</small></div><p-toggleswitch [(ngModel)]="gen.redemptionEnabled" [disabled]="!canEdit" /></div>
                <div class="row"><div><strong>Niveles del Club</strong><small>Asignar nivel por puntos de categoría. Las reglas están en <a routerLink="/fidelizacion/niveles" class="lnk">Niveles</a>.</small></div><p-toggleswitch [(ngModel)]="gen.levelsEnabled" [disabled]="!canEdit" /></div>
                <div class="row"><div><strong>Descuentos por nivel</strong><small>Aplicar el descuento configurado en cada nivel.</small></div><p-toggleswitch [(ngModel)]="gen.tierDiscountsEnabled" [disabled]="!canEdit" /></div>
                <div class="row"><div><strong>Insignias de nivel</strong><small>Mostrar el nivel del cliente en recepción, ficha y comprobantes.</small></div><p-toggleswitch [(ngModel)]="gen.showBadges" [disabled]="!canEdit" /></div>
              </div>
              <div class="grid">
                <div class="f"><label for="cf-start">Fecha y hora de inicio prevista</label><input id="cf-start" pInputText type="datetime-local" [(ngModel)]="startLocal" [disabled]="!canEdit" /><small class="muted">Referencia para el inicio formal; no activa nada por sí sola.</small></div>
              </div>
              @if (canEdit) { <div class="actions"><p-button label="Guardar general" icon="pi pi-check" [loading]="busy()" (onClick)="saveGeneral()" /></div> }
            </div>
            <div class="panel">
              <h3><i class="pi pi-link"></i> Integraciones preparadas <span class="st">Apagadas</span></h3>
              <p class="muted sm">Cada módulo conserva su propio configurador. Están listas para conectarse, pero no envían, imprimen ni publican nada de fidelización.</p>
              <ul class="integ">
                <li><i class="pi pi-whatsapp"></i><div><a routerLink="/whatsapp/mensajes" class="lnk">WhatsApp › Configuración de Mensajes</a><small>Categoría «Fidelización» con 8 eventos y variables de puntos, saldo, nivel, equivalencia y vencimiento. Sin envíos ni pruebas.</small></div></li>
                <li><i class="pi pi-receipt"></i><div><a routerLink="/settings/tickets" class="lnk">Configuración › Tickets › Comandas</a><small>Bloque opcional «Fidelización» por plantilla (nivel, saldos, puntos y equivalencia). Solo vista previa; no cambia la impresión.</small></div></li>
                <li><i class="pi pi-globe"></i><div><a routerLink="/web/diseno" class="lnk">Web y Reservas Online › Diseño y contenido</a><small>Secciones del Club RIZZOS (programa, niveles, promociones, recompensas y consulta de puntos). Sin publicar.</small></div></li>
              </ul>
            </div>
          }

          @case ('acumulacion') {
            <div class="panel">
              <div class="brow"><label>Sucursal</label><p-select [options]="branchOpts()" optionLabel="label" optionValue="value" [(ngModel)]="branchId" (onChange)="loadBranch()" appendTo="body" /><span class="muted sm">La acumulación es por sucursal; el saldo del cliente es global.</span></div>
              <p class="note warn"><i class="pi pi-exclamation-circle"></i> Reglas preparadas sin conexión con las operaciones. La definición final del importe elegible y del momento exacto en que se generan los puntos se aprobará después.</p>
              <h4>Regla base</h4>
              <div class="grid">
                <div class="f"><label for="ac-pps">Puntos por cada S/ 1 elegible</label><p-inputNumber locale="en-US" inputId="ac-pps" [(ngModel)]="br.accrual.pointsPerSol" [min]="0" [max]="1000" [maxFractionDigits]="2" placeholder="Pendiente de aprobación" [disabled]="!canEdit" styleClass="w" /></div>
                <div class="f"><label>Redondeo</label><p-select [options]="roundingOpts" optionLabel="label" optionValue="value" [(ngModel)]="br.accrual.rounding" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f"><label>Base de cálculo</label><p-select [options]="baseOpts" optionLabel="label" optionValue="value" [(ngModel)]="br.accrual.baseAmount" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f chk"><label><input type="checkbox" [(ngModel)]="br.accrual.applyTierMultiplier" [disabled]="!canEdit" /> Aplicar el multiplicador del nivel</label></div>
                <div class="f"><label for="ac-mo">Tope de puntos por operación</label><p-inputNumber locale="en-US" inputId="ac-mo" [(ngModel)]="br.accrual.maxPointsPerOperation" [min]="1" placeholder="Sin tope" [disabled]="!canEdit" styleClass="w" /></div>
                <div class="f"><label for="ac-md">Tope de puntos por día</label><p-inputNumber locale="en-US" inputId="ac-md" [(ngModel)]="br.accrual.maxPointsPerDay" [min]="1" placeholder="Sin tope" [disabled]="!canEdit" styleClass="w" /></div>
              </div>
              <p class="example"><i class="pi pi-calculator"></i> Ejemplo: un importe elegible de
                <p-inputNumber locale="en-US" [(ngModel)]="exampleAmount" [min]="0" [maxFractionDigits]="2" prefix="S/ " styleClass="ex" />
                <span>{{ accrualExample() }}</span></p>
              <h4>Operaciones participantes</h4>
              <div class="checks">@for (o of OPS; track o.v) { <label><input type="checkbox" [(ngModel)]="br.accrual.operations[o.v]" [disabled]="!canEdit" /> {{ o.l }}</label> }</div>
              <h4>Tarifas, productos y servicios participantes <small class="muted">(vacío = todos)</small></h4>
              <div class="grid">
                <div class="f s2"><label>Tarifas</label><p-multiSelect [options]="catalogs().rates" optionLabel="label" optionValue="value" [(ngModel)]="br.accrual.participatingRateIds" [filter]="true" placeholder="Todas las tarifas" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f s2"><label>Productos</label><p-multiSelect [options]="catalogs().products" optionLabel="label" optionValue="value" [(ngModel)]="br.accrual.participatingProductIds" [filter]="true" placeholder="Todos los productos" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f s2"><label>Servicios</label><p-multiSelect [options]="catalogs().services" optionLabel="label" optionValue="value" [(ngModel)]="br.accrual.participatingServiceIds" [filter]="true" placeholder="Todos los servicios" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
              </div>
              <h4>Tratamiento de descuentos, promociones y canjes</h4>
              <div class="checks col">
                <label><input type="checkbox" [(ngModel)]="br.accrual.excludeDiscountedAmount" [disabled]="!canEdit" /> No sumar puntos por el importe descontado</label>
                <label><input type="checkbox" [(ngModel)]="br.accrual.excludePromotionAmount" [disabled]="!canEdit" /> No sumar puntos por el importe cubierto por promociones</label>
                <label><input type="checkbox" [(ngModel)]="br.accrual.excludeRedeemedAmount" [disabled]="!canEdit" /> No sumar puntos por el importe pagado con puntos</label>
              </div>
              <h4>Beneficios disponibles en esta sucursal</h4>
              <div class="checks">
                <label><input type="checkbox" [(ngModel)]="br.benefits.rewardsAvailable" [disabled]="!canEdit" /> Recompensas</label>
                <label><input type="checkbox" [(ngModel)]="br.benefits.promotionsAvailable" [disabled]="!canEdit" /> Promociones</label>
              </div>
              @if (canEdit) { <div class="actions"><p-button label="Guardar acumulación de la sucursal" icon="pi pi-check" [loading]="busy()" (onClick)="saveBranch('Acumulación')" /></div> }
            </div>
          }

          @case ('canje') {
            <div class="panel">
              <p class="note"><i class="pi pi-info-circle"></i> Todavía no se define el canje como método de pago, descuento u otra clasificación en Caja.</p>
              <h4>Reglas generales (todas las sucursales)</h4>
              <div class="grid">
                <div class="f"><label for="cj-eq">Puntos equivalentes a S/ 1</label><p-inputNumber locale="en-US" inputId="cj-eq" [(ngModel)]="red.pointsPerSol" [min]="1" placeholder="Pendiente de aprobación" [disabled]="!canEdit" styleClass="w" /></div>
                <div class="f"><label for="cj-min">Mínimo de puntos para canjear</label><p-inputNumber locale="en-US" inputId="cj-min" [(ngModel)]="red.minPoints" [min]="0" [disabled]="!canEdit" styleClass="w" /></div>
                <div class="f"><label for="cj-max">Máximo de puntos por operación</label><p-inputNumber locale="en-US" inputId="cj-max" [(ngModel)]="red.maxPointsPerOperation" [min]="1" placeholder="Sin máximo" [disabled]="!canEdit" styleClass="w" /></div>
                <div class="f"><label for="cj-pct">% máximo del importe con puntos</label><p-inputNumber locale="en-US" inputId="cj-pct" [(ngModel)]="red.maxPercentOfAmount" [min]="0" [max]="100" suffix=" %" [disabled]="!canEdit" styleClass="w" /></div>
              </div>
              <div class="checks">
                <span class="lbl">El canje se combina con</span>
                <label><input type="checkbox" [(ngModel)]="red.combinableWithDiscounts" [disabled]="!canEdit" /> Descuentos</label>
                <label><input type="checkbox" [(ngModel)]="red.combinableWithPromotions" [disabled]="!canEdit" /> Promociones</label>
              </div>
              <p class="example"><i class="pi pi-calculator"></i> <span>{{ redemptionExample() }}</span></p>
              <h4>Restricciones por sucursal</h4>
              <div class="brow"><label>Sucursal</label><p-select [options]="branchOpts()" optionLabel="label" optionValue="value" [(ngModel)]="branchId" (onChange)="loadBranch()" appendTo="body" /><span class="muted sm">Donde NO se podrán usar puntos.</span></div>
              <div class="grid">
                <div class="f s2"><label>Tarifas sin canje</label><p-multiSelect [options]="catalogs().rates" optionLabel="label" optionValue="value" [(ngModel)]="br.redemption.excludedRateIds" [filter]="true" placeholder="Ninguna" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f s2"><label>Productos sin canje</label><p-multiSelect [options]="catalogs().products" optionLabel="label" optionValue="value" [(ngModel)]="br.redemption.excludedProductIds" [filter]="true" placeholder="Ninguno" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                <div class="f s2"><label>Servicios sin canje</label><p-multiSelect [options]="catalogs().services" optionLabel="label" optionValue="value" [(ngModel)]="br.redemption.excludedServiceIds" [filter]="true" placeholder="Ninguno" display="chip" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
              </div>
              @if (canEdit) { <div class="actions"><p-button label="Guardar canje" icon="pi pi-check" [loading]="busy()" (onClick)="saveRedemption()" /></div> }
            </div>
          }

          @case ('caducidad') {
            <div class="panel">
              <div class="grid">
                <div class="f s2"><label>Tipo de caducidad</label><p-select [options]="expOpts" optionLabel="label" optionValue="value" [(ngModel)]="exp.mode" [disabled]="!canEdit" appendTo="body" styleClass="w" /></div>
                @if (exp.mode === 'FROM_ACCRUAL') { <div class="f"><label for="ex-v">Vigencia (meses) *</label><p-inputNumber locale="en-US" inputId="ex-v" [(ngModel)]="exp.validityMonths" [min]="1" [max]="120" [disabled]="!canEdit" styleClass="w" /></div> }
                @if (exp.mode === 'INACTIVITY') { <div class="f"><label for="ex-i">Meses sin actividad *</label><p-inputNumber locale="en-US" inputId="ex-i" [(ngModel)]="exp.inactivityMonths" [min]="1" [max]="120" [disabled]="!canEdit" styleClass="w" /></div> }
                @if (exp.mode === 'FIXED_DATE') { <div class="f"><label for="ex-d">Fecha de vencimiento *</label><input id="ex-d" pInputText type="date" [(ngModel)]="exp.fixedDate" [disabled]="!canEdit" /></div> }
                <div class="f"><label for="ex-w">Avisar con anticipación (días)</label><p-inputNumber locale="en-US" inputId="ex-w" [(ngModel)]="exp.warnDaysBefore" [min]="0" [max]="365" [disabled]="!canEdit" styleClass="w" /></div>
              </div>
              <p class="example"><i class="pi pi-calendar"></i> <span>{{ expirationText() }}</span></p>
              <ul class="facts">
                <li>Cada acumulación forma un lote con su fecha de generación; al usar o vencer puntos se consumen primero los de vencimiento más próximo.</li>
                <li>Los vencimientos quedan en el historial como movimientos «Vencimiento»; nunca se borran.</li>
                <li>Los puntos próximos a vencer se avisarán con la anticipación indicada (el envío por WhatsApp se conecta aparte).</li>
                <li>No se ejecutan procesos automáticos de vencimiento sobre los clientes actuales.</li>
              </ul>
              @if (canEdit) { <div class="actions"><p-button label="Guardar caducidad" icon="pi pi-check" [loading]="busy()" (onClick)="saveExpiration()" /></div> }
            </div>
          }

          @case ('admin') {
            <div class="acards">
              <div class="panel">
                <h3><i class="pi pi-key"></i> Clave maestra</h3>
                @if (data()!.masterKey; as k) {
                  <p>@if (k.configured) { <span class="st ok">Configurada</span> el {{ k.updatedAt | date: 'dd/MM/yyyy HH:mm' }} por {{ k.updatedByName }} } @else { <span class="st">No configurada</span> }
                    @if (k.locked) { <span class="st bad">Bloqueada hasta las {{ k.lockedUntil | date: 'HH:mm' }}</span> }</p>
                }
                <p class="muted sm">Distinta de la contraseña de acceso. Solo el Super Admin la usa; se guarda cifrada y cada uso queda en el historial. Se bloquea 15 minutos tras 5 intentos fallidos.</p>
                @if (isSuperAdmin) {
                  <div class="actions left">
                    <p-button [label]="data()!.masterKey.configured ? 'Cambiar clave' : 'Configurar clave'" icon="pi pi-key" (onClick)="openKey()" />
                    @if (data()!.masterKey.configured) { <p-button label="Probar clave" icon="pi pi-check-circle" severity="secondary" [outlined]="true" (onClick)="openVerify()" /> }
                  </div>
                } @else { <p class="muted sm">Solo el Super Admin puede configurarla.</p> }
              </div>

              <div class="panel">
                <h3><i class="pi pi-flag"></i> Inicio formal y suspensión</h3>
                <p>Estado actual: <strong>{{ statusText(data()!.global.general.programStatus) }}</strong></p>
                <ul class="check">
                  @for (i of data()!.readiness.items; track i.key) { <li [class.ok]="i.ok"><i class="pi" [class.pi-check-circle]="i.ok" [class.pi-circle]="!i.ok"></i> {{ i.label }}</li> }
                </ul>
                <p class="note warn"><i class="pi pi-lock"></i> {{ data()!.readiness.blockedReason }}</p>
                <div class="actions left">
                  <p-button label="Iniciar programa" icon="pi pi-play" severity="secondary" [outlined]="true" [disabled]="true" />
                  <p-button label="Suspender programa" icon="pi pi-pause" severity="secondary" [outlined]="true" [disabled]="true" />
                </div>
              </div>
            </div>

            <div class="panel">
              <h3><i class="pi pi-refresh"></i> Reinicio de puntos <span class="st">Solo vista previa</span></h3>
              <p class="muted sm">Antes de cualquier reinicio se muestra a quién afecta y cuántos puntos. Nunca se borra el historial de movimientos, clientes, estadías ni gastos acumulados; cada reinicio generaría un movimiento auditable.</p>
              <div class="grid">
                <div class="f"><label>Alcance</label><p-select [options]="resetScopeOpts" optionLabel="label" optionValue="value" [(ngModel)]="rs.scope" (onChange)="resetResult.set(null)" appendTo="body" styleClass="w" /></div>
                @if (rs.scope === 'TIER') { <div class="f"><label>Nivel</label><p-select [options]="levelOpts()" optionLabel="label" optionValue="value" [(ngModel)]="rs.tierId" placeholder="Elegir nivel" appendTo="body" styleClass="w" /></div> }
                @if (rs.scope === 'GUEST') {
                  <div class="f s2"><label for="rs-q">Cliente</label>
                    <div class="pair"><input id="rs-q" pInputText [(ngModel)]="rsQuery" (keyup.enter)="searchGuests(rsQuery, 'rs')" placeholder="Nombre o documento" /><p-button icon="pi pi-search" severity="secondary" [outlined]="true" ariaLabel="Buscar cliente" (onClick)="searchGuests(rsQuery, 'rs')" /></div>
                    @if (rsHits().length) { <p-select [options]="rsHits()" optionLabel="label" optionValue="value" [(ngModel)]="rs.guestId" placeholder="Elegir cliente" appendTo="body" styleClass="w" /> }
                  </div>
                }
                <div class="f"><label>Puntos a reiniciar</label><p-select [options]="targetOpts" optionLabel="label" optionValue="value" [(ngModel)]="rs.target" appendTo="body" styleClass="w" /></div>
              </div>
              <div class="actions left"><p-button label="Ver resumen" icon="pi pi-eye" severity="secondary" [outlined]="true" [loading]="previewBusy()" (onClick)="previewReset()" /></div>
              @if (resetResult(); as r) {
                <div class="prev">
                  <div class="pcards">
                    <div><span>Alcance</span><strong>{{ r.scopeLabel }}</strong></div>
                    <div><span>Clientes del alcance</span><strong>{{ r.accounts | number }}</strong></div>
                    <div><span>Con puntos que se reiniciarían</span><strong>{{ r.affectedAccounts | number }}</strong></div>
                    <div><span>Puntos canjeables a 0</span><strong>{{ r.pointsToReset.redeemable | number }}</strong></div>
                    <div><span>Puntos de categoría a 0</span><strong>{{ r.pointsToReset.category | number }}</strong></div>
                  </div>
                  @if (r.byTier.length) {
                    <table class="tbl mini"><thead><tr><th>Nivel</th><th class="r">Clientes</th><th class="r">Canjeables</th><th class="r">Categoría</th></tr></thead>
                      <tbody>@for (t of r.byTier; track t.tierName) { <tr><td>{{ t.tierName }}</td><td class="r">{{ t.accounts | number }}</td><td class="r">{{ t.redeemable | number }}</td><td class="r">{{ t.category | number }}</td></tr> }</tbody></table>
                  }
                  @if (r.sample.length) {
                    <p class="lbl">Clientes con más puntos afectados</p>
                    <table class="tbl mini"><thead><tr><th>Cliente</th><th>Nivel</th><th class="r">Canjeables</th><th class="r">Categoría</th></tr></thead>
                      <tbody>@for (s of r.sample; track s.guestId) { <tr><td>{{ s.name }} <span class="muted sm">{{ s.document }}</span></td><td>{{ s.tierName || '—' }}</td><td class="r">{{ s.redeemable | number }}</td><td class="r">{{ s.category | number }}</td></tr> }</tbody></table>
                  }
                  <p class="sm">Generaría {{ r.wouldCreate }}. Se conserva: {{ r.keeps.join(', ').toLowerCase() }}.</p>
                  <div class="grid">
                    <div class="f s2"><label>Motivo (obligatorio)</label><textarea pTextarea rows="2" [disabled]="true" placeholder="Se pedirá al habilitar la ejecución"></textarea></div>
                    <div class="f"><label>Confirmación</label><input pInputText [disabled]="true" placeholder="Escribir REINICIAR" /></div>
                    <div class="f"><label>Clave maestra</label><input pInputText type="password" [disabled]="true" placeholder="••••••••" /></div>
                  </div>
                  <p class="note warn"><i class="pi pi-lock"></i> La ejecución de reinicios está deshabilitada en esta fase.</p>
                </div>
              }
            </div>

            <div class="panel">
              <h3><i class="pi pi-sliders-h"></i> Ajuste manual autorizado <span class="st">Solo vista previa</span></h3>
              <div class="grid">
                <div class="f s2"><label for="aj-q">Cliente</label>
                  <div class="pair"><input id="aj-q" pInputText [(ngModel)]="ajQuery" (keyup.enter)="searchGuests(ajQuery, 'aj')" placeholder="Nombre o documento" /><p-button icon="pi pi-search" severity="secondary" [outlined]="true" ariaLabel="Buscar cliente" (onClick)="searchGuests(ajQuery, 'aj')" /></div>
                  @if (ajHits().length) { <p-select [options]="ajHits()" optionLabel="label" optionValue="value" [(ngModel)]="aj.guestId" placeholder="Elegir cliente" appendTo="body" styleClass="w" /> }
                </div>
                <div class="f"><label for="aj-p">Puntos (+ suma, − resta)</label><p-inputNumber locale="en-US" inputId="aj-p" [(ngModel)]="aj.points" styleClass="w" /></div>
                <div class="f"><label>Tipo de puntos</label><p-select [options]="adjTargetOpts" optionLabel="label" optionValue="value" [(ngModel)]="aj.target" appendTo="body" styleClass="w" /></div>
              </div>
              <div class="actions left"><p-button label="Ver resultado" icon="pi pi-eye" severity="secondary" [outlined]="true" [loading]="previewBusy()" (onClick)="previewAdjustment()" /></div>
              @if (adjResult(); as a) {
                <div class="prev">
                  <p><strong>{{ a.guest.name }}</strong> <span class="muted sm">{{ a.guest.document }}{{ a.guest.tierName ? ' · ' + a.guest.tierName : '' }}</span></p>
                  <div class="pcards">
                    <div><span>Canjeables</span><strong>{{ a.current.redeemable | number }} → {{ a.next.redeemable | number }}</strong></div>
                    <div><span>Categoría</span><strong>{{ a.current.category | number }} → {{ a.next.category | number }}</strong></div>
                  </div>
                  @if (a.message) { <p class="note bad"><i class="pi pi-times-circle"></i> {{ a.message }}</p> }
                  <p class="sm">{{ a.movement }}.</p>
                  <p class="note warn"><i class="pi pi-lock"></i> Los ajustes manuales se habilitan con la puesta en marcha; en esta fase no se generan puntos.</p>
                </div>
              }
            </div>
          }

          @case ('historial') {
            <div class="panel">
              <p class="muted sm">Cambios de configuración, reglas de nivel y usos de la clave maestra: quién, cuándo y qué valores cambiaron.</p>
              <div class="tscroll">
                <table class="tbl">
                  <thead><tr><th>Fecha</th><th>Usuario</th><th>Tipo</th><th>Sección</th><th>Cambios</th></tr></thead>
                  <tbody>
                    @for (h of history(); track h.id) {
                      <tr>
                        <td class="nw">{{ h.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                        <td class="nw">{{ h.userName }}</td>
                        <td class="nw"><span class="st" [class.bad]="h.activity === 'LOYALTY_MASTER_KEY_FAIL'">{{ HISTORY_LABEL[h.activity] || h.activity }}</span></td>
                        <td>{{ h.reference || '—' }}</td>
                        <td class="sm">
                          @for (c of h.changes; track c.campo) { <span class="chg"><strong>{{ c.campo }}:</strong> {{ c.antes }} → {{ c.despues }}</span> }
                          @if (!h.changes.length) { {{ h.detail }} }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
                @if (!histLoading() && history().length === 0) { <div class="empty"><i class="pi pi-history"></i><strong>Sin cambios registrados</strong><span>Cada vez que se guarde la configuración quedará aquí con sus valores anteriores y nuevos.</span></div> }
                @if (histLoading()) { <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando…</span></div> }
              </div>
              @if (histTotal() > history().length) { <div class="actions left"><p-button label="Cargar más" severity="secondary" [outlined]="true" (onClick)="loadHistory(true)" /></div> }
            </div>
          }
        }
      }
    </section>

    <!-- Configurar / cambiar clave maestra -->
    <p-dialog [(visible)]="keyVisible" [modal]="true" [style]="{ width: '28rem', maxWidth: '96vw' }" [header]="data()?.masterKey?.configured ? 'Cambiar clave maestra' : 'Configurar clave maestra'" [draggable]="false">
      <div class="col">
        <div class="f"><label for="mk-pw">Tu contraseña de acceso</label><input id="mk-pw" pInputText type="password" autocomplete="current-password" [(ngModel)]="keyForm.accountPassword" /></div>
        <div class="f"><label for="mk-n">Nueva clave maestra</label><input id="mk-n" pInputText type="password" autocomplete="new-password" [(ngModel)]="keyForm.newKey" /><small class="muted">Mínimo 8 caracteres, con letras y números. Distinta de tu contraseña.</small></div>
        <div class="f"><label for="mk-c">Confirmar clave maestra</label><input id="mk-c" pInputText type="password" autocomplete="new-password" [(ngModel)]="keyForm.confirmKey" /></div>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="keyVisible = false" />
        <p-button label="Guardar clave" icon="pi pi-key" [loading]="busy()" (onClick)="saveKey()" />
      </ng-template>
    </p-dialog>

    <!-- Probar clave maestra -->
    <p-dialog [(visible)]="verifyVisible" [modal]="true" [style]="{ width: '24rem', maxWidth: '96vw' }" header="Probar clave maestra" [draggable]="false">
      <div class="f"><label for="mk-v">Clave maestra</label><input id="mk-v" pInputText type="password" autocomplete="off" [(ngModel)]="verifyKey" (keyup.enter)="verify()" /></div>
      <p class="muted sm">La prueba queda registrada en el historial.</p>
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="verifyVisible = false" />
        <p-button label="Probar" icon="pi pi-check" [loading]="busy()" (onClick)="verify()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [`
    .cf { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .head h1 { margin: 0; font-size: 1.5rem; display: flex; gap: 0.5rem; align-items: center; } .head p { margin: 0.3rem 0 0; max-width: 60rem; }
    .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.8rem; } .nw { white-space: nowrap; } .r { text-align: right; }
    .pill { font-size: 0.78rem; font-weight: 700; padding: 0.3rem 0.7rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); display: inline-flex; gap: 0.35rem; align-items: center; }
    .pill.ok { background: rgba(16,185,129,0.15); color: #10b981; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1rem 1.1rem; display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .panel h3 { margin: 0; font-size: 1rem; display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; } .panel p { margin: 0; }
    h4 { margin: 0.4rem 0 0; font-size: 0.9rem; }
    .note { margin: 0; padding: 0.55rem 0.75rem; border-radius: 10px; font-size: 0.84rem; display: flex; gap: 0.5rem; align-items: flex-start; background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.3); }
    .note.warn { background: rgba(245,158,11,0.1); border-color: rgba(245,158,11,0.35); } .note.bad { background: rgba(239,68,68,0.1); border-color: rgba(239,68,68,0.35); }
    .sw { display: flex; flex-direction: column; }
    .sw .row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.65rem 0; border-bottom: 1px solid rgba(148,163,184,0.12); }
    .sw .row strong { display: block; font-size: 0.92rem; } .sw .row small { color: var(--p-text-muted-color, #94a3b8); font-size: 0.8rem; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; align-items: end; }
    .s2 { grid-column: span 2; }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .f label, .lbl { font-size: 0.8rem; font-weight: 600; } .f small { font-size: 0.72rem; }
    .f.chk { justify-content: center; } .chk label, .checks label { font-weight: 500; display: flex; gap: 0.4rem; align-items: center; cursor: pointer; font-size: 0.86rem; }
    .checks { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; } .checks.col { flex-direction: column; align-items: flex-start; gap: 0.45rem; }
    :host ::ng-deep .w { width: 100%; }
    :host ::ng-deep p-inputnumber { display: block; width: 100%; min-width: 0; }
    :host ::ng-deep p-inputnumber .p-inputnumber-input { width: 100%; min-width: 0; }
    :host ::ng-deep .example p-inputnumber { display: inline-block; width: 8rem; }
    .brow { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; } .brow label { font-size: 0.85rem; font-weight: 600; }
    .example { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; font-size: 0.88rem; padding: 0.55rem 0.75rem; border-radius: 10px; background: rgba(16,185,129,0.08); border: 1px solid rgba(16,185,129,0.25); }
    .facts { margin: 0; padding-left: 1.1rem; font-size: 0.84rem; display: flex; flex-direction: column; gap: 0.25rem; color: var(--p-text-muted-color, #94a3b8); }
    .actions { display: flex; justify-content: flex-end; gap: 0.5rem; flex-wrap: wrap; } .actions.left { justify-content: flex-start; }
    .acards { display: grid; grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr)); gap: 1rem; }
    .st { font-size: 0.72rem; font-weight: 700; padding: 0.12rem 0.5rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); white-space: nowrap; }
    .st.ok { background: rgba(16,185,129,0.15); color: #10b981; } .st.bad { background: rgba(239,68,68,0.15); color: #f87171; }
    .check { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; font-size: 0.86rem; }
    .check li { display: flex; gap: 0.45rem; align-items: center; color: var(--p-text-muted-color, #94a3b8); } .check li.ok { color: inherit; } .check li.ok i { color: #10b981; }
    .pair { display: flex; gap: 0.4rem; } .pair input { flex: 1; min-width: 0; }
    .prev { display: flex; flex-direction: column; gap: 0.6rem; padding-top: 0.6rem; border-top: 1px dashed var(--p-content-border-color, #334155); }
    .pcards { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.6rem; }
    .pcards div { padding: 0.55rem 0.7rem; border-radius: 10px; background: rgba(148,163,184,0.08); display: flex; flex-direction: column; gap: 0.15rem; }
    .pcards span { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); } .pcards strong { font-size: 1rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .tscroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: 0.84rem; font-variant-numeric: tabular-nums; }
    .tbl th { text-align: left; font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); padding: 0.45rem 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); white-space: nowrap; }
    .tbl th.r { text-align: right; } .tbl td { padding: 0.45rem 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: top; }
    .chg { display: block; }
    .integ { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
    .integ li { display: flex; gap: 0.6rem; align-items: flex-start; }
    .integ li > .pi { font-size: 1.05rem; margin-top: 0.15rem; color: var(--p-text-muted-color, #94a3b8); }
    .integ small { display: block; font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); }
    .lnk { color: var(--p-primary-color, #10b981); font-weight: 600; }
    .col { display: flex; flex-direction: column; gap: 0.75rem; }
    .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.4rem; padding: 2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
    .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 34rem; font-size: 0.85rem; }
    @media (max-width: 760px) { .grid { grid-template-columns: 1fr 1fr; } .s2 { grid-column: span 2; } }
  `],
})
export class ConfiguracionComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MessageService);
  private readonly api = `${environment.apiUrl}/loyalty`;
  readonly OPS = OPS;
  readonly HISTORY_LABEL = HISTORY_LABEL;
  readonly TABS: { id: Tab; label: string; icon: string }[] = [
    { id: 'general', label: 'General', icon: 'pi-sliders-v' }, { id: 'acumulacion', label: 'Acumulación', icon: 'pi-plus-circle' },
    { id: 'canje', label: 'Canje', icon: 'pi-gift' }, { id: 'caducidad', label: 'Caducidad', icon: 'pi-calendar-times' },
    { id: 'admin', label: 'Administración avanzada', icon: 'pi-shield' }, { id: 'historial', label: 'Historial de cambios', icon: 'pi-history' },
  ];

  readonly tab = signal<Tab>('general');
  readonly data = signal<ConfigResponse | null>(null);
  readonly busy = signal(false);
  readonly previewBusy = signal(false);
  readonly catalogs = signal<Catalogs>({ products: [], rates: [], services: [], roomTypes: [] });
  readonly levelOpts = signal<Opt[]>([]);
  readonly rsHits = signal<Opt[]>([]);
  readonly ajHits = signal<Opt[]>([]);
  readonly resetResult = signal<ResetPreview | null>(null);
  readonly adjResult = signal<AdjPreview | null>(null);
  readonly history = signal<HistoryRow[]>([]);
  readonly histTotal = signal(0);
  readonly histLoading = signal(false);

  readonly canEdit = this.auth.can('loyalty', 'edit');
  readonly isSuperAdmin = !!this.auth.user()?.isSuperAdmin;
  readonly branchOpts = computed<Opt[]>(() => this.auth.branches().map((b) => ({ value: b.id, label: b.name })));
  readonly roundingOpts: Opt[] = [{ value: 'FLOOR', label: 'Hacia abajo' }, { value: 'ROUND', label: 'Al más cercano' }, { value: 'CEIL', label: 'Hacia arriba' }];
  readonly baseOpts: Opt[] = [{ value: 'NET_PAID', label: 'Importe pagado neto' }, { value: 'LIST_PRICE', label: 'Precio de lista' }];
  readonly expOpts: Opt[] = [
    { value: 'NONE', label: 'Sin vencimiento' }, { value: 'FROM_ACCRUAL', label: 'Desde la fecha de acumulación' }, { value: 'INACTIVITY', label: 'Por inactividad del cliente' },
    { value: 'FIXED_DATE', label: 'En una fecha determinada' }, { value: 'CALENDAR_YEAR_END', label: 'Al finalizar el año calendario' },
  ];
  readonly resetScopeOpts: Opt[] = [{ value: 'ALL', label: 'Todos los clientes' }, { value: 'GUEST', label: 'Un cliente' }, { value: 'TIER', label: 'Un nivel' }];
  readonly targetOpts: Opt[] = [{ value: 'REDEEMABLE', label: 'Puntos canjeables' }, { value: 'CATEGORY', label: 'Puntos de categoría' }, { value: 'BOTH', label: 'Ambos' }];
  readonly adjTargetOpts: Opt[] = [{ value: 'REDEEMABLE', label: 'Canjeables' }, { value: 'CATEGORY', label: 'De categoría' }];

  gen: General = { programStatus: 'NOT_STARTED', startAt: null, accrualEnabled: false, redemptionEnabled: false, levelsEnabled: false, tierDiscountsEnabled: false, showBadges: false };
  red: Redemption = { pointsPerSol: null, minPoints: 0, maxPointsPerOperation: null, maxPercentOfAmount: 100, combinableWithDiscounts: false, combinableWithPromotions: false };
  exp: Expiration = { mode: 'NONE', validityMonths: null, inactivityMonths: null, fixedDate: null, warnDaysBefore: 30 };
  br: Branch = this.emptyBranch();
  startLocal = '';
  branchId = '';
  exampleAmount: number | null = 150;
  rs: { scope: 'ALL' | 'GUEST' | 'TIER'; guestId: string | null; tierId: string | null; target: 'REDEEMABLE' | 'CATEGORY' | 'BOTH' } = { scope: 'ALL', guestId: null, tierId: null, target: 'BOTH' };
  rsQuery = '';
  aj: { guestId: string | null; points: number | null; target: 'REDEEMABLE' | 'CATEGORY' } = { guestId: null, points: null, target: 'REDEEMABLE' };
  ajQuery = '';
  keyVisible = false;
  verifyVisible = false;
  keyForm = { accountPassword: '', newKey: '', confirmKey: '' };
  verifyKey = '';
  private historyLoaded = false;

  ngOnInit(): void {
    this.branchId = this.auth.activeBranchId() ?? '';
    this.load();
    this.http.get<ApiResponse<{ id: string; name: string; status: string }[]>>(`${this.api}/levels/options`).subscribe({
      next: (r) => this.levelOpts.set((r.data ?? []).map((l) => ({ value: l.id, label: l.name + (l.status === 'active' ? '' : ' (inactivo)') }))),
      error: () => {},
    });
  }

  private emptyBranch(): Branch {
    return {
      accrual: {
        pointsPerSol: null, operations: { RENTAL: false, RENEWAL: false, RESERVATION: false, PRODUCT_SALE: false, SERVICE: false }, applyTierMultiplier: true,
        rounding: 'FLOOR', maxPointsPerOperation: null, maxPointsPerDay: null, baseAmount: 'NET_PAID', excludeDiscountedAmount: false,
        excludePromotionAmount: false, excludeRedeemedAmount: false, participatingRateIds: [], participatingProductIds: [], participatingServiceIds: [],
      },
      redemption: { excludedRateIds: [], excludedProductIds: [], excludedServiceIds: [] },
      benefits: { rewardsAvailable: false, promotionsAvailable: false },
    };
  }
  private clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

  /** Carga la configuración (global + sucursal elegida). `configBranchId`: el interceptor ya agrega `branchId`. */
  load(): void {
    const params: Record<string, string> = this.branchId ? { configBranchId: this.branchId } : {};
    this.http.get<ApiResponse<ConfigResponse>>(`${this.api}/admin/config`, { params }).subscribe({
      next: (r) => {
        const d = r.data as ConfigResponse;
        this.data.set(d);
        this.gen = this.clone(d.global.general);
        this.red = this.clone(d.global.redemption);
        this.exp = this.clone(d.global.expiration);
        this.br = this.clone(d.branch);
        this.startLocal = d.global.general.startAt ? this.toLocal(d.global.general.startAt) : '';
        if (d.branchId) { this.branchId = d.branchId; this.loadCatalogs(); }
      },
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo cargar la configuración.'),
    });
  }
  loadBranch(): void { this.load(); }
  private loadCatalogs(): void {
    this.http.get<ApiResponse<Catalogs>>(`${this.api}/rewards/catalogs`, { params: { rewardBranchId: this.branchId } }).subscribe({
      next: (r) => this.catalogs.set(r.data ?? { products: [], rates: [], services: [], roomTypes: [] }),
      error: () => {},
    });
  }
  selectTab(t: Tab): void {
    this.tab.set(t);
    if (t === 'historial' && !this.historyLoaded) this.loadHistory(false);
  }

  // ── Textos ──
  statusText(s: string): string { return s === 'ACTIVE' ? 'activo' : s === 'SUSPENDED' ? 'suspendido' : 'no iniciado'; }
  accrualExample(): string {
    const a = this.br.accrual;
    if (a.pointsPerSol === null) return '→ pendiente: define los puntos por cada S/ 1.';
    const raw = (this.exampleAmount ?? 0) * a.pointsPerSol;
    let pts = a.rounding === 'FLOOR' ? Math.floor(raw) : a.rounding === 'CEIL' ? Math.ceil(raw) : Math.round(raw);
    const capped = a.maxPointsPerOperation !== null && pts > a.maxPointsPerOperation;
    if (capped) pts = a.maxPointsPerOperation as number;
    return `→ generaría ${pts.toLocaleString('en-US')} punto(s)${capped ? ' (tope por operación)' : ''}${a.applyTierMultiplier ? ', multiplicados por el nivel del cliente' : ''}.`;
  }
  redemptionExample(): string {
    const r = this.red;
    if (!r.pointsPerSol) return 'Equivalencia pendiente de aprobación: define cuántos puntos equivalen a S/ 1.';
    const per100 = 100 / r.pointsPerSol;
    return `100 puntos = S/ ${per100.toFixed(2)}. Se podrá cubrir hasta el ${r.maxPercentOfAmount} % del importe${r.minPoints ? `, desde ${r.minPoints.toLocaleString('en-US')} puntos` : ''}${r.maxPointsPerOperation ? ` y con un máximo de ${r.maxPointsPerOperation.toLocaleString('en-US')} por operación` : ''}.`;
  }
  expirationText(): string {
    const e = this.exp;
    switch (e.mode) {
      case 'NONE': return 'Los puntos no vencen.';
      case 'FROM_ACCRUAL': return e.validityMonths ? `Cada lote vence ${e.validityMonths} mes(es) después de generarse.` : 'Indica la vigencia en meses.';
      case 'INACTIVITY': return e.inactivityMonths ? `Los puntos vencen si el cliente pasa ${e.inactivityMonths} mes(es) sin actividad.` : 'Indica los meses de inactividad.';
      case 'FIXED_DATE': return e.fixedDate ? `Todos los puntos vencen el ${e.fixedDate.split('-').reverse().join('/')}.` : 'Indica la fecha de vencimiento.';
      default: return 'Los puntos de cada año vencen el 31 de diciembre.';
    }
  }

  // ── Guardar ──
  saveGeneral(): void {
    const { programStatus: _omit, ...rest } = this.gen;
    void _omit;
    const body = { ...rest, startAt: this.startLocal ? new Date(this.startLocal).toISOString() : null };
    this.put('/admin/config/general', body, 'Configuración general guardada.');
  }
  saveExpiration(): void {
    const e = this.exp;
    if (e.mode === 'FROM_ACCRUAL' && !e.validityMonths) return this.warn('Indica la vigencia en meses.');
    if (e.mode === 'INACTIVITY' && !e.inactivityMonths) return this.warn('Indica los meses de inactividad.');
    if (e.mode === 'FIXED_DATE' && !e.fixedDate) return this.warn('Indica la fecha de vencimiento.');
    this.put('/admin/config/expiration', { ...e, fixedDate: e.fixedDate || null }, 'Caducidad guardada.');
  }
  saveBranch(what: string): void {
    if (!this.branchId) return this.warn('Elige una sucursal.');
    this.put(`/admin/config/branches/${this.branchId}`, this.br, `${what} de la sucursal guardada.`);
  }
  saveRedemption(): void {
    const r = this.red;
    if (r.maxPointsPerOperation !== null && r.maxPointsPerOperation < r.minPoints) return this.warn('El máximo por operación no puede ser menor que el mínimo.');
    this.busy.set(true);
    this.http.put(`${this.api}/admin/config/redemption`, r).subscribe({
      next: () => {
        if (!this.branchId) { this.done('Canje guardado.'); return; }
        this.http.put(`${this.api}/admin/config/branches/${this.branchId}`, this.br).subscribe({
          next: () => this.done('Canje y restricciones de la sucursal guardados.'),
          error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudieron guardar las restricciones.'); },
        });
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar el canje.'); },
    });
  }
  private put(path: string, body: unknown, okMsg: string): void {
    this.busy.set(true);
    this.http.put(`${this.api}${path}`, body).subscribe({
      next: () => this.done(okMsg),
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar.'); },
    });
  }
  private done(msg: string): void {
    this.busy.set(false);
    this.toast.add({ severity: 'success', summary: 'Guardado', detail: msg });
    this.historyLoaded = false;
    this.load();
  }

  // ── Clave maestra ──
  openKey(): void { this.keyForm = { accountPassword: '', newKey: '', confirmKey: '' }; this.keyVisible = true; }
  saveKey(): void {
    const k = this.keyForm;
    if (!k.accountPassword) return this.warn('Escribe tu contraseña de acceso.');
    if (k.newKey.length < 8 || !/[A-Za-z]/.test(k.newKey) || !/\d/.test(k.newKey)) return this.warn('La clave debe tener al menos 8 caracteres, con letras y números.');
    if (k.newKey !== k.confirmKey) return this.warn('La confirmación no coincide.');
    this.busy.set(true);
    this.http.put(`${this.api}/admin/master-key`, k).subscribe({
      next: () => { this.keyVisible = false; this.keyForm = { accountPassword: '', newKey: '', confirmKey: '' }; this.done('Clave maestra guardada.'); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar la clave.'); },
    });
  }
  openVerify(): void { this.verifyKey = ''; this.verifyVisible = true; }
  verify(): void {
    if (!this.verifyKey) return this.warn('Escribe la clave maestra.');
    this.busy.set(true);
    this.http.post(`${this.api}/admin/master-key/verify`, { key: this.verifyKey }).subscribe({
      next: () => { this.busy.set(false); this.verifyVisible = false; this.verifyKey = ''; this.toast.add({ severity: 'success', summary: 'Clave correcta', detail: 'La clave maestra es válida.' }); this.historyLoaded = false; this.load(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.verifyKey = ''; this.fail(e, 'No se pudo validar la clave.'); this.load(); },
    });
  }

  // ── Vistas previas ──
  searchGuests(q: string, target: 'rs' | 'aj'): void {
    if (q.trim().length < 2) return this.warn('Escribe al menos 2 caracteres del nombre o documento.');
    this.http.get<ApiResponse<GuestHit[]>>(`${environment.apiUrl}/guests`, { params: { search: q.trim(), pageSize: 10 } }).subscribe({
      next: (r) => {
        const opts = (r.data ?? []).map((g) => ({ value: g.id, label: `${[g.firstName, g.lastName].filter(Boolean).join(' ')} · ${g.documentType} ${g.documentNumber}` }));
        if (!opts.length) this.warn('No se encontraron clientes.');
        if (target === 'rs') { this.rsHits.set(opts); this.rs.guestId = opts[0]?.value ?? null; } else { this.ajHits.set(opts); this.aj.guestId = opts[0]?.value ?? null; }
      },
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo buscar clientes.'),
    });
  }
  previewReset(): void {
    if (this.rs.scope === 'GUEST' && !this.rs.guestId) return this.warn('Busca y elige el cliente.');
    if (this.rs.scope === 'TIER' && !this.rs.tierId) return this.warn('Elige el nivel.');
    this.previewBusy.set(true);
    this.http.post<ApiResponse<ResetPreview>>(`${this.api}/admin/reset-preview`, this.rs).subscribe({
      next: (r) => { this.resetResult.set(r.data ?? null); this.previewBusy.set(false); },
      error: (e: HttpErrorResponse) => { this.previewBusy.set(false); this.fail(e, 'No se pudo calcular el resumen.'); },
    });
  }
  previewAdjustment(): void {
    if (!this.aj.guestId) return this.warn('Busca y elige el cliente.');
    if (!this.aj.points) return this.warn('Indica los puntos del ajuste (distintos de 0).');
    this.previewBusy.set(true);
    this.http.post<ApiResponse<AdjPreview>>(`${this.api}/admin/adjustment-preview`, this.aj).subscribe({
      next: (r) => { this.adjResult.set(r.data ?? null); this.previewBusy.set(false); },
      error: (e: HttpErrorResponse) => { this.previewBusy.set(false); this.fail(e, 'No se pudo calcular el ajuste.'); },
    });
  }

  // ── Historial ──
  loadHistory(more: boolean): void {
    this.historyLoaded = true;
    this.histLoading.set(true);
    const page = more ? Math.floor(this.history().length / 50) + 1 : 1;
    this.http.get<ApiResponse<HistoryRow[]>>(`${this.api}/admin/history`, { params: { page, pageSize: 50 } }).subscribe({
      next: (r) => { this.history.set(more ? [...this.history(), ...(r.data ?? [])] : (r.data ?? [])); this.histTotal.set(Number(r.meta?.total ?? 0)); this.histLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.histLoading.set(false); this.fail(e, 'No se pudo cargar el historial.'); },
    });
  }

  private toLocal(iso: string): string {
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }
  private warn(detail: string): void { this.toast.add({ severity: 'warn', summary: 'Revisa los datos', detail }); }
  private fail(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback, life: 7000 });
  }
}
