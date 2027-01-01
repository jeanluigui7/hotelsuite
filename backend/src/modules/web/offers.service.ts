import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { offersRepository } from './offers.repository';
import {
  hiddenReason, moneyLabel, promotionFacts, resolvePromotions, resolveServices, seedOffers,
  type PromoRow, type PublicPromotion, type PublicServices,
} from './offers.view';
import type { OffersConfig } from './site.schema';

/**
 * WEB · FASE 05 — «Promociones y servicios». Loads the live PMS data (promotions engine, services
 * catalog, room attributes) and applies the web decisions with the rules of offers.view.
 */

interface Benefit { productId?: string | null; serviceConceptId?: string | null }

function benefitRefs(promos: PromoRow[]): { productIds: string[]; conceptIds: string[] } {
  const productIds = new Set<string>();
  const conceptIds = new Set<string>();
  for (const p of promos) {
    try {
      const list = JSON.parse(p.benefitsJson ?? '[]') as Benefit[];
      if (!Array.isArray(list)) continue;
      for (const b of list) {
        if (b.productId) productIds.add(b.productId);
        if (b.serviceConceptId) conceptIds.add(b.serviceConceptId);
      }
    } catch { /* invalid JSON: no names needed */ }
  }
  return { productIds: [...productIds], conceptIds: [...conceptIds] };
}

async function load(branchId: string) {
  const [promos, concepts, attributes, branch] = await Promise.all([
    offersRepository.promotions(branchId),
    offersRepository.serviceConcepts(branchId),
    offersRepository.attributes(branchId),
    offersRepository.currency(branchId),
  ]);
  const refs = benefitRefs(promos);
  const names = await offersRepository.names(branchId, refs.productIds, refs.conceptIds);
  return { promos, concepts, attributes, names, currency: branch?.currency ?? 'PEN' };
}

const dateOnly = (d: Date | null): string | null => (d ? new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 10) : null);

export const offersService = {
  /** PMS data the «Promociones y servicios» editor needs + the starting proposal (today's page). */
  async source(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const { promos, concepts, attributes, names, currency } = await load(branchId);
    const now = new Date();
    return {
      currency,
      promotions: promos.map((p) => {
        const f = promotionFacts(p, names, currency, now);
        return {
          id: p.id, name: p.name, description: p.description ?? '', code: p.code, global: p.branchId === null,
          status: p.status, phase: f.phase, landing: f.landing, startsAt: dateOnly(p.startsAt), endsAt: dateOnly(p.endsAt),
          benefits: f.benefits, conditions: f.conditions, schedule: f.schedule, pointsOnly: f.pointsOnly, clubOnly: f.clubOnly,
          /** Why it would not be shown even if published ('' = it would be shown). */
          hiddenReason: hiddenReason(f),
        };
      }),
      concepts: concepts.map((c) => ({
        id: c.id, name: c.name, description: c.description ?? '', price: Number(c.price), priceLabel: moneyLabel(currency, Number(c.price)),
        category: c.group.category.name, group: c.group.name,
        active: c.status === 'active' && c.group.status === 'active' && c.group.category.status === 'active',
      })).sort((a, b) => a.category.localeCompare(b.category, 'es') || a.group.localeCompare(b.group, 'es') || a.name.localeCompare(b.name, 'es')),
      attributes: attributes.map((a) => ({ id: a.id, name: a.name, icon: a.icon, active: a.status === 'active', roomTypes: a.roomTypes.length })),
      roomTypes: names.types.filter((t) => t.status === 'active').map((t) => ({ id: t.id, name: t.name })),
      seed: seedOffers(promos, concepts, attributes, new Date()),
    };
  },

  /** Applies the web decisions to the live PMS data (public page and preview). */
  async resolve(branchId: string, offers: OffersConfig, opts: { promotions?: boolean } = {}): Promise<{ promotions: PublicPromotion[]; services: PublicServices | null }> {
    const { promos, concepts, attributes, names, currency } = await load(branchId);
    return {
      promotions: opts.promotions === false ? [] : resolvePromotions(offers.promotions, promos, names, currency, new Date()),
      services: resolveServices(offers.services, concepts, attributes),
    };
  },

  /** Promotion names for the media library labels («Promociones · 2x1 de verano»). */
  async promotionNames(branchId: string): Promise<Map<string, string>> {
    const promos = await offersRepository.promotions(branchId);
    return new Map(promos.map((p) => [p.id, p.name]));
  },

  /** Summary alerts: published promotions that end soon or are not visible, services without description. */
  async summaryAlerts(branchId: string, offers: OffersConfig | null) {
    if (!offers) return { endingSoon: [] as string[], notVisible: [] as string[], servicesWithoutText: 0 };
    const { promos, concepts, attributes, names, currency } = await load(branchId);
    const now = new Date();
    const soon = now.getTime() + 7 * 86_400_000;
    const byId = new Map(promos.map((p) => [p.id, p]));
    const endingSoon: string[] = [];
    const notVisible: string[] = [];
    if (offers.promotions.initialized) {
      for (const it of offers.promotions.items.filter((x) => x.published)) {
        const p = byId.get(it.promotionId);
        if (!p) { notVisible.push(`${it.title || 'Promoción eliminada'} (ya no existe en el motor)`); continue; }
        const reason = hiddenReason(promotionFacts(p, names, currency, now));
        if (reason) notVisible.push(`${it.title || p.name} (${reason.charAt(0).toLowerCase()}${reason.slice(1)})`);
        else if (p.endsAt && p.endsAt.getTime() <= soon) endingSoon.push(`${it.title || p.name} (hasta el ${dateOnly(p.endsAt)?.split('-').reverse().join('/')})`);
      }
    }
    const services = resolveServices(offers.services, concepts, attributes);
    const servicesWithoutText = services ? services.groups.reduce((n, g) => n + g.items.filter((i) => !i.description).length, 0) : 0;
    return { endingSoon, notVisible, servicesWithoutText };
  },
};
