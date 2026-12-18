import { Component, OnInit, computed, inject, signal } from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { WaEventEditorComponent } from '../eventos/event-editor.component';
import {
  WhatsappApiService,
  type EventCatalogItem,
  type EventsConfig,
  type WhatsAppInstance,
} from '../services/whatsapp-api.service';

/** Notificaciones Internas: avisos administrativos/operativos por WhatsApp a números autorizados. */
@Component({
  selector: 'app-wa-internal-notifications',
  standalone: true,
  imports: [ButtonModule, WaEventEditorComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <div>
          <h1><i class="pi pi-bell wa"></i> Notificaciones Internas</h1>
          <p class="muted">Avisos para administración y operación (no van al huésped). Cada evento tiene sus propios destinatarios.</p>
        </div>
        @if (canEdit) {
          <div class="head-actions">
            @if (dirty()) { <span class="unsaved"><i class="pi pi-circle-fill"></i> Cambios sin guardar</span> }
            <p-button label="Guardar notificaciones" icon="pi pi-save" [loading]="saving()" [disabled]="!cfg()" (onClick)="save()" />
          </div>
        }
      </header>

      @if (loading()) {
        <p class="muted">Cargando…</p>
      } @else {
      @if (cfg(); as c) {
        <p class="note"><i class="pi pi-info-circle"></i><span>Los números se escriben sin código (se agrega +51) o con código de país. Una misma operación nunca genera dos avisos al mismo número. Si WhatsApp falla, la operación del PMS continúa y el aviso se reintenta.</span></p>
        <div class="events">
          @for (d of events(); track d.key) {
            <app-wa-event-editor
              [def]="d"
              [model]="c.internal[d.key]"
              audience="INTERNAL"
              [canEdit]="canEdit"
              [instances]="instances()"
              (edited)="markDirty()"
            />
          }
        </div>
      }
      }
    </section>
  `,
  styles: [
    `
      .wrap { padding: 1.5rem; max-width: 1200px; }
      .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
      .head h1 { margin: 0; font-size: 1.5rem; }
      .wa { color: #25d366; margin-right: 0.35rem; }
      .head-actions { display: flex; align-items: center; gap: 0.75rem; }
      .unsaved { font-size: 0.8rem; color: #fbbf24; display: inline-flex; align-items: center; gap: 0.35rem; }
      .unsaved .pi { font-size: 0.5rem; }
      .muted { color: var(--p-text-muted-color, #8aa0ba); margin: 0.3rem 0 0; }
      .note { margin: 0 0 1rem; padding: 0.65rem 0.8rem; border-radius: 10px; font-size: 0.85rem; display: flex; gap: 0.5rem; align-items: flex-start;
              background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; }
      .events { display: flex; flex-direction: column; gap: 0.65rem; }
      @media (max-width: 640px) { .wrap { padding: 1rem; } }
    `,
  ],
})
export class WaInternalNotificationsComponent implements OnInit {
  private readonly api = inject(WhatsappApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);

  readonly canEdit = this.auth.can('whatsappadmin', 'edit');
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly dirty = signal(false);
  readonly cfg = signal<EventsConfig | null>(null);
  readonly catalog = signal<EventCatalogItem[]>([]);
  readonly instances = signal<WhatsAppInstance[]>([]);
  readonly events = computed(() => this.catalog().filter((e) => e.audience === 'INTERNAL'));

  ngOnInit(): void {
    this.api.listInstances().subscribe({ next: (r) => this.instances.set(r.data ?? []), error: () => undefined });
    this.api.eventsConfig().subscribe({
      next: (r) => {
        this.catalog.set(r.data!.catalog);
        this.cfg.set(structuredClone(r.data!.config));
        this.loading.set(false);
      },
      error: (err: HttpErrorResponse) => {
        this.loading.set(false);
        this.toastError(err, 'No se pudo cargar la configuración.');
      },
    });
  }

  markDirty(): void {
    this.dirty.set(true);
  }

  save(): void {
    const c = this.cfg();
    if (!c) return;
    // Filas vacías de "Agregar número" no se envían.
    const internal = Object.fromEntries(
      Object.entries(c.internal).map(([k, v]) => [k, { ...v, recipients: v.recipients.filter((r) => r.phone.trim()) }]),
    );
    this.saving.set(true);
    this.api.saveEventsConfig({ internal }).subscribe({
      next: (r) => {
        this.saving.set(false);
        this.cfg.set(structuredClone(r.data!.config));
        this.dirty.set(false);
        this.messages.add({ severity: 'success', summary: 'Notificaciones guardadas', detail: 'Los avisos internos se actualizaron.' });
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.toastError(err, 'No se pudo guardar.');
      },
    });
  }

  private toastError(err: HttpErrorResponse, fallback: string): void {
    this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? fallback, life: 9000 });
  }
}
