import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { PrimeTemplate } from 'primeng/api';
import { mediaUrl } from '../site-model';
import { FOLDER_LABEL, MEDIA_FOLDERS, type MediaFolder, type MediaItem } from '../services/web-site-api.service';
import { formatDuration, thumbOf } from './media-picker.component';
import { WebDesignStore, formatBytes } from './web-design.store';

@Component({
  selector: 'app-tab-biblioteca',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, DialogModule, ButtonModule, PrimeTemplate],
  template: `
    <div class="panel">
      <div class="top">
        <div>
          <h3><i class="pi pi-images"></i> Biblioteca multimedia</h3>
          <p class="sub">Archivos de la web de esta sucursal. Las fotos se optimizan al subirlas (WebP en 3 tamaños, sin datos de ubicación); los videos y audios se guardan tal cual.</p>
        </div>
        @if (store.canEdit) {
          <div class="ups">
            <select class="sel" [(ngModel)]="uploadFolder" aria-label="Carpeta para los archivos nuevos">
              @for (f of FOLDERS; track f) { <option [value]="f">Subir a: {{ FOLDER_LABEL[f] }}</option> }
            </select>
            <label class="btn-main">
              <i class="pi pi-upload"></i> Subir archivos
              <input type="file" hidden multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,.mp3,.m4a,.ogg,.wav" (change)="upload($event)" />
            </label>
          </div>
        }
      </div>

      @if (store.storage(); as st) {
        <div class="quota" [attr.aria-label]="'Espacio usado ' + fb(st.usedBytes) + ' de ' + fb(st.quotaBytes)">
          <div class="bar"><span [style.width.%]="(st.usedBytes / st.quotaBytes) * 100"></span></div>
          <small>{{ fb(st.usedBytes) }} de {{ fb(st.quotaBytes) }} usados · Fotos hasta {{ fb(store.limits().imageMaxBytes) }} (JPG, PNG, WebP) · Videos hasta {{ fb(store.limits().videoMaxBytes) }} y {{ store.limits().videoMaxSeconds }} s (MP4 H.264 o WebM) · Audios hasta {{ fb(store.limits().audioMaxBytes) }} y {{ store.limits().audioMaxSeconds / 60 }} min (MP3, M4A, OGG, WAV)</small>
        </div>
      }
      @for (u of store.uploads(); track u.id) {
        <div class="job" [class.err]="!!u.error">
          <span><i class="pi" [class.pi-spin]="!u.error" [class.pi-spinner]="!u.error" [class.pi-times-circle]="!!u.error"></i> {{ u.name }}</span>
          <span>{{ u.error ? u.error : u.progress < 100 ? 'Subiendo ' + u.progress + ' %' : 'Optimizando…' }}</span>
        </div>
      }

      <div class="filters">
        <input class="inp" type="search" placeholder="Buscar por nombre…" [ngModel]="q()" (ngModelChange)="q.set($event)" aria-label="Buscar archivo" />
        <div class="seg" role="radiogroup" aria-label="Tipo">
          <button type="button" [class.on]="kind() === ''" (click)="kind.set('')">Todos</button>
          <button type="button" [class.on]="kind() === 'IMAGE'" (click)="kind.set('IMAGE')"><i class="pi pi-image"></i> Imágenes</button>
          <button type="button" [class.on]="kind() === 'VIDEO'" (click)="kind.set('VIDEO')"><i class="pi pi-video"></i> Videos</button>
          <button type="button" [class.on]="kind() === 'AUDIO'" (click)="kind.set('AUDIO')"><i class="pi pi-volume-up"></i> Audios</button>
        </div>
        <select class="sel w" [ngModel]="folder()" (ngModelChange)="folder.set($event)" aria-label="Carpeta">
          <option value="">Todas las carpetas</option>
          @for (f of FOLDERS; track f) { <option [value]="f">{{ FOLDER_LABEL[f] }} ({{ countIn(f) }})</option> }
        </select>
        <select class="sel w" [ngModel]="usageFilter()" (ngModelChange)="usageFilter.set($event)" aria-label="Uso">
          <option value="">En uso y sin uso</option>
          <option value="used">Solo en uso</option>
          <option value="unused">Solo sin uso</option>
        </select>
        <div class="seg" aria-label="Vista">
          <button type="button" [class.on]="view() === 'grid'" (click)="view.set('grid')" aria-label="Cuadrícula"><i class="pi pi-th-large"></i></button>
          <button type="button" [class.on]="view() === 'list'" (click)="view.set('list')" aria-label="Lista"><i class="pi pi-list"></i></button>
        </div>
      </div>

      @if (view() === 'grid') {
        <div class="grid">
          @for (m of items(); track m.id) {
            <article class="card">
              <button type="button" class="ph" (click)="open(m)" [attr.aria-label]="'Ver ' + m.name">
                @if (thumbOf(m); as t) { <img [src]="t" [alt]="m.name" loading="lazy" /> } @else { <i class="pi" [class.pi-volume-up]="m.kind === 'AUDIO'" [class.pi-video]="m.kind !== 'AUDIO'"></i> }
                @if (m.kind === 'AUDIO') { <span class="play"><i class="pi pi-volume-up"></i>{{ m.durationSec ? ' ' + dur(m.durationSec) : '' }}</span> }
                @if (m.kind === 'VIDEO') { <span class="play"><i class="pi pi-play"></i>{{ m.durationSec ? ' ' + (m.durationSec | number: '1.0-0') + ' s' : '' }}</span> }
              </button>
              <div class="body">
                <strong [title]="m.name">{{ m.name }}</strong>
                <small>{{ fmt(m) }} · {{ fb(m.sizeBytes) }} · {{ m.createdAt | date: 'dd/MM/yyyy' }}</small>
                <span class="use" [class.on]="m.usage.inUse">
                  @if (m.usage.published.length) { <i class="pi pi-globe"></i> En la web publicada }
                  @else if (m.usage.draft.length) { <i class="pi pi-pencil"></i> En el borrador }
                  @else { Sin uso }
                </span>
              </div>
            </article>
          } @empty { <p class="empty">{{ store.media().length ? 'Ningún archivo coincide con el filtro.' : 'La biblioteca está vacía. Sube las fotos y videos del hotel para usarlos en la web.' }}</p> }
        </div>
      } @else {
        <div class="list-wrap">
          <table class="list">
            <thead><tr><th></th><th>Nombre</th><th>Formato</th><th>Tamaño</th><th>Carpeta</th><th>Subido</th><th>Uso</th></tr></thead>
            <tbody>
              @for (m of items(); track m.id) {
                <tr (click)="open(m)" tabindex="0" (keydown.enter)="open(m)">
                  <td>@if (thumbOf(m); as t) { <img [src]="t" alt="" /> } @else if (m.kind === 'AUDIO') { <i class="pi pi-volume-up"></i> }</td>
                  <td><strong>{{ m.name }}</strong><br /><small>{{ m.originalName }}</small></td>
                  <td>{{ fmt(m) }}{{ m.width ? ' · ' + m.width + '×' + m.height : '' }}</td>
                  <td class="num">{{ fb(m.sizeBytes) }}<br /><small>original {{ fb(m.originalSizeBytes) }}</small></td>
                  <td>{{ FOLDER_LABEL[m.folder] }}</td>
                  <td>{{ m.createdAt | date: 'dd/MM/yyyy HH:mm' }}<br /><small>{{ m.uploadedBy || '—' }}</small></td>
                  <td>{{ m.usage.published.length + m.usage.draft.length ? usageText(m) : 'Sin uso' }}</td>
                </tr>
              } @empty { <tr><td colspan="7" class="empty">Sin archivos.</td></tr> }
            </tbody>
          </table>
        </div>
      }
    </div>

    @if (detail(); as m) {
      <p-dialog [visible]="true" (visibleChange)="$event || detailId.set(null)" [modal]="true" [draggable]="false" [header]="m.name" [style]="{ width: '56rem', maxWidth: '96vw' }">
        <div class="det">
          <div class="media">
            @if (m.kind === 'VIDEO') {
              <video [src]="url(m.video)" [poster]="url(m.poster?.md) || ''" controls muted playsinline preload="metadata"></video>
            } @else if (m.kind === 'AUDIO') {
              <div class="audio-box"><i class="pi pi-volume-up"></i><audio [src]="url(m.audio)" controls preload="metadata"></audio></div>
            } @else {
              <img [src]="url(m.md)" [alt]="m.name" />
            }
          </div>
          <div class="info">
            @if (renaming()) {
              <fieldset class="stack" [disabled]="!store.canEdit">
                <div class="field"><label for="rn">Nombre</label><input id="rn" class="inp" maxlength="200" [(ngModel)]="editName" /></div>
                <div class="field"><label for="rf">Carpeta</label>
                  <select id="rf" class="sel" [(ngModel)]="editFolder">@for (f of FOLDERS; track f) { <option [value]="f">{{ FOLDER_LABEL[f] }}</option> }</select>
                </div>
                <div class="acts"><button type="button" class="btn-lite" (click)="renaming.set(false)">Cancelar</button><button type="button" class="btn-lite" [disabled]="!editName.trim()" (click)="saveRename(m)"><i class="pi pi-check"></i> Guardar</button></div>
              </fieldset>
            } @else {
              <dl>
                <dt>Formato</dt><dd>{{ fmt(m) }}{{ m.width ? ' · ' + m.width + ' × ' + m.height + ' px' : '' }}{{ m.durationSec ? ' · ' + (m.durationSec | number: '1.0-1') + ' s' : '' }}</dd>
                <dt>Tamaño</dt><dd>{{ fb(m.sizeBytes) }} (original {{ fb(m.originalSizeBytes) }}, {{ m.originalMime }})</dd>
                <dt>Archivo original</dt><dd>{{ m.originalName }}</dd>
                <dt>Carpeta</dt><dd>{{ FOLDER_LABEL[m.folder] }}</dd>
                <dt>Subido</dt><dd>{{ m.createdAt | date: 'dd/MM/yyyy HH:mm' }} · {{ m.uploadedBy || '—' }}</dd>
                @if (m.version > 1) { <dt>Reemplazado</dt><dd>{{ m.version - 1 }} vez/veces · última {{ m.updatedAt | date: 'dd/MM/yyyy HH:mm' }}</dd> }
              </dl>
              <div class="usage">
                <span class="lbl">Dónde se usa</span>
                @if (!m.usage.inUse) { <p class="hint">Sin uso en la web.</p> }
                @for (u of m.usage.published; track u) { <span class="pill ok"><i class="pi pi-globe"></i> Publicado · {{ u }}</span> }
                @for (u of m.usage.draft; track u) { <span class="pill info"><i class="pi pi-pencil"></i> Borrador · {{ u }}</span> }
                @for (u of m.usage.other; track u) { <span class="pill">{{ u }}</span> }
              </div>
              @if (store.canEdit) {
                <div class="acts">
                  <button type="button" class="btn-lite" (click)="startRename(m)"><i class="pi pi-pencil"></i> Renombrar / mover</button>
                  <label class="btn-lite">
                    <i class="pi pi-refresh"></i> Reemplazar
                    <input type="file" hidden [accept]="m.kind === 'VIDEO' ? 'video/mp4,video/webm' : m.kind === 'AUDIO' ? 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,.mp3,.m4a,.ogg,.wav' : 'image/jpeg,image/png,image/webp'" (change)="replace($event, m)" />
                  </label>
                  @if (store.canDelete) {
                    <button type="button" class="btn-lite danger" [disabled]="m.usage.published.length > 0" [title]="m.usage.published.length ? 'Está en la página publicada' : ''" (click)="askDelete(m)"><i class="pi pi-trash"></i> Eliminar</button>
                  }
                </div>
                @if (m.usage.published.length) { <p class="hint"><i class="pi pi-info-circle"></i><span>Se muestra en la web publicada: para eliminarlo, quítalo del borrador y publica. Si lo reemplazas, el cambio queda en el borrador hasta publicar.</span></p> }
              }
            }
          </div>
        </div>
      </p-dialog>
    }

    @if (confirmDel(); as c) {
      <p-dialog [visible]="true" (visibleChange)="$event || confirmDel.set(null)" [modal]="true" [draggable]="false" header="Eliminar archivo" [style]="{ width: '30rem', maxWidth: '96vw' }">
        @if (c.inUse) {
          <p class="note"><i class="pi pi-exclamation-triangle"></i><span>«{{ c.item.name }}» se usa en el borrador: {{ c.item.usage.draft.join(', ') }}. Si lo eliminas, se quitará de esas secciones.</span></p>
        } @else {
          <p>¿Eliminar «{{ c.item.name }}» de la biblioteca? Esta acción no se puede deshacer.</p>
        }
        <ng-template pTemplate="footer">
          <p-button label="Cancelar" [text]="true" (onClick)="confirmDel.set(null)" />
          <p-button label="Eliminar" icon="pi pi-trash" severity="danger" [loading]="deleting()" (onClick)="doDelete(c.item, c.inUse)" />
        </ng-template>
      </p-dialog>
    }
  `,
  styles: [`
    .top { display: flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap; align-items: flex-start; }
    .ups { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    .ups .sel { width: auto; }
    .btn-main { display: inline-flex; align-items: center; gap: 0.4rem; background: var(--p-primary-color, #10b981); color: var(--p-primary-contrast-color, #fff); border-radius: 8px; padding: 0.55rem 0.9rem; font-weight: 700; font-size: 0.88rem; cursor: pointer; }
    .btn-main:focus-within { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .quota { margin: 0.4rem 0 0.9rem; display: flex; flex-direction: column; gap: 0.3rem; }
    .quota .bar { height: 6px; border-radius: 4px; background: rgba(148,163,184,0.2); overflow: hidden; }
    .quota .bar span { display: block; height: 100%; background: var(--p-primary-color, #10b981); min-width: 2px; }
    .quota small { color: var(--p-text-muted-color, #a1a1aa); font-size: 0.75rem; }
    .job { display: flex; justify-content: space-between; gap: 1rem; font-size: 0.8rem; padding: 0.45rem 0.7rem; border-radius: 8px; background: rgba(148,163,184,0.12); margin-bottom: 0.4rem; }
    .job.err { background: rgba(239,68,68,0.12); color: #ef4444; }
    .filters { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; align-items: center; }
    .filters .inp { flex: 1; min-width: 180px; }
    .filters .w { width: auto; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 0.9rem; }
    .card { border: 1px solid var(--p-content-border-color, #3f3f46); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
    .ph { position: relative; aspect-ratio: 4 / 3; border: 0; padding: 0; background: rgba(148,163,184,0.12); cursor: pointer; display: flex; align-items: center; justify-content: center; color: var(--p-text-muted-color, #a1a1aa); font-size: 1.5rem; }
    .ph img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .ph:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: -2px; }
    .play { position: absolute; top: 6px; left: 6px; background: rgba(0,0,0,0.65); color: #fff; font-size: 0.7rem; padding: 0.15rem 0.45rem; border-radius: 6px; }
    .body { padding: 0.55rem 0.65rem; display: flex; flex-direction: column; gap: 0.15rem; font-size: 0.82rem; }
    .body strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .body small { color: var(--p-text-muted-color, #a1a1aa); font-size: 0.72rem; }
    .use { font-size: 0.72rem; color: var(--p-text-muted-color, #a1a1aa); margin-top: 0.15rem; }
    .use.on { color: #10b981; font-weight: 600; }
    .empty { grid-column: 1 / -1; text-align: center; color: var(--p-text-muted-color, #a1a1aa); padding: 2rem 0; }
    .list-wrap { overflow-x: auto; }
    .list { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
    .list th { text-align: left; font-size: 0.72rem; color: var(--p-text-muted-color, #a1a1aa); padding: 0.4rem; border-bottom: 1px solid var(--p-content-border-color, #3f3f46); }
    .list td { padding: 0.45rem 0.4rem; border-bottom: 1px solid rgba(148,163,184,0.12); vertical-align: middle; }
    .list tr { cursor: pointer; }
    .list tbody tr:hover, .list tbody tr:focus-visible { background: rgba(148,163,184,0.08); outline: none; }
    .list img { width: 56px; height: 40px; object-fit: cover; border-radius: 6px; display: block; }
    .list small { color: var(--p-text-muted-color, #a1a1aa); }
    .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .det { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 1.2rem; }
    @media (max-width: 760px) { .det { grid-template-columns: 1fr; } }
    .media { background: rgba(0,0,0,0.25); border-radius: 10px; overflow: hidden; display: flex; align-items: center; justify-content: center; min-height: 220px; }
    .media img, .media video { width: 100%; max-height: 60vh; object-fit: contain; display: block; }
    .audio-box { display: flex; flex-direction: column; align-items: center; gap: 1rem; padding: 2.5rem 1rem; font-size: 2.4rem; color: var(--p-text-muted-color, #a1a1aa); }
    .audio-box audio { width: 100%; max-width: 32rem; }
    dl { display: grid; grid-template-columns: auto 1fr; gap: 0.35rem 0.8rem; margin: 0 0 1rem; font-size: 0.83rem; }
    dt { color: var(--p-text-muted-color, #a1a1aa); }
    dd { margin: 0; word-break: break-word; }
    .usage { display: flex; flex-direction: column; gap: 0.3rem; align-items: flex-start; margin-bottom: 1rem; }
    .usage .pill { font-weight: 600; }
    .acts { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-bottom: 0.6rem; }
    label.btn-lite { cursor: pointer; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class TabBibliotecaComponent {
  readonly store = inject(WebDesignStore);
  readonly FOLDERS = MEDIA_FOLDERS;
  readonly FOLDER_LABEL = FOLDER_LABEL;
  readonly thumbOf = thumbOf;
  readonly fb = formatBytes;
  uploadFolder: MediaFolder = 'FOTOS';

  readonly q = signal('');
  readonly kind = signal<'' | 'IMAGE' | 'VIDEO' | 'AUDIO'>('');
  readonly dur = formatDuration;
  readonly folder = signal<MediaFolder | ''>('');
  readonly usageFilter = signal<'' | 'used' | 'unused'>('');
  readonly view = signal<'grid' | 'list'>('grid');
  readonly detailId = signal<string | null>(null);
  readonly renaming = signal(false);
  readonly confirmDel = signal<{ item: MediaItem; inUse: boolean } | null>(null);
  readonly deleting = signal(false);
  editName = '';
  editFolder: MediaFolder = 'GENERAL';

  /** Detail follows the library (after replace/rename the item is refreshed). */
  readonly detail = computed(() => {
    const id = this.detailId();
    return id ? this.store.mediaById().get(id) ?? null : null;
  });
  readonly items = computed(() => {
    const q = this.q().trim().toLowerCase();
    const k = this.kind();
    const f = this.folder();
    const u = this.usageFilter();
    return this.store.media().filter((m) =>
      (!q || m.name.toLowerCase().includes(q) || m.originalName.toLowerCase().includes(q)) &&
      (!k || m.kind === k) && (!f || m.folder === f) &&
      (!u || (u === 'used' ? m.usage.inUse : !m.usage.inUse)));
  });

  countIn(f: MediaFolder): number {
    return this.store.media().filter((m) => m.folder === f).length;
  }
  fmt(m: MediaItem): string {
    if (m.kind === 'VIDEO') return m.mime === 'video/webm' ? 'WebM' : 'MP4';
    if (m.kind === 'AUDIO') return ({ 'audio/mpeg': 'MP3', 'audio/mp4': 'M4A', 'audio/ogg': 'OGG', 'audio/wav': 'WAV' } as Record<string, string>)[m.mime] ?? 'Audio';
    return 'WebP';
  }
  url(p: string | null | undefined): string | null {
    return mediaUrl(p ?? null);
  }
  usageText(m: MediaItem): string {
    return [...m.usage.published.map((x) => `Publicado: ${x}`), ...m.usage.draft.filter((x) => !m.usage.published.includes(x)).map((x) => `Borrador: ${x}`)].join(' · ');
  }
  open(m: MediaItem): void {
    this.renaming.set(false);
    this.detailId.set(m.id);
  }
  async upload(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    for (const f of files) {
      const isAudio = f.type.startsWith('audio/') || /\.(mp3|m4a|ogg|wav)$/i.test(f.name);
      const folder = isAudio && this.uploadFolder === 'FOTOS' ? 'AUDIO' : f.type.startsWith('video/') && this.uploadFolder === 'FOTOS' ? 'VIDEOS' : this.uploadFolder;
      await this.store.upload(f, folder);
    }
  }
  async replace(ev: Event, m: MediaItem): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const item = await this.store.upload(file, m.folder, m.id);
    if (item?.replacedAsNew) this.detailId.set(item.id);
  }
  startRename(m: MediaItem): void {
    this.editName = m.name;
    this.editFolder = m.folder;
    this.renaming.set(true);
  }
  async saveRename(m: MediaItem): Promise<void> {
    await this.store.rename(m.id, { name: this.editName.trim(), folder: this.editFolder });
    this.renaming.set(false);
  }
  askDelete(m: MediaItem): void {
    this.confirmDel.set({ item: m, inUse: m.usage.draft.length > 0 });
  }
  async doDelete(m: MediaItem, confirmed: boolean): Promise<void> {
    this.deleting.set(true);
    const r = await this.store.remove(m.id, confirmed);
    this.deleting.set(false);
    if (r === 'IN_USE') { this.confirmDel.set({ item: m, inUse: true }); return; }
    this.confirmDel.set(null);
    if (r === 'OK') this.detailId.set(null);
  }
}
