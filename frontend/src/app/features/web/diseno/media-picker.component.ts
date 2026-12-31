import { Component, EventEmitter, Injectable, Input, Output, computed, effect, inject, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { PrimeTemplate } from 'primeng/api';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { mediaUrl } from '../site-model';
import { FOLDER_LABEL, MEDIA_FOLDERS, type MediaFolder, type MediaItem } from '../services/web-site-api.service';
import { WebDesignStore } from './web-design.store';

/** MEDIA = images and videos (catalog galleries). */
export type PickKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'MEDIA';
export interface PickRequest { kind: PickKind; multiple: boolean; folder: MediaFolder; title: string; selected: string[] }

const PICK_TEXT: Record<PickKind, { up: string; none: string; accept: string; multi: boolean }> = {
  IMAGE: { up: 'imágenes', none: 'imágenes', accept: 'image/jpeg,image/png,image/webp', multi: true },
  VIDEO: { up: 'video', none: 'videos', accept: 'video/mp4,video/webm', multi: false },
  AUDIO: { up: 'audio', none: 'audios', accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,.mp3,.m4a,.ogg,.wav', multi: false },
  MEDIA: { up: 'fotos o videos', none: 'fotos ni videos', accept: 'image/jpeg,image/png,image/webp,video/mp4,video/webm', multi: true },
};
const matches = (k: PickKind, m: MediaItem): boolean => (k === 'MEDIA' ? m.kind === 'IMAGE' || m.kind === 'VIDEO' : m.kind === k);

/** Opens the single library picker rendered by the editor shell. */
@Injectable()
export class MediaPickerService {
  readonly request = signal<(PickRequest & { resolve: (ids: string[] | null) => void }) | null>(null);
  pick(req: PickRequest): Promise<string[] | null> {
    return new Promise((resolve) => this.request.set({ ...req, resolve }));
  }
  close(ids: string[] | null): void {
    const r = this.request();
    this.request.set(null);
    r?.resolve(ids);
  }
}

export const thumbOf = (m: MediaItem | undefined | null): string | null =>
  m && m.kind !== 'AUDIO' ? mediaUrl(m.kind === 'VIDEO' ? m.poster?.sm ?? null : m.sm) : null;

/** 125 → «2:05». */
export const formatDuration = (sec: number | null | undefined): string => {
  if (!sec || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const KIND_TEXT: Record<string, string> = { IMAGE: 'Imagen', VIDEO: 'Video', AUDIO: 'Audio' };

@Component({
  selector: 'app-media-picker',
  standalone: true,
  imports: [FormsModule, DialogModule, ButtonModule, DecimalPipe, PrimeTemplate],
  template: `
    @if (picker.request(); as req) {
      <p-dialog [visible]="true" (visibleChange)="$event || picker.close(null)" [modal]="true" [draggable]="false" [header]="req.title" [style]="{ width: '60rem', maxWidth: '96vw' }">
        <div class="tool">
          <input class="inp" type="search" placeholder="Buscar por nombre…" [ngModel]="q()" (ngModelChange)="q.set($event)" aria-label="Buscar archivo" />
          <select class="sel" [ngModel]="folder()" (ngModelChange)="folder.set($event)" aria-label="Carpeta">
            <option value="">Todas las carpetas</option>
            @for (f of FOLDERS; track f) { <option [value]="f">{{ FOLDER_LABEL[f] }}</option> }
          </select>
          @if (store.canEdit) {
            <label class="btn-lite up">
              <i class="pi pi-upload"></i> Subir {{ T[req.kind].up }}
              <input type="file" hidden [accept]="T[req.kind].accept" [multiple]="T[req.kind].multi" (change)="upload($event, req)" />
            </label>
          }
        </div>
        @for (u of store.uploads(); track u.id) {
          <div class="job" [class.err]="!!u.error"><span>{{ u.name }}</span><span>{{ u.error ? u.error : u.progress + ' %' }}</span></div>
        }
        <div class="grid" role="listbox" [attr.aria-multiselectable]="req.multiple">
          @for (m of items(); track m.id) {
            <button type="button" class="card" role="option" [attr.aria-selected]="sel().includes(m.id)" [class.on]="sel().includes(m.id)" (click)="toggle(m.id, req)">
              @if (thumbOf(m); as t) { <img [src]="t" [alt]="m.name" loading="lazy" /> } @else { <span class="ph"><i class="pi" [class.pi-volume-up]="m.kind === 'AUDIO'" [class.pi-video]="m.kind !== 'AUDIO'"></i></span> }
              @if (m.kind === 'AUDIO') { <span class="play"><i class="pi pi-volume-up"></i> {{ dur(m.durationSec) }}</span> }
              @if (m.kind === 'VIDEO') { <span class="play"><i class="pi pi-play"></i> {{ m.durationSec ? (m.durationSec | number: '1.0-0') + ' s' : '' }}</span> }
              <span class="nm">{{ m.name }}</span>
              <span class="ck"><i class="pi" [class.pi-check]="sel().includes(m.id)"></i></span>
            </button>
          } @empty {
            <p class="empty">No hay {{ T[req.kind].none }} en la biblioteca{{ q() || folder() ? ' con ese filtro' : '' }}. Súbelos con el botón «Subir».</p>
          }
        </div>
        <ng-template pTemplate="footer">
          <span class="selinfo">{{ sel().length ? sel().length + ' seleccionado(s)' : '' }}</span>
          <p-button label="Cancelar" [text]="true" (onClick)="picker.close(null)" />
          <p-button [label]="req.multiple ? 'Usar selección' : 'Usar archivo'" icon="pi pi-check" [disabled]="!sel().length" (onClick)="picker.close(sel())" />
        </ng-template>
      </p-dialog>
    }
  `,
  styles: [`
    .tool { display: flex; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.9rem; }
    .tool .inp { flex: 1; min-width: 180px; }
    .tool .sel { width: auto; }
    .up { cursor: pointer; }
    .job { display: flex; justify-content: space-between; gap: 1rem; font-size: 0.8rem; padding: 0.4rem 0.6rem; border-radius: 8px; background: rgba(148,163,184,0.12); margin-bottom: 0.4rem; }
    .job.err { background: rgba(239,68,68,0.12); color: #ef4444; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 0.7rem; max-height: 55vh; overflow-y: auto; padding: 2px; }
    .card { position: relative; border: 2px solid transparent; border-radius: 10px; overflow: hidden; padding: 0; background: rgba(148,163,184,0.1); cursor: pointer; aspect-ratio: 4 / 3; display: block; color: inherit; font: inherit; }
    .card img, .card .ph { width: 100%; height: 100%; object-fit: cover; display: flex; align-items: center; justify-content: center; }
    .card.on { border-color: var(--p-primary-color, #10b981); }
    .card:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .nm { position: absolute; left: 0; right: 0; bottom: 0; padding: 0.3rem 0.45rem; font-size: 0.72rem; background: linear-gradient(transparent, rgba(0,0,0,0.75)); color: #fff; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .play { position: absolute; top: 6px; left: 6px; background: rgba(0,0,0,0.65); color: #fff; font-size: 0.68rem; padding: 0.1rem 0.4rem; border-radius: 6px; }
    .ck { position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; border-radius: 50%; background: rgba(0,0,0,0.55); border: 2px solid #fff; color: #fff; display: flex; align-items: center; justify-content: center; font-size: 0.7rem; }
    .card.on .ck { background: var(--p-primary-color, #10b981); border-color: var(--p-primary-color, #10b981); }
    .empty { grid-column: 1 / -1; text-align: center; color: var(--p-text-muted-color, #a1a1aa); padding: 2rem 0; }
    .selinfo { margin-right: auto; font-size: 0.82rem; color: var(--p-text-muted-color, #a1a1aa); align-self: center; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class MediaPickerComponent {
  readonly picker = inject(MediaPickerService);
  readonly store = inject(WebDesignStore);
  readonly FOLDERS = MEDIA_FOLDERS;
  readonly FOLDER_LABEL = FOLDER_LABEL;
  readonly thumbOf = thumbOf;
  readonly T = PICK_TEXT;
  readonly dur = formatDuration;
  readonly q = signal('');
  readonly folder = signal<MediaFolder | ''>('');
  readonly sel = signal<string[]>([]);

  constructor() {
    // Each new request starts with its current selection (single) or empty (multiple).
    effect(() => {
      const req = this.picker.request();
      untracked(() => {
        this.sel.set(req && !req.multiple ? [...req.selected] : []);
        this.q.set('');
        this.folder.set('');
      });
    }, { allowSignalWrites: true });
  }

  readonly items = computed(() => {
    const req = this.picker.request();
    if (!req) return [];
    const q = this.q().trim().toLowerCase();
    const folder = this.folder();
    return this.store.media().filter((m) => matches(req.kind, m) && (!folder || m.folder === folder) && (!q || m.name.toLowerCase().includes(q)));
  });

  toggle(id: string, req: PickRequest): void {
    if (!req.multiple) { this.sel.set([id]); return; }
    this.sel.update((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  async upload(ev: Event, req: PickRequest): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    for (const f of files) {
      const isVideo = f.type.startsWith('video/');
      const item = await this.store.upload(f, req.kind === 'AUDIO' ? 'AUDIO' : isVideo && req.kind !== 'MEDIA' ? 'VIDEOS' : req.folder);
      if (item) this.toggle(item.id, req);
    }
  }

}

/** Selected file of one slot (thumbnail + name) with Elegir / Quitar actions. */
@Component({
  selector: 'app-media-slot',
  standalone: true,
  template: `
    <div class="slot">
      @if (item(); as m) {
        @if (thumb(); as t) { <img class="thumb" [src]="t" [alt]="m.name" /> } @else { <span class="thumb"><i class="pi" [class.pi-volume-up]="m.kind === 'AUDIO'" [class.pi-video]="m.kind !== 'AUDIO'"></i></span> }
        <div class="meta"><strong>{{ m.name }}</strong><small>{{ KIND_TEXT[m.kind] }}{{ m.width ? ' · ' + m.width + '×' + m.height : '' }}{{ m.kind === 'AUDIO' && m.durationSec ? ' · ' + dur(m.durationSec) : '' }}</small></div>
      } @else {
        <span class="thumb"><i class="pi" [class.pi-video]="kind === 'VIDEO'" [class.pi-volume-up]="kind === 'AUDIO'" [class.pi-image]="kind === 'IMAGE'"></i></span>
        <div class="meta"><strong>{{ assetId ? 'Archivo no disponible' : 'Sin seleccionar' }}</strong><small>{{ help }}</small></div>
      }
      @if (!disabled) {
        <div class="acts">
          <button type="button" class="btn-lite" (click)="choose()"><i class="pi pi-images"></i> {{ assetId ? 'Cambiar' : 'Elegir' }}</button>
          @if (assetId) { <button type="button" class="icon-btn" (click)="changed.emit(null)" [attr.aria-label]="'Quitar ' + label"><i class="pi pi-times"></i></button> }
        </div>
      }
    </div>
  `,
  styleUrls: ['./diseno.styles.scss'],
})
export class MediaSlotComponent {
  private readonly picker = inject(MediaPickerService);
  private readonly store = inject(WebDesignStore);
  @Input() assetId: string | null = null;
  @Input() kind: 'IMAGE' | 'VIDEO' | 'AUDIO' = 'IMAGE';
  readonly KIND_TEXT = KIND_TEXT;
  readonly dur = formatDuration;
  @Input() label = 'archivo';
  @Input() help = '';
  @Input() folder: MediaFolder = 'FOTOS';
  @Input() disabled = false;
  @Output() readonly changed = new EventEmitter<string | null>();

  item(): MediaItem | undefined {
    return this.assetId ? this.store.mediaById().get(this.assetId) : undefined;
  }
  thumb(): string | null {
    return thumbOf(this.item());
  }
  async choose(): Promise<void> {
    const ids = await this.picker.pick({ kind: this.kind, multiple: false, folder: this.folder, title: `Elegir ${this.label}`, selected: this.assetId ? [this.assetId] : [] });
    if (ids?.length) this.changed.emit(ids[0]);
  }
}
