import type { RequestScope } from '../../shared/context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { PAYMENT_METHOD_LABELS, PAYMENT_REFERENCE_REQUIRED, requiresReference } from '../../shared/payments';
import { recordActivity } from '../activity-log/activity.emitter';
import { cashRepository } from '../cash/cash.repository';
import { reservationsConfigService, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { canApprove } from './payment-verification';
import { reservationWaEvents } from './reservation-wa-events';
import { reservationsRepository, type ReservationFull } from './reservations.repository';
import { reservationSettlementRepository as repo, REFUND_ALREADY, type RefundMovement } from './reservation-settlement.repository';
import type { ExecuteRefundDto, SettleReservationDto, SettlementKind } from './reservations.schema';
import { frozenTexts, parsePolicySnapshot } from './reservation-conditions';

/**
 * R2-A · Gestión del dinero al cancelar una reserva (total o por habitación), registrar No show o
 * marcar una tentativa vencida.
 *
 * - Solo se gestiona dinero RECIBIDO y VERIFICADO (lo por verificar bloquea la gestión) y nunca más de
 *   lo disponible: recibido − ya gestionado − ya acreditado a estancias.
 * - La política (Políticas de reservas › Cancelaciones / Devoluciones) propone la retención; ningún %
 *   está fijo en el código. Apartarse de la propuesta, usar un tratamiento deshabilitado o repartir el
 *   abono de otra forma sin que Políticas lo permita es una EXCEPCIÓN y exige operations:approve.
 * - Lo retenido sigue siendo ingreso (ya entró con el pago): no genera movimiento nuevo.
 * - La devolución «pendiente» no genera egreso; solo cuenta cuando se ejecuta (egreso de caja). El
 *   efectivo sale solo de la caja de su dueño; un egreso virtual no toca el efectivo esperado.
 * - La habitación se libera al confirmar la gestión aunque la devolución quede pendiente.
 */
const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const OPEN_UNIT = ['RESERVADA', 'ASIGNADA'];

export const KIND_LABEL: Record<SettlementKind, string> = {
  CANCELACION_CLIENTE: 'Cancelación del cliente',
  CANCELACION_HOSPEDAJE: 'Cancelación del hospedaje',
  NO_SHOW: 'No show',
  TENTATIVA_VENCIDA: 'Tentativa vencida',
};
/** Etiquetas de todos los tipos de gestión (incluye las generadas por la reprogramación, R2-B). */
const ANY_KIND_LABEL: Record<string, string> = {
  CANCELACION_CLIENTE: 'Cancelación del cliente',
  CANCELACION_HOSPEDAJE: 'Cancelación del hospedaje',
  NO_SHOW: 'No show',
  TENTATIVA_VENCIDA: 'Tentativa vencida',
  REPROGRAMACION: 'Reprogramación (excedente a saldo a favor)',
  REPROGRAMACION_SIN_FECHA: 'Reprogramación sin fecha',
};
const TREATMENT_LABEL: Record<string, string> = {
  SALDO_A_FAVOR: 'Saldo a favor (anticipo)',
  DEVOLUCION_TOTAL: 'Devolución total',
  DEVOLUCION_PARCIAL: 'Devolución parcial',
  SIN_DEVOLUCION: 'Sin devolución',
  SIN_DINERO: 'Sin dinero recibido',
};
const STATUS_BY_KIND: Record<SettlementKind, string> = {
  CANCELACION_CLIENTE: 'CANCELLED',
  CANCELACION_HOSPEDAJE: 'CANCELLED',
  NO_SHOW: 'NO_SHOW',
  TENTATIVA_VENCIDA: 'EXPIRED',
};

const unitLabel = (u: ReservationFull['rooms'][number], i: number): string =>
  `${u.roomTypeName ?? 'Habitación'}${u.roomNumber ? ` · Hab. ${u.roomNumber}` : ` · unidad ${i + 1} (sin número)`}`;

export interface SettlementProposal {
  tipo: SettlementKind;
  tipoLabel: string;
  alcance: 'TOTAL' | 'PARCIAL';
  unidades: { id: string; label: string; precio: number; abonoAsignado: number; gestionada: boolean }[];
  totalActual: number;
  nuevoTotal: number;
  recibido: number;
  yaGestionado: number;
  acreditado: number;
  disponible: number;
  porVerificar: number;
  importeSugerido: number;
  importeMin: number;
  importeMax: number;
  repartoPersonalizado: boolean;
  penalidad: { pct: number; base: number; motivo: string };
  retencionSugerida: number;
  devolucionSugerida: number;
  tratamientos: { total: boolean; parcial: boolean; sinDevolucion: boolean };
  politicaTexto: string | null;
  requiereMotivo: boolean;
  puedeAprobar: boolean;
  horasParaIngreso: number;
}

/** Retención propuesta por la política para un importe gestionado. */
function proposedRetention(p: Pick<SettlementProposal, 'penalidad'>, affected: number): number {
  return r2(Math.min(affected, (p.penalidad.base * p.penalidad.pct) / 100));
}

function penaltyFor(kind: SettlementKind, cfg: ReservasConfigDto, hoursToCheckIn: number): { pct: number; motivo: string } {
  const c = cfg.cancelacion;
  if (kind === 'CANCELACION_HOSPEDAJE') return { pct: 0, motivo: 'Cancela el hospedaje: no corresponde retener.' };
  if (kind === 'TENTATIVA_VENCIDA') return { pct: 0, motivo: 'Tentativa sin abono.' };
  if (kind === 'NO_SHOW') return { pct: c.noShowPenalidadPct, motivo: `Penalidad por No show de Políticas (${c.noShowPenalidadPct}%).` };
  if (c.ventanaSinPenalidadHoras > 0 && hoursToCheckIn >= c.ventanaSinPenalidadHoras) {
    return { pct: 0, motivo: `Avisó con ${Math.floor(hoursToCheckIn)} h de anticipación (sin penalidad desde ${c.ventanaSinPenalidadHoras} h).` };
  }
  return { pct: c.penalidadPct, motivo: `Penalidad por cancelación de Políticas (${c.penalidadPct}%).` };
}

async function loadReservation(branchId: string, id: string): Promise<ReservationFull> {
  const r = await reservationsRepository.findById(id);
  if (!r || r.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');
  return r;
}

async function buildProposal(scope: RequestScope, r: ReservationFull, cfg: ReservasConfigDto, kind: SettlementKind, roomIds: string[] | undefined): Promise<{ p: SettlementProposal; target: ReservationFull['rooms'] }> {
  if (r.status !== 'PENDING' && r.status !== 'CONFIRMED') throw new ConflictError('La reserva ya no está activa (cancelada, No show, vencida, en estadía o finalizada).');
  const open = r.rooms.filter((u) => OPEN_UNIT.includes(u.unitStatus));
  if (!open.length) throw new ConflictError('La reserva no tiene habitaciones activas.');
  const target = roomIds && roomIds.length ? open.filter((u) => roomIds.includes(u.id)) : open;
  if (!target.length) throw new ValidationError('Selecciona al menos una habitación activa de la reserva.');
  if (roomIds && roomIds.length && target.length !== new Set(roomIds).size) throw new ConflictError('Alguna habitación seleccionada ya no está activa. Actualiza la pantalla.');
  const full = target.length === open.length;

  const received = r2(r.payments.filter((x) => x.verification === 'VERIFICADO').reduce((a, x) => a + Number(x.amount), 0));
  const porVerificar = r2(r.payments.filter((x) => x.verification === 'POR_VERIFICAR').reduce((a, x) => a + Number(x.amount), 0));
  const [settled, applied] = await Promise.all([repo.settledSum(r.id), reservationsRepository.appliedPrepaid(r.id)]);
  const available = r2(Math.max(0, received - settled - applied));

  if (kind === 'TENTATIVA_VENCIDA') {
    if (r.status !== 'PENDING' || available > EPS) throw new ValidationError('Tentativa vencida solo aplica a una reserva tentativa sin abono. Con dinero recibido usa Cancelación o No show.');
    if (!full) throw new ValidationError('La tentativa vencida se marca para toda la reserva.');
  }
  if (kind === 'NO_SHOW') {
    if (!full) throw new ValidationError('El No show se registra para toda la reserva.');
    if (r.status === 'PENDING' && available <= EPS) throw new ValidationError('Una tentativa sin abono que no se presentó se marca como Tentativa vencida, no como No show.');
    if (Date.now() < r.expectedCheckInAt.getTime()) throw new ValidationError('El No show solo se registra después de la hora de entrada programada.');
  }

  // Reparto del abono disponible entre las habitaciones activas: proporcional al precio (la última
  // toma el resto para no perder céntimos). Las gestionadas aportan su parte al importe sugerido.
  const prices = open.map((u) => Number(u.price ?? 0) || 0);
  const openTotal = prices.reduce((a, b) => a + b, 0);
  let acc = 0;
  const abonos = open.map((_u, i) => {
    if (i === open.length - 1) return r2(available - acc);
    const share = openTotal > EPS ? r2((available * prices[i]) / openTotal) : r2(available / open.length);
    acc = r2(acc + share);
    return share;
  });
  const targetIds = new Set(target.map((u) => u.id));
  const unidades = open.map((u, i) => ({ id: u.id, label: unitLabel(u, r.rooms.indexOf(u)), precio: prices[i], abonoAsignado: abonos[i], gestionada: targetIds.has(u.id) }));

  const totalActual = r2(Number(r.total ?? 0));
  const targetPrice = r2(unidades.filter((u) => u.gestionada).reduce((a, u) => a + u.precio, 0));
  const nuevoTotal = full ? totalActual : r2(Math.max(0, totalActual - targetPrice));
  const importeSugerido = full ? available : r2(unidades.filter((u) => u.gestionada).reduce((a, u) => a + u.abonoAsignado, 0));
  const importeMin = full ? available : r2(Math.max(0, available - nuevoTotal));
  const importeMax = available;

  const horasParaIngreso = (r.expectedCheckInAt.getTime() - Date.now()) / 3_600_000;
  const pen = penaltyFor(kind, cfg, horasParaIngreso);
  const penalidad = { pct: pen.pct, base: full ? totalActual : targetPrice, motivo: pen.motivo };
  const retencionSugerida = proposedRetention({ penalidad }, importeSugerido);
  // FASE 2 · texto congelado en la reserva (completo); reservas previas sin texto → el de Políticas vigente.
  const terms = frozenTexts(r, parsePolicySnapshot(r.policySnapshot));
  const politicaTexto = kind === 'NO_SHOW' ? (terms.noShow || cfg.cancelacion.textoNoShow || null) : (terms.cancelacion || cfg.cancelacion.textoCancelacion || null);

  return {
    target,
    p: {
      tipo: kind, tipoLabel: KIND_LABEL[kind], alcance: full ? 'TOTAL' : 'PARCIAL', unidades,
      totalActual, nuevoTotal, recibido: received, yaGestionado: settled, acreditado: r2(applied), disponible: available, porVerificar,
      importeSugerido, importeMin, importeMax, repartoPersonalizado: cfg.repartoAbono.permitirPersonalizado,
      penalidad, retencionSugerida, devolucionSugerida: r2(importeSugerido - retencionSugerida),
      tratamientos: { total: cfg.devoluciones.permitirTotal, parcial: cfg.devoluciones.permitirParcial, sinDevolucion: cfg.devoluciones.permitirSinDevolucion },
      politicaTexto, requiereMotivo: true, puedeAprobar: canApprove(scope), horasParaIngreso: Math.round(horasParaIngreso * 10) / 10,
    },
  };
}

/** Egreso de caja de una devolución (efectivo: solo la caja del usuario y con su confirmación). */
async function refundMovement(scope: RequestScope, branchId: string, opts: { amount: number; method: string; reference: string | null; note: string | null; confirmoEfectivo?: boolean | null; concept: string }): Promise<{ mv: RefundMovement; cajaNumero: number | null }> {
  if (!PAYMENT_METHOD_LABELS[opts.method] || opts.method === 'WALLET' || opts.method === 'VUELTO' || opts.method === 'RESERVA') throw new ValidationError('Medio de devolución inválido.');
  if (requiresReference(opts.method) && !(opts.reference ?? '').trim()) throw new ValidationError(PAYMENT_REFERENCE_REQUIRED.replace('pagos', 'devoluciones'));
  const open = await cashRepository.findOpen(branchId);
  if (!open) throw new ConflictError('No hay caja abierta. Abre un turno de caja para registrar la devolución, o déjala pendiente de devolver.');
  if (opts.method === 'CASH') {
    if (open.openedByUserId !== scope.userId) {
      const who = (await cashRepository.userNames([open.openedByUserId])).get(open.openedByUserId) ?? 'otro usuario';
      throw new ConflictError(`El efectivo solo sale de la caja de quien la tiene abierta (${who}). Debe registrar la devolución esa persona, o déjala pendiente de devolver.`);
    }
    if (!opts.confirmoEfectivo) throw new ValidationError('Confirma que entregas el efectivo de tu caja al cliente.');
  }
  return {
    cajaNumero: open.number ?? null,
    mv: {
      cashSessionId: open.id, branchId, amount: opts.amount, concept: opts.concept, method: opts.method,
      reference: opts.reference?.trim() || null, note: opts.note?.trim() || null, category: 'DEVOLUCION', createdByUserId: scope.userId,
    },
  };
}

export const reservationSettlementService = {
  async preview(scope: RequestScope, id: string, q: { tipo: SettlementKind; rooms?: string[] }) {
    const branchId = requireActiveBranch(scope);
    const r = await loadReservation(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    return (await buildProposal(scope, r, cfg, q.tipo, q.rooms)).p;
  },

  async settle(scope: RequestScope, id: string, dto: SettleReservationDto) {
    const branchId = requireActiveBranch(scope);
    const r = await loadReservation(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const { p, target } = await buildProposal(scope, r, cfg, dto.tipo, dto.rooms);
    if (p.porVerificar > EPS) throw new ConflictError('Tiene pagos por verificar. Verifícalos o anula el registro en «Conciliaciones y devoluciones» antes de gestionar la reserva: no se calcula una devolución sobre dinero no comprobado.');

    const motivo = dto.motivo.trim();
    if (motivo.length < 3) throw new ValidationError('Indica el motivo.');
    const exceptions: string[] = [];

    // Importe gestionado (lo que deja de respaldar a la reserva / a las habitaciones canceladas).
    let affected = p.importeSugerido;
    if (p.alcance === 'PARCIAL' && dto.importeGestionado != null) {
      affected = r2(dto.importeGestionado);
      if (affected < p.importeMin - EPS || affected > p.importeMax + EPS) {
        throw new ValidationError(`El abono de las habitaciones canceladas debe estar entre S/ ${p.importeMin.toFixed(2)} y S/ ${p.importeMax.toFixed(2)} (lo que quede no puede superar el nuevo total).`);
      }
      if (Math.abs(affected - p.importeSugerido) > EPS && !cfg.repartoAbono.permitirPersonalizado) {
        exceptions.push(`abono asignado distinto del proporcional (S/ ${p.importeSugerido.toFixed(2)})`);
      }
    }
    const retener = r2(dto.retener);
    const devolver = r2(dto.devolver);
    if (retener < 0 || devolver < 0) throw new ValidationError('Los importes no pueden ser negativos.');
    if (Math.abs(retener + devolver - affected) > EPS) {
      throw new ValidationError(`Lo retenido y lo devuelto deben sumar S/ ${affected.toFixed(2)} (dinero recibido disponible de lo que se gestiona).`);
    }
    const propuesta = proposedRetention(p, affected);
    if (Math.abs(retener - propuesta) > EPS) exceptions.push(`retención distinta de la propuesta por la política (S/ ${propuesta.toFixed(2)})`);
    const treatment = affected <= EPS ? 'SIN_DINERO' : devolver <= EPS ? 'SIN_DEVOLUCION' : retener <= EPS ? 'DEVOLUCION_TOTAL' : 'DEVOLUCION_PARCIAL';
    if (treatment === 'SIN_DEVOLUCION' && !cfg.devoluciones.permitirSinDevolucion) exceptions.push('«Sin devolución» no está habilitado en Políticas');
    if (treatment === 'DEVOLUCION_TOTAL' && !cfg.devoluciones.permitirTotal) exceptions.push('la devolución total no está habilitada en Políticas');
    if (treatment === 'DEVOLUCION_PARCIAL' && !cfg.devoluciones.permitirParcial) exceptions.push('la devolución parcial no está habilitada en Políticas');
    if (exceptions.length && !canApprove(scope)) {
      throw new ForbiddenError(`Esta gestión se aparta de la política y requiere permiso de aprobación: ${exceptions.join('; ')}.`);
    }

    // Devolución: ahora (egreso de caja en la misma operación) o pendiente (sin egreso).
    const codigo = r.code ?? `R-${r.id.slice(0, 6)}`;
    const cliente = r.contactName ?? r.guestName ?? 'Cliente';
    let refund: Parameters<typeof repo.apply>[0]['refund'] = null;
    let cajaNumero: number | null = null;
    if (devolver > EPS) {
      if (!dto.devolucion) throw new ValidationError('Indica cómo se devuelve el dinero (devolver ahora o dejar pendiente).');
      const d = dto.devolucion;
      let movement: RefundMovement | null = null;
      if (d.modo === 'AHORA') {
        const out = await refundMovement(scope, branchId, {
          amount: devolver, method: d.medio, reference: d.operacion ?? null, note: d.nota ?? null, confirmoEfectivo: d.confirmoEfectivo,
          concept: `Devolución · Reserva ${codigo} · ${cliente} · ${KIND_LABEL[dto.tipo].toLowerCase()}`,
        });
        movement = out.mv;
        cajaNumero = out.cajaNumero;
      } else if (!PAYMENT_METHOD_LABELS[d.medio] || ['WALLET', 'VUELTO', 'RESERVA'].includes(d.medio)) {
        throw new ValidationError('Medio de devolución inválido.');
      }
      refund = { amount: devolver, method: d.medio, reference: d.operacion?.trim() || null, note: d.nota?.trim() || null, movement };
    }

    const full = p.alcance === 'TOTAL';
    const unitsJson = JSON.stringify(p.unidades.filter((u) => u.gestionada).map((u) => ({ id: u.id, label: u.label, price: u.precio, abono: u.abonoAsignado })));
    // FASE 2 · la política de la reserva es la CONGELADA al contratar (si existe); los % aplicados siguen
    // siendo los de la propuesta (sin cambio en la lógica de penalidades).
    const frozen = parsePolicySnapshot(r.policySnapshot);
    const policySnapshot = JSON.stringify({
      penalidadPct: cfg.cancelacion.penalidadPct, ventanaSinPenalidadHoras: cfg.cancelacion.ventanaSinPenalidadHoras,
      noShowPenalidadPct: cfg.cancelacion.noShowPenalidadPct, devoluciones: cfg.devoluciones, repartoPersonalizado: cfg.repartoAbono.permitirPersonalizado,
      texto: p.politicaTexto, horasParaIngreso: p.horasParaIngreso,
      fuente: frozen && !frozen.parcial ? 'RESERVA' : 'VIGENTE',
      politicaReserva: frozen?.politica ?? (r.policyName ? { nombre: r.policyName, version: r.policyVersion } : null),
      condicionesContratadas: frozen?.cancelacion ?? null,
      congeladaAt: frozen && !frozen.parcial ? frozen.frozenAt : null,
    });
    const res = await repo.apply({
      reservationId: id, branchId, userId: scope.userId, unitIds: target.map((u) => u.id),
      newStatus: full ? STATUS_BY_KIND[dto.tipo] : null, totalAfter: p.nuevoTotal, applied: p.acreditado,
      notes: full ? `${KIND_LABEL[dto.tipo]}: ${motivo}` : null,
      settlement: {
        kind: dto.tipo, scope: p.alcance, units: unitsJson, reason: motivo, observations: dto.observaciones?.trim() || null,
        totalBefore: p.totalActual, totalAfter: p.nuevoTotal, affected, retained: retener, refund: devolver, proposedRetained: propuesta,
        penaltyPct: p.penalidad.pct, penaltyBase: p.penalidad.base, treatment, exception: exceptions.length > 0,
        exceptionNote: exceptions.length ? `${exceptions.join('; ')}${dto.notaExcepcion?.trim() ? ` · ${dto.notaExcepcion.trim()}` : ''}` : null,
        policySnapshot,
      },
      refund,
    });

    const hab = full ? 'toda la reserva' : `${target.length} hab. (${p.unidades.filter((u) => u.gestionada).map((u) => u.label).join(', ')})`;
    const dinero = affected > EPS
      ? ` · gestionado S/ ${affected.toFixed(2)}: retenido S/ ${retener.toFixed(2)}, devolución S/ ${devolver.toFixed(2)}${devolver > EPS ? (refund?.movement ? ` realizada (${PAYMENT_METHOD_LABELS[refund.method] ?? refund.method}, Caja ${cajaNumero ?? ''})` : ' pendiente de devolver') : ''}`
      : '';
    void recordActivity(scope, {
      activity: 'RESERVATION_CANCEL', area: 'RESERVAS', entityId: id, reference: `Reserva ${codigo}`,
      detail: `${KIND_LABEL[dto.tipo]} · ${hab}${dinero} · ${TREATMENT_LABEL[treatment]}${exceptions.length ? ' · EXCEPCIÓN aprobada' : ''} · Motivo: ${motivo}`,
      meta: { reservationId: id, settlementId: res.settlementId, refundId: res.refundId, cashMovementId: res.cashMovementId, kind: dto.tipo, scope: p.alcance, affected, retained: retener, refund: devolver, treatment, exception: exceptions },
    });
    // FASE 2 · aviso al cliente desde el servidor (plantilla de WhatsApp › Mensajes; idempotente por gestión).
    const whatsapp = await reservationWaEvents.onSettled(id, res.settlementId, dto.tipo, scope.userId);
    return {
      settlementId: res.settlementId,
      refundId: res.refundId,
      devolucion: devolver > EPS ? (refund?.movement ? 'REALIZADA' : 'PENDIENTE') : null,
      notificar: cfg.notificaciones.cancelacion,
      whatsapp,
    };
  },

  /** Ejecuta una devolución pendiente (egreso real de caja). */
  async executeRefund(scope: RequestScope, refundId: string, dto: ExecuteRefundDto) {
    const branchId = requireActiveBranch(scope);
    const rf = await repo.findRefund(refundId);
    if (!rf || rf.branchId !== branchId) throw new NotFoundError('Devolución no encontrada');
    if (rf.status !== 'PENDIENTE') throw new ConflictError(REFUND_ALREADY);
    const r = await reservationsRepository.findById(rf.reservationId);
    const codigo = r?.code ?? `R-${rf.reservationId.slice(0, 6)}`;
    const cliente = r?.contactName ?? r?.guestName ?? 'Cliente';
    const amount = Number(rf.amount);
    const { mv, cajaNumero } = await refundMovement(scope, branchId, {
      amount, method: dto.medio, reference: dto.operacion ?? null, note: dto.nota ?? rf.note, confirmoEfectivo: dto.confirmoEfectivo,
      concept: `Devolución · Reserva ${codigo} · ${cliente}`,
    });
    const movId = await repo.executeRefund(refundId, scope.userId, mv);
    if (!movId) throw new ConflictError(REFUND_ALREADY);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: rf.reservationId, reference: `Reserva ${codigo}`,
      detail: `Devolución realizada S/ ${amount.toFixed(2)} (${PAYMENT_METHOD_LABELS[dto.medio] ?? dto.medio}${mv.reference ? ` · op. ${mv.reference}` : ''}) · egreso en Caja ${cajaNumero ?? ''}${dto.medio === 'CASH' ? ' · efectivo entregado' : ' · no afecta el efectivo del cajón'}`,
      meta: { refundId, settlementId: rf.settlementId, amount, method: dto.medio, cashMovementId: movId },
    });
    return { ok: true, cashMovementId: movId };
  },

  /** Historial de gestiones y devoluciones de una reserva (para el detalle). */
  async history(branchId: string, reservationId: string) {
    const [sets, refunds] = await repo.listByReservation(reservationId);
    const userIds = new Set<string>();
    for (const s of sets) if (s.createdByUserId) userIds.add(s.createdByUserId);
    for (const f of refunds) { if (f.createdByUserId) userIds.add(f.createdByUserId); if (f.executedByUserId) userIds.add(f.executedByUserId); }
    const names = userIds.size ? await cashRepository.userNames([...userIds]) : new Map<string, string>();
    void branchId;
    return sets.map((s) => ({
      id: s.id, tipo: s.kind, tipoLabel: ANY_KIND_LABEL[s.kind] ?? s.kind, alcance: s.scope,
      transferido: Number(s.transferred), anticipoId: s.advanceId,
      unidades: s.units ? (JSON.parse(s.units) as { id: string; label: string; price: number; abono: number }[]) : [],
      motivo: s.reason, observaciones: s.observations, totalAntes: Number(s.totalBefore), totalDespues: Number(s.totalAfter),
      recibido: Number(s.received), gestionado: Number(s.affected), retenido: Number(s.retained), devolucion: Number(s.refund),
      retencionPropuesta: Number(s.proposedRetained), penalidadPct: Number(s.penaltyPct), tratamiento: s.treatment, tratamientoLabel: TREATMENT_LABEL[s.treatment] ?? s.treatment,
      excepcion: s.exception, notaExcepcion: s.exceptionNote, fecha: s.createdAt.toISOString(), usuario: s.createdByUserId ? names.get(s.createdByUserId) ?? null : null,
      devoluciones: refunds.filter((f) => f.settlementId === s.id).map((f) => ({
        id: f.id, importe: Number(f.amount), medio: f.method, medioLabel: f.method ? PAYMENT_METHOD_LABELS[f.method] ?? f.method : null, estado: f.status,
        operacion: f.reference, realizadaAt: f.executedAt?.toISOString() ?? null, realizadaPor: f.executedByUserId ? names.get(f.executedByUserId) ?? null : null,
      })),
    }));
  },

  /** Resumen financiero de reservas en un rango: adelantos, devoluciones y penalidades por separado. */
  async moneySummary(scope: RequestScope, q: { desde?: string; hasta?: string }) {
    const branchId = requireActiveBranch(scope);
    // Por defecto: el mes en curso en hora de Lima (UTC−5, sin horario de verano).
    const lima = new Date(Date.now() - 5 * 3_600_000);
    const from = q.desde ? new Date(q.desde) : new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), 1, 5));
    const to = q.hasta ? new Date(q.hasta) : new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth() + 1, 1, 5));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new ValidationError('Rango de fechas inválido.');
    return { desde: from.toISOString(), hasta: to.toISOString(), ...(await repo.moneySummary(branchId, from, to)) };
  },
};
