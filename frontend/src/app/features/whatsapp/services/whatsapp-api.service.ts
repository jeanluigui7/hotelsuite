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

// ── Eventos (mensajes automáticos + notificaciones internas) ──
export type EventAudience = 'GUEST' | 'INTERNAL';
export interface EventCatalogItem {
  key: string;
  audience: EventAudience;
  title: string;
  description: string;
  variables: string[];
  defaultTemplate: string;
  minutesBefore: number | null;
  /** STAY = estadía · LOYALTY = Fidelización (Club RIZZOS). */
  category?: 'STAY' | 'LOYALTY';
  /** Sin disparador conectado: no se envía ni admite prueba. */
  comingSoon?: boolean;
}
export interface Recipient { phone: string; label: string }
export interface GuestEventConfig {
  enabled: boolean;
  title: string;
  template: string;
  options: Record<string, boolean>;
  minutesBefore?: number;
}
export interface InternalEventConfig {
  enabled: boolean;
  title: string;
  template: string;
  instanceId: string | null;
  recipients: Recipient[];
}
export interface EventsConfig {
  autoSend: boolean;
  aiAgent: boolean;
  defaultInstanceId: string | null;
  owners: Recipient[];
  guest: Record<string, GuestEventConfig>;
  internal: Record<string, InternalEventConfig>;
}
export interface EventsConfigResponse {
  config: EventsConfig;
  catalog: EventCatalogItem[];
  welcomeOptions: { key: string; label: string; default: boolean }[];
}
export interface EventsConfigUpdate {
  autoSend?: boolean;
  defaultInstanceId?: string | null;
  owners?: Recipient[];
  guest?: Record<string, GuestEventConfig>;
  internal?: Record<string, InternalEventConfig>;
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
  /** Recupera desde WhatsApp los mensajes de las últimas `hours` horas que no llegaron al PMS. */
  sync(id: string, hours = 72): Observable<ApiResponse<{ scanned: number; imported: number; resolved: number; hours: number }>> {
    return this.http.post<ApiResponse<{ scanned: number; imported: number; resolved: number; hours: number }>>(`${this.api}/instances/${id}/sync`, { hours });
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

  // ── Eventos ──
  eventsConfig(): Observable<ApiResponse<EventsConfigResponse>> {
    return this.http.get<ApiResponse<EventsConfigResponse>>(`${this.api}/events/config`);
  }
  saveEventsConfig(body: EventsConfigUpdate): Observable<ApiResponse<EventsConfigResponse>> {
    return this.http.put<ApiResponse<EventsConfigResponse>>(`${this.api}/events/config`, body);
  }
  previewEvent(key: string, template: string, options?: Record<string, boolean>): Observable<ApiResponse<{ text: string; unknown: string[] }>> {
    return this.http.post<ApiResponse<{ text: string; unknown: string[] }>>(`${this.api}/events/preview`, { key, template, options });
  }
  testEvent(body: { key: string; template: string; options?: Record<string, boolean>; countryCode: string; number: string }): Observable<ApiResponse<TestResult>> {
    return this.http.post<ApiResponse<TestResult>>(`${this.api}/events/test`, body);
  }
}
