import { prisma } from '../../config/prisma';

/** Máximo de eventos de bitácora por reserva (el historial es de una sola reserva). */
const LOG_LIMIT = 300;
/** Eventos de la estancia que interesan en el historial de la reserva que la originó. */
const STAY_ACTIVITIES = ['CHECK_IN', 'CHECK_OUT', 'CHECKIN_VOID', 'CHECKOUT_REVERT', 'ROOM_CHANGE'];

/**
 * FASE 2 · lecturas para el historial real de una reserva. Solo lee: bitácora (ActivityLog),
 * documentos emitidos, mensajes de WhatsApp y avisos. Todo filtrado por sucursal.
 */
export const reservationHistoryRepository = {
  findHeader(id: string) {
    return prisma.reservation.findUnique({ where: { id }, select: { id: true, branchId: true } });
  },

  /** Ids relacionados: anticipos aplicados/generados y estancias abiertas desde la reserva. */
  async relatedIds(branchId: string, reservationId: string): Promise<{ advanceIds: string[]; stayIds: string[] }> {
    const [applied, generated, stays] = await Promise.all([
      prisma.reservationPayment.findMany({ where: { reservationId, advanceId: { not: null } }, select: { advanceId: true } }),
      prisma.advance.findMany({ where: { branchId, sourceReservationId: reservationId }, select: { id: true } }),
      prisma.stay.findMany({ where: { branchId, reservationId }, select: { id: true } }),
    ]);
    const advanceIds = [...new Set([...applied.map((p) => p.advanceId as string), ...generated.map((a) => a.id)])];
    return { advanceIds, stayIds: stays.map((s) => s.id) };
  },

  /**
   * Eventos de dominio de la bitácora: los de la reserva (entityId), los de sus anticipos, el
   * check-in/check-out de sus estancias y los que la mencionan en el detalle estructurado (metaJson
   * LIKE '%<id>%', parametrizado; el id es un UUID).
   */
  activityLogs(branchId: string, reservationId: string, advanceIds: string[], stayIds: string[]) {
    return prisma.activityLog.findMany({
      where: {
        branchId,
        activity: { not: null },
        OR: [
          { entityId: { in: [reservationId, ...advanceIds] } },
          ...(stayIds.length ? [{ entityId: { in: stayIds }, activity: { in: STAY_ACTIVITIES } }] : []),
          { metaJson: { contains: reservationId } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: LOG_LIMIT,
      select: { id: true, userId: true, userEmail: true, activity: true, entityId: true, reference: true, summary: true, detail: true, metaJson: true, createdAt: true },
    });
  },

  documents(reservationId: string) {
    return prisma.reservationDocument.findMany({
      where: { reservationId },
      orderBy: { issuedAt: 'desc' },
      select: { id: true, type: true, version: true, final: true, current: true, issuedAt: true },
    });
  },

  waMessages(branchId: string, reservationId: string) {
    return prisma.waMessage.findMany({
      where: { branchId, direction: 'OUT', sourceRef: `reservation:${reservationId}` },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, eventKey: true, origin: true, status: true, simulated: true, toPhone: true, body: true, lastError: true, sentByUserId: true, attempts: true, sentAt: true, deliveredAt: true, readAt: true, createdAt: true },
    });
  },

  /** Avisos registrados sin mensaje de WhatsApp propio (enlace wa.me abierto o sin teléfono). */
  noticesWithoutMessage(reservationId: string) {
    return prisma.reservationNotice.findMany({
      where: { reservationId, messageId: null },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, kind: true, status: true, via: true, auto: true, detail: true, createdByUserId: true, createdAt: true },
    });
  },

  async userNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  },
};
