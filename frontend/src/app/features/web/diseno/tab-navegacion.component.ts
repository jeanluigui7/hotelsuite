import { Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { SECTION_KEYS, SECTION_META, mediaUrl, newId, type NavItem, type SectionKey, type SiteConfig } from '../site-model';
import { WebDesignStore } from './web-design.store';
import { MediaSlotComponent } from './media-picker.component';

type Nav = SiteConfig['navigation'];

@Component({
  selector: 'app-tab-navegacion',
  standalone: true,
  imports: [FormsModule, RouterLink, ToggleSwitchModule, MediaSlotComponent],
  template: `
    @if (store.draft(); as d) {
      <fieldset class="stack" [disabled]="!store.canEdit">
        <div class="panel">
          <div class="head">
            <div><h3><i class="pi pi-bars"></i> Menú de la página</h3><p class="sub">Opciones del menú superior, en este orden. En celulares se muestran en un menú desplegable.</p></div>
            @if (store.canEdit && d.navigation.items.length < 12) { <button type="button" class="btn-lite" (click)="add()"><i class="pi pi-plus"></i> Agregar opción</button> }
          </div>
          <div class="table" role="table" aria-label="Opciones del menú">
            <div class="tr th" role="row"><span>Orden</span><span>Nombre</span><span>Destino</span><span>Visible</span><span></span></div>
            @for (n of d.navigation.items; track n.id; let i = $index; let last = $last) {
              <div class="tr" role="row" [class.off]="!n.visible">
                <span class="ord">
                  <button type="button" class="icon-btn" [disabled]="!store.canEdit || i === 0" (click)="move(i, -1)" [attr.aria-label]="'Subir ' + n.label"><i class="pi pi-arrow-up"></i></button>
                  <button type="button" class="icon-btn" [disabled]="!store.canEdit || last" (click)="move(i, 1)" [attr.aria-label]="'Bajar ' + n.label"><i class="pi pi-arrow-down"></i></button>
                </span>
                <input class="inp" maxlength="40" [ngModel]="n.label" (ngModelChange)="set(i, 'label', $event)" [attr.aria-label]="'Nombre de la opción ' + (i + 1)" />
                <span class="dest">
                  <select class="sel" [ngModel]="n.type" (ngModelChange)="setType(i, $event)" aria-label="Tipo de destino">
                    <option value="SECTION">Sección</option>
                    <option value="URL">Enlace</option>
                  </select>
                  @if (n.type === 'SECTION') {
                    <select class="sel" [ngModel]="n.target" (ngModelChange)="set(i, 'target', $event)" aria-label="Sección de destino">
                      @for (k of sectionKeys; track k) { <option [value]="k">{{ META[k].label }}{{ isOff(k) ? ' (oculta)' : '' }}</option> }
                    </select>
                  } @else {
                    <input class="inp" placeholder="https://…" [ngModel]="n.target" (ngModelChange)="set(i, 'target', $event)" aria-label="Enlace" />
                    <label class="nt"><input type="checkbox" [ngModel]="n.newTab" (ngModelChange)="set(i, 'newTab', $event)" /> Nueva pestaña</label>
                  }
                </span>
                <p-toggleswitch [ngModel]="n.visible" (ngModelChange)="set(i, 'visible', $event)" [disabled]="!store.canEdit" [ariaLabel]="'Mostrar ' + n.label" />
                <button type="button" class="icon-btn" [disabled]="!store.canEdit" (click)="remove(i)" [attr.aria-label]="'Eliminar ' + n.label"><i class="pi pi-trash"></i></button>
              </div>
              @if (n.type === 'SECTION' && isOff(n.target) && n.visible) {
                <p class="note small"><i class="pi pi-exclamation-triangle"></i><span>«{{ n.label }}» lleva a una sección oculta: no se mostrará en el menú.</span></p>
              }
            } @empty {
              <p class="hint"><i class="pi pi-info-circle"></i><span>Sin opciones: el menú superior solo mostrará el logo.</span></p>
            }
          </div>
        </div>

        <div class="grid2">
          <div class="panel">
            <div class="row-sw">
              <div><strong><i class="pi pi-whatsapp wa"></i> Botón flotante de WhatsApp</strong><small>Siempre visible en una esquina de la página.</small></div>
              <p-toggleswitch [ngModel]="d.navigation.whatsapp.enabled" (ngModelChange)="setWa('enabled', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar botón de WhatsApp" />
            </div>
            @if (whatsapp(); as w) {
              <p class="hint"><i class="pi pi-phone"></i><span>Número: <b>{{ w }}</b> (de <a routerLink="/settings/hotel">Configuraciones › Hotel</a>).</span></p>
            } @else {
              <p class="note"><i class="pi pi-exclamation-triangle"></i><span>El Hotel no tiene WhatsApp ni celular registrado: el botón no se mostrará. <a routerLink="/settings/hotel">Configurarlo en Hotel</a>.</span></p>
            }
            <div class="stack mt">
              <div class="field">
                <label for="wm">Mensaje inicial</label>
                <textarea id="wm" class="ta" rows="2" maxlength="300" [ngModel]="d.navigation.whatsapp.message" (ngModelChange)="setWa('message', $event)"></textarea>
              </div>
              <div class="field"><span class="lbl">Posición</span>
                <div class="seg">
                  <button type="button" [class.on]="d.navigation.whatsapp.position === 'LEFT'" [disabled]="!store.canEdit" (click)="setWa('position', 'LEFT')">Izquierda</button>
                  <button type="button" [class.on]="d.navigation.whatsapp.position === 'RIGHT'" [disabled]="!store.canEdit" (click)="setWa('position', 'RIGHT')">Derecha</button>
                </div>
              </div>
            </div>
          </div>

          <div class="panel">
            <h3><i class="pi pi-share-alt"></i> Accesos a redes sociales</h3>
            <p class="sub">Los enlaces vienen de <a class="lnk" routerLink="/settings/hotel">Configuraciones › Hotel</a>.</p>
            <div class="socials">
              @for (s of socials(); track s.label) { <span class="pill" [class.ok]="!!s.value"><i [class]="s.icon"></i> {{ s.label }}{{ s.value ? '' : ': sin configurar' }}</span> }
            </div>
            <div class="row-sw mt"><div><strong>Íconos en el menú superior</strong></div>
              <p-toggleswitch [ngModel]="d.navigation.social.inHeader" (ngModelChange)="setSocial('inHeader', $event)" [disabled]="!store.canEdit" ariaLabel="Redes en el menú superior" /></div>
            <div class="row-sw"><div><strong>Íconos en el pie de página</strong></div>
              <p-toggleswitch [ngModel]="d.navigation.social.inFooter" (ngModelChange)="setSocial('inFooter', $event)" [disabled]="!store.canEdit" ariaLabel="Redes en el pie de página" /></div>
          </div>
        </div>

        <div class="panel">
          <div class="row-sw">
            <div><strong><i class="pi pi-volume-up"></i> Música de ambiente</strong><small>Un botón para que el visitante active la música si lo desea.</small></div>
            <p-toggleswitch [ngModel]="d.navigation.music.enabled" (ngModelChange)="setMusic('enabled', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar botón de música" />
          </div>
          <p class="hint"><i class="pi pi-info-circle"></i><span>La música <b>nunca empieza sola</b>: suena solo cuando el visitante pulsa el botón y puede pausarla en cualquier momento.</span></p>
          <div class="grid2 mt">
            <div class="stack">
              <div class="field"><span class="lbl">Audio</span>
                <app-media-slot [assetId]="d.navigation.music.assetId" kind="AUDIO" label="audio de ambiente" folder="AUDIO" help="MP3, M4A, OGG o WAV de hasta 10 minutos." [disabled]="!store.canEdit" (changed)="setMusic('assetId', $event)" />
              </div>
              @if (musicUrl(); as u) { <audio class="player" [src]="u" controls preload="none"></audio> }
              @if (d.navigation.music.enabled && !d.navigation.music.assetId) {
                <p class="note"><i class="pi pi-exclamation-triangle"></i><span>Elige un audio: sin audio el botón no se muestra.</span></p>
              }
            </div>
            <div class="stack">
              <div class="field">
                <label for="ml">Texto del botón</label>
                <input id="ml" class="inp" maxlength="40" placeholder="Música" [ngModel]="d.navigation.music.label" (ngModelChange)="setMusic('label', $event)" />
              </div>
              <div class="field"><span class="lbl">Posición</span>
                <div class="seg">
                  <button type="button" [class.on]="d.navigation.music.position === 'LEFT'" [disabled]="!store.canEdit" (click)="setMusic('position', 'LEFT')">Izquierda</button>
                  <button type="button" [class.on]="d.navigation.music.position === 'RIGHT'" [disabled]="!store.canEdit" (click)="setMusic('position', 'RIGHT')">Derecha</button>
                </div>
              </div>
              <div class="field">
                <label for="mv">Volumen inicial: {{ d.navigation.music.volume }} %</label>
                <input id="mv" type="range" min="5" max="100" step="5" [ngModel]="d.navigation.music.volume" (ngModelChange)="setMusic('volume', +$event)" />
              </div>
              <div class="row-sw"><div><strong>Repetir al terminar</strong></div>
                <p-toggleswitch [ngModel]="d.navigation.music.loop" (ngModelChange)="setMusic('loop', $event)" [disabled]="!store.canEdit" ariaLabel="Repetir la música" /></div>
            </div>
          </div>
        </div>
      </fieldset>
    }
  `,
  styles: [`
    .player { width: 100%; margin-top: 0.4rem; }
    input[type=range] { width: 100%; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .table { display: flex; flex-direction: column; gap: 0.35rem; }
    .tr { display: grid; grid-template-columns: 4.6rem minmax(140px, 1fr) minmax(220px, 1.6fr) 3.5rem 2.2rem; gap: 0.5rem; align-items: center; }
    .tr.th { font-size: 0.72rem; font-weight: 700; color: var(--p-text-muted-color, #a1a1aa); text-transform: uppercase; letter-spacing: 0.05em; }
    .tr.off .inp { opacity: 0.6; }
    .ord { display: flex; }
    .dest { display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
    .dest .sel:first-child { width: 7.5rem; flex: none; }
    .dest .sel, .dest .inp { flex: 1; min-width: 120px; }
    .nt { font-size: 0.75rem; display: inline-flex; gap: 0.3rem; align-items: center; color: var(--p-text-muted-color, #a1a1aa); }
    .note.small { margin: 0 0 0.2rem 5rem; }
    .mt { margin-top: 0.8rem; }
    .wa { color: #25d366; }
    .socials { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    @media (max-width: 760px) {
      .tr { grid-template-columns: 1fr auto auto; }
      .tr.th { display: none; }
      .tr .ord { grid-column: 1 / -1; }
      .tr .dest { grid-column: 1 / -1; }
      .note.small { margin-left: 0; }
    }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class TabNavegacionComponent {
  readonly store = inject(WebDesignStore);
  readonly META = SECTION_META;
  readonly sectionKeys: SectionKey[] = SECTION_KEYS.filter((k) => k !== 'footer');

  readonly whatsapp = computed(() => {
    const h = this.store.state()?.hotel;
    return h?.whatsapp || h?.mobile || null;
  });
  readonly socials = computed(() => {
    const h = this.store.state()?.hotel;
    return [
      { label: 'Facebook', icon: 'pi pi-facebook', value: h?.facebook },
      { label: 'Instagram', icon: 'pi pi-instagram', value: h?.instagram },
      { label: 'TikTok', icon: 'pi pi-tiktok', value: h?.tiktok },
      { label: 'Sitio web', icon: 'pi pi-globe', value: h?.website },
    ];
  });

  isOff(key: string): boolean {
    return !this.store.draft()?.sections.find((s) => s.key === key)?.enabled;
  }
  set<K extends keyof NavItem>(i: number, field: K, value: NavItem[K]): void {
    this.store.update((c) => { c.navigation.items[i][field] = value; });
  }
  setType(i: number, type: NavItem['type']): void {
    this.store.update((c) => {
      const n = c.navigation.items[i];
      n.type = type;
      n.target = type === 'SECTION' ? 'rooms' : '';
      n.newTab = type === 'URL';
    });
  }
  move(i: number, dir: -1 | 1): void {
    this.store.update((c) => { const a = c.navigation.items; [a[i], a[i + dir]] = [a[i + dir], a[i]]; });
  }
  remove(i: number): void {
    this.store.update((c) => { c.navigation.items.splice(i, 1); });
  }
  add(): void {
    this.store.update((c) => { c.navigation.items.push({ id: newId('nav'), label: 'Nueva opción', visible: true, type: 'SECTION', target: 'about', newTab: false }); });
  }
  setWa<K extends keyof Nav['whatsapp']>(field: K, value: Nav['whatsapp'][K]): void {
    this.store.update((c) => { c.navigation.whatsapp[field] = value; });
  }
  readonly musicUrl = computed(() => {
    const id = this.store.draft()?.navigation.music.assetId;
    const m = id ? this.store.mediaById().get(id) : undefined;
    return m?.kind === 'AUDIO' ? mediaUrl(m.audio) : null;
  });
  setMusic<K extends keyof Nav['music']>(field: K, value: Nav['music'][K]): void {
    this.store.update((c) => { c.navigation.music[field] = value; });
  }
  setSocial(field: keyof Nav['social'], value: boolean): void {
    this.store.update((c) => { c.navigation.social[field] = value; });
  }
}
