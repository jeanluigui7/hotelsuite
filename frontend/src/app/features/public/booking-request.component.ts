import { AfterViewInit, Component, ElementRef, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import type { BookingRate, PublicBooking } from '../web/site-model';
import { PublicApiService, type BookingQuote, type BookingRequestResult } from './public-api.service';
import { WebTrackerService } from './web-tracker.service';

export interface BookingPreset {
  typeId?: string | null; from?: string; to?: string; guests?: number;
  /** FASE 05 · promotion the guest chose on the web (validated by reception). */
  promotionId?: string | null; promotionName?: string;
}

const LIMA = 'America/Lima';
/** YYYY-MM-DD of a moment, in Lima time. */
const limaDay = (d: Date): string => d.toLocaleDateString('en-CA', { timeZone: LIMA });
const addDays = (day: string, n: number): string => {
  const d = new Date(`${day}T12:00:00-05:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return limaDay(d);
};
const errMsg = (e: unknown, fallback: string): string =>
  (e instanceof HttpErrorResponse ? e.error?.error?.message : null) ?? fallback;

/**
 * WEB · FASE 04 — «Solicitar reserva» form of the public page. It quotes against the live PMS
 * (availability and prices) and sends a request that reception confirms; it never takes payments.
 * In the editor preview nothing is quoted or sent.
 */
@Component({
  selector: 'app-booking-request',
  standalone: true,
  imports: [DecimalPipe, FormsModule],
  template: `
    <div class="bk-back" (click)="close()"></div>
    <div class="bk" role="dialog" aria-modal="true" aria-labelledby="bk-title" #box>
      <header class="bk-head">
        <h2 id="bk-title" class="serif">{{ result() ? 'Solicitud enviada' : 'Solicitar reserva' }}</h2>
        <button type="button" class="bk-x" (click)="close()" aria-label="Cerrar"><i class="pi pi-times"></i></button>
      </header>

      @if (result(); as r) {
        <div class="bk-body done">
          <div class="done-ic"><i class="pi pi-check"></i></div>
          <p class="code-lbl">Código de tu solicitud</p>
          <p class="code">{{ r.code }}</p>
          <p>{{ r.message || defaultMessage }}</p>
          @if (r.responseTime) { <p class="muted">{{ r.responseTime }}</p> }
          <div class="sum">
            <div><span>Categoría</span><strong>{{ r.categoryName }} × {{ r.rooms }}</strong></div>
            <div><span>Llegada</span><strong>{{ when(r.entradaAt) }}</strong></div>
            <div><span>Salida</span><strong>{{ when(r.salidaAt) }}</strong></div>
            <div><span>Total estimado</span><strong>{{ currency }} {{ r.total | number: '1.2-2' }}</strong></div>
            @if (r.promotion) { <div><span>Promoción</span><strong>{{ r.promotion }} (por validar)</strong></div> }
          </div>
          <p class="warn-box"><i class="pi pi-info-circle"></i><span>Tu reserva <b>aún no está confirmada</b>. El hotel te contactará para confirmar la disponibilidad@if (r.advancePct) { y coordinar el adelanto del {{ r.advancePct }}% del total}.</span></p>
          <div class="bk-actions">
            @if (waNumber) { <button type="button" class="btn-ghost" (click)="sendWa(r)"><i class="pi pi-whatsapp"></i> Enviar el código por WhatsApp</button> }
            <button type="button" class="btn-primary" (click)="close()">Listo</button>
          </div>
        </div>
      } @else {
        <form class="bk-body" (ngSubmit)="submit()" autocomplete="on" novalidate>
          @if (preview) { <p class="warn-box"><i class="pi pi-eye"></i><span>Vista previa: aquí no se consulta la disponibilidad real ni se envía la solicitud.</span></p> }
          @if (preset.promotionId && preset.promotionName) {
            <p class="promo-box"><i class="pi pi-tag"></i><span>Promoción: <b>{{ preset.promotionName }}</b>. La recepción la valida al confirmar tu reserva; el total mostrado es sin descuento.</span></p>
          }

          @if (booking.allowNights && booking.allowHours) {
            <div class="seg" role="radiogroup" aria-label="Modalidad">
              <button type="button" role="radio" [attr.aria-checked]="modalidad() === 'PERNOCTE'" [class.on]="modalidad() === 'PERNOCTE'" (click)="setModalidad('PERNOCTE')">Por noches</button>
              <button type="button" role="radio" [attr.aria-checked]="modalidad() === 'HORAS'" [class.on]="modalidad() === 'HORAS'" (click)="setModalidad('HORAS')">Por horas</button>
            </div>
          }

          <div class="row">
            <div class="f"><label for="bk-cat">Categoría</label>
              <select id="bk-cat" [ngModel]="typeId()" (ngModelChange)="setType($event)" name="cat">
                @for (c of categoriesForMode(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
              </select>
            </div>
            @if (ratesForType().length > 1) {
              <div class="f"><label for="bk-rate">Tarifa</label>
                <select id="bk-rate" [ngModel]="rateId()" (ngModelChange)="rateId.set($event)" name="rate">
                  @for (r of ratesForType(); track r.id) { <option [value]="r.id">{{ r.label }} · {{ currency }} {{ r.price | number: '1.2-2' }}</option> }
                </select>
              </div>
            }
          </div>

          @if (modalidad() === 'PERNOCTE') {
            <div class="row">
              <div class="f"><label for="bk-from">Llegada <small>desde las {{ booking.checkinTime }}</small></label><input id="bk-from" type="date" name="from" [min]="minDay()" [max]="maxDay()" [ngModel]="from()" (ngModelChange)="setFrom($event)" required /></div>
              <div class="f"><label for="bk-to">Salida <small>hasta las {{ booking.checkoutTime }}</small></label><input id="bk-to" type="date" name="to" [min]="addDays(from(), booking.minNights)" [ngModel]="to()" (ngModelChange)="to.set($event)" required /></div>
            </div>
          } @else {
            <div class="row">
              <div class="f"><label for="bk-day">Fecha</label><input id="bk-day" type="date" name="from" [min]="minDay()" [max]="maxDay()" [ngModel]="from()" (ngModelChange)="from.set($event)" required /></div>
              <div class="f"><label for="bk-time">Hora de llegada</label><input id="bk-time" type="time" name="time" step="900" [ngModel]="time()" (ngModelChange)="time.set($event)" required /></div>
            </div>
          }

          <div class="row three">
            @if (booking.maxRooms > 1) {
              <div class="f"><label for="bk-rooms">Habitaciones</label>
                <select id="bk-rooms" name="rooms" [ngModel]="rooms()" (ngModelChange)="rooms.set(+$event)">@for (n of roomOptions(); track n) { <option [value]="n">{{ n }}</option> }</select>
              </div>
            }
            <div class="f"><label for="bk-ad">Adultos</label><input id="bk-ad" type="number" name="adults" min="1" [max]="maxGuests()" inputmode="numeric" [ngModel]="adults()" (ngModelChange)="adults.set(+$event || 1)" /></div>
            <div class="f"><label for="bk-ch">Niños</label><input id="bk-ch" type="number" name="children" min="0" [max]="maxGuests()" inputmode="numeric" [ngModel]="children()" (ngModelChange)="children.set(+$event || 0)" /></div>
          </div>
          @if (category(); as c) { <p class="muted small">{{ c.name }}: hasta {{ c.capacity }} persona{{ c.capacity === 1 ? '' : 's' }} por habitación.</p> }

          <div class="quote" aria-live="polite">
            @if (preview) {
              <span class="muted">La disponibilidad y el precio se calculan en la web publicada.</span>
            } @else if (quoting()) {
              <span class="muted"><i class="pi pi-spin pi-spinner"></i> Consultando disponibilidad…</span>
            } @else if (quoteError()) {
              <span class="err"><i class="pi pi-exclamation-circle"></i> {{ quoteError() }}</span>
            } @else {
              @if (quote(); as q) {
              @if (q.available) {
                <span class="ok"><i class="pi pi-check-circle"></i> Disponible</span>
                <strong>{{ currency }} {{ q.total | number: '1.2-2' }}</strong>
                <small class="muted">@if (q.nights) { {{ q.nights }} noche{{ q.nights === 1 ? '' : 's' }} × {{ currency }} {{ q.unitPrice | number: '1.2-2' }} } @else { {{ q.rateLabel }} }@if (q.rooms > 1) { × {{ q.rooms }} habitaciones } · total estimado</small>
              } @else {
                <span class="err"><i class="pi pi-times-circle"></i> Sin disponibilidad para esas fechas. Prueba otras fechas u otra categoría.</span>
              }
              }
            }
          </div>

          <fieldset class="contact">
            <legend>Tus datos</legend>
            <div class="row">
              <div class="f"><label for="bk-fn">Nombres *</label><input id="bk-fn" name="given-name" autocomplete="given-name" maxlength="80" [(ngModel)]="firstName" required /></div>
              <div class="f"><label for="bk-ln">Apellidos</label><input id="bk-ln" name="family-name" autocomplete="family-name" maxlength="80" [(ngModel)]="lastName" /></div>
            </div>
            <div class="row">
              <div class="f"><label for="bk-ph">Celular (WhatsApp) *</label><input id="bk-ph" name="tel" type="tel" autocomplete="tel" inputmode="tel" maxlength="30" placeholder="987 654 321" [(ngModel)]="phone" required /></div>
              @if (booking.emailField !== 'HIDDEN') {
                <div class="f"><label for="bk-em">Correo{{ booking.emailField === 'REQUIRED' ? ' *' : '' }}</label><input id="bk-em" name="email" type="email" autocomplete="email" maxlength="160" [(ngModel)]="email" /></div>
              }
            </div>
            @if (booking.documentField !== 'HIDDEN') {
              <div class="row">
                <div class="f"><label for="bk-dt">Documento{{ booking.documentField === 'REQUIRED' ? ' *' : '' }}</label>
                  <select id="bk-dt" name="docType" [(ngModel)]="docType"><option value="DNI">DNI</option><option value="CE">Carné de extranjería</option><option value="PASAPORTE">Pasaporte</option><option value="RUC">RUC</option></select>
                </div>
                <div class="f"><label for="bk-dn">Número</label><input id="bk-dn" name="docNumber" maxlength="20" [attr.inputmode]="docType === 'DNI' || docType === 'RUC' ? 'numeric' : 'text'" [(ngModel)]="docNumber" /></div>
              </div>
            }
            @if (booking.allowParking) {
              <label class="chk"><input type="checkbox" name="parking" [(ngModel)]="parking" /> Necesito cochera</label>
            }
            <div class="f"><label for="bk-note">Comentarios (opcional)</label><textarea id="bk-note" name="note" rows="2" maxlength="500" placeholder="Hora aproximada de llegada, pedidos especiales…" [(ngModel)]="note"></textarea></div>
            <!-- Honeypot: invisible for people, bots fill it. -->
            <div class="hp" aria-hidden="true"><label for="bk-web">Sitio web</label><input id="bk-web" name="website" tabindex="-1" autocomplete="off" [(ngModel)]="website" /></div>
          </fieldset>

          @if (booking.terms.length) {
            <details class="terms">
              <summary>Ver condiciones de la reserva</summary>
              @for (t of booking.terms; track t.title) { <p><strong>{{ t.title }}.</strong> {{ t.text }}</p> }
            </details>
          }
          <p class="muted small">Tu solicitud <b>no garantiza la habitación</b> hasta que el hotel la confirme@if (booking.advancePct) {; para confirmarla se pide un adelanto del {{ booking.advancePct }}% del total}. No se realizan pagos en esta página.</p>
          @if (privacyUrl) {
            <p class="muted small">Usaremos tus datos solo para atender esta solicitud. <a class="lnk-priv" [href]="privacyUrl" target="_blank" rel="noopener">Política de privacidad</a></p>
          }
          @if (booking.requireTerms) {
            <label class="chk"><input type="checkbox" name="accept" [(ngModel)]="accept" /> Acepto las condiciones de la reserva@if (privacyUrl) { y la política de privacidad}</label>
          }

          @if (sendError()) { <p class="err-box" role="alert"><i class="pi pi-exclamation-circle"></i> {{ sendError() }}</p> }

          <div class="bk-actions">
            <button type="button" class="btn-ghost" (click)="close()">Cancelar</button>
            <button type="submit" class="btn-primary" [disabled]="sending() || preview">
              @if (sending()) { <i class="pi pi-spin pi-spinner"></i> Enviando… } @else { Enviar solicitud }
            </button>
          </div>
        </form>
      }
    </div>
  `,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 120; display: flex; align-items: center; justify-content: center; font-family: var(--fb, inherit); }
    .bk-back { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); }
    .bk { position: relative; width: min(620px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--sf, #15151f); color: var(--tx, #e6e6ec); border: 1px solid var(--bd2, #2a2a3a); border-radius: var(--r-lg, 18px); box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
    .bk-head { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; padding: 1rem 1.25rem; background: var(--sf, #15151f); border-bottom: 1px solid var(--bd, #20202c); }
    .bk-head h2 { margin: 0; font-size: 1.35rem; font-family: var(--fh, inherit); }
    .bk-x { background: none; border: 0; color: var(--muted, #9aa0ad); font-size: 1.1rem; cursor: pointer; width: 40px; height: 40px; border-radius: 50%; }
    .bk-x:hover { background: var(--chip-bg, rgba(255,255,255,0.06)); color: var(--tx, #fff); }
    .promo-box { margin: 0; display: flex; gap: 0.5rem; align-items: flex-start; padding: 0.65rem 0.8rem; border-radius: 10px; font-size: 0.88rem; line-height: 1.45; border: 1px solid var(--pr, #0f766e); background: color-mix(in srgb, var(--pr, #0f766e) 10%, transparent); }
    .promo-box i { color: var(--pr, #0f766e); margin-top: 0.15rem; }
    .bk-body { padding: 1.1rem 1.25rem 1.25rem; display: flex; flex-direction: column; gap: 0.85rem; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
    .row.three { grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); }
    .f { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
    .f label { font-size: 0.78rem; font-weight: 600; color: var(--soft, #cfd2da); letter-spacing: 0.02em; }
    .f label small { font-weight: 400; color: var(--muted, #9aa0ad); }
    input, select, textarea { width: 100%; background: var(--input-bg, #0e0e16); color: var(--tx, #e6e6ec); border: 1px solid var(--bd2, #2a2a3a); border-radius: 10px; padding: 0.65rem 0.75rem; font: inherit; font-size: 16px; }
    input:focus, select:focus, textarea:focus { outline: 2px solid var(--pr, #ec4899); outline-offset: 0; border-color: transparent; }
    textarea { resize: vertical; }
    .seg { display: inline-flex; border: 1px solid var(--bd2, #2a2a3a); border-radius: var(--br, 999px); overflow: hidden; align-self: flex-start; }
    .seg button { background: none; border: 0; color: var(--muted, #9aa0ad); padding: 0.5rem 1rem; font: inherit; font-weight: 600; cursor: pointer; }
    .seg button.on { background: var(--pr, #ec4899); color: var(--btn-tx, #fff); }
    .quote { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 0.75rem; padding: 0.8rem 0.9rem; border-radius: 12px; background: var(--chip-bg, rgba(255,255,255,0.04)); border: 1px solid var(--bd, #20202c); min-height: 3rem; font-variant-numeric: tabular-nums; }
    .quote strong { font-size: 1.25rem; font-family: var(--fh, inherit); }
    .ok { color: #22c55e; font-weight: 600; }
    .err { color: #f87171; }
    .muted { color: var(--muted, #9aa0ad); }
    .small { font-size: 0.8rem; margin: 0; }
    fieldset.contact { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.75rem; }
    legend { font-weight: 700; font-size: 0.95rem; margin-bottom: 0.3rem; padding: 0; }
    .chk { display: flex; gap: 0.55rem; align-items: center; font-size: 0.9rem; cursor: pointer; }
    .chk input { width: 18px; height: 18px; accent-color: var(--pr, #ec4899); }
    .hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
    .terms { font-size: 0.82rem; border: 1px solid var(--bd, #20202c); border-radius: 10px; padding: 0.55rem 0.8rem; }
    .terms summary { cursor: pointer; font-weight: 600; }
    .terms p { margin: 0.5rem 0 0; color: var(--soft, #cfd2da); white-space: pre-line; }
    .warn-box, .err-box { display: flex; gap: 0.5rem; align-items: flex-start; margin: 0; padding: 0.65rem 0.8rem; border-radius: 10px; font-size: 0.86rem; line-height: 1.4; }
    .warn-box { background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35); }
    .err-box { background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; }
    .bk-actions { display: flex; justify-content: flex-end; gap: 0.6rem; flex-wrap: wrap; margin-top: 0.25rem; }
    .btn-primary, .btn-ghost { border-radius: var(--br, 999px); padding: 0.75rem 1.3rem; font: inherit; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.45rem; }
    .btn-primary { background: var(--btn, #ec4899); color: var(--btn-tx, #fff); border: 0; }
    .btn-primary:hover:not(:disabled) { background: var(--btn-hover, #db2777); }
    .btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-ghost { background: transparent; color: var(--tx, #e6e6ec); border: 1px solid var(--bd2, #2a2a3a); }
    .btn-primary:focus-visible, .btn-ghost:focus-visible, .seg button:focus-visible, .bk-x:focus-visible { outline: 2px solid var(--pr, #ec4899); outline-offset: 2px; }
    .done { text-align: center; align-items: center; }
    .done p { margin: 0; }
    .done-ic { width: 56px; height: 56px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(34, 197, 94, 0.15); color: #22c55e; font-size: 1.5rem; }
    .code-lbl { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted, #9aa0ad); }
    .code { font-size: 2rem; font-weight: 800; letter-spacing: 0.04em; font-family: var(--fh, inherit); color: var(--pr, #ec4899); }
    .sum { width: 100%; display: flex; flex-direction: column; gap: 0.35rem; text-align: left; border: 1px solid var(--bd, #20202c); border-radius: 12px; padding: 0.75rem 0.9rem; font-variant-numeric: tabular-nums; }
    .sum div { display: flex; justify-content: space-between; gap: 1rem; font-size: 0.9rem; }
    .sum span { color: var(--muted, #9aa0ad); }
    .done .warn-box { text-align: left; }
    .done .bk-actions { justify-content: center; }
    @media (max-width: 600px) {
      :host { align-items: stretch; }
      .bk { width: 100vw; max-height: 100vh; height: 100%; border-radius: 0; border: 0; }
      .row { grid-template-columns: 1fr; }
      .bk-actions { flex-direction: column-reverse; }
      .bk-actions button { width: 100%; justify-content: center; }
    }
    .lnk-priv { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `],
})
export class BookingRequestComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly api = inject(PublicApiService);
  private readonly tracker = inject(WebTrackerService);

  @Input({ required: true }) branchId = '';
  @Input({ required: true }) booking!: PublicBooking;
  @Input() currency = 'S/';
  @Input() preset: BookingPreset = {};
  @Input() preview = false;
  @Input() waNumber: string | null = null;
  @Input() brand = '';
  /** FASE 07 · privacy policy page of the hotel (null = not published). */
  @Input() privacyUrl: string | null = null;
  @Output() readonly closed = new EventEmitter<void>();
  @ViewChild('box') box?: ElementRef<HTMLElement>;

  readonly defaultMessage = 'Recibimos tu solicitud. Te contactaremos por WhatsApp para confirmar la disponibilidad y coordinar el adelanto.';
  readonly addDays = addDays;

  readonly modalidad = signal<'PERNOCTE' | 'HORAS'>('PERNOCTE');
  readonly typeId = signal('');
  readonly rateId = signal('');
  readonly from = signal('');
  readonly to = signal('');
  readonly time = signal('');
  readonly rooms = signal(1);
  readonly adults = signal(2);
  readonly children = signal(0);

  readonly quote = signal<BookingQuote | null>(null);
  readonly quoting = signal(false);
  readonly quoteError = signal('');
  readonly sending = signal(false);
  readonly sendError = signal('');
  readonly result = signal<BookingRequestResult | null>(null);

  firstName = '';
  lastName = '';
  phone = '';
  email = '';
  docType = 'DNI';
  docNumber = '';
  parking = false;
  note = '';
  accept = false;
  website = '';
  private openedAt = Date.now();
  private quoteTimer: ReturnType<typeof setTimeout> | null = null;
  private quoteSeq = 0;
  private lastFocus: HTMLElement | null = null;

  private readonly kind = computed<'NIGHT' | 'HOURS'>(() => (this.modalidad() === 'PERNOCTE' ? 'NIGHT' : 'HOURS'));
  readonly categoriesForMode = computed(() => this.booking.categories.filter((c) => c.rates.some((r) => r.kind === this.kind())));
  readonly category = computed(() => this.booking.categories.find((c) => c.id === this.typeId()) ?? null);
  readonly ratesForType = computed<BookingRate[]>(() => (this.category()?.rates ?? []).filter((r) => r.kind === this.kind()));
  readonly roomOptions = computed(() => Array.from({ length: this.booking.maxRooms }, (_, i) => i + 1));
  readonly maxGuests = computed(() => Math.max(1, (this.category()?.capacity ?? 10) * this.rooms()));
  readonly minDay = computed(() => limaDay(new Date(Date.now() + this.booking.minAdvanceHours * 3_600_000)));
  readonly maxDay = computed(() => limaDay(new Date(Date.now() + this.booking.maxAdvanceDays * 86_400_000)));

  constructor() {
    // Re-quote (debounced) whenever the stay changes.
    effect(() => {
      const q = {
        typeId: this.typeId(), rateId: this.rateId(), modalidad: this.modalidad(), from: this.from(),
        to: this.modalidad() === 'PERNOCTE' ? this.to() : undefined, time: this.modalidad() === 'HORAS' ? this.time() : undefined, rooms: this.rooms(),
      };
      if (this.preview) return;
      if (this.quoteTimer) clearTimeout(this.quoteTimer);
      const complete = q.typeId && q.rateId && q.from && (q.modalidad === 'PERNOCTE' ? !!q.to : !!q.time);
      if (!complete) { this.quote.set(null); this.quoteError.set(''); return; }
      const local = this.localIssue(q.from, q.to, q.time);
      if (local) { ++this.quoteSeq; this.quote.set(null); this.quoting.set(false); this.quoteError.set(local); return; }
      const seq = ++this.quoteSeq;
      this.quoteTimer = setTimeout(() => {
        this.quoting.set(true);
        this.api.bookingQuote(this.branchId, q).subscribe({
          next: (r) => {
            if (seq !== this.quoteSeq) return;
            this.quote.set(r.data); this.quoteError.set(''); this.quoting.set(false);
            this.tracker.track(this.branchId, 'QUOTE', { roomTypeId: q.typeId, promotionId: this.preset.promotionId ?? null }, q.typeId);
          },
          error: (e) => { if (seq !== this.quoteSeq) return; this.quote.set(null); this.quoteError.set(errMsg(e, 'No se pudo consultar la disponibilidad.')); this.quoting.set(false); },
        });
      }, 400);
    }, { allowSignalWrites: true });
  }

  ngOnInit(): void {
    const b = this.booking;
    this.modalidad.set(b.allowNights && b.categories.some((c) => c.rates.some((r) => r.kind === 'NIGHT')) ? 'PERNOCTE' : 'HORAS');
    const preset = this.preset.typeId && this.categoriesForMode().some((c) => c.id === this.preset.typeId) ? this.preset.typeId : null;
    this.setType(preset ?? this.categoriesForMode()[0]?.id ?? '');
    const min = this.minDay();
    const from = this.preset.from && this.preset.from >= min ? this.preset.from : min;
    this.from.set(from);
    const minTo = addDays(from, b.minNights);
    this.to.set(this.preset.to && this.preset.to >= minTo ? this.preset.to : minTo);
    this.time.set(`${this.nextHour().toLocaleTimeString('en-GB', { timeZone: LIMA, hour: '2-digit', hour12: false })}:00`);
    if (this.modalidad() === 'HORAS') this.alignHoursDay();
    if (this.preset.guests) this.adults.set(Math.max(1, Math.min(this.preset.guests, this.maxGuests())));
    this.lastFocus = document.activeElement as HTMLElement | null;
    this.openedAt = Date.now();
    document.body.style.overflow = 'hidden';
    if (!this.preview) this.tracker.track(this.branchId, 'BOOKING_OPEN', { roomTypeId: this.typeId() || null, promotionId: this.preset.promotionId ?? null });
  }

  ngAfterViewInit(): void {
    setTimeout(() => this.box?.nativeElement.querySelector<HTMLElement>('select, input')?.focus(), 0);
  }

  ngOnDestroy(): void {
    document.body.style.overflow = '';
    if (this.quoteTimer) clearTimeout(this.quoteTimer);
    this.lastFocus?.focus?.();
  }

  @HostListener('document:keydown.escape')
  close(): void {
    this.closed.emit();
  }

  setModalidad(m: 'PERNOCTE' | 'HORAS'): void {
    this.modalidad.set(m);
    const keep = this.categoriesForMode().some((c) => c.id === this.typeId());
    this.setType(keep ? this.typeId() : this.categoriesForMode()[0]?.id ?? '');
    if (m === 'HORAS') this.alignHoursDay();
  }

  /** First whole hour that respects the minimum advance (+1 h of margin). */
  private nextHour(): Date {
    return new Date(Math.ceil((Date.now() + (this.booking.minAdvanceHours + 1) * 3_600_000) / 3_600_000) * 3_600_000);
  }

  /** By the hour: if the default time already belongs to the next day (late at night), move the date too. */
  private alignHoursDay(): void {
    const next = this.nextHour();
    const nextTime = `${next.toLocaleTimeString('en-GB', { timeZone: LIMA, hour: '2-digit', hour12: false })}:00`;
    if (this.from() && this.from() <= limaDay(next) && this.localIssue(this.from(), undefined, this.time())) {
      this.from.set(limaDay(next));
      this.time.set(nextTime);
    }
  }

  /** Problems we can tell without asking the server (avoids requests that can only fail). */
  private localIssue(from: string, to: string | undefined, time: string | undefined): string | null {
    const b = this.booking;
    if (this.modalidad() === 'PERNOCTE') {
      if (from < this.minDay()) return 'Elige una fecha de llegada desde hoy.';
      if (to && to <= from) return 'La salida debe ser posterior a la llegada.';
      return null;
    }
    const at = new Date(`${from}T${time}:00-05:00`).getTime();
    if (Number.isNaN(at)) return null;
    if (at < Date.now() + b.minAdvanceHours * 3_600_000) {
      return b.minAdvanceHours
        ? `Elige una hora de llegada con al menos ${b.minAdvanceHours} hora(s) de anticipación.`
        : 'La hora de llegada ya pasó.';
    }
    return null;
  }
  setType(id: string): void {
    this.typeId.set(id);
    const rates = this.ratesForType();
    if (!rates.some((r) => r.id === this.rateId())) this.rateId.set(rates[0]?.id ?? '');
  }
  setFrom(day: string): void {
    this.from.set(day);
    const minTo = addDays(day, this.booking.minNights);
    if (!this.to() || this.to() < minTo) this.to.set(minTo);
  }

  private clientCheck(): string | null {
    if (!this.typeId() || !this.rateId()) return 'Elige la categoría.';
    if (!this.from()) return 'Indica la fecha de llegada.';
    const nights = this.modalidad() === 'PERNOCTE';
    const dateIssue = this.localIssue(this.from(), nights ? this.to() : undefined, nights ? undefined : this.time());
    if (dateIssue) return dateIssue;
    if (this.firstName.trim().length < 2) return 'Escribe tu nombre.';
    if (this.phone.replace(/\D/g, '').length < 6) return 'Escribe tu celular.';
    if (this.booking.emailField === 'REQUIRED' && !this.email.trim()) return 'Escribe tu correo electrónico.';
    if (this.booking.documentField === 'REQUIRED' && !this.docNumber.trim()) return 'Indica tu número de documento.';
    if (this.adults() < this.rooms()) return 'Cada habitación necesita al menos un adulto.';
    if (this.adults() + this.children() > this.maxGuests()) return `Máximo ${this.maxGuests()} persona(s) para ${this.rooms()} habitación(es).`;
    if (this.booking.requireTerms && !this.accept) return 'Debes aceptar las condiciones de la reserva.';
    if (this.quote() && !this.quote()!.available) return 'No hay disponibilidad para esas fechas. Cambia las fechas o la categoría.';
    return null;
  }

  submit(): void {
    if (this.preview || this.sending()) return;
    const problem = this.clientCheck();
    if (problem) { this.sendError.set(problem); return; }
    this.sendError.set('');
    this.sending.set(true);
    const nights = this.modalidad() === 'PERNOCTE';
    this.api.bookingRequest(this.branchId, {
      typeId: this.typeId(), rateId: this.rateId(), modalidad: this.modalidad(), from: this.from(),
      to: nights ? this.to() : undefined, time: nights ? undefined : this.time(), rooms: this.rooms(),
      adults: this.adults(), children: this.children(),
      contact: {
        firstName: this.firstName.trim(), lastName: this.lastName.trim(), phone: this.phone.trim(), email: this.email.trim(),
        documentType: this.booking.documentField === 'HIDDEN' || !this.docNumber.trim() ? null : this.docType, documentNumber: this.docNumber.trim(),
      },
      parking: { required: this.parking, vehicles: this.parking ? 1 : 0 },
      promotionId: this.preset.promotionId || null,
      tracking: this.tracker.attribution(),
      note: this.note.trim(), acceptTerms: this.accept, website: this.website, elapsedMs: Date.now() - this.openedAt,
    }).subscribe({
      next: (r) => { this.sending.set(false); this.result.set(r.data); this.box?.nativeElement.scrollTo({ top: 0 }); },
      error: (e) => { this.sending.set(false); this.sendError.set(errMsg(e, 'No se pudo enviar la solicitud. Inténtalo nuevamente o escríbenos por WhatsApp.')); },
    });
  }

  /** «vie. 10 ene., 2:00 p. m.» in Lima time. */
  when(iso: string): string {
    return new Date(iso).toLocaleString('es-PE', { timeZone: LIMA, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  sendWa(r: BookingRequestResult): void {
    if (!this.waNumber) return;
    this.tracker.track(this.branchId, 'WHATSAPP_CLICK');
    const text = `Hola, envié la solicitud de reserva ${r.code} (${r.categoryName}) en ${this.brand || r.hotel}. Quedo atento(a) a la confirmación.`;
    window.open(`https://wa.me/${this.waNumber}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }
}
