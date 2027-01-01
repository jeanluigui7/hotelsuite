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
}
