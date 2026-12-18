import type { Prisma } from '@prisma/client';
import { prisma } from '../../../config/prisma';

const MSG_SELECT = {
  id: true,
  direction: true,
  type: true,
  body: true,
  mediaName: true,
  mediaMime: true,
  origin: true,
  eventKey: true,
  status: true,
  simulated: true,
  lastError: true,
  sentByUserId: true,
  stayId: true,
  readInternallyAt: true,
  sentAt: true,
  deliveredAt: true,
  readAt: true,
  createdAt: true,
} satisfies Prisma.WaMessageSelect;

/** Lecturas/escrituras de la bandeja de conversaciones (único punto que toca Prisma en este submódulo). */
export const waConversationsRepository = {
  /** Conversaciones de la sucursal (las más recientes primero) con su contacto. */
  listConversations(branchId: string, where: Prisma.WaConversationWhereInput, take: number) {
    return prisma.waConversation.findMany({
      where: { branchId, ...where },
      include: { contact: true },
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      take,
    });
  },

  findConversation(id: string) {
    return prisma.waConversation.findUnique({ where: { id }, include: { contact: true } });
  },

  findContactByPhone(branchId: string, phone: string) {
    return prisma.waContact.findUnique({
      where: { branchId_phone: { branchId, phone } },
      include: { conversations: { where: { branchId }, take: 1 } },
    });
  },

  updateConversation(id: string, data: Prisma.WaConversationUncheckedUpdateInput) {
    return prisma.waConversation.update({ where: { id }, data, include: { contact: true } });
  },

  /** Página de mensajes (más nuevos primero). `before` = createdAt del más antiguo ya cargado. */
  messagesPage(conversationId: string, before: Date | null, take: number) {
    return prisma.waMessage.findMany({
      where: { conversationId, ...(before ? { createdAt: { lt: before } } : {}) },
      orderBy: { createdAt: 'desc' },
      take,
      select: MSG_SELECT,
    });
  },

  /** Mensajes nuevos desde una fecha (para el refresco periódico del chat abierto). */
  messagesSince(conversationId: string, since: Date) {
    return prisma.waMessage.findMany({
      where: { conversationId, OR: [{ createdAt: { gt: since } }, { updatedAt: { gt: since } }] },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: MSG_SELECT,
    });
  },

  /** Marca como leídos en el PMS los entrantes de la conversación y pone el contador en 0. */
  async markRead(conversationId: string, userId: string) {
    const now = new Date();
    await prisma.$transaction([
      prisma.waMessage.updateMany({
        where: { conversationId, direction: 'IN', readInternallyAt: null },
        data: { readInternallyAt: now, readInternallyBy: userId },
      }),
      prisma.waConversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } }),
    ]);
  },

  userNames(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  },

  guestsByIds(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return prisma.guest.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true },
    });
  },

  /** Estadías abiertas de la sucursal con el teléfono del titular (para cruzar por número). */
  openStays(branchId: string) {
    return prisma.stay.findMany({
      where: { branchId, status: 'OPEN' },
      select: {
        id: true,
        rateId: true,
        durationMinutes: true,
        checkInAt: true,
        plannedCheckoutAt: true,
        status: true,
        room: { select: { id: true, number: true } },
        guest: { select: { id: true, firstName: true, lastName: true, phone: true, documentType: true, documentNumber: true } },
        rate: { select: { label: true, pernocta: true, durationMinutes: true } },
      },
    });
  },

  /** Reservas vigentes (tentativas/confirmadas desde ayer) con sus teléfonos de contacto. */
  activeReservations(branchId: string, from: Date) {
    return prisma.reservation.findMany({
      where: { branchId, status: { in: ['PENDING', 'CONFIRMED'] }, expectedCheckInAt: { gte: from } },
      select: { id: true, code: true, phone: true, contactPhone: true, contactPhoneAlt: true, expectedCheckInAt: true, status: true },
      orderBy: { expectedCheckInAt: 'asc' },
      take: 500,
    });
  },

  /** Conversaciones con mensajes sin leer (para los contadores). */
  unreadConversations(branchId: string) {
    return prisma.waConversation.findMany({
      where: { branchId, unreadCount: { gt: 0 } },
      select: { id: true, unreadCount: true, contact: { select: { phone: true } } },
    });
  },

  messageRow(id: string) {
    return prisma.waMessage.findUnique({ where: { id }, select: MSG_SELECT });
  },

  findMessage(id: string) {
    return prisma.waMessage.findUnique({ where: { id } });
  },

  findInstance(id: string) {
    return prisma.whatsAppInstance.findUnique({ where: { id } });
  },
};
