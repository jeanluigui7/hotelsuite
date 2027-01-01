import { Injectable } from '@angular/core';
import { environment } from '../../../environments/environment';

/** Events the page sends (the booking request itself is recorded by the server). */
export type WebTrackType = 'PAGE_VIEW' | 'CATEGORY_VIEW' | 'QUOTE' | 'BOOKING_OPEN' | 'PROMO_CLICK' | 'WHATSAPP_CLICK' | 'PHONE_CLICK';

/** Anonymous attribution sent with every event and with the booking request. */
export interface WebAttribution {
  visitorId: string | null;
  sessionId: string | null;
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
}

const VISITOR_KEY = 'rz_web_vid';
const SESSION_KEY = 'rz_web_sid';
const ORIGIN_KEY = 'rz_web_src';

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

function storageGet(s: Storage | undefined, key: string): string | null {
  try { return s?.getItem(key) ?? null; } catch { return null; }
}
function storageSet(s: Storage | undefined, key: string, value: string): void {
  try { s?.setItem(key, value); } catch { /* private mode: ids live only in memory */ }
}

/**
 * WEB · FASE 06 — anonymous measurement of the public page. No cookies and nothing personal: a random
 * visitor id (localStorage), a random session id (sessionStorage) and where the session came from
 * (external referrer host and utm_* of the first page). Sending never affects the page: errors are
 * swallowed, and requests use keepalive so clicks that leave the page (WhatsApp) still arrive.
 */
@Injectable({ providedIn: 'root' })
export class WebTrackerService {
  private readonly api = environment.apiUrl;
  private memory: WebAttribution | null = null;
  private readonly sent = new Set<string>();

  attribution(): WebAttribution {
    if (this.memory) return this.memory;
    let visitorId = storageGet(globalThis.localStorage, VISITOR_KEY);
    if (!visitorId) { visitorId = randomId(); storageSet(globalThis.localStorage, VISITOR_KEY, visitorId); }
    let sessionId = storageGet(globalThis.sessionStorage, SESSION_KEY);
    if (!sessionId) { sessionId = randomId(); storageSet(globalThis.sessionStorage, SESSION_KEY, sessionId); }

    // Source of the session: decided on its first page and kept for the rest of it.
    let origin: Pick<WebAttribution, 'referrer' | 'utmSource' | 'utmMedium' | 'utmCampaign'> | null = null;
    const saved = storageGet(globalThis.sessionStorage, ORIGIN_KEY);
    if (saved) { try { origin = JSON.parse(saved); } catch { origin = null; } }
    if (!origin) {
      const q = new URLSearchParams(location.search);
      let referrer: string | null = null;
      try {
        const host = document.referrer ? new URL(document.referrer).hostname : '';
        referrer = host && host !== location.hostname ? host : null;
      } catch { referrer = null; }
      // FASE 07: the short link (/w/<slug>) passes the external referrer as _r (its redirect hides it).
      const passed = (q.get('_r') ?? '').trim().toLowerCase();
      if (!referrer && /^[a-z0-9.-]{3,200}$/.test(passed) && passed !== location.hostname) referrer = passed;
      const utm = (k: string) => (q.get(k) ?? '').trim().slice(0, 80) || null;
      origin = { referrer, utmSource: utm('utm_source'), utmMedium: utm('utm_medium'), utmCampaign: utm('utm_campaign') };
      storageSet(globalThis.sessionStorage, ORIGIN_KEY, JSON.stringify(origin));
    }
    this.memory = { visitorId, sessionId, ...origin };
    return this.memory;
  }

  /**
   * Sends one event. `once` deduplicates within this page load (e.g. one PAGE_VIEW, one QUOTE per
   * category). Never throws.
   */
  track(branchId: string, type: WebTrackType, extra: { roomTypeId?: string | null; promotionId?: string | null } = {}, once?: string): void {
    if (!branchId) return;
    if (once) {
      const key = `${type}|${once}`;
      if (this.sent.has(key)) return;
      this.sent.add(key);
    }
    try {
      const body = JSON.stringify({ type, ...this.attribution(), roomTypeId: extra.roomTypeId ?? null, promotionId: extra.promotionId ?? null });
      void fetch(`${this.api}/public/branches/${encodeURIComponent(branchId)}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'omit',
      }).catch(() => undefined);
    } catch {
      /* measurement must never break the page */
    }
  }
}
