import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { recordActivity } from '../activity-log/activity.emitter';
import { SELECTABLE_PAYMENT_METHODS } from '../../shared/payments';

/**
 * Políticas de reservas por sucursal (pantalla Configuración › Políticas de reservas).
 * Se persiste como un único Setting JSON (clave `reservas.config`). Todas las reglas comerciales del
 * módulo (adelantos, tentativas, tolerancia, condiciones de ingreso, contacto, notificaciones) salen
 * de aquí; el código no fija porcentajes ni plazos.
 */
const KEY = 'reservas.config';

const promoSchema = z.object({
  id: z.string(),
  nombre: z.string(),
  tipo: z.enum(['FIJO', 'PORCENTAJE', 'TIEMPO']),
  valor: z.coerce.number(),
  desde: z.string(),
  hasta: z.string(),
  tarifas: z.string(),
  condicionPago: z.string(),
  compatible: z.boolean(),
});

const policySchema = z.object({
  id: z.string(),
  nombre: z.string(),
  version: z.string(),
  ambito: z.enum(['RESERVA', 'ESTADIA']),
  vigenciaDesde: z.string(),
  vigenciaHasta: z.string(),
  textoCliente: z.string(),
  reglas: z.string(),
});

const pct = z.coerce.number().min(0).max(100);
/** FASE 2 · límite común de los textos de condiciones (Políticas y reserva congelada). */
export const TERMS_MAX = 2000;
const termsText = z.string().max(TERMS_MAX, `Máximo ${TERMS_MAX} caracteres.`);

export const reservasConfigSchema = z
  .object({
    horarios: z.object({
      checkinHora: z.string(),
      checkoutHora: z.string(),
      preparacionMin: z.coerce.number().int().min(0),
      margenMin: z.coerce.number().int().min(0),
      /** Fase 1 · horas antes de la entrada en que la card muestra el aviso de RESERVA PRÓXIMA. */
      avisoProximaHoras: z.coerce.number().int().min(1).max(72),
      /**
       * Fase 1 · margen de protección: minutos antes de la entrada en que la habitación deja de
       * alquilarse (la salida de cualquier alquiler previo debe respetarlo) y la card pasa a RESERVADA.
       */
      proteccionMin: z.coerce.number().int().min(0).max(1440),
    }),
    /** Adelantos y confirmación. */
    adelantos: z.object({
      minimoPct: pct, // mínimo para CONFIRMAR la reserva
      optimoPct: pct, // lo que recepción debe solicitar preferentemente
      permitirPersonalizado: z.boolean(),
      permitirPagoTotal: z.boolean(),
      notaInterna: z.string().max(400),
    }),
    /** Gestión de tentativas (reserva SIN abono): sin vencimiento obligatorio. */
    tentativas: z.object({
      bloqueaDisponibilidad: z.boolean(),
      mostrarTiempoTranscurrido: z.boolean(),
      requiereMotivoAlQuitar: z.boolean(),
      // Legado (ETAPA 4): ya no se usan para vencer tentativas; se conservan por compatibilidad.
      vigenciaHoras: z.coerce.number().min(0),
      recordarHoras: z.coerce.number().min(0),
      autoVencer: z.boolean(),
    }),
    /** Tolerancia de llegada: se acuerda por reserva; nunca libera sola una habitación confirmada. */
    tolerancia: z.object({
      porDefectoMin: z.coerce.number().int().min(0),
      acordarPorReserva: z.boolean(),
    }),
    /** Condiciones de ingreso: modalidades que exigen el pago completo antes del check-in. */
    ingreso: z.object({
      exigirPagoTotalHoras: z.boolean(),
      exigirPagoTotalPersonalizada: z.boolean(),
      exigirPagoTotalUnaNoche: z.boolean(),
    }),
    /** Excepción para estadías de varias noches (única que admite ingreso con saldo). */
    variasNoches: z.object({
      permitirSaldo: z.boolean(),
      nochesMinimas: z.coerce.number().int().min(2),
      minimoPagadoPct: pct, // % del total que debe estar pagado al ingresar
    }),
    /** R1-B3 · Reparto del abono entre las habitaciones de la reserva al hacer check-in. */
    repartoAbono: z.object({
      // Por defecto proporcional al precio de cada habitación; se permite indicar otro monto
      // (cliente que pagó por una habitación concreta) sin duplicar créditos.
      permitirPersonalizado: z.boolean(),
    }),
    /** R1-B3 · Alquiler que choca con una reserva asignada a la habitación (modal obligatorio). */
    conflictos: z.object({
      tentativaReasignar: z.boolean(),
      tentativaSinNumero: z.boolean(),
      tentativaCancelar: z.boolean(),
      abonoReasignar: z.boolean(),
      // Aviso al cliente tras resolver (Evolution si está conectado; si no, enlace wa.me).
      avisarWhatsapp: z.boolean(),
    }),
    pagos: z.object({
      adelantoPct: pct, // legado: reemplazado por adelantos.minimoPct
      plazoPagoHoras: z.coerce.number().min(0),
      permitirParcial: z.boolean(),
      mediosPermitidos: z.array(z.string()),
    }),
    /**
     * R1-B4 · medios que por defecto quedan «por verificar» al registrar un pago de reserva o un
     * anticipo (no suman al adelanto mínimo ni entran a caja hasta verificarlos). Uno por medio.
     */
    verificacion: z.object({
      CASH: z.boolean(),
      YAPE: z.boolean(),
      CARD: z.boolean(),
      TRANSFER: z.boolean(),
      PLIN: z.boolean(),
      OTHER: z.boolean(),
    }),
    /** Cancelaciones y No show (sin porcentajes fijos por ahora). */
    cancelacion: z.object({
      textoCancelacion: termsText,
      penalidadPct: pct,
      ventanaSinPenalidadHoras: z.coerce.number().min(0),
      noShowPenalidadPct: pct,
      textoNoShow: termsText,
      requiereMotivo: z.boolean(),
    }),
    /**
     * FASE 2 · textos de condiciones que se entregan al cliente y se CONGELAN en cada reserva al crearla
     * (cancelación y no presentación viven en `cancelacion` por compatibilidad; la pantalla los agrupa).
     */
    condiciones: z.object({
      textoPago: termsText,
      textoReprogramacion: termsText,
      textoAceptacion: termsText,
    }),
    /** Devoluciones y reprogramaciones: alternativas habilitadas al quitar una reserva con pagos. */
    devoluciones: z.object({
      permitirTotal: z.boolean(),
      permitirParcial: z.boolean(),
      permitirSinDevolucion: z.boolean(),
      permitirReprogramacion: z.boolean(),
      reprogramacionRequiereAceptacion: z.boolean(),
    }),
    /** Requisitos de contacto: WhatsApp del responsable según el estado de pago. */
    contacto: z.object({
      whatsappTentativa: z.boolean(),
      whatsappAbonoInsuficiente: z.boolean(),
      whatsappPagoParcial: z.boolean(),
      whatsappPagoTotal: z.boolean(),
    }),
    /** Notificaciones por WhatsApp (reutiliza la integración existente). */
    notificaciones: z.object({
      confirmacion: z.boolean(),
      cancelacion: z.boolean(),
      recordatorio: z.boolean(),
      retraso: z.boolean(),
      pagoPendiente: z.boolean(),
      reprogramacion: z.boolean(),
      // R3 · tiempos de los avisos automáticos.
      recordatorioHorasAntes: z.coerce.number().min(1).max(168),
      pagoPendienteHorasAntes: z.coerce.number().min(1).max(336),
      retrasoAvisoMin: z.coerce.number().int().min(0).max(720),
    }),
    documentos: z.object({
      mostrarLogo: z.boolean(),
      formatoDefecto: z.enum(['A4', 'TICKET']),
      textoLegal: z.string(),
      pie: z.string(),
    }),
    promociones: z.array(promoSchema),
    politicas: z.array(policySchema),
  })
  .superRefine((c, ctx) => {
    if (c.adelantos.optimoPct < c.adelantos.minimoPct) {
      ctx.addIssue({ code: 'custom', path: ['adelantos', 'optimoPct'], message: 'El adelanto óptimo no puede ser menor que el mínimo.' });
    }
  });
export type ReservasConfigDto = z.infer<typeof reservasConfigSchema>;

export const DEFAULT_RESERVAS_CONFIG: ReservasConfigDto = {
  horarios: { checkinHora: '14:00', checkoutHora: '12:00', preparacionMin: 60, margenMin: 0, avisoProximaHoras: 12, proteccionMin: 120 },
  adelantos: {
    minimoPct: 35,
    optimoPct: 50,
    permitirPersonalizado: true,
    permitirPagoTotal: true,
    notaInterna: 'Solicitar preferentemente un adelanto del 50%. Se permite confirmar la reserva con un adelanto mínimo del 35%.',
  },
  tentativas: { bloqueaDisponibilidad: false, mostrarTiempoTranscurrido: true, requiereMotivoAlQuitar: true, vigenciaHoras: 0, recordarHoras: 0, autoVencer: false },
  // FASE 2 · tolerancia general de 15 min (editable; acuerdo particular por reserva).
  tolerancia: { porDefectoMin: 15, acordarPorReserva: true },
  ingreso: { exigirPagoTotalHoras: true, exigirPagoTotalPersonalizada: true, exigirPagoTotalUnaNoche: true },
  variasNoches: { permitirSaldo: true, nochesMinimas: 2, minimoPagadoPct: 35 },
  repartoAbono: { permitirPersonalizado: true },
  conflictos: { tentativaReasignar: true, tentativaSinNumero: true, tentativaCancelar: true, abonoReasignar: true, avisarWhatsapp: true },
  verificacion: { CASH: false, YAPE: false, CARD: false, TRANSFER: true, PLIN: false, OTHER: false },
  pagos: { adelantoPct: 35, plazoPagoHoras: 48, permitirParcial: true, mediosPermitidos: [...SELECTABLE_PAYMENT_METHODS] },
  cancelacion: { textoCancelacion: '', penalidadPct: 0, ventanaSinPenalidadHoras: 0, noShowPenalidadPct: 0, textoNoShow: '', requiereMotivo: true },
  condiciones: { textoPago: '', textoReprogramacion: '', textoAceptacion: '' },
  devoluciones: { permitirTotal: true, permitirParcial: true, permitirSinDevolucion: true, permitirReprogramacion: true, reprogramacionRequiereAceptacion: true },
  contacto: { whatsappTentativa: true, whatsappAbonoInsuficiente: true, whatsappPagoParcial: true, whatsappPagoTotal: false },
  notificaciones: { confirmacion: true, cancelacion: true, recordatorio: true, retraso: true, pagoPendiente: true, reprogramacion: true, recordatorioHorasAntes: 24, pagoPendienteHorasAntes: 48, retrasoAvisoMin: 30 },
  documentos: { mostrarLogo: true, formatoDefecto: 'A4', textoLegal: '', pie: '' },
  promociones: [],
  politicas: [],
};

async function read(branchId: string): Promise<string | null> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key: KEY } } });
  return s?.value ?? null;
}

/**
 * Secciones de la config guardada ANTES de las Políticas (2026-12): se completan con los defaults
 * nuevos, pero la tentativa ya no vence por plazo (decisión 2026-12-20) aunque la config vieja lo dijera.
 */
function mergeWithDefaults(raw: string | null): ReservasConfigDto {
  const d = DEFAULT_RESERVAS_CONFIG;
  if (!raw) return d;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const merged: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(d)) {
      const v = obj[k];
      if (Array.isArray(def)) merged[k] = Array.isArray(v) ? v : def;
      else merged[k] = { ...(def as object), ...(v && typeof v === 'object' && !Array.isArray(v) ? (v as object) : {}) };
    }
    // FASE 2 · los textos antes no tenían límite: se recortan para que un texto largo heredado no
    // invalide toda la configuración (y la sucursal no vuelva a los valores por defecto).
    const cancel = merged.cancelacion as Record<string, unknown>;
    for (const field of ['textoCancelacion', 'textoNoShow']) {
      const v = cancel[field];
      if (typeof v === 'string' && v.length > TERMS_MAX) cancel[field] = v.slice(0, TERMS_MAX);
    }
    const parsed = reservasConfigSchema.safeParse(merged);
    const cfg = parsed.success ? parsed.data : d;
    cfg.tentativas = { ...cfg.tentativas, autoVencer: false, vigenciaHoras: 0 };
    return cfg;
  } catch {
    return d;
  }
}

/** Importe que corresponde a un % del total (2 decimales). */
export function pctOf(total: number, p: number): number {
  return Math.round(total * p) / 100;
}

/**
 * ¿La fecha está dentro de la vigencia [desde, hasta]? Vacío = sin límite. Las fechas sin hora
 * (AAAA-MM-DD, las del editor) se leen en hora de Lima y `hasta` cubre el día completo.
 */
function inVigencia(desde: string, hasta: string, now: Date): boolean {
  const t = now.getTime();
  const dateOnly = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
  const from = !desde ? NaN : dateOnly(desde) ? Date.parse(`${desde.trim()}T00:00:00-05:00`) : new Date(desde).getTime();
  const to = !hasta ? NaN : dateOnly(hasta) ? Date.parse(`${hasta.trim()}T23:59:59.999-05:00`) : new Date(hasta).getTime();
  if (!Number.isNaN(from) && t < from) return false;
  if (!Number.isNaN(to) && t > to) return false;
  return true;
}

/** FASE 2 · política de ámbito RESERVA vigente a la fecha (solo dentro de su vigencia; null si ninguna). */
export function activeReservationPolicy(cfg: ReservasConfigDto, now: Date = new Date()): ReservasConfigDto['politicas'][number] | null {
  return cfg.politicas.find((p) => p.ambito === 'RESERVA' && inVigencia(p.vigenciaDesde, p.vigenciaHasta, now)) ?? null;
}

export const reservationsConfigService = {
  async get(scope: RequestScope): Promise<ReservasConfigDto> {
    const branchId = requireActiveBranch(scope);
    return mergeWithDefaults(await read(branchId));
  },

  /** Lectura interna por branchId (reservas, check-in). */
  async getForBranch(branchId: string): Promise<ReservasConfigDto> {
    return mergeWithDefaults(await read(branchId));
  },

  async update(scope: RequestScope, dto: ReservasConfigDto): Promise<ReservasConfigDto> {
    const branchId = requireActiveBranch(scope);
    // La tentativa no vence por plazo: se descartan valores heredados.
    const clean: ReservasConfigDto = { ...dto, tentativas: { ...dto.tentativas, autoVencer: false, vigenciaHoras: 0 }, pagos: { ...dto.pagos, adelantoPct: dto.adelantos.minimoPct } };
    const value = JSON.stringify(clean);
    await prisma.setting.upsert({
      where: { branchId_key: { branchId, key: KEY } },
      update: { value },
      create: { branchId, key: KEY, value },
    });
    void recordActivity(scope, {
      activity: 'SETTINGS_UPDATE', area: 'RESERVAS', reference: 'Políticas de reservas',
      detail: `Políticas de reservas actualizadas · adelanto mínimo ${clean.adelantos.minimoPct}% · óptimo ${clean.adelantos.optimoPct}%`,
      meta: { key: KEY, minimoPct: clean.adelantos.minimoPct, optimoPct: clean.adelantos.optimoPct, policies: clean.politicas.length },
    });
    return clean;
  },
};

/** R1-B4 · ¿el medio queda «por verificar» por defecto según las Políticas? */
export function defaultPorVerificar(cfg: ReservasConfigDto, method: string): boolean {
  return (cfg.verificacion as Record<string, boolean>)[method] === true;
}
