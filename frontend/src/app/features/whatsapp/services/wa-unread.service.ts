import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { WaChatApiService, type UnreadSummary } from './wa-chat-api.service';

const POLL_MS = 15_000;

/**
 * Contadores de mensajes de WhatsApp sin leer (menú, cards de habitación, bandeja).
 * Se consulta cada 15 s mientras haya sesión con permiso de WhatsApp; `refresh()` lo actualiza al instante
 * (p. ej. al leer una conversación).
 */
@Injectable({ providedIn: 'root' })
export class WaUnreadService {
  private readonly api = inject(WaChatApiService);
  private readonly auth = inject(AuthService);
  private readonly summary = signal<UnreadSummary>({ total: 0, conversations: 0, byStay: {} });
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly total = computed(() => this.summary().total);
  readonly enabled = computed(() => this.auth.isAuthenticated() && this.auth.can('whatsapp', 'view'));

  constructor() {
    effect(() => {
      const on = this.enabled();
      this.auth.activeBranchId(); // al cambiar de sucursal se vuelve a consultar
      this.stop();
      if (on) {
        this.refresh();
        this.timer = setInterval(() => this.refresh(), POLL_MS);
      } else {
        this.summary.set({ total: 0, conversations: 0, byStay: {} });
      }
    });
  }

  forStay(stayId: string | null | undefined): number {
    return stayId ? (this.summary().byStay[stayId] ?? 0) : 0;
  }

  refresh(): void {
    if (!this.enabled() || document.hidden) return;
    this.api.unread().subscribe({ next: (r) => r.data && this.summary.set(r.data), error: () => undefined });
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
