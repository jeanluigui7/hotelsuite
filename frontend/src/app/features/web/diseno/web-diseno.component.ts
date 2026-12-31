import { Component, HostListener, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FONT_FAMILIES, fontsHref } from '../site-model';
import { MediaPickerComponent, MediaPickerService } from './media-picker.component';
import { WebPreviewComponent } from './preview.component';
import { PublicationBarComponent } from './publication-bar.component';
import { TabBibliotecaComponent } from './tab-biblioteca.component';
import { TabIdentidadComponent } from './tab-identidad.component';
import { TabNavegacionComponent } from './tab-navegacion.component';
import { TabPortadaComponent } from './tab-portada.component';
import { TabSeccionesComponent } from './tab-secciones.component';
import { WebDesignStore } from './web-design.store';

type Tab = 'identidad' | 'portada' | 'secciones' | 'biblioteca' | 'navegacion';
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'identidad', label: 'Identidad visual', icon: 'pi pi-palette' },
  { key: 'portada', label: 'Portada', icon: 'pi pi-image' },
  { key: 'secciones', label: 'Secciones', icon: 'pi pi-th-large' },
  { key: 'biblioteca', label: 'Biblioteca multimedia', icon: 'pi pi-images' },
  { key: 'navegacion', label: 'Navegación', icon: 'pi pi-bars' },
];
const ADMIN_FONTS_ID = 'web-admin-fonts';

/**
 * WEB Y RESERVAS ONLINE › Diseño y contenido (FASE 02). Edits a DRAFT of the public web; only
 * «Publicar» changes what visitors see. Every save/publication records user and date.
 */
@Component({
  selector: 'app-web-diseno',
  standalone: true,
  imports: [
    RouterLink, PublicationBarComponent,
    TabIdentidadComponent, TabPortadaComponent, TabSeccionesComponent, TabBibliotecaComponent, TabNavegacionComponent,
    MediaPickerComponent, WebPreviewComponent,
  ],
  providers: [WebDesignStore, MediaPickerService],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Diseño y contenido</h1>
          <p class="muted">Administra la página web pública de la sucursal. Los cambios se guardan como borrador y solo se ven en la web al publicarlos. Enlaces públicos en <a routerLink="/web/resumen" [queryParams]="{ tab: 'enlaces' }">Resumen</a>.</p>
        </div>
      </header>

      @if (store.state()) {
        <app-publication-bar (preview)="openPreview($event)" />

        <div class="tabs" role="tablist">
          @for (t of TABS; track t.key) {
            <button type="button" role="tab" [attr.aria-selected]="tab() === t.key" [class.on]="tab() === t.key" (click)="setTab(t.key)"><i [class]="t.icon"></i> {{ t.label }}
              @if (t.key === 'biblioteca') { <span class="cnt">{{ store.media().length }}</span> }
            </button>
          }
        </div>

        @switch (tab()) {
          @case ('identidad') { <app-tab-identidad /> }
          @case ('portada') { <app-tab-portada (preview)="openPreview($event)" /> }
          @case ('secciones') { <app-tab-secciones /> }
          @case ('biblioteca') { <app-tab-biblioteca /> }
          @case ('navegacion') { <app-tab-navegacion /> }
        }
      } @else {
        <p class="muted">@if (store.loading()) { <i class="pi pi-spin pi-spinner"></i> Cargando… } @else { No se pudo cargar la configuración web. }</p>
      }
    </section>

    <app-media-picker />
    @if (preview(); as dev) { <app-web-preview [initialDevice]="dev" (closed)="preview.set(null)" /> }

  `,
  styles: [`
    .cat-head a { color: var(--p-primary-color, #10b981); font-weight: 600; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin-bottom: 1.1rem; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .cnt { font-size: 0.68rem; background: rgba(148,163,184,0.2); border-radius: 999px; padding: 0 0.45rem; }
  `],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss', './diseno.styles.scss'],
})
export class WebDisenoComponent implements OnInit, OnDestroy {
  readonly store = inject(WebDesignStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly TABS = TABS;
  readonly tab = signal<Tab>('identidad');
  readonly preview = signal<'desktop' | 'mobile' | null>(null);

  readonly title = computed(() => TABS.find((t) => t.key === this.tab())?.label ?? '');

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t && TABS.some((x) => x.key === t)) this.tab.set(t);
    this.store.load();
    // Fonts for the typography samples (admin only; the public page loads just the chosen ones).
    if (!document.getElementById(ADMIN_FONTS_ID)) {
      const link = document.createElement('link');
      link.id = ADMIN_FONTS_ID;
      link.rel = 'stylesheet';
      link.href = fontsHref([...FONT_FAMILIES]);
      document.head.appendChild(link);
    }
  }

  ngOnDestroy(): void {
    document.getElementById(ADMIN_FONTS_ID)?.remove();
  }

  /** Browser close/reload with unsaved edits. */
  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(ev: BeforeUnloadEvent): void {
    if (this.store.dirty()) ev.preventDefault();
  }

  /** Route guard: leaving the editor with unsaved edits. */
  canLeave(): boolean {
    return !this.store.dirty() || window.confirm('Tienes cambios sin guardar en el borrador de la web. ¿Salir sin guardarlos?');
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  openPreview(dev: 'desktop' | 'mobile'): void {
    this.preview.set(dev);
  }
}

/** canDeactivate guard for the «diseno» route. */
export const canLeaveDiseno = (component: WebDisenoComponent): boolean => component.canLeave();
