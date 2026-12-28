import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

/** Secciones del Club RIZZOS (preparadas: la página pública aún no las muestra). */
export interface LandingClubConfig {
  showClub: boolean;
  showLevels: boolean;
  showPromotions: boolean;
  showRewards: boolean;
  showPointsLookup: boolean;
}

export interface LandingConfig {
  branchId: string;
  welcome: string;
  club: LandingClubConfig;
  /** false mientras la fidelización no esté conectada a la página pública. */
  clubPublished: boolean;
}

@Injectable({ providedIn: 'root' })
export class LandingApiService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  get(): Observable<ApiResponse<LandingConfig>> {
    return this.http.get<ApiResponse<LandingConfig>>(`${this.api}/landing/config`);
  }
  update(body: { welcome?: string; club?: Partial<LandingClubConfig> }): Observable<ApiResponse<LandingConfig>> {
    return this.http.put<ApiResponse<LandingConfig>>(`${this.api}/landing/config`, body);
  }
}
