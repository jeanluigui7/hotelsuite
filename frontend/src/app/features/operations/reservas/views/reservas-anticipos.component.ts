import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { CheckboxModule } from 'primeng/checkbox';
import { AuthService } from '../../../../core/auth/auth.service';
import { MessageService } from 'primeng/api';
import { OperationsApiService } from '../../services/operations-api.service';
import { ReservasStore } from '../reservas-store.service';
import { porVerificarPorDefecto, type Anticipo, type Reserva, type ReservasConfigData } from '../reservas.model';
import { PAYMENT_METHOD_OPTIONS } from '../../../../shared/payment-methods';

const PAY_METHODS = PAYMENT_METHOD_OPTIONS;
const uid = () => Math.random().toString(36).slice(2, 10);

@Component({
  selector: 'app-reservas-anticipos',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, ButtonModule, CheckboxModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, TableModule, TagModule],
  templateUrl: './reservas-anticipos.component.html',
  styleUrls: ['../reservas.styles.scss', '../reservas-wizard.component.scss', '../reservas-detalle.component.scss'],
})
export class ReservasAnticiposComponent implements OnInit {
  readonly store = inject(ReservasStore);
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);
  readonly payMethods = PAY_METHODS;

  private readonly realAdvances = signal<Anticipo[]>([]);
  /** Fuente activa: demostración (store) o reales (API). */
  readonly rows = computed<Anticipo[]>(() => (this.store.isDemo() ? this.store.anticipos() : this.realAdvances()));

  constructor() {
    // Recarga los anticipos reales cada vez que la fuente vuelve a REAL.
    effect(() => {
      if (this.store.source() === 'REAL') this.reload();
    });
  }

  ngOnInit(): void {
    if (!this.store.isDemo()) this.reload();
  }

  reload(): void {
    this.ops.advanceList().subscribe({ next: (res) => this.realAdvances.set(res.data ?? []), error: () => this.realAdvances.set([]) });
  }

  regDialog = false;
  regForm = { cliente: '', telefono: '', importe: 0, medio: 'CASH', destino: '', fecha: '', operacion: '', referencia: '', condiciones: '', observacion: '', porVerificar: false };
  // R1-B4 · Políticas (medios por verificar) y permiso de aprobación.
  private readonly auth = inject(AuthService);
  readonly canApprove = this.auth.can('operations', 'approve');
  readonly resvCfg = signal<ReservasConfigData | null>(null);
  onRegMedio(): void { this.regForm.porVerificar = porVerificarPorDefecto(this.resvCfg(), this.regForm.medio); }
  get pvLocked(): boolean { return porVerificarPorDefecto(this.resvCfg(), this.regForm.medio) && !this.canApprove; }

  applyDialog = false;
  applyAnticipo: Anticipo | null = null;
  applyReservaId: string | null = null;
  applyImporte = 0;

  nowLocal(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  verifLabel(a: Anticipo): string | null {
    return a.verificacion === 'POR_VERIFICAR' ? 'POR VERIFICAR' : a.verificacion === 'ANULADO' ? 'ANULADO' : null;
  }
  estadoLabel(e: Anticipo['estado']): string {
    return e === 'POR_APLICAR' ? 'Por aplicar' : e === 'PARCIAL' ? 'Parcialmente aplicado' : 'Aplicado';
  }

  openReg(): void {
    this.regForm = { cliente: '', telefono: '', importe: 0, medio: 'CASH', destino: '', fecha: this.nowLocal(), operacion: '', referencia: '', condiciones: '', observacion: '', porVerificar: porVerificarPorDefecto(this.resvCfg(), 'CASH') };
    if (!this.resvCfg()) this.ops.reservationsConfig().subscribe({ next: (c) => { this.resvCfg.set(c.data ?? null); this.onRegMedio(); }, error: () => undefined });
    this.regDialog = true;
  }
  saveReg(): void {
    if (!this.regForm.cliente.trim() || this.regForm.importe <= 0) {
      this.messages.add({ severity: 'warn', summary: 'Datos incompletos', detail: 'Indica cliente e importe.' });
      return;
    }
    if (this.store.isDemo()) {
      const n = this.store.anticipos().length + 1;
      const a: Anticipo = { id: 'an-' + uid(), codigo: `A-${String(n).padStart(4, '0')}`, cliente: this.regForm.cliente, telefono: this.regForm.telefono, fecha: new Date(this.regForm.fecha).toISOString(), recibido: this.regForm.importe, aplicado: 0, disponible: this.regForm.importe, estado: 'POR_APLICAR', origin: 'DEMO' };
      this.store.addDemoAnticipo(a);
      this.regDialog = false;
      this.messages.add({ severity: 'info', summary: 'Anticipo registrado', detail: 'Guardado en Demostración (no toca caja).' });
      return;
    }
    this.ops
      .advanceCreate({ cliente: this.regForm.cliente, telefono: this.regForm.telefono || undefined, importe: this.regForm.importe, medio: this.regForm.medio, destino: this.regForm.destino || undefined, operacion: this.regForm.operacion || undefined, referencia: this.regForm.referencia || undefined, observacion: this.regForm.observacion || undefined, fecha: new Date(this.regForm.fecha).toISOString(), porVerificar: this.regForm.porVerificar })
      .subscribe({
        next: () => { this.regDialog = false; this.reload(); this.messages.add({ severity: 'success', summary: 'Anticipo registrado', detail: 'Saldo a favor creado. No garantiza habitaciones ni fechas hasta crear y confirmar una reserva.' }); },
        error: (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo registrar.' }),
      });
  }

  openApply(a: Anticipo): void {
    this.applyAnticipo = a;
    this.applyReservaId = null;
    this.applyImporte = 0;
    this.applyDialog = true;
  }
  reservaOpts(): Reserva[] {
    return this.store.reservas().filter((r) => r.estadoReserva !== 'CANCELADA');
  }
  selectedReserva(): Reserva | undefined {
    return this.store.reservas().find((r) => r.id === this.applyReservaId);
  }
  get restanteAnticipo(): number {
    return (this.applyAnticipo?.disponible ?? 0) - (this.applyImporte || 0);
  }
  get saldoResultanteReserva(): number {
    const r = this.selectedReserva();
    return (r?.saldo ?? 0) - (this.applyImporte || 0);
  }
  confirmApply(): void {
    const a = this.applyAnticipo;
    if (!a || !this.applyReservaId) { this.messages.add({ severity: 'warn', summary: 'Falta reserva', detail: 'Elige la reserva de destino.' }); return; }
    if (this.applyImporte <= 0) { this.messages.add({ severity: 'warn', summary: 'Importe inválido', detail: 'Indica cuánto aplicar.' }); return; }
    if (this.applyImporte > a.disponible) { this.messages.add({ severity: 'warn', summary: 'Anticipo insuficiente', detail: `Disponible S/ ${a.disponible.toFixed(2)}.` }); return; }
    if (this.store.isDemo()) {
      this.store.applyDemoAnticipo(a.id, this.applyReservaId, this.applyImporte);
      this.applyDialog = false;
      this.messages.add({ severity: 'info', summary: 'Anticipo aplicado', detail: 'Aplicado a la reserva (no genera un segundo ingreso en caja).' });
      return;
    }
    this.ops.advanceApply(a.id, { reservationId: this.applyReservaId, importe: this.applyImporte }).subscribe({
      next: () => { this.applyDialog = false; this.reload(); this.store.load(); this.messages.add({ severity: 'success', summary: 'Anticipo aplicado', detail: 'Aplicado a la reserva (no genera un segundo ingreso en caja).' }); },
      error: (e: HttpErrorResponse) => this.messages.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo aplicar.' }),
    });
  }
}
