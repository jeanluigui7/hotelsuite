import type { ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { activeReservationPolicy } from '../reservations-config/reservations-config.service';
import type { ResolvedCatalog } from './catalog.service';
import type { BookingConfig } from './site.schema';

/**
 * WEB · FASE 04 — what the public page may offer for online reservation requests. Pure functions: the
 * inputs are the booking rules of the web config, the catalog already resolved against the live PMS
 * (only what is sold on the web) and Políticas de reservas (hours, advance, conditions texts).
 *
 * A category is bookable online only if it is sold on the web (published + active in the PMS) AND
 * enabled in «Reservas online»; its rates are the ones published in the catalog, enabled for online
 * booking and of an allowed modality (overnight / by the hour).
 */

export interface BookingRate { id: string; label: string; durationMinutes: number; price: number; kind: 'NIGHT' | 'HOURS' }
export interface BookingCategory { id: string; name: string; capacity: number; rates: BookingRate[] }
export interface BookingTerm { title: string; text: string }

export interface PublicBooking {
  /** REQUEST = request form; WHATSAPP = the web keeps sending a WhatsApp message (also when nothing is bookable). */
  mode: 'WHATSAPP' | 'REQUEST';
  categories: BookingCategory[];
  allowNights: boolean;
  allowHours: boolean;
  minAdvanceHours: number;
  maxAdvanceDays: number;
  minNights: number;
  maxNights: number;
  maxRooms: number;
  documentField: BookingConfig['documentField'];
  emailField: BookingConfig['emailField'];
  allowParking: boolean;
  requireTerms: boolean;
  /** Conditions read from Políticas de reservas (never copied into the web config). */
  terms: BookingTerm[];
  /** Minimum advance (%) that reception asks to confirm (Políticas de reservas). */
  advancePct: number;
  successMessage: string;
  responseTime: string;
  checkinTime: string;
  checkoutTime: string;
}

export function bookableCategories(cfg: BookingConfig, catalog: ResolvedCatalog): BookingCategory[] {
  const enabled = new Map(cfg.types.map((t) => [t.roomTypeId, new Set(t.rateIds)]));
  const out: BookingCategory[] = [];
  for (const c of catalog.categories) {
    const allowed = enabled.get(c.id);
    if (!allowed) continue;
    const rates: BookingRate[] = c.rates
      .filter((r) => allowed.has(r.id) && r.price > 0 && (r.pernocta ? cfg.allowNights : cfg.allowHours && r.durationMinutes > 0))
      .map((r) => ({ id: r.id, label: r.label, durationMinutes: r.durationMinutes, price: r.price, kind: r.pernocta ? 'NIGHT' : 'HOURS' }));
    if (rates.length) out.push({ id: c.id, name: c.name, capacity: c.capacity, rates });
  }
  return out;
}

/** Conditions shown to the client before sending the request (only the ones written in Políticas). */
export function bookingTerms(p: ReservasConfigDto): BookingTerm[] {
  const policy = activeReservationPolicy(p);
  const list: BookingTerm[] = [
    { title: policy?.nombre || 'Política de reservas', text: policy?.textoCliente ?? '' },
    { title: 'Pago y adelanto', text: p.condiciones.textoPago },
    { title: 'Cancelación', text: p.cancelacion.textoCancelacion },
    { title: 'No presentación', text: p.cancelacion.textoNoShow },
    { title: 'Reprogramación', text: p.condiciones.textoReprogramacion },
    { title: 'Aceptación', text: p.condiciones.textoAceptacion },
  ];
  return list.map((t) => ({ title: t.title, text: (t.text ?? '').trim() })).filter((t) => t.text);
}

/** Public view of the booking rules (null = online booking turned off → the page behaves as before). */
export function resolveBooking(cfg: BookingConfig, catalog: ResolvedCatalog | null, politicas: ReservasConfigDto): PublicBooking | null {
  if (!cfg.enabled) return null;
  const categories = cfg.mode === 'REQUEST' && catalog ? bookableCategories(cfg, catalog) : [];
  return {
    mode: cfg.mode === 'REQUEST' && categories.length ? 'REQUEST' : 'WHATSAPP',
    categories,
    allowNights: cfg.allowNights,
    allowHours: cfg.allowHours,
    minAdvanceHours: cfg.minAdvanceHours,
    maxAdvanceDays: cfg.maxAdvanceDays,
    minNights: cfg.minNights,
    maxNights: cfg.maxNights,
    maxRooms: cfg.maxRooms,
    documentField: cfg.documentField,
    emailField: cfg.emailField,
    allowParking: cfg.allowParking,
    requireTerms: cfg.requireTerms,
    terms: bookingTerms(politicas),
    advancePct: politicas.adelantos.minimoPct,
    successMessage: cfg.successMessage,
    responseTime: cfg.responseTime,
    checkinTime: politicas.horarios.checkinHora,
    checkoutTime: politicas.horarios.checkoutHora,
  };
}
