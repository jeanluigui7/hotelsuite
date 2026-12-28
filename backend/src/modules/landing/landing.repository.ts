import { prisma } from '../../config/prisma';

/** Acceso a la tabla Setting para la configuración de la Landing Page (único punto que toca Prisma). */
export const landingRepository = {
  async getSetting(branchId: string, key: string): Promise<string | null> {
    const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
    return s?.value ?? null;
  },
  async upsertSetting(branchId: string, key: string, value: string): Promise<void> {
    await prisma.setting.upsert({ where: { branchId_key: { branchId, key } }, update: { value }, create: { branchId, key, value } });
  },
};
