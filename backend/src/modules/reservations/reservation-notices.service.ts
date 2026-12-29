import { logger } from '../../config/logger';
import { normalizePhone } from '../whatsapp/wa-phone';
import { waMessagingService } from '../whatsapp/wa-messaging.service';
import { reservationsConfigService, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { arrivalState, CARD_LOOKBACK_H, dueKeyOf, dueKinds, LATE_CUTOFF_H, NOTICE_LABEL, toleranceOf, UPCOMING_H, type NoticeKind, type NoticeSubject } from './reservation-notices';
import { reservationNoticesRepository as repo, type NoticeCandidateRow } from './reservation-notices.repository';
import { noticeText } from './reservation-notify.service';
import { prepSettings } from './reservation-holds';

/** Reserva que se muestra en la card de una habitación (aviso, protección y recuadro de condición). */
export interface RoomArrival {
  reservationId: string;
  /** FASE 2 · unidad (ReservationRoom) asignada a esta habitación (para «Confirmar llegada»). */
  unitId: string;
  codigo: string;
  cliente: string;
  entradaAt: string;
  toleranciaMin: number;
  estado: string;
  minutosRetraso: number;
  limiteAt: string;
  estadoReserva: string;
  saldo: number;
  salidaAt: string;
  duracionMin: number;
  modalidad: string;
  total: number;
  pagado: number;
  pctAbonado: number;
  minimoPct: number;
  abonoInsuficiente: boolean;
  /** LLEGADA_RETRASADA = superó la tolerancia sin ingresar (solo visual; el No show es manual). */
  condicion: 'CONFIRMADA' | 'CON_ANTICIPO' | 'TENTATIVA' | 'LLEGADA_RETRASADA';
  proteccionDesde: string;
  protegida: boolean;
  proteccionMin: number;
}

/**
 * R3 · Avisos automáticos al cliente y estado de llegada de las reservas.
 *
 * - Automático si la sucursal tiene una instancia de WhatsApp real (Evolution) activa: el scheduler
 *   reclama el aviso (fila única por reserva + tipo + entrada) y lo encola; el despachador registra el
 *   resultado. FASE 2: si la instancia está desconectada el aviso igual se REGISTRA (pendiente → fallido,
 *   reintentable sin duplicar: misma clave idempotente que el envío manual).
 * - Sin ninguna instancia configurada el aviso queda «por enviar» en el detalle; el enlace wa.me es solo
 *   un respaldo manual y NO cuenta como enviado.
 */
const H = 3_600_000;
const r2 = (n: number): number => Math.round(n * 100) / 100;

const subjectOf = (c: NoticeCandidateRow): NoticeSubject => ({
  status: c.status, paymentStatus: c.paymentStatus, expectedCheckInAt: c.expectedCheckInAt, createdAt: c.createdAt, toleranceMin: c.toleranceMin,
  openUnits: c.rooms.filter((u) => u.unitStatus === 'RESERVADA' || u.unitStatus === 'ASIGNADA').length,
  inStayUnits: c.rooms.filter((u) => u.unitStatus === 'EN_ESTADIA').length,
});
const key = (id: string, kind: string, dueKey: string): string => `${id}|${kind}|${dueKey}`;
const STATUS_LABEL: Record<string, string> = {
  ENVIADO: 'Enviado', EN_COLA: 'En cola / pendiente', FALLIDO: 'Falló', ENLACE_ABIERTO: 'Enlace manual abierto (no confirma el envío)', SIN_TELEFONO: 'Sin WhatsApp válido',
};

async function sendAuto(c: NoticeCandidateRow, kind: NoticeKind, cfg: ReservasConfigDto, instanceId: string, hotel: string): Promise<boolean> {
  const dueKey = dueKeyOf(c.expectedCheckInAt);
  const claimed =
    (await repo.claim({ reservationId: c.id, branchId: c.branchId, kind, dueKey, status: 'EN_COLA', via: 'EVOLUTION', auto: true })) ??
    (await repo.reclaimManualLink({ reservationId: c.id, kind, dueKey })); // solo hubo enlace manual: no cuenta como enviado
  if (!claimed) return false;
  const to = normalizePhone(c.contactPhone || c.phone || '');
  if (!to) {
    await repo.update(claimed.id, { status: 'SIN_TELEFONO', detail: 'La reserva no tiene un número de WhatsApp válido.' });
    return false;
  }
  const paid = Number(c.paid ?? 0);
  const body = noticeText(kind, {
    who: c.contactName || c.guestName, code: c.code, entrada: c.expectedCheckInAt, hotel,
    saldo: Number(c.balance ?? 0), faltaMinimo: Math.max(0, Number(c.advanceRequired ?? 0) - paid), toleranceMin: toleranceOf(c, cfg).min,
  });
  try {
    const msg = await waMessagingService.enqueue({
      branchId: c.branchId, to, body, origin: 'AUTO', instanceId, sourceRef: `reservation:${c.id}`,
      idempotencyKey: `RESV_NOTICE:${c.id}:${kind}:${dueKey}`, contactName: c.contactName || c.guestName, guestId: c.guestId,
    });
    await repo.update(claimed.id, { messageId: msg.id, status: msg.status === 'FAILED' ? 'FALLIDO' : msg.status === 'PENDING' ? 'EN_COLA' : 'ENVIADO' });
    return true;
  } catch (err) {
    await repo.update(claimed.id, { status: 'FALLIDO', detail: (err as Error).message?.slice(0, 480) ?? 'Error al encolar' });
    return false;
  }
}

export const reservationNoticesService = {
  /** Un ciclo del scheduler: encola los avisos que correspondan (idempotente). */
  async tick(now: Date = new Date()): Promise<{ sent: number }> {
    const cands = await repo.candidates(new Date(now.getTime() - LATE_CUTOFF_H * H), new Date(now.getTime() + 336 * H));
    if (!cands.length) return { sent: 0 };
    // Un enlace manual wa.me abierto no es un envío: el automático aún puede enviarlo (misma fila, sin duplicar).
    const sent = new Set((await repo.sentFor(cands.map((c) => c.id))).filter((s) => s.status !== 'ENLACE_ABIERTO').map((s) => key(s.reservationId, s.kind, s.dueKey)));
    const byBranch = new Map<string, NoticeCandidateRow[]>();
    for (const c of cands) byBranch.set(c.branchId, [...(byBranch.get(c.branchId) ?? []), c]);
    let n = 0;
    for (const [branchId, list] of byBranch) {
      // Conectada o no: el aviso se registra (pendiente/fallido, reintentable). Sin instancia: «por enviar».
      const instance = await repo.activeInstance(branchId);
      if (!instance) continue;
      const cfg = await reservationsConfigService.getForBranch(branchId);
      const hotel = (await repo.branchName(branchId))?.name ?? 'el hotel';
      for (const c of list) {
        for (const kind of dueKinds(subjectOf(c), cfg, now)) {
          if (sent.has(key(c.id, kind, dueKeyOf(c.expectedCheckInAt)))) continue;
          if (await sendAuto(c, kind, cfg, instance.id, hotel)) n++;
        }
      }
    }
    return { sent: n };
  },

  /** Bloque «Llegada y avisos» del detalle de la reserva. */
  async forReservation(reservationId: string, branchId: string, cfg: ReservasConfigDto, now: Date = new Date()) {
    const [c, rows, instance] = await Promise.all([repo.findCandidate(reservationId), repo.listByReservation(reservationId), repo.connectedInstance(branchId)]);
    if (!c) return null;
    // El estado del aviso sigue al mensaje real (enviado / falló / en cola) cuando pasó por Evolution.
    const msgs = new Map((await repo.messageStatuses(rows.map((x) => x.messageId).filter((x): x is string => !!x))).map((m) => [m.id, m]));
    const live = (x: (typeof rows)[number]): { status: string; detail: string | null } => {
      const m = x.messageId ? msgs.get(x.messageId) : undefined;
      if (!m) return { status: x.status, detail: x.detail };
      const st = m.status === 'FAILED' ? 'FALLIDO' : m.status === 'PENDING' || m.status === 'SENDING' ? 'EN_COLA' : m.status === 'CANCELLED' ? 'FALLIDO' : 'ENVIADO';
      return { status: st, detail: st === 'FALLIDO' ? m.lastError ?? x.detail : x.detail };
    };
    const tol = toleranceOf(c, cfg);
    const dueKey = dueKeyOf(c.expectedCheckInAt);
    // Un enlace wa.me abierto NO es evidencia de envío: el aviso sigue «por enviar» (solo lo cierra el envío real).
    const done = new Set(rows.filter((x) => x.dueKey === dueKey && live(x).status !== 'FALLIDO' && live(x).status !== 'ENLACE_ABIERTO').map((x) => x.kind));
    const subj = subjectOf(c);
    // FASE 2 · llegada por unidad: mientras quede una habitación sin ingresar, sigue esperándose.
    const active = (c.status === 'PENDING' || c.status === 'CONFIRMED') && subj.openUnits > 0;
    return {
      tolerancia: { minutos: tol.min, origen: tol.origen },
      llegada: active ? arrivalState(c.expectedCheckInAt, tol.min, now) : null,
      automatico: !!instance,
      pendientes: dueKinds(subj, cfg, now).filter((k) => !done.has(k)).map((k) => ({ tipo: k, label: NOTICE_LABEL[k] })),
      enviados: rows.map((x) => ({ x, l: live(x) })).map(({ x, l }) => ({
        id: x.id, tipo: x.kind, label: NOTICE_LABEL[x.kind as NoticeKind] ?? x.kind, estado: l.status, estadoLabel: STATUS_LABEL[l.status] ?? l.status,
        via: x.via, automatico: x.auto, detalle: l.detail, vigente: x.dueKey === dueKey, fecha: x.updatedAt.toISOString(),
      })),
    };
  },

  /**
   * Tarjeta del tablero: la reserva más próxima (o retrasada) asignada a cada habitación.
   * Fase 1 · dos parámetros independientes de Políticas › Horarios:
   *  - avisoProximaHoras: desde cuándo se muestra el recuadro RESERVA PRÓXIMA (la card conserva su color).
   *  - margen de protección (prepMin efectivo): desde entrada − margen la habitación libre se muestra
   *    RESERVADA (`protegida`). Es el mismo límite con el que el check-in rechaza alquileres previos.
   * La «condición» solo pinta el recuadro interno; no cancela, no cobra ni libera nada.
   */
  async arrivalsForRooms(branchId: string, roomIds: string[], now: Date = new Date()) {
    const out = new Map<string, RoomArrival>();
    if (!roomIds.length) return out;
    const [cfg, ps] = await Promise.all([reservationsConfigService.getForBranch(branchId), prepSettings(branchId)]);
    const avisoH = cfg.horarios.avisoProximaHoras ?? UPCOMING_H;
    const windowH = Math.max(avisoH, Math.ceil(ps.prepMin / 60));
    // FASE 2 · sin corte de 12 h: la unidad activa y sin ingresar sigue en la card (y protegida) hasta su gestión.
    const rows = await repo.arrivalsByRooms(branchId, roomIds, new Date(now.getTime() - CARD_LOOKBACK_H * H), new Date(now.getTime() + windowH * H));
    if (!rows.length) return out;
    const sorted = [...rows].sort((a, b) => a.reservation.expectedCheckInAt.getTime() - b.reservation.expectedCheckInAt.getTime());
    for (const u of sorted) {
      if (!u.roomId || out.has(u.roomId)) continue;
      const r = u.reservation;
      const tol = toleranceOf(r, cfg).min;
      const entrada = r.expectedCheckInAt.getTime();
      const proteccionDesde = entrada - ps.prepMin * 60_000;
      const protegida = now.getTime() >= proteccionDesde;
      // Fuera de la ventana de aviso solo se muestra si ya está dentro del margen de protección.
      const st = arrivalState(r.expectedCheckInAt, tol, now, protegida ? Math.max(avisoH, windowH) : avisoH);
      if (!st) continue;
      const total = r2(Number(r.total ?? 0));
      const paid = r2(Number(r.paid ?? 0));
      const saldo = r2(Number(r.balance ?? Math.max(0, total - paid)));
      const salida = r.expectedCheckOutAt ?? new Date(entrada + (r.durationMinutes || 1440) * 60_000);
      const condicion: RoomArrival['condicion'] =
        st.estado === 'TOLERANCIA_AGOTADA' ? 'LLEGADA_RETRASADA'
          : r.status === 'CONFIRMED' && saldo <= 0.005 ? 'CONFIRMADA'
            : paid > 0 ? 'CON_ANTICIPO'
              : 'TENTATIVA';
      out.set(u.roomId, {
        reservationId: r.id, unitId: u.id, codigo: r.code ?? `R-${r.id.slice(0, 6)}`, cliente: r.contactName ?? r.guestName ?? 'Cliente', entradaAt: r.expectedCheckInAt.toISOString(),
        toleranciaMin: tol, estado: st.estado, minutosRetraso: st.minutosRetraso, limiteAt: st.limiteAt,
        estadoReserva: r.status === 'CONFIRMED' ? 'CONFIRMADA' : 'TENTATIVA', saldo,
        salidaAt: salida.toISOString(),
        duracionMin: Math.max(0, Math.round((salida.getTime() - entrada) / 60_000)),
        modalidad: r.modalidad,
        total, pagado: paid,
        pctAbonado: total > 0 ? Math.round((paid / total) * 1000) / 10 : 0,
        minimoPct: cfg.adelantos.minimoPct,
        // Abonó algo pero no llega al mínimo de Políticas (la reserva sigue pendiente de confirmación).
        abonoInsuficiente: paid > 0 && r.status !== 'CONFIRMED',
        condicion,
        proteccionDesde: new Date(proteccionDesde).toISOString(),
        protegida,
        proteccionMin: ps.prepMin,
      });
    }
    return out;
  },
};

/** Revisa cada 5 minutos los avisos que corresponden (best-effort; nunca tumba el proceso). */
export function startReservationNoticesScheduler(): void {
  const tick = async (): Promise<void> => {
    try {
      const { sent } = await reservationNoticesService.tick();
      if (sent > 0) logger.info({ sent }, '📅 Avisos automáticos de reservas encolados');
    } catch (err) {
      logger.error({ err }, 'reservation notices scheduler tick failed');
    }
  };
  setInterval(() => void tick(), 5 * 60_000);
  logger.info('📅 Reservation notices scheduler iniciado (recordatorio, pago pendiente, retraso)');
}
