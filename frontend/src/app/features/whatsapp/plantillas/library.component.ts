import { Component, signal } from '@angular/core';
import { WaTemplatesTabComponent } from './templates-tab.component';
import { WaShortcutsTabComponent } from './shortcuts-tab.component';

/** WhatsApp › Plantillas y Atajos (administración). */
@Component({
  selector: 'app-wa-library',
  standalone: true,
  imports: [WaTemplatesTabComponent, WaShortcutsTabComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <h1><i class="pi pi-bolt wa"></i> Plantillas y Atajos</h1>
        <p class="muted">Contenido listo para enviar desde el chat (fotos, documentos, ubicación, pagos…) y los botones rápidos que ve recepción.</p>
      </header>
      <div class="tabs" role="tablist">
        <button type="button" role="tab" [class.on]="tab() === 'templates'" [attr.aria-selected]="tab() === 'templates'" (click)="tab.set('templates')"><i class="pi pi-images"></i> Plantillas</button>
        <button type="button" role="tab" [class.on]="tab() === 'shortcuts'" [attr.aria-selected]="tab() === 'shortcuts'" (click)="tab.set('shortcuts')"><i class="pi pi-th-large"></i> Configurar atajos</button>
      </div>
      @if (tab() === 'templates') {
        <app-wa-templates-tab />
      } @else {
        <app-wa-shortcuts-tab />
      }
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.5rem; max-width: 1280px; }
      .head h1 { margin: 0; font-size: 1.5rem; }
      .wa { color: #25d366; margin-right: 0.35rem; }
      .muted { color: var(--p-text-muted-color, #8aa0ba); margin: 0.3rem 0 0; }
      .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); margin: 1rem 0 1.1rem; overflow-x: auto; }
      .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; padding: 0.6rem 0.9rem; cursor: pointer; color: var(--p-text-muted-color); font: inherit; font-weight: 600; display: inline-flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
      .tabs button.on { color: var(--p-text-color); border-bottom-color: #25d366; }
      .tabs button:focus-visible { outline: 2px solid #25d366; outline-offset: -2px; }
      @media (max-width: 640px) { .wrap { padding: 1rem; } }
    `,
  ],
})
export class WaLibraryComponent {
  readonly tab = signal<'templates' | 'shortcuts'>('templates');
}
