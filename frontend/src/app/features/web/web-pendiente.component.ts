import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

interface PendingLink { label: string; route: string; desc: string }
interface PendingData { title: string; icon: string; description: string; items: string[]; links: PendingLink[] }

/**
 * Submenú de WEB Y RESERVAS ONLINE preparado en la FASE 01 y aún sin funcionalidad.
 * Indica con honestidad qué contendrá y enlaza a los módulos del PMS que ya gestionan esos datos
 * (no los duplica).
 */
@Component({
  selector: 'app-web-pendiente',
  standalone: true,
  imports: [RouterLink],
  template: `
    <section class="wrap">
      <header class="head">
        <h1><i class="pi" [class]="'pi ' + d.icon"></i> {{ d.title }}</h1>
        <p class="muted">{{ d.description }}</p>
      </header>
      <div class="panel">
        <span class="chip"><i class="pi pi-wrench"></i> En preparación · fase posterior</span>
        <h3>Contenido previsto</h3>
        <ul>
          @for (it of d.items; track it) { <li>{{ it }}</li> }
        </ul>
        @if (d.links.length) {
          <h3>Hoy se gestiona en</h3>
          <div class="links">
            @for (l of d.links; track l.route) {
              <a [routerLink]="l.route" class="lnk"><strong>{{ l.label }} <i class="pi pi-arrow-right"></i></strong><small>{{ l.desc }}</small></a>
            }
          </div>
        }
        <p class="muted sm">Esta pantalla no modifica datos: la web pública sigue funcionando igual.</p>
      </div>
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.25rem; max-width: 900px; }
      .head h1 { margin: 0; font-size: 1.4rem; display: inline-flex; align-items: center; gap: 0.5rem; }
      .head p { margin: 0.25rem 0 1rem; }
      .muted { color: var(--p-text-muted-color, #94a3b8); }
      .sm { font-size: 0.82rem; margin: 1rem 0 0; }
      .panel { background: var(--p-content-background, #1e293b); border: 1px solid var(--p-content-border-color, #334155); border-radius: 12px; padding: 1.1rem 1.3rem; }
      .panel h3 { margin: 0.9rem 0 0.4rem; font-size: 1rem; }
      .chip { display: inline-flex; gap: 0.35rem; align-items: center; font-size: 0.76rem; font-weight: 700; padding: 0.2rem 0.65rem; border-radius: 999px; background: rgba(245, 158, 11, 0.15); color: #f59e0b; }
      ul { margin: 0; padding-left: 1.2rem; line-height: 1.7; font-size: 0.9rem; }
      .links { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem; }
      .lnk { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.65rem 0.8rem; border-radius: 10px; border: 1px solid var(--p-content-border-color, #334155); text-decoration: none; color: inherit; }
      .lnk:hover { border-color: var(--p-primary-color, #10b981); }
      .lnk strong { color: var(--p-primary-color, #10b981); font-size: 0.88rem; display: inline-flex; gap: 0.35rem; align-items: center; }
      .lnk small { color: var(--p-text-muted-color, #94a3b8); font-size: 0.78rem; }
    `,
  ],
})
export class WebPendienteComponent {
  readonly d = inject(ActivatedRoute).snapshot.data as PendingData;
}
