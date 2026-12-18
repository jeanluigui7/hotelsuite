import { Injectable, signal } from '@angular/core';
import type { ChatTarget } from './wa-chat.component';

/** Abre la conversación de WhatsApp en un modal global (montado en el shell) desde cualquier pantalla. */
@Injectable({ providedIn: 'root' })
export class WaChatDialogService {
  readonly target = signal<ChatTarget | null>(null);

  open(target: ChatTarget): void {
    this.target.set(target);
  }

  close(): void {
    this.target.set(null);
  }
}
