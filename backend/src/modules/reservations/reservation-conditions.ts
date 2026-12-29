import type { Prisma } from '@prisma/client';
import { activeReservationPolicy, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import type { CreateReservationDto } from './reservations.schema';
import type { ReservationFull } from './reservations.repository';

/**
 * FASE 2 · condiciones congeladas de una reserva.
 *
 * Al CREAR, la reserva guarda las condiciones vigentes en ese momento (textos de pago, cancelación,
 * reprogramación, no presentación y aceptación; tolerancia de llegada; política aplicada y reglas
 * relevantes en `policySnapshot`). Cambios posteriores de Políticas no las alteran.
 * Al EDITAR se conservan los valores congelados salvo que recepción cambie las condiciones en el
 * asistente (entonces se guardan los textos editados, nunca se re-congela desde la política vigente).
 */

export type ToleranceOrigin = 'POLITICA' | 'ACUERDO';

export interface ConditionTexts {
  pago: string | null;
  cancelacion: string | null;
  reprogramacion: string | null;
  noShow: string | null;
  aceptacion: string | null;
}

export interface ReservationPolicySnapshot {
  version: 1;
  frozenAt: string;
  /** true = reserva anterior a FASE 2: solo se guardaron los textos/tolerancia al editarla (no hay políticas del momento). */
  parcial?: boolean;
  politica?: { id: string; nombre: string; version: string; textoCliente: string } | null;
  adelantos?: { minimoPct: number; optimoPct: number; permitirPersonalizado: boolean; permitirPagoTotal: boolean };
  tolerancia?: { porDefectoMin: number | null; acordarPorReserva: boolean | null; aplicadaMin: number | null; origen: ToleranceOrigin };
  horarios?: { checkinHora: string; checkoutHora: string; proteccionMin: number; avisoProximaHoras: number };
  cancelacion?: { penalidadPct: number; ventanaSinPenalidadHoras: number; noShowPenalidadPct: number; requiereMotivo: boolean };
  devoluciones?: ReservasConfigDto['devoluciones'];
  ingreso?: ReservasConfigDto['ingreso'];
  variasNoches?: ReservasConfigDto['variasNoches'];
  /** Textos completos (las columnas cancellationTerms/noShowTerms son NVARCHAR(1000)). */
  terminos?: ConditionTexts;
}

const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').trim();
  return t ? t : null;
};

export function parsePolicySnapshot(raw: string | null | undefined): ReservationPolicySnapshot | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as ReservationPolicySnapshot;
    return o && typeof o === 'object' ? o : null;
  } catch {
    return null;
  }
}

/** Textos congelados de una reserva (snapshot completo → columnas heredadas). */
export function frozenTexts(r: Pick<ReservationFull, 'paymentTerms' | 'cancellationTerms' | 'rescheduleTerms' | 'noShowTerms' | 'acceptanceText'>, snap: ReservationPolicySnapshot | null): ConditionTexts {
  const t = snap?.terminos;
  return {
    pago: t?.pago ?? r.paymentTerms ?? null,
    cancelacion: t?.cancelacion ?? r.cancellationTerms ?? null,
    reprogramacion: t?.reprogramacion ?? r.rescheduleTerms ?? null,
    noShow: t?.noShow ?? r.noShowTerms ?? null,
    aceptacion: t?.aceptacion ?? r.acceptanceText ?? null,
  };
}

/** Origen de la tolerancia guardada. Reservas previas: solo se guardaba si se acordaba. */
function toleranceOriginOf(r: Pick<ReservationFull, 'toleranceMin'>, snap: ReservationPolicySnapshot | null): ToleranceOrigin {
  return snap?.tolerancia?.origen ?? (r.toleranceMin != null ? 'ACUERDO' : 'POLITICA');
}

type ConditionFields = Pick<
  Prisma.ReservationUncheckedCreateInput,
  | 'policyName' | 'policyVersion' | 'cancellationTerms' | 'noShowTerms' | 'paymentTerms' | 'rescheduleTerms' | 'acceptanceText'
  | 'acceptance' | 'acceptanceAt' | 'toleranceMin' | 'policySnapshot'
  | 'invoiceType' | 'invoiceDocType' | 'invoiceDocNumber' | 'invoiceName' | 'invoiceAddress'
>;

/** Datos para comprobante (informativos; NO disparan emisión electrónica). undefined = no tocar. */
function invoiceFields(dto: CreateReservationDto, isCreate: boolean): Partial<ConditionFields> {
  const c = dto.comprobante;
  if (!c) return isCreate ? { invoiceType: null, invoiceDocType: null, invoiceDocNumber: null, invoiceName: null, invoiceAddress: null } : {};
  if (c.tipo === 'DESPUES') return { invoiceType: 'DESPUES', invoiceDocType: null, invoiceDocNumber: null, invoiceName: null, invoiceAddress: null };
  return {
    invoiceType: c.tipo,
    invoiceDocType: clean(c.docType) ?? (c.tipo === 'FACTURA' ? 'RUC' : null),
    invoiceDocNumber: clean(c.docNumber),
    invoiceName: clean(c.nombre),
    invoiceAddress: c.tipo === 'FACTURA' ? clean(c.direccion) : null,
  };
}

/**
 * Campos de condiciones a persistir. `existing` = null al crear (congela desde Políticas);
 * con `existing` (editar) conserva lo congelado salvo lo que el asistente cambie explícitamente.
 */
export function buildConditionFields(cfg: ReservasConfigDto, dto: CreateReservationDto, existing: ReservationFull | null, now: Date = new Date()): ConditionFields {
  const c = dto.condiciones;
  const aceptacion = c?.aceptacion ?? 'PENDIENTE';
  const dtoTexts: ConditionTexts = {
    pago: clean(c?.pago) ?? clean(c?.plazoPago),
    cancelacion: clean(c?.cancelacion),
    reprogramacion: clean(c?.reprogramacion),
    noShow: clean(c?.noShow),
    aceptacion: clean(c?.aceptacionTexto),
  };

  if (!existing) {
    const policy = activeReservationPolicy(cfg, now);
    const texts: ConditionTexts = {
      pago: dtoTexts.pago ?? clean(cfg.condiciones.textoPago),
      cancelacion: dtoTexts.cancelacion ?? clean(cfg.cancelacion.textoCancelacion),
      reprogramacion: dtoTexts.reprogramacion ?? clean(cfg.condiciones.textoReprogramacion),
      noShow: dtoTexts.noShow ?? clean(cfg.cancelacion.textoNoShow),
      aceptacion: dtoTexts.aceptacion ?? clean(cfg.condiciones.textoAceptacion),
    };
    const agreed = cfg.tolerancia.acordarPorReserva && dto.toleranciaMin != null;
    const toleranceMin = agreed ? (dto.toleranciaMin as number) : cfg.tolerancia.porDefectoMin;
    const snapshot: ReservationPolicySnapshot = {
      version: 1,
      frozenAt: now.toISOString(),
      politica: policy ? { id: policy.id, nombre: policy.nombre, version: policy.version, textoCliente: policy.textoCliente } : null,
      adelantos: { minimoPct: cfg.adelantos.minimoPct, optimoPct: cfg.adelantos.optimoPct, permitirPersonalizado: cfg.adelantos.permitirPersonalizado, permitirPagoTotal: cfg.adelantos.permitirPagoTotal },
      tolerancia: { porDefectoMin: cfg.tolerancia.porDefectoMin, acordarPorReserva: cfg.tolerancia.acordarPorReserva, aplicadaMin: toleranceMin, origen: agreed ? 'ACUERDO' : 'POLITICA' },
      horarios: { checkinHora: cfg.horarios.checkinHora, checkoutHora: cfg.horarios.checkoutHora, proteccionMin: cfg.horarios.proteccionMin, avisoProximaHoras: cfg.horarios.avisoProximaHoras },
      cancelacion: { penalidadPct: cfg.cancelacion.penalidadPct, ventanaSinPenalidadHoras: cfg.cancelacion.ventanaSinPenalidadHoras, noShowPenalidadPct: cfg.cancelacion.noShowPenalidadPct, requiereMotivo: cfg.cancelacion.requiereMotivo },
      devoluciones: cfg.devoluciones,
      ingreso: cfg.ingreso,
      variasNoches: cfg.variasNoches,
      terminos: texts,
    };
    return {
      policyName: clean(c?.politicaNombre) ?? policy?.nombre ?? null,
      policyVersion: clean(c?.politicaVersion) ?? policy?.version ?? null,
      paymentTerms: texts.pago,
      cancellationTerms: texts.cancelacion,
      rescheduleTerms: texts.reprogramacion,
      noShowTerms: texts.noShow,
      acceptanceText: texts.aceptacion,
      acceptance: aceptacion,
      acceptanceAt: aceptacion === 'REGISTRADA' ? now : null,
      toleranceMin,
      policySnapshot: JSON.stringify(snapshot),
      ...invoiceFields(dto, true),
    };
  }

  // ── Editar: lo congelado manda; solo cambia lo que el asistente envía con contenido. ──
  const snap = parsePolicySnapshot(existing.policySnapshot);
  const prev = frozenTexts(existing, snap);
  const texts: ConditionTexts = {
    pago: dtoTexts.pago ?? prev.pago,
    cancelacion: dtoTexts.cancelacion ?? prev.cancelacion,
    reprogramacion: dtoTexts.reprogramacion ?? prev.reprogramacion,
    noShow: dtoTexts.noShow ?? prev.noShow,
    aceptacion: dtoTexts.aceptacion ?? prev.aceptacion,
  };

  // Tolerancia: acuerdo explícito (si Políticas lo permite o es el mismo ya acordado); sin acuerdo,
  // vuelve a la tolerancia de Políticas CONGELADA al contratar (reservas previas: la vigente → null).
  const prevOrigin = toleranceOriginOf(existing, snap);
  let toleranceMin: number | null;
  let origen: ToleranceOrigin;
  if (dto.toleranciaMin != null && (cfg.tolerancia.acordarPorReserva || (prevOrigin === 'ACUERDO' && dto.toleranciaMin === existing.toleranceMin))) {
    toleranceMin = dto.toleranciaMin;
    origen = 'ACUERDO';
  } else if (prevOrigin === 'ACUERDO') {
    toleranceMin = snap?.tolerancia?.porDefectoMin ?? null;
    origen = 'POLITICA';
  } else {
    toleranceMin = existing.toleranceMin ?? null;
    origen = 'POLITICA';
  }

  const nextSnap: ReservationPolicySnapshot = snap
    ? { ...snap, terminos: texts, tolerancia: { ...(snap.tolerancia ?? { porDefectoMin: null, acordarPorReserva: null }), aplicadaMin: toleranceMin, origen } }
    : { version: 1, frozenAt: now.toISOString(), parcial: true, terminos: texts, tolerancia: { porDefectoMin: null, acordarPorReserva: null, aplicadaMin: toleranceMin, origen } };

  const wasRegistered = existing.acceptance === 'REGISTRADA';
  return {
    policyName: clean(c?.politicaNombre) ?? existing.policyName ?? null,
    policyVersion: clean(c?.politicaVersion) ?? existing.policyVersion ?? null,
    paymentTerms: texts.pago,
    cancellationTerms: texts.cancelacion,
    rescheduleTerms: texts.reprogramacion,
    noShowTerms: texts.noShow,
    acceptanceText: texts.aceptacion,
    acceptance: aceptacion,
    acceptanceAt: aceptacion === 'REGISTRADA' ? (wasRegistered ? existing.acceptanceAt ?? now : now) : null,
    toleranceMin,
    policySnapshot: JSON.stringify(nextSnap),
    ...invoiceFields(dto, false),
  };
}

/** Bloques `condiciones` (campos FASE 2) y `comprobante` del detalle de la reserva. */
export function serializeConditions(r: ReservationFull, cfg?: ReservasConfigDto) {
  const snap = parsePolicySnapshot(r.policySnapshot);
  const t = frozenTexts(r, snap);
  const origen = toleranceOriginOf(r, snap);
  return {
    condiciones: {
      pago: t.pago,
      cancelacion: t.cancelacion,
      reprogramacion: t.reprogramacion,
      noShow: t.noShow,
      aceptacionTexto: t.aceptacion,
      aceptacionEstado: (r.acceptance === 'REGISTRADA' ? 'REGISTRADA' : 'PENDIENTE') as 'PENDIENTE' | 'REGISTRADA',
      aceptacionAt: r.acceptanceAt ? r.acceptanceAt.toISOString() : null,
      // Reservas previas sin tolerancia guardada: rige la de Políticas vigente.
      toleranciaMin: r.toleranceMin ?? cfg?.tolerancia.porDefectoMin ?? null,
      toleranciaOrigen: origen,
      toleranciaCongelada: r.toleranceMin != null,
      // Tolerancia general de Políticas que correspondió a la reserva (congelada; previas: la vigente).
      toleranciaPoliticaMin: snap?.tolerancia?.porDefectoMin ?? cfg?.tolerancia.porDefectoMin ?? null,
      politica: snap?.politica
        ? { nombre: snap.politica.nombre, version: snap.politica.version, textoCliente: snap.politica.textoCliente || null }
        : r.policyName ? { nombre: r.policyName, version: r.policyVersion ?? null, textoCliente: null } : null,
      congeladaAt: snap && !snap.parcial ? snap.frozenAt : null,
    },
    comprobante: r.invoiceType
      ? { tipo: r.invoiceType as 'BOLETA' | 'FACTURA' | 'DESPUES', docType: r.invoiceDocType ?? null, docNumber: r.invoiceDocNumber ?? null, nombre: r.invoiceName ?? null, direccion: r.invoiceAddress ?? null }
      : null,
  };
}
