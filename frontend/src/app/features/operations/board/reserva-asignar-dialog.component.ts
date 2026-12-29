import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { OperationsApiService } from '../services/operations-api.service';
import type { AvailabilityRoom, Reserva, ReservaHabitacion } from '../reservas/reservas.model';

/**
 * Fase 2 · "Cambiar habitación" of a reservation unit from the room board (⋯ menu).
 * Same rules as the reservation detail (R1-B2): availability over the whole reservation window
 * (with preparation time and the quota of reservations without number), excluding the unit itself,
 * and only rooms that meet the unit's required attributes. The server validates again.
 */
@Component({
  selector: 'app-reserva-asignar-dialog',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, SelectModule],
  template: `
    <p-dialog [(visible)]="visible" [modal]="true" [style]="{ width: '560px', maxWidth: '95vw' }"
              [header]="(unit()?.roomNumber ? 'Cambiar habitación' : 'Asignar habitación') + ' · ' + (reserva()?.codigo ?? '')">
      @if (unit(); as h) {
        <p class="muted small">
          {{ h.roomTypeName || 'Tipo' }}@if (h.roomNumber) { · actual: Hab. {{ h.roomNumber }} }@if (h.requisitos.length) { · obligatorio: {{ h.requisitos.join(', ') }} }
          · se valida la disponibilidad en todo el horario de la reserva (con el tiempo de preparación) y el cupo de otras reservas sin número.
        </p>
        @if (loading()) {
          <p class="muted small"><i class="pi pi-spin pi-spinner"></i> Consultando disponibilidad…</p>
        } @else {
          <div class="fld">
            <label for="ra-room">Habitación libre</label>
            <p-select inputId="ra-room" [options]="free()" optionLabel="number" optionValue="id" [(ngModel)]="roomId" placeholder="Selecciona" styleClass="w-full" [filter]="true" filterBy="number" appendTo="body">
              <ng-template let-rm pTemplate="item">Hab. {{ rm.number }}@if (rm.floor) { · piso {{ rm.floor }} }</ng-template>
            </p-select>
            @if (free().length === 0) { <span class="warn small"><i class="pi pi-exclamation-triangle"></i> No hay habitaciones libres compatibles en el horario.</span> }
          </div>
          @if (busy().length) {
            <div class="muted small busy">
              @for (b of busy(); track b.id) { <div>Hab. {{ b.number }}: {{ b.reason }}</div> }
            </div>
          }
        }
      }
      <ng-template pTemplate="footer">
        @if (unit()?.roomId) { <p-button label="Quitar número" severity="secondary" [text]="true" [disabled]="saving()" (onClick)="save(null)" /> }
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="visible = false" />
        <p-button label="Asignar" icon="pi pi-check" [disabled]="!roomId || saving()" [loading]="saving()" (onClick)="save(roomId)" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .fld { display: flex; flex-direction: column; gap: 0.35rem; }
      .fld label { font-size: 0.85rem; font-weight: 600; }
      :host ::ng-deep .w-full { width: 100%; }
      .muted { color: var(--p-text-muted-color, #64748b); }
      .small { font-size: 0.82rem; }
      .warn { color: #b45309; display: inline-flex; align-items: center; gap: 0.35rem; }
      .busy { margin-top: 0.5rem; max-height: 180px; overflow-y: auto; }
    `,
  ],
})
export class ReservaAsignarDialogComponent {
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);

  readonly done = output<void>();

  visible = false;
  readonly reserva = signal<Reserva | null>(null);
  readonly unit = signal<ReservaHabitacion | null>(null);
  readonly free = signal<AvailabilityRoom[]>([]);
  readonly busy = signal<AvailabilityRoom[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  roomId: string | null = null;

  /** Opens the dialog for one unit of the reservation (must be RESERVADA/ASIGNADA). */
  open(r: Reserva, unit: ReservaHabitacion): void {
    this.reserva.set(r);
    this.unit.set(unit);
    this.roomId = unit.roomId ?? null;
    this.free.set([]);
    this.busy.set([]);
    this.visible = true;
    this.loading.set(true);
    this.ops.reservationAvailability({ from: r.entradaAt, to: r.salidaAt, roomTypeId: unit.roomTypeId ?? undefined, excludeUnitId: unit.uid }).subscribe({
      next: (res) => {
        this.loading.set(false);
        const reqs = unit.requisitos.map((q) => q.trim().toLowerCase());
        const fits = (x: AvailabilityRoom): boolean => reqs.every((q) => (x.attributes ?? []).includes(q));
        const rooms = res.data?.rooms ?? [];
        this.free.set(rooms.filter((x) => x.available && fits(x)));
        this.busy.set(rooms.filter((x) => !x.available || !fits(x)).map((x) => (x.available ? { ...x, available: false, reason: 'No cumple los requisitos obligatorios' } : x)));
      },
      error: (e: HttpErrorResponse) => {
        this.loading.set(false);
        this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo consultar la disponibilidad.' });
      },
    });
  }

  save(roomId: string | null): void {
    const r = this.reserva();
    const h = this.unit();
    if (!r || !h) return;
    if (roomId && roomId === h.roomId) { this.visible = false; return; }
    this.saving.set(true);
    this.ops.reservationAssignRoom(r.id, h.uid, roomId).subscribe({
      next: () => {
        this.saving.set(false);
        this.visible = false;
        const num = this.free().find((x) => x.id === roomId)?.number;
        this.messages.add({
          severity: 'success',
          summary: roomId ? 'Habitación asignada' : 'Número retirado',
          detail: roomId ? `Hab. ${num ?? ''} asignada a la reserva ${r.codigo}.` : 'La habitación queda por asignar; su cupo del tipo sigue protegido.',
        });
        this.done.emit();
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.messages.add({ severity: 'error', summary: 'No se asignó', detail: e.error?.error?.message ?? 'No se pudo asignar la habitación.', life: 9000 });
      },
    });
  }
}
