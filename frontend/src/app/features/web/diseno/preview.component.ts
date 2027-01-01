import { Component, ElementRef, EventEmitter, HostListener, Input, Output, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { DialogModule } from 'primeng/dialog';
import type { PreviewMessage } from '../site-model';
import { WebDesignStore } from './web-design.store';

/**
 * Full-screen preview of the CURRENT editor draft (even unsaved). The public page is loaded in an
 * iframe in «vista previa» mode and receives the draft by postMessage (same origin only): the draft
 * never travels through a public URL.
 */
@Component({
  selector: 'app-web-preview',
  standalone: true,
  imports: [DialogModule],
  template: `
    <p-dialog [visible]="true" (visibleChange)="$event || closed.emit()" [modal]="true" [draggable]="false" [resizable]="false" [maximizable]="false"
      [style]="{ width: '100vw', height: '100vh', maxHeight: '100vh', margin: 0 }" [contentStyle]="{ padding: 0, display: 'flex', flexDirection: 'column', height: '100%' }" styleClass="web-preview-dialog" [showHeader]="true" header="Vista previa del borrador">
      <div class="bar">
        <div class="seg" role="radiogroup" aria-label="Tamaño de pantalla">
          <button type="button" role="radio" [attr.aria-checked]="device() === 'desktop'" [class.on]="device() === 'desktop'" (click)="device.set('desktop')"><i class="pi pi-desktop"></i> Computadora</button>
          <button type="button" role="radio" [attr.aria-checked]="device() === 'mobile'" [class.on]="device() === 'mobile'" (click)="device.set('mobile')"><i class="pi pi-mobile"></i> Celular</button>
        </div>
        <span class="tag" [class.warn]="store.dirty()">
          <i class="pi pi-eye"></i> {{ store.dirty() ? 'Incluye cambios sin guardar' : 'Borrador guardado' }} · la página pública no cambia
        </span>
      </div>
      <div class="stage" [class.mobile]="device() === 'mobile'">
        <div class="frame">
          <iframe #frame [src]="src()" title="Vista previa de la página web" (load)="onLoad()"></iframe>
        </div>
      </div>
    </p-dialog>
  `,
  styles: [`
    .bar { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; padding: 0.6rem 1rem; border-bottom: 1px solid var(--p-content-border-color, #3f3f46); }
    .tag { font-size: 0.78rem; color: var(--p-text-muted-color, #a1a1aa); display: inline-flex; gap: 0.35rem; align-items: center; }
    .tag.warn { color: #f59e0b; }
    .stage { flex: 1; min-height: 0; display: flex; justify-content: center; background: repeating-linear-gradient(45deg, rgba(148,163,184,0.06) 0 12px, transparent 12px 24px); padding: 0; }
    .frame { width: 100%; height: 100%; }
    .stage.mobile { padding: 1rem 0; }
    .stage.mobile .frame { width: 390px; max-width: 100%; height: min(844px, 100%); border-radius: 28px; overflow: hidden; border: 10px solid #111; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class WebPreviewComponent {
  readonly store = inject(WebDesignStore);
  private readonly sanitizer = inject(DomSanitizer);
  @ViewChild('frame') frame?: ElementRef<HTMLIFrameElement>;
  @Output() readonly closed = new EventEmitter<void>();
  readonly device = signal<'desktop' | 'mobile'>('desktop');
  @Input() set initialDevice(v: 'desktop' | 'mobile') { this.device.set(v); }
  /** Optional section to open the preview at (e.g. 'habitaciones'). */
  @Input() anchor = '';
  private loaded = false;

  readonly src = computed<SafeResourceUrl>(() =>
    this.sanitizer.bypassSecurityTrustResourceUrl(`/landing/${this.store.state()?.branchId ?? ''}/vista-previa${this.anchor ? '#' + this.anchor : ''}`));

  private lastCatalogJson = '';

  constructor() {
    // The catalog (and the booking rules, FASE 04) are resolved on the server against the live PMS
    // (same rule as the public page).
    effect(() => {
      const d = this.store.draft();
      const json = JSON.stringify([d?.catalog ?? null, d?.booking ?? null, d?.offers ?? null]);
      if (json === this.lastCatalogJson) return;
      this.lastCatalogJson = json;
      this.store.refreshPreviewCatalog();
    });
    // Live: every edit is pushed to the open preview.
    effect(() => {
      const msg = this.message();
      if (msg && this.loaded) this.post(msg);
    });
  }

  private readonly message = computed<PreviewMessage | null>(() => {
    const d = this.store.draft();
    if (!d) return null;
    return {
      type: 'rizzos-web-preview', site: d, assets: this.store.assetMap(),
      // FASE 05: draft promotions resolved by the server (fallback: today's Landing promotions).
      promotions: this.store.previewPromotions() ?? this.store.state()?.promotions ?? [],
      catalog: this.store.previewCatalog(),
      booking: this.store.previewBooking(),
      services: this.store.previewServices(),
    };
  });

  /** Handshake: the preview page announces it is ready to receive the draft. */
  @HostListener('window:message', ['$event'])
  onMessage(ev: MessageEvent): void {
    if (ev.origin !== window.location.origin || ev.source !== this.frame?.nativeElement.contentWindow) return;
    if ((ev.data as { type?: string })?.type !== 'rizzos-web-preview-ready') return;
    this.loaded = true;
    const msg = this.message();
    if (msg) this.post(msg);
  }

  onLoad(): void {
    this.loaded = true;
    // The preview page may still be booting Angular: send a few times until it is listening. Each
    // retry sends the CURRENT draft (a stale copy would overwrite the resolved catalog).
    [0, 300, 900, 2000].forEach((ms) => setTimeout(() => {
      const msg = this.message();
      if (msg) this.post(msg);
    }, ms));
  }

  private post(msg: PreviewMessage): void {
    this.frame?.nativeElement.contentWindow?.postMessage(msg, window.location.origin);
  }
}
