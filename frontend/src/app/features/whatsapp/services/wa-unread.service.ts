import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { WaChatApiService, type UnreadSummary } from './wa-chat-api.service';

const POLL_MS = 15_000;
const SOUND_KEY = 'wa.sound';
const EMPTY: UnreadSummary = { total: 0, active: 0, inactive: 0, conversations: 0, byStay: {}, convByStay: {}, recent: [] };

/**
 * Contadores de mensajes de WhatsApp sin leer, sincronizados para TODO el PMS: ícono de la barra
 * superior, menú y submenús, bandeja y cards de habitación. Se consulta cada 15 s mientras haya
 * sesión con permiso de WhatsApp; `refresh()` lo actualiza al instante (p. ej. al leer).
 * Alerta sonora opcional (por usuario/navegador) que suena una sola vez por mensaje nuevo.
 */
@Injectable({ providedIn: 'root' })
export class WaUnreadService {
  private readonly api = inject(WaChatApiService);
  private readonly auth = inject(AuthService);
  private readonly summary = signal<UnreadSummary>(EMPTY);
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Último mensaje entrante ya anunciado (evita repetir el sonido por el mismo mensaje). */
  private lastAnnounced: string | null = null;
  private primed = false;
  private audio: AudioContext | null = null;

  readonly total = computed(() => this.summary().total);
  readonly active = computed(() => this.summary().active);
  readonly inactive = computed(() => this.summary().inactive);
  readonly recent = computed(() => this.summary().recent);
  readonly enabled = computed(() => this.auth.isAuthenticated() && this.auth.can('whatsapp', 'view'));
  readonly soundOn = signal<boolean>(localStorage.getItem(SOUND_KEY) !== 'off');

  constructor() {
    effect(() => {
      const on = this.enabled();
      this.auth.activeBranchId(); // al cambiar de sucursal se vuelve a consultar
      this.stop();
      this.primed = false;
      if (on) {
        this.refresh();
        this.timer = setInterval(() => this.refresh(), POLL_MS);
      } else {
        this.summary.set(EMPTY);
      }
    });
  }

  forStay(stayId: string | null | undefined): number {
    return stayId ? (this.summary().byStay[stayId] ?? 0) : 0;
  }

  /** Conversación con mensajes sin leer de la estadía (o null). */
  convForStay(stayId: string | null | undefined): string | null {
    return stayId ? (this.summary().convByStay?.[stayId] ?? null) : null;
  }

  /** Contador por insignia del menú. */
  badge(kind: 'waUnread' | 'waActive' | 'waInactive'): number {
    return kind === 'waActive' ? this.active() : kind === 'waInactive' ? this.inactive() : this.total();
  }

  setSound(on: boolean): void {
    this.soundOn.set(on);
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
    if (on) this.beep();
  }

  refresh(): void {
    if (!this.enabled() || document.hidden) return;
    this.api.unread().subscribe({
      next: (r) => {
        if (!r.data) return;
        this.summary.set({ ...EMPTY, ...r.data });
        this.announce(r.data);
      },
      error: () => undefined,
    });
  }

  /** Suena solo si llegó un entrante NUEVO sin leer desde la última consulta (nunca al cargar la página). */
  private announce(s: UnreadSummary): void {
    const newest = (s.recent ?? []).find((r) => r.unreadCount > 0);
    const key = newest ? `${newest.id}@${newest.at}` : null;
    if (!this.primed) {
      this.primed = true;
      this.lastAnnounced = key;
      return;
    }
    if (!key || key === this.lastAnnounced) return;
    const prevAt = this.lastAnnounced?.split('@')[1] ?? '';
    this.lastAnnounced = key;
    if (newest?.at && newest.at > prevAt && this.soundOn()) this.beep();
  }

  /** Tono breve generado (sin archivos de audio). */
  private beep(): void {
    try {
      this.audio ??= new AudioContext();
      const ctx = this.audio;
      const t = ctx.currentTime;
      for (const [i, f] of [880, 1320].entries()) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + i * 0.14);
        g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.14 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.13);
        o.connect(g).connect(ctx.destination);
        o.start(t + i * 0.14);
        o.stop(t + i * 0.14 + 0.14);
      }
    } catch {
      /* el navegador puede bloquear el audio hasta la primera interacción */
    }
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
