import { Component, OnDestroy, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { WaChatApiService, type Conversation, type ConversationFilter, type ConversationScope } from '../services/wa-chat-api.service';
import { WaUnreadService } from '../services/wa-unread.service';
import { WaChatComponent, type ChatTarget } from '../chat/wa-chat.component';
import { normalizeWaPhone } from '../chat/wa-phone';

/** Filtros de cada vista (sin redundancias: la vista ya separa con/sin estadía activa). */
const FILTERS: Record<'active' | 'inactive', { key: ConversationFilter; label: string }[]> = {
  active: [
    { key: 'all', label: 'Todas' },
    { key: 'unread', label: 'Sin leer' },
    { key: 'staying', label: 'Alojados' },
    { key: 'reservations', label: 'Reservas' },
    { key: 'pending', label: 'Pendientes' },
    { key: 'archived', label: 'Archivadas' },
  ],
  inactive: [
    { key: 'all', label: 'Todas' },
    { key: 'unread', label: 'Sin leer' },
    { key: 'lid', label: 'Número oculto' },
    { key: 'pending', label: 'Pendientes' },
    { key: 'archived', label: 'Archivadas' },
  ],
};

const STATUS_LABEL: Record<string, string> = { OPEN: 'Abierta', PENDING: 'Pendiente', ATTENDED: 'Atendida', ARCHIVED: 'Archivada' };
const PAGE_SIZE = 40;

/**
 * Bandeja de WhatsApp (lista + la misma conversación del modal). Una sola pantalla para dos vistas
 * del mismo motor: «Conversaciones» (estadía activa o reserva vigente) y «Sin estadía activa».
 */
@Component({
  selector: 'app-wa-conversations',
  standalone: true,
  imports: [FormsModule, WaChatComponent],
  template: `
    <section class="inbox" [class.has-sel]="!!target()">
      <aside class="list">
        <div class="l-head">
          <h1><i class="pi pi-whatsapp"></i> {{ title }}</h1>
          @if (canSend) {
            <button type="button" class="new" (click)="newOpen.set(!newOpen())" [attr.aria-expanded]="newOpen()"><i class="pi pi-plus"></i> Nueva</button>
          }
        </div>
        @if (newOpen()) {
          <form class="new-form" (ngSubmit)="startNew()">
            <input class="cc" [(ngModel)]="newCc" name="cc" maxlength="5" aria-label="Código de país" />
            <input [(ngModel)]="newNumber" name="num" placeholder="987654321" inputmode="tel" aria-label="Número" />
            <button type="submit" [disabled]="!newNumber.trim()">Abrir</button>
            @if (newError()) { <small class="err">{{ newError() }}</small> }
          </form>
        }
        <div class="search">
          <i class="pi pi-search"></i>
          <input [ngModel]="q()" (ngModelChange)="onSearch($event)" placeholder="Nombre, número, habitación o documento" aria-label="Buscar conversación" />
        </div>
        <div class="filters" role="tablist">
          @for (f of filters; track f.key) {
            <button type="button" role="tab" [class.on]="filter() === f.key" [attr.aria-selected]="filter() === f.key" (click)="setFilter(f.key)">
              {{ f.label }}
              @if (f.key === 'unread' && scopeUnread()) { <span class="fb">{{ scopeUnread() > 99 ? '99+' : scopeUnread() }}</span> }
            </button>
          }
        </div>
        <div class="items">
          @if (error()) { <p class="msg err">{{ error() }}</p> }
          @for (c of items(); track c.id) {
            <button type="button" class="item" [class.sel]="selectedId() === c.id" (click)="select(c)">
              <span class="av" aria-hidden="true">{{ initials(c) }}</span>
              <span class="mid">
                <span class="r1">
                  <strong [title]="c.displayName">
                    @if (c.prefix) { <span class="pfx" [class.res]="!c.stays.length">{{ c.prefix }}</span><span class="sep">|</span> }{{ c.name }}
                  </strong>
                  <time>{{ timeText(c.lastMessageAt) }}</time>
                </span>
                <span class="r2">
                  <span class="pv">{{ c.lastDirection === 'OUT' ? '✓ ' : '' }}{{ c.lastMessagePreview || 'Sin mensajes' }}</span>
                  @if (c.unreadCount) { <span class="ub">{{ c.unreadCount > 99 ? '99+' : c.unreadCount }}</span> }
                </span>
                <span class="r3">
                  <span class="sub">{{ subline(c) }}</span>
                  @if (c.status !== 'OPEN') { <span class="st st-{{ c.status }}">{{ statusLabel(c.status) }}</span> }
                </span>
              </span>
            </button>
          } @empty {
            @if (!loading()) {
              <p class="msg">
                @if (q()) { No hay conversaciones que coincidan con la búsqueda. }
                @else if (scope === 'active') { No hay conversaciones de huéspedes con estadía activa o reserva vigente en este filtro. }
                @else { No hay conversaciones sin estadía activa en este filtro. }
              </p>
            }
          }
          @if (loading()) { <p class="msg">Cargando…</p> }
          @if (hasMore() && !loading()) { <button type="button" class="more" (click)="loadMore()">Ver más</button> }
        </div>
      </aside>

      <div class="pane">
        @if (target(); as t) {
          <button type="button" class="back" (click)="clearSelection()"><i class="pi pi-arrow-left"></i> Conversaciones</button>
          <app-wa-chat [target]="t" (changed)="onChanged($event)" />
        } @else {
          <div class="placeholder">
            <i class="pi pi-whatsapp"></i>
            <p>Selecciona una conversación para verla y responder.</p>
            <small>{{ scope === 'active' ? 'Huéspedes alojados y reservas vigentes. Los mensajes nuevos aparecen arriba con su contador.' : 'Números nuevos, huéspedes sin estadía, personal y proveedores. Vincula una conversación con un huésped desde el menú ⋮ del chat.' }}</small>
          </div>
        }
      </div>
    </section>
  `,
  styles: [
    `
      :host { display: block; height: calc(100vh - 150px); min-height: 480px; }
      .inbox { display: flex; height: 100%; border: 1px solid var(--p-content-border-color, #1c2c44); border-radius: 14px; overflow: hidden; background: #111c24; }
      .list { width: 330px; flex: 0 0 330px; display: flex; flex-direction: column; border-right: 1px solid #1f2c34; min-height: 0; }
      .l-head { display: flex; align-items: center; justify-content: space-between; padding: 0.8rem 0.9rem 0.5rem; }
      .l-head h1 { font-size: 1.15rem; margin: 0; color: #e9edef; display: flex; gap: 0.45rem; align-items: center; }
      .l-head h1 .pi { color: #25d366; }
      .new { background: #25d366; color: #0b141a; border: 0; border-radius: 8px; padding: 0.35rem 0.7rem; font-weight: 600; cursor: pointer; font-size: 0.82rem; }
      .new-form { display: flex; flex-wrap: wrap; gap: 0.35rem; padding: 0 0.9rem 0.6rem; }
      .new-form input { background: #2a3942; border: 0; color: #e9edef; border-radius: 8px; padding: 0.45rem 0.55rem; font: inherit; font-size: 0.88rem; flex: 1; min-width: 0; }
      .new-form .cc { flex: 0 0 3.6rem; }
      .new-form button { background: #1f2c34; color: #4ade80; border: 1px solid rgba(37, 211, 102, 0.4); border-radius: 8px; padding: 0 0.7rem; cursor: pointer; }
      .new-form .err { flex-basis: 100%; color: #fca5a5; }
      .search { margin: 0 0.9rem 0.5rem; display: flex; align-items: center; gap: 0.45rem; background: #202c33; border-radius: 9px; padding: 0 0.6rem; }
      .search .pi { color: #8696a0; font-size: 0.85rem; }
      .search input { flex: 1; background: none; border: 0; color: #e9edef; padding: 0.5rem 0; font: inherit; font-size: 0.88rem; min-width: 0; }
      .search input:focus { outline: none; }
      .search:focus-within { outline: 2px solid rgba(37, 211, 102, 0.45); }
      .filters { display: flex; gap: 0.3rem; overflow-x: auto; padding: 0 0.9rem 0.6rem; scrollbar-width: thin; }
      .filters button { flex: 0 0 auto; background: #202c33; color: #aebac1; border: 0; border-radius: 999px; padding: 0.28rem 0.65rem; font-size: 0.78rem; cursor: pointer; display: inline-flex; gap: 0.3rem; align-items: center; }
      .filters button.on { background: rgba(37, 211, 102, 0.18); color: #4ade80; }
      .fb { background: #ef4444; color: #fff; border-radius: 999px; font-size: 0.65rem; padding: 0 0.35rem; font-weight: 700; }
      .items { flex: 1; overflow-y: auto; min-height: 0; }
      .item { width: 100%; display: flex; gap: 0.65rem; padding: 0.6rem 0.9rem; background: none; border: 0; border-top: 1px solid #1a252c; cursor: pointer; text-align: left; color: inherit; }
      .item:hover { background: #1a252c; }
      .item.sel { background: #2a3942; }
      .item:focus-visible, .filters button:focus-visible, .new:focus-visible, .more:focus-visible, .back:focus-visible { outline: 2px solid #25d366; outline-offset: -2px; }
      .av { width: 42px; height: 42px; flex: 0 0 42px; border-radius: 50%; background: #2a3942; color: #d1d7db; display: grid; place-items: center; font-weight: 600; font-size: 0.85rem; }
      .mid { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.12rem; }
      .r1, .r2, .r3 { display: flex; align-items: center; gap: 0.35rem; min-width: 0; }
      .r1 strong { flex: 1; color: #e9edef; font-size: 0.92rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .r1 time { font-size: 0.7rem; color: #8696a0; flex: 0 0 auto; font-variant-numeric: tabular-nums; }
      .r2 .pv { flex: 1; color: #8696a0; font-size: 0.8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pfx { color: #4ade80; font-weight: 700; font-variant-numeric: tabular-nums; }
      .pfx.res { color: #93c5fd; font-weight: 600; }
      .sep { color: #54656f; margin: 0 0.3rem; font-weight: 400; }
      .r3 .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .ub { background: #25d366; color: #0b141a; border-radius: 999px; font-size: 0.68rem; font-weight: 700; min-width: 19px; height: 19px; line-height: 19px; text-align: center; padding: 0 0.3rem; flex: 0 0 auto; }
      .r3 { font-size: 0.7rem; color: #667781; justify-content: space-between; }
      .st { border-radius: 5px; padding: 0 0.35rem; font-weight: 600; }
      .st-PENDING { background: rgba(251, 191, 36, 0.16); color: #fcd34d; }
      .st-ATTENDED { background: rgba(34, 197, 94, 0.14); color: #86efac; }
      .st-ARCHIVED { background: #1f2c34; color: #8696a0; }
      .msg { color: #8696a0; font-size: 0.85rem; text-align: center; padding: 1rem; margin: 0; }
      .msg.err { color: #fca5a5; }
      .more { display: block; margin: 0.6rem auto; background: #1f2c34; color: #d1d7db; border: 0; border-radius: 999px; padding: 0.35rem 1rem; cursor: pointer; }
      .pane { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .pane app-wa-chat { flex: 1; min-height: 0; }
      .back { display: none; }
      .placeholder { margin: auto; text-align: center; color: #8696a0; padding: 2rem; }
      .placeholder .pi { font-size: 3rem; color: #25d366; opacity: 0.5; }
      .placeholder p { color: #d1d7db; margin: 0.6rem 0 0.2rem; }
      @media (max-width: 900px) {
        :host { height: calc(100dvh - 130px); }
        .list { width: 100%; flex: 1 1 auto; border-right: 0; }
        .pane { display: none; }
        .inbox.has-sel .list { display: none; }
        .inbox.has-sel .pane { display: flex; }
        .back { display: flex; gap: 0.4rem; align-items: center; background: #111c24; color: #4ade80; border: 0; border-bottom: 1px solid #1f2c34; padding: 0.55rem 0.8rem; cursor: pointer; }
      }
    `,
  ],
})
export class WaConversationsComponent implements OnInit, OnDestroy {
  private readonly api = inject(WaChatApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  readonly unread = inject(WaUnreadService);

  /** Vista: «Conversaciones» (active) o «Sin estadía activa» (inactive). */
  readonly scope: 'active' | 'inactive' = this.route.snapshot.data['scope'] === 'inactive' ? 'inactive' : 'active';
  readonly title = this.scope === 'active' ? 'Conversaciones' : 'Sin estadía activa';
  readonly filters = FILTERS[this.scope];
  readonly canSend = this.auth.can('whatsapp', 'create');
  readonly scopeUnread = computed(() => (this.scope === 'active' ? this.unread.active() : this.unread.inactive()));

  readonly items = signal<Conversation[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly hasMore = signal(false);
  readonly filter = signal<ConversationFilter>('all');
  readonly q = signal('');
  readonly target = signal<ChatTarget | null>(null);
  readonly newOpen = signal(false);
  readonly newError = signal<string | null>(null);
  readonly selectedId = computed(() => {
    const t = this.target();
    return t && 'conversationId' in t ? t.conversationId : null;
  });

  newCc = '+51';
  newNumber = '';
  private page = 1;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastTotal = -1;

  constructor() {
    // Si llega un mensaje nuevo (cambia el total de no leídos), se refresca la lista.
    effect(() => {
      const total = this.unread.total();
      untracked(() => {
        if (this.lastTotal >= 0 && total !== this.lastTotal) this.reload(true);
        this.lastTotal = total;
      });
    });
  }

  ngOnInit(): void {
    const id = this.route.snapshot.queryParamMap.get('c');
    if (id) this.target.set({ conversationId: id });
    this.reload();
    this.pollTimer = setInterval(() => !document.hidden && this.reload(true), 30_000);
  }

  ngOnDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.searchTimer) clearTimeout(this.searchTimer);
  }

  /** Recarga la lista (silent = sin "Cargando…" y conservando las páginas ya vistas). */
  reload(silent = false): void {
    const pages = silent ? this.page : 1;
    if (!silent) {
      this.page = 1;
      this.loading.set(true);
    }
    this.api.list({ q: this.q(), scope: this.scope as ConversationScope, filter: this.filter(), page: 1, pageSize: PAGE_SIZE * pages }).subscribe({
      next: (r) => {
        this.loading.set(false);
        this.error.set(null);
        this.items.set(r.data ?? []);
        this.hasMore.set((r.meta?.total ?? 0) > (r.data?.length ?? 0));
      },
      error: (e: HttpErrorResponse) => {
        this.loading.set(false);
        this.error.set(e.error?.error?.message ?? 'No se pudieron cargar las conversaciones.');
      },
    });
  }

  loadMore(): void {
    this.page++;
    this.loading.set(true);
    this.api.list({ q: this.q(), scope: this.scope as ConversationScope, filter: this.filter(), page: this.page, pageSize: PAGE_SIZE }).subscribe({
      next: (r) => {
        this.loading.set(false);
        const seen = new Set(this.items().map((i) => i.id));
        this.items.set([...this.items(), ...(r.data ?? []).filter((i) => !seen.has(i.id))]);
        this.hasMore.set((r.meta?.total ?? 0) > this.items().length);
      },
      error: () => this.loading.set(false),
    });
  }

  setFilter(f: ConversationFilter): void {
    this.filter.set(f);
    this.reload();
  }

  onSearch(v: string): void {
    this.q.set(v);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.reload(), 300);
  }

  select(c: Conversation): void {
    if (c.id) this.target.set({ conversationId: c.id });
  }

  clearSelection(): void {
    this.target.set(null);
  }

  startNew(): void {
    const phone = normalizeWaPhone(this.newNumber, this.newCc.replace(/\D/g, '') || '51');
    if (!phone) {
      this.newError.set('El número no es válido.');
      return;
    }
    this.newError.set(null);
    this.newOpen.set(false);
    this.newNumber = '';
    const existing = this.items().find((i) => i.phone === phone);
    this.target.set(existing?.id ? { conversationId: existing.id } : { phone });
  }

  /** La conversación abierta cambió (primer mensaje, estado, lectura). */
  onChanged(c: Conversation): void {
    if (c.id) {
      const t = this.target();
      if (t && 'phone' in t) this.target.set({ conversationId: c.id });
      this.items.set(this.items().map((x) => (x.id === c.id ? { ...x, ...c } : x)));
    }
    this.reload(true);
  }

  initials(c: Conversation): string {
    const n = (c.name || '').trim();
    if (!n || n.startsWith('+') || (c.lidOnly && n === c.phoneDisplay)) return '#';
    return n
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('');
  }

  /** Línea secundaria: número (o «Número oculto») y el nombre legal del huésped si difiere. */
  subline(c: Conversation): string {
    return [c.phoneDisplay, c.legalName].filter(Boolean).join(' · ');
  }

  statusLabel(s: string): string {
    return STATUS_LABEL[s] ?? s;
  }

  timeText(iso: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('es-PE', { hour: 'numeric', minute: '2-digit' });
    const y = new Date();
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Ayer';
    return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit' });
  }
}
