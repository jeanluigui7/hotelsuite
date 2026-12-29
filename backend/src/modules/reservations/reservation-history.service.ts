import type { RequestScope } from '../../shared/context';
import { NotFoundError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { reservationHistoryRepository as repo } from './reservation-history.repository';

/**
 * FASE 2 · Historial real de una reserva (GET /reservations/:id/history).
 *
 * Solo eventos que ocurrieron (nada inventado):
 * - Bitácora (ActivityLog): creación, modificaciones, pagos registrados/verificados/conciliados/anulados,
 *   confirmación, asignaciones, gestiones (cancelación / No show / tentativa vencida), devoluciones,
 *   reprogramaciones, envíos y avisos manuales, check-in/check-out de sus estancias y eventos de sus
 *   anticipos. Cada evento conserva el usuario que lo hizo.
 * - Documentos emitidos (ReservationDocument), con versión y si es definitivo.
 * - Mensajes de WhatsApp de la reserva (WaMessage sourceRef `reservation:<id>`) con su estado real.
 * - Avisos que no generaron mensaje propio (enlace wa.me abierto o sin teléfono).
 */
export type HistoryType =
  | 'CREACION' | 'MODIFICACION' | 'CONFIRMACION' | 'PAGO' | 'PAGO_VERIFICADO' | 'PAGO_CONCILIADO' | 'PAGO_ANULADO'
  | 'ASIGNACION' | 'CANCELACION' | 'DEVOLUCION' | 'REPROGRAMACION' | 'ENVIO' | 'AVISO' | 'WHATSAPP' | 'DOCUMENTO'
  | 'CHECK_IN' | 'CHECK_OUT' | 'ANULACION_CHECK_IN' | 'CAMBIO_HABITACION' | 'ANTICIPO' | 'OTRO';

export interface HistoryItem {
  id: string;
  at: string;
  type: HistoryType;
  title: string;
  detail: string | null;
  userName: string | null;
  amount: number | null;
  /** Estado real cuando aplica (WhatsApp: ENVIADO/ENTREGADO/LEIDO/FALLIDO/PENDIENTE/SIMULADO; avisos). */
  status: string | null;
  source: 'BITACORA' | 'DOCUMENTO' | 'WHATSAPP' | 'AVISO';
}

type Meta = Record<string, unknown>;
const parseMeta = (raw: string | null): Meta => {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Meta) : {};
  } catch {
    return {};
  }
};
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && !Number.isNaN(Number(v)) ? Number(v) : null);

/** Clasifica un evento de la bitácora (tipo + título en español). */
/** Spanish titles for stay/cash activities linked to the reservation (never show raw English codes). */
const OTHER_ACTIVITY_LABEL: Record<string, string> = {
  DEBT_PAYMENT: 'Pago de saldo de la estadía',
  STAY_PAYMENT: 'Pago de la estadía',
  STAY_RENEW: 'Renovación de la estadía',
  STAY_RENEWAL: 'Renovación de la estadía',
  STAY_EXTEND: 'Ampliación de la estadía',
  EARLY_CHECKIN: 'Early check-in',
  LATE_CHECKOUT: 'Late check-out',
  SALE_CREATE: 'Venta registrada',
  SALE_VOID: 'Venta anulada',
  REFUND: 'Devolución',
  ADVANCE_CREATE: 'Anticipo registrado',
  ADVANCE_APPLY: 'Anticipo aplicado',
  ADVANCE_REFUND: 'Devolución de anticipo',
  CASH_IN: 'Ingreso de caja',
  CASH_OUT: 'Egreso de caja',
  RENEWAL: 'Renovación de la estadía',
  RENEWAL_VOID: 'Renovación anulada',
  TARIFA_PERSONALIZADA: 'Tarifa personalizada aplicada',
  BENEFIT_EXPIRED: 'Servicio incluido no utilizado',
};

function classifyLog(activity: string, detail: string, meta: Meta, isAdvance: boolean): { type: HistoryType; title: string; amount: number | null } {
  const amount = numOrNull(meta.amount);
  switch (activity) {
    case 'RESERVATION_CREATE':
      return { type: 'CREACION', title: 'Reserva creada', amount: numOrNull(meta.paid) };
    case 'RESERVATION_CANCEL':
      if (meta.settlementId || meta.kind) {
        const kind = String(meta.kind ?? '');
        const title = kind === 'NO_SHOW' ? 'No show registrado' : kind === 'TENTATIVA_VENCIDA' ? 'Tentativa vencida' : kind === 'CANCELACION_HOSPEDAJE' ? 'Cancelación por el hospedaje' : 'Cancelación de la reserva';
        return { type: 'CANCELACION', title, amount: numOrNull(meta.affected) };
      }
      return { type: 'CANCELACION', title: detail.startsWith('Reserva eliminada') ? 'Reserva eliminada' : 'Reserva cancelada', amount: null };
    case 'RESERVATION_SHARE':
      return meta.evento
        ? { type: 'AVISO', title: 'Aviso al cliente', amount: null }
        : { type: 'ENVIO', title: 'Documento compartido', amount: null };
    case 'CHECK_IN':
      return { type: 'CHECK_IN', title: 'Llegada confirmada (check-in)', amount: numOrNull(meta.prepaidApplied) };
    case 'CHECK_OUT':
      return { type: 'CHECK_OUT', title: 'Salida (check-out)', amount: null };
    case 'CHECKIN_VOID':
      return { type: 'ANULACION_CHECK_IN', title: 'Check-in anulado', amount: null };
    case 'CHECKOUT_REVERT':
      return { type: 'CHECK_OUT', title: 'Check-out revertido', amount: null };
    case 'ROOM_CHANGE':
      return { type: 'CAMBIO_HABITACION', title: 'Cambio de habitación', amount: null };
    case 'RESERVATION_UPDATE': {
      const pre = isAdvance ? 'Anticipo · ' : '';
      if (meta.paymentId) {
        if (meta.motivo) return { type: 'PAGO_ANULADO', title: `${pre}Registro de pago anulado`, amount };
        if (meta.cashMovementId) return { type: 'PAGO_CONCILIADO', title: `${pre}Pago conciliado con Caja`, amount };
        return { type: 'PAGO_VERIFICADO', title: `${pre}Pago verificado`, amount };
      }
      if (meta.refundId) return { type: 'DEVOLUCION', title: 'Devolución realizada', amount };
      if (meta.rescheduleId) return { type: 'REPROGRAMACION', title: meta.settlementId ? 'Reprogramada sin fecha (saldo a favor)' : 'Reprogramada', amount: numOrNull(meta.amount) };
      if (meta.unitId) return { type: 'ASIGNACION', title: meta.roomId ? 'Habitación asignada' : 'Número de habitación retirado', amount: null };
      if (amount != null && meta.method) return { type: 'PAGO', title: meta.porVerificar ? 'Pago registrado por verificar' : 'Pago recibido', amount };
      if (detail.startsWith('Reserva confirmada')) return { type: 'CONFIRMACION', title: 'Reserva confirmada', amount: null };
      if (detail.startsWith('Reserva →')) return { type: 'MODIFICACION', title: 'Cambio de estado', amount: null };
      return { type: 'MODIFICACION', title: 'Reserva modificada', amount: null };
    }
    default:
      if (isAdvance) return { type: 'ANTICIPO', title: 'Anticipo', amount };
      if (activity === 'DEBT_PAYMENT' && /^prepago/i.test(detail)) return { type: 'OTRO', title: 'Anticipo de la reserva aplicado a la estadía', amount };
      if (OTHER_ACTIVITY_LABEL[activity]) return { type: 'OTRO', title: OTHER_ACTIVITY_LABEL[activity], amount };
      return { type: 'OTRO', title: activity.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()), amount };
  }
}

const DOC_LABEL: Record<string, string> = { TENTATIVA: 'Constancia de tentativa', CONFIRMACION: 'Confirmación de reserva' };
const WA_STATUS: Record<string, string> = {
  PENDING: 'PENDIENTE', PROCESSING: 'PENDIENTE', SIMULATED: 'SIMULADO', SENT: 'ENVIADO', DELIVERED: 'ENTREGADO', READ: 'LEIDO', FAILED: 'FALLIDO', CANCELLED: 'CANCELADO',
};
const WA_STATUS_LABEL: Record<string, string> = {
  PENDIENTE: 'pendiente de envío', SIMULADO: 'simulado (WhatsApp no conectado)', ENVIADO: 'enviado', ENTREGADO: 'entregado', LEIDO: 'leído', FALLIDO: 'falló el envío', CANCELADO: 'cancelado',
};
const NOTICE_LABEL: Record<string, string> = { RECORDATORIO: 'Recordatorio de llegada', PAGO_PENDIENTE: 'Pago pendiente', RETRASO: 'Llegada retrasada' };
const NOTICE_STATUS_LABEL: Record<string, string> = {
  ENLACE_ABIERTO: 'enlace wa.me abierto (respaldo manual, no confirma el envío)', SIN_TELEFONO: 'sin teléfono del responsable', FALLIDO: 'falló el envío', EN_COLA: 'en cola', ENVIADO: 'enviado',
};
const eventLabel = (key: string | null): string => {
  if (!key) return 'Mensaje';
  const resv: Record<string, string> = {
    RESERVATION_TENTATIVE: 'Reserva tentativa', RESERVATION_INSUFFICIENT: 'Abono insuficiente', RESERVATION_CONFIRMED: 'Reserva confirmada con anticipo',
    RESERVATION_PAID: 'Reserva pagada', RESERVATION_RESCHEDULED: 'Reprogramación', RESERVATION_CANCELLED: 'Cancelación', RESERVATION_NOSHOW: 'No show',
  };
  if (resv[key]) return resv[key];
  return key.replace(/^RESV_?/, '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
};
const clip = (s: string | null | undefined, n = 220): string | null => {
  const t = (s ?? '').trim();
  return t ? (t.length > n ? `${t.slice(0, n - 1)}…` : t) : null;
};

export const reservationHistoryService = {
  async history(scope: RequestScope, reservationId: string): Promise<HistoryItem[]> {
    const branchId = requireActiveBranch(scope);
    const resv = await repo.findHeader(reservationId);
    if (!resv || resv.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');

    const { advanceIds, stayIds } = await repo.relatedIds(branchId, reservationId);
    const [logs, docs, msgs, notices] = await Promise.all([
      repo.activityLogs(branchId, reservationId, advanceIds, stayIds),
      repo.documents(reservationId),
      repo.waMessages(branchId, reservationId),
      repo.noticesWithoutMessage(reservationId),
    ]);

    const userIds = new Set<string>();
    for (const l of logs) if (l.userId) userIds.add(l.userId);
    for (const m of msgs) if (m.sentByUserId) userIds.add(m.sentByUserId);
    for (const n of notices) if (n.createdByUserId) userIds.add(n.createdByUserId);
    const names = await repo.userNames([...userIds]);
    const advanceSet = new Set(advanceIds);

    const items: HistoryItem[] = [];
    for (const l of logs) {
      const meta = parseMeta(l.metaJson);
      const detail = l.detail ?? l.summary ?? '';
      const c = classifyLog(l.activity ?? '', detail, meta, !!l.entityId && advanceSet.has(l.entityId));
      items.push({
        id: `log:${l.id}`,
        at: l.createdAt.toISOString(),
        type: c.type,
        title: c.title,
        detail: detail || null,
        userName: (l.userId ? names.get(l.userId) : null) ?? l.userEmail ?? null,
        amount: c.amount,
        status: null,
        source: 'BITACORA',
      });
    }
    for (const d of docs) {
      items.push({
        id: `doc:${d.id}`,
        at: d.issuedAt.toISOString(),
        type: 'DOCUMENTO',
        title: `Documento emitido: ${DOC_LABEL[d.type] ?? d.type}`,
        detail: `Versión ${d.version}${d.final ? ' · definitivo' : ''}${d.current ? ' · vigente' : ' · sustituido por una versión posterior'}`,
        userName: null,
        amount: null,
        status: d.current ? 'VIGENTE' : 'SUSTITUIDO',
        source: 'DOCUMENTO',
      });
    }
    for (const m of msgs) {
      const st = WA_STATUS[m.status] ?? m.status;
      const extra = st === 'FALLIDO' && m.lastError ? ` · ${clip(m.lastError, 120)}` : '';
      items.push({
        id: `wa:${m.id}`,
        at: m.createdAt.toISOString(),
        type: 'WHATSAPP',
        title: `WhatsApp: ${eventLabel(m.eventKey)}`,
        detail: `${m.toPhone ? `A ${m.toPhone} · ` : ''}${WA_STATUS_LABEL[st] ?? st}${m.attempts > 1 ? ` · ${m.attempts} intentos` : ''}${extra}${m.body ? ` — ${clip(m.body, 160)}` : ''}`,
        userName: m.sentByUserId ? names.get(m.sentByUserId) ?? null : m.origin === 'AUTO' ? 'Automático' : null,
        amount: null,
        status: st,
        source: 'WHATSAPP',
      });
    }
    for (const n of notices) {
      items.push({
        id: `notice:${n.id}`,
        at: n.createdAt.toISOString(),
        type: 'AVISO',
        title: `Aviso: ${NOTICE_LABEL[n.kind] ?? n.kind}`,
        detail: `${NOTICE_STATUS_LABEL[n.status] ?? n.status}${n.auto ? ' · automático' : ''}${n.detail ? ` · ${clip(n.detail, 160)}` : ''}`,
        userName: n.createdByUserId ? names.get(n.createdByUserId) ?? null : n.auto ? 'Automático' : null,
        amount: null,
        status: n.status,
        source: 'AVISO',
      });
    }
    return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  },
};
