import { Component, EventEmitter, OnInit, Output, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { MessageService } from 'primeng/api';
import { FinanceApiService } from '../services/finance-api.service';
import type { PendingReceiptItem, PendingReceipts } from '../services/finance.models';

/**
 * FASE 2 · «Cobros en efectivo por confirmar»: efectivo de reservas/anticipos registrado por otro usuario
 * mientras esta caja estaba abierta. No afecta el efectivo esperado hasta que el RESPONSABLE de la caja
 * confirma que recibió el dinero (crea el ingreso en su caja) o lo rechaza (queda en la bandeja de
 * Conciliaciones como «verificado sin caja»). Se usa en Finanzas › Cajas y en el panel de caja de Recepción.
 */
@Component({
  selector: 'app-pending-receipts',
  standalone: true,
  imports: [DatePipe, DecimalPipe],
  template: `
    @if (data(); as d) {
      @if (d.items.length) {
        <section class="pr">
          <header>
            <i class="pi pi-exclamation-circle"></i>
            <b>Cobros en efectivo por confirmar ({{ d.items.length }})</b>
            <span class="tot">S/ {{ d.total | number: '1.2-2' }}</span>
            <span class="hint">
              @if (d.canConfirm) { Confirma solo el efectivo que recibiste físicamente; no suma a tu caja hasta confirmarlo. }
              @else { Debe confirmarlos {{ d.session?.ownerName || 'el responsable de la caja' }} desde su sesión (Caja #{{ d.session?.number ?? '—' }}). }
            </span>
          </header>
          <table>
            <thead><tr><th>Hora</th><th>Reserva</th><th>Cliente</th><th class="r">Importe</th><th>Registrado por</th>@if (d.canConfirm) { <th class="c">Acción</th> }</tr></thead>
            <tbody>
              @for (x of d.items; track x.id) {
                <tr>
                  <td>{{ x.fecha | date: 'dd/MM HH:mm' }}</td>
                  <td>{{ x.codigo }}</td>
                  <td>{{ x.cliente }}</td>
                  <td class="r">S/ {{ x.importe | number: '1.2-2' }}</td>
                  <td>{{ x.registradoPor || '—' }}</td>
                  @if (d.canConfirm) {
                    <td class="c nowrap">
                      <button class="b ok" [disabled]="busy()" (click)="confirm(x)">Confirmar</button>
                      <button class="b no" [disabled]="busy()" (click)="reject(x)">Rechazar</button>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </section>
      }
    }
  `,
  styles: [`
    .pr { border: 1px solid rgba(245,158,11,.45); background: rgba(245,158,11,.08); border-radius: 10px; padding: .6rem .8rem; margin: .6rem 0; }
    header { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-bottom: .4rem; }
    header i { color: #f59e0b; }
    .tot { font-weight: 700; color: #b45309; }
    .hint { flex-basis: 100%; font-size: .78rem; opacity: .8; }
    table { width: 100%; border-collapse: collapse; font-size: .82rem; }
    th, td { padding: .3rem .4rem; border-bottom: 1px solid rgba(148,163,184,.25); text-align: left; }
    .r { text-align: right; } .c { text-align: center; } .nowrap { white-space: nowrap; }
    .b { border: 0; border-radius: 6px; padding: .25rem .6rem; cursor: pointer; font-size: .78rem; margin: 0 .15rem; color: #fff; }
    .b.ok { background: #16a34a; } .b.no { background: #dc2626; }
    .b:disabled { opacity: .5; cursor: default; }
  `],
})
export class PendingReceiptsComponent implements OnInit {
  private readonly finance = inject(FinanceApiService);
  private readonly messages = inject(MessageService);

  /** Emits after a confirmation/rejection so the parent reloads its cash figures. */
  @Output() readonly changed = new EventEmitter<void>();

  readonly data = signal<PendingReceipts | null>(null);
  readonly busy = signal(false);

  ngOnInit(): void { this.reload(); }

  reload(): void {
    this.finance.pendingReceipts().subscribe({ next: (r) => this.data.set(r.data ?? null), error: () => this.data.set(null) });
  }

  /** Pending count (for the close-cash warning). */
  count(): number { return this.data()?.items.length ?? 0; }

  confirm(x: PendingReceiptItem): void {
    if (!confirm(`¿Confirmas que recibiste físicamente S/ ${x.importe.toFixed(2)} en efectivo (${x.codigo} · ${x.cliente})?\n\nSe registrará como ingreso de tu caja.`)) return;
    this.busy.set(true);
    this.finance.confirmPendingReceipt(x.source, x.id).subscribe({
      next: () => { this.busy.set(false); this.messages.add({ severity: 'success', summary: 'Efectivo confirmado', detail: `S/ ${x.importe.toFixed(2)} ingresó a tu caja.` }); this.reload(); this.changed.emit(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo confirmar.' }); this.reload(); },
    });
  }

  reject(x: PendingReceiptItem): void {
    const motivo = (prompt(`Rechazar la recepción de S/ ${x.importe.toFixed(2)} (${x.codigo} · ${x.cliente}).\n\nEl pago quedará «verificado sin caja» para regularizarlo desde Conciliaciones.\n\nMotivo (mínimo 5 caracteres):`, '') ?? '').trim();
    if (!motivo) return;
    if (motivo.length < 5) { this.messages.add({ severity: 'warn', summary: 'Motivo', detail: 'Indica el motivo (mínimo 5 caracteres).' }); return; }
    this.busy.set(true);
    this.finance.rejectPendingReceipt(x.source, x.id, motivo).subscribe({
      next: () => { this.busy.set(false); this.messages.add({ severity: 'info', summary: 'Recepción rechazada', detail: 'El pago quedó en Conciliaciones como verificado sin caja.' }); this.reload(); this.changed.emit(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo rechazar.' }); this.reload(); },
    });
  }
}
