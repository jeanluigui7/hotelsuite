import { Component, EventEmitter, Output, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { SECTION_KEYS, SECTION_META, mediaUrl, type SectionKey, type SiteConfig } from '../site-model';
import { MediaPickerService, MediaSlotComponent, thumbOf } from './media-picker.component';
import { WebDesignStore } from './web-design.store';

type Hero = SiteConfig['hero'];

@Component({
  selector: 'app-tab-portada',
  standalone: true,
  imports: [FormsModule, ToggleSwitchModule, MediaSlotComponent],
  template: `
    @if (store.draft(); as d) {
      <fieldset class="stack" [disabled]="!store.canEdit">
        <div class="panel">
          <h3><i class="pi pi-image"></i> Fondo de la portada</h3>
          <p class="sub">Lo primero que ve el cliente al entrar a la web.</p>
          <div class="seg" role="radiogroup" aria-label="Tipo de fondo">
            @for (o of MEDIA; track o.v) {
              <button type="button" role="radio" [attr.aria-checked]="d.hero.mediaType === o.v" [class.on]="d.hero.mediaType === o.v" [disabled]="!store.canEdit" (click)="set('mediaType', o.v)"><i [class]="o.i"></i> {{ o.l }}</button>
            }
          </div>

          <div class="stack mt">
            @switch (d.hero.mediaType) {
              @case ('IMAGE') {
                <app-media-slot [assetId]="d.hero.imageAssetId" label="imagen de portada" folder="BANNERS" help="Horizontal, mínimo 1920 px de ancho." [disabled]="!store.canEdit" (changed)="set('imageAssetId', $event)" />
              }
              @case ('VIDEO') {
                <div class="field"><span class="lbl">Video</span>
                  <app-media-slot [assetId]="d.hero.videoAssetId" kind="VIDEO" label="video de portada" folder="VIDEOS" help="MP4 (H.264) o WebM, hasta 60 s y 40 MB." [disabled]="!store.canEdit" (changed)="set('videoAssetId', $event)" />
                </div>
                <div class="field"><span class="lbl">Imagen alternativa</span>
                  <app-media-slot [assetId]="d.hero.fallbackAssetId" label="imagen alternativa" folder="BANNERS" help="Se muestra mientras carga el video o si no puede reproducirse." [disabled]="!store.canEdit" (changed)="set('fallbackAssetId', $event)" />
                  @if (!d.hero.fallbackAssetId && videoPoster()) { <small>Sin imagen alternativa se usa un fotograma del propio video.</small> }
                </div>
                <p class="note info"><i class="pi pi-volume-off"></i><span>El video se reproduce automáticamente, <b>sin sonido</b> y en bucle (así lo exigen los navegadores). Si el visitante pidió reducir el movimiento en su equipo, se muestra la imagen alternativa.</span></p>
              }
              @case ('CAROUSEL') {
                <div class="field"><span class="lbl">Imágenes del carrusel ({{ d.hero.carouselAssetIds.length }}/8)</span>
                  <div class="thumbs">
                    @for (id of d.hero.carouselAssetIds; track id; let i = $index; let last = $last) {
                      <div class="t">
                        @if (thumb(id); as t) { <img [src]="t" alt="" /> }
                        @if (store.canEdit) {
                          <button type="button" class="x" (click)="removeSlide(i)" aria-label="Quitar imagen"><i class="pi pi-times"></i></button>
                          <span class="mv">
                            <button type="button" [disabled]="i === 0" (click)="moveSlide(i, -1)" aria-label="Mover a la izquierda">◀</button>
                            <button type="button" [disabled]="last" (click)="moveSlide(i, 1)" aria-label="Mover a la derecha">▶</button>
                          </span>
                        }
                      </div>
                    }
                    @if (store.canEdit && d.hero.carouselAssetIds.length < 8) {
                      <button type="button" class="add" (click)="addSlides()"><i class="pi pi-plus"></i> Agregar</button>
                    }
                  </div>
                </div>
                <div class="field narrow">
                  <label for="iv">Cambiar de imagen cada (segundos)</label>
                  <input id="iv" class="inp" type="number" min="3" max="15" [ngModel]="d.hero.carouselIntervalSec" (ngModelChange)="setInterval($event)" />
                </div>
              }
              @default {
                <p class="hint"><i class="pi pi-info-circle"></i><span>Sin imagen: se usa un degradado con los colores de la identidad visual.</span></p>
              }
            }
            @if (d.hero.mediaType !== 'NONE') {
              <div class="field narrow">
                <label for="ov">Oscurecer la imagen para que el texto se lea: {{ d.hero.overlay }} %</label>
                <input id="ov" type="range" min="0" max="85" step="5" [ngModel]="d.hero.overlay" (ngModelChange)="set('overlay', +$event)" />
              </div>
            }
          </div>
        </div>

        <div class="panel">
          <h3><i class="pi pi-align-left"></i> Textos</h3>
          <div class="stack">
            <div class="field">
              <label for="ht">Título principal</label>
              <input id="ht" class="inp" maxlength="120" [ngModel]="d.hero.title" (ngModelChange)="set('title', $event)" />
              <small class="count">{{ d.hero.title.length }}/120</small>
            </div>
            <div class="field">
              <label for="hs">Subtítulo</label>
              <input id="hs" class="inp" maxlength="200" placeholder="Ej.: Descanso y buena ubicación en el centro de la ciudad" [ngModel]="d.hero.subtitle" (ngModelChange)="set('subtitle', $event)" />
              <small class="count">{{ d.hero.subtitle.length }}/200</small>
            </div>
            <div class="field">
              <label for="hw">Texto de bienvenida</label>
              <textarea id="hw" class="ta" rows="3" maxlength="1000" [ngModel]="d.hero.welcome" (ngModelChange)="set('welcome', $event)"></textarea>
              <small>Es el texto de bienvenida que ya tenías en la Landing; se trasladó aquí. {{ d.hero.welcome.length }}/1000</small>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="row-sw">
            <div><strong>Botón principal</strong><small>Invita a la acción más importante.</small></div>
            <p-toggleswitch [ngModel]="d.hero.ctaEnabled" (ngModelChange)="set('ctaEnabled', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar botón principal" />
          </div>
          @if (d.hero.ctaEnabled) {
            <div class="grid3 mt">
              <div class="field">
                <label for="cl">Texto del botón</label>
                <input id="cl" class="inp" maxlength="40" [ngModel]="d.hero.ctaLabel" (ngModelChange)="set('ctaLabel', $event)" />
              </div>
              <div class="field">
                <label for="ct">Al hacer clic</label>
                <select id="ct" class="sel" [ngModel]="d.hero.ctaTarget.type" (ngModelChange)="setTargetType($event)">
                  <option value="SECTION">Ir a una sección</option>
                  <option value="WHATSAPP">Escribir por WhatsApp</option>
                  <option value="URL">Abrir un enlace</option>
                </select>
              </div>
              @if (d.hero.ctaTarget.type === 'SECTION') {
                <div class="field">
                  <label for="cs">Sección</label>
                  <select id="cs" class="sel" [ngModel]="d.hero.ctaTarget.value" (ngModelChange)="setTargetValue($event)">
                    @for (k of targetSections; track k) { <option [value]="k">{{ META[k].label }}</option> }
                  </select>
                </div>
              }
              @if (d.hero.ctaTarget.type === 'URL') {
                <div class="field">
                  <label for="cu">Enlace</label>
                  <input id="cu" class="inp" placeholder="https://…" [ngModel]="d.hero.ctaTarget.value" (ngModelChange)="setTargetValue($event)" />
                </div>
              }
              @if (d.hero.ctaTarget.type === 'WHATSAPP') {
                <p class="hint"><i class="pi pi-whatsapp"></i><span>Usa el número y el mensaje de la pestaña Navegación.</span></p>
              }
            </div>
            @if (targetDisabled()) { <p class="note mt"><i class="pi pi-exclamation-triangle"></i><span>La sección «{{ sectionLabel(d.hero.ctaTarget.value) }}» está desactivada: el botón no tendrá a dónde llevar.</span></p> }
          }
        </div>

        <div class="panel previews">
          <div><strong>¿Cómo se ve?</strong><p class="hint">Revisa la portada en los dos tamaños antes de publicar.</p></div>
          <div class="pv-btns">
            <button type="button" class="btn-lite" (click)="preview.emit('desktop')"><i class="pi pi-desktop"></i> Computadora</button>
            <button type="button" class="btn-lite" (click)="preview.emit('mobile')"><i class="pi pi-mobile"></i> Celular</button>
          </div>
        </div>
      </fieldset>
    }
  `,
  styles: [`
    .mt { margin-top: 0.9rem; }
    .narrow { max-width: 420px; }
    input[type='range'] { accent-color: var(--p-primary-color, #10b981); }
    .previews { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; }
    .pv-btns { display: flex; gap: 0.5rem; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class TabPortadaComponent {
  readonly store = inject(WebDesignStore);
  private readonly picker = inject(MediaPickerService);
  @Output() readonly preview = new EventEmitter<'desktop' | 'mobile'>();
  readonly META = SECTION_META;
  readonly targetSections: SectionKey[] = SECTION_KEYS.filter((k) => k !== 'hero' && k !== 'footer');
  readonly MEDIA: { v: Hero['mediaType']; l: string; i: string }[] = [
    { v: 'NONE', l: 'Sin imagen', i: 'pi pi-circle' },
    { v: 'IMAGE', l: 'Imagen', i: 'pi pi-image' },
    { v: 'VIDEO', l: 'Video', i: 'pi pi-video' },
    { v: 'CAROUSEL', l: 'Carrusel', i: 'pi pi-images' },
  ];

  readonly videoPoster = computed(() => {
    const id = this.store.draft()?.hero.videoAssetId;
    return id ? mediaUrl(this.store.mediaById().get(id)?.poster?.sm ?? null) : null;
  });
  readonly targetDisabled = computed(() => {
    const d = this.store.draft();
    if (!d || d.hero.ctaTarget.type !== 'SECTION') return false;
    return !d.sections.find((s) => s.key === d.hero.ctaTarget.value)?.enabled;
  });

  sectionLabel(key: string): string {
    return SECTION_META[key as SectionKey]?.label ?? key;
  }
  thumb(id: string): string | null {
    return thumbOf(this.store.mediaById().get(id));
  }
  set<K extends keyof Hero>(key: K, value: Hero[K]): void {
    this.store.update((c) => { c.hero[key] = value; });
  }
  setInterval(v: number): void {
    const n = Math.min(15, Math.max(3, Math.round(Number(v) || 6)));
    this.set('carouselIntervalSec', n);
  }
  setTargetType(type: Hero['ctaTarget']['type']): void {
    this.store.update((c) => { c.hero.ctaTarget = { type, value: type === 'SECTION' ? 'rooms' : '' }; });
  }
  setTargetValue(value: string): void {
    this.store.update((c) => { c.hero.ctaTarget.value = value; });
  }
  async addSlides(): Promise<void> {
    const ids = await this.picker.pick({ kind: 'IMAGE', multiple: true, folder: 'BANNERS', title: 'Agregar imágenes al carrusel', selected: [] });
    if (!ids?.length) return;
    this.store.update((c) => {
      const merged = [...c.hero.carouselAssetIds, ...ids.filter((id) => !c.hero.carouselAssetIds.includes(id))];
      c.hero.carouselAssetIds = merged.slice(0, 8);
    });
  }
  removeSlide(i: number): void {
    this.store.update((c) => { c.hero.carouselAssetIds.splice(i, 1); });
  }
  moveSlide(i: number, dir: -1 | 1): void {
    this.store.update((c) => {
      const a = c.hero.carouselAssetIds;
      [a[i], a[i + dir]] = [a[i + dir], a[i]];
    });
  }
}
