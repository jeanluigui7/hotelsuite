import { Component, OnInit, inject, signal } from '@angular/core';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { InputNumberModule } from 'primeng/inputnumber';
import { SelectModule } from 'primeng/select';
import { MultiSelectModule } from 'primeng/multiselect';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { TagModule } from 'primeng/tag';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type { ReservasConfigData } from '../../operations/reservas/reservas.model';
import { PAYMENT_METHOD_OPTIONS } from '../../../shared/payment-methods';

type Section =
  | 'adelantos' | 'tentativas' | 'tolerancia' | 'textos' | 'ingreso' | 'variasNoches' | 'reparto' | 'conflictos' | 'verificacion' | 'cancelacion' | 'devoluciones' | 'contacto' | 'notificaciones' | 'permisos'
  | 'horarios' | 'promociones' | 'politicas' | 'documentos';

interface Promo {
  id: string;
  nombre: string;
  tipo: 'FIJO' | 'PORCENTAJE' | 'TIEMPO';
  valor: number;
  desde: string;
  hasta: string;
  tarifas: string;
  condicionPago: string;
  compatible: boolean;
}
interface Policy {
  id: string;
  nombre: string;
  version: string;
  ambito: 'RESERVA' | 'ESTADIA';
  vigenciaDesde: string;
  vigenciaHasta: string;
  textoCliente: string;
  reglas: string;
}
type ReservasConfig = ReservasConfigData;

const STORAGE_KEY = 'rizzos.reservas.config';
const uid = () => Math.random().toString(36).slice(2, 10);

/** Valores por defecto (mismos que el servidor). */
function defaultConfig(): ReservasConfig {
  return {
    horarios: { checkinHora: '14:00', checkoutHora: '12:00', preparacionMin: 60, margenMin: 0, avisoProximaHoras: 12, proteccionMin: 120 },
    adelantos: { minimoPct: 35, optimoPct: 50, permitirPersonalizado: true, permitirPagoTotal: true, notaInterna: 'Solicitar preferentemente un adelanto del 50%. Se permite confirmar la reserva con un adelanto mínimo del 35%.' },
    tentativas: { bloqueaDisponibilidad: false, mostrarTiempoTranscurrido: true, requiereMotivoAlQuitar: true, vigenciaHoras: 0, recordarHoras: 0, autoVencer: false },
    tolerancia: { porDefectoMin: 15, acordarPorReserva: true },
    ingreso: { exigirPagoTotalHoras: true, exigirPagoTotalPersonalizada: true, exigirPagoTotalUnaNoche: true },
    variasNoches: { permitirSaldo: true, nochesMinimas: 2, minimoPagadoPct: 35 },
    repartoAbono: { permitirPersonalizado: true },
    verificacion: { CASH: false, YAPE: false, CARD: false, TRANSFER: true, PLIN: false, OTHER: false },
    conflictos: { tentativaReasignar: true, tentativaSinNumero: true, tentativaCancelar: true, abonoReasignar: true, avisarWhatsapp: true },
    pagos: { adelantoPct: 35, plazoPagoHoras: 48, permitirParcial: true, mediosPermitidos: PAYMENT_METHOD_OPTIONS.map((m) => m.value) },
    cancelacion: { textoCancelacion: '', penalidadPct: 0, ventanaSinPenalidadHoras: 0, noShowPenalidadPct: 0, textoNoShow: '', requiereMotivo: true },
    condiciones: { textoPago: '', textoReprogramacion: '', textoAceptacion: '' },
    devoluciones: { permitirTotal: true, permitirParcial: true, permitirSinDevolucion: true, permitirReprogramacion: true, reprogramacionRequiereAceptacion: true },
    contacto: { whatsappTentativa: true, whatsappAbonoInsuficiente: true, whatsappPagoParcial: true, whatsappPagoTotal: false },
    notificaciones: { confirmacion: true, cancelacion: true, recordatorio: true, retraso: true, pagoPendiente: true, reprogramacion: true, recordatorioHorasAntes: 24, pagoPendienteHorasAntes: 48, retrasoAvisoMin: 30 },
    documentos: { mostrarLogo: true, formatoDefecto: 'A4', textoLegal: '', pie: '' },
    promociones: [],
    politicas: [],
  };
}

/** Mezcla por sección sobre los defaults (tolera configs guardadas con una versión previa). */
function mergeCfg(raw: Partial<ReservasConfig> | null | undefined): ReservasConfig {
  const d = defaultConfig();
  if (!raw) return d;
  const out = { ...d } as Record<string, unknown>;
  for (const [k, v] of Object.entries(d)) {
    const r = (raw as Record<string, unknown>)[k];
    out[k] = Array.isArray(v) ? (Array.isArray(r) ? r : v) : { ...(v as object), ...((r as object) ?? {}) };
  }
  return out as unknown as ReservasConfig;
}

@Component({
  selector: 'app-reservas-config',
  standalone: true,
  imports: [DecimalPipe, FormsModule, RouterLink, ButtonModule, DialogModule, InputTextModule, InputNumberModule, SelectModule, MultiSelectModule, ToggleSwitchModule, TagModule],
  templateUrl: './reservas-config.component.html',
  styleUrls: ['./reservas-config.component.scss'],
})
export class ReservasConfigComponent implements OnInit {
  private readonly messages = inject(MessageService);
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  readonly section = signal<Section>('adelantos');
  readonly saving = signal(false);
  cfg: ReservasConfig = defaultConfig();

  readonly canEdit = this.auth.can('settings', 'edit');

  readonly sections: { key: Section; label: string; icon: string; group: 'POL' | 'GEN' }[] = [
    { key: 'adelantos', label: 'Adelantos y confirmación', icon: 'pi pi-wallet', group: 'POL' },
    { key: 'tentativas', label: 'Gestión de tentativas', icon: 'pi pi-bookmark', group: 'POL' },
    { key: 'tolerancia', label: 'Tolerancia de llegada', icon: 'pi pi-clock', group: 'POL' },
    { key: 'ingreso', label: 'Condiciones de ingreso', icon: 'pi pi-sign-in', group: 'POL' },
    { key: 'variasNoches', label: 'Excepciones: varias noches', icon: 'pi pi-moon', group: 'POL' },
    { key: 'reparto', label: 'Reparto del abono', icon: 'pi pi-sitemap', group: 'POL' },
    { key: 'conflictos', label: 'Alquiler sobre una reserva', icon: 'pi pi-exclamation-triangle', group: 'POL' },
    { key: 'verificacion', label: 'Pagos por verificar', icon: 'pi pi-check-square', group: 'POL' },
    { key: 'textos', label: 'Textos de condiciones', icon: 'pi pi-align-left', group: 'POL' },
    { key: 'cancelacion', label: 'Cancelaciones y No show', icon: 'pi pi-times-circle', group: 'POL' },
    { key: 'devoluciones', label: 'Devoluciones y reprogramaciones', icon: 'pi pi-replay', group: 'POL' },
    { key: 'contacto', label: 'Requisitos de contacto', icon: 'pi pi-whatsapp', group: 'POL' },
    { key: 'notificaciones', label: 'Notificaciones por WhatsApp', icon: 'pi pi-bell', group: 'POL' },
    { key: 'permisos', label: 'Permisos y autorizaciones', icon: 'pi pi-shield', group: 'POL' },
    { key: 'horarios', label: 'Horarios y preparación', icon: 'pi pi-calendar', group: 'GEN' },
    { key: 'promociones', label: 'Promociones', icon: 'pi pi-percentage', group: 'GEN' },
    { key: 'politicas', label: 'Textos de políticas', icon: 'pi pi-book', group: 'GEN' },
    { key: 'documentos', label: 'Documentos', icon: 'pi pi-file', group: 'GEN' },
  ];
  readonly polSections = this.sections.filter((x) => x.group === 'POL');
  readonly genSections = this.sections.filter((x) => x.group === 'GEN');

  readonly medioOpts = PAYMENT_METHOD_OPTIONS;
  /** FASE 2 · límite de los textos de condiciones (mismo que el servidor). */
  readonly termsMax = 2000;
  /** Ejemplo para mostrar los importes de los porcentajes configurados. */
  ejemploTotal = 200;
  ejemplo(p: number): number { return Math.round(this.ejemploTotal * p) / 100; }
  readonly formatoOpts = [
    { label: 'A4', value: 'A4' },
    { label: 'Ticket 80 mm', value: 'TICKET' },
  ];
  readonly ambitoOpts = [
    { label: 'Reserva', value: 'RESERVA' },
    { label: 'Estadía', value: 'ESTADIA' },
  ];

  // Editores
  /** Las promociones se gestionan en el motor centralizado (Fidelización › Promociones y campañas, T6). */
  readonly canSeePromotions = this.auth.can('loyalty', 'view');
  policyDialog = false;
  policyForm: Policy = this.emptyPolicy();
  policyPreview = false;

  ngOnInit(): void {
    this.load();
  }

  /** Carga la config real de la sucursal; si falla, cae a un borrador local previo (si lo hubiera). */
  /** R1-B4 · los seis medios del catálogo de Caja, uno por fila. */
  readonly verifMedios = PAYMENT_METHOD_OPTIONS as readonly { value: string; label: string }[];
  verifOf(m: string): boolean { return (this.cfg.verificacion as Record<string, boolean>)[m] === true; }
  setVerif(m: string, v: boolean): void { (this.cfg.verificacion as Record<string, boolean>)[m] = v; }

  private load(): void {
    this.http.get<ApiResponse<ReservasConfig>>(`${this.api}/reservations-config`).subscribe({
      next: (res) => { if (res.data) this.cfg = mergeCfg(res.data); },
      error: () => {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) this.cfg = mergeCfg(JSON.parse(raw));
        } catch {
          /* draft local no disponible */
        }
      },
    });
  }

  emptyPolicy(): Policy {
    return { id: uid(), nombre: '', version: 'v1', ambito: 'RESERVA', vigenciaDesde: '', vigenciaHasta: '', textoCliente: '', reglas: '' };
  }

  // Promociones heredadas (lista anterior, sin uso operativo): solo se pueden quitar.
  removePromo(p: Promo): void {
    this.cfg.promociones = this.cfg.promociones.filter((x) => x.id !== p.id);
  }

  // Políticas
  openPolicy(p?: Policy): void {
    this.policyForm = p ? { ...p } : this.emptyPolicy();
    this.policyDialog = true;
  }
  savePolicy(): void {
    if (!this.policyForm.nombre.trim()) { this.messages.add({ severity: 'warn', summary: 'Falta nombre', detail: 'Indica el nombre de la política.' }); return; }
    const i = this.cfg.politicas.findIndex((x) => x.id === this.policyForm.id);
    if (i >= 0) this.cfg.politicas[i] = { ...this.policyForm };
    else this.cfg.politicas = [...this.cfg.politicas, { ...this.policyForm }];
    this.policyDialog = false;
  }
  removePolicy(p: Policy): void {
    this.cfg.politicas = this.cfg.politicas.filter((x) => x.id !== p.id);
  }

  guardar(): void {
    if (!this.canEdit) return;
    if (this.cfg.adelantos.optimoPct < this.cfg.adelantos.minimoPct) {
      this.messages.add({ severity: 'warn', summary: 'Adelantos', detail: 'El adelanto óptimo no puede ser menor que el mínimo.' });
      this.section.set('adelantos');
      return;
    }
    const textos = [this.cfg.condiciones.textoPago, this.cfg.cancelacion.textoCancelacion, this.cfg.condiciones.textoReprogramacion, this.cfg.cancelacion.textoNoShow, this.cfg.condiciones.textoAceptacion];
    if (textos.some((t) => (t ?? '').length > this.termsMax)) {
      this.messages.add({ severity: 'warn', summary: 'Textos de condiciones', detail: `Cada texto admite hasta ${this.termsMax} caracteres.` });
      this.section.set('textos');
      return;
    }
    this.saving.set(true);
    this.http.put<ApiResponse<ReservasConfig>>(`${this.api}/reservations-config`, this.cfg).subscribe({
      next: (res) => {
        if (res.data) this.cfg = mergeCfg(res.data);
        this.saving.set(false);
        // Respaldo local best-effort (por si se quiere recuperar sin conexión).
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.cfg)); } catch { /* ignore */ }
        this.messages.add({ severity: 'success', summary: 'Guardado', detail: 'Políticas de reservas actualizadas. Se aplican a partir de ahora.' });
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.messages.add({ severity: 'error', summary: 'No se pudo guardar', detail: e.error?.error?.message ?? 'Error al guardar la configuración.' });
      },
    });
  }
}
