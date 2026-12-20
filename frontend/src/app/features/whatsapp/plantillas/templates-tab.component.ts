import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { ConfirmationService, MessageService } from 'primeng/api';
import {
  WaLibraryApiService,
  type TemplateCategory,
  type TemplateVariable,
  type WaTemplate,
} from '../services/wa-library-api.service';
import { WaTemplateEditorComponent } from './template-editor.component';

const CONTEXT_LABEL: Record<string, string> = { BOTH: 'Con y sin estadía', ACTIVE: 'Con estadía activa', INACTIVE: 'Sin estadía activa' };

/** Pestaña «Plantillas»: biblioteca con búsqueda, filtro por categoría y gestión de categorías. */
@Component({
  selector: 'app-wa-templates-tab',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, InputTextModule, SelectModule, ToggleSwitchModule, WaTemplateEditorComponent],
  template: `
    @if (editing(); as e) {
      <app-wa-template-editor [template]="e.t" [categories]="categories()" [variables]="variables()" [defaultCategoryId]="categoryId" (closed)="onEditorClosed($event)" />
    }

    <div class="toolbar">
      <span class="search">
        <i class="pi pi-search"></i>
        <input pInputText [(ngModel)]="q" (ngModelChange)="reloadSoon()" placeholder="Buscar plantilla" aria-label="Buscar plantilla" />
      </span>
      <p-select [options]="categoryOptions()" optionLabel="name" optionValue="id" [(ngModel)]="categoryId" (ngModelChange)="load()" placeholder="Todas las categorías" [showClear]="true" class="cat" />
      <p-select [options]="statusOptions" optionLabel="label" optionValue="value" [(ngModel)]="status" (ngModelChange)="load()" class="st" />
      <span class="grow"></span>
      <p-button label="Categorías" icon="pi pi-tags" severity="secondary" [outlined]="true" (onClick)="catsOpen = true" />
      <p-button label="Nueva plantilla" icon="pi pi-plus" (onClick)="editing.set({ t: null })" />
    </div>

    @if (loading()) {
      <p class="muted">Cargando…</p>
    } @else if (!templates().length) {
      <div class="empty">
        <i class="pi pi-images"></i>
        <p>{{ q || categoryId || status !== 'all' ? 'No hay plantillas con estos filtros.' : 'Aún no hay plantillas. Crea la primera: fotos de habitaciones, cartilla de productos, ubicación, medios de pago…' }}</p>
      </div>
    } @else {
      <div class="cards">
        @for (t of templates(); track t.id) {
          <article class="card" [class.inactive]="!t.active">
            <header>
              <div class="t-name">
                <strong>{{ t.name }}</strong>
                @if (t.description) { <small>{{ t.description }}</small> }
              </div>
              <p-toggleswitch [ngModel]="t.active" (ngModelChange)="toggle(t, $event)" [attr.aria-label]="t.active ? 'Desactivar' : 'Activar'" />
            </header>
            <div class="tags">
              <span class="tag cat">{{ t.category?.name || 'Sin categoría' }}</span>
              <span class="tag ctx">{{ ctxLabel(t.context) }}</span>
              @if (!t.active) { <span class="tag off">Inactiva</span> }
            </div>
            <p class="body">{{ t.body || '— Sin texto —' }}</p>
            <div class="cnt">
              @if (images(t)) { <span><i class="pi pi-image"></i> {{ images(t) }}</span> }
              @if (docs(t)) { <span><i class="pi pi-file"></i> {{ docs(t) }}</span> }
              <span class="when">Actualizada {{ when(t.updatedAt) }}</span>
            </div>
            <footer>
              <button type="button" (click)="editing.set({ t })"><i class="pi pi-pencil"></i> Editar</button>
              <button type="button" (click)="duplicate(t)"><i class="pi pi-copy"></i> Duplicar</button>
              <button type="button" class="del" (click)="remove(t)"><i class="pi pi-trash"></i> Eliminar</button>
            </footer>
          </article>
        }
      </div>
    }

    <p-dialog [(visible)]="catsOpen" [modal]="true" header="Categorías de plantillas" [style]="{ width: '520px', maxWidth: '95vw' }" [contentStyle]="{ maxHeight: '65vh', overflowY: 'auto' }">
      <p class="muted small">Organiza la biblioteca. Una categoría inactiva oculta sus plantillas y atajos en el chat.</p>
      <ul class="cats">
        @for (c of categories(); track c.id) {
          <li>
            <input pInputText [(ngModel)]="c.name" maxlength="80" (blur)="saveCategory(c)" (keydown.enter)="saveCategory(c)" [attr.aria-label]="'Nombre de ' + c.name" />
            <small>{{ c.templates }} plantilla(s)</small>
            <p-toggleswitch [(ngModel)]="c.active" (ngModelChange)="saveCategory(c)" />
            <button type="button" class="del" (click)="removeCategory(c)" [disabled]="c.templates > 0" [title]="c.templates ? 'Tiene plantillas' : 'Eliminar'" aria-label="Eliminar categoría"><i class="pi pi-trash"></i></button>
          </li>
        }
      </ul>
      <div class="new-cat">
        <input pInputText [(ngModel)]="newCat" maxlength="80" placeholder="Nueva categoría" (keydown.enter)="addCategory()" />
        <p-button label="Agregar" icon="pi pi-plus" [disabled]="newCat.trim().length < 2" (onClick)="addCategory()" />
      </div>
    </p-dialog>
  `,
  styles: [
    `
      .toolbar { display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; margin-bottom: 1rem; }
      .search { position: relative; display: inline-flex; align-items: center; }
      .search .pi { position: absolute; left: 0.7rem; color: var(--p-text-muted-color); font-size: 0.85rem; }
      .search input { padding-left: 2rem; width: 240px; }
      .cat { min-width: 200px; }
      .st { min-width: 140px; }
      .grow { flex: 1; }
      .muted { color: var(--p-text-muted-color); }
      .small { font-size: 0.82rem; margin-top: 0; }
      .empty { text-align: center; padding: 2.5rem 1rem; color: var(--p-text-muted-color); border: 1px dashed var(--p-content-border-color, #cbd5e1); border-radius: 12px; }
      .empty .pi { font-size: 2rem; color: #25d366; }
      .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 0.8rem; }
      .card { border: 1px solid var(--p-content-border-color, #e2e8f0); background: var(--p-content-background, transparent); border-radius: 12px; padding: 0.8rem 0.9rem; display: flex; flex-direction: column; gap: 0.5rem; }
      .card.inactive { opacity: 0.65; }
      .card header { display: flex; justify-content: space-between; gap: 0.5rem; align-items: flex-start; }
      .t-name { display: flex; flex-direction: column; min-width: 0; }
      .t-name strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .t-name small { color: var(--p-text-muted-color); font-size: 0.78rem; }
      .tags { display: flex; gap: 0.3rem; flex-wrap: wrap; }
      .tag { font-size: 0.7rem; border-radius: 999px; padding: 0.1rem 0.5rem; }
      .tag.cat { background: rgba(37, 211, 102, 0.12); color: #16a34a; }
      .tag.ctx { background: rgba(59, 130, 246, 0.12); color: #3b82f6; }
      .tag.off { background: rgba(148, 163, 184, 0.2); color: var(--p-text-muted-color); }
      .body { margin: 0; font-size: 0.82rem; color: var(--p-text-muted-color); white-space: pre-wrap; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
      .cnt { display: flex; gap: 0.7rem; font-size: 0.75rem; color: var(--p-text-muted-color); align-items: center; }
      .cnt .pi { font-size: 0.75rem; }
      .when { margin-left: auto; }
      .card footer { display: flex; gap: 0.3rem; border-top: 1px solid var(--p-content-border-color, #e2e8f0); padding-top: 0.45rem; }
      .card footer button, .cats .del { background: none; border: 0; cursor: pointer; color: var(--p-text-muted-color); font: inherit; font-size: 0.8rem; padding: 0.3rem 0.45rem; border-radius: 7px; display: inline-flex; gap: 0.3rem; align-items: center; }
      .card footer button:hover { color: var(--p-text-color); background: rgba(148, 163, 184, 0.12); }
      .card footer .del { margin-left: auto; }
      .del:hover { color: #ef4444 !important; }
      .del:disabled { opacity: 0.35; cursor: not-allowed; }
      button:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      .cats { list-style: none; margin: 0 0 0.8rem; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
      .cats li { display: flex; gap: 0.5rem; align-items: center; }
      .cats input { flex: 1; min-width: 0; }
      .cats small { color: var(--p-text-muted-color); font-size: 0.72rem; white-space: nowrap; }
      .new-cat { display: flex; gap: 0.5rem; }
      .new-cat input { flex: 1; }
      @media (max-width: 640px) { .search input { width: 100%; } .search, .cat, .st { flex: 1 1 100%; } .grow { display: none; } }
    `,
  ],
})
export class WaTemplatesTabComponent implements OnInit {
  private readonly api = inject(WaLibraryApiService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);

  readonly templates = signal<WaTemplate[]>([]);
  readonly categories = signal<TemplateCategory[]>([]);
  readonly variables = signal<TemplateVariable[]>([]);
  readonly loading = signal(true);
  readonly editing = signal<{ t: WaTemplate | null } | null>(null);
  readonly categoryOptions = computed(() => this.categories());
  readonly statusOptions = [
    { value: 'all', label: 'Todas' },
    { value: 'active', label: 'Activas' },
    { value: 'inactive', label: 'Inactivas' },
  ];

  q = '';
  categoryId: string | null = null;
  status: 'all' | 'active' | 'inactive' = 'all';
  catsOpen = false;
  newCat = '';
  private timer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    this.loadCategories();
    this.api.variables().subscribe({ next: (r) => this.variables.set(r.data ?? []) });
    this.load();
  }

  private err(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback });
  }

  load(): void {
    this.api.templates({ q: this.q, categoryId: this.categoryId ?? undefined, status: this.status }).subscribe({
      next: (r) => {
        this.templates.set(r.data ?? []);
        this.loading.set(false);
      },
      error: (e: HttpErrorResponse) => {
        this.loading.set(false);
        this.err(e, 'No se pudieron cargar las plantillas.');
      },
    });
  }

  reloadSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.load(), 300);
  }

  loadCategories(): void {
    this.api.categories().subscribe({ next: (r) => this.categories.set(r.data ?? []) });
  }

  ctxLabel(c: string): string {
    return CONTEXT_LABEL[c] ?? c;
  }
  images(t: WaTemplate): number {
    return t.assets.filter((a) => a.type === 'IMAGE').length;
  }
  docs(t: WaTemplate): number {
    return t.assets.filter((a) => a.type !== 'IMAGE').length;
  }
  when(iso: string): string {
    return new Date(iso).toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
  }

  onEditorClosed(changed: boolean): void {
    this.editing.set(null);
    if (changed) {
      this.load();
      this.loadCategories();
    }
  }

  toggle(t: WaTemplate, active: boolean): void {
    this.api.setActive(t.id, active).subscribe({
      next: (r) => this.templates.update((l) => l.map((x) => (x.id === t.id ? r.data : x))),
      error: (e: HttpErrorResponse) => {
        this.err(e, 'No se pudo cambiar el estado.');
        this.load();
      },
    });
  }

  duplicate(t: WaTemplate): void {
    this.api.duplicate(t.id).subscribe({
      next: (r) => {
        this.toast.add({ severity: 'success', summary: 'Plantilla duplicada', detail: `${r.data.name} (inactiva hasta revisarla)` });
        this.load();
        this.loadCategories();
      },
      error: (e: HttpErrorResponse) => this.err(e, 'No se pudo duplicar.'),
    });
  }

  remove(t: WaTemplate): void {
    this.confirm.confirm({
      header: 'Eliminar plantilla',
      message: `¿Eliminar «${t.name}»? Ya no estará disponible para enviar. Los mensajes enviados antes conservan su contenido.`,
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Eliminar',
      rejectLabel: 'Cancelar',
      acceptButtonStyleClass: 'p-button-danger',
      accept: () =>
        this.api.removeTemplate(t.id).subscribe({
          next: () => {
            this.toast.add({ severity: 'success', summary: 'Plantilla eliminada', detail: t.name });
            this.load();
            this.loadCategories();
          },
          error: (e: HttpErrorResponse) => this.err(e, 'No se pudo eliminar.'),
        }),
    });
  }

  addCategory(): void {
    const name = this.newCat.trim();
    if (name.length < 2) return;
    this.api.createCategory({ name, active: true }).subscribe({
      next: () => {
        this.newCat = '';
        this.loadCategories();
      },
      error: (e: HttpErrorResponse) => this.err(e, 'No se pudo crear la categoría.'),
    });
  }

  saveCategory(c: TemplateCategory): void {
    if (c.name.trim().length < 2) return this.loadCategories();
    this.api.updateCategory(c.id, { name: c.name.trim(), active: c.active }).subscribe({
      next: () => this.load(),
      error: (e: HttpErrorResponse) => {
        this.err(e, 'No se pudo guardar la categoría.');
        this.loadCategories();
      },
    });
  }

  removeCategory(c: TemplateCategory): void {
    this.confirm.confirm({
      header: 'Eliminar categoría',
      message: `¿Eliminar la categoría «${c.name}»? Los atajos que la usan dejarán de mostrarse.`,
      acceptLabel: 'Eliminar',
      rejectLabel: 'Cancelar',
      acceptButtonStyleClass: 'p-button-danger',
      accept: () =>
        this.api.removeCategory(c.id).subscribe({
          next: () => this.loadCategories(),
          error: (e: HttpErrorResponse) => this.err(e, 'No se pudo eliminar la categoría.'),
        }),
    });
  }
}
