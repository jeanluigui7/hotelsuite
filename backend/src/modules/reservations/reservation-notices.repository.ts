import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

/** R3 · Acceso a datos de avisos y llegadas de reservas (único que toca Prisma en este flujo). */
const ACTIVE = ['PENDING', 'CONFIRMED'];
const OPEN_UNIT = ['RESERVADA', 'ASIGNADA'];

const candidateSelect = {
  id: true, branchId: true, code: true, status: true, paymentStatus: true, expectedCheckInAt: true, createdAt: true, toleranceMin: true,
  contactName: true, guestName: true, contactPhone: true, phone: true, guestId: true, total: true, paid: true, balance: true, advanceRequired: true,
  rooms: { select: { unitStatus: true } },
} satisfies Prisma.ReservationSelect;
export type NoticeCandidateRow = Prisma.ReservationGetPayload<{ select: typeof candidateSelect }>;

export const reservationNoticesRepository = {
  /** Reservas activas con entrada en [from, to] (todas las sucursales: lo usa el scheduler). */
  candidates(from: Date, to: Date, branchId?: string): Promise<NoticeCandidateRow[]> {
    return prisma.reservation.findMany({
      where: { status: { in: ACTIVE }, expectedCheckInAt: { gte: from, lte: to }, ...(branchId ? { branchId } : {}) },
      select: candidateSelect,
    });
  },

  findCandidate(id: string): Promise<NoticeCandidateRow | null> {
    return prisma.reservation.findUnique({ where: { id }, select: candidateSelect });
  },

  sentFor(reservationIds: string[]) {
    if (!reservationIds.length) return Promise.resolve([]);
    return prisma.reservationNotice.findMany({ where: { reservationId: { in: reservationIds } }, select: { reservationId: true, kind: true, dueKey: true, status: true } });
  },

  /** Reclama el aviso (único por reserva + tipo + entrada). null = ya lo registró otro proceso. */
  async claim(data: Prisma.ReservationNoticeUncheckedCreateInput) {
    try {
      return await prisma.reservationNotice.create({ data });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  },

  /**
   * FASE 2 · un aviso que solo tuvo el enlace manual wa.me (sin mensaje real) puede enviarse por el
   * sistema: se reclama la misma fila. null = ya tiene un envío real (o lo tomó otro proceso).
   */
  async reclaimManualLink(key: { reservationId: string; kind: string; dueKey: string }) {
    const { count } = await prisma.reservationNotice.updateMany({
      where: { ...key, status: 'ENLACE_ABIERTO', messageId: null },
      data: { status: 'EN_COLA', via: 'EVOLUTION', auto: true },
    });
    return count ? prisma.reservationNotice.findUnique({ where: { reservationId_kind_dueKey: key } }) : null;
  },

  update(id: string, data: Prisma.ReservationNoticeUncheckedUpdateInput) {
    return prisma.reservationNotice.update({ where: { id }, data });
  },

  /**
   * Envío manual: crea o actualiza el registro del aviso (reintento tras un fallo, enlace abierto).
   * Sin `messageId` (enlace manual) se conserva el vínculo al mensaje real ya registrado.
   */
  upsertManual(key: { reservationId: string; kind: string; dueKey: string }, data: { branchId: string; status: string; via: string; messageId?: string | null; detail?: string | null; userId: string }) {
    return prisma.reservationNotice.upsert({
      where: { reservationId_kind_dueKey: key },
      create: { ...key, branchId: data.branchId, status: data.status, via: data.via, auto: false, messageId: data.messageId ?? null, detail: data.detail ?? null, createdByUserId: data.userId },
      update: {
        status: data.status, via: data.via, auto: false, detail: data.detail ?? null, createdByUserId: data.userId,
        ...(data.messageId !== undefined ? { messageId: data.messageId } : {}),
      },
    });
  },

  /** Estado real de los mensajes de WhatsApp encolados (el despachador lo actualiza). */
  messageStatuses(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.waMessage.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, lastError: true } });
  },

  listByReservation(reservationId: string) {
    return prisma.reservationNotice.findMany({ where: { reservationId }, orderBy: { createdAt: 'asc' } });
  },

  connectedInstance(branchId: string) {
    return prisma.whatsAppInstance.findFirst({
      where: { branchId, active: true, status: 'CONNECTED', provider: 'evolution' },
      orderBy: { lastConnectedAt: 'desc' },
      select: { id: true, name: true },
    });
  },

  /** FASE 2 · instancia Evolution activa (conectada primero; si no, cualquiera): el aviso se registra igual. */
  async activeInstance(branchId: string) {
    return (
      (await this.connectedInstance(branchId)) ??
      prisma.whatsAppInstance.findFirst({
        where: { branchId, active: true, provider: 'evolution' },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, name: true },
      })
    );
  },

  branchName(branchId: string) {
    return prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
  },

  /** Unidades abiertas asignadas a estas habitaciones con entrada en [from, to] (tarjeta del tablero). */
  arrivalsByRooms(branchId: string, roomIds: string[], from: Date, to: Date) {
    if (!roomIds.length) return Promise.resolve([]);
    return prisma.reservationRoom.findMany({
      where: {
        roomId: { in: roomIds }, unitStatus: { in: OPEN_UNIT },
        reservation: { branchId, status: { in: ACTIVE }, expectedCheckInAt: { gte: from, lte: to } },
      },
      select: {
        id: true,
        roomId: true,
        reservation: {
          select: {
            id: true, code: true, status: true, paymentStatus: true, modalidad: true, expectedCheckInAt: true, expectedCheckOutAt: true, durationMinutes: true,
            toleranceMin: true, contactName: true, guestName: true, total: true, paid: true, balance: true,
          },
        },
      },
    });
  },
};
