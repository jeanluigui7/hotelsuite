import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

export type ConversationFilter = 'all' | 'unread' | 'staying' | 'reservations' | 'lid' | 'pending' | 'archived';
/** active = «Conversaciones» (estadía activa o reserva vigente) · inactive = «Sin estadía activa». */
export type ConversationScope = 'active' | 'inactive' | 'all';
export type ConversationStatus = 'OPEN' | 'PENDING' | 'ATTENDED' | 'ARCHIVED';

export interface ChatStay {
  stayId: string;
  roomId: string;
  roomNumber: string;
  guestName: string;
  stayType: string;
  checkInAt: string;
  checkoutAt: string;
}

export interface Conversation {
  /** null = aún sin mensajes (se crea con el primer envío). */
  id: string | null;
  phone: string;
  phoneDisplay: string;
  /** Contacto que WhatsApp entrega solo con id anónimo (LID): número aún desconocido. */
  lidOnly: boolean;
  hasLid: boolean;
  /** Nombre visible sin prefijo (WhatsApp → huésped → PMS → teléfono). */
  name: string;
  /** Prefijo de habitación(es) activa(s) o «Reserva X», o null. */
  prefix: string | null;
  /** «108 | Carlos»: lo que se muestra en bandeja, encabezado y panel. */
  displayName: string;
  waName: string | null;
  /** Nombre legal del huésped si difiere del visible. */
  legalName: string | null;
  guestId: string | null;
  link: { guestId: string; guestName: string | null; source: string | null; linkedAt: string | null } | null;
  scope: 'active' | 'inactive';
  document: string | null;
  status: ConversationStatus;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastDirection: 'IN' | 'OUT' | null;
  stays: ChatStay[];
  reservation: { code: string | null; expectedCheckInAt: string } | null;
}

export interface ChatMessage {
  id: string;
  direction: 'IN' | 'OUT';
  type: 'TEXT' | 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'LOCATION';
  body: string | null;
  mediaName: string | null;
  mediaMime: string | null;
  origin: string;
  eventKey: string | null;
  status: string;
  simulated: boolean;
  lastError: string | null;
  sentByName: string | null;
  stayId: string | null;
  hasMedia: boolean;
  readInternallyAt: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface RecentConversation {
  id: string;
  displayName: string;
  prefix: string | null;
  name: string;
  scope: 'active' | 'inactive';
  unreadCount: number;
  preview: string | null;
  at: string | null;
}

export interface UnreadSummary {
  total: number;
  /** No leídos de «Conversaciones» (estadía/reserva vigente). */
  active: number;
  /** No leídos de «Sin estadía activa». */
  inactive: number;
  conversations: number;
  byStay: Record<string, number>;
  /** Conversación con no leídos de cada estadía (la card abre esa). */
  convByStay: Record<string, string>;
  recent: RecentConversation[];
}

export interface GuestMatch {
  id: string;
  fullName: string;
  document: string;
  phone: string | null;
  activeRooms: string[];
  blacklisted: boolean;
}

export interface SendChatInput {
  conversationId?: string;
  phone?: string;
  countryCode?: string;
  name?: string;
  guestId?: string;
  body?: string;
  attachment?: { name?: string; mime: string; data: string };
}

/** API de la bandeja y el chat de WhatsApp (uso operativo: permiso whatsapp). */
@Injectable({ providedIn: 'root' })
export class WaChatApiService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiUrl}/whatsapp`;

  list(params: { q?: string; scope: ConversationScope; filter: ConversationFilter; page: number; pageSize: number }): Observable<ApiResponse<Conversation[]>> {
    const p: Record<string, string> = { scope: params.scope, filter: params.filter, page: String(params.page), pageSize: String(params.pageSize) };
    if (params.q?.trim()) p['q'] = params.q.trim();
    return this.http.get<ApiResponse<Conversation[]>>(`${this.api}/conversations`, { params: p });
  }
  unread(): Observable<ApiResponse<UnreadSummary>> {
    return this.http.get<ApiResponse<UnreadSummary>>(`${this.api}/conversations/unread`);
  }
  resolve(phone: string, countryCode?: string): Observable<ApiResponse<Conversation>> {
    const p: Record<string, string> = { phone };
    if (countryCode) p['countryCode'] = countryCode;
    return this.http.get<ApiResponse<Conversation>>(`${this.api}/conversations/resolve`, { params: p });
  }
  get(id: string): Observable<ApiResponse<Conversation>> {
    return this.http.get<ApiResponse<Conversation>>(`${this.api}/conversations/${id}`);
  }
  messages(id: string, before?: string): Observable<ApiResponse<ChatMessage[]>> {
    const p: Record<string, string> = { take: '40' };
    if (before) p['before'] = before;
    return this.http.get<ApiResponse<ChatMessage[]>>(`${this.api}/conversations/${id}/messages`, { params: p });
  }
  messagesSince(id: string, since: string): Observable<ApiResponse<ChatMessage[]>> {
    return this.http.get<ApiResponse<ChatMessage[]>>(`${this.api}/conversations/${id}/messages`, { params: { since } });
  }
  markRead(id: string): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/conversations/${id}/read`, {});
  }
  setStatus(id: string, status: ConversationStatus): Observable<ApiResponse<Conversation>> {
    return this.http.post<ApiResponse<Conversation>>(`${this.api}/conversations/${id}/status`, { status });
  }
  send(body: SendChatInput): Observable<ApiResponse<{ conversationId: string; message: ChatMessage | null }>> {
    return this.http.post<ApiResponse<{ conversationId: string; message: ChatMessage | null }>>(`${this.api}/conversations/send`, body);
  }
  searchGuests(q: string): Observable<ApiResponse<GuestMatch[]>> {
    return this.http.get<ApiResponse<GuestMatch[]>>(`${this.api}/conversations/guest-search`, { params: { q } });
  }
  link(id: string, guestId: string): Observable<ApiResponse<{ conversation: Conversation; unified: boolean }>> {
    return this.http.post<ApiResponse<{ conversation: Conversation; unified: boolean }>>(`${this.api}/conversations/${id}/link`, { guestId });
  }
  unlink(id: string): Observable<ApiResponse<Conversation>> {
    return this.http.post<ApiResponse<Conversation>>(`${this.api}/conversations/${id}/unlink`, {});
  }
  media(messageId: string): Observable<Blob> {
    return this.http.get(`${this.api}/messages/${messageId}/media`, { responseType: 'blob' });
  }
}
