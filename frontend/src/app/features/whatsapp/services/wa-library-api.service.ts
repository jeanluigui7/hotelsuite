import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

/** Contexto de disponibilidad: con estadía activa, sin estadía activa o ambos. */
export type WaContext = 'ACTIVE' | 'INACTIVE' | 'BOTH';
export type ShortcutType = 'TEMPLATE' | 'CATEGORY' | 'ACTION';
export type ShortcutAction = 'WIFI' | 'CHECKOUT' | 'INVOICES';

export interface TemplateCategory {
  id: string;
  name: string;
  active: boolean;
  sortOrder: number;
  templates: number;
}

export interface TemplateAsset {
  id: string;
  caption: string | null;
  mime: string;
  name: string | null;
  size: number;
  type: 'IMAGE' | 'DOCUMENT';
}

export interface WaTemplate {
  id: string;
  name: string;
  description: string | null;
  body: string | null;
  context: WaContext;
  active: boolean;
  category: { id: string; name: string; active: boolean } | null;
  assets: TemplateAsset[];
  updatedAt: string;
}

export interface TemplateInput {
  name: string;
  categoryId: string | null;
  description: string | null;
  body: string | null;
  context: WaContext;
  active: boolean;
}

export interface TemplateVariable {
  key: string;
  label: string;
  needsStay: boolean;
}

export interface Shortcut {
  id: string;
  label: string;
  icon: string;
  context: WaContext;
  active: boolean;
  inMore: boolean;
  sortOrder: number;
  actionType: ShortcutType;
  templateId: string | null;
  categoryId: string | null;
  action: ShortcutAction | null;
  roleIds: string[];
  /** Nombre de la plantilla, categoría o acción asociada. */
  target: string;
  pending: string | null;
}

export type ShortcutInput = Omit<Shortcut, 'id' | 'sortOrder' | 'target' | 'pending'>;

export interface ShortcutOptions {
  roles: Array<{ id: string; name: string }>;
  actions: Array<{ key: ShortcutAction; label: string; pending: string | null }>;
}

/** Barra de atajos de una conversación. */
export interface ShortcutBar {
  context: 'ACTIVE' | 'INACTIVE';
  rooms: string[];
  reservation: string | null;
  items: Array<{ id: string; label: string; icon: string; inMore: boolean; actionType: ShortcutType; enabled: boolean; reason: string | null }>;
}

export type PreviewPart =
  | { type: 'TEXT'; body: string }
  | { type: 'FILE'; assetId: string; caption: string | null; name: string | null; mime: string; size: number; kind: 'IMAGE' | 'DOCUMENT' };

/** Lo que se ENVIARÍA al abrir un atajo (ya con los datos vigentes del PMS). */
export type ShortcutOpen =
  | { kind: 'templates'; title: string; note: string | null; templates: Array<{ id: string; name: string; description: string | null; parts: PreviewPart[] }> }
  | { kind: 'action'; action: ShortcutAction; title: string; note: string | null; parts: PreviewPart[] };

export type SendPart = { type: 'TEXT'; body: string } | { type: 'FILE'; assetId: string; caption: string | null };

/** API de Plantillas y Atajos (administración + uso desde el chat). */
@Injectable({ providedIn: 'root' })
export class WaLibraryApiService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiUrl}/whatsapp`;
  private readonly lib = `${environment.apiUrl}/whatsapp/library`;

  // Categorías
  categories(): Observable<ApiResponse<TemplateCategory[]>> {
    return this.http.get<ApiResponse<TemplateCategory[]>>(`${this.lib}/categories`);
  }
  createCategory(body: { name: string; active: boolean }): Observable<ApiResponse<TemplateCategory>> {
    return this.http.post<ApiResponse<TemplateCategory>>(`${this.lib}/categories`, body);
  }
  updateCategory(id: string, body: { name: string; active: boolean; sortOrder?: number }): Observable<ApiResponse<TemplateCategory>> {
    return this.http.put<ApiResponse<TemplateCategory>>(`${this.lib}/categories/${id}`, body);
  }
  removeCategory(id: string): Observable<ApiResponse<{ id: string }>> {
    return this.http.delete<ApiResponse<{ id: string }>>(`${this.lib}/categories/${id}`);
  }

  // Plantillas
  variables(): Observable<ApiResponse<TemplateVariable[]>> {
    return this.http.get<ApiResponse<TemplateVariable[]>>(`${this.lib}/variables`);
  }
  templates(q: { q?: string; categoryId?: string; status?: 'all' | 'active' | 'inactive' } = {}): Observable<ApiResponse<WaTemplate[]>> {
    const p: Record<string, string> = { status: q.status ?? 'all' };
    if (q.q?.trim()) p['q'] = q.q.trim();
    if (q.categoryId) p['categoryId'] = q.categoryId;
    return this.http.get<ApiResponse<WaTemplate[]>>(`${this.lib}/templates`, { params: p });
  }
  template(id: string): Observable<ApiResponse<WaTemplate>> {
    return this.http.get<ApiResponse<WaTemplate>>(`${this.lib}/templates/${id}`);
  }
  createTemplate(body: TemplateInput): Observable<ApiResponse<WaTemplate>> {
    return this.http.post<ApiResponse<WaTemplate>>(`${this.lib}/templates`, body);
  }
  updateTemplate(id: string, body: TemplateInput): Observable<ApiResponse<WaTemplate>> {
    return this.http.put<ApiResponse<WaTemplate>>(`${this.lib}/templates/${id}`, body);
  }
  setActive(id: string, active: boolean): Observable<ApiResponse<WaTemplate>> {
    return this.http.post<ApiResponse<WaTemplate>>(`${this.lib}/templates/${id}/active`, { active });
  }
  duplicate(id: string): Observable<ApiResponse<WaTemplate>> {
    return this.http.post<ApiResponse<WaTemplate>>(`${this.lib}/templates/${id}/duplicate`, {});
  }
  removeTemplate(id: string): Observable<ApiResponse<{ id: string }>> {
    return this.http.delete<ApiResponse<{ id: string }>>(`${this.lib}/templates/${id}`);
  }
  addAsset(id: string, body: { name: string; mime: string; data: string; caption: string | null }): Observable<ApiResponse<TemplateAsset>> {
    return this.http.post<ApiResponse<TemplateAsset>>(`${this.lib}/templates/${id}/assets`, body);
  }
  setAssets(id: string, items: Array<{ id: string; caption: string | null }>): Observable<ApiResponse<WaTemplate>> {
    return this.http.put<ApiResponse<WaTemplate>>(`${this.lib}/templates/${id}/assets`, { items });
  }
  test(id: string, phone: string, batchId: string): Observable<ApiResponse<{ sent: number; total: number; errors: string[] }>> {
    return this.http.post<ApiResponse<{ sent: number; total: number; errors: string[] }>>(`${this.lib}/templates/${id}/test`, { phone, batchId });
  }
  asset(id: string): Observable<Blob> {
    return this.http.get(`${this.lib}/assets/${id}`, { responseType: 'blob' });
  }

  // Atajos (configuración)
  shortcuts(): Observable<ApiResponse<Shortcut[]>> {
    return this.http.get<ApiResponse<Shortcut[]>>(`${this.lib}/shortcuts`);
  }
  shortcutOptions(): Observable<ApiResponse<ShortcutOptions>> {
    return this.http.get<ApiResponse<ShortcutOptions>>(`${this.lib}/shortcut-options`);
  }
  createShortcut(body: ShortcutInput): Observable<ApiResponse<Shortcut>> {
    return this.http.post<ApiResponse<Shortcut>>(`${this.lib}/shortcuts`, body);
  }
  updateShortcut(id: string, body: ShortcutInput): Observable<ApiResponse<Shortcut>> {
    return this.http.put<ApiResponse<Shortcut>>(`${this.lib}/shortcuts/${id}`, body);
  }
  removeShortcut(id: string): Observable<ApiResponse<{ id: string }>> {
    return this.http.delete<ApiResponse<{ id: string }>>(`${this.lib}/shortcuts/${id}`);
  }
  reorder(items: Array<{ id: string; inMore: boolean }>): Observable<ApiResponse<Shortcut[]>> {
    return this.http.put<ApiResponse<Shortcut[]>>(`${this.lib}/shortcuts/order`, { items });
  }

  // Chat
  bar(conversationId: string): Observable<ApiResponse<ShortcutBar>> {
    return this.http.get<ApiResponse<ShortcutBar>>(`${this.api}/conversations/${conversationId}/shortcuts`);
  }
  open(conversationId: string, shortcutId: string): Observable<ApiResponse<ShortcutOpen>> {
    return this.http.get<ApiResponse<ShortcutOpen>>(`${this.api}/conversations/${conversationId}/shortcuts/${shortcutId}`);
  }
  send(
    conversationId: string,
    body: { batchId: string; templateId?: string; action?: ShortcutAction; parts: SendPart[] },
  ): Observable<ApiResponse<{ conversationId: string; messageIds: string[] }>> {
    return this.http.post<ApiResponse<{ conversationId: string; messageIds: string[] }>>(`${this.api}/conversations/${conversationId}/send-template`, body);
  }
}
