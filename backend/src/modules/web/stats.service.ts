import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ValidationError } from '../../shared/errors';
import { statsRepository as repo } from './stats.repository';

/**
 * WEB · FASE 06 — «Estadísticas». Everything comes from real data: the anonymous events of the
 * public web (visits, categories, quotes, form, clicks) and the reservations created from the web
 * (Reservas module, origin WEB). Days are counted in Lima time. The «valor reservado» is the total
 * of the confirmed web reservations — it is NOT money collected (that lives only in Caja).
 */

const DAY_MS = 86_400_000;
const LIMA_OFFSET_MS = 5 * 3_600_000;
const MAX_SPAN_DAYS = 366;
const MAX_LIST = 500;

const CONFIRMED = new Set(['CONFIRMED', 'IN_STAY', 'FULFILLED']);
const ARRIVED = new Set(['IN_STAY', 'FULFILLED']);

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida');
export const statsQuerySchema = z.object({ from: dateStr.optional(), to: dateStr.optional() });
export type StatsQuery = z.infer<typeof statsQuerySchema>;

const limaDay = (d: Date): string => new Date(d.getTime() - LIMA_OFFSET_MS).toISOString().slice(0, 10);
const startOfLimaDay = (day: string): Date => new Date(`${day}T00:00:00.000-05:00`);
const addDays = (day: string, n: number): string => limaDay(new Date(startOfLimaDay(day).getTime() + n * DAY_MS + LIMA_OFFSET_MS));
const pct = (part: number, total: number): number | null => (total > 0 ? Math.round((part / total) * 1000) / 10 : null);
const money = (n: number): number => Math.round(n * 100) / 100;

type EventRow = Awaited<ReturnType<typeof repo.events>>[number];
type ResRow = Awaited<ReturnType<typeof repo.webReservations>>[number];

/** Session key of an event (events without a session count on their own). */
const sessionKey = (e: EventRow, i: number): string => e.sessionId ?? `event-${i}`;

/** Promotion named in the internal note of requests sent before the measurement existed. */
const promoFromNote = (note: string | null): string | null => note?.match(/Promoción elegida en la web: «([^»]+)»/)?.[1] ?? null;

interface Kpis {
  visits: number;
  visitors: number;
  requests: number;
  confirmed: number;
  arrived: number;
  pending: number;
  conversion: number | null;
  confirmRate: number | null;
  reservedValue: number;
  whatsappClicks: number;
  phoneClicks: number;
  promoClicks: number;
  avgAttendMinutes: number | null;
}

function kpisOf(events: EventRow[], reservations: ResRow[], attended: Map<string, Date>): Kpis {
  const visitSessions = new Set<string>();
  const visitors = new Set<string>();
  let wa = 0;
  let phone = 0;
  let promo = 0;
  events.forEach((e, i) => {
    if (e.type === 'PAGE_VIEW') visitSessions.add(sessionKey(e, i));
    if (e.visitorId) visitors.add(e.visitorId);
    if (e.type === 'WHATSAPP_CLICK') wa++;
    else if (e.type === 'PHONE_CLICK') phone++;
    else if (e.type === 'PROMO_CLICK') promo++;
  });
  const confirmed = reservations.filter((r) => CONFIRMED.has(r.status));
  const waits = reservations
    .map((r) => { const a = attended.get(r.id); return a ? (a.getTime() - r.createdAt.getTime()) / 60_000 : null; })
    .filter((m): m is number => m !== null && m >= 0);
  return {
    visits: visitSessions.size,
    visitors: visitors.size,
    requests: reservations.length,
    confirmed: confirmed.length,
    arrived: reservations.filter((r) => ARRIVED.has(r.status)).length,
    pending: reservations.filter((r) => r.status === 'PENDING').length,
    conversion: pct(reservations.length, visitSessions.size),
    confirmRate: pct(confirmed.length, reservations.length),
    reservedValue: money(confirmed.reduce((s, r) => s + Number(r.total ?? 0), 0)),
    whatsappClicks: wa,
    phoneClicks: phone,
    promoClicks: promo,
    avgAttendMinutes: waits.length ? Math.round(waits.reduce((s, m) => s + m, 0) / waits.length) : null,
  };
}

/** Period asked (inclusive days, Lima) → [from, to) instants, plus the previous period of equal length. */
function period(q: StatsQuery) {
  const today = limaDay(new Date());
  const toDay = q.to ?? today;
  const fromDay = q.from ?? addDays(toDay, -29);
  if (fromDay > toDay) throw new ValidationError('La fecha inicial no puede ser posterior a la final.');
  const span = Math.round((startOfLimaDay(toDay).getTime() - startOfLimaDay(fromDay).getTime()) / DAY_MS) + 1;
  if (span > MAX_SPAN_DAYS) throw new ValidationError('Elige un período de hasta 366 días.');
  const prevTo = addDays(fromDay, -1);
  const prevFrom = addDays(prevTo, -(span - 1));
  return {
    fromDay, toDay, span, prevFrom, prevTo,
    from: startOfLimaDay(fromDay), to: startOfLimaDay(addDays(toDay, 1)),
    pFrom: startOfLimaDay(prevFrom), pTo: startOfLimaDay(fromDay),
  };
}

export const statsService = {
  async stats(scope: RequestScope, q: StatsQuery) {
    const branchId = requireActiveBranch(scope);
    const p = period(q);

    const [events, reservations, prevEvents, prevReservations, measuredSince, roomTypes] = await Promise.all([
      repo.events(branchId, p.from, p.to),
      repo.webReservations(branchId, p.from, p.to),
      repo.events(branchId, p.pFrom, p.pTo),
      repo.webReservations(branchId, p.pFrom, p.pTo),
      repo.firstEventAt(branchId),
      repo.roomTypes(branchId),
    ]);
    const ids = reservations.map((r) => r.id);
    const [attended, prevAttended, submits] = await Promise.all([
      repo.firstStaffActions(branchId, ids),
      repo.firstStaffActions(branchId, prevReservations.map((r) => r.id)),
      repo.submitsOf(branchId, ids),
    ]);
    const submitOf = new Map(submits.filter((s) => s.reservationId).map((s) => [s.reservationId as string, s]));

    // Promotion names (clicks and requests).
    const promoIds = [...new Set([
      ...events.filter((e) => e.promotionId).map((e) => e.promotionId as string),
      ...submits.filter((s) => s.promotionId).map((s) => s.promotionId as string),
    ])];
    const promoName = new Map((await repo.promotionNames(promoIds)).map((x) => [x.id, x.name]));
    const typeName = new Map(roomTypes.map((t) => [t.id, t.name]));

    const kpis = kpisOf(events, reservations, attended);
    const previous = kpisOf(prevEvents, prevReservations, prevAttended);

    // ── Daily series (every day of the period, Lima) ──
    const days: Array<{ date: string; visits: number; requests: number; confirmed: number }> = [];
    const dayIdx = new Map<string, number>();
    for (let d = p.fromDay, i = 0; d <= p.toDay; d = addDays(d, 1), i++) {
      dayIdx.set(d, i);
      days.push({ date: d, visits: 0, requests: 0, confirmed: 0 });
    }
    const daySessions = new Map<string, Set<string>>();
    events.forEach((e, i) => {
      if (e.type !== 'PAGE_VIEW') return;
      const d = limaDay(e.createdAt);
      if (!daySessions.has(d)) daySessions.set(d, new Set());
      daySessions.get(d)!.add(sessionKey(e, i));
    });
    for (const [d, s] of daySessions) { const i = dayIdx.get(d); if (i !== undefined) days[i].visits = s.size; }
    for (const r of reservations) {
      const i = dayIdx.get(limaDay(r.createdAt));
      if (i === undefined) continue;
      days[i].requests++;
      if (CONFIRMED.has(r.status)) days[i].confirmed++;
    }

    // ── Sessions: device and source of their first event; funnel steps reached ──
    const sessions = new Map<string, { device: string; source: string; campaign: string | null; steps: Set<string>; visit: boolean }>();
    events.forEach((e, i) => {
      const k = sessionKey(e, i);
      let s = sessions.get(k);
      if (!s) { s = { device: e.device, source: e.source, campaign: e.campaign, steps: new Set(), visit: false }; sessions.set(k, s); }
      s.steps.add(e.type);
      if (e.type === 'PAGE_VIEW') s.visit = true;
    });
    const visitSessions = [...sessions.values()].filter((s) => s.visit);
    const countBy = (key: 'device' | 'source') => {
      const m = new Map<string, number>();
      for (const s of visitSessions) m.set(s[key], (m.get(s[key]) ?? 0) + 1);
      return m;
    };
    const requestsBySource = new Map<string, number>();
    const requestsByCampaign = new Map<string, number>();
    for (const r of reservations) {
      const s = submitOf.get(r.id);
      if (!s) continue;
      requestsBySource.set(s.source, (requestsBySource.get(s.source) ?? 0) + 1);
      if (s.campaign) requestsByCampaign.set(s.campaign, (requestsByCampaign.get(s.campaign) ?? 0) + 1);
    }
    const devices = [...countBy('device')].map(([key, visits]) => ({ key, visits, pct: pct(visits, visitSessions.length) }))
      .sort((a, b) => b.visits - a.visits);
    const bySource = countBy('source');
    const sources = [...new Set([...bySource.keys(), ...requestsBySource.keys()])]
      .map((key) => ({ key, visits: bySource.get(key) ?? 0, pct: pct(bySource.get(key) ?? 0, visitSessions.length), requests: requestsBySource.get(key) ?? 0 }))
      .sort((a, b) => b.visits - a.visits || b.requests - a.requests);
    const campaignVisits = new Map<string, number>();
    for (const s of visitSessions) if (s.campaign) campaignVisits.set(s.campaign, (campaignVisits.get(s.campaign) ?? 0) + 1);
    const campaigns = [...new Set([...campaignVisits.keys(), ...requestsByCampaign.keys()])]
      .map((name) => ({ name, visits: campaignVisits.get(name) ?? 0, requests: requestsByCampaign.get(name) ?? 0 }))
      .sort((a, b) => b.visits - a.visits || b.requests - a.requests)
      .slice(0, 15);

    const reached = (type: string) => visitSessions.filter((s) => s.steps.has(type)).length;
    const funnel = [
      { key: 'VISITS', label: 'Visitaron la web', value: kpis.visits },
      { key: 'CATEGORY_VIEW', label: 'Vieron una categoría', value: reached('CATEGORY_VIEW') },
      { key: 'QUOTE', label: 'Cotizaron', value: reached('QUOTE') },
      { key: 'BOOKING_OPEN', label: 'Abrieron el formulario', value: reached('BOOKING_OPEN') },
      { key: 'REQUESTS', label: 'Enviaron solicitud', value: kpis.requests },
      { key: 'CONFIRMED', label: 'Confirmadas', value: kpis.confirmed },
      { key: 'ARRIVED', label: 'Llegaron al hotel', value: kpis.arrived },
    ].map((s) => ({ ...s, pct: pct(s.value, kpis.visits) }));

    // ── Categories ──
    const cat = new Map<string, { views: Set<string>; quotes: Set<string>; opens: Set<string>; requests: number; confirmed: number; value: number }>();
    const catOf = (id: string) => {
      let c = cat.get(id);
      if (!c) { c = { views: new Set(), quotes: new Set(), opens: new Set(), requests: 0, confirmed: 0, value: 0 }; cat.set(id, c); }
      return c;
    };
    events.forEach((e, i) => {
      if (!e.roomTypeId) return;
      if (e.type === 'CATEGORY_VIEW') catOf(e.roomTypeId).views.add(sessionKey(e, i));
      else if (e.type === 'QUOTE') catOf(e.roomTypeId).quotes.add(sessionKey(e, i));
      else if (e.type === 'BOOKING_OPEN') catOf(e.roomTypeId).opens.add(sessionKey(e, i));
    });
    const resCategory = (r: ResRow) => typeName.get(r.roomTypeId) ?? r.rooms[0]?.roomTypeName ?? 'Categoría';
    for (const r of reservations) {
      const c = catOf(r.roomTypeId);
      c.requests++;
      if (CONFIRMED.has(r.status)) { c.confirmed++; c.value += Number(r.total ?? 0); }
    }
    const categories = [...cat].map(([id, c]) => {
      // Interested = sessions that viewed the category, quoted it or opened the form with it.
      const interested = new Set([...c.views, ...c.quotes, ...c.opens]).size;
      return {
      id,
      name: typeName.get(id) ?? reservations.find((r) => r.roomTypeId === id)?.rooms[0]?.roomTypeName ?? 'Categoría eliminada',
      views: c.views.size, quotes: c.quotes.size, opens: c.opens.size, interested,
      requests: c.requests, confirmed: c.confirmed, reservedValue: money(c.value),
      conversion: pct(c.requests, interested),
      };
    }).sort((a, b) => b.requests - a.requests || b.views - a.views);

    // ── Requests list ──
    const now = Date.now();
    const requests = reservations.slice(0, MAX_LIST).map((r) => {
      const s = submitOf.get(r.id);
      const at = attended.get(r.id) ?? null;
      const promotion = (s?.promotionId ? promoName.get(s.promotionId) : null) ?? promoFromNote(r.internalNote);
      return {
        id: r.id, code: r.code, createdAt: r.createdAt, contactName: r.contactName, category: resCategory(r),
        checkInAt: r.expectedCheckInAt, status: r.status, total: r.total === null ? null : Number(r.total),
        promotion, source: s?.source ?? null,
        attendedAt: at,
        attendMinutes: at ? Math.max(0, Math.round((at.getTime() - r.createdAt.getTime()) / 60_000)) : null,
        waitingMinutes: !at && r.status === 'PENDING' ? Math.round((now - r.createdAt.getTime()) / 60_000) : null,
      };
    });

    // ── Promotions (clicks + requests that came from each one) ──
    const promo = new Map<string, { name: string; clicks: number; requests: number; confirmed: number }>();
    const promoRow = (name: string) => {
      let x = promo.get(name);
      if (!x) { x = { name, clicks: 0, requests: 0, confirmed: 0 }; promo.set(name, x); }
      return x;
    };
    for (const e of events) if (e.type === 'PROMO_CLICK' && e.promotionId) promoRow(promoName.get(e.promotionId) ?? 'Promoción eliminada').clicks++;
    for (const r of requests) {
      if (!r.promotion) continue;
      const x = promoRow(r.promotion);
      x.requests++;
      if (CONFIRMED.has(r.status)) x.confirmed++;
    }
    const promotions = [...promo.values()].map((x) => ({ ...x, confirmRate: pct(x.confirmed, x.requests) }))
      .sort((a, b) => b.requests - a.requests || b.clicks - a.clicks);

    return {
      period: { from: p.fromDay, to: p.toDay, days: p.span, previousFrom: p.prevFrom, previousTo: p.prevTo },
      measuredSince,
      truncated: events.length >= 250_000,
      kpis,
      previous,
      daily: days,
      devices,
      sources,
      campaigns,
      funnel,
      categories,
      requests,
      requestsTotal: reservations.length,
      promotions,
    };
  },
};
