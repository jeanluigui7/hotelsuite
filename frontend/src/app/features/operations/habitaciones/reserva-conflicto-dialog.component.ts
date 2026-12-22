import { Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { MessageService } from 'primeng/api';
import { OperationsApiService } from '../services/operations-api.service';
import type { AvailabilityRoom, ConflictOption, ReservationHoldConflict, ReservationNotifyResult } from '../reservas/reservas.model';

type Evento = 'REASIGNADA' | 'SIN_NUMERO' | 'CANCELADA';

/**
 * R1-B3 · Modal obligatorio cuando un alquiler choca con una reserva de la habitación (o con el cupo
 * de una reserva sin número). Las alternativas vienen del servidor según el tipo de compromiso y
 * Políticas › Conflictos: nunca se ignora ni se elimina el abono, ni se libera la habitación sin
 * resolver la reserva. Tras resolver, avisa al cliente por WhatsApp (Evolution o enlace wa.me).
 */
@Component({
  selector: 'app-reserva-conflicto-dialog',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, DialogModule, InputTextModule],
  template: `
    <p-dialog [visible]="!!conflict" (visibleChange)="!$event && close()" [modal]="true" [closable]="!busy()"
      [style]="{ width: '560px', maxWidth: '96vw' }" header="Reserva en conflicto con este alquiler">
      @if (conflict; as c) {
        @if (!done()) {
          <div class="cf-head">
            <span class="pill" [class]="'pill k-' + c.kind">{{ kindTitle(c.kind) }}</span>
            <strong>{{ c.code || 'Reserva' }}</strong>
            @if (c.who) { <span class="muted">· {{ c.who }}</span> }
          </div>
          <p class="cf-text">
            @if (c.scope === 'ROOM') {
              La <strong>Hab. {{ c.roomNumber }}</strong> está reservada del <strong>{{ c.from | date: 'dd/MM HH:mm' }}</strong>
              al <strong>{{ c.to | date: 'dd/MM HH:mm' }}</strong>. Con {{ c.prepMin }} min de preparación, este alquiler debería terminar antes de las
              <strong>{{ c.latestEnd | date: 'dd/MM HH:mm' }}</strong>.
            } @else {
              Esta habitación es la última compatible ({{ c.roomTypeName }}@if (c.requisitos.length) { · {{ c.requisitos.join(', ') }} }) para la reserva
              sin número asignado que entra el <strong>{{ c.from | date: 'dd/MM HH:mm' }}</strong>.
            }
          </p>
          @if (c.kind !== 'TENTATIVA') {
            <p class="cf-money"><i class="pi pi-wallet"></i> Pagado S/ {{ c.paid | number: '1.2-2' }} de S/ {{ c.total | number: '1.2-2' }}.
              @if (c.kind === 'ABONO_INSUFICIENTE') { El abono no se elimina ni se ignora: la reserva debe resolverse antes de ocupar su habitación. }
              @else { Reserva confirmada: su habitación no se puede usar en ese horario. }
            </p>
          }

          <div class="opts">
            @for (o of c.options; track o) {
              <label class="opt" [class.sel]="choice() === o">
                <input type="radio" name="cfopt" [value]="o" [checked]="choice() === o" (change)="pick(o)" />
                <span><strong>{{ optTitle(o) }}</strong><small>{{ optHint(o, c) }}</small></span>
              </label>
            }
          </div>

          @if (choice() === 'REASIGNAR') {
            <div class="sub">
              @if (altLoading()) { <small class="muted"><i class="pi pi-spin pi-spinner"></i> Buscando habitaciones compatibles…</small> }
              @else if (!alternatives().length) { <small class="warn">No hay otra habitación compatible libre en ese horario. Elige otra opción.</small> }
              @else {
                <div class="alts">
                  @for (r of alternatives(); track r.id) {
                    <button type="button" class="alt" [class.sel]="altRoomId === r.id" (click)="altRoomId = r.id">Hab. {{ r.number }}@if (r.floor) { <small>· piso {{ r.floor }}</small> }</button>
                  }
                </div>
              }
            </div>
          }
          @if (choice() === 'CANCELAR') {
            <div class="sub">
              <label class="lbl">Motivo de la cancelación</label>
              <input pInputText class="w-full" [(ngModel)]="motivo" maxlength="300" placeholder="Ej.: habitación requerida para un alquiler; sin confirmación del cliente" />
            </div>
          }
          @if (needsNotify()) {
            <label class="notify">
              <input type="checkbox" [(ngModel)]="notify" [disabled]="!c.hasPhone" />
              @if (c.hasPhone) { Avisar al cliente por WhatsApp (•••{{ c.phoneTail }}) después de aplicar el cambio }
              @else { La reserva no tiene WhatsApp registrado: no se podrá avisar al cliente }
            </label>
          }
        } @else {
          <div class="result">
            <p><i class="pi pi-check-circle ok"></i> {{ doneText() }}</p>
            @if (notifyResult(); as n) {
              @switch (n.estado) {
                @case ('ENVIADO') { <p class="ok"><i class="pi pi-whatsapp"></i> Aviso enviado por WhatsApp.</p> }
                @case ('ENLACE') { <p><i class="pi pi-whatsapp"></i> No hay WhatsApp conectado en el sistema: abre el mensaje armado y envíalo desde tu WhatsApp.</p> }
                @case ('FALLIDO') { <p class="warn"><i class="pi pi-exclamation-triangle"></i> El envío automático falló{{ n.detalle ? ': ' + n.detalle : '' }}. Puedes enviarlo desde tu WhatsApp.</p> }
                @case ('EN_COLA') { <p class="warn"><i class="pi pi-clock"></i> El aviso quedó en cola de reintento{{ n.detalle ? ' (' + n.detalle + ')' : '' }}. Si prefieres, envíalo ahora desde tu WhatsApp.</p> }
                @case ('REGISTRADO') { <p class="ok"><i class="pi pi-whatsapp"></i> WhatsApp abierto con el mensaje (registrado en la bitácora).</p> }
                @case ('SIN_TELEFONO') { <p class="warn">{{ n.detalle }}</p> }
              }
              @if (n.waLink) { <p-button label="Abrir WhatsApp con el mensaje" icon="pi pi-whatsapp" severity="success" [outlined]="true" (onClick)="openLink(n)" /> }
            }
          </div>
        }
      }
      <div class="cf-foot">
        @if (!done()) {
          <p-button label="Volver" [text]="true" [disabled]="busy()" (onClick)="close()" />
          <p-button [label]="applyLabel()" icon="pi pi-check" [loading]="busy()" [disabled]="!canApply()" (onClick)="apply()" />
        } @else {
          <p-button label="Continuar con el check-in" icon="pi pi-arrow-right" (onClick)="finish()" />
        }
      </div>
    </p-dialog>
  `,
  styles: [`
    .cf-head { display: flex; align-items: center; gap: .5rem; margin-bottom: .5rem; flex-wrap: wrap; }
    .pill { font-size: .75rem; padding: .15rem .55rem; border-radius: 999px; font-weight: 600; }
    .k-TENTATIVA { background: #fff4d6; color: #8a5a00; }
    .k-ABONO_INSUFICIENTE { background: #ffe4d6; color: #a1400b; }
    .k-CONFIRMADA { background: #fde2e2; color: #a11b1b; }
    .muted { color: #94a3b8; }
    .cf-text { margin: .25rem 0 .5rem; line-height: 1.45; }
    .cf-money { background: rgba(148, 163, 184, .12); border-radius: 8px; padding: .5rem .7rem; font-size: .9rem; margin: 0 0 .75rem; }
    .opts { display: flex; flex-direction: column; gap: .4rem; }
    .opt { display: flex; gap: .6rem; align-items: flex-start; border: 1px solid rgba(148, 163, 184, .35); border-radius: 8px; padding: .55rem .7rem; cursor: pointer; }
    .opt.sel { border-color: var(--p-primary-color, #3b82f6); background: color-mix(in srgb, var(--p-primary-color, #3b82f6) 7%, transparent); }
    .opt span { display: flex; flex-direction: column; gap: .1rem; }
    .opt small { color: #94a3b8; }
    .sub { margin: .6rem 0 0; }
    .alts { display: flex; flex-wrap: wrap; gap: .4rem; }
    .alt { border: 1px solid rgba(148, 163, 184, .45); background: transparent; color: inherit; border-radius: 8px; padding: .35rem .7rem; cursor: pointer; }
    .alt.sel { border-color: var(--p-primary-color, #3b82f6); font-weight: 600; }
    .lbl { display: block; font-size: .85rem; margin-bottom: .25rem; }
    .w-full { width: 100%; }
    .notify { display: flex; gap: .5rem; align-items: center; margin-top: .8rem; font-size: .9rem; }
    .warn { color: #f59e0b; }
    .ok { color: #22c55e; }
    .result p { margin: .3rem 0 .6rem; }
    .cf-foot { display: flex; justify-content: flex-end; gap: .5rem; margin-top: 1rem; }
  `],
})
export class ReservaConflictoDialogComponent {
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);

  private _conflict: ReservationHoldConflict | null = null;
  @Input() set conflict(v: ReservationHoldConflict | null) {
    this._conflict = v;
    this.reset();
  }
  get conflict(): ReservationHoldConflict | null { return this._conflict; }
  /** Habitación que se intenta alquilar (no se ofrece como alternativa). */
  @Input() rentRoomId: string | null = null;
  /** Se resolvió la reserva: el padre reintenta el check-in. */
  @Output() resolved = new EventEmitter<void>();
  /** Se cerró sin resolver: el padre vuelve a la elección de habitación. */
  @Output() closed = new EventEmitter<void>();

  readonly choice = signal<ConflictOption>('OTRA_HABITACION');
  readonly busy = signal(false);
  readonly done = signal(false);
  readonly doneText = signal('');
  readonly alternatives = signal<AvailabilityRoom[]>([]);
  readonly altLoading = signal(false);
  readonly notifyResult = signal<ReservationNotifyResult | null>(null);
  altRoomId: string | null = null;
  motivo = '';
  notify = true;
  private evento: Evento | null = null;

  private reset(): void {
    const c = this._conflict;
    this.choice.set('OTRA_HABITACION');
    this.busy.set(false);
    this.done.set(false);
    this.doneText.set('');
    this.alternatives.set([]);
    this.notifyResult.set(null);
    this.altRoomId = null;
    this.motivo = '';
    this.evento = null;
    this.notify = !!c && c.avisarWhatsapp && c.hasPhone;
  }

  kindTitle(k: ReservationHoldConflict['kind']): string {
    return k === 'TENTATIVA' ? 'Tentativa (sin abono)' : k === 'ABONO_INSUFICIENTE' ? 'Abono insuficiente' : 'Confirmada';
  }
  optTitle(o: ConflictOption): string {
    return {
      OTRA_HABITACION: 'Mantener la reserva y elegir otra habitación para este alquiler',
      REASIGNAR: 'Reasignar la reserva a otra habitación compatible',
      SIN_NUMERO: 'Dejar la reserva sin número de habitación',
      CANCELAR: 'Cancelar la reserva tentativa',
      GESTIONAR: 'Gestionar su cancelación y el dinero recibido',
    }[o];
  }
  optHint(o: ConflictOption, c: ReservationHoldConflict): string {
    switch (o) {
      case 'OTRA_HABITACION': return 'No se cambia nada en la reserva.';
      case 'REASIGNAR': return `Misma categoría (${c.roomTypeName ?? 'tipo'}) y requisitos, libre en su horario.`;
      case 'SIN_NUMERO': return 'Su cupo del tipo se mantiene; el número se asigna a su llegada.';
      case 'CANCELAR': return 'La tentativa no tiene pagos. Se registra el motivo.';
      case 'GESTIONAR': return 'Abre la reserva en otra pestaña (cancelación, devolución o reprogramación). Al terminar, vuelve a confirmar el check-in.';
    }
  }
  needsNotify(): boolean {
    const o = this.choice();
    return o === 'REASIGNAR' || o === 'SIN_NUMERO' || o === 'CANCELAR';
  }
  applyLabel(): string {
    const o = this.choice();
    return o === 'OTRA_HABITACION' ? 'Elegir otra habitación' : o === 'GESTIONAR' ? 'Abrir la reserva' : 'Aplicar';
  }
  canApply(): boolean {
    const o = this.choice();
    if (o === 'REASIGNAR') return !!this.altRoomId;
    if (o === 'CANCELAR') return this.motivo.trim().length > 0;
    return true;
  }

  pick(o: ConflictOption): void {
    this.choice.set(o);
    if (o === 'REASIGNAR' && !this.alternatives().length && !this.altLoading()) this.loadAlternatives();
  }

  private loadAlternatives(): void {
    const c = this._conflict;
    if (!c) return;
    this.altLoading.set(true);
    this.ops.reservationAvailability({ from: c.from, to: c.to, roomTypeId: c.roomTypeId ?? undefined, excludeUnitId: c.unitId }).subscribe({
      next: (res) => {
        this.altLoading.set(false);
        const reqs = c.requisitos.map((q) => q.trim().toLowerCase());
        const rooms = (res.data?.rooms ?? []).filter((x) => x.available && x.id !== this.rentRoomId && x.id !== c.roomId && reqs.every((q) => (x.attributes ?? []).includes(q)));
        this.alternatives.set(rooms);
      },
      error: () => { this.altLoading.set(false); this.alternatives.set([]); },
    });
  }

  apply(): void {
    const c = this._conflict;
    if (!c) return;
    const o = this.choice();
    if (o === 'OTRA_HABITACION') { this.close(); return; }
    if (o === 'GESTIONAR') {
      window.open(`/operations/reservas/${c.reservationId}`, '_blank', 'noopener');
      this.close();
      return;
    }
    this.busy.set(true);
    const fail = (e: HttpErrorResponse) => {
      this.busy.set(false);
      this.messages.add({ severity: 'error', summary: 'No se pudo resolver la reserva', detail: e.error?.error?.message ?? 'Intenta de nuevo.', life: 8000 });
      if (o === 'REASIGNAR') { this.alternatives.set([]); this.altRoomId = null; this.loadAlternatives(); }
    };
    if (o === 'REASIGNAR' || o === 'SIN_NUMERO') {
      const target = o === 'REASIGNAR' ? this.altRoomId : null;
      const num = this.alternatives().find((x) => x.id === target)?.number;
      this.ops.reservationAssignRoom(c.reservationId, c.unitId, target).subscribe({
        next: () => this.afterChange(o === 'REASIGNAR' ? 'REASIGNADA' : 'SIN_NUMERO', o === 'REASIGNAR' ? `Reserva ${c.code ?? ''} reasignada a la Hab. ${num ?? ''}.` : `Reserva ${c.code ?? ''} sin número: su cupo del tipo se mantiene.`),
        error: fail,
      });
    } else if (o === 'CANCELAR') {
      this.ops.reservationCancel(c.reservationId, { rooms: [c.unitId], motivo: this.motivo.trim() }).subscribe({
        next: () => this.afterChange('CANCELADA', `Reserva tentativa ${c.code ?? ''} cancelada.`),
        error: fail,
      });
    }
  }

  /** El aviso se envía SOLO después de que el cambio quedó registrado. */
  private afterChange(evento: Evento, text: string): void {
    const c = this._conflict!;
    this.evento = evento;
    this.doneText.set(text);
    if (!this.notify || !c.hasPhone) { this.busy.set(false); this.done.set(true); return; }
    this.ops.reservationNotify(c.reservationId, { evento, unitId: c.unitId, modo: 'AUTO' }).subscribe({
      next: (res) => { this.busy.set(false); this.notifyResult.set(res.data ?? null); this.done.set(true); },
      error: (e: HttpErrorResponse) => {
        this.busy.set(false);
        this.done.set(true);
        this.notifyResult.set({ estado: 'FALLIDO', via: null, detalle: e.error?.error?.message ?? 'No se pudo preparar el aviso', texto: '', waLink: null });
      },
    });
  }

  /** Abre wa.me con el mensaje (acción del usuario: no la bloquea el navegador) y lo registra. */
  openLink(n: ReservationNotifyResult): void {
    const c = this._conflict;
    if (!c || !n.waLink || !this.evento) return;
    window.open(n.waLink, '_blank', 'noopener');
    this.ops.reservationNotify(c.reservationId, { evento: this.evento, unitId: c.unitId, modo: 'ENLACE_ABIERTO' }).subscribe({
      next: (res) => this.notifyResult.set(res.data ?? null),
      error: () => this.notifyResult.set({ ...n, estado: 'REGISTRADO', waLink: null }),
    });
  }

  finish(): void {
    this._conflict = null;
    this.resolved.emit();
  }
  close(): void {
    if (this.busy()) return;
    if (this.done()) { this.finish(); return; }
    this._conflict = null;
    this.closed.emit();
  }
}
