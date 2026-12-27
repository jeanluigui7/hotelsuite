import { Component, computed, inject, input } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { WaChatDialogService } from './wa-chat-dialog.service';
import { normalizeWaPhone } from './wa-phone';

/**
 * Botón verde de WhatsApp junto a un teléfono: abre la conversación en el modal del PMS.
 * Deshabilitado si el número no es válido. `unread` muestra el círculo rojo (99+).
 */
@Component({
  selector: 'app-wa-button',
  standalone: true,
  template: `
    @if (visible) {
      <button
        type="button"
        class="wa-btn"
        [class.lg]="size() === 'lg'"
        [disabled]="!phoneOk() && !conversationId()"
        [title]="phoneOk() || conversationId() ? 'Abrir conversación de WhatsApp' : (disabledHint() || 'Ingresa un número válido para abrir WhatsApp')"
        [attr.aria-label]="'Abrir conversación de WhatsApp' + (unread() ? ' (' + unread() + ' sin leer)' : '')"
        (click)="open($event)"
      >
        <i class="pi pi-whatsapp"></i>
        @if (unread() > 0) {
          <span class="badge">{{ unread() > 99 ? '99+' : unread() }}</span>
        }
      </button>
    }
  `,
  styles: [
    `
      :host { display: inline-flex; }
      .wa-btn { position: relative; width: 28px; height: 28px; border-radius: 8px; border: 0; cursor: pointer; display: inline-grid; place-items: center;
                background: transparent; color: #25d366; font-size: 1.05rem; padding: 0; }
      .wa-btn:hover:not(:disabled) { background: rgba(37, 211, 102, 0.14); }
      .wa-btn.lg { width: 42px; height: 100%; min-height: 40px; background: #25d366; color: #fff; font-size: 1.25rem; border-radius: 8px; }
      .wa-btn.lg:hover:not(:disabled) { background: #1ebe5a; }
      .wa-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      .wa-btn:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; }
      .badge { position: absolute; top: -6px; right: -8px; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 999px; background: #ef4444;
               color: #fff; font-size: 0.66rem; font-weight: 700; line-height: 18px; text-align: center; box-shadow: 0 0 0 2px var(--p-content-background, #0e1622); }
    `,
  ],
})
export class WaButtonComponent {
  private readonly dialog = inject(WaChatDialogService);
  private readonly auth = inject(AuthService);

  readonly phone = input<string | null | undefined>(null);
  readonly name = input<string | null | undefined>(null);
  readonly guestId = input<string | null | undefined>(null);
  readonly unread = input(0);
  /** Conversación concreta a abrir (p. ej. la de un WhatsApp vinculado con mensajes sin leer). */
  readonly conversationId = input<string | null | undefined>(null);
  readonly size = input<'sm' | 'lg'>('sm');
  /** Explicación cuando el botón está deshabilitado (p. ej. «Cliente sin celular válido registrado»). */
  readonly disabledHint = input<string | null>(null);

  readonly visible = this.auth.can('whatsapp', 'view');
  readonly phoneOk = computed(() => !!normalizeWaPhone(this.phone()));

  open(ev: Event): void {
    ev.stopPropagation();
    ev.preventDefault();
    const conv = this.conversationId();
    if (conv) {
      this.dialog.open({ conversationId: conv });
      return;
    }
    const phone = normalizeWaPhone(this.phone());
    if (phone) this.dialog.open({ phone, name: this.name() ?? null, guestId: this.guestId() ?? null });
  }
}
