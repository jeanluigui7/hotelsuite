import type { RequestScope } from '../../shared/context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { canApprove } from './payment-verification';
import { requireActiveBranch } from '../../shared/scope';
import { PAYMENT_METHOD_LABELS } from '../../shared/payments';
import { recordActivity } from '../activity-log/activity.emitter';
import { cashRepository } from '../cash/cash.repository';
import { paymentReconciliationRepository as repo, type PaymentSource } from './payment-reconciliation.repository';
import { reservationCashService } from './reservation-cash.service';
import { reservationCashRepository } from './reservation-cash.repository';
import { reservationsService } from './reservations.service';
import { reservationSettlementRepository } from './reservation-settlement.repository';
import type { ConciliatePaymentDto, VoidPaymentDto } from './reservations.schema';

/**
 * R1-B4 · Bandeja «Por conciliar»: pagos de reserva y anticipos que están POR VERIFICAR o
 * VERIFICADOS SIN CAJA. Conciliación siempre manual (nunca al abrir turno), sin movimientos
 * retroactivos: el movimiento de caja nace con la fecha en que se concilia (así los reportes
 * diarios/semanales/mensuales, que leen la caja, lo cuentan una sola vez), y el pago conserva su
 * fecha original, la de verificación y la de conciliación.
 */
const r2 = (n: number): number => Math.round(n * 100) / 100;
const limaDate = (d: Date): string => d.toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: '2-digit' });
const ALREADY = 'Otro usuario ya resolvió este pago. Actualiza la bandeja.';

type TrayItem = {
  source: PaymentSource;
  id: string;
  parentId: string;
  codigo: string;
  cliente: string;
  importe: number;
  medio: string;
  medioLabel: string;
  efectivo: boolean;
  operacion: string | null;
  destino: string | null;
  observacion: string | null;
  fecha: string;
  estado: 'POR_VERIFICAR' | 'VERIFICADO';
  verificadoAt: string | null;
  verificadoPor: string | null;
  registradoPor: string | null;
  antiguedadHoras: number;
  /** FASE 2 · POR_VERIFICAR | POR_CONFIRMAR_CAJA (efectivo esperando al dueño de la caja abierta) | VERIFICADO_SIN_CAJA. */
  estadoCaja: 'POR_VERIFICAR' | 'POR_CONFIRMAR_CAJA' | 'VERIFICADO_SIN_CAJA';
  porConfirmar: { cajaNumero: number | null; responsable: string | null } | null;
  /** Motivo del rechazo del responsable de caja (si rechazó la recepción). */
  rechazo: string | null;
  recibidoPor: string | null;
};

function parseSource(raw: string): PaymentSource {
  const s = raw.toUpperCase();
  if (s === 'RESERVA' || s === 'ANTICIPO') return s;
  throw new ValidationError('Origen de pago inválido.');
}

/** Pago normalizado (reserva o anticipo) con lo necesario para validar y conciliar. */
async function loadPayment(branchId: string, source: PaymentSource, id: string) {
  if (source === 'RESERVA') {
    const p = await repo.findReservationPayment(id);
    if (!p || p.reservation.branchId !== branchId) throw new NotFoundError('Pago no encontrado');
    return {
      source, id, parentId: p.reservationId, kind: p.kind, verification: p.verification, conciliated: p.conciliated,
      amount: Number(p.amount), method: p.method, reference: p.reference, note: p.note, paidAt: p.paidAt,
      verifiedAt: p.verifiedAt, verifiedByUserId: p.verifiedByUserId, applied: 0,
      code: p.reservation.code ?? `R-${p.reservationId.slice(0, 6)}`, client: p.reservation.contactName ?? p.reservation.guestName ?? 'Cliente',
      label: `Reserva ${p.reservation.code ?? p.reservationId.slice(0, 6)}`,
    };
  }
  const a = await repo.findAdvance(id);
  if (!a || a.branchId !== branchId) throw new NotFoundError('Anticipo no encontrado');
  return {
    source, id, parentId: a.id, kind: 'RECIBIDO', verification: a.verification, conciliated: a.conciliated,
    amount: Number(a.amount), method: a.method ?? 'CASH', reference: a.reference, note: a.note, paidAt: a.createdAt,
    verifiedAt: a.verifiedAt, verifiedByUserId: a.verifiedByUserId, applied: Number(a.applied),
    code: a.code ?? `A-${a.id.slice(0, 6)}`, client: a.clientName, label: `Anticipo ${a.code ?? a.id.slice(0, 6)}`,
  };
}

export const paymentReconciliationService = {
  async list(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [rps, ads, open, refunds] = await Promise.all([repo.listReservationPending(branchId), repo.listAdvancePending(branchId), cashRepository.findOpen(branchId), reservationSettlementRepository.listPendingRefunds(branchId)]);
    const userIds = new Set<string>();
    for (const f of refunds) if (f.createdByUserId) userIds.add(f.createdByUserId);
    for (const x of [...rps, ...ads]) {
      if (x.verifiedByUserId) userIds.add(x.verifiedByUserId);
      if (x.createdByUserId) userIds.add(x.createdByUserId);
      if (x.receivedByUserId) userIds.add(x.receivedByUserId);
    }
    if (open?.openedByUserId) userIds.add(open.openedByUserId);
    const pendSessions = await reservationCashRepository.sessionsInfo([...rps, ...ads].map((x) => x.pendingCashSessionId ?? '').filter(Boolean));
    for (const ses of pendSessions.values()) userIds.add(ses.openedByUserId);
    const names = await cashRepository.userNames([...userIds]);
    const now = Date.now();
    type Row = { verifiedByUserId: string | null; createdByUserId: string | null; verifiedAt: Date | null; verification: string; method: string | null; reference: string | null; destination: string | null; note: string | null; cashConfirmState: string | null; pendingCashSessionId: string | null; receivedByUserId: string | null; regularizationReason: string | null };
    const item = (x: Row, base: Omit<TrayItem, 'medio' | 'medioLabel' | 'efectivo' | 'operacion' | 'destino' | 'observacion' | 'estado' | 'verificadoAt' | 'verificadoPor' | 'registradoPor' | 'antiguedadHoras' | 'estadoCaja' | 'porConfirmar' | 'rechazo' | 'recibidoPor'>): TrayItem => {
      const medio = x.method ?? 'CASH';
      // FASE 2 · efectivo esperando la confirmación del dueño de una caja que sigue ABIERTA; si esa caja
      // ya cerró (o el dueño rechazó la recepción) vuelve a ser «verificado sin caja».
      const pendSes = x.cashConfirmState === 'PENDIENTE' && x.pendingCashSessionId ? pendSessions.get(x.pendingCashSessionId) : undefined;
      const porConfirmar = pendSes && pendSes.status === 'OPEN' ? { cajaNumero: pendSes.number, responsable: names.get(pendSes.openedByUserId) ?? null } : null;
      return {
        estadoCaja: x.verification === 'POR_VERIFICAR' ? 'POR_VERIFICAR' : porConfirmar ? 'POR_CONFIRMAR_CAJA' : 'VERIFICADO_SIN_CAJA',
        porConfirmar,
        rechazo: x.cashConfirmState === 'RECHAZADO' ? x.regularizationReason : null,
        recibidoPor: x.receivedByUserId ? names.get(x.receivedByUserId) ?? null : null,
        ...base,
        medio, medioLabel: PAYMENT_METHOD_LABELS[medio] ?? medio, efectivo: medio === 'CASH',
        operacion: x.reference, destino: x.destination, observacion: x.note,
        estado: x.verification === 'POR_VERIFICAR' ? 'POR_VERIFICAR' : 'VERIFICADO',
        verificadoAt: x.verifiedAt?.toISOString() ?? null,
        verificadoPor: x.verifiedByUserId ? names.get(x.verifiedByUserId) ?? null : null,
        registradoPor: x.createdByUserId ? names.get(x.createdByUserId) ?? null : null,
        antiguedadHoras: Math.max(0, Math.floor((now - new Date(base.fecha).getTime()) / 3_600_000)),
      };
    };
    const items: TrayItem[] = [
      ...rps.map((p) => item(p, {
        source: 'RESERVA', id: p.id, parentId: p.reservationId,
        codigo: p.reservation.code ?? `R-${p.reservationId.slice(0, 6)}`,
        cliente: p.reservation.contactName ?? p.reservation.guestName ?? 'Cliente',
        importe: Number(p.amount), fecha: p.paidAt.toISOString(),
      })),
      ...ads.map((a) => item({ ...a, method: a.method }, {
        source: 'ANTICIPO', id: a.id, parentId: a.id, codigo: a.code ?? `A-${a.id.slice(0, 6)}`, cliente: a.clientName,
        importe: Number(a.amount), fecha: a.createdAt.toISOString(),
      })),
    ].sort((a, b) => a.fecha.localeCompare(b.fecha));
    const sum = (xs: TrayItem[]): number => r2(xs.reduce((s, x) => s + x.importe, 0));
    // R2-A · devoluciones pendientes (aún sin egreso de caja).
    const resvIds = [...new Set(refunds.map((f) => f.reservationId))];
    const setIds = [...new Set(refunds.map((f) => f.settlementId))];
    const { resvs, sets } = await reservationSettlementRepository.refundContext(resvIds, setIds);
    const resvMap = new Map(resvs.map((x) => [x.id, x]));
    const setMap = new Map(sets.map((x) => [x.id, x]));
    const devoluciones = refunds.map((f) => {
      const rv = resvMap.get(f.reservationId);
      const st = setMap.get(f.settlementId);
      const medio = f.method ?? 'CASH';
      return {
        id: f.id, reservationId: f.reservationId, codigo: rv?.code ?? `R-${f.reservationId.slice(0, 6)}`, cliente: rv?.contactName ?? rv?.guestName ?? 'Cliente',
        importe: Number(f.amount), medio, medioLabel: PAYMENT_METHOD_LABELS[medio] ?? medio, efectivo: medio === 'CASH',
        motivo: st?.reason ?? null, tipo: st?.kind ?? null, nota: f.note, fecha: f.createdAt.toISOString(),
        registradoPor: f.createdByUserId ? names.get(f.createdByUserId) ?? null : null,
        antiguedadHoras: Math.max(0, Math.floor((now - f.createdAt.getTime()) / 3_600_000)),
      };
    });
    const porVerificar = items.filter((x) => x.estado === 'POR_VERIFICAR');
    const sinCaja = items.filter((x) => x.estadoCaja === 'VERIFICADO_SIN_CAJA');
    const porConfirmarCaja = items.filter((x) => x.estadoCaja === 'POR_CONFIRMAR_CAJA');
    return {
      items,
      resumen: {
        porVerificar: { n: porVerificar.length, total: sum(porVerificar) },
        sinCaja: { n: sinCaja.length, total: sum(sinCaja), efectivo: sum(sinCaja.filter((x) => x.efectivo)), virtual: sum(sinCaja.filter((x) => !x.efectivo)) },
        porConfirmarCaja: { n: porConfirmarCaja.length, total: sum(porConfirmarCaja) },
        pendientes: items.length + devoluciones.length,
        devolucionesPendientes: { n: devoluciones.length, total: r2(devoluciones.reduce((s, x) => s + x.importe, 0)) },
      },
      devoluciones,
      caja: open
        ? { abierta: true, numero: open.number ?? null, propia: open.openedByUserId === scope.userId, responsable: names.get(open.openedByUserId) ?? null }
        : { abierta: false, numero: null, propia: false, responsable: null },
    };
  },

  /** Cantidad de pendientes (para los contadores de Reservas y Caja). */
  async count(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [rps, ads, dev] = await Promise.all([repo.listReservationPending(branchId), repo.listAdvancePending(branchId), reservationSettlementRepository.pendingRefundsSummary(branchId)]);
    return { pendientes: rps.length + ads.length + dev.n, porVerificar: [...rps, ...ads].filter((x) => x.verification === 'POR_VERIFICAR').length, devoluciones: dev.n };
  },

  /** POR_VERIFICAR → VERIFICADO (el dinero llegó). Recalcula el estado de la reserva (puede confirmarla). */
  async verify(scope: RequestScope, rawSource: string, id: string) {
    const branchId = requireActiveBranch(scope);
    const source = parseSource(rawSource);
    const p = await loadPayment(branchId, source, id);
    if (p.verification === 'ANULADO') throw new ConflictError('El pago está anulado.');
    if (p.verification !== 'POR_VERIFICAR') throw new ConflictError(ALREADY);
    const ok = source === 'RESERVA' ? await repo.verifyReservationPayment(id, p.parentId, scope.userId) : await repo.verifyAdvance(id, scope.userId);
    if (!ok) throw new ConflictError(ALREADY);
    if (source === 'RESERVA') await reservationsService.syncMoneyState(scope, p.parentId);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.parentId, reference: p.label,
      detail: `Pago verificado S/ ${p.amount.toFixed(2)} (${PAYMENT_METHOD_LABELS[p.method] ?? p.method}${p.reference ? ` · op. ${p.reference}` : ''}) del ${limaDate(p.paidAt)} · queda pendiente de conciliar con Caja`,
      meta: { source, paymentId: id, amount: p.amount, method: p.method, paidAt: p.paidAt.toISOString() },
    });
    return { ok: true };
  },

  /**
   * VERIFICADO sin caja → movimiento IN en la caja abierta (manual, nunca automático). FASE 2: el efectivo
   * registrado por quien no es el dueño de la caja pasa a confirmación del dueño (no entra directo a su caja).
   */
  async conciliate(scope: RequestScope, rawSource: string, id: string, dto: ConciliatePaymentDto) {
    return reservationCashService.conciliateOpen(scope, rawSource, id, dto);
  },

  /**
   * Anula un REGISTRO incorrecto (permiso de aprobación + motivo). Solo pagos POR VERIFICAR: el dinero
   * recibido (verificado, con o sin caja) no se anula; su salida es una devolución, que se gestiona aparte.
   */
  async voidPayment(scope: RequestScope, rawSource: string, id: string, dto: VoidPaymentDto) {
    const branchId = requireActiveBranch(scope);
    // Defensa en profundidad (la ruta ya exige operations:approve).
    if (!canApprove(scope)) throw new ForbiddenError('Anular un registro de pago requiere permiso de aprobación.');
    const source = parseSource(rawSource);
    const p = await loadPayment(branchId, source, id);
    if (p.verification === 'ANULADO') throw new ConflictError(ALREADY);
    if (p.verification !== 'POR_VERIFICAR') {
      throw new ConflictError('Este pago figura como dinero recibido y no se puede anular. Si hay que devolver el dinero al cliente, se gestiona como devolución.');
    }
    const motivo = dto.motivo.trim();
    const ok = source === 'RESERVA' ? await repo.voidReservationPayment(id, p.parentId, scope.userId, motivo) : await repo.voidAdvance(id, scope.userId, motivo);
    if (!ok) throw new ConflictError(ALREADY);
    if (source === 'RESERVA') await reservationsService.syncMoneyState(scope, p.parentId);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.parentId, reference: p.label,
      detail: `Registro de pago anulado S/ ${p.amount.toFixed(2)} (${PAYMENT_METHOD_LABELS[p.method] ?? p.method}${p.reference ? ` · op. ${p.reference}` : ''}) del ${limaDate(p.paidAt)} · el dinero no se recibió · Motivo: ${motivo}`,
      meta: { source, paymentId: id, amount: p.amount, method: p.method, motivo },
    });
    return { ok: true };
  },
};
