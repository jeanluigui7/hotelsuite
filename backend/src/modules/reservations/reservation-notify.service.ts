import type { RequestScope } from '../../shared/context';
import { NotFoundError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { recordActivity } from '../activity-log/activity.emitter';
import { normalizePhone } from '../whatsapp/wa-phone';
import { waMessagingService } from '../whatsapp/wa-messaging.service';
import type { NotifyReservationDto } from './reservations.schema';
import { reservationSettlementRepository } from './reservation-settlement.repository';
import { reservationRescheduleRepository } from './reservation-reschedule.repository';
import { reservationNoticesRepository } from './reservation-notices.repository';
import { dueKeyOf, toleranceOf, type NoticeKind } from './reservation-notices';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';

/**
 * R1-B3 · Aviso al cliente después de resolver un conflicto de alquiler con su reserva
 * (reasignada, sin número o cancelada). Se envía SOLO cuando el cambio ya quedó registrado.
 *
 * - Si la sucursal tiene una instancia de WhatsApp real (Evolution) conectada, se envía automático y se
 *   registra el estado REAL devuelto por el proveedor (enviado / falló / en cola de reintento).
 * - Si no, se devuelve el enlace wa.me con el mensaje armado: recepción lo abre y envía desde su
 *   WhatsApp; la bitácora registra "enlace abierto" (honesto: no es una entrega confirmada).
 */

export type NotifyResult =
  | { estado: 'ENVIADO' | 'FALLIDO' | 'EN_COLA'; via: 'EVOLUTION'; detalle: string | null; texto: string; waLink: string | null }
  | { estado: 'ENLACE'; via: 'WA_ME'; detalle: null; texto: string; waLink: string }
  | { estado: 'SIN_TELEFONO'; via: null; detalle: string; texto: string; waLink: null }
  | { estado: 'REGISTRADO'; via: 'WA_ME'; detalle: null; texto: string; waLink: null };

const fmt = (d: Date): string =>
  d.toLocaleString('es-PE', { timeZone: 'America/Lima', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

type SettlementInfo = { scope: string; units: string | null; refund: number; refundDone: boolean } | null;
/** R2-B · datos de la reprogramación para el aviso. */
type RescheduleInfo = { fromIn: Date; toIn: Date | null; paid: number; toAdvance: number; advanceCode: string | null } | null;

function buildText(
  evento: NotifyReservationDto['evento'],
  r: { code: string | null; who: string | null; from: Date; hotel: string },
  unit: { roomNumber: string | null; roomTypeName: string | null } | null,
  s: SettlementInfo = null,
  rs: RescheduleInfo = null,
): string {
  const saludo = r.who ? `Hola ${r.who.split(' ')[0]}` : 'Hola';
  const ref = `su reserva ${r.code ?? ''} del ${fmt(r.from)}`.replace('  ', ' ');
  const tipo = unit?.roomTypeName ? ` (${unit.roomTypeName})` : '';
  if (evento === 'REASIGNADA') {
    return `${saludo}, le escribimos de ${r.hotel}. Le informamos que ${ref} fue reasignada a la habitación ${unit?.roomNumber ?? 'por confirmar'}${tipo}. Las demás condiciones de su reserva se mantienen. Cualquier consulta, estamos atentos.`;
  }
  if (evento === 'SIN_NUMERO') {
    return `${saludo}, le escribimos de ${r.hotel}. ${ref.charAt(0).toUpperCase() + ref.slice(1)} sigue vigente${tipo}; el número de habitación se le asignará a su llegada. Cualquier consulta, estamos atentos.`;
  }
  if (evento === 'CANCELADA') {
    return `${saludo}, le escribimos de ${r.hotel}. Le informamos que ${ref} fue cancelada al no contar con confirmación. Si aún desea hospedarse con nosotros, con gusto le ayudamos a registrar una nueva reserva.`;
  }
  // R2-B · reprogramación (con fecha: la reserva ya tiene la nueva entrada; sin fecha: saldo a favor).
  if (evento === 'REPROGRAMADA') {
    const antes = rs ? ` del ${fmt(rs.fromIn)}` : '';
    const nueva = rs?.toIn ?? r.from;
    const abono = rs && rs.paid > 0.009 ? ` Su abono de S/ ${rs.paid.toFixed(2)} se mantiene.` : '';
    const favor = rs && rs.toAdvance > 0.009 ? ` Además, S/ ${rs.toAdvance.toFixed(2)} quedan como saldo a favor${rs.advanceCode ? ` (${rs.advanceCode})` : ''} para una próxima reserva.` : '';
    return `${saludo}, le escribimos de ${r.hotel}. Confirmamos que su reserva ${r.code ?? ''}${antes} fue reprogramada para el ${fmt(nueva)}.${abono}${favor} Cualquier consulta, estamos atentos.`.replace('  ', ' ');
  }
  if (evento === 'REPROGRAMADA_SIN_FECHA') {
    const favor = rs && rs.toAdvance > 0.009 ? ` Su abono de S/ ${rs.toAdvance.toFixed(2)} queda como saldo a favor${rs.advanceCode ? ` (${rs.advanceCode})` : ''} y lo aplicaremos cuando elija la nueva fecha.` : '';
    return `${saludo}, le escribimos de ${r.hotel}. Según lo conversado, ${ref} quedó pendiente de una nueva fecha.${favor} Cuando lo desee, con gusto registramos su nueva reserva.`;
  }
  // R2-A · avisos posteriores a la gestión del dinero (nunca promete lo que no se registró).
  const parcial = s?.scope === 'PARCIAL';
  let habs = '';
  if (parcial && s?.units) {
    try { habs = (JSON.parse(s.units) as { label: string }[]).map((u) => u.label).join(', '); } catch { habs = ''; }
  }
  const dinero = s && s.refund > 0.009
    ? (s.refundDone ? ` Le hemos devuelto S/ ${s.refund.toFixed(2)}.` : ` La devolución de S/ ${s.refund.toFixed(2)} queda registrada; le avisaremos cuando se realice.`)
    : '';
  const cierre = ' Cualquier consulta, estamos atentos.';
  if (evento === 'NO_SHOW') {
    return `${saludo}, le escribimos de ${r.hotel}. Registramos que no se presentó a ${ref}, por lo que la reserva quedó cerrada según nuestras condiciones de no presentación.${dinero}${cierre}`;
  }
  if (evento === 'TENTATIVA_VENCIDA') {
    return `${saludo}, le escribimos de ${r.hotel}. ${ref.charAt(0).toUpperCase() + ref.slice(1)} quedó sin efecto al no registrarse el adelanto. Si aún desea hospedarse con nosotros, con gusto le ayudamos a registrar una nueva reserva.`;
  }
  const quien = evento === 'CANCELACION_HOSPEDAJE' ? 'Lamentamos informarle que, por motivos del hospedaje, ' : 'Confirmamos que, según su solicitud, ';
  const que = parcial ? `se cancelaron las siguientes habitaciones de ${ref}: ${habs || 'las indicadas'}. Las demás se mantienen.` : `${ref} quedó cancelada.`;
  return `${saludo}, le escribimos de ${r.hotel}. ${quien}${que}${dinero}${cierre}`;
}

const hourFmt = (d: Date): string => d.toLocaleString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false });

/** R3 · datos para los avisos de llegada / pago / retraso. */
export interface NoticeTextData { who: string | null; code: string | null; entrada: Date; hotel: string; saldo: number; faltaMinimo: number; toleranceMin: number }

/** R3 · texto del aviso al cliente (lo usan el envío automático y el manual). */
export function noticeText(kind: NoticeKind, d: NoticeTextData): string {
  const saludo = d.who ? `Hola ${d.who.split(' ')[0]}` : 'Hola';
  const ref = `su reserva ${d.code ?? ''} del ${fmt(d.entrada)}`.replace('  ', ' ');
  if (kind === 'RECORDATORIO') {
    const saldo = d.saldo > 0.009 ? ` Tiene un saldo pendiente de S/ ${d.saldo.toFixed(2)}, que puede cancelar a su llegada.` : '';
    return `${saludo}, le escribimos de ${d.hotel}. Le recordamos ${ref}.${saldo} ¡Lo esperamos! Si necesita cambiar la fecha u hora, avísenos por este medio.`;
  }
  if (kind === 'PAGO_PENDIENTE') {
    const falta = d.faltaMinimo > 0.009 ? ` Para confirmarla falta un adelanto de S/ ${d.faltaMinimo.toFixed(2)}.` : ' Para confirmarla falta registrar el adelanto.';
    return `${saludo}, le escribimos de ${d.hotel}. ${ref.charAt(0).toUpperCase() + ref.slice(1)} aún no está confirmada.${falta} Si ya realizó el pago, por favor envíenos el comprobante por este medio.`;
  }
  const limite = d.toleranceMin > 0 ? ` Mantendremos su reserva hasta las ${hourFmt(new Date(d.entrada.getTime() + d.toleranceMin * 60_000))}.` : '';
  return `${saludo}, le escribimos de ${d.hotel}. Lo esperábamos a las ${hourFmt(d.entrada)} por ${ref} y aún no registramos su llegada. ¿Sigue en camino?${limite} Por favor confírmenos por este medio.`;
}

const NOTICE_EVENTS = new Set<string>(['RECORDATORIO', 'PAGO_PENDIENTE', 'RETRASO']);

const EVENT_LABEL: Record<NotifyReservationDto['evento'], string> = {
  REASIGNADA: 'reasignación', SIN_NUMERO: 'reserva sin número', CANCELADA: 'cancelación',
  CANCELACION_CLIENTE: 'cancelación', CANCELACION_HOSPEDAJE: 'cancelación del hospedaje', NO_SHOW: 'No show', TENTATIVA_VENCIDA: 'tentativa vencida',
  REPROGRAMADA: 'reprogramación', REPROGRAMADA_SIN_FECHA: 'reprogramación sin fecha',
  RECORDATORIO: 'recordatorio de llegada', PAGO_PENDIENTE: 'pago pendiente', RETRASO: 'retraso',
};

export const reservationNotifyService = {
  async notify(scope: RequestScope, id: string, dto: NotifyReservationDto): Promise<NotifyResult> {
    const branchId = requireActiveBranch(scope);
    const r = await prisma.reservation.findUnique({
      where: { id },
      select: { id: true, branchId: true, code: true, contactName: true, guestName: true, guestId: true, contactPhone: true, phone: true, expectedCheckInAt: true, rooms: { select: { id: true, roomNumber: true, roomTypeName: true } } },
    });
    if (!r || r.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');
    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
    const unit = dto.unitId ? r.rooms.find((u) => u.id === dto.unitId) ?? null : null;
    const who = r.contactName || r.guestName;
    let sInfo: SettlementInfo = null;
    if (dto.settlementId) {
      const [sets, refunds] = await reservationSettlementRepository.listByReservation(id);
      const s = sets.find((x) => x.id === dto.settlementId);
      if (s) {
        const rf = refunds.filter((x) => x.settlementId === s.id);
        sInfo = { scope: s.scope, units: s.units, refund: Number(s.refund), refundDone: rf.length > 0 && rf.every((x) => x.status === 'REALIZADA') };
      }
    }
    let rInfo: RescheduleInfo = null;
    if (dto.rescheduleId) {
      const x = await reservationRescheduleRepository.findReschedule(dto.rescheduleId);
      if (x && x.reservationId === id) {
        const code = x.advanceId ? (await reservationRescheduleRepository.findAdvanceCodes([x.advanceId]))[0]?.code ?? null : null;
        rInfo = { fromIn: x.fromCheckIn, toIn: x.toCheckIn, paid: Number(x.paid), toAdvance: Number(x.toAdvance), advanceCode: code };
      }
    }
    // Sin fecha: la referencia es la fecha original (la reserva ya quedó cerrada con esa fecha).
    const isNotice = NOTICE_EVENTS.has(dto.evento);
    let texto: string;
    if (isNotice) {
      const c = await reservationNoticesRepository.findCandidate(id);
      const cfg = await reservationsConfigService.getForBranch(branchId);
      const paid = Number(c?.paid ?? 0);
      texto = noticeText(dto.evento as NoticeKind, {
        who, code: r.code, entrada: r.expectedCheckInAt, hotel: branch?.name ?? 'el hotel',
        saldo: Number(c?.balance ?? 0), faltaMinimo: Math.max(0, Number(c?.advanceRequired ?? 0) - paid), toleranceMin: toleranceOf({ toleranceMin: c?.toleranceMin ?? null }, cfg).min,
      });
    } else {
      texto = buildText(dto.evento, { code: r.code, who, from: r.expectedCheckInAt, hotel: branch?.name ?? 'el hotel' }, unit, sInfo, rInfo);
    }
    // R3 · el aviso queda registrado (evita que el envío automático lo repita).
    // (Prisma no ejecuta la consulta hasta que se espera: siempre con await.)
    const recordNotice = async (status: string, via: string, messageId?: string | null, detail?: string | null): Promise<void> => {
      if (!isNotice) return;
      await reservationNoticesRepository.upsertManual({ reservationId: id, kind: dto.evento, dueKey: dueKeyOf(r.expectedCheckInAt) }, { branchId, status, via, messageId, detail, userId: scope.userId });
    };
    const ref = `Reserva ${r.code ?? id.slice(0, 6)}`;
    const to = normalizePhone(r.contactPhone || r.phone || '');
    const log = (detail: string, meta: Record<string, unknown>): void => {
      void recordActivity(scope, { activity: 'RESERVATION_SHARE', area: 'RESERVAS', entityId: id, reference: ref, detail, meta: { reservationId: id, evento: dto.evento, ...meta } });
    };

    if (!to) {
      log(`Aviso de ${EVENT_LABEL[dto.evento]} no enviado: la reserva no tiene WhatsApp válido`, { estado: 'SIN_TELEFONO' });
      await recordNotice('SIN_TELEFONO', 'WA_ME');
      return { estado: 'SIN_TELEFONO', via: null, detalle: 'La reserva no tiene un número de WhatsApp válido.', texto, waLink: null };
    }
    const waLink = `https://wa.me/${to}?text=${encodeURIComponent(texto)}`;
    const masked = `•••${to.slice(-3)}`;

    // El navegador confirma que abrió el enlace wa.me (solo se registra la intención).
    if (dto.modo === 'ENLACE_ABIERTO') {
      log(`Aviso de ${EVENT_LABEL[dto.evento]} por WhatsApp a ${masked} (enlace abierto; entrega no confirmada)`, { via: 'WA_ME', estado: 'ENLACE_ABIERTO' });
      await recordNotice('ENLACE_ABIERTO', 'WA_ME');
      return { estado: 'REGISTRADO', via: 'WA_ME', detalle: null, texto, waLink: null };
    }

    const instance = await prisma.whatsAppInstance.findFirst({
      where: { branchId, active: true, status: 'CONNECTED', provider: 'evolution' },
      orderBy: { lastConnectedAt: 'desc' },
    });
    if (!instance) return { estado: 'ENLACE', via: 'WA_ME', detalle: null, texto, waLink };

    const msg = await waMessagingService.enqueue(
      {
        branchId, to, body: texto, origin: 'AUTO', instanceId: instance.id,
        sourceRef: `reservation:${id}`, idempotencyKey: `RESV_NOTIFY:${id}:${dto.evento}:${dto.unitId ?? '-'}:${Date.now()}`,
        userId: scope.userId, contactName: who, guestId: r.guestId,
      },
      { waitForDispatch: true },
    );
    const estado: 'ENVIADO' | 'FALLIDO' | 'EN_COLA' = msg.status === 'SENT' || msg.status === 'DELIVERED' || msg.status === 'READ' ? 'ENVIADO' : msg.status === 'FAILED' ? 'FALLIDO' : 'EN_COLA';
    const detalle = estado === 'ENVIADO' ? null : msg.lastError ?? null;
    log(
      estado === 'ENVIADO'
        ? `Aviso de ${EVENT_LABEL[dto.evento]} enviado por WhatsApp (${instance.name}) a ${masked}`
        : `Aviso de ${EVENT_LABEL[dto.evento]} por WhatsApp a ${masked}: ${estado === 'FALLIDO' ? 'falló' : 'en cola de reintento'}${detalle ? ` · ${detalle}` : ''}`,
      { via: 'EVOLUTION', estado, messageId: msg.id },
    );
    await recordNotice(estado, 'EVOLUTION', msg.id, detalle);
    return { estado, via: 'EVOLUTION', detalle, texto, waLink: estado === 'ENVIADO' ? null : waLink };
  },
};
