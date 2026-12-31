import { Component, EventEmitter, HostListener, Input, OnInit, Output, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DialogModule } from 'primeng/dialog';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import type { CatalogConfig, CatalogRoom, CatalogType } from '../site-model';
import type { PmsRoomType } from '../services/web-site-api.service';
import { MediaPickerComponent, MediaPickerService, MediaSlotComponent, thumbOf } from '../diseno/media-picker.component';
import { WebPreviewComponent } from '../diseno/preview.component';
import { PublicationBarComponent } from '../diseno/publication-bar.component';
import { WebDesignStore } from '../diseno/web-design.store';

type Tab = 'categorias' | 'habitaciones';

const ROOM_STATUS: Record<string, string> = {
  FREE: 'Disponible', DISPONIBLE: 'Disponible', OCCUPIED: 'Ocupada', OCUPADA: 'Ocupada', RESERVADA: 'Reservada',
  CLEANING: 'Limpieza', LIMPIEZA_SOLICITADA: 'Limpieza', LIMPIEZA_EN_ESPERA: 'Limpieza', LIMPIEZA_EN_CURSO: 'Limpieza',
  REQUIERE_REPASO: 'Repaso', MAINTENANCE: 'Mantenimiento', MANTENIMIENTO: 'Mantenimiento',
};
const CURRENCY: Record<string, string> = { PEN: 'S/', USD: 'US$', EUR: '€' };

const newType = (t: PmsRoomType): CatalogType => ({
  roomTypeId: t.id, published: false, featured: false, name: '', summary: '', description: '',
  coverAssetId: null, galleryAssetIds: [], hiddenAttributeIds: [],
  rateIds: t.rates.filter((r) => r.status === 'active').map((r) => r.id),
});
const newRoom = (id: string): CatalogRoom => ({ roomId: id, published: true, featured: false, name: '', description: '', galleryAssetIds: [] });

/** Ordered thumbnails of a gallery (photos and videos) with add / remove / reorder. */
@Component({
  selector: 'app-gallery-editor',
  standalone: true,
  template: `
    <div class="thumbs">
      @for (id of ids; track id; let i = $index; let last = $last) {
        <div class="th">
          @if (thumb(id); as t) { <img [src]="t" alt="" /> } @else { <span class="miss"><i class="pi pi-image"></i></span> }
          @if (isVideo(id)) { <span class="vid"><i class="pi pi-play"></i></span> }
          @if (i === 0 && firstIsCover) { <span class="first">Principal</span> }
          @if (!disabled) {
            <button type="button" class="x" (click)="remove(i)" aria-label="Quitar"><i class="pi pi-times"></i></button>
            <div class="mv">
              <button type="button" [disabled]="i === 0" (click)="move(i, -1)" aria-label="Mover a la izquierda">◀</button>
              <button type="button" [disabled]="last" (click)="move(i, 1)" aria-label="Mover a la derecha">▶</button>
            </div>
          }
        </div>
      }
      @if (!disabled && ids.length < max) { <button type="button" class="add" (click)="add()"><i class="pi pi-plus"></i> Agregar</button> }
      @if (!ids.length && disabled) { <span class="empty">Sin fotos</span> }
    </div>
  `,
  styles: [`
    .th { position: relative; }
    .vid { position: absolute; left: 6px; top: 6px; background: rgba(0,0,0,0.65); color: #fff; border-radius: 6px; padding: 0.05rem 0.35rem; font-size: 0.65rem; }
    .first { position: absolute; left: 6px; bottom: 6px; background: rgba(0,0,0,0.65); color: #fff; border-radius: 6px; padding: 0.05rem 0.35rem; font-size: 0.62rem; }
    .miss { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; }
    .empty { font-size: 0.8rem; color: var(--p-text-muted-color, #a1a1aa); }
  `],
  styleUrls: ['../diseno/diseno.styles.scss'],
})
export class GalleryEditorComponent {
  private readonly store = inject(WebDesignStore);
  private readonly picker = inject(MediaPickerService);
  @Input() ids: string[] = [];
  @Input() max = 12;
  @Input() title = 'Agregar a la galería';
  @Input() disabled = false;
  @Input() firstIsCover = false;
  @Output() readonly changed = new EventEmitter<string[]>();

  thumb(id: string): string | null {
    return thumbOf(this.store.mediaById().get(id));
  }
  isVideo(id: string): boolean {
    return this.store.mediaById().get(id)?.kind === 'VIDEO';
  }
  async add(): Promise<void> {
    const picked = await this.picker.pick({ kind: 'MEDIA', multiple: true, folder: 'HABITACIONES', title: this.title, selected: [] });
    if (!picked?.length) return;
    this.changed.emit([...this.ids, ...picked.filter((id) => !this.ids.includes(id))].slice(0, this.max));
  }
  remove(i: number): void {
    this.changed.emit(this.ids.filter((_, k) => k !== i));
  }
  move(i: number, dir: -1 | 1): void {
    const a = [...this.ids];
    [a[i], a[i + dir]] = [a[i + dir], a[i]];
    this.changed.emit(a);
  }
}

/**
 * WEB Y RESERVAS ONLINE › Catálogo web (FASE 03). Decides what is sold on the web and how it is
 * presented. Names, capacity, attributes, rates and prices are read live from the PMS; this screen
 * only stores web decisions in the same draft as «Diseño y contenido».
 */
@Component({
  selector: 'app-web-catalogo',
  standalone: true,
  imports: [
    DecimalPipe, FormsModule, RouterLink, DialogModule, ToggleSwitchModule,
    PublicationBarComponent, MediaPickerComponent, MediaSlotComponent, WebPreviewComponent, GalleryEditorComponent,
  ],
  providers: [WebDesignStore, MediaPickerService],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Catálogo web</h1>
          <p class="muted">Elige qué categorías y habitaciones se venden en la web y cómo se presentan. Nombres, capacidad, atributos y precios se leen en vivo del PMS; aquí solo se guardan las decisiones de la web, en el mismo borrador que Diseño y contenido.</p>
        </div>
      </header>

      @if (store.state()) {
        <app-publication-bar previewLabel="Vista previa" (preview)="preview.set($event)" />

        @if (!src()) {
          <p class="muted"><i class="pi pi-spin pi-spinner"></i> Cargando categorías y habitaciones del PMS…</p>
        } @else {
          @if (!store.draft()?.catalog?.initialized) {
            <p class="hint"><i class="pi pi-info-circle"></i><span><b>Propuesta inicial:</b> refleja lo que la web muestra hoy (todas las categorías activas con sus tarifas activas y todas sus habitaciones). Al hacer el primer cambio se convierte en tu catálogo.</span></p>
          }
          <p class="hint rule"><i class="pi pi-shield"></i><span>Regla de visibilidad: algo se vende en la web solo si está <b>publicado aquí</b> y <b>activo en el PMS</b>. Las habitaciones también deben tener su categoría publicada y no estar bloqueadas por mantenimiento. La disponibilidad se lee en vivo de la operación.</span></p>

          <div class="tabs" role="tablist">
            <button type="button" role="tab" [attr.aria-selected]="tab() === 'categorias'" [class.on]="tab() === 'categorias'" (click)="setTab('categorias')"><i class="pi pi-th-large"></i> Categorías <span class="cnt">{{ soldTypes() }}/{{ typeRows().length }}</span></button>
            <button type="button" role="tab" [attr.aria-selected]="tab() === 'habitaciones'" [class.on]="tab() === 'habitaciones'" (click)="setTab('habitaciones')"><i class="pi pi-home"></i> Habitaciones <span class="cnt">{{ soldRooms() }}/{{ roomRows().length }}</span></button>
          </div>

          @if (tab() === 'categorias') {
            <div class="layout">
              <nav class="list panel" aria-label="Categorías">
                <ul>
                  @for (r of typeRows(); track r.pms.id; let i = $index; let last = $last) {
                    <li [class.sel]="selectedType() === r.pms.id">
                      <button type="button" class="pick" (click)="selectedType.set(r.pms.id)" [attr.aria-current]="selectedType() === r.pms.id">
                        <span class="nm">{{ r.cfg?.name || r.pms.name }}</span>
                        <span class="chips">
                          @if (r.pms.status !== 'active') { <span class="pill bad">Inactiva en el PMS</span> }
                          @else if (r.sold) { <span class="pill ok">Se vende</span> }
                          @else if (!r.cfg) { <span class="pill">Nueva en el PMS</span> }
                          @else { <span class="pill">Sin publicar</span> }
                          @if (r.cfg?.featured) { <span class="pill star"><i class="pi pi-star-fill"></i> Destacada</span> }
                          @if (r.warnings.length) { <span class="pill warn" [title]="r.warnings.join(' · ')"><i class="pi pi-exclamation-triangle"></i> {{ r.warnings.length }}</span> }
                        </span>
                      </button>
                      <div class="ops">
                        <button type="button" class="icon-btn" [disabled]="!store.canEdit || i === 0" (click)="moveType(i, -1)" [attr.aria-label]="'Subir ' + r.pms.name"><i class="pi pi-arrow-up"></i></button>
                        <button type="button" class="icon-btn" [disabled]="!store.canEdit || last" (click)="moveType(i, 1)" [attr.aria-label]="'Bajar ' + r.pms.name"><i class="pi pi-arrow-down"></i></button>
                      </div>
                    </li>
                  } @empty { <li class="muted pad">No hay categorías en el PMS. Créalas en <a routerLink="/settings/tipos-habitacion">Tipos de habitación</a>.</li> }
                </ul>
              </nav>

              @if (typeRow(); as r) {
                <fieldset class="stack editor panel" [disabled]="!store.canEdit">
                  <div class="ed-head">
                    <div>
                      <h3>{{ r.cfg?.name || r.pms.name }}</h3>
                      <small class="muted">En el PMS: «{{ r.pms.name }}» · capacidad {{ r.pms.capacity }} · {{ r.pms.roomsCount }} habitación(es) · <a routerLink="/settings/tipos-habitacion">Editar en Tipos de habitación</a></small>
                    </div>
                  </div>
                  @if (r.pms.status !== 'active') {
                    <p class="note"><i class="pi pi-ban"></i><span><b>Inactiva en el PMS — no se comercializa.</b> Aunque esté publicada aquí, no aparecerá en la web mientras siga inactiva en Tipos de habitación.</span></p>
                  }
                  <div class="grid2">
                    <div class="row-sw"><div><strong>Publicar en la web</strong><small>Muestra la categoría y sus habitaciones.</small></div>
                      <p-toggleswitch [ngModel]="r.cfg?.published ?? false" (ngModelChange)="setType(r.pms, 'published', $event)" [disabled]="!store.canEdit" ariaLabel="Publicar categoría" /></div>
                    <div class="row-sw"><div><strong>Destacada</strong><small>Aparece primero y con distintivo.</small></div>
                      <p-toggleswitch [ngModel]="r.cfg?.featured ?? false" (ngModelChange)="setType(r.pms, 'featured', $event)" [disabled]="!store.canEdit" ariaLabel="Categoría destacada" /></div>
                  </div>

                  <div class="grid2">
                    <div class="field">
                      <label for="tn">Nombre comercial</label>
                      <input id="tn" class="inp" maxlength="80" [placeholder]="r.pms.name" [ngModel]="r.cfg?.name ?? ''" (ngModelChange)="setType(r.pms, 'name', $event)" />
                      <small class="muted">Vacío = se usa el nombre del PMS.</small>
                    </div>
                    <div class="field">
                      <label for="ts">Resumen corto</label>
                      <input id="ts" class="inp" maxlength="300" placeholder="Ej.: Ideal para parejas, con baño privado" [ngModel]="r.cfg?.summary ?? ''" (ngModelChange)="setType(r.pms, 'summary', $event)" />
                    </div>
                  </div>
                  <div class="field">
                    <label for="td">Descripción</label>
                    <textarea id="td" class="ta" rows="4" maxlength="3000" [placeholder]="r.pms.description || 'Sin descripción en el PMS'" [ngModel]="r.cfg?.description ?? ''" (ngModelChange)="setType(r.pms, 'description', $event)"></textarea>
                    <small class="muted">Vacía = se usa la descripción del PMS.</small>
                  </div>

                  <div class="grid2">
                    <div class="field"><span class="lbl">Foto de portada</span>
                      <app-media-slot [assetId]="r.cfg?.coverAssetId ?? null" label="portada de la categoría" folder="HABITACIONES" help="Se muestra en la tarjeta de la categoría." [disabled]="!store.canEdit" (changed)="setType(r.pms, 'coverAssetId', $event)" />
                    </div>
                    <div class="field"><span class="lbl">Galería (fotos y videos)</span>
                      <app-gallery-editor [ids]="r.cfg?.galleryAssetIds ?? []" [max]="24" [title]="'Galería de ' + (r.cfg?.name || r.pms.name)" [disabled]="!store.canEdit" (changed)="setType(r.pms, 'galleryAssetIds', $event)" />
                      <small class="muted">Los videos se muestran pausados y con controles: nunca suenan solos.</small>
                    </div>
                  </div>

                  <div class="grid2">
                    <div class="field"><span class="lbl">Atributos visibles</span>
                      <div class="checks">
                        @for (a of r.pms.attributes; track a.id) {
                          <label class="ck" [class.off]="a.status !== 'active'">
                            <input type="checkbox" [checked]="a.status === 'active' && !(r.cfg?.hiddenAttributeIds ?? []).includes(a.id)" [disabled]="!store.canEdit || a.status !== 'active'" (change)="toggleAttr(r.pms, a.id, $any($event.target).checked)" />
                            <i [class]="a.icon || 'pi pi-check-circle'"></i> {{ a.name }}@if (a.status !== 'active') { <small> · inactivo en el PMS</small> }
                          </label>
                        } @empty { <small class="muted">La categoría no tiene atributos en el PMS. <a routerLink="/settings/atributos">Atributos</a></small> }
                      </div>
                    </div>
                    <div class="field"><span class="lbl">Tarifas que se muestran en la web</span>
                      <div class="checks">
                        @for (t of r.pms.rates; track t.id) {
                          <label class="ck" [class.off]="t.status !== 'active'">
                            <input type="checkbox" [checked]="t.status === 'active' && (r.cfg?.rateIds ?? []).includes(t.id)" [disabled]="!store.canEdit || t.status !== 'active'" (change)="toggleRate(r.pms, t.id, $any($event.target).checked)" />
                            <span class="rl">{{ t.label }}</span><b>{{ cur() }} {{ t.price | number: '1.2-2' }}</b>
                            @if (t.special) { <span class="pill">Especial</span> }
                            @if (t.status !== 'active') { <small>· inactiva en el PMS</small> }
                          </label>
                        } @empty { <small class="muted">La categoría no tiene tarifas. <a routerLink="/settings/tarifas-base">Tarifas</a></small> }
                      </div>
                      @if (r.priceFrom; as pf) { <small class="muted">En la web: «Desde {{ cur() }} {{ pf.price | number: '1.2-2' }} · {{ pf.label }}». Precios en vivo del PMS.</small> }
                      @else { <small class="muted">Sin tarifas elegidas: la web mostrará «Consultar tarifas».</small> }
                    </div>
                  </div>

                  @if (r.warnings.length) {
                    <ul class="warns">@for (w of r.warnings; track w) { <li><i class="pi pi-exclamation-triangle"></i> {{ w }}</li> }</ul>
                  }
                </fieldset>
              }
            </div>
          }

          @if (tab() === 'habitaciones') {
            <div class="panel">
              <div class="tool">
                <select class="sel" [ngModel]="roomType()" (ngModelChange)="roomType.set($event)" aria-label="Filtrar por categoría">
                  <option value="">Todas las categorías</option>
                  @for (t of src()!.types; track t.id) { <option [value]="t.id">{{ t.name }}</option> }
                </select>
                <input class="inp" type="search" placeholder="Buscar N° de habitación…" [ngModel]="roomQ()" (ngModelChange)="roomQ.set($event)" aria-label="Buscar habitación" />
                @if (store.canEdit && importable().length) {
                  <button type="button" class="btn-lite" [disabled]="importing()" (click)="importPhotos(importable())"><i class="pi" [class.pi-download]="!importing()" [class.pi-spin]="importing()" [class.pi-spinner]="importing()"></i> Importar fotos del PMS ({{ importable().length }})</button>
                }
              </div>
              <p class="hint"><i class="pi pi-info-circle"></i><span>Las habitaciones heredan la publicación de su categoría. «Importar fotos del PMS» copia a la biblioteca la foto ya cargada en cada habitación (sin modificar la habitación) y la agrega a su galería.</span></p>
              <div class="list-wrap">
                <table class="rooms">
                  <thead><tr><th>Orden</th><th>N°</th><th>Piso</th><th>Categoría</th><th>Estado en el PMS</th><th>En la web</th><th>Publicada</th><th>Destacada</th><th>Fotos</th><th></th></tr></thead>
                  <tbody>
                    @for (r of visibleRooms(); track r.pms.id) {
                      <tr [class.dim]="!r.sold">
                        <td class="ord">
                          <button type="button" class="icon-btn" [disabled]="!store.canEdit || r.pos === 0" (click)="moveRoom(r.pms.id, -1)" [attr.aria-label]="'Subir ' + r.pms.number"><i class="pi pi-arrow-up"></i></button>
                          <button type="button" class="icon-btn" [disabled]="!store.canEdit || r.pos === roomRows().length - 1" (click)="moveRoom(r.pms.id, 1)" [attr.aria-label]="'Bajar ' + r.pms.number"><i class="pi pi-arrow-down"></i></button>
                        </td>
                        <td><strong>{{ r.pms.number }}</strong>@if (r.cfg?.name) { <br /><small>{{ r.cfg!.name }}</small> }</td>
                        <td>{{ r.pms.floor || '—' }}</td>
                        <td>{{ r.typeName }}</td>
                        <td>{{ statusLabel(r.pms.status) }}@if (r.pms.blocked) { <br /><span class="pill bad">Bloqueada</span> }</td>
                        <td>@if (r.sold) { <span class="pill ok">Se vende</span> } @else { <span class="pill" [title]="r.reason">{{ r.reasonShort }}</span> }</td>
                        <td><p-toggleswitch [ngModel]="r.cfg?.published ?? true" (ngModelChange)="setRoom(r.pms.id, 'published', $event)" [disabled]="!store.canEdit" [ariaLabel]="'Publicar habitación ' + r.pms.number" /></td>
                        <td><button type="button" class="star-btn" [class.on]="r.cfg?.featured" [disabled]="!store.canEdit" (click)="setRoom(r.pms.id, 'featured', !r.cfg?.featured)" [attr.aria-label]="'Destacar habitación ' + r.pms.number" [attr.aria-pressed]="!!r.cfg?.featured"><i class="pi" [class.pi-star-fill]="r.cfg?.featured" [class.pi-star]="!r.cfg?.featured"></i></button></td>
                        <td>{{ (r.cfg?.galleryAssetIds ?? []).length }}@if (r.pms.hasPmsPhoto) { <small class="muted"> · foto en el PMS</small> }</td>
                        <td><button type="button" class="btn-lite" (click)="editRoom.set(r.pms.id)"><i class="pi pi-pencil"></i> {{ store.canEdit ? 'Editar' : 'Ver' }}</button></td>
                      </tr>
                    } @empty { <tr><td colspan="10" class="empty">Ninguna habitación coincide con el filtro.</td></tr> }
                  </tbody>
                </table>
              </div>
            </div>
          }
        }
      } @else {
        <p class="muted">@if (store.loading()) { <i class="pi pi-spin pi-spinner"></i> Cargando… } @else { No se pudo cargar la configuración web. }</p>
      }
    </section>

    @if (roomEdit(); as r) {
      <p-dialog [visible]="true" (visibleChange)="$event || editRoom.set(null)" [modal]="true" [draggable]="false" [header]="'Habitación ' + r.pms.number + ' · ' + r.typeName" [style]="{ width: '44rem', maxWidth: '96vw' }">
        <fieldset class="stack" [disabled]="!store.canEdit">
          @if (!r.sold) { <p class="note"><i class="pi pi-eye-slash"></i><span>{{ r.reason }}</span></p> }
          <div class="field">
            <label for="rn">Nombre comercial (opcional)</label>
            <input id="rn" class="inp" maxlength="80" [placeholder]="'Habitación ' + r.pms.number" [ngModel]="r.cfg?.name ?? ''" (ngModelChange)="setRoom(r.pms.id, 'name', $event)" />
          </div>
          <div class="field">
            <label for="rd">Descripción (opcional)</label>
            <textarea id="rd" class="ta" rows="3" maxlength="2000" placeholder="Vacía = se usa la de la categoría" [ngModel]="r.cfg?.description ?? ''" (ngModelChange)="setRoom(r.pms.id, 'description', $event)"></textarea>
          </div>
          <div class="field"><span class="lbl">Galería (fotos y videos)</span>
            <app-gallery-editor [ids]="r.cfg?.galleryAssetIds ?? []" [max]="12" [firstIsCover]="true" [title]="'Galería de la habitación ' + r.pms.number" [disabled]="!store.canEdit" (changed)="setRoom(r.pms.id, 'galleryAssetIds', $event)" />
            @if (store.canEdit && r.pms.hasPmsPhoto) {
              <button type="button" class="btn-lite mt" [disabled]="importing()" (click)="importPhotos([r.pms.id])"><i class="pi pi-download"></i> Usar la foto del PMS</button>
            }
          </div>
          <div class="field"><span class="lbl">Atributos (del PMS)</span>
            <div class="pills">@for (a of r.pms.attributes; track a.id) { <span class="pill">{{ a.name }}</span> } @empty { <small class="muted">Sin atributos.</small> }</div>
          </div>
        </fieldset>
      </p-dialog>
    }

    <app-media-picker />
    @if (preview(); as dev) { <app-web-preview [initialDevice]="dev" anchor="habitaciones" (closed)="preview.set(null)" /> }
  `,
  styles: [`
    .rule { margin-top: -0.3rem; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin: 0.6rem 0 1.1rem; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .cnt { font-size: 0.68rem; background: rgba(148,163,184,0.2); border-radius: 999px; padding: 0 0.45rem; }
    .layout { display: grid; grid-template-columns: minmax(250px, 330px) 1fr; gap: 1rem; align-items: start; }
    @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
    .list ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.3rem; }
    .list li { display: flex; align-items: center; gap: 0.3rem; border-radius: 10px; padding: 0.2rem; border: 1px solid transparent; }
    .list li.sel { border-color: var(--p-primary-color, #10b981); background: rgba(16,185,129,0.06); }
    .pick { flex: 1; text-align: left; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0.45rem 0.5rem; display: flex; flex-direction: column; gap: 0.3rem; }
    .pick .nm { font-weight: 600; }
    .chips { display: flex; gap: 0.3rem; flex-wrap: wrap; }
    .ops { display: flex; flex-direction: column; }
    .pad { padding: 0.8rem; }
    .pill.bad { background: rgba(239,68,68,0.14); color: #ef4444; }
    .pill.warn { background: rgba(245,158,11,0.16); color: #d97706; }
    .pill.star { background: rgba(234,179,8,0.16); color: #ca8a04; }
    .ed-head h3 { margin: 0; }
    .checks { display: flex; flex-direction: column; gap: 0.35rem; }
    .ck { display: flex; align-items: center; gap: 0.45rem; font-size: 0.88rem; cursor: pointer; }
    .ck.off { opacity: 0.55; cursor: default; }
    .ck .rl { flex: 1; }
    .warns { margin: 0; padding: 0.7rem 0.9rem; list-style: none; border-radius: 10px; background: rgba(245,158,11,0.1); color: #b45309; font-size: 0.84rem; display: flex; flex-direction: column; gap: 0.25rem; }
    .tool { display: flex; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.7rem; }
    .tool .inp { flex: 1; min-width: 180px; }
    .tool .sel { width: auto; }
    .list-wrap { overflow-x: auto; }
    table.rooms { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
    table.rooms th { text-align: left; font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--p-text-muted-color, #a1a1aa); padding: 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #3f3f46); white-space: nowrap; }
    table.rooms td { padding: 0.45rem 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #2b2b30); vertical-align: middle; }
    tr.dim td { opacity: 0.7; }
    .ord { white-space: nowrap; }
    .star-btn { background: none; border: 0; cursor: pointer; font-size: 1.05rem; color: var(--p-text-muted-color, #a1a1aa); }
    .star-btn.on { color: #eab308; }
    .empty { text-align: center; color: var(--p-text-muted-color, #a1a1aa); padding: 1.5rem; }
    .pills { display: flex; gap: 0.35rem; flex-wrap: wrap; }
    .mt { margin-top: 0.5rem; }
  `],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss', '../diseno/diseno.styles.scss'],
})
export class WebCatalogoComponent implements OnInit {
  readonly store = inject(WebDesignStore);
  private readonly messages = inject(MessageService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly tab = signal<Tab>('categorias');
  readonly preview = signal<'desktop' | 'mobile' | null>(null);
  readonly selectedType = signal<string | null>(null);
  readonly roomType = signal('');
  readonly roomQ = signal('');
  readonly editRoom = signal<string | null>(null);
  readonly importing = signal(false);

  readonly src = this.store.catalogSource;
  readonly cur = computed(() => CURRENCY[this.src()?.currency ?? 'PEN'] ?? this.src()?.currency ?? '');

  /** Categories in web order: those in the catalog first, then new PMS categories (not published). */
  readonly typeRows = computed(() => {
    const src = this.src();
    const cat = this.store.catalog();
    if (!src || !cat) return [];
    const byId = new Map(src.types.map((t) => [t.id, t]));
    const listed = cat.types.filter((c) => byId.has(c.roomTypeId)).map((c) => ({ pms: byId.get(c.roomTypeId)!, cfg: c as CatalogType | null }));
    const extra = src.types.filter((t) => !cat.types.some((c) => c.roomTypeId === t.id)).map((t) => ({ pms: t, cfg: null as CatalogType | null }));
    return [...listed, ...extra].map(({ pms, cfg }) => {
      const active = pms.status === 'active';
      const rates = pms.rates.filter((r) => r.status === 'active' && (cfg?.rateIds ?? []).includes(r.id));
      const cheapest = rates.reduce<(typeof rates)[number] | null>((m, r) => (!m || r.price < m.price ? r : m), null);
      const warnings: string[] = [];
      if (cfg?.published && active) {
        if (!cfg.coverAssetId && !cfg.galleryAssetIds.length) warnings.push('Sin fotos');
        if (!rates.length) warnings.push('Sin tarifas elegidas para la web');
        if (!(cfg.description || pms.description)) warnings.push('Sin descripción');
      }
      return { pms, cfg, sold: active && !!cfg?.published, warnings, priceFrom: cheapest ? { price: cheapest.price, label: cheapest.label } : null };
    });
  });
  readonly typeRow = computed(() => {
    const rows = this.typeRows();
    return rows.find((r) => r.pms.id === this.selectedType()) ?? rows[0] ?? null;
  });
  readonly soldTypes = computed(() => this.typeRows().filter((r) => r.sold).length);

  /** Rooms in web order, with the reason when they are not sold. */
  readonly roomRows = computed(() => {
    const src = this.src();
    const cat = this.store.catalog();
    if (!src || !cat) return [];
    const types = new Map(src.types.map((t) => [t.id, t]));
    const typeCfg = new Map(cat.types.map((t) => [t.roomTypeId, t]));
    const idx = new Map(cat.rooms.map((r, i) => [r.roomId, i]));
    const ordered = src.rooms
      .map((r, natural) => ({ r, natural, i: idx.get(r.id) ?? Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.i - b.i || a.natural - b.natural);
    return ordered.map(({ r }, pos) => {
      const t = types.get(r.typeId);
      const tc = typeCfg.get(r.typeId);
      const cfg = cat.rooms.find((x) => x.roomId === r.id) ?? null;
      let reason = '';
      let reasonShort = '';
      if (!t || t.status !== 'active') { reason = 'Su categoría está inactiva en el PMS: no se comercializa.'; reasonShort = 'Categoría inactiva'; }
      else if (!tc?.published) { reason = 'Su categoría no está publicada en el catálogo web.'; reasonShort = 'Categoría sin publicar'; }
      else if (r.blocked) { reason = 'Bloqueada por mantenimiento en el PMS: no se comercializa hasta que se resuelva.'; reasonShort = 'Bloqueada'; }
      else if (cfg && !cfg.published) { reason = 'Oculta en el catálogo web.'; reasonShort = 'Oculta'; }
      return { pms: r, cfg, pos, typeName: tc?.name || t?.name || '—', sold: !reason, reason, reasonShort };
    });
  });
  readonly soldRooms = computed(() => this.roomRows().filter((r) => r.sold).length);
  readonly visibleRooms = computed(() => {
    const t = this.roomType();
    const q = this.roomQ().trim().toLowerCase();
    return this.roomRows().filter((r) => (!t || r.pms.typeId === t) && (!q || r.pms.number.toLowerCase().includes(q)));
  });
  readonly roomEdit = computed(() => this.roomRows().find((r) => r.pms.id === this.editRoom()) ?? null);
  /** Rooms with a PMS photo and an empty web gallery. */
  readonly importable = computed(() => this.roomRows().filter((r) => r.pms.hasPmsPhoto && !(r.cfg?.galleryAssetIds ?? []).length).map((r) => r.pms.id));

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t === 'categorias' || t === 'habitaciones') this.tab.set(t);
    this.store.load();
    this.store.loadCatalogSource();
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(ev: BeforeUnloadEvent): void {
    if (this.store.dirty()) ev.preventDefault();
  }
  canLeave(): boolean {
    return !this.store.dirty() || window.confirm('Tienes cambios sin guardar en el borrador de la web. ¿Salir sin guardarlos?');
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  statusLabel(s: string): string {
    return ROOM_STATUS[s] ?? s;
  }

  // ── Categories ──
  private ensureType(c: CatalogConfig, pms: PmsRoomType): CatalogType {
    let t = c.types.find((x) => x.roomTypeId === pms.id);
    if (!t) { t = newType(pms); c.types.push(t); }
    return t;
  }
  setType<K extends keyof CatalogType>(pms: PmsRoomType, field: K, value: CatalogType[K]): void {
    this.store.updateCatalog((c) => { this.ensureType(c, pms)[field] = value; });
  }
  toggleAttr(pms: PmsRoomType, attrId: string, visible: boolean): void {
    this.store.updateCatalog((c) => {
      const t = this.ensureType(c, pms);
      t.hiddenAttributeIds = visible ? t.hiddenAttributeIds.filter((x) => x !== attrId) : [...new Set([...t.hiddenAttributeIds, attrId])];
    });
  }
  toggleRate(pms: PmsRoomType, rateId: string, on: boolean): void {
    this.store.updateCatalog((c) => {
      const t = this.ensureType(c, pms);
      const chosen = on ? new Set([...t.rateIds, rateId]) : new Set(t.rateIds.filter((x) => x !== rateId));
      t.rateIds = pms.rates.filter((r) => chosen.has(r.id)).map((r) => r.id); // PMS order
    });
  }
  moveType(i: number, dir: -1 | 1): void {
    const rows = this.typeRows();
    this.store.updateCatalog((c) => {
      // Materialize the full order (including new PMS categories) before swapping.
      const order = rows.map((r) => this.ensureType(c, r.pms));
      [order[i], order[i + dir]] = [order[i + dir], order[i]];
      c.types = order;
    });
  }

  // ── Rooms ──
  setRoom<K extends keyof CatalogRoom>(roomId: string, field: K, value: CatalogRoom[K]): void {
    this.store.updateCatalog((c) => {
      let r = c.rooms.find((x) => x.roomId === roomId);
      if (!r) { r = newRoom(roomId); c.rooms.push(r); }
      r[field] = value;
    });
  }
  moveRoom(roomId: string, dir: -1 | 1): void {
    const rows = this.roomRows();
    const i = rows.findIndex((r) => r.pms.id === roomId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= rows.length) return;
    this.store.updateCatalog((c) => {
      const byId = new Map(c.rooms.map((r) => [r.roomId, r]));
      const order = rows.map((r) => byId.get(r.pms.id) ?? newRoom(r.pms.id));
      [order[i], order[j]] = [order[j], order[i]];
      c.rooms = order;
    });
  }

  async importPhotos(roomIds: string[]): Promise<void> {
    this.importing.set(true);
    const res = await this.store.importRoomPhotos(roomIds);
    this.importing.set(false);
    if (!res) return;
    this.store.updateCatalog((c) => {
      for (const it of res.imported) {
        let r = c.rooms.find((x) => x.roomId === it.roomId);
        if (!r) { r = newRoom(it.roomId); c.rooms.push(r); }
        if (!r.galleryAssetIds.includes(it.asset.id)) r.galleryAssetIds = [it.asset.id, ...r.galleryAssetIds].slice(0, 12);
      }
    });
    const created = res.imported.filter((i) => !i.reused).length;
    this.messages.add({
      severity: res.imported.length ? 'success' : 'warn',
      summary: res.imported.length ? `${res.imported.length} foto(s) agregada(s) a las galerías` : 'No se importaron fotos',
      detail: [
        created ? `${created} nueva(s) en la biblioteca (carpeta Habitaciones).` : '',
        res.skipped.length ? `Omitidas: ${res.skipped.map((s) => `${s.number ?? '?'} (${s.reason})`).join(', ')}.` : '',
        'Guarda el borrador para conservar los cambios.',
      ].filter(Boolean).join(' '),
      life: 9000,
    });
  }
}
