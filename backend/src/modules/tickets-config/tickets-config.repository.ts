import { prisma } from '../../config/prisma';

/** Acceso a la tabla Setting para la configuración de Tickets (único punto que toca Prisma). */
export const ticketsConfigRepository = {
  async read(branchId: string, key: string): Promise<unknown | null> {
    const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
    if (!s?.value) return null;
    try { return JSON.parse(s.value); } catch { return null; }
  },
  async write(branchId: string, key: string, value: unknown): Promise<void> {
    const v = JSON.stringify(value);
    await prisma.setting.upsert({ where: { branchId_key: { branchId, key } }, update: { value: v }, create: { branchId, key, value: v } });
  },
};
