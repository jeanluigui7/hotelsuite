import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

interface PendingData { title: string; icon: string; description: string; tanda: string; items: string[] }

/**
 * Página de un submenú de «Clientes y Fidelización» cuya construcción corresponde a una tanda posterior.
 * Muestra con honestidad qué contendrá y en qué tanda se construye (no simula funcionalidad).
 */
@Component({
  selector: 'app-fidelizacion-pendiente',
  standalone: true,
  template: `
    <section class="wrap">
      <header class="head">
        <h1><i class="pi" [class]="d.icon"></i> {{ d.title }}</h1>
        <p class="muted">{{ d.description }}</p>
      </header>
      <div class="panel">
        <span class="chip"><i class="pi pi-wrench"></i> Se construye en la tanda {{ d.tanda }}</span>
        <h3>Contenido previsto</h3>
        <ul>
          @for (it of d.items; track it) { <li>{{ it }}</li> }
        </ul>
        <p class="muted sm">El programa de fidelización permanece desactivado: no se generan puntos, canjes ni promociones hasta su aprobación.</p>
      </div>
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; max-width: 900px; }
      .head h1 { margin: 0; font-size: 1.4rem; display: inline-flex; align-items: center; gap: 0.5rem; } .head p { margin: 0.25rem 0 1rem; }
      .muted { color: var(--p-text-muted-color, #94a3b8); } .sm { font-size: 0.82rem; }
      .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1.1rem 1.3rem; }
      .panel h3 { margin: 0.9rem 0 0.4rem; font-size: 1rem; }
      .chip { display: inline-flex; gap: 0.35rem; align-items: center; font-size: 0.76rem; font-weight: 700; padding: 0.2rem 0.65rem; border-radius: 999px; background: rgba(245, 158, 11, 0.15); color: #f59e0b; }
      ul { margin: 0 0 0.8rem; padding-left: 1.2rem; line-height: 1.7; font-size: 0.9rem; }
    `,
  ],
})
export class FidelizacionPendienteComponent {
  readonly d = inject(ActivatedRoute).snapshot.data as PendingData;
}
