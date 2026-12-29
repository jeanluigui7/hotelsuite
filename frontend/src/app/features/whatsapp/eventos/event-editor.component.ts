import { Component, ElementRef, OnDestroy, OnInit, ViewChild, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { Subject, Subscription, debounceTime, switchMap } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { TextareaModule } from 'primeng/textarea';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { waToHtml } from '../chat/wa-format';
import {
  WhatsappApiService,
  type EventCatalogItem,
  type Recipient,
  type TestResult,
  type WhatsAppInstance,
} from '../services/whatsapp-api.service';


const VAR_LABEL: Record<string, string> = {
  hotel_name: 'Hotel', guest_name: 'Huésped', guest_first_name: 'Nombre', guest_phone: 'Teléfono', guest_document: 'Documento',
  guest_count: 'Ocupantes', room_number: 'Habitación', room_type: 'Tipo hab.', stay_type: 'Tipo estadía', stay_type_info: 'Bloque tipo estadía',
  checkin_date: 'Ingreso', checkin_info: 'Bloque ingreso', checkout_date: 'Salida', checkout_readable: 'Salida legible',
  total_price: 'Importe', amount_info: 'Bloque importe', payment_method: 'Método de pago', payment_info: 'Bloque pago',
  payments_detail: 'Detalle de pagos', wifi_info: 'Bloque WiFi', wifi_code: 'Código WiFi', wifi_ssid: 'Red WiFi',
  pending_change_info: 'Bloque vuelto', pending_change_amount: 'Monto vuelto', room_service_info: 'Bloque Room Service',
  staff_name: 'Usuario', discount_info: 'Descuento/cortesía', folio_code: 'Folio', renewal_added: 'Tiempo renovado',
  previous_room: 'Hab. anterior', change_amount: 'Monto vuelto', date: 'Fecha y hora', reservation_code: 'Código reserva',
  paid_amount: 'Pagado', balance_amount: 'Saldo',
  responsible_name: 'Responsable', guest_names: 'Huéspedes asignados', checkin_time: 'Hora de ingreso', checkin_readable: 'Ingreso legible',
  checkout_time: 'Hora de salida', duration: 'Duración', minimum_amount: 'Adelanto mínimo', missing_amount: 'Falta para confirmar',
  tolerance_info: 'Bloque tolerancia', id_reminder: 'Recordatorio DNI', conditions: 'Condiciones', previous_checkin: 'Fecha anterior',
  reschedule_info: 'Bloque saldo a favor', cancellation_info: 'Detalle de cancelación', refund_info: 'Devolución / retención',
  source: 'Área', items_list: 'Lista de ítems', notes: 'Observaciones',
  area: 'Área', reason: 'Motivo', fault: 'Falla', category: 'Categoría', severity: 'Gravedad', observation: 'Observación', status: 'Estado',
  loyalty_points_earned: '⭐ Puntos ganados', loyalty_balance: '⭐ Saldo disponible', loyalty_points_redeemed: '⭐ Puntos canjeados',
  loyalty_tier: '⭐ Nivel', loyalty_equivalence: '⭐ Equivalencia S/', loyalty_expiration_date: '⭐ Fecha de vencimiento',
  loyalty_expiring_points: '⭐ Puntos por vencer', loyalty_info: '⭐ Bloque Club RIZZOS',
};

/** Configuración editable de un evento (huésped o interno). */
export interface EventModel {
  enabled: boolean;
  title: string;
  template: string;
  options?: Record<string, boolean>;
  minutesBefore?: number;
  instanceId?: string | null;
  recipients?: Recipient[];
}

@Component({
  selector: 'app-wa-event-editor',
  standalone: true,
  imports: [FormsModule, ButtonModule, InputTextModule, InputNumberModule, SelectModule, TagModule, TextareaModule, ToggleSwitchModule],
  template: `
    <article class="ev" [class.on]="model().enabled" [class.open]="open()">
      <header class="ev-head">
        <p-toggleswitch [(ngModel)]="model().enabled" [disabled]="!canEdit()" (ngModelChange)="toggled($event)" [attr.aria-label]="'Activar ' + model().title" />
        <button type="button" class="ev-title" (click)="open.set(!open())" [attr.aria-expanded]="open()">
          <span class="t">{{ model().title }}</span>
          <span class="d">{{ def().description }}</span>
        </button>
        @if (def().comingSoon) { <span class="soon">Próximamente</span> }
        <p-tag [value]="model().enabled ? 'Activo' : 'Apagado'" [severity]="model().enabled ? 'success' : 'secondary'" />
        @if (audience() === 'INTERNAL') {
          <span class="count" [class.warn]="model().enabled && !totalRecipients()" title="Destinatarios (administrador / dueño + adicionales)"><i class="pi pi-users"></i> {{ totalRecipients() }}</span>
        }
        <button type="button" class="chev" (click)="open.set(!open())" [attr.aria-label]="open() ? 'Contraer' : 'Expandir'"><i class="pi" [class.pi-chevron-down]="!open()" [class.pi-chevron-up]="open()"></i></button>
      </header>

      @if (open()) {
        <div class="ev-body">
          <div class="col-edit">
            <label>Título visible</label>
            <input pInputText [(ngModel)]="model().title" maxlength="120" [disabled]="!canEdit()" (ngModelChange)="changed()" />
            <small class="key">Identificador interno: <code>{{ def().key }}</code> (no cambia)</small>

            @if (def().minutesBefore !== null) {
              <label>Enviar con anticipación (minutos)</label>
              <p-inputnumber [(ngModel)]="model().minutesBefore" [min]="5" [max]="240" [showButtons]="true" [disabled]="!canEdit()" (ngModelChange)="changed()" />
            }

            @if (audience() === 'INTERNAL') {
              <label>Instancia de envío</label>
              <p-select [options]="instanceOptions()" optionLabel="label" optionValue="value" [(ngModel)]="model().instanceId" [disabled]="!canEdit()" (ngModelChange)="changed()" styleClass="w-full" />
              <label>{{ ownersCount() ? 'Números adicionales (además del administrador / dueño)' : 'Números destinatarios autorizados' }}</label>
              <div class="recips">
                @for (r of model().recipients ?? []; track $index; let i = $index) {
                  <div class="recip">
                    <input pInputText class="ph" [(ngModel)]="r.phone" placeholder="987654321" inputmode="tel" [disabled]="!canEdit()" (ngModelChange)="changed()" [attr.aria-label]="'Número ' + (i + 1)" />
                    <input pInputText class="lb" [(ngModel)]="r.label" placeholder="Etiqueta (ej. Gerente)" maxlength="60" [disabled]="!canEdit()" (ngModelChange)="changed()" />
                    @if (canEdit()) { <button type="button" class="del" (click)="removeRecipient(i)" aria-label="Eliminar número"><i class="pi pi-trash"></i></button> }
                  </div>
                } @empty {
                  @if (ownersCount()) {
                    <p class="tiny">Lo recibe{{ ownersCount() > 1 ? 'n' : '' }} el administrador / dueño ({{ ownersCount() }}). Opcional: agrega otros números solo para este aviso.</p>
                  } @else {
                    <p class="tiny">Sin destinatarios. Agrega un número aquí o en «Administrador / dueño» (arriba) para activar este aviso.</p>
                  }
                }
                @if (canEdit()) { <button type="button" class="add" (click)="addRecipient()"><i class="pi pi-plus"></i> Agregar número</button> }
              </div>
            }

            @if (welcomeOptions().length && def().key === 'CHECKIN_WELCOME') {
              <label>Información a incluir</label>
              <div class="opts">
                @for (o of welcomeOptions(); track o.key) {
                  <div class="opt"><p-toggleswitch [(ngModel)]="model().options![o.key]" [disabled]="!canEdit()" (ngModelChange)="changed(true)" /><span>{{ o.label }}</span></div>
                }
              </div>
            }

            <label>Plantilla del mensaje</label>
            <div class="vars" role="group" aria-label="Insertar variable">
              @for (v of def().variables; track v) {
                <button type="button" class="chip" [disabled]="!canEdit()" (click)="insertVar(v)" [title]="'{' + v + '}'">{{ varLabel(v) }}</button>
              }
            </div>
            <textarea #ta pTextarea rows="14" [(ngModel)]="model().template" [disabled]="!canEdit()" (ngModelChange)="changed(true)"></textarea>
            <small class="tiny">Formato de WhatsApp: <code>*negrita*</code> · <code>_cursiva_</code> · <code>~tachado~</code>. Las líneas con una variable vacía se omiten solas.</small>
            @if (usesLoyalty() && !def().comingSoon) {
              <p class="note"><i class="pi pi-star"></i> Las líneas con datos del Club RIZZOS (⭐) solo se ven en la vista previa: no se envían mientras la fidelización no esté conectada.</p>
            }
            @if (unknown().length) {
              <p class="warn"><i class="pi pi-exclamation-triangle"></i> Variables no válidas para este evento: {{ unknownText() }}. No se podrá guardar.</p>
            }
            @if (canEdit()) {
              <button type="button" class="lnk" (click)="restore()"><i class="pi pi-refresh"></i> Restaurar plantilla predeterminada</button>
            }
          </div>

          <div class="col-prev">
            <span class="prev-label">Vista previa (datos de ejemplo)</span>
            <div class="phone">
              <div class="bubble" [innerHTML]="previewHtml()"></div>
            </div>
            @if (def().comingSoon) {
              <p class="note"><i class="pi pi-lock"></i> Evento preparado sin disparador: no se envía aunque esté activo y no admite mensajes de prueba.</p>
            } @else if (canEdit()) {
              <div class="test">
                <label>Enviar prueba a</label>
                <div class="test-row">
                  <input pInputText class="cc" [(ngModel)]="testCc" maxlength="5" aria-label="Código de país" />
                  <input pInputText [(ngModel)]="testNumber" placeholder="987654321" inputmode="tel" aria-label="Número de prueba" />
                  <p-button icon="pi pi-send" label="Probar" [loading]="testing()" (onClick)="sendTest()" />
                </div>
                @if (testResult(); as r) {
                  <p class="result" [class.fail]="r.status === 'FAILED'" [class.pend]="r.status === 'PENDING'">
                    @switch (r.status) {
                      @case ('SENT') { <i class="pi pi-check-circle"></i> Enviado por WhatsApp. }
                      @case ('SIMULATED') { <i class="pi pi-check-circle"></i> Simulado (instancia Mock): no se envió a WhatsApp. }
                      @case ('PENDING') { <i class="pi pi-clock"></i> Pendiente: {{ r.error }} }
                      @default { <i class="pi pi-times-circle"></i> Falló: {{ r.error }} }
                    }
                  </p>
                }
              </div>
            }
          </div>
        </div>
      }
    </article>
  `,
  styles: [
    `
      .ev { border: 1px solid var(--p-content-border-color, #2b3a4f); border-radius: 12px; background: var(--p-content-background, transparent); }
      .ev.on { border-color: rgba(37, 211, 102, 0.45); }
      .ev-head { display: flex; align-items: center; gap: 0.75rem; padding: 0.8rem 1rem; }
      .ev-title { flex: 1; min-width: 0; text-align: left; background: none; border: 0; padding: 0; color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 0.15rem; }
      .ev-title .t { font-weight: 700; }
      .ev-title .d { font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); }
      .count { font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); white-space: nowrap; }
      .count.warn { color: #fbbf24; }
      .chev { background: none; border: 0; color: var(--p-text-muted-color, #8aa0ba); cursor: pointer; padding: 0.35rem; border-radius: 8px; }
      .chev:focus-visible, .ev-title:focus-visible, .chip:focus-visible, .lnk:focus-visible, .add:focus-visible, .del:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; }
      .ev-body { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 1.25rem; padding: 0 1rem 1rem; border-top: 1px solid var(--p-content-border-color, #2b3a4f); padding-top: 1rem; }
      .col-edit { display: flex; flex-direction: column; gap: 0.45rem; min-width: 0; }
      label { font-size: 0.82rem; font-weight: 600; margin-top: 0.35rem; }
      .key { font-size: 0.72rem; color: var(--p-text-muted-color, #8aa0ba); }
      textarea { width: 100%; resize: vertical; font-family: inherit; line-height: 1.45; }
      .vars { display: flex; flex-wrap: wrap; gap: 0.3rem; }
      .chip { font-size: 0.72rem; padding: 0.2rem 0.55rem; border-radius: 999px; border: 1px solid rgba(37, 211, 102, 0.4); background: rgba(37, 211, 102, 0.08); color: inherit; cursor: pointer; }
      .chip:disabled { opacity: 0.5; cursor: default; }
      .tiny { font-size: 0.75rem; color: var(--p-text-muted-color, #8aa0ba); margin: 0; }
      .warn { margin: 0; font-size: 0.82rem; color: #fbbf24; display: flex; gap: 0.4rem; align-items: flex-start; }
      .lnk { align-self: flex-start; background: none; border: 0; color: #60a5fa; cursor: pointer; padding: 0.2rem 0; font-size: 0.85rem; }
      .opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 0.4rem 0.8rem; }
      .opt { display: flex; align-items: center; gap: 0.5rem; font-size: 0.85rem; }
      .recips { display: flex; flex-direction: column; gap: 0.4rem; }
      .recip { display: flex; gap: 0.4rem; }
      .recip .ph { flex: 0 0 9.5rem; }
      .recip .lb { flex: 1; min-width: 0; }
      .del { background: none; border: 1px solid rgba(239, 68, 68, 0.4); color: #f87171; border-radius: 8px; padding: 0 0.6rem; cursor: pointer; }
      .add { align-self: flex-start; background: none; border: 1px dashed rgba(37, 211, 102, 0.5); color: #4ade80; border-radius: 8px; padding: 0.35rem 0.7rem; cursor: pointer; font-size: 0.85rem; }
      .col-prev { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
      .prev-label { font-size: 0.82rem; font-weight: 600; margin-top: 0.35rem; }
      .phone { background: #0b141a; border-radius: 12px; padding: 0.9rem; min-height: 12rem; }
      .bubble { background: #005c4b; color: #e9edef; border-radius: 10px 10px 2px 10px; padding: 0.6rem 0.75rem; font-size: 0.88rem; line-height: 1.45; max-width: 100%; overflow-wrap: anywhere; margin-left: auto; width: fit-content; }
      .test { display: flex; flex-direction: column; gap: 0.4rem; }
      .test-row { display: flex; gap: 0.4rem; }
      .test-row .cc { flex: 0 0 4.2rem; }
      .test-row input:not(.cc) { flex: 1; min-width: 0; }
      .soon { font-size: 0.66rem; font-weight: 700; padding: 0.12rem 0.45rem; border-radius: 999px; background: rgba(148, 163, 184, 0.2); color: var(--p-text-muted-color, #8aa0ba); white-space: nowrap; }
      .note { margin: 0; font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); display: flex; gap: 0.4rem; align-items: flex-start; padding: 0.45rem 0.6rem; border-radius: 8px; background: rgba(250, 204, 21, 0.08); border: 1px solid rgba(250, 204, 21, 0.25); }
      .result { margin: 0; font-size: 0.82rem; color: #86efac; display: flex; gap: 0.4rem; align-items: flex-start; }
      .result.fail { color: #fca5a5; }
      .result.pend { color: #fcd34d; }
      @media (max-width: 900px) {
        .ev-body { grid-template-columns: 1fr; }
      }
      @media (max-width: 560px) {
        .ev-head { flex-wrap: wrap; }
        .recip { flex-wrap: wrap; }
        .recip .ph { flex: 1 1 100%; }
      }
    `,
  ],
})
export class WaEventEditorComponent implements OnInit, OnDestroy {
  private readonly api = inject(WhatsappApiService);

  readonly def = input.required<EventCatalogItem>();
  readonly model = input.required<EventModel>();
  readonly audience = input<'GUEST' | 'INTERNAL'>('GUEST');
  readonly canEdit = input(false);
  readonly welcomeOptions = input<{ key: string; label: string }[]>([]);
  readonly instances = input<WhatsAppInstance[]>([]);
  /** Cantidad de destinatarios principales (administrador / dueño) que reciben todos los avisos. */
  readonly ownersCount = input(0);
  /** Avisa al padre que hay cambios sin guardar. */
  readonly edited = output<void>();

  @ViewChild('ta') ta?: ElementRef<HTMLTextAreaElement>;

  readonly open = signal(false);
  readonly preview = signal('');
  readonly unknown = signal<string[]>([]);
  readonly testing = signal(false);
  readonly testResult = signal<TestResult | null>(null);
  readonly previewHtml = computed(() => waToHtml(this.preview() || '—'));
  readonly unknownText = computed(() => this.unknown().map((u) => `{${u}}`).join(', '));
  readonly instanceOptions = computed(() => [
    { label: 'Instancia predeterminada', value: null as string | null },
    ...this.instances().map((i) => ({ label: `${i.name}${i.status === 'CONNECTED' ? '' : ' (no conectada)'}`, value: i.id as string | null })),
  ]);

  testCc = '+51';
  testNumber = '';
  private readonly previewReq = new Subject<void>();
  private sub?: Subscription;

  ngOnInit(): void {
    this.sub = this.previewReq
      .pipe(
        debounceTime(350),
        switchMap(() => this.api.previewEvent(this.def().key, this.model().template, this.model().options)),
      )
      .subscribe({
        next: (r) => {
          this.preview.set(r.data?.text ?? '');
          this.unknown.set(r.data?.unknown ?? []);
        },
        error: () => undefined,
      });
    this.previewReq.next();
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  /** La plantilla usa variables de fidelización (no se envían todavía). */
  usesLoyalty(): boolean {
    return this.model().template.includes('{loyalty_');
  }

  varLabel(v: string): string {
    return VAR_LABEL[v] ?? v;
  }

  /** Destinatarios efectivos: principales + los propios con número escrito. */
  totalRecipients(): number {
    return this.ownersCount() + (this.model().recipients ?? []).filter((r) => r.phone.trim()).length;
  }

  /** Al activar un aviso interno sin destinatarios, se abre para que se agregue el número ahí mismo. */
  toggled(on: boolean): void {
    if (on && this.audience() === 'INTERNAL' && !this.totalRecipients()) {
      this.open.set(true);
      if (!(this.model().recipients ?? []).length) this.addRecipient();
    }
    this.changed();
  }

  changed(refreshPreview = false): void {
    this.edited.emit();
    if (refreshPreview) this.previewReq.next();
  }

  insertVar(v: string): void {
    const token = `{${v}}`;
    const el = this.ta?.nativeElement;
    const m = this.model();
    if (!el) {
      m.template += token;
    } else {
      const start = el.selectionStart ?? m.template.length;
      const end = el.selectionEnd ?? start;
      m.template = m.template.slice(0, start) + token + m.template.slice(end);
      queueMicrotask(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    }
    this.changed(true);
  }

  restore(): void {
    this.model().template = this.def().defaultTemplate;
    this.changed(true);
  }

  addRecipient(): void {
    const m = this.model();
    m.recipients = [...(m.recipients ?? []), { phone: '', label: '' }];
    this.changed();
  }

  removeRecipient(i: number): void {
    const m = this.model();
    m.recipients = (m.recipients ?? []).filter((_, idx) => idx !== i);
    this.changed();
  }

  sendTest(): void {
    if (!this.testNumber.trim()) return;
    this.testing.set(true);
    this.testResult.set(null);
    this.api
      .testEvent({ key: this.def().key, template: this.model().template, options: this.model().options, countryCode: this.testCc, number: this.testNumber })
      .subscribe({
        next: (r) => {
          this.testing.set(false);
          this.testResult.set(r.data ?? null);
        },
        error: (err: HttpErrorResponse) => {
          this.testing.set(false);
          this.testResult.set({ id: '', status: 'FAILED', simulated: false, error: err.error?.error?.message ?? 'No se pudo enviar la prueba.', to: null });
        },
      });
  }
}
