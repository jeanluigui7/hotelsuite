import { Component, HostListener, inject } from '@angular/core';
import { WaChatComponent } from './wa-chat.component';
import { WaChatDialogService } from './wa-chat-dialog.service';

/**
 * Modal de conversación (780–900 px de ancho, 85 % de alto; pantalla completa en celular).
 * Se apila sobre cualquier otro diálogo (p. ej. el check-in) sin cerrarlo ni perder sus datos.
 */
@Component({
  selector: 'app-wa-chat-dialog',
  standalone: true,
  imports: [WaChatComponent],
  template: `
    @if (svc.target(); as t) {
      <div class="backdrop" (click)="svc.close()" aria-hidden="true"></div>
      <div class="modal" role="dialog" aria-modal="true" aria-label="Conversación de WhatsApp">
        <app-wa-chat [target]="t" [showClose]="true" (closed)="svc.close()" />
      </div>
    }
  `,
  styles: [
    `
      .backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 1990; }
      .modal { position: fixed; z-index: 1991; left: 50%; top: 50%; transform: translate(-50%, -50%);
               width: min(860px, 96vw); height: 85vh; max-height: 90vh; border-radius: 14px; overflow: hidden;
               box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55); display: flex; flex-direction: column; }
      @media (max-width: 640px) {
        .modal { inset: 0; transform: none; left: 0; top: 0; width: 100vw; height: 100dvh; max-height: none; border-radius: 0; }
      }
    `,
  ],
})
export class WaChatDialogComponent {
  readonly svc = inject(WaChatDialogService);

  @HostListener('document:keydown.escape')
  onEsc(): void {
    if (this.svc.target()) this.svc.close();
  }
}
