import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

export const whatsappRepository = {
  // ── Instances ──
  listInstances(branchId: string) {
    return prisma.whatsAppInstance.findMany({ where: { branchId }, orderBy: { createdAt: 'asc' } });
  },
  findInstance(id: string) {
    return prisma.whatsAppInstance.findUnique({ where: { id } });
  },
  createInstance(data: Prisma.WhatsAppInstanceUncheckedCreateInput) {
    return prisma.whatsAppInstance.create({ data });
  },
  updateInstance(id: string, data: Prisma.WhatsAppInstanceUncheckedUpdateInput) {
    return prisma.whatsAppInstance.update({ where: { id }, data });
  },
  deleteInstance(id: string) {
    return prisma.whatsAppInstance.delete({ where: { id } });
  },

  // ── Templates ──
  listTemplates(branchId: string) {
    return prisma.messageTemplate.findMany({ where: { branchId }, orderBy: { name: 'asc' } });
  },
  findTemplate(id: string) {
    return prisma.messageTemplate.findUnique({ where: { id } });
  },
  createTemplate(data: Prisma.MessageTemplateUncheckedCreateInput) {
    return prisma.messageTemplate.create({ data });
  },
  updateTemplate(id: string, data: Prisma.MessageTemplateUncheckedUpdateInput) {
    return prisma.messageTemplate.update({ where: { id }, data });
  },
  deleteTemplate(id: string) {
    return prisma.messageTemplate.delete({ where: { id } });
  },

  // ── Notify config (teléfono del admin, R5) ──
  getSetting(branchId: string, key: string) {
    return prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
  },
  upsertSetting(branchId: string, key: string, value: string) {
    return prisma.setting.upsert({
      where: { branchId_key: { branchId, key } },
      update: { value },
      create: { branchId, key, value },
    });
  },
};
