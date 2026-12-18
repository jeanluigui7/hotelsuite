import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

export type ConversationFilter = 'all' | 'unread' | 'staying' | 'reservations' | 'nostay' | 'pending' | 'archived';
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
  name: string;
  guestId: string | null;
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

export interface UnreadSummary {
  total: number;
  conversations: number;
  byStay: Record<string, number>;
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

  list(params: { q?: string; filter: ConversationFilter; page: number; pageSize: number }): Observable<ApiResponse<Conversation[]>> {
    const p: Record<string, string> = { filter: params.filter, page: String(params.page), pageSize: String(params.pageSize) };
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
  media(messageId: string): Observable<Blob> {
    return this.http.get(`${this.api}/messages/${messageId}/media`, { responseType: 'blob' });
  }
}
