import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

/** Acceso a datos del núcleo de mensajería (contactos, conversaciones, mensajes) e instancias. */
export const waRepository = {
  // ── Instancias ──
  findInstance(id: string) {
    return prisma.whatsAppInstance.findUnique({ where: { id } });
  },
  /** Instancia por defecto para enviar: activa y CONECTADA (la más recientemente conectada). */
  findDefaultConnectedInstance(branchId: string) {
    return prisma.whatsAppInstance.findFirst({
      where: { branchId, active: true, status: 'CONNECTED' },
      orderBy: { lastConnectedAt: 'desc' },
    });
  },

  // ── Contactos / conversaciones ──
  async upsertContact(branchId: string, phone: string, name?: string | null, guestId?: string | null) {
    const existing = await prisma.waContact.findUnique({ where: { branchId_phone: { branchId, phone } } });
    if (existing) {
      const data: Prisma.WaContactUpdateInput = {};
      if (name && !existing.name) data.name = name;
      if (guestId && !existing.guestId) data.guestId = guestId;
      return Object.keys(data).length ? prisma.waContact.update({ where: { id: existing.id }, data }) : existing;
    }
    try {
      return await prisma.waContact.create({ data: { branchId, phone, name: name ?? null, guestId: guestId ?? null } });
    } catch {
      // Carrera: otro proceso lo creó a la vez → se reutiliza.
      return prisma.waContact.findUniqueOrThrow({ where: { branchId_phone: { branchId, phone } } });
    }
  },
  async upsertConversation(branchId: string, contactId: string) {
    const existing = await prisma.waConversation.findUnique({ where: { branchId_contactId: { branchId, contactId } } });
    if (existing) return existing;
    try {
      return await prisma.waConversation.create({ data: { branchId, contactId } });
    } catch {
      return prisma.waConversation.findUniqueOrThrow({ where: { branchId_contactId: { branchId, contactId } } });
    }
  },
  touchConversation(id: string, data: Prisma.WaConversationUncheckedUpdateInput) {
    return prisma.waConversation.update({ where: { id }, data });
  },

  // ── Archivos ──
  createMedia(data: { branchId: string; messageId: string; mime: string; name: string | null; data: Buffer }) {
    return prisma.waMedia.create({ data: { ...data, size: data.data.length } });
  },
  findMediaByMessage(messageId: string) {
    return prisma.waMedia.findUnique({ where: { messageId } });
  },

  // ── Mensajes ──
  findMessage(id: string) {
    return prisma.waMessage.findUnique({ where: { id } });
  },
  /** Mensaje por id de WhatsApp (externalId); opcionalmente solo salientes. */
  findByExternalId(externalId: string, direction?: 'IN' | 'OUT') {
    return prisma.waMessage.findFirst({ where: { externalId, ...(direction ? { direction } : {}) } });
  },
  findByIdempotencyKey(idempotencyKey: string) {
    return prisma.waMessage.findUnique({ where: { idempotencyKey } });
  },
  createMessage(data: Prisma.WaMessageUncheckedCreateInput) {
    return prisma.waMessage.create({ data });
  },
  updateMessage(id: string, data: Prisma.WaMessageUncheckedUpdateInput) {
    return prisma.waMessage.update({ where: { id }, data });
  },
  /** Reclama el mensaje para procesarlo (PENDING → PROCESSING). Devuelve false si otro proceso ya lo tomó. */
  async claimMessage(id: string): Promise<boolean> {
    const r = await prisma.waMessage.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'PROCESSING', attempts: { increment: 1 } },
    });
    return r.count === 1;
  },
  /** Mensajes pendientes listos para (re)intentar. */
  findDueMessages(now: Date, take: number) {
    return prisma.waMessage.findMany({
      where: {
        status: 'PENDING',
        OR: [{ nextAttemptAt: { lte: now } }, { nextAttemptAt: null, createdAt: { lte: new Date(now.getTime() - 60_000) } }],
      },
      orderBy: { createdAt: 'asc' },
      take,
      select: { id: true },
    });
  },
  /** Mensajes de evento de una estadía aún sin armar (esperando el render diferido). */
  findDeferredForStay(stayId: string, eventKeys: string[]) {
    return prisma.waMessage.findMany({
      where: { stayId, status: 'PENDING', body: null, eventKey: { in: eventKeys } },
      select: { id: true },
    });
  },
  /** Devuelve a PENDING los mensajes que quedaron en PROCESSING (caída del proceso a mitad de envío). */
  releaseStuck(olderThan: Date) {
    return prisma.waMessage.updateMany({
      where: { status: 'PROCESSING', updatedAt: { lte: olderThan } },
      data: { status: 'PENDING', nextAttemptAt: new Date() },
    });
  },
  listRecent(branchId: string, take: number) {
    return prisma.waMessage.findMany({ where: { branchId }, orderBy: { createdAt: 'desc' }, take });
  },
};
