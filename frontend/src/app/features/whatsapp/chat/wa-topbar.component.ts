import { Component, HostListener, ElementRef, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { WaUnreadService } from '../services/wa-unread.service';
import type { RecentConversation } from '../services/wa-chat-api.service';
import { WaChatDialogService } from './wa-chat-dialog.service';

/**
 * Ícono permanente de WhatsApp en la barra superior: contador total (Conversaciones + Sin estadía
 * activa) y panel con accesos, contadores por vista y mensajes recientes. Un mensaje reciente se
 * abre en el modal global de chat, sin salir de la pantalla de trabajo (check-in, venta, caja).
 */
@Component({
  selector: 'app-wa-topbar',
  standalone: true,
  template: `
    @if (unread.enabled()) {
      <div class="wrap">
        <button type="button" class="wa-btn" (click)="toggle()" [attr.aria-expanded]="open()" aria-haspopup="dialog"
                [attr.aria-label]="unread.total() ? 'WhatsApp: ' + unread.total() + ' mensajes sin leer' : 'WhatsApp'">
          <i class="pi pi-whatsapp"></i>
          @if (unread.total()) { <span class="cnt">{{ unread.total() > 99 ? '99+' : unread.total() }}</span> }
        </button>

        @if (open()) {
          <div class="panel" role="dialog" aria-label="Mensajes de WhatsApp">
            <header>
              <div>
                <strong>Mensajes de WhatsApp</strong>
                <small>{{ unread.total() ? unread.total() + ' sin leer' : 'Todo leído' }}</small>
              </div>
              <button type="button" class="snd" (click)="unread.setSound(!unread.soundOn())" [attr.aria-pressed]="unread.soundOn()"
                      [title]="unread.soundOn() ? 'Silenciar alerta sonora' : 'Activar alerta sonora'">
                <i class="pi" [class.pi-volume-up]="unread.soundOn()" [class.pi-volume-off]="!unread.soundOn()"></i>
              </button>
            </header>

            <nav class="go">
              <button type="button" (click)="goTo('/whatsapp/conversaciones')">
                <i class="pi pi-home"></i><span>Conversaciones</span>
                @if (unread.active()) { <span class="cnt in">{{ unread.active() }}</span> }
              </button>
              <button type="button" (click)="goTo('/whatsapp/sin-estadia')">
                <i class="pi pi-user"></i><span>Sin estadía activa</span>
                @if (unread.inactive()) { <span class="cnt in">{{ unread.inactive() }}</span> }
              </button>
            </nav>

            <p class="lbl">Mensajes recientes</p>
            <div class="recent">
              @for (r of unread.recent(); track r.id) {
                <button type="button" class="rc" [class.unread]="r.unreadCount > 0" (click)="openChat(r)">
                  <span class="r1">
                    <strong>
                      @if (r.prefix) { <span class="pfx">{{ r.prefix }}</span><span class="sep">|</span> }{{ r.name }}
                    </strong>
                    <time>{{ timeText(r.at) }}</time>
                  </span>
                  <span class="r2">
                    <span class="pv">{{ r.preview || 'Mensaje' }}</span>
                    @if (r.unreadCount) { <span class="dot" aria-label="Sin leer">{{ r.unreadCount }}</span> }
                  </span>
                </button>
              } @empty {
                <p class="empty">Aún no hay mensajes recibidos.</p>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: [
    `
      .wrap { position: relative; }
      .wa-btn {
        position: relative; width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center;
        background: rgba(37, 211, 102, 0.12); color: #25d366; border: 1px solid rgba(37, 211, 102, 0.35); border-radius: 10px; cursor: pointer;
      }
      .wa-btn .pi { font-size: 1.1rem; }
      .wa-btn:hover { background: rgba(37, 211, 102, 0.2); }
      .wa-btn:focus-visible, .panel button:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; }
      .cnt {
        position: absolute; top: -6px; right: -6px; min-width: 19px; height: 19px; padding: 0 5px; border-radius: 999px;
        background: #ef4444; color: #fff; font-size: 0.68rem; font-weight: 700; line-height: 19px; text-align: center;
        box-shadow: 0 0 0 2px var(--p-content-background, #0f1a2b); font-variant-numeric: tabular-nums;
      }
      .cnt.in { position: static; box-shadow: none; margin-left: auto; }
      .panel {
        position: absolute; right: 0; top: 46px; z-index: 1300; width: min(400px, calc(100vw - 1.5rem));
        background: var(--p-content-background, #0f1a2b); color: var(--p-text-color, #e6edf5);
        border: 1px solid var(--p-content-border-color, #1c2c44); border-radius: 14px; box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
        display: flex; flex-direction: column; max-height: min(560px, calc(100vh - 90px));
      }
      header { display: flex; align-items: center; justify-content: space-between; padding: 0.8rem 0.9rem 0.5rem; }
      header div { display: flex; flex-direction: column; }
      header small { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.78rem; }
      .snd { background: none; border: 1px solid var(--p-content-border-color, #1c2c44); color: var(--p-text-muted-color, #8aa0bd); border-radius: 8px; width: 32px; height: 32px; cursor: pointer; }
      .go { display: grid; grid-template-columns: 1fr 1fr; gap: 0.45rem; padding: 0 0.9rem 0.6rem; }
      .go button {
        display: flex; align-items: center; gap: 0.45rem; padding: 0.55rem 0.6rem; border-radius: 10px; cursor: pointer; font-size: 0.84rem;
        background: var(--p-content-hover-background, #142339); color: inherit; border: 1px solid var(--p-content-border-color, #1c2c44); text-align: left;
      }
      .go button .pi { color: #25d366; }
      .go button:hover { border-color: rgba(37, 211, 102, 0.5); }
      .lbl { margin: 0.1rem 0.9rem 0.3rem; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--p-text-muted-color, #8aa0bd); }
      .recent { overflow-y: auto; min-height: 0; padding: 0 0.4rem 0.5rem; }
      .rc { width: 100%; display: flex; flex-direction: column; gap: 0.15rem; padding: 0.5rem; border: 0; background: none; color: inherit; border-radius: 9px; cursor: pointer; text-align: left; }
      .rc:hover { background: var(--p-content-hover-background, #142339); }
      .r1, .r2 { display: flex; align-items: center; gap: 0.4rem; min-width: 0; }
      .r1 strong { flex: 1; font-size: 0.88rem; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rc.unread .r1 strong { font-weight: 700; }
      .r1 time { font-size: 0.7rem; color: var(--p-text-muted-color, #8aa0bd); font-variant-numeric: tabular-nums; }
      .rc.unread time { color: #25d366; }
      .pv { flex: 1; font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0bd); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .dot { background: #25d366; color: #0b141a; border-radius: 999px; font-size: 0.66rem; font-weight: 700; min-width: 18px; height: 18px; line-height: 18px; text-align: center; padding: 0 4px; }
      .pfx { color: #25d366; font-weight: 700; font-variant-numeric: tabular-nums; }
      .sep { color: var(--p-text-muted-color, #8aa0bd); margin: 0 0.3rem; font-weight: 400; }
      .empty { text-align: center; font-size: 0.84rem; color: var(--p-text-muted-color, #8aa0bd); margin: 0.8rem 0; }
    `,
  ],
})
export class WaTopbarComponent {
  readonly unread = inject(WaUnreadService);
  private readonly dialog = inject(WaChatDialogService);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);
  readonly open = signal(false);

  toggle(): void {
    const next = !this.open();
    this.open.set(next);
    if (next) this.unread.refresh();
  }

  goTo(route: string): void {
    this.open.set(false);
    void this.router.navigateByUrl(route);
  }

  /** Abre el chat en el modal global: no se pierde lo que se está haciendo en la pantalla actual. */
  openChat(r: RecentConversation): void {
    this.open.set(false);
    this.dialog.open({ conversationId: r.id });
  }

  timeText(iso: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('es-PE', { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit' });
  }

  @HostListener('document:click', ['$event'])
  onDocClick(ev: MouseEvent): void {
    if (this.open() && !this.host.nativeElement.contains(ev.target as Node)) this.open.set(false);
  }

  @HostListener('document:keydown.escape')
  onEsc(): void {
    this.open.set(false);
  }
}
