import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { WaEventEditorComponent } from '../eventos/event-editor.component';
import {
  WhatsappApiService,
  type EventCatalogItem,
  type EventsConfig,
  type WhatsAppInstance,
} from '../services/whatsapp-api.service';

/** FASE 2 · eventos de reservas (RESERVATION_*), agrupados en la sección «Reservas». */
const isReservationEvent = (key: string): boolean => key.startsWith('RESERVATION_');

/** Configuración de Mensajes: mensajes AUTOMÁTICOS al huésped por evento. */
@Component({
  selector: 'app-message-config',
  standalone: true,
  imports: [FormsModule, RouterLink, ButtonModule, SelectModule, TagModule, ToggleSwitchModule, WaEventEditorComponent],
  template: `
    <section class="wrap">
      <header class="head">
        <div>
          <h1><i class="pi pi-comments wa"></i> Configuración de Mensajes</h1>
          <p class="muted">Mensajes automáticos que recibe el huésped por WhatsApp según lo que ocurre en su estadía.</p>
        </div>
        @if (canEdit) {
          <div class="head-actions">
            @if (dirty()) { <span class="unsaved"><i class="pi pi-circle-fill"></i> Cambios sin guardar</span> }
            <p-button label="Guardar configuración" icon="pi pi-save" [loading]="saving()" [disabled]="!cfg()" (onClick)="save()" />
          </div>
        }
      </header>

      @if (loading()) {
        <p class="muted">Cargando…</p>
      } @else {
      @if (cfg(); as c) {
        <div class="card general">
          <h2>Configuración general</h2>
          <div class="grid">
            <div class="sw">
              <p-toggleswitch [(ngModel)]="c.autoSend" [disabled]="!canEdit" (ngModelChange)="markDirty()" />
              <div><strong>Envío automático de mensajes</strong><small>Interruptor general: apagado, ningún mensaje automático sale al huésped (las notificaciones internas no dependen de esto).</small></div>
            </div>
            <div class="inst">
              <label>Instancia predeterminada</label>
              <p-select [options]="instanceOptions()" optionLabel="label" optionValue="value" [(ngModel)]="c.defaultInstanceId" [disabled]="!canEdit" (ngModelChange)="markDirty()" styleClass="w-full" />
              @if (selectedInstance(); as i) {
                <small class="st">Estado: <p-tag [value]="i.status === 'CONNECTED' ? 'Conectada' : 'No conectada'" [severity]="i.status === 'CONNECTED' ? 'success' : 'danger'" /> {{ i.simulated ? '· Simulación (Mock)' : '' }}</small>
              } @else {
                <small class="st">Se usa la instancia conectada más reciente de la sucursal.</small>
              }
            </div>
            <div class="sw dim">
              <p-toggleswitch [ngModel]="false" [disabled]="true" />
              <div><strong>Agente IA de Reservas <span class="soon">Próximamente</span></strong><small>Funcionalidad independiente; se mantiene desactivada hasta su desarrollo y autorización.</small></div>
            </div>
          </div>
          <p class="hint"><i class="pi pi-wifi"></i> El WiFi del mensaje es la credencial que el módulo WiFi asignó a la estadía. Si no hay credencial asignada, el bloque no aparece. Se administra en <a routerLink="/wifi/pool">WiFi › Pool</a>.</p>
          @if (!c.autoSend) { <p class="warn"><i class="pi pi-pause-circle"></i> El envío automático está apagado: aunque un evento esté activo, no se enviará al huésped.</p> }
        </div>

        <h2 class="sec">Eventos</h2>
        <p class="muted sub">Todos empiezan apagados. Actívalos uno por uno; la bienvenida sale solo tras un check-in concretado (nunca al crear una reserva).</p>
        <div class="events">
          @for (d of events(); track d.key) {
            <app-wa-event-editor
              [def]="d"
              [model]="c.guest[d.key]"
              audience="GUEST"
              [canEdit]="canEdit"
              [welcomeOptions]="welcomeOptions()"
              (edited)="markDirty()"
            />
          }
        </div>

        @if (reservationEvents().length) {
          <h2 class="sec resv"><i class="pi pi-calendar"></i> Reservas</h2>
          <p class="muted sub">Mensajes al contacto responsable de la reserva (tentativa, abono, confirmación, pago, reprogramación, cancelación y No show). Nunca equivalen a un check-in.</p>
          <div class="events">
            @for (d of reservationEvents(); track d.key) {
              <app-wa-event-editor [def]="d" [model]="c.guest[d.key]" audience="GUEST" [canEdit]="canEdit" (edited)="markDirty()" />
            }
          </div>
        }

        @if (loyaltyEvents().length) {
          <section class="loy">
            <button type="button" class="loy-head" (click)="loyaltyOpen.set(!loyaltyOpen())" [attr.aria-expanded]="loyaltyOpen()">
              <i class="pi pi-star"></i>
              <span class="lt"><strong>Fidelización</strong><small>Club RIZZOS · {{ loyaltyEvents().length }} eventos · {{ loyaltyActive() }} activo(s)</small></span>
              <span class="soon">Próximamente</span>
              <i class="pi" [class.pi-chevron-down]="!loyaltyOpen()" [class.pi-chevron-up]="loyaltyOpen()"></i>
            </button>
            @if (loyaltyOpen()) {
              <p class="muted sub">Eventos preparados para cuando se conecte la fidelización. Puedes dejarlos activos o apagados y ajustar su texto, pero <b>no se envían</b> (ni pruebas) hasta autorizar la puesta en marcha. Las variables ⭐ también se pueden insertar en los mensajes de estadía de arriba.</p>
              <div class="events">
                @for (d of loyaltyEvents(); track d.key) {
                  <app-wa-event-editor [def]="d" [model]="c.guest[d.key]" audience="GUEST" [canEdit]="canEdit" (edited)="markDirty()" />
                }
              </div>
            }
          </section>
        }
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
      .sub { margin: 0 0 0.75rem; font-size: 0.88rem; }
      .card { border: 1px solid var(--p-content-border-color, #2b3a4f); border-radius: 12px; padding: 1rem 1.1rem; margin-bottom: 1.25rem; }
      h2 { margin: 0 0 0.75rem; font-size: 1.05rem; }
      h2.sec { margin-top: 0.5rem; }
      h2.sec.resv { margin-top: 1.5rem; display: flex; align-items: center; gap: 0.4rem; }
      h2.sec.resv .pi { color: #60a5fa; }
      .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1rem 1.5rem; align-items: start; }
      .sw { display: flex; gap: 0.7rem; align-items: flex-start; }
      .sw div { display: flex; flex-direction: column; gap: 0.2rem; }
      .sw small, .st { font-size: 0.78rem; color: var(--p-text-muted-color, #8aa0ba); }
      .sw.dim { opacity: 0.65; }
      .soon { font-size: 0.66rem; font-weight: 700; padding: 0.1rem 0.4rem; border-radius: 999px; background: rgba(148, 163, 184, 0.2); margin-left: 0.3rem; }
      .inst { display: flex; flex-direction: column; gap: 0.35rem; }
      .inst label { font-size: 0.82rem; font-weight: 600; }
      .st { display: flex; align-items: center; gap: 0.35rem; }
      .hint { margin: 0.9rem 0 0; font-size: 0.82rem; color: var(--p-text-muted-color, #8aa0ba); display: flex; gap: 0.4rem; align-items: flex-start; }
      .hint a { color: #60a5fa; }
      .warn { margin: 0.6rem 0 0; font-size: 0.85rem; color: #fbbf24; display: flex; gap: 0.4rem; align-items: center; }
      .events { display: flex; flex-direction: column; gap: 0.65rem; }
      .loy { margin-top: 1.5rem; border: 1px dashed rgba(250, 204, 21, 0.35); border-radius: 12px; padding: 0.4rem 0.9rem 0.9rem; }
      .loy-head { width: 100%; display: flex; align-items: center; gap: 0.7rem; background: none; border: 0; color: inherit; cursor: pointer; padding: 0.55rem 0; text-align: left; }
      .loy-head > .pi-star { color: #facc15; font-size: 1.1rem; }
      .loy-head:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; border-radius: 8px; }
      .lt { flex: 1; display: flex; flex-direction: column; gap: 0.1rem; }
      .lt small { font-size: 0.78rem; color: var(--p-text-muted-color, #8aa0ba); }
      @media (max-width: 640px) { .wrap { padding: 1rem; } }
    `,
  ],
})
export class MessageConfigComponent implements OnInit {
  private readonly api = inject(WhatsappApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);

  readonly canEdit = this.auth.can('whatsappadmin', 'edit');
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly dirty = signal(false);
  readonly cfg = signal<EventsConfig | null>(null);
  readonly catalog = signal<EventCatalogItem[]>([]);
  readonly welcomeOptions = signal<{ key: string; label: string }[]>([]);
  readonly instances = signal<WhatsAppInstance[]>([]);
  readonly events = computed(() => this.catalog().filter((e) => e.audience === 'GUEST' && e.category !== 'LOYALTY' && !isReservationEvent(e.key)));
  /** FASE 2 · los 7 mensajes de reservas (al contacto responsable) se agrupan en su propia sección. */
  readonly reservationEvents = computed(() => this.catalog().filter((e) => e.audience === 'GUEST' && e.category !== 'LOYALTY' && isReservationEvent(e.key)));
  readonly loyaltyEvents = computed(() => this.catalog().filter((e) => e.audience === 'GUEST' && e.category === 'LOYALTY'));
  readonly loyaltyOpen = signal(false);
  loyaltyActive(): number {
    const c = this.cfg();
    return c ? this.loyaltyEvents().filter((e) => c.guest[e.key]?.enabled).length : 0;
  }
  readonly instanceOptions = computed(() => [
    { label: 'Automática (conectada más reciente)', value: null as string | null },
    ...this.instances().map((i) => ({ label: `${i.name}${i.status === 'CONNECTED' ? '' : ' (no conectada)'}`, value: i.id as string | null })),
  ]);
  readonly selectedInstance = computed(() => {
    const id = this.cfg()?.defaultInstanceId;
    return id ? (this.instances().find((i) => i.id === id) ?? null) : null;
  });

  ngOnInit(): void {
    this.api.listInstances().subscribe({ next: (r) => this.instances.set(r.data ?? []), error: () => undefined });
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.api.eventsConfig().subscribe({
      next: (r) => {
        this.apply(r.data!);
        this.loading.set(false);
      },
      error: (err: HttpErrorResponse) => {
        this.loading.set(false);
        this.toastError(err, 'No se pudo cargar la configuración.');
      },
    });
  }

  private apply(d: { config: EventsConfig; catalog: EventCatalogItem[]; welcomeOptions: { key: string; label: string }[] }): void {
    this.catalog.set(d.catalog);
    this.welcomeOptions.set(d.welcomeOptions);
    this.cfg.set(structuredClone(d.config));
    this.dirty.set(false);
  }

  markDirty(): void {
    this.dirty.set(true);
  }

  save(): void {
    const c = this.cfg();
    if (!c) return;
    this.saving.set(true);
    this.api.saveEventsConfig({ autoSend: c.autoSend, defaultInstanceId: c.defaultInstanceId, guest: c.guest }).subscribe({
      next: (r) => {
        this.saving.set(false);
        this.apply(r.data!);
        this.messages.add({ severity: 'success', summary: 'Configuración guardada', detail: 'Los mensajes automáticos se actualizaron.' });
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.toastError(err, 'No se pudo guardar.');
      },
    });
  }

  private toastError(err: HttpErrorResponse, fallback: string): void {
    this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? fallback, life: 8000 });
  }
}
