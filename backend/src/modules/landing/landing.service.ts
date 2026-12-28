import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { landingRepository } from './landing.repository';

const WELCOME_KEY = 'landing.welcome';
/**
 * Secciones del Club RIZZOS en la Landing Page (Setting `landing.club`, por sucursal).
 * PREPARADO: la página pública todavía NO lee estos interruptores; nada se publica hasta que se
 * autorice la puesta en marcha. Las promociones vendrán del motor centralizado de Promociones y campañas.
 */
const CLUB_KEY = 'landing.club';

const clubSchema = z.object({
  showClub: z.boolean(),
  showLevels: z.boolean(),
  showPromotions: z.boolean(),
  showRewards: z.boolean(),
  showPointsLookup: z.boolean(),
});
export type LandingClubConfig = z.infer<typeof clubSchema>;
const CLUB_DEFAULT: LandingClubConfig = { showClub: false, showLevels: false, showPromotions: false, showRewards: false, showPointsLookup: false };

export const updateLandingSchema = z.object({
  welcome: z.string().max(1000).optional().or(z.literal('')),
  club: clubSchema.partial().optional(),
});
export type UpdateLandingDto = z.infer<typeof updateLandingSchema>;

function parseClub(raw: string | null): LandingClubConfig {
  if (!raw) return { ...CLUB_DEFAULT };
  try {
    const parsed = clubSchema.partial().safeParse(JSON.parse(raw));
    return parsed.success ? { ...CLUB_DEFAULT, ...parsed.data } : { ...CLUB_DEFAULT };
  } catch {
    return { ...CLUB_DEFAULT };
  }
}

export const landingService = {
  async getConfig(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [welcome, club] = await Promise.all([
      landingRepository.getSetting(branchId, WELCOME_KEY), landingRepository.getSetting(branchId, CLUB_KEY),
    ]);
    return { branchId, welcome: welcome ?? '', club: parseClub(club), clubPublished: false };
  },

  async updateConfig(scope: RequestScope, dto: UpdateLandingDto) {
    const branchId = requireActiveBranch(scope);
    if (dto.welcome !== undefined) await landingRepository.upsertSetting(branchId, WELCOME_KEY, dto.welcome ?? '');
    if (dto.club) {
      const current = parseClub(await landingRepository.getSetting(branchId, CLUB_KEY));
      await landingRepository.upsertSetting(branchId, CLUB_KEY, JSON.stringify({ ...current, ...dto.club }));
    }
    return this.getConfig(scope);
  },
};
