import { Component, OnInit, computed, inject, signal } from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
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
  imports: [FormsModule, ButtonModule, InputTextModule, WaEventEditorComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <div>
          <h1><i class="pi pi-bell wa"></i> Notificaciones Internas</h1>
          <p class="muted">Avisos que el WhatsApp vinculado al PMS envía a la administración (no van al huésped).</p>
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
        <div class="owners">
          <div class="owners-head">
            <i class="pi pi-user"></i>
            <div>
              <h2>Administrador / dueño</h2>
              <p class="muted">Estos números reciben <strong>todos</strong> los avisos que actives abajo, desde el WhatsApp vinculado al PMS. En cada aviso puedes sumar números adicionales.</p>
            </div>
          </div>
          <div class="recips">
            @for (r of c.owners; track $index; let i = $index) {
              <div class="recip">
                <input pInputText class="ph" [(ngModel)]="r.phone" placeholder="987654321" inputmode="tel" [disabled]="!canEdit" (ngModelChange)="markDirty()" [attr.aria-label]="'Número principal ' + (i + 1)" />
                <input pInputText class="lb" [(ngModel)]="r.label" placeholder="Etiqueta (ej. Dueño)" maxlength="60" [disabled]="!canEdit" (ngModelChange)="markDirty()" />
                @if (canEdit) { <button type="button" class="del" (click)="removeOwner(i)" aria-label="Eliminar número"><i class="pi pi-trash"></i></button> }
              </div>
            } @empty {
              <p class="tiny">Aún no hay números. Agrega el tuyo para recibir los avisos.</p>
            }
            @if (canEdit && c.owners.length < 10) { <button type="button" class="add" (click)="addOwner()"><i class="pi pi-plus"></i> Agregar número</button> }
          </div>
        </div>

        <div class="events">
          @for (d of events(); track d.key) {
            <app-wa-event-editor
              [def]="d"
              [model]="c.internal[d.key]"
              audience="INTERNAL"
              [canEdit]="canEdit"
              [instances]="instances()"
              [ownersCount]="ownerCount()"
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
      .owners { border: 1px solid rgba(37, 211, 102, 0.4); background: rgba(37, 211, 102, 0.06); border-radius: 12px; padding: 0.9rem 1rem; margin-bottom: 1rem; }
      .owners-head { display: flex; gap: 0.7rem; align-items: flex-start; margin-bottom: 0.7rem; }
      .owners-head > .pi { color: #25d366; font-size: 1.1rem; margin-top: 0.2rem; }
      .owners-head h2 { margin: 0; font-size: 1rem; }
      .recips { display: flex; flex-direction: column; gap: 0.45rem; max-width: 560px; }
      .recip { display: flex; gap: 0.45rem; align-items: center; }
      .recip .ph { width: 11rem; }
      .recip .lb { flex: 1; min-width: 0; }
      .del, .add { background: none; border: 1px solid transparent; cursor: pointer; color: var(--p-text-muted-color, #8aa0ba); border-radius: 8px; padding: 0.4rem 0.55rem; }
      .del:hover { color: #f87171; }
      .add { align-self: flex-start; border-color: rgba(37, 211, 102, 0.45); color: #25d366; font-size: 0.85rem; }
      .del:focus-visible, .add:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; }
      .tiny { font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); margin: 0; }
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

  /** Principales con número escrito (las filas vacías no cuentan). */
  ownerCount(): number {
    return this.cfg()?.owners.filter((r) => r.phone.trim()).length ?? 0;
  }

  addOwner(): void {
    const c = this.cfg();
    if (!c) return;
    c.owners = [...c.owners, { phone: '', label: c.owners.length ? '' : 'Administrador' }];
    this.cfg.set({ ...c });
    this.markDirty();
  }

  removeOwner(i: number): void {
    const c = this.cfg();
    if (!c) return;
    c.owners = c.owners.filter((_, idx) => idx !== i);
    this.cfg.set({ ...c });
    this.markDirty();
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
    const owners = c.owners.filter((r) => r.phone.trim());
    this.api.saveEventsConfig({ owners, internal }).subscribe({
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
