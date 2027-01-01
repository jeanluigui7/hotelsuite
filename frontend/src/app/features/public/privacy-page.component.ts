import { Component, Input, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { PublicApiService, type PublicPrivacy } from './public-api.service';

/**
 * WEB · FASE 07 — public privacy policy of a hotel (/landing/:branchId/privacidad). The text is written
 * in Web y Reservas Online › Configuración; it is shown as plain text (paragraphs), never as HTML.
 */
@Component({
  selector: 'app-privacy-page',
  standalone: true,
  template: `
    <main class="pp">
      <div class="pp-inner">
        <a class="back" [href]="'/landing/' + branchId"><i class="pi pi-arrow-left"></i> Volver a la web</a>
        @if (data(); as d) {
          <p class="hotel">{{ d.hotel }}</p>
          @for (p of paragraphs(); track $index) {
            @if ($first) { <h1>{{ p }}</h1> } @else { <p>{{ p }}</p> }
          }
          @if (d.updatedAt) { <p class="upd">Última actualización: {{ updated(d.updatedAt) }}</p> }
        } @else if (missing()) {
          <h1>Política de privacidad no disponible</h1>
          <p>Este hotel todavía no publicó su política de privacidad.</p>
        } @else {
          <p class="muted">Cargando…</p>
        }
      </div>
    </main>
  `,
  styles: [
    `
      :host { display: block; min-height: 100vh; background: #f7f5f1; color: #1f1d1a; }
      .pp { padding: 2rem 1.25rem 3rem; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
      .pp-inner { max-width: 42rem; margin: 0 auto; }
      .back { display: inline-flex; gap: 0.4rem; align-items: center; color: #6b5a33; font-weight: 600; text-decoration: none; margin-bottom: 1.5rem; }
      .back:hover { text-decoration: underline; }
      .back:focus-visible { outline: 2px solid #6b5a33; outline-offset: 3px; }
      .hotel { margin: 0; font-size: 0.8rem; letter-spacing: 0.12em; text-transform: uppercase; color: #8a7442; font-weight: 700; }
      h1 { font-size: 1.7rem; line-height: 1.25; margin: 0.4rem 0 1.2rem; text-wrap: balance; }
      p { line-height: 1.7; margin: 0 0 1rem; }
      .upd, .muted { color: #6f6a62; font-size: 0.88rem; }
    `,
  ],
})
export class PrivacyPageComponent implements OnInit, OnDestroy {
  private readonly api = inject(PublicApiService);
  @Input() branchId = '';
  readonly data = signal<PublicPrivacy | null>(null);
  readonly missing = signal(false);
  readonly paragraphs = signal<string[]>([]);
  private originalTitle = '';

  ngOnInit(): void {
    this.originalTitle = document.title;
    if (!this.branchId) { this.missing.set(true); return; }
    this.api.privacy(this.branchId).subscribe({
      next: (r) => {
        this.data.set(r.data);
        this.paragraphs.set(r.data.text.split(/\n\s*\n|\n/).map((x) => x.trim()).filter(Boolean));
        document.title = `Política de privacidad · ${r.data.hotel}`;
      },
      error: () => this.missing.set(true),
    });
  }

  ngOnDestroy(): void {
    if (this.originalTitle) document.title = this.originalTitle;
  }

  updated(iso: string): string {
    return new Date(iso).toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: 'numeric', month: 'long', year: 'numeric' });
  }
}
