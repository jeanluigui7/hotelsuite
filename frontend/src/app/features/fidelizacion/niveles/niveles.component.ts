import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { TextareaModule } from 'primeng/textarea';
import { ConfirmationService, MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { ClientTiersComponent } from '../../settings/tiers/client-tiers.component';

interface Benefit { id?: string; title: string; description: string }
interface Level {
  id: string; name: string; sortOrder: number; description: string | null; color: string | null; icon: string | null;
  minPoints: number; maxPoints: number | null; discountPercent: number; pointsMultiplier: number;
  benefits: Benefit[]; status: 'active' | 'inactive'; clients: number; createdAt: string; updatedAt: string;
}
interface Rules {
  upgrade: 'IMMEDIATE' | 'ON_REEVALUATION'; downgrade: 'NEVER' | 'ON_REEVALUATION';
  retentionMonths: number | null; reevaluation: 'NONE' | 'QUARTERLY' | 'SEMIANNUAL' | 'ANNUAL';
}
interface RefLevel { name: string; sortOrder: number; minPoints: number; maxPoints: number | null; discountPercent: number; pointsMultiplier: number; color: string; icon: string }
interface LevelsView {
  items: Level[]; warnings: string[]; rules: Rules; levelsEnabled: boolean; tierDiscountsEnabled: boolean; programStatus: string;
  stats: { total: number; active: number; clientsWithLevel: number; clientsWithoutLevel: number; guestsTotal: number };
  reference: RefLevel[];
}
interface SaveResult { level: Level; warnings: string[] }
interface Form {
  id?: string; name: string; sortOrder: number | null; description: string; color: string; icon: string;
  minPoints: number | null; maxPoints: number | null; openRange: boolean; discountPercent: number | null;
  pointsMultiplier: number | null; benefits: Benefit[]; status: 'active' | 'inactive';
}
type Tab = 'club' | 'sucursal';

const ICONS = [
  { value: 'pi-star', label: 'Estrella' }, { value: 'pi-star-fill', label: 'Estrella llena' }, { value: 'pi-crown', label: 'Corona' },
  { value: 'pi-trophy', label: 'Trofeo' }, { value: 'pi-shield', label: 'Escudo' }, { value: 'pi-sparkles', label: 'Destellos' },
  { value: 'pi-heart', label: 'Corazón' }, { value: 'pi-bolt', label: 'Rayo' }, { value: 'pi-gift', label: 'Regalo' }, { value: 'pi-flag', label: 'Bandera' },
];
const COLORS = ['#b45309', '#94a3b8', '#eab308', '#8b5cf6', '#10b981', '#0ea5e9', '#ef4444', '#ec4899'];
const UPGRADE = [{ value: 'IMMEDIATE', label: 'Inmediato al alcanzar el mínimo del nivel' }, { value: 'ON_REEVALUATION', label: 'En la reevaluación periódica' }];
const DOWNGRADE = [{ value: 'NEVER', label: 'Nunca: el nivel alcanzado se conserva' }, { value: 'ON_REEVALUATION', label: 'En la reevaluación, si no mantiene el mínimo' }];
const REEVAL = [{ value: 'NONE', label: 'Sin reevaluación' }, { value: 'QUARTERLY', label: 'Trimestral' }, { value: 'SEMIANNUAL', label: 'Semestral' }, { value: 'ANNUAL', label: 'Anual' }];
const STATUS = [{ value: 'active', label: 'Activo' }, { value: 'inactive', label: 'Inactivo' }];

/**
 * Niveles de fidelización (T3) — niveles GLOBALES del Club RIZZOS.
 * Definir o activar un nivel NO asigna clientes ni aplica descuentos: eso se conecta al activar el programa.
 * La pestaña «Tiers por sucursal» conserva la pantalla anterior (descuento del check-in), sin cambios.
 */
@Component({
  selector: 'app-niveles',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, TextareaModule, ClientTiersComponent],
  template: `
    <section class="lv">
      <header class="head">
        <div>
          <h1><i class="pi pi-crown"></i> Niveles de fidelización</h1>
          <p class="muted">Categorías del Club RIZZOS, comunes a todas las sucursales. Se alcanzan con puntos de categoría: canjear recompensas no hace perder el nivel.</p>
        </div>
        @if (tab() === 'club' && canCreate) { <p-button label="Nuevo nivel" icon="pi pi-plus" (onClick)="openNew()" /> }
      </header>

      <div class="tabs" role="tablist">
        <button type="button" role="tab" [class.on]="tab() === 'club'" [attr.aria-selected]="tab() === 'club'" (click)="tab.set('club')"><i class="pi pi-crown"></i> Niveles del Club</button>
        <button type="button" role="tab" [class.on]="tab() === 'sucursal'" [attr.aria-selected]="tab() === 'sucursal'" (click)="tab.set('sucursal')"><i class="pi pi-building"></i> Tiers por sucursal (check-in)</button>
      </div>

      @if (tab() === 'sucursal') {
        <p class="note"><i class="pi pi-info-circle"></i><span>Estos tiers son <strong>por sucursal</strong> y se eligen en el check-in para aplicar su descuento a la tarifa. Siguen funcionando igual que antes y son independientes de los niveles del Club.</span></p>
        <app-client-tiers />
      } @else {
        @if (view(); as v) {
          <div class="pills">
            <span class="pill" [class.ok]="v.programStatus === 'ACTIVE'"><i class="pi" [class.pi-check-circle]="v.programStatus === 'ACTIVE'" [class.pi-pause-circle]="v.programStatus !== 'ACTIVE'"></i> Programa {{ programLabel(v.programStatus) }}</span>
            <span class="pill" [class.ok]="v.levelsEnabled"><i class="pi" [class.pi-check-circle]="v.levelsEnabled" [class.pi-pause-circle]="!v.levelsEnabled"></i> Niveles {{ v.levelsEnabled ? 'habilitados' : 'deshabilitados' }}</span>
            <span class="pill" [class.ok]="v.tierDiscountsEnabled"><i class="pi" [class.pi-check-circle]="v.tierDiscountsEnabled" [class.pi-pause-circle]="!v.tierDiscountsEnabled"></i> Descuentos por nivel {{ v.tierDiscountsEnabled ? 'habilitados' : 'deshabilitados' }}</span>
            <span class="muted sm">Se activan desde Fidelización › Configuración.</span>
          </div>

          <div class="cards">
            <div class="card"><span>Niveles configurados</span><strong>{{ v.stats.total }}</strong><small>Activos e inactivos</small></div>
            <div class="card"><span>Niveles activos</span><strong class="gr">{{ v.stats.active }}</strong><small>Participan en la evaluación de clientes</small></div>
            <div class="card"><span>Clientes con nivel</span><strong>{{ v.stats.clientsWithLevel | number }}</strong><small>Con un nivel asignado en su cuenta</small></div>
            <div class="card"><span>Clientes sin nivel</span><strong>{{ v.stats.clientsWithoutLevel | number }}</strong><small>De {{ v.stats.guestsTotal | number }} clientes registrados</small></div>
          </div>

          @if (v.warnings.length) {
            <div class="warn">
              <i class="pi pi-exclamation-triangle"></i>
              <div><strong>Revisa la configuración de rangos</strong>
                <ul>@for (w of v.warnings; track w) { <li>{{ w }}</li> }</ul>
              </div>
            </div>
          }

          <div class="panel">
            <div class="ph"><h3>Niveles</h3><span class="muted sm">Ordenados por jerarquía (1 = nivel inicial)</span></div>
            @if (v.items.length === 0) {
              <div class="empty">
                <i class="pi pi-crown"></i>
                <strong>Aún no hay niveles del Club</strong>
                <span>Crea los niveles uno a uno, o precarga los del sistema anterior como borradores <strong>inactivos</strong> para revisarlos. Ningún cliente se asigna automáticamente.</span>
                <div class="row">
                  @if (canCreate) {
                    <p-button label="Precargar referencia (inactivos)" icon="pi pi-download" severity="secondary" [outlined]="true" [loading]="busy()" (onClick)="loadReference()" />
                    <p-button label="Crear nivel" icon="pi pi-plus" (onClick)="openNew()" />
                  }
                </div>
              </div>
            } @else {
              <div class="tscroll">
                <table class="tbl">
                  <thead><tr><th class="c">Jerarquía</th><th>Nivel</th><th>Rango (pts de categoría)</th><th class="r">Descuento</th><th class="r">Multiplicador</th><th class="c">Beneficios</th><th class="r">Clientes</th><th>Estado</th><th class="r">Acciones</th></tr></thead>
                  <tbody>
                    @for (l of v.items; track l.id) {
                      <tr [class.off]="l.status !== 'active'">
                        <td class="c"><span class="ord">{{ l.sortOrder }}</span></td>
                        <td><span class="badge" [style.--lv]="l.color || '#64748b'"><i class="pi" [class]="l.icon || 'pi-star'"></i> {{ l.name }}</span></td>
                        <td class="nw">{{ range(l) }}</td>
                        <td class="r nw">{{ l.discountPercent | number: '1.0-2' }} %</td>
                        <td class="r nw">{{ l.pointsMultiplier | number: '1.2-2' }}x</td>
                        <td class="c">{{ l.benefits.length }}</td>
                        <td class="r">{{ l.clients | number }}</td>
                        <td><span class="st" [class.on]="l.status === 'active'">{{ l.status === 'active' ? 'Activo' : 'Inactivo' }}</span></td>
                        <td class="r nw acts">
                          <p-button icon="pi pi-eye" [text]="true" [rounded]="true" ariaLabel="Ver detalle" (onClick)="openDetail(l)" />
                          @if (canEdit) {
                            <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" ariaLabel="Editar" (onClick)="openEdit(l)" />
                            <p-button [icon]="l.status === 'active' ? 'pi pi-pause' : 'pi pi-play'" [text]="true" [rounded]="true" [severity]="l.status === 'active' ? 'warn' : 'success'" [ariaLabel]="l.status === 'active' ? 'Desactivar' : 'Activar'" (onClick)="toggle(l)" />
                          }
                          @if (canDelete) { <p-button icon="pi pi-trash" [text]="true" [rounded]="true" severity="danger" ariaLabel="Eliminar" (onClick)="remove(l)" /> }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>

          <div class="two">
            <div class="panel">
              <div class="ph"><h3><i class="pi pi-sliders-h"></i> Reglas de nivel</h3>
                @if (canEdit) { <p-button label="Editar reglas" icon="pi pi-pencil" size="small" severity="secondary" [outlined]="true" (onClick)="openRules()" /> }
              </div>
              <dl class="rules">
                <div><dt>Ascenso</dt><dd>{{ label(upgradeOpts, v.rules.upgrade) }}</dd></div>
                <div><dt>Descenso</dt><dd>{{ label(downgradeOpts, v.rules.downgrade) }}</dd></div>
                <div><dt>Permanencia mínima</dt><dd>{{ v.rules.retentionMonths ? v.rules.retentionMonths + ' meses' : 'Sin permanencia mínima' }}</dd></div>
                <div><dt>Reevaluación</dt><dd>{{ label(reevalOpts, v.rules.reevaluation) }}</dd></div>
              </dl>
              <p class="muted sm">Las reglas se aplicarán cuando el programa y los niveles se habiliten. Hoy no se evalúa ni se asigna ningún cliente.</p>
            </div>
            <div class="panel">
              <div class="ph"><h3><i class="pi pi-history"></i> Referencia del sistema anterior</h3><span class="muted sm">Solo referencia: no se aplica</span></div>
              <table class="tbl ref">
                <thead><tr><th>Nivel</th><th>Rango</th><th class="r">Descuento</th><th class="r">Multiplicador</th></tr></thead>
                <tbody>
                  @for (r of v.reference; track r.name) {
                    <tr><td><span class="badge" [style.--lv]="r.color"><i class="pi" [class]="r.icon"></i> {{ r.name }}</span></td><td class="nw">{{ range(r) }}</td><td class="r">{{ r.discountPercent }} %</td><td class="r">{{ r.pointsMultiplier | number: '1.2-2' }}x</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
        } @else if (loading()) {
          <div class="empty"><i class="pi pi-spin pi-spinner"></i><span>Cargando niveles…</span></div>
        }
      }
    </section>

    <!-- Crear / editar -->
    <p-dialog [(visible)]="formVisible" [modal]="true" [style]="{ width: '46rem', maxWidth: '96vw' }" [header]="form.id ? 'Editar nivel' : 'Nuevo nivel'" [draggable]="false">
      <div class="preview">
        <span class="badge lg" [style.--lv]="form.color || '#64748b'"><i class="pi" [class]="form.icon || 'pi-star'"></i> {{ form.name || 'Nombre del nivel' }}</span>
        <span class="muted sm">{{ formRange() }}</span>
      </div>
      <div class="grid">
        <div class="f s2"><label for="lv-name">Nombre *</label><input id="lv-name" pInputText [(ngModel)]="form.name" maxlength="60" /></div>
        <div class="f"><label for="lv-ord">Jerarquía *</label><p-inputNumber locale="en-US" inputId="lv-ord" [(ngModel)]="form.sortOrder" [min]="1" [max]="99" [showButtons]="true" styleClass="w" /></div>
        <div class="f"><label>Estado</label><p-select [options]="statusOpts" optionLabel="label" optionValue="value" [(ngModel)]="form.status" appendTo="body" styleClass="w" /></div>
        <div class="f s4"><label for="lv-desc">Descripción</label><textarea id="lv-desc" pTextarea rows="2" [(ngModel)]="form.description" maxlength="500"></textarea></div>
        <div class="f s2"><label>Color de la insignia</label>
          <div class="colors">
            @for (c of colors; track c) { <button type="button" class="sw" [style.background]="c" [class.sel]="form.color === c" [attr.aria-label]="'Color ' + c" (click)="form.color = c"></button> }
            <input type="color" [(ngModel)]="form.color" aria-label="Color personalizado" />
          </div>
        </div>
        <div class="f s2"><label>Icono</label>
          <p-select [options]="icons" optionLabel="label" optionValue="value" [(ngModel)]="form.icon" appendTo="body" styleClass="w">
            <ng-template let-o pTemplate="item"><i class="pi" [class]="o.value"></i>&nbsp; {{ o.label }}</ng-template>
            <ng-template let-o pTemplate="selectedItem">@if (o) { <i class="pi" [class]="o.value"></i>&nbsp; {{ o.label }} }</ng-template>
          </p-select>
        </div>
        <div class="f"><label for="lv-min">Puntos mínimos *</label><p-inputNumber locale="en-US" inputId="lv-min" [(ngModel)]="form.minPoints" [min]="0" [useGrouping]="true" styleClass="w" /></div>
        <div class="f"><label for="lv-max">Puntos máximos</label><p-inputNumber locale="en-US" inputId="lv-max" [(ngModel)]="form.maxPoints" [min]="0" [disabled]="form.openRange" [useGrouping]="true" styleClass="w" /></div>
        <div class="f s2 chk"><label><input type="checkbox" [(ngModel)]="form.openRange" (ngModelChange)="onOpenRange()" /> Rango abierto («a más»): solo el nivel de mayor jerarquía</label></div>
        <div class="f"><label for="lv-disc">Descuento (%)</label><p-inputNumber locale="en-US" inputId="lv-disc" [(ngModel)]="form.discountPercent" [min]="0" [max]="100" [maxFractionDigits]="2" suffix=" %" styleClass="w" /></div>
        <div class="f"><label for="lv-mult">Multiplicador de puntos</label><p-inputNumber locale="en-US" inputId="lv-mult" [(ngModel)]="form.pointsMultiplier" [min]="0.1" [max]="10" [minFractionDigits]="2" [maxFractionDigits]="2" [step]="0.05" [showButtons]="true" suffix="x" styleClass="w" /></div>
        <div class="f s2 hint"><i class="pi pi-info-circle"></i> El descuento y el multiplicador quedan guardados, pero no se aplican hasta habilitar «Descuentos por nivel» y la acumulación.</div>
      </div>

      <div class="bh"><h4>Beneficios adicionales</h4><p-button label="Agregar beneficio" icon="pi pi-plus" size="small" [text]="true" [disabled]="form.benefits.length >= 20" (onClick)="addBenefit()" /></div>
      @if (form.benefits.length === 0) { <p class="muted sm">Sin beneficios adicionales. Ej.: «Late check-out sin costo», «Bebida de bienvenida».</p> }
      @for (b of form.benefits; track $index; let i = $index) {
        <div class="ben">
          <input pInputText [(ngModel)]="b.title" placeholder="Beneficio" maxlength="80" [attr.aria-label]="'Título del beneficio ' + (i + 1)" />
          <input pInputText [(ngModel)]="b.description" placeholder="Detalle (opcional)" maxlength="300" [attr.aria-label]="'Detalle del beneficio ' + (i + 1)" />
          <p-button icon="pi pi-times" [text]="true" [rounded]="true" severity="danger" ariaLabel="Quitar beneficio" (onClick)="form.benefits.splice(i, 1)" />
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="formVisible = false" />
        <p-button label="Guardar" icon="pi pi-check" [loading]="busy()" (onClick)="save()" />
      </ng-template>
    </p-dialog>

    <!-- Detalle -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '38rem', maxWidth: '96vw' }" header="Detalle del nivel" [draggable]="false">
      @if (detail(); as d) {
        <div class="preview">
          <span class="badge lg" [style.--lv]="d.color || '#64748b'"><i class="pi" [class]="d.icon || 'pi-star'"></i> {{ d.name }}</span>
          <span class="st" [class.on]="d.status === 'active'">{{ d.status === 'active' ? 'Activo' : 'Inactivo' }}</span>
        </div>
        @if (d.description) { <p>{{ d.description }}</p> }
        <dl class="dgrid">
          <div><dt>Jerarquía</dt><dd>{{ d.sortOrder }}</dd></div>
          <div><dt>Rango</dt><dd>{{ range(d) }} pts</dd></div>
          <div><dt>Clientes</dt><dd>{{ d.clients | number }}</dd></div>
          <div><dt>Descuento</dt><dd>{{ d.discountPercent | number: '1.0-2' }} %</dd></div>
          <div><dt>Multiplicador</dt><dd>{{ d.pointsMultiplier | number: '1.2-2' }}x</dd></div>
          <div><dt>Actualizado</dt><dd>{{ d.updatedAt | date: 'dd/MM/yyyy HH:mm' }}</dd></div>
        </dl>
        <h4>Beneficios</h4>
        @if (d.benefits.length === 0) { <p class="muted sm">Sin beneficios adicionales.</p> }
        <ul class="blist">@for (b of d.benefits; track $index) { <li><i class="pi pi-check"></i><div><strong>{{ b.title }}</strong>@if (b.description) { <span class="muted sm">{{ b.description }}</span> }</div></li> }</ul>
      }
      <ng-template pTemplate="footer">
        @if (canEdit && detail()) { <p-button label="Editar" icon="pi pi-pencil" severity="secondary" [outlined]="true" (onClick)="editFromDetail()" /> }
        <p-button label="Cerrar" (onClick)="detailVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Reglas -->
    <p-dialog [(visible)]="rulesVisible" [modal]="true" [style]="{ width: '34rem', maxWidth: '96vw' }" header="Reglas de nivel" [draggable]="false">
      <div class="grid one">
        <div class="f"><label>Ascenso</label><p-select [options]="upgradeOpts" optionLabel="label" optionValue="value" [(ngModel)]="rules.upgrade" appendTo="body" styleClass="w" /></div>
        <div class="f"><label>Descenso</label><p-select [options]="downgradeOpts" optionLabel="label" optionValue="value" [(ngModel)]="rules.downgrade" (onChange)="onDowngrade()" appendTo="body" styleClass="w" /></div>
        <div class="f"><label for="lv-ret">Permanencia mínima (meses)</label><p-inputNumber locale="en-US" inputId="lv-ret" [(ngModel)]="rules.retentionMonths" [min]="1" [max]="120" [disabled]="rules.downgrade === 'NEVER'" placeholder="Sin permanencia mínima" styleClass="w" /></div>
        <div class="f"><label>Reevaluación</label><p-select [options]="reevalOpts" optionLabel="label" optionValue="value" [(ngModel)]="rules.reevaluation" appendTo="body" styleClass="w" /></div>
      </div>
      <p class="muted sm">Los niveles se calculan con los puntos de categoría. El cambio queda registrado en el Historial de Actividades con los valores anteriores y nuevos.</p>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="rulesVisible = false" />
        <p-button label="Guardar reglas" icon="pi pi-check" [loading]="busy()" (onClick)="saveRules()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [`
    .lv { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .head h1 { margin: 0; font-size: 1.5rem; display: flex; gap: 0.5rem; align-items: center; }
    .head p { margin: 0.3rem 0 0; max-width: 52rem; }
    .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.8rem; }
    .gr { color: #10b981; } .nw { white-space: nowrap; } .r { text-align: right; } .c { text-align: center; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .note { margin: 0; padding: 0.7rem 0.9rem; border-radius: 10px; background: rgba(14,165,233,0.1); border: 1px solid rgba(14,165,233,0.3); font-size: 0.85rem; display: flex; gap: 0.5rem; align-items: flex-start; }
    .pills { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .pill { font-size: 0.75rem; font-weight: 700; padding: 0.25rem 0.65rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); display: inline-flex; gap: 0.3rem; align-items: center; }
    .pill.ok { background: rgba(16,185,129,0.15); color: #10b981; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.75rem; }
    .card, .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; }
    .card { padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.2rem; }
    .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); } .card strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; } .card small { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); }
    .warn { display: flex; gap: 0.6rem; padding: 0.8rem 1rem; border-radius: 12px; background: rgba(234,179,8,0.1); border: 1px solid rgba(234,179,8,0.35); color: #eab308; }
    .warn strong { color: var(--p-text-color, inherit); } .warn ul { margin: 0.3rem 0 0; padding-left: 1.1rem; color: var(--p-text-color, inherit); font-size: 0.85rem; }
    .panel { padding: 1rem; display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .ph { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
    .ph h3 { margin: 0; font-size: 1rem; display: flex; gap: 0.4rem; align-items: center; }
    .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr)); gap: 1rem; }
    .tscroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: 0.86rem; font-variant-numeric: tabular-nums; min-width: 52rem; }
    .tbl.ref { min-width: 0; font-size: 0.82rem; }
    .tbl th { text-align: left; font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); padding: 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #334155); }
    .tbl th.r { text-align: right; } .tbl th.c { text-align: center; }
    .tbl td { padding: 0.5rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: middle; }
    .tbl tr.off td { opacity: 0.6; } .tbl tr.off td.acts { opacity: 1; }
    .ord { display: inline-grid; place-items: center; width: 1.7rem; height: 1.7rem; border-radius: 50%; background: rgba(148,163,184,0.15); font-weight: 700; font-size: 0.8rem; }
    .badge { --lv: #64748b; display: inline-flex; gap: 0.35rem; align-items: center; padding: 0.2rem 0.65rem; border-radius: 999px; font-weight: 700; font-size: 0.8rem; white-space: nowrap;
      color: var(--lv); background: color-mix(in srgb, var(--lv) 16%, transparent); border: 1px solid color-mix(in srgb, var(--lv) 45%, transparent); }
    .badge.lg { font-size: 1rem; padding: 0.35rem 0.9rem; }
    .st { font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--p-text-muted-color, #94a3b8); }
    .st.on { background: rgba(16,185,129,0.15); color: #10b981; }
    .acts { display: flex; justify-content: flex-end; gap: 0.1rem; }
    .empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.4rem; padding: 2rem 1rem; color: var(--p-text-muted-color, #94a3b8); }
    .empty i { font-size: 1.8rem; } .empty strong { color: var(--p-text-color, inherit); } .empty span { max-width: 36rem; font-size: 0.85rem; }
    .row { display: flex; gap: 0.5rem; flex-wrap: wrap; justify-content: center; margin-top: 0.5rem; }
    .rules, .dgrid { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.75rem; }
    .rules dt, .dgrid dt { font-size: 0.75rem; color: var(--p-text-muted-color, #94a3b8); } .rules dd, .dgrid dd { margin: 0.15rem 0 0; font-weight: 600; font-size: 0.88rem; }
    .preview { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; margin-bottom: 0.9rem; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
    .grid.one { grid-template-columns: 1fr; }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; } .f label { font-size: 0.8rem; font-weight: 600; }
    .s2 { grid-column: span 2; } .s4 { grid-column: span 4; }
    .chk { justify-content: flex-end; } .chk label { font-weight: 500; display: flex; gap: 0.4rem; align-items: center; cursor: pointer; }
    .hint { font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); flex-direction: row; gap: 0.4rem; align-items: flex-start; }
    :host ::ng-deep .w { width: 100%; }
    :host ::ng-deep p-inputnumber { display: block; width: 100%; min-width: 0; }
    :host ::ng-deep p-inputnumber .p-inputnumber-input { width: 100%; min-width: 0; }
    .colors { display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap; }
    .sw { width: 1.6rem; height: 1.6rem; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0; }
    .sw.sel { border-color: var(--p-text-color, #fff); box-shadow: 0 0 0 2px var(--p-content-background, #1e293b) inset; }
    .sw:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    input[type='color'] { width: 2rem; height: 1.7rem; border: 0; background: none; padding: 0; cursor: pointer; }
    .bh { display: flex; justify-content: space-between; align-items: center; margin-top: 1rem; } .bh h4, h4 { margin: 0.5rem 0; font-size: 0.92rem; }
    .ben { display: grid; grid-template-columns: 1fr 1.4fr auto; gap: 0.5rem; margin-bottom: 0.4rem; align-items: center; }
    .blist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
    .blist li { display: flex; gap: 0.5rem; } .blist li i { color: #10b981; margin-top: 0.2rem; } .blist div { display: flex; flex-direction: column; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr 1fr; } .s4 { grid-column: span 2; } .ben { grid-template-columns: 1fr; } }
  `],
})
export class NivelesComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly api = `${environment.apiUrl}/loyalty`;

  readonly tab = signal<Tab>('club');
  readonly view = signal<LevelsView | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly detail = signal<Level | null>(null);

  readonly canCreate = this.auth.can('loyalty', 'create');
  readonly canEdit = this.auth.can('loyalty', 'edit');
  readonly canDelete = this.auth.can('loyalty', 'delete');

  readonly icons = ICONS;
  readonly colors = COLORS;
  readonly statusOpts = STATUS;
  readonly upgradeOpts = UPGRADE;
  readonly downgradeOpts = DOWNGRADE;
  readonly reevalOpts = REEVAL;

  formVisible = false;
  detailVisible = false;
  rulesVisible = false;
  form: Form = this.blank(1);
  rules: Rules = { upgrade: 'IMMEDIATE', downgrade: 'NEVER', retentionMonths: null, reevaluation: 'NONE' };

  readonly nextOrder = computed(() => Math.max(0, ...(this.view()?.items ?? []).map((l) => l.sortOrder)) + 1);

  ngOnInit(): void {
    this.reload();
  }

  reload(): void {
    this.loading.set(true);
    this.http.get<ApiResponse<LevelsView>>(`${this.api}/levels`).subscribe({
      next: (r) => { this.view.set(r.data ?? null); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.fail(e, 'No se pudieron cargar los niveles.'); },
    });
  }

  // ── Presentación ──
  range(l: { minPoints: number; maxPoints: number | null }): string {
    const n = (x: number) => x.toLocaleString('es-PE');
    return l.maxPoints === null ? `${n(l.minPoints)} a más` : `${n(l.minPoints)} – ${n(l.maxPoints)}`;
  }
  formRange(): string {
    if (this.form.minPoints === null) return 'Define el rango de puntos';
    return this.range({ minPoints: this.form.minPoints, maxPoints: this.form.openRange ? null : this.form.maxPoints ?? this.form.minPoints }) + ' pts de categoría';
  }
  label(opts: { value: string; label: string }[], v: string): string {
    return opts.find((o) => o.value === v)?.label ?? v;
  }
  programLabel(s: string): string {
    return s === 'ACTIVE' ? 'activo' : s === 'SUSPENDED' ? 'suspendido' : 'no iniciado';
  }

  // ── Crear / editar ──
  private blank(order: number): Form {
    return { name: '', sortOrder: order, description: '', color: COLORS[0], icon: 'pi-star', minPoints: null, maxPoints: null, openRange: false, discountPercent: 0, pointsMultiplier: 1, benefits: [], status: 'active' };
  }
  openNew(): void {
    const items = this.view()?.items ?? [];
    const top = [...items].sort((a, b) => b.sortOrder - a.sortOrder)[0];
    this.form = this.blank(this.nextOrder());
    // Sugerencia: el nuevo nivel empieza donde termina el más alto (si tiene tope).
    if (top && top.maxPoints !== null) this.form.minPoints = top.maxPoints + 1;
    else if (!top) this.form.minPoints = 0;
    this.formVisible = true;
  }
  openEdit(l: Level): void {
    this.form = {
      id: l.id, name: l.name, sortOrder: l.sortOrder, description: l.description ?? '', color: l.color ?? COLORS[0], icon: l.icon ?? 'pi-star',
      minPoints: l.minPoints, maxPoints: l.maxPoints, openRange: l.maxPoints === null, discountPercent: l.discountPercent,
      pointsMultiplier: l.pointsMultiplier, benefits: l.benefits.map((b) => ({ ...b })), status: l.status,
    };
    this.formVisible = true;
  }
  onOpenRange(): void {
    if (this.form.openRange) this.form.maxPoints = null;
  }
  addBenefit(): void {
    this.form.benefits.push({ title: '', description: '' });
  }
  save(): void {
    const f = this.form;
    if (!f.name.trim()) return this.warn('Escribe el nombre del nivel.');
    if (f.sortOrder === null) return this.warn('Indica la jerarquía del nivel.');
    if (f.minPoints === null) return this.warn('Indica los puntos mínimos del nivel.');
    if (!f.openRange && f.maxPoints === null) return this.warn('Indica los puntos máximos o marca «Rango abierto».');
    if (f.benefits.some((b) => !b.title.trim())) return this.warn('Cada beneficio necesita un título (o quítalo).');
    const dto = {
      name: f.name.trim(), sortOrder: f.sortOrder, description: f.description.trim() || null, color: f.color || null, icon: f.icon || null,
      minPoints: f.minPoints, maxPoints: f.openRange ? null : f.maxPoints, discountPercent: f.discountPercent ?? 0,
      pointsMultiplier: f.pointsMultiplier ?? 1, status: f.status,
      benefits: f.benefits.map((b) => ({ id: b.id, title: b.title.trim(), description: (b.description ?? '').trim() })),
    };
    this.busy.set(true);
    const req$ = f.id
      ? this.http.put<ApiResponse<SaveResult>>(`${this.api}/levels/${f.id}`, dto)
      : this.http.post<ApiResponse<SaveResult>>(`${this.api}/levels`, dto);
    req$.subscribe({
      next: (r) => {
        this.busy.set(false);
        this.formVisible = false;
        this.toast.add({ severity: 'success', summary: 'Guardado', detail: `Nivel «${r.data?.level.name}» guardado.` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo guardar el nivel.'); },
    });
  }

  // ── Detalle ──
  openDetail(l: Level): void {
    this.detail.set(l);
    this.detailVisible = true;
  }
  editFromDetail(): void {
    const d = this.detail();
    if (!d) return;
    this.detailVisible = false;
    this.openEdit(d);
  }

  // ── Estado / eliminar / referencia ──
  toggle(l: Level): void {
    const status = l.status === 'active' ? 'inactive' : 'active';
    this.http.patch<ApiResponse<SaveResult>>(`${this.api}/levels/${l.id}/status`, { status }).subscribe({
      next: () => { this.toast.add({ severity: 'success', summary: status === 'active' ? 'Activado' : 'Desactivado', detail: `Nivel «${l.name}» ${status === 'active' ? 'activado' : 'desactivado'}.` }); this.reload(); },
      error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo cambiar el estado.'),
    });
  }
  remove(l: Level): void {
    this.confirm.confirm({
      header: 'Eliminar nivel',
      message: `¿Eliminar el nivel «${l.name}»? Esta acción no se puede deshacer.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.http.delete<ApiResponse<{ deleted: boolean }>>(`${this.api}/levels/${l.id}`).subscribe({
        next: () => { this.toast.add({ severity: 'success', summary: 'Eliminado', detail: `Nivel «${l.name}» eliminado.` }); this.reload(); },
        error: (e: HttpErrorResponse) => this.fail(e, 'No se pudo eliminar el nivel.'),
      }),
    });
  }
  loadReference(): void {
    this.busy.set(true);
    this.http.post<ApiResponse<LevelsView>>(`${this.api}/levels/reference`, {}).subscribe({
      next: (r) => { this.busy.set(false); this.view.set(r.data ?? null); this.toast.add({ severity: 'success', summary: 'Referencia precargada', detail: 'Bronce, Plata, Oro y Platino quedaron como borradores inactivos.' }); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudo precargar la referencia.'); },
    });
  }

  // ── Reglas ──
  openRules(): void {
    const r = this.view()?.rules;
    if (r) this.rules = { ...r };
    this.rulesVisible = true;
  }
  onDowngrade(): void {
    if (this.rules.downgrade === 'NEVER') this.rules.retentionMonths = null;
  }
  saveRules(): void {
    this.busy.set(true);
    this.http.put<ApiResponse<Rules>>(`${this.api}/level-rules`, this.rules).subscribe({
      next: () => { this.busy.set(false); this.rulesVisible = false; this.toast.add({ severity: 'success', summary: 'Guardado', detail: 'Reglas de nivel guardadas.' }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.fail(e, 'No se pudieron guardar las reglas.'); },
    });
  }

  private warn(detail: string): void {
    this.toast.add({ severity: 'warn', summary: 'Revisa el formulario', detail });
  }
  private fail(e: HttpErrorResponse, fallback: string): void {
    // El backend ya expone el primer mensaje concreto (también para errores de validación).
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback, life: 7000 });
  }
}
