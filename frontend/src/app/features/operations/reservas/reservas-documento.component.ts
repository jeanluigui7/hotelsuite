import { Component, ElementRef, ViewChild, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { paymentMethodLabel } from '../../../shared/payment-methods';
import { OperationsApiService } from '../services/operations-api.service';
import { durationMinutesOf, nochesReserva, type Reserva, type ReservaHabitacion, type ReservaPago, type ReservasConfigData } from './reservas.model';
import { DOC_SHEET_CSS, LEYENDA_NO_TRIBUTARIO, fechaLima, importe, printDocSheet } from './reservas-doc-sheet';

/** Normaliza un teléfono a formato internacional para wa.me (solo dígitos; Perú +51 por defecto). */
function normalizeWaPhone(raw: string): string {
  let d = (raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('9')) d = '51' + d; // móvil peruano local → +51
  return d;
}

/** Identidad del hotel para el membrete (del snapshot de un documento definitivo, o de la sucursal). */
export interface DocHotel {
  nombre?: string;
  logoUrl?: string | null;
  legalName?: string | null;
  ruc?: string | null;
  direccion?: string | null;
  telefono?: string | null;
  email?: string | null;
}

/**
 * FASE 2 · Bloque F · variante visual del documento según el estado REAL de la reserva (nunca según
 * el botón que lo abrió): una tentativa jamás debe verse como confirmación.
 */
export type DocVariante = 'TENTATIVA' | 'ABONO_INSUFICIENTE' | 'CON_ANTICIPO' | 'PAGADA' | 'CONFIRMADA' | 'CERRADA';

/** ¿El pago cuenta como recibido? (solo verificados; excluye anulados y por verificar). */
export function pagoCuenta(p: ReservaPago): boolean {
  if (p.anuladoAt) return false;
  if (p.estado === 'ANULADO' || p.estado === 'POR_VERIFICAR') return false;
  if (p.estadoFinanciero === 'ANULADO' || p.estadoFinanciero === 'POR_VERIFICAR') return false;
  return true;
}

@Component({
  selector: 'app-reservas-documento',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, InputTextModule, SelectModule],
  templateUrl: './reservas-documento.component.html',
  styleUrls: ['./reservas-documento.component.scss'],
  // La hoja usa los MISMOS estilos en la vista previa y en el iframe de impresión.
  styles: [DOC_SHEET_CSS],
})
export class ReservasDocumentoComponent {
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly ops = inject(OperationsApiService);

  readonly visible = model(false);
  readonly reserva = input<Reserva | null>(null);
  /**
   * Tipo con el que se abrió (TENTATIVA | CONFIRMACION). Solo informativo: la presentación sale del estado
   * real de la reserva (`variante`), así una reserva no confirmada nunca se imprime como confirmación.
   */
  readonly tipo = input<'TENTATIVA' | 'CONFIRMACION'>('TENTATIVA');
  /** ETAPA 4C · documento definitivo (snapshot congelado): quita el sello "Vista previa". */
  readonly definitivo = input(false);
  /** Identidad del hotel congelada en el snapshot; si no se pasa, se usa la sucursal activa. */
  readonly hotelOverride = input<DocHotel | null>(null);
  readonly docVersion = input<number | null>(null);
  /** Fecha de emisión del documento definitivo (snapshot.emitidoAt). Si falta, se busca en `reserva.documentos`. */
  readonly emitidoAt = input<string | null>(null);
  readonly verReserva = output<string>();

  @ViewChild('sheet') sheet?: ElementRef<HTMLElement>;

  readonly leyenda = LEYENDA_NO_TRIBUTARIO;
  readonly fecha = fechaLima;
  readonly imp = importe;
  readonly medioLabel = (p: ReservaPago): string => p.medioLabel || paymentMethodLabel(p.medio);

  readonly cfg = signal<ReservasConfigData | null>(null);
  readonly formato = signal<'A4' | 'TICKET'>('A4');
  readonly formatoOpts = [
    { label: 'A4', value: 'A4' },
    { label: 'Ticket 80 mm', value: 'TICKET' },
  ];

  enviarDialog = false;
  canal: 'WHATSAPP' | 'CORREO' = 'WHATSAPP';
  mensaje = '';
  readonly canalOpts = [
    { label: 'WhatsApp', value: 'WHATSAPP' },
    { label: 'Correo', value: 'CORREO' },
  ];

  readonly branch = computed(() => this.auth.activeBranch());
  private cfgRequested = false;

  constructor() {
    // Al abrir: carga (una vez) las Políticas de reservas y aplica el formato por defecto de Documentos.
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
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

  /** Membrete: identidad congelada del snapshot (documento definitivo) o la de la sucursal activa. */
  readonly hotel = computed<DocHotel>(() => {
    const o = this.hotelOverride();
    if (o) return o;
    const b = this.branch();
    return b
      ? { nombre: b.name, logoUrl: b.logoUrl, legalName: b.legalName, ruc: b.taxId, direccion: b.address, telefono: b.landline || b.mobile || b.phone, email: b.email }
      : { nombre: 'Hospedaje' };
  });

  /** Logo solo si Políticas › Documentos lo permite (por defecto sí) y existe. */
  readonly logo = computed<string | null>(() => (this.cfg()?.documentos?.mostrarLogo === false ? null : this.hotel().logoUrl || null));

  readonly variante = computed<DocVariante>(() => {
    const r = this.reserva();
    if (!r) return 'TENTATIVA';
    if (r.estadoReserva === 'CANCELADA' || r.estadoReserva === 'VENCIDA' || r.estadoReserva === 'NO_SHOW') return 'CERRADA';
    if (r.estadoPago === 'ABONO_INSUFICIENTE') return 'ABONO_INSUFICIENTE';
    if (r.estadoReserva === 'TENTATIVA') return 'TENTATIVA';
    if (r.estadoPago === 'PAGADO') return 'PAGADA';
    if (r.estadoPago === 'PARCIAL') return 'CON_ANTICIPO';
    if (r.estadoPago === 'SIN_PAGO' && r.estadoReserva === 'CONFIRMADA') return 'CONFIRMADA';
    return r.estadoPago === 'DESCONOCIDO' && this.tipo() === 'TENTATIVA' ? 'TENTATIVA' : 'CONFIRMADA';
  });

  /** ¿La reserva está confirmada? (determina título, tipo registrado al enviar y textos). */
  readonly confirmada = computed(() => ['CON_ANTICIPO', 'PAGADA', 'CONFIRMADA'].includes(this.variante()));

  readonly titulo = computed(() => {
    const r = this.reserva();
    switch (this.variante()) {
      case 'TENTATIVA': return 'Reserva tentativa — pendiente de confirmación';
      case 'ABONO_INSUFICIENTE': return 'Reserva pendiente de confirmación — abono insuficiente';
      case 'CERRADA':
        return r?.estadoReserva === 'NO_SHOW' ? 'Reserva — no se presentó' : r?.estadoReserva === 'VENCIDA' ? 'Reserva vencida' : 'Reserva cancelada';
      default: return 'Confirmación de reserva';
    }
  });

  /** Sello del encabezado (texto + tono). */
  readonly sello = computed<{ label: string; tone: 'ok' | 'warn' | 'danger' | 'info' }>(() => {
    const r = this.reserva();
    switch (this.variante()) {
      case 'TENTATIVA': return { label: 'Tentativa · no confirmada', tone: 'warn' };
      case 'ABONO_INSUFICIENTE': return { label: 'Abono insuficiente', tone: 'warn' };
      case 'CON_ANTICIPO': return { label: `Con anticipo · saldo pendiente ${this.moneda()} ${importe(r?.saldo)}`, tone: 'info' };
      case 'PAGADA': return { label: 'Pagada en su totalidad', tone: 'ok' };
      case 'CERRADA': return { label: r?.estadoReserva === 'NO_SHOW' ? 'No show' : r?.estadoReserva === 'VENCIDA' ? 'Vencida' : 'Cancelada', tone: 'danger' };
      default: return { label: 'Confirmada', tone: 'ok' };
    }
  });

  /** Lo que falta para el adelanto mínimo (abono insuficiente / tentativa). */
  readonly faltaMinimo = computed<number | null>(() => {
    const r = this.reserva();
    if (!r) return null;
    if (r.adelanto) return r.adelanto.faltaMinimo;
    const req = r.condiciones?.adelantoRequerido;
    return req != null ? Math.max(0, Math.round((req - (r.pagado ?? 0)) * 100) / 100) : null;
  });

  /** Emisión: definitivo = fecha congelada del snapshot; vista previa = ahora. */
  readonly emision = computed<{ label: string; at: string | Date }>(() => {
    const open = this.visible(); // se recalcula al reabrir (hora de generación actual)
    if (!this.definitivo()) return { label: 'Generado', at: open ? new Date() : new Date(0) };
    const at = this.emitidoAt()
      ?? this.reserva()?.documentos?.find((d) => d.tipo === this.tipo() && (this.docVersion() == null || d.version === this.docVersion()))?.emitidoAt
      ?? null;
    return at ? { label: 'Emitido', at } : { label: 'Emitido', at: new Date() };
  });

  readonly pagosRecibidos = computed(() => (this.reserva()?.pagos ?? []).filter(pagoCuenta).sort((a, b) => a.fecha.localeCompare(b.fecha)));
  readonly pagosPorVerificar = computed(() => (this.reserva()?.pagos ?? []).filter((p) => !p.anuladoAt && (p.estado === 'POR_VERIFICAR' || p.estadoFinanciero === 'POR_VERIFICAR')));

  /** Duración: horas (modalidad por horas) o noches (pernocte). */
  readonly duracion = computed<string>(() => {
    const r = this.reserva();
    if (!r?.entradaAt || !r.salidaAt) return '—';
    if (r.modalidad === 'HORAS') {
      const m = durationMinutesOf(r.entradaAt, r.salidaAt);
      const h = Math.floor(m / 60);
      const rest = m % 60;
      return `${h} ${h === 1 ? 'hora' : 'horas'}${rest ? ` ${rest} min` : ''}`;
    }
    const fromRooms = Math.max(0, ...r.habitaciones.map((h) => h.noches ?? 0));
    const n = fromRooms || nochesReserva(r.entradaAt, r.salidaAt, this.cfg()?.horarios?.checkoutHora);
    return `${n} ${n === 1 ? 'noche' : 'noches'}`;
  });

  /** Tolerancia de llegada acordada y su origen. */
  readonly tolerancia = computed<{ min: number; origen: string } | null>(() => {
    const r = this.reserva();
    if (!r) return null;
    const c = r.condiciones;
    const min = c?.toleranciaMin ?? r.toleranciaMin ?? r.avisos?.tolerancia?.minutos ?? this.cfg()?.tolerancia?.porDefectoMin ?? null;
    if (min == null) return null;
    const acuerdo = c?.toleranciaOrigen === 'ACUERDO' || (c?.toleranciaOrigen == null && (r.toleranciaMin != null || r.avisos?.tolerancia?.origen === 'RESERVA'));
    return { min, origen: acuerdo ? 'acuerdo particular con el cliente' : 'política general del hospedaje' };
  });

  /** Condiciones CONGELADAS en la reserva (no la política vigente). */
  readonly condiciones = computed<{ label: string; texto: string }[]>(() => {
    const c = this.reserva()?.condiciones;
    if (!c) return [];
    return [
      { label: 'Pago', texto: c.pago || c.plazoPago || '' },
      { label: 'Cancelación', texto: c.cancelacion || '' },
      { label: 'Reprogramación', texto: c.reprogramacion || '' },
      { label: 'No show (no presentación)', texto: c.noShow || '' },
    ].filter((x) => x.texto.trim());
  });

  readonly politicaLabel = computed<string | null>(() => {
    const c = this.reserva()?.condiciones;
    const nombre = c?.politica?.nombre || c?.politicaNombre;
    if (!nombre) return null;
    const v = c?.politica?.version || c?.politicaVersion;
    return v ? `${nombre} (versión ${v})` : nombre;
  });

  huespedesDe(h: ReservaHabitacion): string[] {
    return (h.huespedes ?? [])
      .map((g) => `${g.firstName ?? ''} ${g.lastName ?? ''}`.trim())
      .filter(Boolean);
  }

  moneda(): string {
    const c = this.branch()?.currency;
    return c === 'USD' ? '$' : 'S/';
  }

  close(): void {
    this.visible.set(false);
  }

  /** Descargar PDF = imprimir y elegir "Guardar como PDF" en el diálogo del navegador (sin dependencias). */
  descargarPdf(): void {
    this.messages.add({ severity: 'info', summary: 'Guardar como PDF', detail: 'En el diálogo de impresión, elige "Guardar como PDF" como destino.' });
    this.imprimir();
  }

  /** Imprime vía iframe aislado (A4 o ticket 80 mm) con los mismos estilos de la vista previa. */
  imprimir(): void {
    printDocSheet(this.sheet?.nativeElement, this.formato(), this.reserva()?.codigo ?? 'Documento');
  }

  openEnviar(): void {
    this.mensaje = this.mensajeDefault();
    this.enviarDialog = true;
  }

  /** Mensaje pre-armado con el resumen de la reserva (editable antes de enviar). */
  private mensajeDefault(): string {
    const r = this.reserva();
    if (!r) return '';
    const m = this.moneda();
    const v = this.variante();
    const lines = [
      `Hola ${r.contacto.nombre},`,
      `Le compartimos su ${this.titulo().toLowerCase()} (${r.codigo})${this.hotel().nombre ? ` de ${this.hotel().nombre}` : ''}.`,
      `Ingreso: ${fechaLima(r.entradaAt)} · Salida: ${fechaLima(r.salidaAt)}`,
      `Total: ${m} ${importe(r.total)} · Pagado: ${m} ${importe(r.pagado)} · Saldo: ${m} ${importe(r.saldo)}`,
      (v === 'TENTATIVA' || v === 'ABONO_INSUFICIENTE') && (this.faltaMinimo() ?? 0) > 0
        ? `Para confirmar la reserva falta abonar ${m} ${importe(this.faltaMinimo())}${r.condiciones?.venceTentativaAt ? ` antes del ${fechaLima(r.condiciones.venceTentativaAt)}` : ''}.`
        : '',
      (v === 'TENTATIVA' || v === 'ABONO_INSUFICIENTE') && r.condiciones?.venceTentativaAt ? `Cupo mantenido hasta ${fechaLima(r.condiciones.venceTentativaAt)}.` : '',
      'Adjuntamos el documento en PDF.',
    ].filter(Boolean);
    return lines.join('\n');
  }

  destinatario(): string {
    const r = this.reserva();
    if (!r) return '';
    return this.canal === 'CORREO' ? r.contacto.email ?? '' : r.contacto.telefono ?? '';
  }

  /**
   * ETAPA 5 · envío por enlace (click-to-send): abre el WhatsApp/correo del usuario con el destinatario
   * y el mensaje listos. No es un envío automático: el usuario adjunta el PDF y envía desde su app.
   * Registra la intención en la bitácora (honesto: "enlace abierto", no entrega confirmada).
   */
  enviarAhora(): void {
    const r = this.reserva();
    if (!r) return;
    const to = this.destinatario().trim();
    if (!to) {
      this.messages.add({ severity: 'warn', summary: 'Sin destinatario', detail: this.canal === 'CORREO' ? 'El contacto no tiene correo registrado.' : 'El contacto no tiene teléfono registrado.' });
      return;
    }
    // Bitácora (best-effort; no bloquea el envío si falla). El tipo registrado sigue el estado real.
    const docTipo = this.confirmada() ? 'CONFIRMACION' : 'TENTATIVA';
    this.ops.reservationShare(r.id, { canal: this.canal, to, docTipo }).subscribe({ next: () => undefined, error: () => undefined });
    if (this.canal === 'WHATSAPP') {
      const phone = normalizeWaPhone(to);
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(this.mensaje)}`, '_blank');
    } else {
      const subject = `${this.titulo()} · ${r.codigo}`;
      window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(this.mensaje)}`;
    }
    this.enviarDialog = false;
    this.messages.add({ severity: 'success', summary: `Abriendo ${this.canal === 'CORREO' ? 'correo' : 'WhatsApp'}`, detail: 'Adjunta el PDF descargado y envía desde la app. El intento quedó registrado en la bitácora.' });
  }
}
