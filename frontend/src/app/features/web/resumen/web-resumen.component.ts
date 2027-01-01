import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { MessageService } from 'primeng/api';
import { WebApiService, type LaunchStep, type WebAlert, type WebIntegrationState, type WebSummary } from '../services/web-api.service';

type Tab = 'estado' | 'marcha' | 'enlaces' | 'alertas';
const TABS: Tab[] = ['estado', 'marcha', 'enlaces', 'alertas'];

const STEP_ICON: Record<LaunchStep['key'], string> = {
  HOTEL: 'pi-building', DESIGN: 'pi-palette', CATALOG: 'pi-images', BOOKING: 'pi-calendar-plus', WHATSAPP: 'pi-whatsapp',
  PRIVACY: 'pi-shield', LINK: 'pi-share-alt', SEO: 'pi-search', ONLINE: 'pi-globe',
};

const STATE_LABEL: Record<WebIntegrationState, string> = {
  OK: 'Activo',
  OFF: 'Desconectado',
  PENDING: 'Sin publicar',
  NOT_CONFIGURED: 'No configurado',
};

/**
 * WEB Y RESERVAS ONLINE › Resumen (FASE 01). Solo lectura y solo datos reales del PMS:
 * estado general, enlaces públicos y alertas de contenido de la web.
 */
@Component({
  selector: 'app-web-resumen',
  standalone: true,
  imports: [RouterLink, ButtonModule, TooltipModule],
  template: `
    <section class="wrap">
      <header class="head">
        <div>
          <h1>Resumen</h1>
          <p class="muted">Estado de la página web pública de la sucursal, sus enlaces y lo que falta completar.</p>
        </div>
        <p-button icon="pi pi-refresh" [text]="true" [rounded]="true" pTooltip="Actualizar" [loading]="loading()" (onClick)="load()" ariaLabel="Actualizar" />
      </header>

      <div class="tabs" role="tablist">
        <button role="tab" [class.on]="tab() === 'estado'" [attr.aria-selected]="tab() === 'estado'" (click)="setTab('estado')"><i class="pi pi-chart-bar"></i> Estado general</button>
        <button role="tab" [class.on]="tab() === 'marcha'" [attr.aria-selected]="tab() === 'marcha'" (click)="setTab('marcha')">
          <i class="pi pi-flag"></i> Puesta en marcha
          @if (data(); as d0) { <span class="count" [class.done]="!launchPending()">{{ launchDone() }}/{{ d0.launch.length }}</span> }
        </button>
        <button role="tab" [class.on]="tab() === 'enlaces'" [attr.aria-selected]="tab() === 'enlaces'" (click)="setTab('enlaces')"><i class="pi pi-link"></i> Enlaces públicos</button>
        <button role="tab" [class.on]="tab() === 'alertas'" [attr.aria-selected]="tab() === 'alertas'" (click)="setTab('alertas')">
          <i class="pi pi-exclamation-triangle"></i> Alertas
          @if (alertCount() > 0) { <span class="count">{{ alertCount() }}</span> }
        </button>
      </div>

      @if (error()) {
        <p class="err"><i class="pi pi-times-circle"></i> {{ error() }}</p>
      } @else if (!data()) {
        <p class="muted pad">Cargando…</p>
      } @else {
        @let d = data()!;
        @switch (tab()) {
          @case ('estado') {
            <div class="pub" [class.ok]="d.web.published" [class.warn]="d.web.branchActive && d.web.status === 'MAINTENANCE'">
              <i class="pi" [class.pi-globe]="d.web.published" [class.pi-wrench]="d.web.branchActive && d.web.status === 'MAINTENANCE'" [class.pi-eye-slash]="!d.web.published && d.web.status !== 'MAINTENANCE'"></i>
              <div>
                <strong>{{ !d.web.branchActive ? 'Web no publicada' : 'Web ' + d.web.statusLabel.toLowerCase() }}</strong>
                <small>{{ pubDetail(d) }}</small>
              </div>
              <a class="fix" routerLink="/web/configuracion">Configuración <i class="pi pi-arrow-right"></i></a>
            </div>

            <div class="cards">
              <div class="card"><span>Categorías registradas</span><strong>{{ d.totals.categories }}</strong><small>Tipos de habitación de la sucursal</small></div>
              <div class="card"><span>Categorías visibles en la web</span><strong class="gr">{{ d.totals.categoriesVisible }}</strong><small>{{ d.web.catalogPublished ? 'Publicadas y activas' : 'Categorías activas' }}</small></div>
              <div class="card"><span>Habitaciones registradas</span><strong>{{ d.totals.rooms }}</strong><small>Todas las habitaciones</small></div>
              <div class="card"><span>Habitaciones visibles en la web</span><strong class="gr">{{ d.totals.roomsVisible }}</strong><small>{{ d.web.catalogPublished ? 'Según el catálogo publicado' : 'De categorías activas' }}</small></div>
            </div>
            <p class="note"><i class="pi pi-info-circle"></i><span>
              @if (d.web.catalogPublished) { La web muestra lo publicado en <a routerLink="/web/catalogo">Catálogo web</a>: categorías y habitaciones publicadas que además estén activas en el PMS. Lo desactivado en el PMS nunca se vende. }
              @else { Todavía no hay un catálogo publicado: la web muestra todas las categorías <b>activas</b> y sus habitaciones. Elige qué mostrar en <a routerLink="/web/catalogo">Catálogo web</a>. }
            </span></p>

            <h3>Integraciones</h3>
            <div class="integ">
              @for (i of d.integrations; track i.key) {
                <a class="row" [routerLink]="i.route">
                  <div><strong>{{ i.label }}</strong><small>{{ i.detail }}</small></div>
                  <span class="st" [class]="'st ' + i.state">{{ stateLabel(i.state) }}</span>
                </a>
              }
            </div>
          }
          @case ('marcha') {
            <div class="lhead" [class.ok]="!requiredPending()">
              <i class="pi" [class.pi-check-circle]="!requiredPending()" [class.pi-flag]="requiredPending()"></i>
              <div>
                <strong>{{ requiredPending() ? 'Faltan ' + requiredPending() + ' paso(s) obligatorio(s) para lanzar la web' : 'La web está lista para anunciarse' }}</strong>
                <small>{{ launchDone() }} de {{ d.launch.length }} pasos completos. Cada paso se marca solo con los datos reales de {{ d.branch.name }}.</small>
              </div>
            </div>
            <div class="bar" role="progressbar" [attr.aria-valuenow]="launchDone()" aria-valuemin="0" [attr.aria-valuemax]="d.launch.length">
              <span [style.width.%]="d.launch.length ? (launchDone() * 100) / d.launch.length : 0"></span>
            </div>
            <ol class="steps">
              @for (s of d.launch; track s.key) {
                <li class="step" [class.done]="s.done">
                  <span class="mark" [attr.aria-label]="s.done ? 'Completo' : 'Pendiente'"><i [class]="s.done ? 'pi pi-check' : 'pi ' + stepIcon(s)"></i></span>
                  <div class="sb">
                    <div class="st1"><strong>{{ s.label }}</strong>
                      <span class="tag" [class.req]="s.required && !s.done" [class.ok]="s.done">{{ s.done ? 'Listo' : s.required ? 'Obligatorio' : 'Recomendado' }}</span>
                    </div>
                    <small>{{ s.detail }}</small>
                  </div>
                  <a class="fix" [routerLink]="s.route" [queryParams]="s.tab ? { tab: s.tab } : null">{{ s.done ? 'Ver' : 'Completar' }} <i class="pi pi-arrow-right"></i></a>
                </li>
              }
            </ol>
            <p class="note"><i class="pi pi-info-circle"></i><span>Antes de anunciar la web, ábrela en un celular y envía una solicitud de prueba; luego cancélala desde Reservas. Si vas a activar «La dirección principal muestra la web», avisa antes al personal: el inicio de sesión quedará en <b>/login</b>.</span></p>
          }
          @case ('enlaces') {
            @if (!d.web.published) {
              <p class="note warn"><i class="pi pi-exclamation-triangle"></i><span>{{ pubDetail(d) }}</span></p>
            }
            <div class="links">
              @if (d.web.shortPath) {
                <div class="link">
                  <div class="lt"><i class="pi pi-share-alt"></i><div><strong>Enlace corto para compartir</strong><small>Muestra foto, título y descripción al compartirlo por WhatsApp o redes.</small></div></div>
                  <code>{{ origin + d.web.shortPath }}</code>
                  <div class="la">
                    <p-button label="Copiar" icon="pi pi-copy" [outlined]="true" size="small" (onClick)="copy(origin + d.web.shortPath)" />
                    <a class="open" [href]="origin + d.web.shortPath" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Abrir</a>
                  </div>
                </div>
              } @else {
                <p class="note"><i class="pi pi-share-alt"></i><span>Crea un enlace corto para compartir (por ejemplo <b>/w/rizzos</b>) en <a routerLink="/web/configuracion" [queryParams]="{ tab: 'enlaces' }">Configuración › Enlaces y dominio</a>.</span></p>
              }
              <div class="link">
                <div class="lt"><i class="pi pi-home"></i><div><strong>Página principal</strong><small>Presentación del hotel, servicios y habitaciones con disponibilidad.</small></div></div>
                <code>{{ origin + d.web.publicPath }}</code>
                <div class="la">
                  <p-button label="Copiar" icon="pi pi-copy" [outlined]="true" size="small" (onClick)="copy(origin + d.web.publicPath)" />
                  <a class="open" [href]="origin + d.web.publicPath" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Abrir</a>
                </div>
              </div>
              <div class="link">
                <div class="lt"><i class="pi pi-th-large"></i><div><strong>Catálogo de habitaciones y tarifas</strong><small>Categorías activas con sus atributos y tarifas.</small></div></div>
                <code>{{ origin + d.web.roomsPath }}</code>
                <div class="la">
                  <p-button label="Copiar" icon="pi pi-copy" [outlined]="true" size="small" (onClick)="copy(origin + d.web.roomsPath)" />
                  <a class="open" [href]="origin + d.web.roomsPath" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Abrir</a>
                </div>
              </div>
            </div>
          }
          @case ('alertas') {
            @if (!d.alerts.length) {
              <p class="empty"><i class="pi pi-check-circle"></i> Sin alertas: el contenido visible en la web está completo.</p>
            } @else {
              <div class="alerts">
                @for (a of d.alerts; track a.kind) {
                  <div class="alert" [class]="'alert ' + a.severity">
                    <div class="ah">
                      <i class="pi" [class]="'pi ' + icon(a)"></i>
                      <div><strong>{{ a.title }}</strong><small>{{ a.detail }}</small></div>
                      <a class="fix" [routerLink]="a.route">Corregir <i class="pi pi-arrow-right"></i></a>
                    </div>
                    @if (a.items?.length) {
                      <ul>
                        @for (it of shown(a); track $index) { <li>{{ it }}</li> }
                      </ul>
                      @if ((a.items?.length ?? 0) > LIMIT) {
                        <button class="more" (click)="toggle(a.kind)">{{ expanded().has(a.kind) ? 'Ver menos' : 'Ver las ' + a.items!.length }}</button>
                      }
                    }
                  </div>
                }
              </div>
            }
          }
        }
      }
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; max-width: 1000px; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
      .head h1 { margin: 0; font-size: 1.4rem; }
      .head p { margin: 0.25rem 0 1rem; }
      .muted { color: var(--p-text-muted-color, #94a3b8); }
      .pad { padding: 1rem 0; }
      .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin-bottom: 1.1rem; }
      .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
      .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
      .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
      .count.done { background: #10b981; color: #022c1e; }
      .lhead { display: flex; gap: 0.8rem; align-items: center; padding: 0.85rem 1rem; border-radius: 12px; border: 1px solid rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.1); }
      .lhead.ok { border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.08); }
      .lhead > i { font-size: 1.5rem; color: #f59e0b; }
      .lhead.ok > i { color: #10b981; }
      .lhead strong { display: block; }
      .lhead small { color: var(--p-text-muted-color, #94a3b8); font-size: 0.8rem; }
      .bar { height: 6px; border-radius: 999px; background: rgba(148, 163, 184, 0.18); margin: 0.75rem 0 1rem; overflow: hidden; }
      .bar span { display: block; height: 100%; background: #10b981; border-radius: 999px; transition: width 0.3s; }
      .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; overflow: hidden; }
      .step { display: flex; gap: 0.8rem; align-items: center; padding: 0.75rem 1rem; background: var(--p-content-background, #1e293b); }
      .step + .step { border-top: 1px solid var(--p-content-border-color, #334155); }
      .mark { flex: none; width: 2rem; height: 2rem; border-radius: 999px; display: grid; place-items: center; background: rgba(148, 163, 184, 0.15); color: var(--p-text-muted-color, #94a3b8); }
      .step.done .mark { background: rgba(16, 185, 129, 0.18); color: #10b981; }
      .sb { flex: 1; min-width: 0; }
      .st1 { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
      .sb small { display: block; color: var(--p-text-muted-color, #94a3b8); font-size: 0.8rem; margin-top: 0.1rem; }
      .tag { font-size: 0.68rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; background: rgba(148, 163, 184, 0.18); color: var(--p-text-muted-color, #94a3b8); }
      .tag.req { background: rgba(245, 158, 11, 0.16); color: #f59e0b; }
      .tag.ok { background: rgba(16, 185, 129, 0.15); color: #10b981; }
      @media (max-width: 560px) {
        .step { flex-wrap: wrap; align-items: flex-start; }
        .sb { flex: 1 1 calc(100% - 3rem); }
        .step .fix { margin-left: 2.8rem; }
      }
      .count { font-size: 0.7rem; min-width: 1.2rem; padding: 0.05rem 0.4rem; border-radius: 999px; background: #f59e0b; color: #1f1300; text-align: center; }
      .err { color: #ef4444; display: flex; gap: 0.4rem; align-items: center; }
      .pub { display: flex; gap: 0.8rem; align-items: center; padding: 0.85rem 1rem; border-radius: 12px; border: 1px solid rgba(239, 68, 68, 0.4); background: rgba(239, 68, 68, 0.08); margin-bottom: 1rem; }
      .pub.ok { border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.08); }
      .pub.warn { border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.1); }
      .pub.warn > i { color: #f59e0b; }
      .pub > div { flex: 1; }
      .note a { color: var(--p-primary-color, #10b981); font-weight: 600; }
      .pub > i { font-size: 1.5rem; color: #ef4444; }
      .pub.ok > i { color: #10b981; }
      .pub strong, .integ strong, .link strong, .ah strong { display: block; }
      .pub small, .integ small, .link small, .ah small, .card small { color: var(--p-text-muted-color, #94a3b8); font-size: 0.8rem; }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0.75rem; }
      .card { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.2rem; }
      .card span { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); font-weight: 600; }
      .card strong { font-size: 1.7rem; font-variant-numeric: tabular-nums; }
      .card strong.gr { color: #10b981; }
      .note { margin: 0.9rem 0; font-size: 0.83rem; display: flex; gap: 0.45rem; align-items: flex-start; padding: 0.55rem 0.7rem; border-radius: 10px; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.3); }
      .note.warn { background: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.35); }
      h3 { margin: 1.3rem 0 0.6rem; font-size: 1rem; }
      .integ { display: flex; flex-direction: column; border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; overflow: hidden; }
      .integ .row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.7rem 1rem; color: inherit; text-decoration: none; background: var(--p-content-background, #1e293b); }
      .integ .row + .row { border-top: 1px solid var(--p-content-border-color, #334155); }
      .integ .row:hover { background: rgba(148, 163, 184, 0.08); }
      .st { font-size: 0.72rem; font-weight: 700; padding: 0.18rem 0.6rem; border-radius: 999px; white-space: nowrap; }
      .st.OK { background: rgba(16, 185, 129, 0.15); color: #10b981; }
      .st.OFF { background: rgba(239, 68, 68, 0.15); color: #ef4444; }
      .st.PENDING { background: rgba(245, 158, 11, 0.15); color: #f59e0b; }
      .st.NOT_CONFIGURED { background: rgba(148, 163, 184, 0.18); color: var(--p-text-muted-color, #94a3b8); }
      .links { display: flex; flex-direction: column; gap: 0.75rem; }
      .link { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1rem; display: flex; flex-direction: column; gap: 0.6rem; }
      .lt { display: flex; gap: 0.7rem; align-items: flex-start; }
      .lt > i { font-size: 1.2rem; color: var(--p-primary-color, #10b981); margin-top: 0.15rem; }
      code { font-size: 0.82rem; padding: 0.45rem 0.6rem; border-radius: 8px; background: rgba(148, 163, 184, 0.1); overflow-x: auto; white-space: nowrap; }
      .la { display: flex; gap: 0.5rem; align-items: center; }
      .open { display: inline-flex; gap: 0.35rem; align-items: center; font-size: 0.85rem; font-weight: 600; color: var(--p-primary-color, #10b981); text-decoration: none; padding: 0.35rem 0.7rem; }
      .open:hover { text-decoration: underline; }
      .empty { display: flex; gap: 0.5rem; align-items: center; color: #10b981; font-weight: 600; }
      .alerts { display: flex; flex-direction: column; gap: 0.75rem; }
      .alert { border: 1px solid var(--p-content-border-color, #334155); border-left-width: 4px; border-radius: 10px; padding: 0.8rem 1rem; background: var(--p-content-background, #1e293b); }
      .alert.critical { border-left-color: #ef4444; }
      .alert.warning { border-left-color: #f59e0b; }
      .alert.info { border-left-color: #3b82f6; }
      .ah { display: flex; gap: 0.7rem; align-items: flex-start; }
      .ah > div { flex: 1; }
      .ah > i { font-size: 1.1rem; margin-top: 0.15rem; }
      .alert.critical .ah > i { color: #ef4444; }
      .alert.warning .ah > i { color: #f59e0b; }
      .alert.info .ah > i { color: #3b82f6; }
      .fix { font-size: 0.83rem; font-weight: 600; color: var(--p-primary-color, #10b981); text-decoration: none; white-space: nowrap; display: inline-flex; gap: 0.3rem; align-items: center; }
      ul { margin: 0.55rem 0 0 1.9rem; padding-left: 1rem; font-size: 0.85rem; line-height: 1.6; }
      .more { margin: 0.3rem 0 0 1.9rem; background: none; border: 0; padding: 0; color: var(--p-primary-color, #10b981); font: inherit; font-size: 0.82rem; font-weight: 600; cursor: pointer; }
    `,
  ],
})
export class WebResumenComponent implements OnInit {
  private readonly api = inject(WebApiService);
  private readonly messages = inject(MessageService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly LIMIT = 8;
  readonly origin = window.location.origin;
  readonly tab = signal<Tab>('estado');
  readonly data = signal<WebSummary | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly expanded = signal<Set<string>>(new Set());
  readonly alertCount = computed(() => this.data()?.alerts.length ?? 0);
  readonly launchDone = computed(() => this.data()?.launch.filter((s) => s.done).length ?? 0);
  readonly launchPending = computed(() => this.data()?.launch.filter((s) => !s.done).length ?? 0);
  readonly requiredPending = computed(() => this.data()?.launch.filter((s) => s.required && !s.done).length ?? 0);

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t && TABS.includes(t)) this.tab.set(t);
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.api.summary().subscribe({
      next: (r) => { this.data.set(r.data); this.error.set(null); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.error.set(e.error?.error?.message ?? 'No se pudo cargar el resumen.'); this.loading.set(false); },
    });
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, replaceUrl: true });
  }

  pubDetail(d: WebSummary): string {
    if (!d.web.branchActive) return 'La sucursal está inactiva: la página pública no se muestra.';
    if (d.web.status === 'MAINTENANCE') return 'La web muestra un aviso de mantenimiento con el botón de WhatsApp.';
    if (d.web.status === 'OFF') return 'La web está desactivada: la página muestra «no disponible».';
    return `La página pública de ${d.branch.name} está accesible.${d.web.bookingPaused ? ' Las solicitudes de reserva están pausadas.' : ''}`;
  }

  stepIcon(s: LaunchStep): string {
    return STEP_ICON[s.key];
  }

  stateLabel(s: WebIntegrationState): string {
    return STATE_LABEL[s];
  }

  icon(a: WebAlert): string {
    return { PHOTO: 'pi-image', DESCRIPTION: 'pi-align-left', RATE: 'pi-dollar', CONFIG: 'pi-cog', OFFERS_HIDDEN: 'pi-eye-slash', OFFERS_ENDING: 'pi-clock', OFFERS_TEXT: 'pi-align-left' }[a.kind];
  }

  shown(a: WebAlert): string[] {
    const items = a.items ?? [];
    return this.expanded().has(a.kind) ? items : items.slice(0, this.LIMIT);
  }

  toggle(kind: string): void {
    const s = new Set(this.expanded());
    if (s.has(kind)) s.delete(kind);
    else s.add(kind);
    this.expanded.set(s);
  }

  copy(text: string): void {
    void navigator.clipboard?.writeText(text);
    this.messages.add({ severity: 'info', summary: 'Copiado', detail: 'Enlace copiado al portapapeles.' });
  }
}
