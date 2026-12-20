import { Component, OnDestroy, effect, inject, input, signal, untracked } from '@angular/core';
import { WaLibraryApiService } from '../services/wa-library-api.service';

/**
 * Miniatura de un archivo de plantilla. Imagen: se descarga con la sesión (blob) o usa `src` si el
 * archivo aún no se subió. Documento: ícono + nombre (clic = abrir).
 */
@Component({
  selector: 'app-wa-asset-thumb',
  standalone: true,
  template: `
    @if (kind() === 'IMAGE') {
      @if (url(); as u) {
        <img [src]="u" [alt]="name() || 'Imagen'" />
      } @else {
        <span class="ph"><i class="pi" [class.pi-image]="!failed()" [class.pi-exclamation-triangle]="failed()"></i></span>
      }
    } @else {
      <button type="button" class="doc" (click)="openDoc()" [title]="name() || 'Documento'">
        <i class="pi" [class.pi-file-pdf]="isPdf()" [class.pi-file]="!isPdf()"></i>
        <span>{{ name() || 'Documento' }}</span>
      </button>
    }
  `,
  styles: [
    `
      :host { display: block; }
      img { display: block; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
      .ph { width: 100%; height: 100%; display: grid; place-items: center; color: #8696a0; background: rgba(134, 150, 160, 0.12); border-radius: inherit; }
      .doc { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.3rem; padding: 0.4rem;
             background: rgba(134, 150, 160, 0.12); color: inherit; border: 0; border-radius: inherit; cursor: pointer; font: inherit; }
      .doc .pi { font-size: 1.6rem; color: #f87171; }
      .doc span { font-size: 0.7rem; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .doc:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
    `,
  ],
})
export class WaAssetThumbComponent implements OnDestroy {
  private readonly api = inject(WaLibraryApiService);

  readonly assetId = input<string | null>(null);
  /** data URL de un archivo aún no subido. */
  readonly src = input<string | null>(null);
  readonly kind = input<'IMAGE' | 'DOCUMENT'>('IMAGE');
  readonly name = input<string | null>(null);
  readonly mime = input<string | null>(null);

  readonly url = signal<string | null>(null);
  readonly failed = signal(false);
  private blobUrl: string | null = null;

  constructor() {
    effect(() => {
      const [id, src, kind] = [this.assetId(), this.src(), this.kind()];
      untracked(() => {
        if (src) return this.url.set(src);
        if (id && kind === 'IMAGE') this.load(id);
      });
    });
  }

  isPdf(): boolean {
    return (this.mime() ?? '').includes('pdf') || /\.pdf$/i.test(this.name() ?? '');
  }

  private load(id: string, then?: (u: string) => void): void {
    if (this.blobUrl) return then?.(this.blobUrl);
    this.api.asset(id).subscribe({
      next: (b) => {
        this.blobUrl = URL.createObjectURL(b);
        this.url.set(this.blobUrl);
        then?.(this.blobUrl);
      },
      error: () => this.failed.set(true),
    });
  }

  openDoc(): void {
    const src = this.src();
    if (src) return void window.open(src, '_blank', 'noopener');
    const id = this.assetId();
    if (id) this.load(id, (u) => window.open(u, '_blank', 'noopener'));
  }

  ngOnDestroy(): void {
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
  }
}
