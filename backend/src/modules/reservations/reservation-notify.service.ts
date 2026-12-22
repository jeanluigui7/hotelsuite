import type { RequestScope } from '../../shared/context';
import { NotFoundError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { recordActivity } from '../activity-log/activity.emitter';
import { normalizePhone } from '../whatsapp/wa-phone';
import { waMessagingService } from '../whatsapp/wa-messaging.service';
import type { NotifyReservationDto } from './reservations.schema';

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

function buildText(
  evento: NotifyReservationDto['evento'],
  r: { code: string | null; who: string | null; from: Date; hotel: string },
  unit: { roomNumber: string | null; roomTypeName: string | null } | null,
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
  return `${saludo}, le escribimos de ${r.hotel}. Le informamos que ${ref} fue cancelada al no contar con confirmación. Si aún desea hospedarse con nosotros, con gusto le ayudamos a registrar una nueva reserva.`;
}

const EVENT_LABEL: Record<NotifyReservationDto['evento'], string> = { REASIGNADA: 'reasignación', SIN_NUMERO: 'reserva sin número', CANCELADA: 'cancelación' };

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
    const texto = buildText(dto.evento, { code: r.code, who, from: r.expectedCheckInAt, hotel: branch?.name ?? 'el hotel' }, unit);
    const ref = `Reserva ${r.code ?? id.slice(0, 6)}`;
    const to = normalizePhone(r.contactPhone || r.phone || '');
    const log = (detail: string, meta: Record<string, unknown>): void => {
      void recordActivity(scope, { activity: 'RESERVATION_SHARE', area: 'RESERVAS', entityId: id, reference: ref, detail, meta: { reservationId: id, evento: dto.evento, ...meta } });
    };

    if (!to) {
      log(`Aviso de ${EVENT_LABEL[dto.evento]} no enviado: la reserva no tiene WhatsApp válido`, { estado: 'SIN_TELEFONO' });
      return { estado: 'SIN_TELEFONO', via: null, detalle: 'La reserva no tiene un número de WhatsApp válido.', texto, waLink: null };
    }
    const waLink = `https://wa.me/${to}?text=${encodeURIComponent(texto)}`;
    const masked = `•••${to.slice(-3)}`;

    // El navegador confirma que abrió el enlace wa.me (solo se registra la intención).
    if (dto.modo === 'ENLACE_ABIERTO') {
      log(`Aviso de ${EVENT_LABEL[dto.evento]} por WhatsApp a ${masked} (enlace abierto; entrega no confirmada)`, { via: 'WA_ME', estado: 'ENLACE_ABIERTO' });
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
    return { estado, via: 'EVOLUTION', detalle, texto, waLink: estado === 'ENVIADO' ? null : waLink };
  },
};
