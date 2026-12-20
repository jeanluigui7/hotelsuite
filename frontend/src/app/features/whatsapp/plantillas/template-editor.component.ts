import { Component, ElementRef, ViewChild, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService, PrimeTemplate } from 'primeng/api';
import {
  WaLibraryApiService,
  type TemplateCategory,
  type TemplateVariable,
  type WaContext,
  type WaTemplate,
} from '../services/wa-library-api.service';
import { WaAssetThumbComponent } from '../chat/wa-asset-thumb.component';
import { readFile } from '../chat/wa-file';
import { waToHtml } from '../chat/wa-format';

const MAX_FILE = 5 * 1024 * 1024;
const MAX_ASSETS = 10;
const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const DOC_MIME = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

/** Archivo en edición: existente (id) o nuevo (src = data URL, aún no subido). */
interface EditAsset {
  key: string;
  id: string | null;
  src: string | null;
  name: string | null;
  mime: string;
  size: number;
  kind: 'IMAGE' | 'DOCUMENT';
  caption: string;
}

export const CONTEXT_OPTIONS: Array<{ value: WaContext; label: string }> = [
  { value: 'BOTH', label: 'Ambos (con y sin estadía)' },
  { value: 'ACTIVE', label: 'Con estadía activa' },
  { value: 'INACTIVE', label: 'Sin estadía activa' },
];

/** Datos de ejemplo para la vista previa (la real usa los datos de la conversación). */
const SAMPLE: Record<string, string> = {
  guest_first_name: 'Carlos',
  guest_name: 'Carlos Pérez',
  hotel_name: 'RIZZOS HOSPEDAJE',
  staff_name: 'Recepción',
  date: '19/12 3:30 p. m.',
  reservation_code: 'R-0012',
  room_number: '108',
  room_type: 'Matrimonial',
  checkin_date: '19/12 3:30 p. m.',
  checkout_readable: 'Mañana, 12:00 p. m.',
  wifi_ssid: 'RIZZOS-WIFI',
  wifi_code: '483920',
  folio_code: 'F-0123',
};

/**
 * MODAL «Nueva plantilla / Editar plantilla». Los archivos nuevos se suben al guardar, en el orden
 * mostrado, cada uno con su texto. La prueba se envía con la versión GUARDADA.
 */
@Component({
  selector: 'app-wa-template-editor',
  standalone: true,
  imports: [FormsModule, PrimeTemplate, DialogModule, ButtonModule, InputTextModule, SelectModule, ToggleSwitchModule, WaAssetThumbComponent],
  template: `
    <p-dialog
      [visible]="true"
      [modal]="true"
      [header]="id() ? 'Editar plantilla' : 'Nueva plantilla'"
      [style]="{ width: '980px', maxWidth: '96vw' }"
      [contentStyle]="{ maxHeight: '74vh', overflowY: 'auto' }"
      [closable]="!saving()"
      (visibleChange)="!$event && close()"
    >
      <div class="grid" [class.with-prev]="showPreview()">
        <div class="form">
          <div class="row2">
            <label class="fld">
              <span>Nombre de la plantilla *</span>
              <input pInputText [(ngModel)]="name" maxlength="120" placeholder="Ej. Habitación matrimonial" (ngModelChange)="touch()" />
            </label>
            <label class="fld">
              <span>Categoría</span>
              <p-select [options]="categories()" optionLabel="name" optionValue="id" [(ngModel)]="categoryId" placeholder="Sin categoría" [showClear]="true" appendTo="body" (ngModelChange)="touch()" />
            </label>
          </div>
          <label class="fld">
            <span>Descripción interna (opcional, no se envía)</span>
            <input pInputText [(ngModel)]="description" maxlength="500" placeholder="Para qué sirve esta plantilla" (ngModelChange)="touch()" />
          </label>
          <div class="row2">
            <label class="fld">
              <span>Disponible en</span>
              <p-select [options]="contexts" optionLabel="label" optionValue="value" [(ngModel)]="context" appendTo="body" (ngModelChange)="touch()" />
            </label>
            <div class="fld sw">
              <span>Estado</span>
              <div class="sw-row"><p-toggleswitch [(ngModel)]="active" (ngModelChange)="touch()" /> {{ active ? 'Activa' : 'Inactiva' }}</div>
            </div>
          </div>

          <label class="fld">
            <span>Texto del mensaje</span>
            <textarea #bodyTa class="ta" [(ngModel)]="body" rows="6" maxlength="4000" placeholder="Escribe el texto. Usa *negrita* y _cursiva_ como en WhatsApp." (ngModelChange)="touch()"></textarea>
          </label>
          <div class="vars">
            <small>Insertar dato del PMS:</small>
            @for (v of variables(); track v.key) {
              <button type="button" class="var" (click)="insertVar(v.key)" [title]="v.needsStay ? 'Solo con estadía activa' : ''">{{ v.label }}@if (v.needsStay) {<sup>*</sup>}</button>
            }
            <small class="tiny">* Se completan solo si la conversación tiene estadía activa.</small>
          </div>

          <div class="files-head">
            <strong>Imágenes y documentos ({{ assets().length }}/{{ maxAssets }})</strong>
            <button type="button" class="add" [disabled]="assets().length >= maxAssets || saving()" (click)="picker.click()"><i class="pi pi-upload"></i> Agregar archivos</button>
            <input #picker type="file" hidden multiple [accept]="accept" (change)="onPick($event)" />
          </div>
          <p class="tiny">JPG, PNG, WEBP, PDF, Word o Excel · máx. 5 MB c/u. WhatsApp recibe un archivo por mensaje: se envían en este orden, después del texto.</p>
          <ol class="files">
            @for (a of assets(); track a.key; let i = $index; let last = $last; let first = $first) {
              <li class="file">
                <span class="ord">{{ i + 1 }}</span>
                <app-wa-asset-thumb class="thumb" [assetId]="a.id" [src]="a.src" [kind]="a.kind" [name]="a.name" [mime]="a.mime" />
                <div class="f-main">
                  <small class="f-name">{{ a.name || (a.kind === 'IMAGE' ? 'Imagen' : 'Documento') }} · {{ sizeText(a.size) }}{{ a.id ? '' : ' · nuevo' }}</small>
                  <textarea class="ta sm" [(ngModel)]="a.caption" rows="2" maxlength="1000" placeholder="Texto de este archivo (opcional)" (ngModelChange)="touch()"></textarea>
                </div>
                <div class="f-act">
                  <button type="button" (click)="move(i, -1)" [disabled]="first" aria-label="Subir"><i class="pi pi-arrow-up"></i></button>
                  <button type="button" (click)="move(i, 1)" [disabled]="last" aria-label="Bajar"><i class="pi pi-arrow-down"></i></button>
                  <button type="button" class="del" (click)="removeAsset(i)" aria-label="Quitar archivo"><i class="pi pi-trash"></i></button>
                </div>
              </li>
            } @empty {
              <li class="empty">Sin archivos. Puedes enviar solo texto o agregar fotos, la cartilla en PDF, QR de pagos, etc.</li>
            }
          </ol>

          @if (id()) {
            <div class="test">
              <strong><i class="pi pi-send"></i> Enviar prueba</strong>
              <div class="test-row">
                <input pInputText [(ngModel)]="testPhone" placeholder="Número (ej. 987654321)" inputmode="tel" maxlength="30" />
                <p-button label="Enviar prueba" icon="pi pi-send" severity="secondary" [loading]="testing()" [disabled]="!testPhone.trim() || dirty()" (onClick)="sendTest()" />
              </div>
              <small class="tiny">{{ dirty() ? 'Guarda los cambios para enviar la prueba.' : 'Se envía la versión guardada con datos de ejemplo (no crea conversación).' }}</small>
            </div>
          }
        </div>

        @if (showPreview()) {
          <aside class="prev" aria-label="Vista previa">
            <div class="prev-head"><i class="pi pi-whatsapp"></i> Vista previa <small>(datos de ejemplo)</small></div>
            <div class="wa-bg">
              @if (renderedBody()) { <div class="bubble"><div class="b-txt" [innerHTML]="renderedBody()"></div></div> }
              @for (a of assets(); track a.key) {
                <div class="bubble">
                  <app-wa-asset-thumb class="b-media" [class.doc]="a.kind !== 'IMAGE'" [assetId]="a.id" [src]="a.src" [kind]="a.kind" [name]="a.name" [mime]="a.mime" />
                  @if (a.caption.trim()) { <div class="b-txt" [innerHTML]="html(a.caption)"></div> }
                </div>
              }
              @if (!renderedBody() && !assets().length) { <p class="tiny center">Agrega texto o archivos para ver la vista previa.</p> }
            </div>
          </aside>
        }
      </div>
      @if (error()) { <p class="err"><i class="pi pi-exclamation-triangle"></i> {{ error() }}</p> }

      <ng-template pTemplate="footer">
        <div class="foot">
          @if (progress()) { <span class="prog">{{ progress() }}</span> }
          <p-button [label]="savedAny && !dirty() ? 'Cerrar' : 'Cancelar'" severity="secondary" [text]="true" [disabled]="saving()" (onClick)="close()" />
          <p-button [label]="showPreview() ? 'Ocultar vista previa' : 'Vista previa'" icon="pi pi-eye" severity="secondary" [outlined]="true" (onClick)="showPreview.set(!showPreview())" />
          <p-button label="Guardar plantilla" icon="pi pi-save" [loading]="saving()" (onClick)="save()" />
        </div>
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .grid { display: grid; grid-template-columns: 1fr; gap: 1rem; }
      .grid.with-prev { grid-template-columns: minmax(0, 1fr) 320px; }
      .form { display: flex; flex-direction: column; gap: 0.7rem; min-width: 0; }
      .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem; }
      .fld { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.82rem; min-width: 0; }
      .fld > span { color: var(--p-text-muted-color); font-weight: 600; }
      .sw-row { display: flex; align-items: center; gap: 0.5rem; min-height: 2.4rem; }
      .ta { width: 100%; font: inherit; font-size: 0.9rem; padding: 0.55rem 0.65rem; border-radius: 8px; resize: vertical;
            background: var(--p-inputtext-background, transparent); color: var(--p-inputtext-color, inherit); border: 1px solid var(--p-inputtext-border-color, #94a3b8); }
      .ta:focus { outline: none; border-color: var(--p-primary-color, #25d366); }
      .ta.sm { font-size: 0.82rem; min-height: 2.4rem; }
      .vars { display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; }
      .vars small { color: var(--p-text-muted-color); font-size: 0.75rem; }
      .var { font: inherit; font-size: 0.75rem; border-radius: 999px; padding: 0.15rem 0.55rem; cursor: pointer; background: rgba(37, 211, 102, 0.1); color: #16a34a; border: 1px solid rgba(37, 211, 102, 0.35); }
      .var:hover { background: rgba(37, 211, 102, 0.2); }
      .files-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.3rem; }
      .add { font: inherit; font-size: 0.82rem; border-radius: 8px; padding: 0.35rem 0.7rem; cursor: pointer; background: none; color: #16a34a; border: 1px solid rgba(37, 211, 102, 0.5); display: inline-flex; gap: 0.35rem; align-items: center; }
      .add:disabled { opacity: 0.5; cursor: not-allowed; }
      .tiny { font-size: 0.75rem; color: var(--p-text-muted-color); margin: 0; }
      .center { text-align: center; align-self: center; }
      .files { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
      .file { display: flex; gap: 0.55rem; align-items: center; border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 10px; padding: 0.45rem; }
      .ord { width: 1.4rem; height: 1.4rem; border-radius: 50%; background: #25d366; color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 0.72rem; flex: 0 0 auto; }
      .thumb { width: 64px; height: 64px; flex: 0 0 64px; border-radius: 8px; overflow: hidden; }
      .f-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.25rem; }
      .f-name { color: var(--p-text-muted-color); font-size: 0.75rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .f-act { display: flex; flex-direction: column; gap: 0.15rem; }
      .f-act button { background: none; border: 0; cursor: pointer; color: var(--p-text-muted-color); padding: 0.25rem; border-radius: 6px; }
      .f-act button:disabled { opacity: 0.3; cursor: default; }
      .f-act .del:hover { color: #ef4444; }
      .f-act button:focus-visible, .var:focus-visible, .add:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      .empty { font-size: 0.8rem; color: var(--p-text-muted-color); border: 1px dashed var(--p-content-border-color, #cbd5e1); border-radius: 10px; padding: 0.8rem; text-align: center; }
      .test { border: 1px solid rgba(37, 211, 102, 0.35); background: rgba(37, 211, 102, 0.05); border-radius: 10px; padding: 0.6rem 0.7rem; display: flex; flex-direction: column; gap: 0.4rem; font-size: 0.85rem; }
      .test-row { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .test-row input { flex: 1; min-width: 160px; }
      .prev { position: sticky; top: 0; align-self: start; border-radius: 12px; overflow: hidden; border: 1px solid #1f2c34; }
      .prev-head { background: #111c24; color: #e9edef; padding: 0.55rem 0.7rem; font-size: 0.85rem; display: flex; gap: 0.4rem; align-items: center; }
      .prev-head .pi { color: #25d366; }
      .prev-head small { color: #8696a0; }
      .wa-bg { background: #0b141a; padding: 0.7rem; display: flex; flex-direction: column; align-items: flex-end; gap: 0.4rem; min-height: 260px; max-height: 60vh; overflow-y: auto; }
      .bubble { background: #005c4b; color: #e9edef; border-radius: 8px 0 8px 8px; padding: 0.3rem; max-width: 88%; display: flex; flex-direction: column; gap: 0.25rem; }
      .b-media { width: 230px; max-width: 100%; height: 160px; border-radius: 6px; overflow: hidden; color: #e9edef; }
      .b-media.doc { height: 64px; }
      .b-txt { font-size: 0.82rem; padding: 0 0.3rem 0.15rem; white-space: pre-wrap; word-break: break-word; }
      .err { color: #ef4444; font-size: 0.85rem; margin: 0.6rem 0 0; }
      .foot { display: flex; gap: 0.5rem; align-items: center; justify-content: flex-end; flex-wrap: wrap; }
      .prog { font-size: 0.8rem; color: var(--p-text-muted-color); margin-right: auto; }
      @media (max-width: 820px) { .grid.with-prev { grid-template-columns: 1fr; } .prev { position: static; } }
      @media (max-width: 560px) { .row2 { grid-template-columns: 1fr; } }
    `,
  ],
})
export class WaTemplateEditorComponent {
  private readonly api = inject(WaLibraryApiService);
  private readonly toast = inject(MessageService);

  /** Plantilla a editar (null = nueva). */
  readonly template = input<WaTemplate | null>(null);
  readonly categories = input<TemplateCategory[]>([]);
  readonly variables = input<TemplateVariable[]>([]);
  readonly defaultCategoryId = input<string | null>(null);
  /** true = se guardó algo (recargar la lista). */
  readonly closed = output<boolean>();

  @ViewChild('bodyTa') bodyTa?: ElementRef<HTMLTextAreaElement>;

  readonly contexts = CONTEXT_OPTIONS;
  readonly maxAssets = MAX_ASSETS;
  readonly accept = [...IMAGE_MIME, ...DOC_MIME].join(',');

  readonly id = signal<string | null>(null);
  readonly assets = signal<EditAsset[]>([]);
  readonly saving = signal(false);
  readonly testing = signal(false);
  readonly dirty = signal(false);
  readonly showPreview = signal(true);
  readonly error = signal<string | null>(null);
  readonly progress = signal<string | null>(null);
  private readonly bodySig = signal('');
  savedAny = false;
  private seq = 0;

  name = '';
  categoryId: string | null = null;
  description = '';
  context: WaContext = 'BOTH';
  active = true;
  testPhone = '';
  get body(): string {
    return this.bodySig();
  }
  set body(v: string) {
    this.bodySig.set(v);
  }

  readonly renderedBody = computed(() => {
    const t = this.bodySig().trim();
    return t ? waToHtml(this.fill(t)) : '';
  });

  constructor() {
    effect(() => {
      const t = this.template();
      untracked(() => this.reset(t));
    });
  }

  private reset(t: WaTemplate | null): void {
    this.id.set(t?.id ?? null);
    this.name = t?.name ?? '';
    this.categoryId = t?.category?.id ?? this.defaultCategoryId();
    this.description = t?.description ?? '';
    this.context = t?.context ?? 'BOTH';
    this.active = t?.active ?? true;
    this.body = t?.body ?? '';
    this.assets.set(
      (t?.assets ?? []).map((a) => ({ key: a.id, id: a.id, src: null, name: a.name, mime: a.mime, size: a.size, kind: a.type, caption: a.caption ?? '' })),
    );
    this.dirty.set(false);
  }

  touch(): void {
    this.dirty.set(true);
    this.error.set(null);
  }

  private fill(text: string): string {
    return text.replace(/\{(\w+)\}/g, (_m, k: string) => SAMPLE[k] ?? '');
  }

  html(text: string): string {
    return waToHtml(this.fill(text));
  }

  sizeText(bytes: number): string {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  insertVar(key: string): void {
    const ta = this.bodyTa?.nativeElement;
    const token = `{${key}}`;
    if (!ta) {
      this.body = `${this.body}${token}`;
    } else {
      const [s, e] = [ta.selectionStart ?? this.body.length, ta.selectionEnd ?? this.body.length];
      this.body = this.body.slice(0, s) + token + this.body.slice(e);
      queueMicrotask(() => {
        ta.focus();
        ta.setSelectionRange(s + token.length, s + token.length);
      });
    }
    this.touch();
  }

  async onPick(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = '';
    const errors: string[] = [];
    for (const f of files) {
      if (this.assets().length >= MAX_ASSETS) {
        errors.push(`Máximo ${MAX_ASSETS} archivos por plantilla.`);
        break;
      }
      const isImage = IMAGE_MIME.includes(f.type);
      if (!isImage && !DOC_MIME.includes(f.type)) {
        errors.push(`«${f.name}»: formato no admitido.`);
        continue;
      }
      try {
        const r = await readFile(f);
        if (r.size > MAX_FILE) {
          errors.push(`«${f.name}» supera 5 MB.`);
          continue;
        }
        this.assets.update((l) => [
          ...l,
          { key: `n${++this.seq}`, id: null, src: r.data, name: r.name, mime: r.mime, size: r.size, kind: r.isImage ? 'IMAGE' : 'DOCUMENT', caption: '' },
        ]);
        this.touch();
      } catch {
        errors.push(`No se pudo leer «${f.name}».`);
      }
    }
    if (errors.length) this.error.set(errors.join(' '));
  }

  move(i: number, d: -1 | 1): void {
    const l = [...this.assets()];
    [l[i], l[i + d]] = [l[i + d], l[i]];
    this.assets.set(l);
    this.touch();
  }

  removeAsset(i: number): void {
    this.assets.update((l) => l.filter((_, idx) => idx !== i));
    this.touch();
  }

  async save(): Promise<void> {
    if (this.saving()) return;
    if (this.name.trim().length < 2) return void this.error.set('Escribe el nombre de la plantilla.');
    if (!this.body.trim() && !this.assets().length) return void this.error.set('Agrega un texto o al menos un archivo.');
    this.saving.set(true);
    this.error.set(null);
    const payload = {
      name: this.name.trim(),
      categoryId: this.categoryId || null,
      description: this.description.trim() || null,
      body: this.body.trim() || null,
      context: this.context,
      active: this.active,
    };
    try {
      this.progress.set('Guardando…');
      const id = this.id();
      const saved = id ? await firstValueFrom(this.api.updateTemplate(id, payload)) : await firstValueFrom(this.api.createTemplate(payload));
      const tid = saved.data.id;
      this.id.set(tid);
      this.savedAny = true;
      // 1) Quita los archivos eliminados (libera cupo) · 2) sube los nuevos en orden · 3) fija orden y textos.
      const kept = this.assets().filter((a) => a.id);
      await firstValueFrom(this.api.setAssets(tid, kept.map((a) => ({ id: a.id as string, caption: a.caption.trim() || null }))));
      const list = [...this.assets()];
      const pending = list.filter((a) => !a.id);
      for (const [n, a] of pending.entries()) {
        this.progress.set(`Subiendo archivo ${n + 1} de ${pending.length}…`);
        const up = await firstValueFrom(this.api.addAsset(tid, { name: a.name ?? 'archivo', mime: a.mime, data: a.src ?? '', caption: a.caption.trim() || null }));
        a.id = up.data.id;
        a.src = null;
      }
      const final = await firstValueFrom(this.api.setAssets(tid, list.map((a) => ({ id: a.id as string, caption: a.caption.trim() || null }))));
      this.progress.set(null);
      this.saving.set(false);
      this.toast.add({ severity: 'success', summary: 'Plantilla guardada', detail: final.data.name });
      this.reset(final.data); // queda abierta: se puede enviar la prueba con la versión guardada
    } catch (e) {
      this.progress.set(null);
      this.saving.set(false);
      this.error.set((e as HttpErrorResponse).error?.error?.message ?? 'No se pudo guardar la plantilla.');
    }
  }

  sendTest(): void {
    const id = this.id();
    if (!id || this.dirty()) return;
    this.testing.set(true);
    this.api.test(id, this.testPhone.trim(), crypto.randomUUID()).subscribe({
      next: (r) => {
        this.testing.set(false);
        const d = r.data;
        if (d.sent === d.total) this.toast.add({ severity: 'success', summary: 'Prueba enviada', detail: `${d.sent} mensaje(s) enviados.` });
        else this.toast.add({ severity: 'warn', summary: 'Prueba incompleta', detail: `${d.sent} de ${d.total} enviados. ${d.errors.filter(Boolean).join(' ')}`, life: 8000 });
      },
      error: (e: HttpErrorResponse) => {
        this.testing.set(false);
        this.toast.add({ severity: 'error', summary: 'No se envió la prueba', detail: e.error?.error?.message ?? 'Error al enviar.' });
      },
    });
  }

  close(): void {
    if (this.dirty() && !this.saving() && !confirm('Hay cambios sin guardar. ¿Cerrar de todos modos?')) return;
    this.closed.emit(this.savedAny);
  }
}
