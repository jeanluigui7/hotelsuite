import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { OperationsApiService } from '../services/operations-api.service';
import type { CajaContexto } from './reservas.model';

/**
 * FASE 2 · Bloque A (D1) — aviso de custodia del dinero al registrar un pago de reserva o un anticipo.
 * Indica en qué caja entrará el cobro según el medio elegido:
 *  - caja propia abierta → entra a tu caja;
 *  - caja abierta de otro usuario + EFECTIVO → quedará por confirmar por el responsable de esa caja
 *    (no suma al efectivo esperado hasta que confirme la recepción física);
 *  - caja abierta de otro usuario + virtual → entra a esa caja como verificado (no toca el efectivo);
 *  - sin caja abierta → queda «verificado sin caja» y deberá regularizarse en Conciliaciones.
 * Uso: `<app-caja-aviso [method]="medioSeleccionado" />` (medio = CASH | YAPE | PLIN | TRANSFER | CARD | OTHER).
 */
@Component({
  selector: 'app-caja-aviso',
  standalone: true,
  template: `
    @if (aviso(); as a) {
      <div class="ca" [class]="'ca ' + a.tone" role="note">
        <i class="pi" [class]="'pi ' + a.icon"></i>
        <span>{{ a.text }}</span>
      </div>
    }
  `,
  styles: [
    `
      .ca { display: flex; gap: 0.5rem; align-items: flex-start; padding: 0.45rem 0.65rem; border-radius: 8px; font-size: 0.8rem; line-height: 1.3; margin: 0.35rem 0; border: 1px solid transparent; }
      .ca i { margin-top: 0.1rem; }
      .ca.ok { background: rgba(16, 185, 129, 0.1); border-color: rgba(16, 185, 129, 0.35); color: #059669; }
      .ca.warn { background: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.4); color: #b45309; }
      .ca.info { background: rgba(59, 130, 246, 0.08); border-color: rgba(59, 130, 246, 0.3); color: #2563eb; }
    `,
  ],
})
export class CajaAvisoComponent implements OnInit {
  private readonly ops = inject(OperationsApiService);

  /** Medio de pago seleccionado (CASH = efectivo). Vacío/null = sin aviso. */
  readonly method = input<string | null | undefined>(null);

  readonly ctx = signal<CajaContexto | null>(null);
  readonly loaded = signal(false);

  readonly aviso = computed<{ tone: 'ok' | 'warn' | 'info'; icon: string; text: string } | null>(() => {
    const m = this.method();
    if (!m || !this.loaded()) return null;
    const open = this.ctx()?.open ?? null;
    const cash = m === 'CASH';
    const caja = open ? `Caja ${open.number ?? ''}`.trim() : '';
    if (!open) {
      return { tone: 'warn', icon: 'pi-exclamation-triangle', text: 'No hay caja abierta: el pago quedará verificado sin caja y deberá regularizarse en Reservas › Conciliaciones.' };
    }
    if (open.own) {
      return { tone: 'ok', icon: 'pi-check-circle', text: cash ? `El efectivo ingresará a tu caja (${caja}).` : `El cobro se registrará en tu caja (${caja}); no cambia el efectivo a entregar.` };
    }
    const owner = open.ownerName ?? 'otro usuario';
    if (cash) {
      return { tone: 'warn', icon: 'pi-user', text: `${caja} de ${owner} — el efectivo quedará por confirmar por ${owner} y no sumará a su caja hasta que confirme la recepción física.` };
    }
    return { tone: 'info', icon: 'pi-info-circle', text: `${caja} de ${owner} — el cobro virtual se registrará en esa caja como verificado; no cambia su efectivo.` };
  });

  ngOnInit(): void {
    this.ops.reservationCashContext().subscribe({
      next: (res) => { this.ctx.set(res.data ?? null); this.loaded.set(true); },
      error: () => { this.ctx.set(null); this.loaded.set(false); },
    });
  }
}
