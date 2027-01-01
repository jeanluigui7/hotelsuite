import { z } from 'zod';
import { logger } from '../../config/logger';
import { eventsRepository as repo } from './events.repository';

/**
 * WEB · FASE 06 — anonymous measurement of the public web. Nothing personal is stored: no IP, no
 * cookies, no user agent. The browser sends two random ids (visitor in localStorage, session in
 * sessionStorage) and where the visit came from; the server keeps only the device type and the
 * classified source. Bots are dropped. Recording never breaks the page: failures are only logged.
 */

export const CLIENT_EVENT_TYPES = ['PAGE_VIEW', 'CATEGORY_VIEW', 'QUOTE', 'BOOKING_OPEN', 'PROMO_CLICK', 'WHATSAPP_CLICK', 'PHONE_CLICK'] as const;
export type WebEventType = (typeof CLIENT_EVENT_TYPES)[number] | 'BOOKING_SUBMIT';

export const WEB_SOURCES = ['DIRECT', 'GOOGLE', 'FACEBOOK', 'INSTAGRAM', 'WHATSAPP', 'TIKTOK', 'OTHER_SEARCH', 'OTHER_SITE', 'CAMPAIGN'] as const;
export type WebSource = (typeof WEB_SOURCES)[number];
export type WebDevice = 'MOBILE' | 'TABLET' | 'DESKTOP';

const RETENTION_MONTHS = 13;
const PURGE_EVERY_MS = 24 * 60 * 60 * 1000;
const BRANCH_CACHE_MS = 5 * 60 * 1000;

const randomId = z.string().trim().regex(/^[A-Za-z0-9_-]{8,40}$/).nullable().optional().catch(null);
const shortText = (max: number) => z.string().trim().max(max).nullable().optional().catch(null);

/** Where the visit came from (sent with every event of the session, and with the booking request). */
export const attributionSchema = z.object({
  visitorId: randomId,
  sessionId: randomId,
  referrer: shortText(300), // host (or URL) of the external page that sent the visitor; empty = direct
  utmSource: shortText(80),
  utmMedium: shortText(80),
  utmCampaign: shortText(80),
});
export type Attribution = z.infer<typeof attributionSchema>;

export const trackSchema = attributionSchema.extend({
  type: z.enum(CLIENT_EVENT_TYPES),
  roomTypeId: z.string().trim().max(64).nullable().optional(),
  promotionId: z.string().trim().max(64).nullable().optional(),
});
export type TrackDto = z.infer<typeof trackSchema>;

const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|facebot|embedly|whatsapp|telegram|skype|discord|slack|preview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|undici|go-http|java\/|okhttp|libwww|scrapy|phantom|puppeteer|playwright|selenium/i;

/** Device type from the user agent (the user agent itself is not stored). null = bot / no agent. */
export function deviceOf(ua: string | undefined | null): WebDevice | null {
  const s = (ua ?? '').trim();
  if (!s || BOT_UA.test(s)) return null;
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(s)) return 'TABLET';
  if (/mobi|iphone|ipod|android|windows phone|opera mini/i.test(s)) return 'MOBILE';
  return 'DESKTOP';
}

const hostOf = (ref: string): string => {
  const raw = ref.trim().toLowerCase();
  if (!raw) return '';
  try {
    return new URL(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const SOURCE_KEYWORDS: Array<[RegExp, WebSource]> = [
  [/google/, 'GOOGLE'],
  [/facebook|^fb$|^fb[._-]|messenger/, 'FACEBOOK'],
  [/instagram|^ig$|^ig[._-]/, 'INSTAGRAM'],
  [/whatsapp|^wa$|^wa[._-]|wa\.me/, 'WHATSAPP'],
  [/tiktok/, 'TIKTOK'],
];

/** Classified source + campaign label. utm_* wins over the referrer. */
export function sourceOf(a: Attribution): { source: WebSource; campaign: string | null } {
  const utm = (a.utmSource ?? '').trim().toLowerCase();
  const campaignLabel = [a.utmSource, a.utmCampaign].map((x) => (x ?? '').trim()).filter(Boolean).join(' / ').slice(0, 120) || null;
  if (utm) {
    const hit = SOURCE_KEYWORDS.find(([re]) => re.test(utm));
    return { source: hit ? hit[1] : 'CAMPAIGN', campaign: campaignLabel };
  }
  const host = hostOf(a.referrer ?? '');
  if (!host) return { source: 'DIRECT', campaign: campaignLabel };
  if (/(^|\.)google\./.test(host)) return { source: 'GOOGLE', campaign: campaignLabel };
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/.test(host)) return { source: 'FACEBOOK', campaign: campaignLabel };
  if (/(^|\.)instagram\.com$/.test(host)) return { source: 'INSTAGRAM', campaign: campaignLabel };
  if (/(^|\.)(whatsapp\.com|whatsapp\.net|wa\.me)$/.test(host)) return { source: 'WHATSAPP', campaign: campaignLabel };
  if (/(^|\.)tiktok\.com$/.test(host)) return { source: 'TIKTOK', campaign: campaignLabel };
  if (/(^|\.)(bing\.com|yahoo\.com|duckduckgo\.com|yandex\.\w+|ecosia\.org|baidu\.com|search\.brave\.com)$/.test(host)) {
    return { source: 'OTHER_SEARCH', campaign: campaignLabel };
  }
  return { source: 'OTHER_SITE', campaign: campaignLabel ?? host.slice(0, 120) };
}

const branchCache = new Map<string, { active: boolean; at: number }>();
let lastPurgeAt = 0;

async function branchIsActive(branchId: string): Promise<boolean> {
  const hit = branchCache.get(branchId);
  if (hit && Date.now() - hit.at < BRANCH_CACHE_MS) return hit.active;
  const b = await repo.findBranchStatus(branchId);
  const active = b?.status === 'active';
  branchCache.set(branchId, { active, at: Date.now() });
  return active;
}

function purgeIfDue(): void {
  const now = Date.now();
  if (now - lastPurgeAt < PURGE_EVERY_MS) return;
  lastPurgeAt = now;
  const limit = new Date(now);
  limit.setMonth(limit.getMonth() - RETENTION_MONTHS);
  repo.purgeBefore(limit)
    .then((r) => { if (r.count) logger.info({ removed: r.count }, 'web events retention purge'); })
    .catch((err: unknown) => logger.warn({ err }, 'web events retention purge failed'));
}

interface RecordExtra {
  roomTypeId?: string | null;
  promotionId?: string | null;
  reservationId?: string | null;
  /** Record even without a browser-like agent (the reservation already exists). */
  force?: boolean;
}

export const eventsService = {
  /**
   * Stores one event. Returns false when it was ignored (bot, inactive branch). Never throws on
   * storage errors: the public page must keep working whatever happens with the statistics.
   */
  async record(branchId: string, type: WebEventType, a: Attribution, ua: string | undefined, extra: RecordExtra = {}): Promise<boolean> {
    const device = deviceOf(ua) ?? (extra.force ? 'DESKTOP' : null);
    if (!device) return false;
    try {
      if (!(await branchIsActive(branchId))) return false;
      const { source, campaign } = sourceOf(a);
      await repo.create({
        branchId,
        type,
        visitorId: a.visitorId ?? null,
        sessionId: a.sessionId ?? null,
        device,
        source,
        campaign,
        roomTypeId: extra.roomTypeId || null,
        promotionId: extra.promotionId || null,
        reservationId: extra.reservationId || null,
      });
      purgeIfDue();
      return true;
    } catch (err) {
      logger.warn({ err, branchId, type }, 'web event not recorded');
      return false;
    }
  },

  /** Public endpoint: one event sent by the page. */
  track(branchId: string, dto: TrackDto, ua: string | undefined): Promise<boolean> {
    return this.record(branchId, dto.type, dto, ua, { roomTypeId: dto.roomTypeId, promotionId: dto.promotionId });
  },
};
