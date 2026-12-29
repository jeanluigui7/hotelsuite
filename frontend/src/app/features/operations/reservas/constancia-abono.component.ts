import { Component, ElementRef, ViewChild, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { paymentMethodLabel } from '../../../shared/payment-methods';
import { OperationsApiService } from '../services/operations-api.service';
import { PAGO_ESTADO_META, RESERVA_ESTADO_META, type Reserva, type ReservaPago, type ReservasConfigData } from './reservas.model';
import { pagoCuenta, type DocHotel } from './reservas-documento.component';
import { DOC_SHEET_CSS, LEYENDA_NO_TRIBUTARIO, fechaLima, importe, printDocSheet } from './reservas-doc-sheet';

interface ConstanciaCalc {
  pago: ReservaPago;
  /** N.º correlativo del pago dentro de la reserva (orden cronológico). */
  numero: number;
  referencia: string;
  concepto: string;
  /** El pago cuenta como recibido (verificado y no anulado). */
  cuenta: boolean;
  anulado: boolean;
  porVerificar: boolean;
  total: number | null;
  /** Total pagado a la fecha de este pago (incluye este pago si cuenta). */
  pagadoHasta: number;
  /** Saldo luego de este pago. */
  saldoDespues: number | null;
}

/**
 * FASE 2 · Bloque F · Constancia de abono: una por cada pago recibido de una reserva, en A4 o ticket 80 mm.
 * No es un comprobante tributario (no se emite a SUNAT); la boleta/factura es otro documento.
 *
 * Uso: `<app-constancia-abono [(visible)]="constanciaVisible" [reserva]="r" [pagoId]="constanciaPagoId" />`
 */
@Component({
  selector: 'app-constancia-abono',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, SelectModule],
  styles: [
    DOC_SHEET_CSS,
    `
      .ca-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.9rem; }
      .ca-toolbar .hint { font-size: 0.8rem; color: var(--p-text-muted-color, #94a3b8); }
      .ca-stage { background: #4b5563; padding: 1.5rem; border-radius: 10px; max-height: 68vh; overflow: auto; display: flex; justify-content: center; }
      .ca-empty { padding: 2rem; text-align: center; color: var(--p-text-muted-color, #94a3b8); }
      :host ::ng-deep .ca-fmt { width: 150px; }
    `,
  ],
  template: `
    <p-dialog [visible]="visible()" (visibleChange)="visible.set($event)" [modal]="true" header="Constancia de abono"
      [style]="{ width: '900px', maxWidth: '96vw' }" [dismissableMask]="true">
      @if (calc(); as c) {
        <div class="ca-toolbar">
          <p-select [options]="formatoOpts" optionLabel="label" optionValue="value" [ngModel]="formato()" (ngModelChange)="formato.set($event)" styleClass="ca-fmt" />
          <span class="hint"><i class="pi pi-info-circle"></i> Para PDF, elige «Guardar como PDF» en el diálogo de impresión.</span>
        </div>
        <div class="ca-stage">
          <article #sheet class="doc-sheet" [class.ticket]="formato() === 'TICKET'">
            <header class="doc-top">
              <div class="brand">
                @if (logo()) { <img [src]="logo()" alt="logo" class="logo" /> }
                <div>
                  <h2>{{ hotel().nombre || 'Hospedaje' }}</h2>
                  <p class="muted small">
                    @if (hotel().legalName) { {{ hotel().legalName }} }@if (hotel().ruc) { · RUC {{ hotel().ruc }} }<br />
                    @if (hotel().direccion) { {{ hotel().direccion }}<br /> }
                    @if (hotel().telefono) { Tel. {{ hotel().telefono }} }@if (hotel().email) { · {{ hotel().email }} }
                  </p>
                </div>
              </div>
              <div class="doc-meta">
                <span class="badge">Constancia</span>
                <div class="code">{{ c.referencia }}</div>
                <div class="muted small">Generado {{ fecha(ahora()) }}</div>
              </div>
            </header>

            <h1 class="doc-title">Constancia de abono</h1>

            @if (c.anulado) {
              <div class="void">PAGO ANULADO</div>
              <p class="small muted">Este pago fue anulado@if (c.pago.anuladoAt) { el {{ fecha(c.pago.anuladoAt) }} }@if (c.pago.motivoAnulacion) { · Motivo: {{ c.pago.motivoAnulacion }} }. No se considera recibido.</p>
            } @else if (c.porVerificar) {
              <div class="state pending"><strong>Pago pendiente de verificación.</strong> No se considera recibido hasta que el hospedaje lo verifique.</div>
            }

            <section class="doc-cols">
              <div>
                <h3>Reserva</h3>
                <div class="kv"><span>Código</span><b>{{ reservaCodigo() }}</b></div>
                <div class="kv"><span>Condición</span><span>{{ condicion() }}</span></div>
                <div class="kv"><span>Ingreso</span><span class="nowrap">{{ fecha(reserva()?.entradaAt) }}</span></div>
              </div>
              <div>
                <h3>Responsable</h3>
                <p><b>{{ reserva()?.contacto?.nombre }}</b></p>
                @if (reserva()?.contacto?.documentNumber) {
                  <p class="muted small">{{ reserva()?.contacto?.documentType }} {{ reserva()?.contacto?.documentNumber }}</p>
                }
              </div>
            </section>

            <h3>Detalle del abono</h3>
            <div class="amount">{{ moneda() }} {{ imp(c.pago.importe) }}</div>
            <div class="kv"><span>Concepto</span><b>{{ c.concepto }}</b></div>
            <div class="kv"><span>Fecha y hora</span><span class="nowrap">{{ fecha(c.pago.fecha) }}</span></div>
            <div class="kv"><span>Medio de pago</span><span>{{ medio(c.pago) }}</span></div>
            @if (c.pago.operacion) { <div class="kv"><span>N.º de operación</span><span>{{ c.pago.operacion }}</span></div> }
            @if (c.pago.destino) { <div class="kv"><span>Destino</span><span>{{ c.pago.destino }}</span></div> }
            @if (c.pago.receivedByName && c.pago.estadoFinanciero !== 'POR_CONFIRMAR_CAJA') { <div class="kv"><span>Recibido por</span><span>{{ c.pago.receivedByName }}</span></div> }
            @if (c.pago.cashNumber != null) { <div class="kv"><span>Caja</span><span>N.º {{ c.pago.cashNumber }}</span></div> }

            <h3>Resumen de la reserva</h3>
            <div class="totals">
              <div class="kv"><span>Total de la reserva</span><b>{{ c.total != null ? (moneda() + ' ' + imp(c.total)) : '—' }}</b></div>
              <div class="kv"><span>Total pagado a la fecha{{ c.cuenta ? ' (incluye este abono)' : '' }}</span><b>{{ moneda() }} {{ imp(c.pagadoHasta) }}</b></div>
              <div class="kv grand"><span>Saldo pendiente</span><b>{{ c.saldoDespues != null ? (moneda() + ' ' + imp(c.saldoDespues)) : '—' }}</b></div>
            </div>

            <div class="legend">{{ leyenda }}</div>
            <footer class="doc-foot">
              @if (cfg()?.documentos?.pie) { {{ cfg()?.documentos?.pie }} } @else { Gracias por su preferencia. }
            </footer>
          </article>
        </div>
      } @else {
        <div class="ca-empty">No se encontró el pago seleccionado en la reserva.</div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="visible.set(false)" />
        <p-button label="Imprimir / Guardar PDF" icon="pi pi-print" [disabled]="!calc()" (onClick)="imprimir()" />
      </ng-template>
    </p-dialog>
  `,
})
export class ConstanciaAbonoComponent {
  private readonly auth = inject(AuthService);
  private readonly ops = inject(OperationsApiService);
  private readonly messages = inject(MessageService);

  readonly visible = model(false);
  readonly reserva = input<Reserva | null>(null);
  readonly pagoId = input<string | null>(null);
  /** Opcional: identidad del hotel (por defecto, la sucursal activa). */
  readonly hotelOverride = input<DocHotel | null>(null);

  @ViewChild('sheet') sheet?: ElementRef<HTMLElement>;

  readonly leyenda = LEYENDA_NO_TRIBUTARIO;
  readonly fecha = fechaLima;
  readonly imp = importe;
  readonly cfg = signal<ReservasConfigData | null>(null);
  readonly formato = signal<'A4' | 'TICKET'>('A4');
  readonly ahora = signal(new Date());
  readonly formatoOpts = [
    { label: 'A4', value: 'A4' },
    { label: 'Ticket 80 mm', value: 'TICKET' },
  ];
  private cfgRequested = false;

  constructor() {
    // Al abrir: hora de generación, Políticas (una vez) y formato por defecto de Documentos.
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.ahora.set(new Date());
        const c = this.cfg();
        if (c) { this.formato.set(c.documentos?.formatoDefecto === 'TICKET' ? 'TICKET' : 'A4'); return; }
        if (this.cfgRequested) return;
        this.cfgRequested = true;
        this.ops.reservationsConfig().subscribe({
          next: (res) => {
            const data = res.data ?? null;
            this.cfg.set(data);
            if (data?.documentos?.formatoDefecto === 'TICKET') this.formato.set('TICKET');
          },
          error: () => { this.cfgRequested = false; },
        });
      });
    });
  }

  readonly branch = computed(() => this.auth.activeBranch());
  readonly hotel = computed<DocHotel>(() => {
    const o = this.hotelOverride();
    if (o) return o;
    const b = this.branch();
    return b
      ? { nombre: b.name, logoUrl: b.logoUrl, legalName: b.legalName, ruc: b.taxId, direccion: b.address, telefono: b.landline || b.mobile || b.phone, email: b.email }
      : { nombre: 'Hospedaje' };
  });
  readonly logo = computed<string | null>(() => (this.cfg()?.documentos?.mostrarLogo === false ? null : this.hotel().logoUrl || null));
  readonly reservaCodigo = computed(() => this.reserva()?.codigo ?? '—');
  readonly condicion = computed(() => {
    const r = this.reserva();
    if (!r) return '—';
    const est = RESERVA_ESTADO_META[r.estadoReserva]?.label ?? r.estadoReserva;
    const pago = r.estadoPago === 'DESCONOCIDO' ? '' : PAGO_ESTADO_META[r.estadoPago]?.label ?? '';
    return pago ? `${est} · ${pago}` : est;
  });

  readonly calc = computed<ConstanciaCalc | null>(() => {
    const r = this.reserva();
    const id = this.pagoId();
    if (!r || !id) return null;
    // Orden cronológico estable (empates: orden original).
    const ordered = r.pagos.map((p, i) => ({ p, i })).sort((a, b) => a.p.fecha.localeCompare(b.p.fecha) || a.i - b.i).map((x) => x.p);
    const idx = ordered.findIndex((p) => p.id === id);
    if (idx < 0) return null;
    const pago = ordered[idx];
    const cuenta = pagoCuenta(pago);
    const anulado = !!pago.anuladoAt || pago.estado === 'ANULADO' || pago.estadoFinanciero === 'ANULADO';
    const porVerificar = !anulado && (pago.estado === 'POR_VERIFICAR' || pago.estadoFinanciero === 'POR_VERIFICAR');
    const previosQueCuentan = ordered.slice(0, idx).filter(pagoCuenta);
    const pagadoHasta = Math.round((previosQueCuentan.reduce((a, p) => a + (Number(p.importe) || 0), 0) + (cuenta ? Number(pago.importe) || 0 : 0)) * 100) / 100;
    const total = r.total;
    const concepto =
      pago.tipo === 'ANTICIPO_APLICADO'
        ? 'Aplicación de anticipo / saldo a favor'
        : previosQueCuentan.length === 0
          ? 'Anticipo de reserva'
          : 'Abono adicional';
    return {
      pago,
      numero: idx + 1,
      referencia: `${r.codigo}-A${idx + 1}`,
      concepto,
      cuenta,
      anulado,
      porVerificar,
      total,
      pagadoHasta,
      saldoDespues: total != null ? Math.max(0, Math.round((total - pagadoHasta) * 100) / 100) : null,
    };
  });

  medio(p: ReservaPago): string {
    return p.medioLabel || paymentMethodLabel(p.medio);
  }

  moneda(): string {
    return this.branch()?.currency === 'USD' ? '$' : 'S/';
  }

  imprimir(): void {
    const c = this.calc();
    if (!c) return;
    if (c.anulado) this.messages.add({ severity: 'warn', summary: 'Pago anulado', detail: 'La constancia se imprimirá con el sello de PAGO ANULADO.' });
    printDocSheet(this.sheet?.nativeElement, this.formato(), `Constancia ${c.referencia}`);
  }
}
