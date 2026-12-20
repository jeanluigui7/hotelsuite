import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { ConfirmationService, MessageService, PrimeTemplate } from 'primeng/api';
import {
  WaLibraryApiService,
  type Shortcut,
  type ShortcutInput,
  type ShortcutOptions,
  type TemplateCategory,
  type WaContext,
  type WaTemplate,
} from '../services/wa-library-api.service';

type Bar = 'ACTIVE' | 'INACTIVE';

const ICONS = [
  'pi-wifi', 'pi-clock', 'pi-shopping-cart', 'pi-file', 'pi-map-marker', 'pi-wallet', 'pi-home', 'pi-tag', 'pi-megaphone',
  'pi-calendar', 'pi-star', 'pi-info-circle', 'pi-images', 'pi-image', 'pi-credit-card', 'pi-qrcode', 'pi-car', 'pi-gift',
  'pi-heart', 'pi-phone', 'pi-question-circle', 'pi-bolt', 'pi-sun', 'pi-moon', 'pi-key', 'pi-bell', 'pi-book', 'pi-percentage',
];

const BAR_TITLE: Record<Bar, { title: string; hint: string }> = {
  ACTIVE: { title: 'Con estadía activa', hint: 'Aparece en conversaciones de huéspedes alojados.' },
  INACTIVE: { title: 'Sin estadía activa', hint: 'Aparece en contactos sin estadía y reservas sin check-in (sin acciones que requieren estadía).' },
};

/** Pestaña «Configurar atajos»: dos barras (con / sin estadía), orden, «Más», roles y vista previa. */
@Component({
  selector: 'app-wa-shortcuts-tab',
  standalone: true,
  imports: [FormsModule, PrimeTemplate, ButtonModule, DialogModule, InputTextModule, SelectModule, ToggleSwitchModule],
  template: `
    <p class="muted intro">
      Un atajo es un acceso rápido en el chat: abre una plantilla, una categoría de plantillas o un dato del PMS. Nunca envía por sí solo: recepción revisa y confirma.
    </p>
    @if (loading()) {
      <p class="muted">Cargando…</p>
    } @else {
      <div class="bars">
        @for (b of bars; track b) {
          <section class="bar-card">
            <header>
              <div>
                <h3>{{ titles[b].title }}</h3>
                <small class="muted">{{ titles[b].hint }}</small>
              </div>
              <p-button label="Agregar atajo" icon="pi pi-plus" size="small" [outlined]="true" (onClick)="openEditor(null, b)" />
            </header>

            <div class="preview" aria-label="Vista previa de la barra">
              <span class="pv-label">Vista previa</span>
              <div class="pv-bar">
                @for (s of visible(b, false); track s.id) {
                  <span class="chip" [class.pending]="!!s.pending"><i class="pi {{ s.icon }}"></i>{{ s.label }}</span>
                }
                @if (visible(b, true).length) {
                  <span class="chip more" [title]="moreNames(b)"><i class="pi pi-ellipsis-h"></i>Más ({{ visible(b, true).length }})</span>
                }
                @if (!visible(b, false).length && !visible(b, true).length) { <span class="pv-empty">Sin atajos activos</span> }
              </div>
            </div>

            <ol class="list">
              @for (s of listOf(b); track s.id; let i = $index; let first = $first; let last = $last) {
                <li [class.off]="!s.active">
                  <div class="ord">
                    <button type="button" (click)="move(b, i, -1)" [disabled]="first || busy()" aria-label="Subir"><i class="pi pi-chevron-up"></i></button>
                    <button type="button" (click)="move(b, i, 1)" [disabled]="last || busy()" aria-label="Bajar"><i class="pi pi-chevron-down"></i></button>
                  </div>
                  <i class="pi {{ s.icon }} ico"></i>
                  <div class="info">
                    <strong>{{ s.label }}</strong>
                    <small>{{ typeLabel(s) }}: {{ s.target }}{{ s.context === 'BOTH' ? ' · ambas barras' : '' }}{{ s.roleIds.length ? ' · ' + s.roleIds.length + ' rol(es)' : '' }}</small>
                    @if (s.pending) { <small class="warn">{{ s.pending }}</small> }
                  </div>
                  <label class="in-more" title="Agrupar dentro de «Más»">
                    <input type="checkbox" [checked]="s.inMore" (change)="toggleMore(b, s)" [disabled]="busy()" /> En «Más»
                  </label>
                  <p-toggleswitch [ngModel]="s.active" (ngModelChange)="setActive(s, $event)" [attr.aria-label]="s.active ? 'Desactivar' : 'Activar'" />
                  <button type="button" class="act" (click)="openEditor(s, b)" aria-label="Editar atajo"><i class="pi pi-pencil"></i></button>
                  <button type="button" class="act del" (click)="remove(s)" aria-label="Eliminar atajo"><i class="pi pi-trash"></i></button>
                </li>
              } @empty {
                <li class="empty">Sin atajos en esta barra.</li>
              }
            </ol>
          </section>
        }
      </div>
    }

    <p-dialog [(visible)]="editorOpen" [modal]="true" [header]="editId ? 'Editar atajo' : 'Nuevo atajo'" [style]="{ width: '560px', maxWidth: '95vw' }" [contentStyle]="{ maxHeight: '70vh', overflowY: 'auto' }">
      <div class="form">
        <div class="row2">
          <label class="fld"><span>Nombre visible *</span><input pInputText [(ngModel)]="form.label" maxlength="40" placeholder="Ej. Habitaciones" /></label>
          <label class="fld"><span>Barra</span><p-select [options]="contextOptions()" optionLabel="label" optionValue="value" [(ngModel)]="form.context" appendTo="body" /></label>
        </div>
        <div class="fld">
          <span>Ícono</span>
          <div class="icons">
            @for (ic of icons; track ic) {
              <button type="button" [class.sel]="form.icon === ic" (click)="form.icon = ic" [attr.aria-label]="ic"><i class="pi {{ ic }}"></i></button>
            }
          </div>
        </div>
        <label class="fld">
          <span>Qué abre</span>
          <p-select [options]="typeOptions" optionLabel="label" optionValue="value" [(ngModel)]="form.actionType" (ngModelChange)="onTypeChange()" appendTo="body" />
        </label>
        @if (form.actionType === 'TEMPLATE') {
          <label class="fld"><span>Plantilla</span><p-select [options]="templates()" optionLabel="name" optionValue="id" [(ngModel)]="form.templateId" [filter]="true" placeholder="Elige una plantilla" appendTo="body" /></label>
        } @else if (form.actionType === 'CATEGORY') {
          <label class="fld"><span>Categoría (muestra sus plantillas para elegir)</span><p-select [options]="categories()" optionLabel="name" optionValue="id" [(ngModel)]="form.categoryId" placeholder="Elige una categoría" appendTo="body" /></label>
        } @else {
          <label class="fld"><span>Acción del PMS (solo con estadía activa)</span><p-select [options]="actionOptions()" optionLabel="label" optionValue="key" [(ngModel)]="form.action" placeholder="Elige la acción" appendTo="body" /></label>
        }
        <div class="row2">
          <div class="fld"><span>Estado</span><div class="sw"><p-toggleswitch [(ngModel)]="form.active" /> {{ form.active ? 'Activo' : 'Inactivo' }}</div></div>
          <div class="fld"><span>Ubicación</span><label class="sw"><input type="checkbox" [(ngModel)]="form.inMore" /> Agrupar dentro de «Más»</label></div>
        </div>
        <div class="fld">
          <span>Roles autorizados</span>
          <small class="muted">Sin marcar ninguno = todos los roles con acceso al chat.</small>
          <div class="roles">
            @for (r of options()?.roles ?? []; track r.id) {
              <label><input type="checkbox" [checked]="form.roleIds.includes(r.id)" (change)="toggleRole(r.id)" /> {{ r.name }}</label>
            }
          </div>
        </div>
        @if (formError()) { <p class="err">{{ formError() }}</p> }
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="editorOpen = false" />
        <p-button label="Guardar atajo" icon="pi pi-save" [loading]="busy()" (onClick)="saveEditor()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .muted { color: var(--p-text-muted-color); }
      .intro { margin: 0 0 1rem; font-size: 0.88rem; }
      .bars { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 1rem; }
      .bar-card { border: 1px solid var(--p-content-border-color, #e2e8f0); background: var(--p-content-background, transparent); border-radius: 12px; padding: 0.9rem; display: flex; flex-direction: column; gap: 0.7rem; min-width: 0; }
      .bar-card header { display: flex; justify-content: space-between; gap: 0.6rem; align-items: flex-start; }
      h3 { margin: 0; font-size: 1rem; }
      .preview { background: #0b141a; border-radius: 10px; padding: 0.5rem 0.6rem; }
      .pv-label { font-size: 0.68rem; color: #8696a0; text-transform: uppercase; letter-spacing: 0.05em; }
      .pv-bar { display: flex; gap: 0.3rem; overflow-x: auto; padding-top: 0.35rem; scrollbar-width: thin; }
      .chip { flex: 0 0 auto; display: inline-flex; gap: 0.3rem; align-items: center; background: #1f2c34; color: #d1d7db; border-radius: 999px; padding: 0.25rem 0.6rem; font-size: 0.75rem; white-space: nowrap; }
      .chip .pi { font-size: 0.72rem; color: #4ade80; }
      .chip.pending { opacity: 0.5; }
      .chip.more .pi { color: #d1d7db; }
      .pv-empty { color: #8696a0; font-size: 0.78rem; }
      .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; }
      .list li { display: flex; align-items: center; gap: 0.5rem; border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 9px; padding: 0.4rem 0.5rem; }
      .list li.off { opacity: 0.6; }
      .list li.empty { justify-content: center; color: var(--p-text-muted-color); font-size: 0.82rem; border-style: dashed; }
      .ord { display: flex; flex-direction: column; }
      .ord button, .act { background: none; border: 0; cursor: pointer; color: var(--p-text-muted-color); border-radius: 6px; padding: 0.15rem 0.3rem; }
      .ord button:disabled { opacity: 0.25; cursor: default; }
      .ord .pi { font-size: 0.7rem; }
      .ico { color: #25d366; width: 1.1rem; text-align: center; }
      .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .info strong { font-size: 0.88rem; }
      .info small { color: var(--p-text-muted-color); font-size: 0.72rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .info .warn { color: #d97706; }
      .in-more { font-size: 0.72rem; color: var(--p-text-muted-color); display: inline-flex; gap: 0.25rem; align-items: center; white-space: nowrap; cursor: pointer; }
      .act:hover { color: var(--p-text-color); }
      .act.del:hover { color: #ef4444; }
      button:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      .form { display: flex; flex-direction: column; gap: 0.75rem; }
      .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem; }
      .fld { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.82rem; min-width: 0; }
      .fld > span { color: var(--p-text-muted-color); font-weight: 600; }
      .sw { display: flex; gap: 0.5rem; align-items: center; min-height: 2.3rem; cursor: pointer; }
      .icons { display: flex; flex-wrap: wrap; gap: 0.3rem; }
      .icons button { width: 2.2rem; height: 2.2rem; border-radius: 8px; border: 1px solid var(--p-content-border-color, #e2e8f0); background: none; color: var(--p-text-color); cursor: pointer; }
      .icons button.sel { border-color: #25d366; background: rgba(37, 211, 102, 0.15); color: #16a34a; }
      .roles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 0.3rem; font-size: 0.82rem; }
      .roles label { display: inline-flex; gap: 0.35rem; align-items: center; cursor: pointer; }
      .err { color: #ef4444; font-size: 0.85rem; margin: 0; }
      @media (max-width: 560px) { .bars { grid-template-columns: 1fr; } .row2 { grid-template-columns: 1fr; } .in-more { display: none; } }
    `,
  ],
})
export class WaShortcutsTabComponent implements OnInit {
  private readonly api = inject(WaLibraryApiService);
  private readonly toast = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);

  readonly bars: Bar[] = ['ACTIVE', 'INACTIVE'];
  readonly titles = BAR_TITLE;
  readonly icons = ICONS;
  readonly typeOptions = [
    { value: 'CATEGORY', label: 'Categoría de plantillas' },
    { value: 'TEMPLATE', label: 'Una plantilla' },
    { value: 'ACTION', label: 'Acción del PMS (WiFi, salida…)' },
  ];

  readonly shortcuts = signal<Shortcut[]>([]);
  readonly templates = signal<WaTemplate[]>([]);
  readonly categories = signal<TemplateCategory[]>([]);
  readonly options = signal<ShortcutOptions | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly formError = signal<string | null>(null);

  readonly actionOptions = computed(() => (this.options()?.actions ?? []).map((a) => ({ ...a, label: a.pending ? `${a.label} (pendiente de integración)` : a.label })));

  editorOpen = false;
  editId: string | null = null;
  form: ShortcutInput = this.blank('ACTIVE');

  ngOnInit(): void {
    this.reload();
    this.api.templates({ status: 'all' }).subscribe({ next: (r) => this.templates.set(r.data ?? []) });
    this.api.categories().subscribe({ next: (r) => this.categories.set(r.data ?? []) });
    this.api.shortcutOptions().subscribe({ next: (r) => this.options.set(r.data ?? null) });
  }

  private err(e: HttpErrorResponse, fallback: string): void {
    this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? fallback });
  }

  reload(): void {
    this.api.shortcuts().subscribe({
      next: (r) => {
        this.shortcuts.set(r.data ?? []);
        this.loading.set(false);
      },
      error: (e: HttpErrorResponse) => {
        this.loading.set(false);
        this.err(e, 'No se pudieron cargar los atajos.');
      },
    });
  }

  listOf(b: Bar): Shortcut[] {
    return this.shortcuts()
      .filter((s) => s.context === b || s.context === 'BOTH')
      .sort((x, y) => x.sortOrder - y.sortOrder);
  }

  visible(b: Bar, inMore: boolean): Shortcut[] {
    return this.listOf(b).filter((s) => s.active && s.inMore === inMore);
  }

  moreNames(b: Bar): string {
    return this.visible(b, true)
      .map((s) => s.label)
      .join(', ');
  }

  typeLabel(s: Shortcut): string {
    return s.actionType === 'TEMPLATE' ? 'Plantilla' : s.actionType === 'CATEGORY' ? 'Categoría' : 'Acción';
  }

  contextOptions(): Array<{ value: WaContext; label: string }> {
    const all: Array<{ value: WaContext; label: string }> = [
      { value: 'ACTIVE', label: 'Con estadía activa' },
      { value: 'INACTIVE', label: 'Sin estadía activa' },
      { value: 'BOTH', label: 'Ambas barras' },
    ];
    return this.form.actionType === 'ACTION' ? all.slice(0, 1) : all;
  }

  /** Guarda el orden de una barra tal como se ve (y si cada atajo va en «Más»). */
  private persistOrder(list: Shortcut[]): void {
    this.busy.set(true);
    this.api.reorder(list.map((s) => ({ id: s.id, inMore: s.inMore }))).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.shortcuts.set(r.data ?? []);
      },
      error: (e: HttpErrorResponse) => {
        this.busy.set(false);
        this.err(e, 'No se pudo guardar el orden.');
        this.reload();
      },
    });
  }

  move(b: Bar, i: number, d: -1 | 1): void {
    const list = [...this.listOf(b)];
    [list[i], list[i + d]] = [list[i + d], list[i]];
    this.persistOrder(list);
  }

  toggleMore(b: Bar, s: Shortcut): void {
    this.persistOrder(this.listOf(b).map((x) => (x.id === s.id ? { ...x, inMore: !x.inMore } : x)));
  }

  private toInput(s: Shortcut): ShortcutInput {
    return {
      label: s.label,
      icon: s.icon,
      context: s.context,
      active: s.active,
      inMore: s.inMore,
      actionType: s.actionType,
      templateId: s.templateId,
      categoryId: s.categoryId,
      action: s.action,
      roleIds: [...s.roleIds],
    };
  }

  setActive(s: Shortcut, active: boolean): void {
    this.api.updateShortcut(s.id, { ...this.toInput(s), active }).subscribe({
      next: () => this.reload(),
      error: (e: HttpErrorResponse) => {
        this.err(e, 'No se pudo cambiar el estado.');
        this.reload();
      },
    });
  }

  private blank(context: Bar): ShortcutInput {
    return { label: '', icon: 'pi-star', context, active: true, inMore: false, actionType: 'CATEGORY', templateId: null, categoryId: null, action: null, roleIds: [] };
  }

  openEditor(s: Shortcut | null, b: Bar): void {
    this.editId = s?.id ?? null;
    this.form = s ? this.toInput(s) : this.blank(b);
    this.formError.set(null);
    this.editorOpen = true;
  }

  onTypeChange(): void {
    if (this.form.actionType === 'ACTION') this.form.context = 'ACTIVE';
  }

  toggleRole(id: string): void {
    this.form.roleIds = this.form.roleIds.includes(id) ? this.form.roleIds.filter((x) => x !== id) : [...this.form.roleIds, id];
  }

  saveEditor(): void {
    const f = this.form;
    if (!f.label.trim()) return void this.formError.set('Escribe el nombre visible.');
    if (f.actionType === 'TEMPLATE' && !f.templateId) return void this.formError.set('Elige la plantilla.');
    if (f.actionType === 'CATEGORY' && !f.categoryId) return void this.formError.set('Elige la categoría.');
    if (f.actionType === 'ACTION' && !f.action) return void this.formError.set('Elige la acción del PMS.');
    this.busy.set(true);
    const body: ShortcutInput = { ...f, label: f.label.trim() };
    const req = this.editId ? this.api.updateShortcut(this.editId, body) : this.api.createShortcut(body);
    req.subscribe({
      next: () => {
        this.busy.set(false);
        this.editorOpen = false;
        this.toast.add({ severity: 'success', summary: 'Atajo guardado', detail: body.label });
        this.reload();
      },
      error: (e: HttpErrorResponse) => {
        this.busy.set(false);
        this.formError.set(e.error?.error?.message ?? 'No se pudo guardar el atajo.');
      },
    });
  }

  remove(s: Shortcut): void {
    this.confirm.confirm({
      header: 'Eliminar atajo',
      message: `¿Eliminar el atajo «${s.label}»? La plantilla o categoría asociada no se elimina.`,
      acceptLabel: 'Eliminar',
      rejectLabel: 'Cancelar',
      acceptButtonStyleClass: 'p-button-danger',
      accept: () =>
        this.api.removeShortcut(s.id).subscribe({
          next: () => this.reload(),
          error: (e: HttpErrorResponse) => this.err(e, 'No se pudo eliminar.'),
        }),
    });
  }
}
