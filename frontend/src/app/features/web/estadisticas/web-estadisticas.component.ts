import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { downloadCsv } from '../../../core/utils/export';
import { WebApiService, type WebStats, type WebStatsKpis, type WebStatsRequest } from '../services/web-api.service';

type Tab = 'resumen' | 'embudo' | 'solicitudes' | 'promociones';
const TABS: Tab[] = ['resumen', 'embudo', 'solicitudes', 'promociones'];
type Preset = 'today' | '7' | '30' | 'month' | 'custom';

const LIMA = 'America/Lima';
const SOURCE_LABEL: Record<string, string> = {
  DIRECT: 'Directo (enlace o escrito)', GOOGLE: 'Google', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', WHATSAPP: 'WhatsApp',
  TIKTOK: 'TikTok', OTHER_SEARCH: 'Otros buscadores', OTHER_SITE: 'Otras páginas', CAMPAIGN: 'Campañas (enlaces con utm)',
};
const DEVICE_LABEL: Record<string, string> = { MOBILE: 'Celular', TABLET: 'Tablet', DESKTOP: 'Computadora' };
const DEVICE_ICON: Record<string, string> = { MOBILE: 'pi-mobile', TABLET: 'pi-tablet', DESKTOP: 'pi-desktop' };
const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Tentativa', CONFIRMED: 'Confirmada', IN_STAY: 'Llegó · en estadía', FULFILLED: 'Llegó · finalizada',
  CANCELLED: 'Cancelada', EXPIRED: 'Vencida', NO_SHOW: 'No llegó',
};

/** Today in Lima as YYYY-MM-DD. */
const limaToday = (): string => new Date().toLocaleDateString('en-CA', { timeZone: LIMA });
const shiftDay = (day: string, n: number): string => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * WEB Y RESERVAS ONLINE › Estadísticas (FASE 06). Solo lectura y solo datos reales: eventos anónimos
 * de la web pública (sin cookies ni datos personales) y reservas con origen Web del módulo Reservas.
 */
@Component({
  selector: 'app-web-estadisticas',
  standalone: true,
  imports: [DecimalPipe, FormsModule, RouterLink, ButtonModule, TooltipModule],
  template: `
    <section class="wrap">
      <header class="head">
        <div>
          <h1>Estadísticas</h1>
          <p class="muted">Visitas de la página web y solicitudes de reserva que llegan desde ella. Los días se cuentan en hora de Lima.</p>
        </div>
        <p-button icon="pi pi-refresh" [text]="true" [rounded]="true" pTooltip="Actualizar" [loading]="loading()" (onClick)="load()" ariaLabel="Actualizar" />
      </header>

      <div class="period" role="group" aria-label="Período">
        @for (p of presets; track p.key) {
          <button type="button" [class.on]="preset() === p.key" [attr.aria-pressed]="preset() === p.key" (click)="setPreset(p.key)">{{ p.label }}</button>
        }
        @if (preset() === 'custom') {
          <label class="range">Desde <input type="date" [max]="today" [(ngModel)]="customFrom" (change)="applyCustom()" /></label>
          <label class="range">Hasta <input type="date" [max]="today" [(ngModel)]="customTo" (change)="applyCustom()" /></label>
          @if (rangeError()) { <span class="range-err" role="alert"><i class="pi pi-exclamation-circle"></i> {{ rangeError() }}</span> }
        }
      </div>

      <div class="tabs" role="tablist">
        <button role="tab" [class.on]="tab() === 'resumen'" [attr.aria-selected]="tab() === 'resumen'" (click)="setTab('resumen')"><i class="pi pi-chart-line"></i> Resumen</button>
        <button role="tab" [class.on]="tab() === 'embudo'" [attr.aria-selected]="tab() === 'embudo'" (click)="setTab('embudo')"><i class="pi pi-filter"></i> Embudo y categorías</button>
        <button role="tab" [class.on]="tab() === 'solicitudes'" [attr.aria-selected]="tab() === 'solicitudes'" (click)="setTab('solicitudes')">
          <i class="pi pi-inbox"></i> Solicitudes web
          @if ((data()?.kpis?.pending ?? 0) > 0) { <span class="count">{{ data()!.kpis.pending }}</span> }
        </button>
        <button role="tab" [class.on]="tab() === 'promociones'" [attr.aria-selected]="tab() === 'promociones'" (click)="setTab('promociones')"><i class="pi pi-tag"></i> Promociones</button>
      </div>

      @if (error()) {
        <p class="err"><i class="pi pi-times-circle"></i> {{ error() }}</p>
      } @else if (!data()) {
        <p class="muted pad">Cargando…</p>
      } @else {
        @let d = data()!;
        <p class="since">
          <i class="pi pi-info-circle"></i>
          <span>
            {{ day(d.period.from, true) }} – {{ day(d.period.to, true) }} ({{ d.period.days }} día{{ d.period.days === 1 ? '' : 's' }}), comparado con los {{ d.period.days }} días anteriores.
            Las solicitudes web se cuentan desde que existen las reservas online.
            @if (d.measuredSince) { Visitas medidas desde el {{ when(d.measuredSince, true) }} }
            @else { Todavía no se registran visitas: se empiezan a contar desde que alguien abre la página pública. }
          </span>
        </p>
        @if (d.truncated) { <p class="note warn"><i class="pi pi-exclamation-triangle"></i><span>El período tiene demasiados eventos; se muestran los primeros 250 000. Elige un período más corto.</span></p> }

        @switch (tab()) {
          @case ('resumen') {
            <div class="cards">
              <div class="card"><span>Visitas</span><strong>{{ d.kpis.visits | number }}</strong><small [class]="deltaClass(d.kpis.visits, d.previous.visits)">{{ delta(d.kpis.visits, d.previous.visits) }}</small></div>
              <div class="card"><span>Visitantes únicos</span><strong>{{ d.kpis.visitors | number }}</strong><small [class]="deltaClass(d.kpis.visitors, d.previous.visitors)">{{ delta(d.kpis.visitors, d.previous.visitors) }}</small></div>
              <div class="card"><span>Solicitudes de reserva</span><strong>{{ d.kpis.requests | number }}</strong><small [class]="deltaClass(d.kpis.requests, d.previous.requests)">{{ delta(d.kpis.requests, d.previous.requests) }}</small></div>
              <div class="card"><span>Conversión</span><strong>{{ pctText(d.kpis.conversion) }}</strong><small [class]="deltaClass(d.kpis.conversion ?? 0, d.previous.conversion ?? 0)">{{ points(d.kpis.conversion, d.previous.conversion) }}</small><em>Solicitudes ÷ visitas</em></div>
              <div class="card"><span>Confirmadas</span><strong class="gr">{{ d.kpis.confirmed | number }}</strong><small>{{ pctText(d.kpis.confirmRate) }} de las solicitudes</small></div>
              <div class="card"><span>Valor reservado</span><strong>S/ {{ d.kpis.reservedValue | number: '1.2-2' }}</strong><em>Total de las confirmadas. No es dinero cobrado: lo cobrado está en Caja.</em></div>
              <div class="card"><span>Clics a WhatsApp</span><strong>{{ d.kpis.whatsappClicks | number }}</strong><small [class]="deltaClass(d.kpis.whatsappClicks, d.previous.whatsappClicks)">{{ delta(d.kpis.whatsappClicks, d.previous.whatsappClicks) }}</small><em>{{ d.kpis.phoneClicks }} clic(s) al teléfono</em></div>
              <div class="card"><span>Primera atención</span><strong>{{ minutesText(d.kpis.avgAttendMinutes) }}</strong><em>Promedio desde la solicitud hasta la primera acción de recepción</em></div>
            </div>

            <h3>Visitas y solicitudes por día</h3>
            @if (!hasDaily()) {
              <p class="empty-box">Sin visitas ni solicitudes en este período.</p>
            } @else {
              <div class="chart" role="img" [attr.aria-label]="'Visitas y solicitudes por día del ' + d.period.from + ' al ' + d.period.to">
                <div class="yl"><span>{{ maxVisits() }}</span><span>0</span></div>
                <div class="bars" [class.dense]="d.daily.length > 45">
                  @for (x of d.daily; track x.date) {
                    <div class="col" [title]="dayTitle(x)">
                      <div class="bar" [style.height.%]="barPct(x.visits)"></div>
                      @if (x.requests) { <span class="dot" [style.bottom.%]="barPct(x.visits)">{{ x.requests }}</span> }
                    </div>
                  }
                </div>
              </div>
              <div class="xl"><span>{{ day(d.daily[0].date) }}</span><span>{{ day(d.daily[d.daily.length - 1].date) }}</span></div>
              <p class="legend"><span class="lg-bar"></span> Visitas <span class="lg-dot"></span> Solicitudes de ese día (el número)</p>
            }

            <div class="two">
              <div>
                <h3>Dispositivos</h3>
                @if (!d.devices.length) { <p class="empty-box">Sin visitas.</p> }
                @for (x of d.devices; track x.key) {
                  <div class="meter">
                    <div class="mh"><span><i class="pi" [class]="'pi ' + deviceIcon(x.key)"></i> {{ deviceLabel(x.key) }}</span><b>{{ x.visits | number }} · {{ pctText(x.pct) }}</b></div>
                    <div class="track"><div [style.width.%]="x.pct ?? 0"></div></div>
                  </div>
                }
              </div>
              <div>
                <h3>Origen de las visitas</h3>
                @if (!d.sources.length) { <p class="empty-box">Sin visitas.</p> }
                @for (x of d.sources; track x.key) {
                  <div class="meter">
                    <div class="mh"><span>{{ sourceLabel(x.key) }}</span><b>{{ x.visits | number }} · {{ pctText(x.pct) }}@if (x.requests) { · {{ x.requests }} solicitud(es) }</b></div>
                    <div class="track"><div [style.width.%]="x.pct ?? 0"></div></div>
                  </div>
                }
                <p class="hint">WhatsApp y algunas apps no indican de dónde viene el visitante: esas visitas figuran como «Directo». Para medir una campaña comparte el enlace con <code>?utm_source=facebook&amp;utm_campaign=verano</code>.</p>
              </div>
            </div>

            @if (d.campaigns.length) {
              <h3>Campañas y páginas de origen</h3>
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Campaña / página</th><th class="n">Visitas</th><th class="n">Solicitudes</th></tr></thead>
                  <tbody>
                    @for (c of d.campaigns; track c.name) { <tr><td>{{ c.name }}</td><td class="n">{{ c.visits | number }}</td><td class="n">{{ c.requests | number }}</td></tr> }
                  </tbody>
                </table>
              </div>
            }
            <div class="actions"><p-button label="Exportar días (CSV)" icon="pi pi-download" [outlined]="true" size="small" (onClick)="exportDaily()" /></div>
          }

          @case ('embudo') {
            <h3>Recorrido de los visitantes</h3>
            <div class="funnel">
              @for (s of d.funnel; track s.key; let i = $index) {
                <div class="step">
                  <div class="sl"><span>{{ s.label }}</span><b>{{ s.value | number }}</b></div>
                  <div class="track big"><div [class.res]="i >= 4" [style.width.%]="funnelPct(s.value)"></div></div>
                  <small>{{ i === 0 ? 'Base del recorrido' : pctText(s.pct) + ' de las visitas' }}</small>
                </div>
              }
            </div>
            <p class="hint">Los primeros cuatro pasos cuentan visitas (sesiones) de la web; desde «Enviaron solicitud» se cuentan reservas del módulo Reservas con su estado actual.</p>

            <h3>Por categoría</h3>
            @if (!d.categories.length) {
              <p class="empty-box">Ninguna categoría tuvo vistas ni solicitudes en este período.</p>
            } @else {
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr><th>Categoría</th><th class="n">Vistas</th><th class="n">Cotizaron</th><th class="n">Formulario</th><th class="n">Interesados</th><th class="n">Solicitudes</th><th class="n">Confirmadas</th><th class="n">Conversión</th><th class="n">Valor reservado</th></tr>
                  </thead>
                  <tbody>
                    @for (c of d.categories; track c.id) {
                      <tr>
                        <td>{{ c.name }}</td><td class="n">{{ c.views }}</td><td class="n">{{ c.quotes }}</td><td class="n">{{ c.opens }}</td><td class="n">{{ c.interested }}</td>
                        <td class="n">{{ c.requests }}</td><td class="n">{{ c.confirmed }}</td><td class="n">{{ pctText(c.conversion) }}</td>
                        <td class="n">S/ {{ c.reservedValue | number: '1.2-2' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
              <p class="hint">Interesados = visitas que vieron el detalle, cotizaron o abrieron el formulario con esa categoría. Conversión = solicitudes ÷ interesados (puede pasar de 100% si llegan solicitudes de antes de la medición).</p>
            }
          }

          @case ('solicitudes') {
            <div class="chips">
              <span class="chip warn">{{ d.kpis.pending }} tentativa(s)</span>
              <span class="chip ok">{{ d.kpis.confirmed }} confirmada(s)</span>
              <span class="chip">{{ d.kpis.arrived }} llegaron</span>
              <span class="chip">{{ d.kpis.requests - d.kpis.confirmed - d.kpis.pending }} cancelada(s), vencida(s) o no llegaron</span>
            </div>
            @if (!d.requests.length) {
              <p class="empty-box">No llegaron solicitudes desde la web en este período.</p>
            } @else {
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr><th>Reserva</th><th>Recibida</th><th>Cliente</th><th>Categoría</th><th>Llegada</th><th>Estado</th><th>Atención</th><th>Promoción</th><th>Origen</th><th class="n">Total</th></tr>
                  </thead>
                  <tbody>
                    @for (r of d.requests; track r.id) {
                      <tr>
                        <td><a class="lnk" [routerLink]="['/operations/reservas', r.id]">{{ r.code || 'Ver' }}</a></td>
                        <td>{{ when(r.createdAt) }}</td>
                        <td>{{ r.contactName || '—' }}</td>
                        <td>{{ r.category }}</td>
                        <td>{{ when(r.checkInAt) }}</td>
                        <td><span class="st" [class]="'st ' + statusClass(r)">{{ statusLabel(r) }}</span></td>
                        <td>{{ attendText(r) }}</td>
                        <td>{{ r.promotion || '—' }}</td>
                        <td>{{ r.source ? sourceLabel(r.source) : '—' }}</td>
                        <td class="n">{{ r.total === null ? '—' : 'S/ ' + (r.total | number: '1.2-2') }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
              @if (d.requestsTotal > d.requests.length) { <p class="hint">Se muestran las {{ d.requests.length }} más recientes de {{ d.requestsTotal }}.</p> }
              <p class="hint">«Atención» = tiempo hasta la primera acción de un usuario del PMS sobre la reserva (confirmar, editar, cancelar…). El origen solo se conoce para solicitudes enviadas desde que existe esta medición.</p>
              <div class="actions"><p-button label="Exportar solicitudes (CSV)" icon="pi pi-download" [outlined]="true" size="small" (onClick)="exportRequests()" /></div>
            }
          }

          @case ('promociones') {
            @if (!d.promotions.length) {
              <p class="empty-box">Ninguna promoción recibió clics ni solicitudes en este período.</p>
            } @else {
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Promoción</th><th class="n">Clics</th><th class="n">Solicitudes</th><th class="n">Confirmadas</th><th class="n">% confirmadas</th></tr></thead>
                  <tbody>
                    @for (p of d.promotions; track p.name) {
                      <tr><td>{{ p.name }}</td><td class="n">{{ p.clicks }}</td><td class="n">{{ p.requests }}</td><td class="n">{{ p.confirmed }}</td><td class="n">{{ pctText(p.confirmRate) }}</td></tr>
                    }
                  </tbody>
                </table>
              </div>
            }
            <p class="hint">Clics = veces que se pulsó el botón de la promoción en la web. Las solicitudes llegan «por validar»: el descuento lo aplica recepción. Se administran en <a class="lnk" routerLink="/web/promociones-servicios">Promociones y servicios</a>.</p>
          }
        }
      }
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; max-width: 1180px; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
      .head h1 { margin: 0; font-size: 1.4rem; }
      .head p { margin: 0.25rem 0 0.9rem; }
      .muted { color: var(--p-text-muted-color, #94a3b8); }
      .pad { padding: 1rem 0; }
      .period { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; margin-bottom: 0.9rem; }
      .period > button { border: 1px solid var(--p-content-border-color, #334155); background: var(--p-content-background, #1e293b); color: inherit; font: inherit; font-size: 0.85rem; font-weight: 600; padding: 0.4rem 0.8rem; border-radius: 999px; cursor: pointer; }
      .period > button.on { border-color: var(--p-primary-color, #10b981); color: var(--p-primary-color, #10b981); background: color-mix(in srgb, var(--p-primary-color, #10b981) 10%, transparent); }
      .period > button:focus-visible, .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
      .range { display: inline-flex; gap: 0.35rem; align-items: center; font-size: 0.85rem; }
      .range-err { color: #dc2626; font-size: 0.82rem; font-weight: 600; display: inline-flex; gap: 0.3rem; align-items: center; }
      .range input { font: inherit; font-size: 16px; padding: 0.3rem 0.45rem; border-radius: 8px; border: 1px solid var(--p-content-border-color, #334155); background: var(--p-content-background, #1e293b); color: inherit; }
      .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin-bottom: 1rem; }
      .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
      .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
      .count { font-size: 0.7rem; min-width: 1.2rem; padding: 0.05rem 0.4rem; border-radius: 999px; background: #f59e0b; color: #1f1300; text-align: center; }
      .err { color: #ef4444; display: flex; gap: 0.4rem; align-items: center; }
      .since, .note { font-size: 0.82rem; display: flex; gap: 0.45rem; align-items: flex-start; padding: 0.55rem 0.7rem; border-radius: 10px; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.3); margin: 0 0 1rem; }
      .note.warn { background: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.35); }
      .since i, .note i { margin-top: 0.15rem; }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.75rem; }
      .card { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 0.85rem 1rem; display: flex; flex-direction: column; gap: 0.15rem; }
      .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); font-weight: 600; }
      .card strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; }
      .card strong.gr { color: #10b981; }
      .card small { font-size: 0.78rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); }
      .card small.up { color: #10b981; }
      .card small.down { color: #ef4444; }
      .card em { font-style: normal; font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); line-height: 1.35; }
      h3 { margin: 1.4rem 0 0.6rem; font-size: 1rem; }
      .empty-box { padding: 1rem; border: 1px dashed var(--p-content-border-color, #334155); border-radius: 12px; color: var(--p-text-muted-color, #94a3b8); font-size: 0.88rem; margin: 0; }
      .chart { display: flex; gap: 0.5rem; height: 190px; background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 0.9rem 0.9rem 0.6rem; }
      .yl { display: flex; flex-direction: column; justify-content: space-between; font-size: 0.72rem; color: var(--p-text-muted-color, #94a3b8); font-variant-numeric: tabular-nums; text-align: right; min-width: 1.6rem; }
      .bars { flex: 1; display: flex; align-items: stretch; gap: 3px; border-bottom: 1px solid var(--p-content-border-color, #334155); background-image: linear-gradient(to top, rgba(148, 163, 184, 0.12) 1px, transparent 1px); background-size: 100% 50%; }
      .bars.dense { gap: 1px; }
      .col { flex: 1; position: relative; display: flex; align-items: flex-end; min-width: 0; }
      .bar { width: 100%; background: color-mix(in srgb, var(--p-primary-color, #10b981) 70%, transparent); border-radius: 3px 3px 0 0; min-height: 0; }
      .col:hover .bar { background: var(--p-primary-color, #10b981); }
      .dot { position: absolute; left: 50%; transform: translate(-50%, -4px); font-size: 0.66rem; font-weight: 700; background: #f59e0b; color: #1f1300; border-radius: 999px; padding: 0 0.3rem; line-height: 1.2rem; min-width: 1.2rem; text-align: center; }
      .xl { display: flex; justify-content: space-between; font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); padding: 0.3rem 0.9rem 0 2.9rem; }
      .legend { font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); display: flex; gap: 0.4rem; align-items: center; margin: 0.4rem 0 0; }
      .lg-bar { width: 0.8rem; height: 0.8rem; border-radius: 3px; background: var(--p-primary-color, #10b981); display: inline-block; }
      .lg-dot { width: 0.8rem; height: 0.8rem; border-radius: 999px; background: #f59e0b; display: inline-block; margin-left: 0.6rem; }
      .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 0 1.5rem; }
      .meter { margin-bottom: 0.65rem; }
      .mh { display: flex; justify-content: space-between; gap: 0.6rem; font-size: 0.86rem; margin-bottom: 0.25rem; }
      .mh b { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .track { height: 8px; border-radius: 999px; background: rgba(148, 163, 184, 0.16); overflow: hidden; }
      .track > div { height: 100%; background: var(--p-primary-color, #10b981); border-radius: 999px; }
      .track.big { height: 14px; }
      .track > div.res { background: #f59e0b; }
      .hint { font-size: 0.78rem; color: var(--p-text-muted-color, #94a3b8); margin: 0.5rem 0 0; line-height: 1.45; }
      code { font-size: 0.74rem; padding: 0.05rem 0.3rem; border-radius: 5px; background: rgba(148, 163, 184, 0.14); word-break: break-all; }
      .funnel { display: flex; flex-direction: column; gap: 0.7rem; }
      .sl { display: flex; justify-content: space-between; font-size: 0.88rem; margin-bottom: 0.25rem; }
      .sl b { font-variant-numeric: tabular-nums; }
      .step small { font-size: 0.74rem; color: var(--p-text-muted-color, #94a3b8); }
      .table-wrap { overflow-x: auto; border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; }
      table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
      th, td { padding: 0.55rem 0.7rem; text-align: left; white-space: nowrap; }
      th { font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.03em; color: var(--p-text-muted-color, #94a3b8); background: rgba(148, 163, 184, 0.07); }
      tr + tr td, tbody tr td { border-top: 1px solid var(--p-content-border-color, #334155); }
      .n { text-align: right; font-variant-numeric: tabular-nums; }
      .lnk { color: var(--p-primary-color, #10b981); font-weight: 600; text-decoration: none; }
      .lnk:hover { text-decoration: underline; }
      .st { font-size: 0.72rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(148, 163, 184, 0.18); }
      .st.wait { background: rgba(245, 158, 11, 0.16); color: #d97706; }
      .st.ok { background: rgba(16, 185, 129, 0.15); color: #059669; }
      .st.bad { background: rgba(239, 68, 68, 0.13); color: #dc2626; }
      .chips { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-bottom: 0.8rem; }
      .chip { font-size: 0.78rem; font-weight: 700; padding: 0.25rem 0.65rem; border-radius: 999px; background: rgba(148, 163, 184, 0.16); }
      .chip.warn { background: rgba(245, 158, 11, 0.16); color: #d97706; }
      .chip.ok { background: rgba(16, 185, 129, 0.15); color: #059669; }
      .actions { margin-top: 0.9rem; display: flex; justify-content: flex-end; }
      @media (max-width: 640px) {
        .wrap { padding: 0.9rem; }
        .card strong { font-size: 1.3rem; }
        .chart { height: 160px; }
      }
    `,
  ],
})
export class WebEstadisticasComponent implements OnInit {
  private readonly api = inject(WebApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly today = limaToday();
  readonly presets: Array<{ key: Preset; label: string }> = [
    { key: 'today', label: 'Hoy' },
    { key: '7', label: 'Últimos 7 días' },
    { key: '30', label: 'Últimos 30 días' },
    { key: 'month', label: 'Este mes' },
    { key: 'custom', label: 'Elegir fechas' },
  ];
  readonly tab = signal<Tab>('resumen');
  readonly preset = signal<Preset>('30');
  readonly data = signal<WebStats | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly rangeError = signal<string | null>(null);
  customFrom = shiftDay(this.today, -29);
  customTo = this.today;

  readonly maxVisits = computed(() => Math.max(1, ...(this.data()?.daily ?? []).map((x) => x.visits)));
  readonly hasDaily = computed(() => (this.data()?.daily ?? []).some((x) => x.visits || x.requests));

  ngOnInit(): void {
    const q = this.route.snapshot.queryParamMap;
    const t = q.get('tab') as Tab | null;
    if (t && TABS.includes(t)) this.tab.set(t);
    this.load();
  }

  private range(): { from: string; to: string } {
    const t = this.today;
    switch (this.preset()) {
      case 'today': return { from: t, to: t };
      case '7': return { from: shiftDay(t, -6), to: t };
      case 'month': return { from: `${t.slice(0, 8)}01`, to: t };
      case 'custom': return { from: this.customFrom, to: this.customTo };
      default: return { from: shiftDay(t, -29), to: t };
    }
  }

  load(): void {
    const { from, to } = this.range();
    if (!from || !to) return;
    if (from > to) { this.rangeError.set('La fecha «Desde» no puede ser posterior a «Hasta».'); return; }
    this.rangeError.set(null);
    this.loading.set(true);
    this.api.stats(from, to).subscribe({
      next: (r) => { this.data.set(r.data); this.error.set(null); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.error.set(e.error?.error?.message ?? 'No se pudieron cargar las estadísticas.'); this.loading.set(false); },
    });
  }

  setPreset(p: Preset): void {
    this.preset.set(p);
    this.rangeError.set(null);
    if (p !== 'custom') this.load();
  }
  applyCustom(): void {
    if (this.customFrom && this.customTo) this.load();
  }
  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, replaceUrl: true });
  }

  // ── Formatting (es-PE, Lima) ──
  day(d: string, year = false): string {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString('es-PE', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
  }
  when(iso: string, year = false): string {
    return new Date(iso).toLocaleString('es-PE', { timeZone: LIMA, day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' });
  }
  delta(cur: number, prev: number): string {
    if (!prev) return cur ? 'Sin datos del período anterior' : 'Igual que el período anterior';
    const d = Math.round(((cur - prev) / prev) * 100);
    return d === 0 ? 'Igual que el período anterior' : `${d > 0 ? '▲ +' : '▼ '}${d}% vs. período anterior`;
  }
  deltaClass(cur: number, prev: number): string {
    return !prev || cur === prev ? '' : cur > prev ? 'up' : 'down';
  }
  points(cur: number | null, prev: number | null): string {
    if (cur === null || prev === null) return 'Sin comparación';
    const d = Math.round((cur - prev) * 10) / 10;
    return d === 0 ? 'Igual que el período anterior' : `${d > 0 ? '▲ +' : '▼ '}${d} pts vs. período anterior`;
  }
  pctText(v: number | null): string {
    return v === null ? '—' : `${v.toLocaleString('es-PE', { maximumFractionDigits: 1 })}%`;
  }
  minutesText(m: number | null): string {
    if (m === null) return '—';
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h} h ${m % 60} min`;
    return `${Math.round(h / 24)} días`;
  }
  barPct(v: number): number {
    return (v / this.maxVisits()) * 100;
  }
  funnelPct(v: number): number {
    const base = this.data()?.funnel[0]?.value ?? 0;
    return base ? Math.min(100, (v / base) * 100) : 0;
  }
  dayTitle(x: { date: string; visits: number; requests: number; confirmed: number }): string {
    const day = new Date(`${x.date}T12:00:00Z`).toLocaleDateString('es-PE', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
    return `${day}: ${x.visits} visita(s), ${x.requests} solicitud(es), ${x.confirmed} confirmada(s)`;
  }
  sourceLabel(k: string): string { return SOURCE_LABEL[k] ?? k; }
  deviceLabel(k: string): string { return DEVICE_LABEL[k] ?? k; }
  deviceIcon(k: string): string { return DEVICE_ICON[k] ?? 'pi-desktop'; }
  statusLabel(r: WebStatsRequest): string {
    if (r.status === 'PENDING' && !r.attendedAt) return 'Por atender';
    return STATUS_LABEL[r.status] ?? r.status;
  }
  statusClass(r: WebStatsRequest): string {
    if (r.status === 'PENDING') return 'wait';
    if (['CONFIRMED', 'IN_STAY', 'FULFILLED'].includes(r.status)) return 'ok';
    return 'bad';
  }
  attendText(r: WebStatsRequest): string {
    if (r.attendMinutes !== null) return this.minutesText(r.attendMinutes);
    if (r.waitingMinutes !== null) return `Esperando ${this.minutesText(r.waitingMinutes)}`;
    return '—';
  }

  // ── CSV ──
  exportDaily(): void {
    const d = this.data();
    if (!d) return;
    downloadCsv(`estadisticas-web-dias-${d.period.from}-a-${d.period.to}`, ['Fecha', 'Visitas', 'Solicitudes', 'Confirmadas'],
      d.daily.map((x) => [x.date, x.visits, x.requests, x.confirmed]));
  }
  exportRequests(): void {
    const d = this.data();
    if (!d) return;
    const lima = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-PE', { timeZone: LIMA, dateStyle: 'short', timeStyle: 'short' }) : '');
    downloadCsv(`solicitudes-web-${d.period.from}-a-${d.period.to}`,
      ['Reserva', 'Recibida', 'Cliente', 'Categoría', 'Llegada', 'Estado', 'Primera atención (min)', 'Promoción', 'Origen', 'Total'],
      d.requests.map((r) => [
        r.code ?? '', lima(r.createdAt), r.contactName ?? '', r.category, lima(r.checkInAt), this.statusLabel(r),
        r.attendMinutes ?? '', r.promotion ?? '', r.source ? this.sourceLabel(r.source) : '', r.total === null ? '' : r.total.toFixed(2),
      ]));
  }
}
