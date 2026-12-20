import { Component, HostListener, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { WaLibraryApiService, type ShortcutBar, type ShortcutOpen } from '../services/wa-library-api.service';
import { WaSendPreviewComponent } from './wa-send-preview.component';

type BarItem = ShortcutBar['items'][number];

/**
 * BARRA DE ATAJOS del chat (mismo componente en la bandeja, la card de habitación y el ícono superior).
 * Muestra la barra según el contexto de la conversación (con / sin estadía activa) y el rol del
 * usuario. Presionar un atajo abre la vista previa: nunca envía por sí solo.
 */
@Component({
  selector: 'app-wa-shortcut-bar',
  standalone: true,
  imports: [WaSendPreviewComponent],
  template: `
    @if (preview(); as p) {
      <app-wa-send-preview [conversationId]="conversationId()" [data]="p" [recipient]="recipient()" (closed)="preview.set(null)" (sent)="onSent($event)" />
    }
    @if (main().length || more().length) {
      <nav class="bar" aria-label="Atajos de mensajes">
        <div class="scroll">
          @for (s of main(); track s.id) {
            <button type="button" class="sc" [class.off]="!s.enabled" [attr.aria-disabled]="!s.enabled" [title]="s.reason || s.label" (click)="openShortcut(s)">
              <i class="pi {{ busy() === s.id ? 'pi-spin pi-spinner' : s.icon }}"></i><span>{{ s.label }}</span>
            </button>
          }
        </div>
        @if (more().length) {
          <div class="more-wrap">
            <button type="button" class="sc more" (click)="moreOpen.set(!moreOpen())" [attr.aria-expanded]="moreOpen()" aria-haspopup="menu">
              <i class="pi pi-ellipsis-h"></i><span>Más</span>
            </button>
            @if (moreOpen()) {
              <div class="menu" role="menu">
                @for (s of more(); track s.id) {
                  <button type="button" role="menuitem" [class.off]="!s.enabled" [title]="s.reason || s.label" (click)="openShortcut(s)">
                    <i class="pi {{ busy() === s.id ? 'pi-spin pi-spinner' : s.icon }}"></i> {{ s.label }}
                    @if (!s.enabled && s.reason) { <small>{{ s.reason }}</small> }
                  </button>
                }
              </div>
            }
          </div>
        }
      </nav>
      @if (hint()) { <p class="hint" role="status">{{ hint() }}</p> }
    }
  `,
  styles: [
    `
      :host { display: block; background: #111c24; border-bottom: 1px solid #1f2c34; }
      .bar { display: flex; align-items: center; gap: 0.35rem; padding: 0.4rem 0.6rem; }
      .scroll { flex: 1; min-width: 0; display: flex; gap: 0.35rem; overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
      .scroll::-webkit-scrollbar { display: none; }
      .sc { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 0.35rem; background: #1f2c34; color: #d1d7db; border: 1px solid transparent; border-radius: 999px;
            padding: 0.32rem 0.7rem; font: inherit; font-size: 0.8rem; cursor: pointer; white-space: nowrap; }
      .sc .pi { font-size: 0.8rem; color: #4ade80; }
      .sc:hover { border-color: rgba(37, 211, 102, 0.45); }
      .sc.off { opacity: 0.5; }
      .sc.off .pi { color: #8696a0; }
      .sc:focus-visible, .menu button:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      .more-wrap { position: relative; flex: 0 0 auto; }
      .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; min-width: 220px; max-width: 280px; background: #233138; border-radius: 10px; padding: 0.3rem; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45); display: flex; flex-direction: column; }
      .menu button { text-align: left; background: none; border: 0; color: #e9edef; padding: 0.5rem 0.6rem; border-radius: 7px; cursor: pointer; font: inherit; font-size: 0.85rem; display: flex; flex-wrap: wrap; gap: 0.15rem 0.45rem; align-items: center; }
      .menu button:hover { background: #2a3942; }
      .menu button .pi { color: #4ade80; }
      .menu button.off { color: #8696a0; }
      .menu small { flex-basis: 100%; color: #8696a0; font-size: 0.72rem; padding-left: 1.4rem; }
      .hint { margin: 0; padding: 0 0.8rem 0.4rem; font-size: 0.75rem; color: #fcd34d; }
    `,
  ],
})
export class WaShortcutBarComponent {
  private readonly api = inject(WaLibraryApiService);
  private readonly el = inject(ElementRef<HTMLElement>);

  readonly conversationId = input.required<string>();
  /** Nombre del destinatario para la vista previa («108 | Carlos»). */
  readonly recipient = input<string>('');
  /** Recalcula la barra (p. ej. cuando cambia la estadía del contacto). */
  readonly refreshKey = input<string>('');
  readonly sent = output<string[]>();

  readonly bar = signal<ShortcutBar | null>(null);
  readonly preview = signal<ShortcutOpen | null>(null);
  readonly busy = signal<string | null>(null);
  readonly moreOpen = signal(false);
  readonly hint = signal<string | null>(null);
  private hintTimer: ReturnType<typeof setTimeout> | null = null;

  readonly main = computed(() => (this.bar()?.items ?? []).filter((i) => !i.inMore));
  readonly more = computed(() => (this.bar()?.items ?? []).filter((i) => i.inMore));

  constructor() {
    effect(() => {
      const id = this.conversationId();
      this.refreshKey();
      untracked(() => this.load(id));
    });
  }

  @HostListener('document:click', ['$event'])
  onDocClick(ev: MouseEvent): void {
    if (this.moreOpen() && !this.el.nativeElement.querySelector('.more-wrap')?.contains(ev.target as Node)) this.moreOpen.set(false);
  }

  private load(id: string): void {
    this.api.bar(id).subscribe({ next: (r) => this.bar.set(r.data ?? null), error: () => this.bar.set(null) });
  }

  private flash(text: string): void {
    this.hint.set(text);
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hint.set(null), 4500);
  }

  openShortcut(s: BarItem): void {
    this.moreOpen.set(false);
    if (!s.enabled) return this.flash(s.reason ?? 'Este atajo no está disponible.');
    if (this.busy()) return;
    this.busy.set(s.id);
    this.api.open(this.conversationId(), s.id).subscribe({
      next: (r) => {
        this.busy.set(null);
        if (r.data) this.preview.set(r.data);
      },
      error: (e: HttpErrorResponse) => {
        this.busy.set(null);
        this.flash(e.error?.error?.message ?? 'No se pudo abrir el atajo.');
      },
    });
  }

  onSent(ids: string[]): void {
    this.preview.set(null);
    this.sent.emit(ids);
  }
}
