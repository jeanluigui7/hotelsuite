import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import type { ApiResponse } from '../../core/models/api-response.model';
import type { WebAttribution } from './web-tracker.service';
import type { PublicAsset, PublicBooking, PublicPromotion, PublicServices, ResolvedCatalog, SiteConfig } from '../web/site-model';

export interface PublicBranch {
  id: string;
  name: string;
  legalName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  logoUrl?: string | null;
  currency: string;
  welcome?: string | null;
  landline?: string | null;
  mobile?: string | null;
  whatsapp?: string | null;
  mapsUrl?: string | null;
  website?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  tiktok?: string | null;
}

/** Published web configuration (WEB · FASE 02). site = null → never published (page keeps its previous look). */
export interface PublicWeb {
  site: SiteConfig | null;
  version: number;
  assets: Record<string, PublicAsset>;
  promotions: PublicPromotion[];
  /** FASE 05: services chosen for the web (null = the page keeps today's list). */
  services?: PublicServices | null;
  /** Published catalog resolved against the live PMS (null while nothing is published). */
  catalog: ResolvedCatalog | null;
  /** FASE 04 · online booking rules (null = off → the page consults by WhatsApp as before). */
  booking?: PublicBooking | null;
}

/** FASE 04 · what the client asks to quote / request (dates as YYYY-MM-DD, hour as HH:mm, Lima time). */
export interface BookingQuoteQuery {
  typeId: string; rateId: string; modalidad: 'PERNOCTE' | 'HORAS'; from: string; to?: string; time?: string; rooms: number;
}
export interface BookingQuote {
  available: boolean; categoryName: string; rateLabel: string; kind: 'NIGHT' | 'HOURS';
  entradaAt: string; salidaAt: string; nights: number | null; unitPrice: number; perRoom: number; rooms: number; total: number;
}
export interface BookingRequestBody extends BookingQuoteQuery {
  adults: number; children: number;
  contact: { firstName: string; lastName: string; phone: string; email: string; documentType: string | null; documentNumber: string };
  parking: { required: boolean; vehicles: number };
  note: string; acceptTerms: boolean; website: string; elapsedMs: number;
  /** FASE 05: promotion the client came from (reception validates it). */
  promotionId?: string | null;
  /** FASE 06: anonymous attribution of the visit (Estadísticas). */
  tracking?: WebAttribution;
}
export interface BookingRequestResult extends BookingQuote {
  code: string | null; hotel: string; message: string; responseTime: string; advancePct: number;
  promotion?: string | null;
}

export interface PublicRoomType {
  id: string;
  name: string;
  description?: string | null;
  capacity: number;
  basePrice?: string | number | null;
  attributes: { name: string; icon?: string | null }[];
  rates: { label: string; durationMinutes: number; price: string | number }[];
}

export interface PublicRooms {
  hotel: { id: string; name: string; currency: string };
  /** A web is published: the catalog lives in the main page (#habitaciones). */
  published?: boolean;
  /** FASE 07: anything but ONLINE → the main page shows the notice. */
  webStatus?: 'ONLINE' | 'MAINTENANCE' | 'OFF';
  roomTypes: PublicRoomType[];
}

export interface PublicRate {
  label: string;
  durationMinutes: number;
  price: number;
}

export interface PublicRoom {
  id: string;
  number: string;
  floor?: string | null;
  available: boolean;
  typeId: string;
  typeName: string;
  description?: string | null;
  capacity: number;
  attributes: { name: string; icon?: string | null }[];
  rates: PublicRate[];
  /** FASE 03 (published catalog only). */
  name?: string;
  featured?: boolean;
  galleryAssetIds?: string[];
}

export interface PublicLanding {
  hotel: PublicBranch;
  services: { name: string; icon?: string | null }[];
  roomTypes: { id: string; name: string }[];
  rooms: PublicRoom[];
  counts: { total: number; available: number };
  web?: PublicWeb;
  /** FASE 07 · status of the web set in Configuración (applies immediately). */
  webState?: PublicWebState;
}
export interface PublicWebState {
  status: 'ONLINE' | 'MAINTENANCE' | 'OFF';
  message: string;
  bookingPaused: boolean;
  bookingPausedMessage: string;
  slug: string | null;
  hasPrivacy: boolean;
}
export interface PublicPrivacy { hotel: string; text: string; updatedAt: string | null }

@Injectable({ providedIn: 'root' })
export class PublicApiService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  branch(id: string): Observable<ApiResponse<PublicBranch>> {
    return this.http.get<ApiResponse<PublicBranch>>(`${this.api}/public/branches/${id}`);
  }
  rooms(id: string): Observable<ApiResponse<PublicRooms>> {
    return this.http.get<ApiResponse<PublicRooms>>(`${this.api}/public/branches/${id}/rooms`);
  }
  /** FASE 07 · short link (/w/<slug>) → branch, web of the main address, privacy policy. */
  resolveSlug(slug: string): Observable<ApiResponse<{ branchId: string }>> {
    return this.http.get<ApiResponse<{ branchId: string }>>(`${this.api}/public/web/${encodeURIComponent(slug)}`);
  }
  home(): Observable<ApiResponse<{ branchId: string; slug: string | null } | null>> {
    return this.http.get<ApiResponse<{ branchId: string; slug: string | null } | null>>(`${this.api}/public/home`);
  }
  privacy(id: string): Observable<ApiResponse<PublicPrivacy>> {
    return this.http.get<ApiResponse<PublicPrivacy>>(`${this.api}/public/branches/${id}/privacy`);
  }
  landing(id: string): Observable<ApiResponse<PublicLanding>> {
    return this.http.get<ApiResponse<PublicLanding>>(`${this.api}/public/branches/${id}/landing`);
  }
  bookingQuote(id: string, q: BookingQuoteQuery): Observable<ApiResponse<BookingQuote>> {
    const params: Record<string, string> = { typeId: q.typeId, rateId: q.rateId, modalidad: q.modalidad, from: q.from, rooms: String(q.rooms) };
    if (q.to) params['to'] = q.to;
    if (q.time) params['time'] = q.time;
    return this.http.get<ApiResponse<BookingQuote>>(`${this.api}/public/branches/${id}/booking/quote`, { params });
  }
  bookingRequest(id: string, body: BookingRequestBody): Observable<ApiResponse<BookingRequestResult>> {
    return this.http.post<ApiResponse<BookingRequestResult>>(`${this.api}/public/branches/${id}/booking/requests`, body);
  }
}
