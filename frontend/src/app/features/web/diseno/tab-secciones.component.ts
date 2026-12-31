import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { MessageService } from 'primeng/api';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { SECTION_META, newId, type SectionConfig, type SectionItem, type SectionKey } from '../site-model';
import { LandingApiService, type LandingClubConfig } from '../services/landing-api.service';
import { MediaPickerService, MediaSlotComponent, thumbOf } from './media-picker.component';
import { WebDesignStore } from './web-design.store';

const CLUB_DEFAULT: LandingClubConfig = { showClub: false, showLevels: false, showPromotions: false, showRewards: false, showPointsLookup: false };

@Component({
  selector: 'app-tab-secciones',
  standalone: true,
  imports: [FormsModule, RouterLink, ToggleSwitchModule, MediaSlotComponent],
  template: `
    @if (store.draft(); as d) {
      <div class="layout">
        <nav class="list panel" aria-label="Secciones de la página">
          <p class="sub">Activa, ordena y elige una sección para editarla. La portada va siempre primero y el pie de página al final.</p>
          <ol>
            @for (s of d.sections; track s.key; let i = $index; let last = $last) {
              <li [class.sel]="selected() === s.key" [class.off]="!s.enabled">
                <button type="button" class="pick" (click)="selected.set(s.key)" [attr.aria-current]="selected() === s.key">
                  <i [class]="META[s.key].icon"></i>
                  <span class="nm">{{ META[s.key].label }}</span>
                  @if (!s.enabled) { <span class="pill">Oculta</span> }
                  @else if (s.key === 'club') { <span class="pill warn">Sin publicar</span> }
                </button>
                <span class="ctl">
                  @if (movable(s.key)) {
                    <button type="button" class="icon-btn" [disabled]="!store.canEdit || !canMove(i, -1)" (click)="move(i, -1)" [attr.aria-label]="'Subir ' + META[s.key].label"><i class="pi pi-arrow-up"></i></button>
                    <button type="button" class="icon-btn" [disabled]="!store.canEdit || !canMove(i, 1)" (click)="move(i, 1)" [attr.aria-label]="'Bajar ' + META[s.key].label"><i class="pi pi-arrow-down"></i></button>
                  } @else { <span class="fixed" [title]="s.key === 'hero' ? 'Siempre primero' : 'Siempre al final'"><i class="pi pi-lock"></i></span> }
                  <p-toggleswitch [ngModel]="s.enabled" (ngModelChange)="toggle(s.key, $event)" [disabled]="!store.canEdit" [ariaLabel]="'Mostrar ' + META[s.key].label" />
                </span>
              </li>
            }
          </ol>
        </nav>

        @if (current(); as s) {
          <fieldset class="stack editor" [disabled]="!store.canEdit">
            <div class="panel">
              <div class="ed-head">
                <h3><i [class]="META[s.key].icon"></i> {{ META[s.key].label }}</h3>
                <span class="pill" [class.ok]="s.enabled">{{ s.enabled ? 'Visible' : 'Oculta' }}</span>
              </div>
              <p class="hint src"><i class="pi pi-database"></i><span>{{ META[s.key].source }}
                @if (META[s.key].link; as l) { <a [routerLink]="l.route">Ir a {{ l.label }}</a> }</span></p>

              @if (s.key === 'hero') {
                <p class="note info"><i class="pi pi-info-circle"></i><span>La portada se edita en la pestaña <b>Portada</b>.</span></p>
              } @else {
                <div class="stack">
                  @if (s.key !== 'footer') {
                    <div class="grid2">
                      <div class="field">
                        <label for="se">Etiqueta (sobre el título)</label>
                        <input id="se" class="inp" maxlength="60" [ngModel]="s.eyebrow" (ngModelChange)="set('eyebrow', $event)" />
                      </div>
                      <div class="field">
                        <label for="st">Título</label>
                        <input id="st" class="inp" maxlength="120" [ngModel]="s.title" (ngModelChange)="set('title', $event)" />
                      </div>
                    </div>
                    <div class="field">
                      <label for="ss">Subtítulo</label>
                      <input id="ss" class="inp" maxlength="300" [ngModel]="s.subtitle" (ngModelChange)="set('subtitle', $event)" />
                    </div>
                  }
                  @if (META[s.key].fields.description) {
                    <div class="field">
                      <label for="sd">{{ s.key === 'footer' ? 'Texto del pie de página' : 'Descripción' }}</label>
                      <textarea id="sd" class="ta" rows="4" maxlength="2000" [ngModel]="s.description" (ngModelChange)="set('description', $event)"></textarea>
                      <small class="count">{{ s.description.length }}/2000</small>
                    </div>
                  }
                  @if (META[s.key].fields.media) {
                    <div class="field"><span class="lbl">Imágenes de la sección ({{ s.mediaAssetIds.length }}/12)</span>
                      <div class="thumbs">
                        @for (id of s.mediaAssetIds; track id; let i = $index; let last = $last) {
                          <div class="t">
                            @if (thumb(id); as t) { <img [src]="t" alt="" /> }
                            @if (store.canEdit) {
                              <button type="button" class="x" (click)="removeMedia(i)" aria-label="Quitar imagen"><i class="pi pi-times"></i></button>
                              <span class="mv">
                                <button type="button" [disabled]="i === 0" (click)="moveMedia(i, -1)" aria-label="Mover a la izquierda">◀</button>
                                <button type="button" [disabled]="last" (click)="moveMedia(i, 1)" aria-label="Mover a la derecha">▶</button>
                              </span>
                            }
                          </div>
                        }
                        @if (store.canEdit && s.mediaAssetIds.length < 12) { <button type="button" class="add" (click)="addMedia()"><i class="pi pi-plus"></i> Agregar</button> }
                      </div>
                    </div>
                  }
                  @if (s.key === 'availability') {
                    <div class="row-sw">
                      <div><strong>Mostrar el buscador dentro de la portada</strong><small>Si lo apagas, aparece como una franja propia en el orden elegido.</small></div>
                      <p-toggleswitch [ngModel]="s.embedInHero" (ngModelChange)="set('embedInHero', $event)" [disabled]="!store.canEdit" ariaLabel="Buscador dentro de la portada" />
                    </div>
                  }
                  @if (s.key === 'rooms') {
                    <div class="field"><span class="lbl">Cómo se muestra el catálogo</span>
                      <div class="seg" role="radiogroup" aria-label="Modo del catálogo">
                        <button type="button" role="radio" [attr.aria-checked]="s.roomsMode === 'CATEGORIES'" [class.on]="s.roomsMode === 'CATEGORIES'" [disabled]="!store.canEdit" (click)="set('roomsMode', 'CATEGORIES')">Por categorías</button>
                        <button type="button" role="radio" [attr.aria-checked]="s.roomsMode === 'ROOMS'" [class.on]="s.roomsMode === 'ROOMS'" [disabled]="!store.canEdit" (click)="set('roomsMode', 'ROOMS')">Por habitaciones</button>
                        <button type="button" role="radio" [attr.aria-checked]="s.roomsMode === 'BOTH'" [class.on]="s.roomsMode === 'BOTH'" [disabled]="!store.canEdit" (click)="set('roomsMode', 'BOTH')">Ambas</button>
                      </div>
                    </div>
                    <p class="hint"><i class="pi pi-th-large"></i><span>Qué categorías y habitaciones se publican, sus fotos, textos y tarifas se eligen en <a routerLink="/web/catalogo">Catálogo web</a>.</span></p>
                  }
                  @if (s.key === 'location') {
                    <div class="row-sw">
                      <div><strong>Mostrar mapa</strong><small>Mapa de Google con la dirección del Hotel{{ hotel()?.address ? ': ' + hotel()?.address : ' (el Hotel no tiene dirección)' }}.</small></div>
                      <p-toggleswitch [ngModel]="s.showMap" (ngModelChange)="set('showMap', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar mapa" />
                    </div>
                  }
                  @if (s.key === 'promotions') {
                    <p class="hint"><i class="pi pi-megaphone"></i><span>Hoy hay <b>{{ promotions().length }}</b> promoción(es) activa(s) con el canal Landing Page{{ promotions().length ? ': ' + promoNames() : '' }}. Sin promociones vigentes, la sección no se muestra.</span></p>
                  }
                  @if (s.key === 'social') {
                    <div class="socials">
                      @for (n of socials(); track n.label) {
                        <span class="pill" [class.ok]="!!n.value"><i [class]="n.icon"></i> {{ n.label }}: {{ n.value || 'sin configurar' }}</span>
                      }
                    </div>
                  }
                  @if (s.key === 'contact') {
                    <div class="socials">
                      @for (n of contacts(); track n.label) { <span class="pill" [class.ok]="!!n.value"><i [class]="n.icon"></i> {{ n.label }}: {{ n.value || 'sin configurar' }}</span> }
                    </div>
                  }
                </div>
              }
            </div>

            @if (META[s.key].fields.items; as kind) {
              <div class="panel">
                <div class="ed-head">
                  <h3><i class="pi pi-list"></i> {{ kind === 'testimonials' ? 'Testimonios' : 'Experiencias' }} ({{ s.items.length }}/20)</h3>
                  @if (store.canEdit && s.items.length < 20) { <button type="button" class="btn-lite" (click)="addItem()"><i class="pi pi-plus"></i> Agregar</button> }
                </div>
                @if (kind === 'testimonials') {
                  <p class="note"><i class="pi pi-shield"></i><span>Registra solo opiniones <b>reales</b> de huéspedes, con su autor y de dónde las tomaste (Google, Booking, libro de visitas…). No se publican testimonios inventados.</span></p>
                }
                @for (it of s.items; track it.id; let i = $index; let last = $last) {
                  <div class="item">
                    <div class="item-head">
                      <strong>{{ kind === 'testimonials' ? (it.author || 'Testimonio ' + (i + 1)) : (it.title || 'Experiencia ' + (i + 1)) }}</strong>
                      <span class="ctl">
                        <button type="button" class="icon-btn" [disabled]="!store.canEdit || i === 0" (click)="moveItem(i, -1)" aria-label="Subir"><i class="pi pi-arrow-up"></i></button>
                        <button type="button" class="icon-btn" [disabled]="!store.canEdit || last" (click)="moveItem(i, 1)" aria-label="Bajar"><i class="pi pi-arrow-down"></i></button>
                        <button type="button" class="icon-btn" [disabled]="!store.canEdit" (click)="removeItem(i)" aria-label="Eliminar"><i class="pi pi-trash"></i></button>
                      </span>
                    </div>
                    @if (kind === 'experiences') {
                      <div class="grid2">
                        <div class="stack">
                          <div class="field"><label [for]="'it-t-' + it.id">Título</label><input [id]="'it-t-' + it.id" class="inp" maxlength="120" [ngModel]="it.title" (ngModelChange)="setItem(i, 'title', $event)" /></div>
                          <div class="field"><label [for]="'it-x-' + it.id">Descripción</label><textarea [id]="'it-x-' + it.id" class="ta" rows="3" maxlength="1000" [ngModel]="it.text" (ngModelChange)="setItem(i, 'text', $event)"></textarea></div>
                        </div>
                        <div class="field"><span class="lbl">Foto</span>
                          <app-media-slot [assetId]="it.assetId" label="foto de la experiencia" folder="FOTOS" [disabled]="!store.canEdit" (changed)="setItem(i, 'assetId', $event)" />
                        </div>
                      </div>
                    } @else {
                      <div class="stack">
                        <div class="field"><label [for]="'it-x-' + it.id">Opinión</label><textarea [id]="'it-x-' + it.id" class="ta" rows="3" maxlength="1000" [ngModel]="it.text" (ngModelChange)="setItem(i, 'text', $event)"></textarea></div>
                        <div class="grid3">
                          <div class="field"><label [for]="'it-a-' + it.id">Autor</label><input [id]="'it-a-' + it.id" class="inp" maxlength="80" placeholder="Nombre como lo firmó" [ngModel]="it.author" (ngModelChange)="setItem(i, 'author', $event)" /></div>
                          <div class="field"><label [for]="'it-s-' + it.id">Fuente</label><input [id]="'it-s-' + it.id" class="inp" maxlength="80" placeholder="Google, Booking…" [ngModel]="it.source" (ngModelChange)="setItem(i, 'source', $event)" /></div>
                          <div class="field"><label [for]="'it-d-' + it.id">Fecha</label><input [id]="'it-d-' + it.id" class="inp" type="date" [ngModel]="it.date" (ngModelChange)="setItem(i, 'date', $event)" /></div>
                          <div class="field"><label [for]="'it-r-' + it.id">Calificación</label>
                            <select [id]="'it-r-' + it.id" class="sel" [ngModel]="it.rating" (ngModelChange)="setItem(i, 'rating', $event === null || $event === 'null' ? null : +$event)">
                              <option [ngValue]="null">Sin calificación</option>
                              @for (n of [5, 4, 3, 2, 1]; track n) { <option [ngValue]="n">{{ n }} estrella{{ n > 1 ? 's' : '' }}</option> }
                            </select>
                          </div>
                        </div>
                        @if (!it.author.trim() || !it.source.trim()) { <small class="warn">Sin autor y fuente, este testimonio no se mostrará.</small> }
                      </div>
                    }
                  </div>
                } @empty {
                  <p class="hint"><i class="pi pi-info-circle"></i><span>Sin elementos: la sección no se mostrará en la web.</span></p>
                }
              </div>
            }

            @if (s.key === 'club') {
              <div class="panel">
                <div class="ed-head"><h3><i class="pi pi-star"></i> Qué mostrará el Club RIZZOS</h3><span class="pill warn">Sin publicar</span></div>
                <p class="note"><i class="pi pi-lock"></i><span>Son las mismas opciones que ya tenías en la Landing. La página pública <b>no muestra nada del Club</b> hasta que se autorice la puesta en marcha de la fidelización; estas opciones se guardan al momento (no forman parte del borrador).</span></p>
                @for (o of CLUB_OPTIONS; track o.key) {
                  <div class="row-sw">
                    <div><strong>{{ o.label }}</strong><small>{{ o.desc }}</small></div>
                    <p-toggleswitch [(ngModel)]="club[o.key]" [disabled]="!store.canEdit" [ariaLabel]="o.label" />
                  </div>
                }
                @if (store.canEdit) {
                  <div class="actions"><button type="button" class="btn-lite" [disabled]="savingClub()" (click)="saveClub()"><i class="pi pi-check"></i> Guardar opciones del Club</button></div>
                }
              </div>
            }
          </fieldset>
        }
      </div>
    }
  `,
  styles: [`
    .layout { display: grid; grid-template-columns: 330px minmax(0, 1fr); gap: 1rem; align-items: start; }
    @media (max-width: 1000px) { .layout { grid-template-columns: 1fr; } }
    .list { padding: 0.9rem; }
    .list ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.2rem; }
    .list li { display: flex; align-items: center; gap: 0.3rem; border-radius: 9px; padding: 0.15rem 0.3rem; border: 1px solid transparent; }
    .list li.sel { border-color: var(--p-primary-color, #10b981); background: color-mix(in srgb, var(--p-primary-color, #10b981) 8%, transparent); }
    .list li.off .nm, .list li.off .pick i { opacity: 0.55; }
    .pick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.5rem; background: none; border: 0; color: var(--p-text-color, #e4e4e7); font: inherit; font-size: 0.88rem; font-weight: 600; padding: 0.45rem 0.2rem; cursor: pointer; text-align: left; }
    .pick:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); border-radius: 6px; }
    .pick i { color: var(--p-primary-color, #10b981); width: 1.1rem; }
    .nm { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ctl { display: inline-flex; align-items: center; gap: 0.1rem; }
    .fixed { width: 4rem; text-align: center; color: var(--p-text-muted-color, #a1a1aa); font-size: 0.75rem; }
    .ed-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 0.4rem; }
    .ed-head h3 { margin: 0; }
    .src { margin-bottom: 1rem; }
    .src a { margin-left: 0.3rem; }
    .item { border: 1px solid var(--p-content-border-color, #3f3f46); border-radius: 10px; padding: 0.8rem; margin-top: 0.7rem; }
    .item-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem; font-size: 0.9rem; }
    .warn { color: #f59e0b !important; }
    .socials { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .socials .pill { font-weight: 600; }
    .actions { margin-top: 0.8rem; }
    .note { margin-bottom: 0.6rem; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class TabSeccionesComponent implements OnInit {
  readonly store = inject(WebDesignStore);
  private readonly picker = inject(MediaPickerService);
  private readonly landing = inject(LandingApiService);
  private readonly messages = inject(MessageService);
  readonly META = SECTION_META;
  readonly selected = signal<SectionKey>('about');
  readonly savingClub = signal(false);
  club: LandingClubConfig = { ...CLUB_DEFAULT };

  readonly CLUB_OPTIONS: { key: keyof LandingClubConfig; label: string; desc: string }[] = [
    { key: 'showClub', label: 'Club RIZZOS', desc: 'Presentación del programa y cómo inscribirse.' },
    { key: 'showLevels', label: 'Niveles y beneficios', desc: 'Niveles activos del Club con sus beneficios.' },
    { key: 'showPromotions', label: 'Promociones vigentes', desc: 'Solo promociones en curso con el canal Landing Page.' },
    { key: 'showRewards', label: 'Recompensas', desc: 'Catálogo de recompensas activas y visibles.' },
    { key: 'showPointsLookup', label: 'Consulta autenticada de puntos', desc: 'El cliente consulta su saldo tras verificar su identidad.' },
  ];

  readonly current = computed(() => this.store.draft()?.sections.find((s) => s.key === this.selected()) ?? null);
  readonly hotel = computed(() => this.store.state()?.hotel ?? null);
  readonly promotions = computed(() => this.store.state()?.promotions ?? []);
  readonly promoNames = computed(() => this.promotions().map((p) => p.name).join(', '));
  readonly socials = computed(() => {
    const h = this.hotel();
    return [
      { label: 'Facebook', icon: 'pi pi-facebook', value: h?.facebook },
      { label: 'Instagram', icon: 'pi pi-instagram', value: h?.instagram },
      { label: 'TikTok', icon: 'pi pi-tiktok', value: h?.tiktok },
      { label: 'Sitio web', icon: 'pi pi-globe', value: h?.website },
    ];
  });
  readonly contacts = computed(() => {
    const h = this.hotel();
    return [
      { label: 'Teléfono', icon: 'pi pi-phone', value: h?.landline },
      { label: 'Celular', icon: 'pi pi-mobile', value: h?.mobile },
      { label: 'WhatsApp', icon: 'pi pi-whatsapp', value: h?.whatsapp },
      { label: 'Correo', icon: 'pi pi-envelope', value: h?.email },
    ];
  });

  ngOnInit(): void {
    this.landing.get().subscribe({ next: (r) => (this.club = { ...CLUB_DEFAULT, ...(r.data.club ?? {}) }), error: () => undefined });
  }

  movable(key: SectionKey): boolean {
    return key !== 'hero' && key !== 'footer';
  }
  canMove(i: number, dir: -1 | 1): boolean {
    const list = this.store.draft()?.sections ?? [];
    const j = i + dir;
    return j > 0 && j < list.length - 1; // never past the hero (0) or the footer (last)
  }
  move(i: number, dir: -1 | 1): void {
    if (!this.canMove(i, dir)) return;
    this.store.update((c) => { [c.sections[i], c.sections[i + dir]] = [c.sections[i + dir], c.sections[i]]; });
  }
  toggle(key: SectionKey, enabled: boolean): void {
    this.store.update((c) => { const s = c.sections.find((x) => x.key === key); if (s) s.enabled = enabled; });
  }
  private edit(fn: (s: SectionConfig) => void): void {
    const key = this.selected();
    this.store.update((c) => { const s = c.sections.find((x) => x.key === key); if (s) fn(s); });
  }
  set<K extends keyof SectionConfig>(field: K, value: SectionConfig[K]): void {
    this.edit((s) => { s[field] = value; });
  }
  thumb(id: string): string | null {
    return thumbOf(this.store.mediaById().get(id));
  }
  async addMedia(): Promise<void> {
    const key = this.selected();
    const ids = await this.picker.pick({ kind: 'IMAGE', multiple: true, folder: key === 'promotions' ? 'PROMOCIONES' : 'FOTOS', title: `Agregar imágenes a ${SECTION_META[key].label}`, selected: [] });
    if (!ids?.length) return;
    this.edit((s) => { s.mediaAssetIds = [...s.mediaAssetIds, ...ids.filter((id) => !s.mediaAssetIds.includes(id))].slice(0, 12); });
  }
  removeMedia(i: number): void {
    this.edit((s) => { s.mediaAssetIds.splice(i, 1); });
  }
  moveMedia(i: number, dir: -1 | 1): void {
    this.edit((s) => { const a = s.mediaAssetIds; [a[i], a[i + dir]] = [a[i + dir], a[i]]; });
  }
  addItem(): void {
    this.edit((s) => {
      const it: SectionItem = { id: newId('it'), title: '', text: '', assetId: null, author: '', source: '', date: '', rating: null };
      s.items.push(it);
    });
  }
  removeItem(i: number): void {
    this.edit((s) => { s.items.splice(i, 1); });
  }
  moveItem(i: number, dir: -1 | 1): void {
    this.edit((s) => { const a = s.items; [a[i], a[i + dir]] = [a[i + dir], a[i]]; });
  }
  setItem<K extends keyof SectionItem>(i: number, field: K, value: SectionItem[K]): void {
    this.edit((s) => { s.items[i][field] = value; });
  }

  saveClub(): void {
    this.savingClub.set(true);
    this.landing.update({ club: this.club }).subscribe({
      next: (r) => {
        this.savingClub.set(false);
        this.club = { ...CLUB_DEFAULT, ...(r.data.club ?? {}) };
        this.messages.add({ severity: 'success', summary: 'Guardado', detail: 'Opciones del Club guardadas (sin publicar).' });
      },
      error: (err: HttpErrorResponse) => {
        this.savingClub.set(false);
        this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar.' });
      },
    });
  }
}
