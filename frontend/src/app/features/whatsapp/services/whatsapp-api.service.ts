import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

export type InstanceStatus = 'DISCONNECTED' | 'CONNECTING' | 'PENDING_LINK' | 'CONNECTED' | 'ERROR';

export interface WhatsAppInstance {
  id: string;
  name: string;
  provider: string;
  description: string | null;
  phoneNumber: string | null;
  status: InstanceStatus;
  active: boolean;
  connectionMode: 'SIMULATED' | 'QR' | 'CLOUD';
  externalName: string | null;
  serverUrl: string | null;
  credentialRef: string | null;
  simulated: boolean;
  lastConnectedAt: string | null;
  lastStateAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderOption { value: string; label: string }

export interface InstanceInput {
  name: string;
  provider: string;
  description: string;
  phoneNumber: string;
  active: boolean;
}

export interface LinkResponse {
  instance: WhatsAppInstance;
  qr: string | null;
  qrExpiresInSec: number | null;
  simulated: boolean;
}

export interface TestResult {
  id: string;
  status: string;
  simulated: boolean;
  error: string | null;
  to: string | null;
}

export interface MessageTemplate {
  id: string;
  name: string;
  body: string;
  status: string;
}

export interface WaMessage {
  id: string;
  toPhone: string | null;
  body: string | null;
  status: string;
  origin: string;
  eventKey: string | null;
  simulated: boolean;
  lastError: string | null;
  createdAt: string;
}

export interface SendInput {
  templateId?: string;
  body?: string;
  to: string;
  variables: Record<string, string>;
}

export const TEMPLATE_VARIABLES = ['cliente', 'habitacion', 'fecha', 'hotel', 'total'];

@Injectable({ providedIn: 'root' })
export class WhatsappApiService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiUrl}/whatsapp`;

  providers(): Observable<ApiResponse<ProviderOption[]>> {
    return this.http.get<ApiResponse<ProviderOption[]>>(`${this.api}/providers`);
  }
  listInstances(): Observable<ApiResponse<WhatsAppInstance[]>> {
    return this.http.get<ApiResponse<WhatsAppInstance[]>>(`${this.api}/instances`);
  }
  createInstance(dto: InstanceInput): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances`, dto);
  }
  updateInstance(id: string, dto: Partial<InstanceInput>): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.put<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}`, dto);
  }
  link(id: string): Observable<ApiResponse<LinkResponse>> {
    return this.http.post<ApiResponse<LinkResponse>>(`${this.api}/instances/${id}/link`, {});
  }
  simulateLink(id: string): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}/simulate-link`, {});
  }
  refresh(id: string): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}/refresh`, {});
  }
  reconnect(id: string): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}/reconnect`, {});
  }
  disconnect(id: string): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}/disconnect`, {});
  }
  setActive(id: string, active: boolean): Observable<ApiResponse<WhatsAppInstance>> {
    return this.http.post<ApiResponse<WhatsAppInstance>>(`${this.api}/instances/${id}/active`, { active });
  }
  removeInstance(id: string): Observable<ApiResponse<{ success: boolean }>> {
    return this.http.delete<ApiResponse<{ success: boolean }>>(`${this.api}/instances/${id}`);
  }
  sendTest(id: string, dto: { countryCode: string; number: string; body: string }): Observable<ApiResponse<TestResult>> {
    return this.http.post<ApiResponse<TestResult>>(`${this.api}/instances/${id}/test`, dto);
  }

  listTemplates(): Observable<ApiResponse<MessageTemplate[]>> {
    return this.http.get<ApiResponse<MessageTemplate[]>>(`${this.api}/templates`);
  }
  createTemplate(dto: Partial<MessageTemplate>): Observable<ApiResponse<MessageTemplate>> {
    return this.http.post<ApiResponse<MessageTemplate>>(`${this.api}/templates`, dto);
  }
  updateTemplate(id: string, dto: Partial<MessageTemplate>): Observable<ApiResponse<MessageTemplate>> {
    return this.http.put<ApiResponse<MessageTemplate>>(`${this.api}/templates/${id}`, dto);
  }
  removeTemplate(id: string): Observable<ApiResponse<{ success: boolean }>> {
    return this.http.delete<ApiResponse<{ success: boolean }>>(`${this.api}/templates/${id}`);
  }

  send(input: SendInput): Observable<ApiResponse<WaMessage>> {
    return this.http.post<ApiResponse<WaMessage>>(`${this.api}/send`, input);
  }
  logs(): Observable<ApiResponse<WaMessage[]>> {
    return this.http.get<ApiResponse<WaMessage[]>>(`${this.api}/logs`);
  }

  getNotifyConfig(): Observable<ApiResponse<{ adminPhone: string }>> {
    return this.http.get<ApiResponse<{ adminPhone: string }>>(`${this.api}/notify-config`);
  }
  setNotifyConfig(adminPhone: string): Observable<ApiResponse<{ adminPhone: string }>> {
    return this.http.put<ApiResponse<{ adminPhone: string }>>(`${this.api}/notify-config`, { adminPhone });
  }
}
