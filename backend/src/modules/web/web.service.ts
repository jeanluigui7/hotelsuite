import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { NotFoundError } from '../../shared/errors';
import { webRepository } from './web.repository';
import { siteService } from './site.service';
import { offersService } from './offers.service';
import { STATUS_LABEL, webConfigService } from './webconfig.service';

/**
 * WEB Y RESERVAS ONLINE · FASE 01 — Resumen (read-only, real PMS data only).
 *
 * "Visible en la web" = with a published catalog (FASE 03), the categories/rooms it sells (published AND
 * active in the PMS, rooms not blocked); without it, every ACTIVE room type and its rooms, as the
 * previous page. Publication also depends on the web status of Configuración (FASE 07).
 */
const MIN_DESCRIPTION = 20;

export type AlertKind = 'PHOTO' | 'DESCRIPTION' | 'RATE' | 'CONFIG' | 'OFFERS_HIDDEN' | 'OFFERS_ENDING' | 'OFFERS_TEXT';
export type AlertSeverity = 'warning' | 'critical' | 'info';
export interface WebAlert {
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  detail: string;
  /** PMS screen where it is fixed. */
  route: string;
  items?: string[];
}

type IntegrationState = 'OK' | 'OFF' | 'PENDING' | 'NOT_CONFIGURED';
export interface WebIntegration {
  key: string;
  label: string;
  state: IntegrationState;
  detail: string;
  route: string;
}

function parseJson<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const webService = {
  async summary(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const branch = await webRepository.branch(branchId);
    if (!branch) throw new NotFoundError('Sucursal no encontrada');

    const [types, rooms, settings, waInstances, promos, site, bookingPub, bookingStates, offersStates] = await Promise.all([
      webRepository.roomTypes(branchId),
      webRepository.rooms(branchId),
      webRepository.settings(branchId, ['landing.welcome', 'landing.club']),
      webRepository.whatsappInstances(branchId),
      webRepository.activePromotionsChannels(branchId, new Date()),
      siteService.summaryInfo(branchId),
      siteService.publishedBooking(branchId),
      siteService.bookingStates(branchId),
      siteService.offersStates(branchId),
    ]);
    const [webCfg, publicSite] = await Promise.all([webConfigService.forBranch(branchId), siteService.publicSite(branchId)]);
    const soldCatalog = publicSite.catalog;
    const offerAlerts = await offersService.summaryAlerts(branchId, offersStates.published);
    const setting = (k: string): string | undefined => settings.find((s) => s.key === k)?.value;

    const activeTypes = types.filter((t) => t.status === 'active');
    const visibleRooms = rooms.filter((r) => r.roomType.status === 'active');
    const published = branch.status === 'active' && webCfg.status === 'ONLINE';

    // ---- Alerts (only about what is visible on the web) ----
    const alerts: WebAlert[] = [];
    const noPhoto = visibleRooms.filter((r) => !r.imageUrl || !r.imageUrl.trim());
    if (noPhoto.length) {
      alerts.push({
        kind: 'PHOTO', severity: 'warning',
        title: `${noPhoto.length} habitación(es) visibles sin fotografía`,
        detail: 'Las habitaciones visibles en la web no tienen foto cargada.',
        route: '/operations/habitaciones',
        items: noPhoto.map((r) => `Hab. ${r.number} · ${r.roomType.name}`),
      });
    }
    const badDesc = activeTypes.filter((t) => (t.description ?? '').trim().length < MIN_DESCRIPTION);
    if (badDesc.length) {
      alerts.push({
        kind: 'DESCRIPTION', severity: 'warning',
        title: `${badDesc.length} categoría(s) con descripción incompleta`,
        detail: `Categorías activas sin descripción o con menos de ${MIN_DESCRIPTION} caracteres.`,
        route: '/settings/tipos-habitacion',
        items: badDesc.map((t) => ((t.description ?? '').trim() ? `${t.name} (descripción muy corta)` : `${t.name} (sin descripción)`)),
      });
    }
    const rateIssues: string[] = [];
    for (const t of activeTypes) {
      if (!t.rates.length) {
        rateIssues.push(`${t.name}: sin tarifas activas`);
        continue;
      }
      for (const r of t.rates) {
        if (!(Number(r.price) > 0)) rateIssues.push(`${t.name} · ${r.label}: precio en cero o negativo`);
        if (!(r.durationMinutes > 0)) rateIssues.push(`${t.name} · ${r.label}: duración inválida`);
      }
    }
    if (rateIssues.length) {
      alerts.push({
        kind: 'RATE', severity: 'critical',
        title: `${rateIssues.length} problema(s) de tarifas`,
        detail: 'Categorías visibles sin tarifa activa o con tarifas de precio/duración inválidos.',
        route: '/settings/tarifas-base',
        items: rateIssues,
      });
    }
    const pending: string[] = [];
    const welcome = site.exists ? site.welcome : setting('landing.welcome');
    if (!(welcome ?? '').trim()) pending.push('Texto de bienvenida sin configurar');
    const hasPhone = [branch.landline, branch.mobile, branch.phone].some((p) => (p ?? '').trim());
    if (!hasPhone) pending.push('Hotel sin teléfono de contacto');
    if (!(branch.address ?? '').trim()) pending.push('Hotel sin dirección');
    if (!(branch.email ?? '').trim()) pending.push('Hotel sin correo electrónico');
    if (!(branch.logoUrl ?? '').trim()) pending.push('Hotel sin logo');
    if (!activeTypes.length) pending.push('No hay categorías activas: la web no muestra habitaciones');
    if (pending.length) {
      alerts.push({
        kind: 'CONFIG', severity: 'info',
        title: `${pending.length} configuración(es) pendiente(s)`,
        detail: 'Datos que la web necesita para mostrarse completa.',
        route: pending.some((p) => p.startsWith('Hotel')) ? '/settings/hotel' : '/web/diseno',
        items: pending,
      });
    }

    // FASE 05 · Promociones y servicios (only what the PUBLISHED web decides).
    if (offerAlerts.notVisible.length) {
      alerts.push({
        kind: 'OFFERS_HIDDEN', severity: 'warning',
        title: `${offerAlerts.notVisible.length} promoción(es) publicada(s) que no se muestran`,
        detail: 'Están marcadas para la web, pero el motor de promociones no las tiene vigentes o con canal Landing Page.',
        route: '/web/promociones-servicios',
        items: offerAlerts.notVisible,
      });
    }
    if (offerAlerts.endingSoon.length) {
      alerts.push({
        kind: 'OFFERS_ENDING', severity: 'info',
        title: `${offerAlerts.endingSoon.length} promoción(es) de la web vencen en 7 días o menos`,
        detail: 'Al vencer se ocultan solas de la web.',
        route: '/fidelizacion/promociones',
        items: offerAlerts.endingSoon,
      });
    }
    if (offerAlerts.servicesWithoutText) {
      alerts.push({
        kind: 'OFFERS_TEXT', severity: 'info',
        title: `${offerAlerts.servicesWithoutText} servicio(s) de la web sin descripción`,
        detail: 'Una descripción corta ayuda al cliente a entender qué incluye cada servicio.',
        route: '/web/promociones-servicios',
      });
    }

    // ---- Existing integrations ----
    const waConnected = waInstances.some((i) => i.status === 'CONNECTED');
    const club = parseJson<Record<string, boolean>>(setting('landing.club')) ?? {};
    const clubOn = Object.values(club).filter(Boolean).length;
    const landingPromos = promos.filter((p) => (parseJson<string[]>(p.channelsJson ?? undefined) ?? []).includes('LANDING')).length;
    const integrations: WebIntegration[] = [
      {
        key: 'whatsapp', label: 'WhatsApp',
        state: !waInstances.length ? 'NOT_CONFIGURED' : waConnected ? 'OK' : 'OFF',
        detail: !waInstances.length ? 'Sin instancia configurada' : waConnected ? 'Instancia conectada' : 'Instancia desconectada',
        route: '/whatsapp/instancias',
      },
      {
        key: 'club', label: 'Club RIZZOS en la web',
        state: 'PENDING',
        detail: clubOn ? `${clubOn} sección(es) preparada(s), sin publicar` : 'Secciones apagadas, sin publicar',
        route: '/web/diseno',
      },
      offersStates.published?.promotions.initialized
        ? {
            key: 'promotions', label: 'Promociones en la web', state: 'OK' as const,
            detail: `${offersStates.published.promotions.items.filter((x) => x.published).length} marcada(s) para la web`
              + (offerAlerts.notVisible.length ? ` · ${offerAlerts.notVisible.length} no vigente(s)` : '') + '; se ven si la sección Promociones está activa',
            route: '/web/promociones-servicios',
          }
        : {
            key: 'promotions', label: 'Promociones con canal Landing Page',
            state: 'PENDING' as const,
            detail: `${landingPromos} activa(s); se muestran todas (sin elegir) si la sección Promociones está activa y publicada`,
            route: '/web/promociones-servicios',
          },
      // FASE 04 · what the PUBLISHED web really offers (REQUEST only if some category is bookable).
      bookingPub?.booking.mode === 'REQUEST'
        ? {
            key: 'booking', label: 'Reservas online', state: 'OK' as const,
            detail: `Solicitudes de reserva activas · ${bookingPub.booking.categories.length} categoría(s) reservable(s)`,
            route: '/web/reservas-online',
          }
        : {
            key: 'booking', label: 'Reservas online',
            state: (bookingStates.draft?.enabled && bookingStates.draft.mode === 'REQUEST' ? 'PENDING' : 'NOT_CONFIGURED') as 'PENDING' | 'NOT_CONFIGURED',
            detail: bookingStates.draft?.enabled && bookingStates.draft.mode === 'REQUEST'
              ? 'Configuradas en el borrador, sin publicar'
              : bookingPub ? 'Activas solo como consulta por WhatsApp' : 'Desactivadas: la web consulta por WhatsApp',
            route: '/web/reservas-online',
          },
    ];

    return {
      branch: { id: branch.id, name: branch.name, status: branch.status },
      site: { publishedVersion: site.publishedVersion, publishedAt: site.publishedAt, hasUnpublishedChanges: site.hasUnpublishedChanges },
      web: {
        published, publicPath: `/landing/${branch.id}`, roomsPath: `/landing/${branch.id}/habitaciones`,
        branchActive: branch.status === 'active', status: webCfg.status, statusLabel: STATUS_LABEL[webCfg.status],
        bookingPaused: webCfg.bookingPaused, shortPath: webCfg.slug ? `/w/${webCfg.slug}` : null,
        catalogPublished: !!soldCatalog,
      },
      totals: {
        categories: types.length,
        categoriesVisible: soldCatalog ? soldCatalog.categories.length : activeTypes.length,
        rooms: rooms.length,
        roomsVisible: soldCatalog ? soldCatalog.rooms.length : visibleRooms.length,
      },
      integrations,
      alerts,
      visibilityRule: 'ACTIVE_STATUS' as const,
    };
  },
};
