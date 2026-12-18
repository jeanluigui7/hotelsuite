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

  /** Instancias reales de Evolution conectadas (para la recuperación periódica de mensajes). */
  connectedEvolutionInstances() {
    return prisma.whatsAppInstance.findMany({ where: { provider: 'evolution', active: true, status: 'CONNECTED' } });
  },
  findActiveEvolutionInstance(branchId: string) {
    return prisma.whatsAppInstance.findFirst({
      where: { branchId, provider: 'evolution', active: true, status: 'CONNECTED' },
      orderBy: { lastConnectedAt: 'desc' },
    });
  },

  // ── Contactos / conversaciones ──
  findContact(branchId: string, phone: string) {
    return prisma.waContact.findUnique({ where: { branchId_phone: { branchId, phone } } });
  },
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
  /** Contacto ya asociado a un LID (resuelto o todavía con la dirección "<lid>@lid"). */
  findContactByLid(branchId: string, lid: string) {
    return prisma.waContact.findFirst({ where: { branchId, lid }, orderBy: { createdAt: 'asc' } });
  },
  /** Contactos que siguen sin número real (dirección "<lid>@lid"), para reintentar resolverlos. */
  unresolvedLidContacts(take = 50) {
    return prisma.waContact.findMany({ where: { lid: { not: null }, phone: { endsWith: '@lid' } }, take, orderBy: { updatedAt: 'desc' } });
  },
  setContactLid(id: string, lid: string) {
    return prisma.waContact.update({ where: { id }, data: { lid } });
  },

  /**
   * El LID se resolvió a su número: el contacto provisional "<lid>@lid" pasa a ser el del número.
   * Si el número ya tenía contacto, sus mensajes se MUEVEN a esa conversación (sin duplicar ni perder
   * nada) y el provisional se elimina. Devuelve el contacto definitivo.
   */
  async mergeLidContact(branchId: string, lidContactId: string, phone: string) {
    return prisma.$transaction(async (tx) => {
      const lidContact = await tx.waContact.findUnique({ where: { id: lidContactId } });
      if (!lidContact) return tx.waContact.findUnique({ where: { branchId_phone: { branchId, phone } } });
      const address = lidContact.phone;
      const target = await tx.waContact.findUnique({ where: { branchId_phone: { branchId, phone } } });
      if (!target) {
        return tx.waContact.update({ where: { id: lidContact.id }, data: { phone } }).then(async (c) => {
          await tx.waMessage.updateMany({ where: { branchId, toPhone: address }, data: { toPhone: phone } });
          await tx.waMessage.updateMany({ where: { branchId, fromPhone: address }, data: { fromPhone: phone } });
          return c;
        });
      }
      await tx.waContact.update({
        where: { id: target.id },
        data: { lid: lidContact.lid, ...(target.name ? {} : { name: lidContact.name }), ...(target.guestId ? {} : { guestId: lidContact.guestId }) },
      });
      const from = await tx.waConversation.findUnique({ where: { branchId_contactId: { branchId, contactId: lidContact.id } } });
      if (from) {
        let to = await tx.waConversation.findUnique({ where: { branchId_contactId: { branchId, contactId: target.id } } });
        if (!to) to = await tx.waConversation.create({ data: { branchId, contactId: target.id } });
        await tx.waMessage.updateMany({ where: { conversationId: from.id }, data: { conversationId: to.id } });
        const newer = !to.lastMessageAt || (from.lastMessageAt && from.lastMessageAt > to.lastMessageAt);
        await tx.waConversation.update({
          where: { id: to.id },
          data: {
            unreadCount: { increment: from.unreadCount },
            ...(newer
              ? { lastMessageAt: from.lastMessageAt, lastMessagePreview: from.lastMessagePreview, lastDirection: from.lastDirection, instanceId: from.instanceId ?? to.instanceId }
              : {}),
            ...(from.unreadCount > 0 && to.status !== 'OPEN' && to.status !== 'PENDING' ? { status: 'OPEN' } : {}),
          },
        });
        await tx.waConversation.delete({ where: { id: from.id } });
      }
      await tx.waMessage.updateMany({ where: { branchId, toPhone: address }, data: { toPhone: phone } });
      await tx.waMessage.updateMany({ where: { branchId, fromPhone: address }, data: { fromPhone: phone } });
      await tx.waContact.delete({ where: { id: lidContact.id } });
      return tx.waContact.findUnique({ where: { id: target.id } });
    });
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
