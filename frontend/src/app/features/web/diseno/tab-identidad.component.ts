import { Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FONT_FAMILIES, PALETTES, SERIF_FONTS, mediaUrl, type SiteColors, type SiteConfig } from '../site-model';
import { MediaSlotComponent } from './media-picker.component';
import { WebDesignStore } from './web-design.store';

type Identity = SiteConfig['identity'];

const COLOR_FIELDS: { key: keyof SiteColors; label: string; help: string }[] = [
  { key: 'primary', label: 'Principal', help: 'Acentos, etiquetas e íconos' },
  { key: 'secondary', label: 'Secundario', help: 'Detalles y estados al pasar el cursor' },
  { key: 'background', label: 'Fondo', help: 'Fondo general de la página' },
  { key: 'surface', label: 'Tarjetas', help: 'Fondo de tarjetas y bloques' },
  { key: 'text', label: 'Textos', help: 'Títulos y párrafos' },
  { key: 'button', label: 'Botones', help: 'Fondo del botón principal' },
  { key: 'buttonText', label: 'Texto de botones', help: 'Debe contrastar con el botón' },
];

/** WCAG relative luminance contrast ratio between two #RRGGBB colors. */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

@Component({
  selector: 'app-tab-identidad',
  standalone: true,
  imports: [FormsModule, RouterLink, MediaSlotComponent],
  template: `
    @if (store.draft(); as d) {
      <div class="layout">
        <fieldset class="stack" [disabled]="!store.canEdit">
          <div class="panel">
            <h3><i class="pi pi-id-card"></i> Marca</h3>
            <p class="sub">Por defecto se usan el nombre y el logo de <a class="lnk" routerLink="/settings/hotel">Configuraciones › Hotel</a>; aquí solo los reemplazas para la web.</p>
            <div class="stack">
              <div class="field">
                <label for="dn">Nombre comercial en la web</label>
                <input id="dn" class="inp" maxlength="80" [placeholder]="hotelName()" [ngModel]="d.identity.displayName" (ngModelChange)="set('displayName', $event)" />
                <small>Vacío = «{{ hotelName() }}» (nombre del Hotel).</small>
              </div>
              <div class="field">
                <span class="lbl">Logotipo</span>
                <div class="seg" role="radiogroup" aria-label="Origen del logotipo">
                  <button type="button" role="radio" [attr.aria-checked]="d.identity.logoMode === 'HOTEL'" [class.on]="d.identity.logoMode === 'HOTEL'" [disabled]="!store.canEdit || !hotelLogo()" (click)="set('logoMode', 'HOTEL')">Logo del Hotel</button>
                  <button type="button" role="radio" [attr.aria-checked]="d.identity.logoMode === 'ASSET'" [class.on]="d.identity.logoMode === 'ASSET'" [disabled]="!store.canEdit" (click)="set('logoMode', 'ASSET')">De la biblioteca</button>
                  <button type="button" role="radio" [attr.aria-checked]="d.identity.logoMode === 'NONE'" [class.on]="d.identity.logoMode === 'NONE'" [disabled]="!store.canEdit" (click)="set('logoMode', 'NONE')">Solo texto</button>
                </div>
                @if (d.identity.logoMode === 'HOTEL') {
                  @if (hotelLogo(); as l) { <div class="slot"><img class="thumb contain" [src]="l" alt="Logo del Hotel" /><div class="meta"><strong>Logo de Configuraciones › Hotel</strong><small>Se edita en Hotel.</small></div></div> }
                  @else { <small>El Hotel no tiene logo cargado.</small> }
                }
                @if (d.identity.logoMode === 'ASSET') {
                  <app-media-slot [assetId]="d.identity.logoAssetId" label="logotipo" folder="LOGOS" help="PNG o WebP con fondo transparente se ve mejor." [disabled]="!store.canEdit" (changed)="set('logoAssetId', $event)" />
                }
              </div>
              <div class="field">
                <span class="lbl">Favicon (ícono de la pestaña del navegador)</span>
                <app-media-slot [assetId]="d.identity.faviconAssetId" label="favicon" folder="LOGOS" help="Imagen cuadrada; sin favicon se usa el de RIZZOS." [disabled]="!store.canEdit" (changed)="set('faviconAssetId', $event)" />
              </div>
            </div>
          </div>

          <div class="panel">
            <h3><i class="pi pi-palette"></i> Colores</h3>
            <p class="sub">Elige una paleta base y ajusta cada color. Son propuestas originales para RIZZOS.</p>
            <div class="palettes">
              @for (p of PALETTES; track p.key) {
                <button type="button" class="pal" (click)="applyPalette(p.key)" [attr.aria-label]="'Aplicar paleta ' + p.label">
                  <span class="sw">@for (c of [p.colors.background, p.colors.surface, p.colors.primary, p.colors.secondary, p.colors.text]; track $index) { <i [style.background]="c"></i> }</span>
                  <span>{{ p.label }}</span>
                </button>
              }
            </div>
            <div class="colors">
              @for (c of COLOR_FIELDS; track c.key) {
                <div class="color">
                  <input type="color" [id]="'c-' + c.key" [ngModel]="d.identity.colors[c.key]" (ngModelChange)="setColor(c.key, $event)" [attr.aria-label]="c.label" />
                  <div class="field">
                    <label [for]="'h-' + c.key">{{ c.label }}</label>
                    <input class="inp hex" [id]="'h-' + c.key" maxlength="7" [ngModel]="d.identity.colors[c.key]" (change)="setHex(c.key, $event)" />
                    <small>{{ c.help }}</small>
                  </div>
                </div>
              }
            </div>
            @for (w of contrastWarnings(); track w) { <p class="note"><i class="pi pi-exclamation-triangle"></i><span>{{ w }}</span></p> }
          </div>

          <div class="panel">
            <h3><i class="pi pi-pencil"></i> Tipografía y estilo</h3>
            <div class="grid2">
              <div class="field">
                <label for="fh">Títulos</label>
                <select id="fh" class="sel" [ngModel]="d.identity.fonts.heading" (ngModelChange)="setFont('heading', $event)">
                  @for (f of FONTS; track f) { <option [value]="f">{{ f }}{{ isSerif(f) ? ' · serif' : '' }}</option> }
                </select>
                <span class="sample" [style.font-family]="fam(d.identity.fonts.heading)">Descanso en la ciudad</span>
              </div>
              <div class="field">
                <label for="fb">Textos</label>
                <select id="fb" class="sel" [ngModel]="d.identity.fonts.body" (ngModelChange)="setFont('body', $event)">
                  @for (f of FONTS; track f) { <option [value]="f">{{ f }}</option> }
                </select>
                <span class="sample small" [style.font-family]="fam(d.identity.fonts.body)">Habitaciones cómodas, atención cercana y la mejor ubicación.</span>
              </div>
            </div>
            <div class="stack styles">
              <div class="field"><span class="lbl">Estilo visual</span>
                <div class="seg">
                  @for (o of APPEARANCE; track o.v) { <button type="button" [class.on]="d.identity.appearance === o.v" [disabled]="!store.canEdit" (click)="set('appearance', o.v)" [title]="o.help">{{ o.l }}</button> }
                </div>
                <small>{{ appearanceHelp(d.identity.appearance) }}</small>
              </div>
              <div class="grid2">
                <div class="field"><span class="lbl">Esquinas de tarjetas e imágenes</span>
                  <div class="seg">@for (o of RADIUS; track o.v) { <button type="button" [class.on]="d.identity.radius === o.v" [disabled]="!store.canEdit" (click)="set('radius', o.v)">{{ o.l }}</button> }</div>
                </div>
                <div class="field"><span class="lbl">Forma de los botones</span>
                  <div class="seg">@for (o of BUTTONS; track o.v) { <button type="button" [class.on]="d.identity.buttonShape === o.v" [disabled]="!store.canEdit" (click)="set('buttonShape', o.v)">{{ o.l }}</button> }</div>
                </div>
              </div>
            </div>
          </div>
        </fieldset>

        <aside class="preview" aria-label="Vista previa de la identidad">
          <span class="lbl">Vista previa</span>
          <div class="mock" [style]="mockVars()" [class]="'ap-' + d.identity.appearance.toLowerCase()">
            <div class="m-nav">
              @if (logoSrc(); as l) { <img [src]="l" alt="" /> }
              <span class="m-brand">{{ d.identity.displayName || hotelName() }}</span>
              <span class="m-links"><i></i><i></i><i></i></span>
            </div>
            <div class="m-hero">
              <span class="m-eyebrow">ALOJAMIENTO</span>
              <span class="m-title">{{ d.hero.title || 'Bienvenido' }}</span>
              <span class="m-text">{{ d.hero.subtitle || 'Habitaciones cómodas y atención cercana.' }}</span>
              <span class="m-btn">{{ d.hero.ctaLabel || 'Ver habitaciones' }}</span>
            </div>
            <div class="m-cards">
              <div class="m-card"><span class="m-img"></span><b>Matrimonial</b><small>Desde S/ 90.00</small></div>
              <div class="m-card"><span class="m-img"></span><b>Doble</b><small>Desde S/ 120.00</small></div>
            </div>
          </div>
          <p class="hint"><i class="pi pi-info-circle"></i><span>Muestra aproximada. Usa «Vista previa» (arriba) para ver la página completa en computadora y celular.</span></p>
        </aside>
      </div>
    }
  `,
  styles: [`
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 1rem; align-items: start; }
    @media (max-width: 1100px) { .layout { grid-template-columns: 1fr; } .preview { position: static !important; } }
    .thumb.contain { object-fit: contain; background: rgba(148,163,184,0.15); }
    .palettes { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
    .pal { display: flex; flex-direction: column; gap: 0.35rem; align-items: flex-start; border: 1px solid var(--p-content-border-color, #3f3f46); background: transparent; color: var(--p-text-color, #e4e4e7); border-radius: 10px; padding: 0.5rem 0.6rem; cursor: pointer; font: inherit; font-size: 0.78rem; font-weight: 600; }
    .pal:hover:not(:disabled) { border-color: var(--p-primary-color, #10b981); }
    .pal .sw { display: flex; }
    .pal .sw i { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--p-content-background, #1f1f23); margin-right: -5px; }
    .colors { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 0.9rem; }
    .color { display: flex; gap: 0.6rem; align-items: flex-start; }
    .color input[type='color'] { width: 44px; height: 44px; border: 1px solid var(--p-content-border-color, #3f3f46); border-radius: 10px; padding: 2px; background: transparent; cursor: pointer; flex: none; }
    .hex { font-family: ui-monospace, monospace; text-transform: uppercase; }
    .colors + .note, .note + .note { margin-top: 0.6rem; }
    .sample { display: block; font-size: 1.35rem; margin-top: 0.35rem; line-height: 1.2; }
    .sample.small { font-size: 0.92rem; }
    .styles { margin-top: 1rem; }
    .preview { position: sticky; top: 1rem; display: flex; flex-direction: column; gap: 0.5rem; }
    .mock { --r: 12px; border-radius: 12px; overflow: hidden; background: var(--bg); color: var(--tx); font-family: var(--fb); border: 1px solid var(--p-content-border-color, #3f3f46); }
    .m-nav { display: flex; align-items: center; gap: 0.45rem; padding: 0.6rem 0.8rem; border-bottom: 1px solid color-mix(in srgb, var(--tx) 10%, transparent); }
    .m-nav img { height: 20px; }
    .m-brand { font-weight: 700; font-size: 0.8rem; letter-spacing: 0.05em; }
    .m-links { margin-left: auto; display: flex; gap: 6px; }
    .m-links i { width: 22px; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--tx) 35%, transparent); }
    .m-hero { padding: 1.4rem 0.9rem 1.2rem; display: flex; flex-direction: column; gap: 0.45rem; background: radial-gradient(circle at 80% 20%, color-mix(in srgb, var(--pr) 22%, transparent), transparent 60%), var(--bg); }
    .m-eyebrow { color: var(--pr); font-size: 0.6rem; letter-spacing: 0.25em; font-weight: 700; }
    .m-title { font-family: var(--fh); font-size: 1.45rem; line-height: 1.1; }
    .m-text { font-size: 0.75rem; color: color-mix(in srgb, var(--tx) 65%, var(--bg)); }
    .m-btn { align-self: flex-start; margin-top: 0.3rem; background: var(--bt); color: var(--btx); font-size: 0.72rem; font-weight: 700; padding: 0.45rem 0.9rem; border-radius: var(--br); }
    .m-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; padding: 0.8rem; background: color-mix(in srgb, var(--sf) 40%, var(--bg)); }
    .m-card { background: var(--sf); border-radius: var(--r); overflow: hidden; display: flex; flex-direction: column; gap: 0.15rem; padding-bottom: 0.5rem; font-size: 0.72rem; border: 1px solid color-mix(in srgb, var(--tx) 8%, transparent); }
    .m-card b, .m-card small { padding: 0 0.5rem; }
    .m-card b { font-family: var(--fh); font-size: 0.85rem; }
    .m-card small { color: var(--pr); }
    .m-img { height: 46px; background: linear-gradient(135deg, color-mix(in srgb, var(--sc) 55%, var(--sf)), color-mix(in srgb, var(--pr) 35%, var(--sf))); margin-bottom: 0.3rem; }
    .ap-moderno .m-title { font-weight: 700; letter-spacing: -0.02em; }
    .ap-moderno .m-eyebrow { letter-spacing: 0.12em; }
    .ap-minimal .m-card { border-color: transparent; }
    .ap-minimal .m-eyebrow { display: none; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class TabIdentidadComponent {
  readonly store = inject(WebDesignStore);
  readonly COLOR_FIELDS = COLOR_FIELDS;
  readonly PALETTES = PALETTES;
  readonly FONTS = FONT_FAMILIES;
  readonly APPEARANCE: { v: Identity['appearance']; l: string; help: string }[] = [
    { v: 'ELEGANTE', l: 'Elegante', help: 'Títulos amplios, etiquetas espaciadas y tarjetas con borde sutil.' },
    { v: 'MODERNO', l: 'Moderno', help: 'Títulos más compactos y en negrita, etiquetas discretas.' },
    { v: 'MINIMAL', l: 'Minimalista', help: 'Sin etiquetas ni bordes: solo títulos, fotos y espacio.' },
  ];
  readonly RADIUS: { v: Identity['radius']; l: string }[] = [{ v: 'RECTO', l: 'Rectas' }, { v: 'SUAVE', l: 'Suaves' }, { v: 'REDONDEADO', l: 'Redondeadas' }];
  readonly BUTTONS: { v: Identity['buttonShape']; l: string }[] = [{ v: 'PILL', l: 'Píldora' }, { v: 'REDONDEADO', l: 'Redondeado' }, { v: 'RECTO', l: 'Recto' }];

  readonly hotelName = computed(() => this.store.state()?.hotel?.name ?? 'Hotel');
  readonly hotelLogo = computed(() => this.store.state()?.hotel?.logoUrl ?? null);

  readonly logoSrc = computed(() => {
    const d = this.store.draft();
    if (!d) return null;
    if (d.identity.logoMode === 'HOTEL') return this.hotelLogo();
    if (d.identity.logoMode === 'ASSET' && d.identity.logoAssetId) return mediaUrl(this.store.mediaById().get(d.identity.logoAssetId)?.sm);
    return null;
  });

  readonly mockVars = computed(() => {
    const d = this.store.draft();
    if (!d) return {};
    const c = d.identity.colors;
    const r = { RECTO: '3px', SUAVE: '12px', REDONDEADO: '20px' }[d.identity.radius];
    const br = { PILL: '999px', REDONDEADO: '8px', RECTO: '2px' }[d.identity.buttonShape];
    return {
      '--bg': c.background, '--sf': c.surface, '--tx': c.text, '--pr': c.primary, '--sc': c.secondary, '--bt': c.button, '--btx': c.buttonText,
      '--fh': this.fam(d.identity.fonts.heading), '--fb': this.fam(d.identity.fonts.body), '--r': r, '--br': br,
    };
  });

  readonly contrastWarnings = computed(() => {
    const c = this.store.draft()?.identity.colors;
    if (!c) return [];
    const out: string[] = [];
    if (contrast(c.text, c.background) < 4.5) out.push('El color de textos tiene poco contraste con el fondo: puede leerse con dificultad.');
    if (contrast(c.buttonText, c.button) < 4.5) out.push('El texto de los botones tiene poco contraste con el color del botón.');
    if (contrast(c.text, c.surface) < 4.5) out.push('El color de textos tiene poco contraste con el fondo de las tarjetas.');
    return out;
  });

  fam(f: string): string {
    return `'${f}', ${this.isSerif(f) ? 'Georgia, serif' : 'system-ui, sans-serif'}`;
  }
  isSerif(f: string): boolean {
    return (SERIF_FONTS as readonly string[]).includes(f);
  }
  appearanceHelp(v: Identity['appearance']): string {
    return this.APPEARANCE.find((a) => a.v === v)?.help ?? '';
  }

  set<K extends keyof Identity>(key: K, value: Identity[K]): void {
    this.store.update((c) => { c.identity[key] = value; });
  }
  setColor(key: keyof SiteColors, value: string): void {
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) return;
    this.store.update((c) => { c.identity.colors[key] = value.toUpperCase(); });
  }
  setHex(key: keyof SiteColors, ev: Event): void {
    const input = ev.target as HTMLInputElement;
    let v = input.value.trim();
    if (!v.startsWith('#')) v = `#${v}`;
    if (/^#[0-9a-fA-F]{6}$/.test(v)) this.setColor(key, v);
    else input.value = this.store.draft()?.identity.colors[key] ?? '';
  }
  setFont(which: 'heading' | 'body', value: Identity['fonts']['heading']): void {
    this.store.update((c) => { c.identity.fonts[which] = value; });
  }
  applyPalette(key: string): void {
    const p = PALETTES.find((x) => x.key === key);
    if (!p) return;
    this.store.update((c) => {
      c.identity.colors = { ...p.colors };
      c.identity.fonts = { heading: p.heading, body: p.body };
    });
  }
}
