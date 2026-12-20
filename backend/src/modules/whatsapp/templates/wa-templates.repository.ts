/**
 * Repositorio de la biblioteca de plantillas y atajos de WhatsApp (Tanda 4.3).
 * Único punto que toca Prisma para categorías, plantillas, archivos y atajos.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../../config/prisma';

/** Campos de un archivo SIN sus bytes (listados y vistas previas). */
const ASSET_META = { id: true, sortOrder: true, caption: true, mime: true, name: true, size: true } as const;

const TEMPLATE_INCLUDE = {
  category: { select: { id: true, name: true, active: true } },
  assets: { where: { removedAt: null }, orderBy: { sortOrder: 'asc' }, select: ASSET_META },
} satisfies Prisma.WaTemplateInclude;

export type TemplateRow = Prisma.WaTemplateGetPayload<{ include: typeof TEMPLATE_INCLUDE }>;

export const waTemplatesRepository = {
  // ---------- Inicialización por sucursal ----------
  /** Marca (una sola vez) que la sucursal ya recibió categorías y atajos iniciales. false si ya estaba. */
  async claimDefaults(branchId: string, key: string): Promise<boolean> {
    try {
      await prisma.setting.create({ data: { branchId, key, value: JSON.stringify({ at: new Date().toISOString() }) } });
      return true;
    } catch {
      return false;
    }
  },

  // ---------- Categorías ----------
  categories(branchId: string) {
    return prisma.waTemplateCategory.findMany({ where: { branchId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  },
  findCategory(id: string) {
    return prisma.waTemplateCategory.findUnique({ where: { id } });
  },
  findCategoryByName(branchId: string, name: string) {
    return prisma.waTemplateCategory.findUnique({ where: { branchId_name: { branchId, name } } });
  },
  createCategory(data: Prisma.WaTemplateCategoryUncheckedCreateInput) {
    return prisma.waTemplateCategory.create({ data });
  },
  updateCategory(id: string, data: Prisma.WaTemplateCategoryUncheckedUpdateInput) {
    return prisma.waTemplateCategory.update({ where: { id }, data });
  },
  deleteCategory(id: string) {
    return prisma.waTemplateCategory.delete({ where: { id } });
  },
  countTemplatesInCategory(categoryId: string) {
    return prisma.waTemplate.count({ where: { categoryId, deletedAt: null } });
  },
  async templateCountsByCategory(branchId: string): Promise<Map<string, number>> {
    const rows = await prisma.waTemplate.groupBy({ by: ['categoryId'], where: { branchId, deletedAt: null }, _count: { _all: true } });
    return new Map(rows.filter((r) => r.categoryId).map((r) => [r.categoryId as string, r._count._all]));
  },

  // ---------- Plantillas ----------
  templates(where: Prisma.WaTemplateWhereInput) {
    return prisma.waTemplate.findMany({ where: { ...where, deletedAt: null }, include: TEMPLATE_INCLUDE, orderBy: [{ name: 'asc' }] });
  },
  findTemplate(id: string) {
    return prisma.waTemplate.findFirst({ where: { id, deletedAt: null }, include: TEMPLATE_INCLUDE });
  },
  createTemplate(data: Prisma.WaTemplateUncheckedCreateInput) {
    return prisma.waTemplate.create({ data, include: TEMPLATE_INCLUDE });
  },
  updateTemplate(id: string, data: Prisma.WaTemplateUncheckedUpdateInput) {
    return prisma.waTemplate.update({ where: { id }, data, include: TEMPLATE_INCLUDE });
  },
  /** Eliminación lógica: los mensajes ya enviados siguen mostrando sus archivos. */
  softDeleteTemplate(id: string, userId: string) {
    return prisma.waTemplate.update({ where: { id }, data: { deletedAt: new Date(), active: false, updatedByUserId: userId } });
  },

  // ---------- Archivos ----------
  activeAssetCount(templateId: string) {
    return prisma.waTemplateAsset.count({ where: { templateId, removedAt: null } });
  },
  createAsset(data: Prisma.WaTemplateAssetUncheckedCreateInput) {
    return prisma.waTemplateAsset.create({ data, select: ASSET_META });
  },
  findAsset(id: string) {
    return prisma.waTemplateAsset.findUnique({ where: { id } });
  },
  activeAssetsWithData(templateId: string) {
    return prisma.waTemplateAsset.findMany({ where: { templateId, removedAt: null }, orderBy: { sortOrder: 'asc' } });
  },
  /** Reordena/actualiza los textos de los archivos que quedan y marca como quitados los demás. */
  async setAssets(templateId: string, items: Array<{ id: string; caption: string | null }>): Promise<void> {
    const keep = items.map((i) => i.id);
    await prisma.$transaction([
      prisma.waTemplateAsset.updateMany({ where: { templateId, removedAt: null, id: { notIn: keep } }, data: { removedAt: new Date() } }),
      ...items.map((it, idx) => prisma.waTemplateAsset.update({ where: { id: it.id }, data: { sortOrder: idx, caption: it.caption } })),
    ]);
  },
  copyAssets(rows: Prisma.WaTemplateAssetCreateManyInput[]) {
    return rows.length ? prisma.waTemplateAsset.createMany({ data: rows }) : Promise.resolve({ count: 0 });
  },

  // ---------- Atajos ----------
  shortcuts(branchId: string) {
    return prisma.waShortcut.findMany({ where: { branchId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  },
  findShortcut(id: string) {
    return prisma.waShortcut.findUnique({ where: { id } });
  },
  createShortcut(data: Prisma.WaShortcutUncheckedCreateInput) {
    return prisma.waShortcut.create({ data });
  },
  createShortcuts(data: Prisma.WaShortcutCreateManyInput[]) {
    return prisma.waShortcut.createMany({ data });
  },
  updateShortcut(id: string, data: Prisma.WaShortcutUncheckedUpdateInput) {
    return prisma.waShortcut.update({ where: { id }, data });
  },
  deleteShortcut(id: string) {
    return prisma.waShortcut.delete({ where: { id } });
  },
  async reorderShortcuts(branchId: string, items: Array<{ id: string; inMore: boolean }>): Promise<void> {
    await prisma.$transaction(
      items.map((it, idx) => prisma.waShortcut.updateMany({ where: { id: it.id, branchId }, data: { sortOrder: idx, inMore: it.inMore } })),
    );
  },

  /** Roles que pueden usar el chat de WhatsApp (para «Roles autorizados» de un atajo). */
  chatRoles() {
    return prisma.role.findMany({
      where: { permissions: { some: { permission: { module: 'whatsapp', action: 'view' } } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  },

  // ---------- Contexto dinámico ----------
  /** Voucher WiFi VIGENTE de la estadía (solo lectura: nunca asigna ni consume). */
  wifiForStays(stayIds: string[]) {
    return prisma.wifiCredential.findMany({
      where: { assignedStayId: { in: stayIds }, used: false },
      orderBy: { assignedAt: 'desc' },
      select: { assignedStayId: true, ssid: true, password: true, code: true, voucher: true },
    });
  },
  /** Hora de salida VIGENTE (incluye renovaciones y tiempo extra), leída en el momento. */
  staysNow(stayIds: string[]) {
    return prisma.stay.findMany({
      where: { id: { in: stayIds }, status: 'OPEN' },
      select: { id: true, plannedCheckoutAt: true, room: { select: { number: true } } },
    });
  },
};
