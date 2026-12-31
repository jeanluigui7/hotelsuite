import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import type { ApiResponse } from '../../core/models/api-response.model';
import type { PublicAsset, PublicPromotion, ResolvedCatalog, SiteConfig } from '../web/site-model';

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
  /** Published catalog resolved against the live PMS (null while nothing is published). */
  catalog: ResolvedCatalog | null;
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
}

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
  landing(id: string): Observable<ApiResponse<PublicLanding>> {
    return this.http.get<ApiResponse<PublicLanding>>(`${this.api}/public/branches/${id}/landing`);
  }
}
