import { HttpClient, HttpEvent } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type {
  BookingConfig, CatalogConfig, OffersConfig, PublicAsset, PublicBooking, PublicPromotion, PublicServices, ResolvedCatalog, SiteConfig,
} from '../site-model';

export interface SiteHotelData {
  name: string; legalName: string | null; logoUrl: string | null; address: string | null; mapsUrl: string | null;
  email: string | null; landline: string | null; mobile: string | null; whatsapp: string | null;
  website: string | null; facebook: string | null; instagram: string | null; tiktok: string | null; currency: string;
}

export interface SiteState {
  branchId: string;
  draft: SiteConfig;
  revision: number;
  draftUpdatedAt: string;
  draftUpdatedBy: string | null;
  published: { version: number; at: string | null; by: string | null } | null;
  hasUnpublishedChanges: boolean;
  hotel: SiteHotelData | null;
  clubConfigured: boolean;
  promotions: (PublicPromotion & { startsAt?: string | null })[];
}

export interface SitePublication { id: string; version: number; publishedAt: string; publishedBy: string | null; note: string | null }

export const MEDIA_FOLDERS = ['FOTOS', 'HABITACIONES', 'VIDEOS', 'AUDIO', 'BANNERS', 'LOGOS', 'PROMOCIONES', 'GENERAL'] as const;
export type MediaFolder = (typeof MEDIA_FOLDERS)[number];
export const FOLDER_LABEL: Record<MediaFolder, string> = {
  FOTOS: 'Fotografías', HABITACIONES: 'Habitaciones', VIDEOS: 'Videos', AUDIO: 'Audio', BANNERS: 'Banners', LOGOS: 'Logotipos',
  PROMOCIONES: 'Promocionales', GENERAL: 'General',
};

/** FASE 03 — PMS data reused by the catalog editor (read live, never copied into the web config). */
export interface PmsAttribute { id: string; name: string; icon: string | null; status: string }
export interface PmsRate { id: string; label: string; durationMinutes: number; price: number; status: string; special: boolean; pernocta: boolean }
export interface PmsRoomType {
  id: string; name: string; description: string | null; capacity: number; status: string;
  attributes: PmsAttribute[]; rates: PmsRate[]; roomsCount: number;
}
export interface PmsRoom {
  id: string; number: string; floor: string | null; typeId: string; status: string; blocked: boolean; hasPmsPhoto: boolean;
  attributes: { id: string; name: string; icon: string | null }[];
}
export interface CatalogSource { currency: string; types: PmsRoomType[]; rooms: PmsRoom[]; seed: CatalogConfig }
export interface ImportPhotosResult {
  imported: { roomId: string; asset: PublicAsset; reused: boolean }[];
  skipped: { roomId: string; number: string | null; reason: string }[];
}

export interface CatalogPreview {
  catalog: ResolvedCatalog; assets: Record<string, PublicAsset>; booking: PublicBooking | null;
  /** FASE 05 (null when the offers were not sent). */
  promotions: PublicPromotion[] | null; services: PublicServices | null;
}

/** FASE 05 · datos del PMS para «Promociones y servicios». */
export interface OffersSourcePromotion {
  id: string; name: string; description: string; code: string | null; global: boolean; status: string; phase: string; landing: boolean;
  startsAt: string | null; endsAt: string | null; benefits: string[]; conditions: string[]; schedule: string | null;
  pointsOnly: boolean; clubOnly: boolean; hiddenReason: string;
}
export interface OffersSource {
  currency: string;
  promotions: OffersSourcePromotion[];
  concepts: { id: string; name: string; description: string; price: number; priceLabel: string; category: string; group: string; active: boolean }[];
  attributes: { id: string; name: string; icon: string | null; active: boolean; roomTypes: number }[];
  roomTypes: { id: string; name: string }[];
  seed: OffersConfig;
}

/** FASE 04 — datos que la pantalla Reservas online reutiliza de otros módulos (solo lectura). */
export interface BookingContext {
  politicas: { checkinTime: string; checkoutTime: string; advancePct: number; optimalPct: number; tentativesBlock: boolean; terms: { title: string; text: string }[] };
  whatsapp: { enabled: boolean; recipients: number; autoSend: boolean; guestTentativeEnabled: boolean };
  published: { enabled: boolean; mode: 'WHATSAPP' | 'REQUEST'; effectiveMode: 'WHATSAPP' | 'REQUEST' | null; categories: number };
  pendingRequests: number;
  latestRequests: { id: string; code: string | null; status: string; contactName: string | null; entradaAt: string; salidaAt: string | null; total: number | null; createdAt: string; roomTypes: string[] }[];
}

export interface MediaItem extends PublicAsset {
  folder: MediaFolder;
  originalName: string;
  originalMime: string;
  originalSizeBytes: number;
  sizeBytes: number;
  durationSec: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  uploadedBy: string | null;
  usage: { draft: string[]; published: string[]; other: string[]; inUse: boolean };
  replacedAsNew?: boolean;
  previousId?: string | null;
}

export interface MediaList {
  items: MediaItem[];
  storage: { usedBytes: number; quotaBytes: number };
  limits: { imageMaxBytes: number; videoMaxBytes: number; videoMaxSeconds: number; audioMaxBytes: number; audioMaxSeconds: number };
}

export interface UploadInput {
  file: File;
  poster?: Blob | null;
  folder?: MediaFolder;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
}

@Injectable({ providedIn: 'root' })
export class WebSiteApiService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/web`;

  state(): Observable<ApiResponse<SiteState>> {
    return this.http.get<ApiResponse<SiteState>>(`${this.base}/site`);
  }
  saveDraft(config: SiteConfig, revision: number): Observable<ApiResponse<SiteState>> {
    return this.http.put<ApiResponse<SiteState>>(`${this.base}/site/draft`, { config, revision });
  }
  publish(revision: number, note?: string): Observable<ApiResponse<SiteState>> {
    return this.http.post<ApiResponse<SiteState>>(`${this.base}/site/publish`, { revision, note: note || undefined });
  }
  discard(revision: number): Observable<ApiResponse<SiteState>> {
    return this.http.post<ApiResponse<SiteState>>(`${this.base}/site/discard`, { revision });
  }
  publications(): Observable<ApiResponse<SitePublication[]>> {
    return this.http.get<ApiResponse<SitePublication[]>>(`${this.base}/site/publications`);
  }
  restore(id: string, revision: number): Observable<ApiResponse<SiteState>> {
    return this.http.post<ApiResponse<SiteState>>(`${this.base}/site/publications/${id}/restore`, { revision });
  }

  media(): Observable<ApiResponse<MediaList>> {
    return this.http.get<ApiResponse<MediaList>>(`${this.base}/media`);
  }
  upload(input: UploadInput, replaceId?: string): Observable<HttpEvent<ApiResponse<MediaItem>>> {
    const fd = new FormData();
    fd.append('file', input.file, input.file.name);
    if (input.poster) fd.append('poster', input.poster, 'poster.jpg');
    if (input.folder) fd.append('folder', input.folder);
    if (input.durationSec) fd.append('durationSec', String(Math.round(input.durationSec * 100) / 100));
    if (input.width) fd.append('width', String(input.width));
    if (input.height) fd.append('height', String(input.height));
    const url = replaceId ? `${this.base}/media/${replaceId}/replace` : `${this.base}/media`;
    return this.http.post<ApiResponse<MediaItem>>(url, fd, { reportProgress: true, observe: 'events' });
  }
  updateMedia(id: string, dto: { name?: string; folder?: MediaFolder }): Observable<ApiResponse<MediaItem>> {
    return this.http.patch<ApiResponse<MediaItem>>(`${this.base}/media/${id}`, dto);
  }
  catalogSource(): Observable<ApiResponse<CatalogSource>> {
    return this.http.get<ApiResponse<CatalogSource>>(`${this.base}/catalog/source`);
  }
  catalogPreview(catalog: CatalogConfig, booking?: BookingConfig, offers?: OffersConfig): Observable<ApiResponse<CatalogPreview>> {
    return this.http.post<ApiResponse<CatalogPreview>>(`${this.base}/catalog/preview`, { catalog, booking, offers });
  }
  offersSource(): Observable<ApiResponse<OffersSource>> {
    return this.http.get<ApiResponse<OffersSource>>(`${this.base}/offers/source`);
  }
  bookingContext(): Observable<ApiResponse<BookingContext>> {
    return this.http.get<ApiResponse<BookingContext>>(`${this.base}/booking/context`);
  }
  importRoomPhotos(roomIds: string[]): Observable<ApiResponse<ImportPhotosResult>> {
    return this.http.post<ApiResponse<ImportPhotosResult>>(`${this.base}/catalog/import-photos`, { roomIds });
  }
  deleteMedia(id: string, confirm: boolean): Observable<ApiResponse<{ id: string; removedFromDraft: string[] }>> {
    return this.http.delete<ApiResponse<{ id: string; removedFromDraft: string[] }>>(`${this.base}/media/${id}`, { params: confirm ? { confirm: '1' } : {} });
  }
}
