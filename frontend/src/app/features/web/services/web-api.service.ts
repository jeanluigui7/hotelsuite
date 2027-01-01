import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

export type WebAlertKind = 'PHOTO' | 'DESCRIPTION' | 'RATE' | 'CONFIG' | 'OFFERS_HIDDEN' | 'OFFERS_ENDING' | 'OFFERS_TEXT';
export type WebAlertSeverity = 'warning' | 'critical' | 'info';
export interface WebAlert {
  kind: WebAlertKind;
  severity: WebAlertSeverity;
  title: string;
  detail: string;
  route: string;
  items?: string[];
}
// ── FASE 06 · Estadísticas ──
export interface WebStatsKpis {
  visits: number; visitors: number; requests: number; confirmed: number; arrived: number; pending: number;
  conversion: number | null; confirmRate: number | null; reservedValue: number;
  whatsappClicks: number; phoneClicks: number; promoClicks: number; avgAttendMinutes: number | null;
}
export interface WebStatsRequest {
  id: string; code: string | null; createdAt: string; contactName: string | null; category: string; checkInAt: string;
  status: string; total: number | null; promotion: string | null; source: string | null;
  attendedAt: string | null; attendMinutes: number | null; waitingMinutes: number | null;
}
export interface WebStats {
  period: { from: string; to: string; days: number; previousFrom: string; previousTo: string };
  measuredSince: string | null;
  truncated: boolean;
  kpis: WebStatsKpis;
  previous: WebStatsKpis;
  daily: Array<{ date: string; visits: number; requests: number; confirmed: number }>;
  devices: Array<{ key: string; visits: number; pct: number | null }>;
  sources: Array<{ key: string; visits: number; pct: number | null; requests: number }>;
  campaigns: Array<{ name: string; visits: number; requests: number }>;
  funnel: Array<{ key: string; label: string; value: number; pct: number | null }>;
  categories: Array<{ id: string; name: string; views: number; quotes: number; opens: number; interested: number; requests: number; confirmed: number; reservedValue: number; conversion: number | null }>;
  requests: WebStatsRequest[];
  requestsTotal: number;
  promotions: Array<{ name: string; clicks: number; requests: number; confirmed: number; confirmRate: number | null }>;
}

export type WebIntegrationState = 'OK' | 'OFF' | 'PENDING' | 'NOT_CONFIGURED';
export interface WebIntegration {
  key: string;
  label: string;
  state: WebIntegrationState;
  detail: string;
  route: string;
}
export interface WebSummary {
  branch: { id: string; name: string; status: string };
  web: { published: boolean; publicPath: string; roomsPath: string };
  totals: { categories: number; categoriesVisible: number; rooms: number; roomsVisible: number };
  integrations: WebIntegration[];
  alerts: WebAlert[];
  visibilityRule: 'ACTIVE_STATUS';
}

/** WEB Y RESERVAS ONLINE · FASE 01 — Resumen (solo lectura, datos reales del PMS). */
@Injectable({ providedIn: 'root' })
export class WebApiService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  summary(): Observable<ApiResponse<WebSummary>> {
    return this.http.get<ApiResponse<WebSummary>>(`${this.api}/web/summary`);
  }

  /** FASE 06 · Estadísticas of a period (inclusive days, Lima time). */
  stats(from: string, to: string): Observable<ApiResponse<WebStats>> {
    return this.http.get<ApiResponse<WebStats>>(`${this.api}/web/stats`, { params: { from, to } });
  }
}
