import { Component, computed, inject, input, output, signal, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { WaLibraryApiService, type PreviewPart, type SendPart, type ShortcutOpen } from '../services/wa-library-api.service';
import { WaAssetThumbComponent } from './wa-asset-thumb.component';
import { waToHtml } from './wa-format';

interface EditablePart {
  include: boolean;
  part: PreviewPart;
  /** Texto editable SOLO para este envío (no modifica la plantilla). */
  text: string;
}

/**
 * VISTA PREVIA ANTES DE ENVIAR (atajos del chat). Nada se envía al presionar el atajo: aquí se
 * elige la plantilla (si el atajo es una categoría), se revisa cada parte, se puede editar el texto o
 * quitar una parte para ESTE envío y recién al confirmar se envía, en el orden mostrado.
 * El identificador del envío se genera al elegir el contenido: confirmar dos veces no duplica.
 */
@Component({
  selector: 'app-wa-send-preview',
  standalone: true,
  imports: [FormsModule, WaAssetThumbComponent],
  template: `
    <div class="backdrop" (click)="closed.emit()"></div>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="sp-title" (keydown.escape)="closed.emit()">
      <header>
        <div class="ttl">
          <h2 id="sp-title">{{ data().title }}</h2>
          <small>Para: {{ recipient() }}</small>
        </div>
        <button type="button" class="x" (click)="closed.emit()" aria-label="Cerrar"><i class="pi pi-times"></i></button>
      </header>

      <div class="body">
        @if (data().note; as n) {
          <p class="note"><i class="pi pi-info-circle"></i> {{ n }}</p>
        }

        @if (choosing()) {
          @if (templates().length) {
            <p class="hint">Elige qué enviar:</p>
            <div class="choices">
              @for (t of templates(); track t.id) {
                <button type="button" class="choice" (click)="pick(t.id)">
                  <strong>{{ t.name }}</strong>
                  @if (t.description) { <small>{{ t.description }}</small> }
                  <span class="cnt">{{ summary(t.parts) }}</span>
                </button>
              }
            </div>
          } @else {
            <p class="msg">No hay plantillas activas disponibles para esta conversación.</p>
          }
        } @else {
          @if (templates().length > 1) {
            <button type="button" class="back" (click)="choosing.set(true)"><i class="pi pi-arrow-left"></i> Elegir otra plantilla</button>
          }
          <p class="hint"><i class="pi pi-pencil"></i> Puedes ajustar el texto o quitar partes solo para este envío; la plantilla original no cambia.</p>
          <ol class="parts">
            @for (p of parts(); track $index; let i = $index) {
              <li class="part" [class.off]="!p.include">
                <div class="p-head">
                  <span class="num">{{ i + 1 }}</span>
                  <span class="kind">{{ kindLabel(p.part) }}</span>
                  @if (parts().length > 1) {
                    <label class="inc"><input type="checkbox" [(ngModel)]="p.include" /> Incluir</label>
                  }
                </div>
                @if (p.part.type === 'FILE') {
                  <div class="file-row">
                    <app-wa-asset-thumb class="thumb" [assetId]="p.part.assetId" [kind]="p.part.kind" [name]="p.part.name" [mime]="p.part.mime" />
                    <textarea [(ngModel)]="p.text" rows="2" maxlength="1000" placeholder="Texto de la imagen o documento (opcional)" [disabled]="!p.include" aria-label="Texto del archivo"></textarea>
                  </div>
                } @else {
                  <textarea [(ngModel)]="p.text" [rows]="rowsFor(p.text)" maxlength="4000" [disabled]="!p.include" aria-label="Texto del mensaje"></textarea>
                }
              </li>
            }
          </ol>

          <details class="wa-prev">
            <summary>Ver cómo llegará en WhatsApp</summary>
            <div class="wa-bg">
              @for (p of parts(); track $index) {
                @if (p.include) {
                  <div class="bubble">
                    @if (p.part.type === 'FILE') {
                      <app-wa-asset-thumb class="b-media" [class.doc]="p.part.kind !== 'IMAGE'" [assetId]="p.part.assetId" [kind]="p.part.kind" [name]="p.part.name" [mime]="p.part.mime" />
                    }
                    @if (p.text.trim()) { <div class="b-txt" [innerHTML]="html(p.text)"></div> }
                  </div>
                }
              }
            </div>
          </details>
          @if (error()) { <p class="err"><i class="pi pi-exclamation-triangle"></i> {{ error() }}</p> }
        }
      </div>

      <footer>
        <button type="button" class="ghost" (click)="closed.emit()">Cancelar</button>
        @if (!choosing()) {
          <button type="button" class="primary" [disabled]="sending() || !sendable()" (click)="send()">
            <i class="pi" [class.pi-send]="!sending()" [class.pi-spin]="sending()" [class.pi-spinner]="sending()"></i>
            {{ sending() ? 'Enviando…' : includedCount() > 1 ? 'Enviar ' + includedCount() + ' mensajes' : 'Enviar' }}
          </button>
        }
      </footer>
    </div>
  `,
  styles: [
    `
      :host { position: fixed; inset: 0; z-index: 2100; display: grid; place-items: center; padding: 1rem; }
      .backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.55); }
      .dlg { position: relative; width: min(600px, 100%); max-height: 90vh; display: flex; flex-direction: column; background: #111c24; color: #e9edef; border: 1px solid #1f2c34; border-radius: 14px; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5); }
      header { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; padding: 0.9rem 1rem 0.6rem; }
      .ttl { display: flex; flex-direction: column; min-width: 0; }
      .ttl small { color: #8696a0; font-size: 0.78rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      h2 { margin: 0; font-size: 1.05rem; }
      .x { background: none; border: 0; color: #8696a0; cursor: pointer; font-size: 1rem; padding: 0.3rem; border-radius: 8px; }
      .body { padding: 0 1rem; overflow-y: auto; display: flex; flex-direction: column; gap: 0.65rem; min-height: 0; }
      .note { margin: 0; padding: 0.5rem 0.65rem; border-radius: 9px; font-size: 0.8rem; background: rgba(59, 130, 246, 0.12); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3); }
      .hint { color: #8696a0; font-size: 0.78rem; margin: 0; display: flex; gap: 0.4rem; align-items: center; }
      .msg { color: #8696a0; font-size: 0.85rem; text-align: center; margin: 1rem 0; }
      .choices { display: flex; flex-direction: column; gap: 0.35rem; }
      .choice { text-align: left; background: #1a252c; border: 1px solid transparent; border-radius: 10px; padding: 0.6rem 0.75rem; color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 0.15rem; font: inherit; }
      .choice:hover { background: #202c33; border-color: rgba(37, 211, 102, 0.4); }
      .choice small { color: #8696a0; font-size: 0.78rem; }
      .cnt { color: #4ade80; font-size: 0.72rem; }
      .back { align-self: flex-start; background: none; border: 0; color: #4ade80; cursor: pointer; font: inherit; font-size: 0.82rem; padding: 0; display: inline-flex; gap: 0.35rem; align-items: center; }
      .parts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
      .part { background: #1a252c; border-radius: 10px; padding: 0.55rem 0.65rem; display: flex; flex-direction: column; gap: 0.4rem; }
      .part.off { opacity: 0.5; }
      .p-head { display: flex; align-items: center; gap: 0.45rem; font-size: 0.75rem; color: #8696a0; }
      .num { width: 1.3rem; height: 1.3rem; border-radius: 50%; background: #25d366; color: #0b141a; display: grid; place-items: center; font-weight: 700; font-size: 0.7rem; }
      .inc { margin-left: auto; display: inline-flex; gap: 0.3rem; align-items: center; cursor: pointer; }
      .file-row { display: flex; gap: 0.55rem; align-items: stretch; }
      .thumb { width: 84px; height: 84px; flex: 0 0 84px; border-radius: 8px; overflow: hidden; }
      textarea { width: 100%; background: #202c33; border: 1px solid transparent; color: #e9edef; border-radius: 8px; padding: 0.45rem 0.55rem; font: inherit; font-size: 16px; resize: vertical; min-height: 2.6rem; }
      textarea:focus { outline: none; border-color: rgba(37, 211, 102, 0.5); }
      .wa-prev summary { cursor: pointer; color: #4ade80; font-size: 0.82rem; }
      .wa-bg { margin-top: 0.45rem; background: #0b141a; border-radius: 10px; padding: 0.6rem; display: flex; flex-direction: column; align-items: flex-end; gap: 0.35rem; }
      .bubble { background: #005c4b; border-radius: 8px 0 8px 8px; padding: 0.3rem; max-width: 80%; display: flex; flex-direction: column; gap: 0.25rem; }
      .b-media { width: 220px; max-width: 100%; height: 160px; border-radius: 6px; overflow: hidden; }
      .b-media.doc { height: 64px; }
      .b-txt { font-size: 0.85rem; padding: 0 0.3rem 0.15rem; white-space: pre-wrap; word-break: break-word; }
      .err { color: #fca5a5; font-size: 0.85rem; margin: 0; }
      footer { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.8rem 1rem 1rem; }
      .ghost { background: #1f2c34; color: #d1d7db; border: 0; border-radius: 9px; padding: 0.55rem 1rem; cursor: pointer; }
      .primary { background: #25d366; color: #0b141a; border: 0; border-radius: 9px; padding: 0.55rem 1.1rem; font-weight: 700; cursor: pointer; display: inline-flex; gap: 0.4rem; align-items: center; }
      .primary:disabled { opacity: 0.5; cursor: not-allowed; }
      .choice:focus-visible, .primary:focus-visible, .ghost:focus-visible, .x:focus-visible, .back:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      @media (max-width: 520px) { :host { padding: 0; place-items: end stretch; } .dlg { width: 100%; max-height: 94vh; border-radius: 14px 14px 0 0; } }
    `,
  ],
})
export class WaSendPreviewComponent implements OnInit {
  private readonly api = inject(WaLibraryApiService);

  readonly conversationId = input.required<string>();
  readonly data = input.required<ShortcutOpen>();
  readonly recipient = input<string>('');
  readonly closed = output<void>();
  /** Envío registrado: ids de los mensajes (se envían en orden; el chat muestra su estado). */
  readonly sent = output<string[]>();

  readonly choosing = signal(false);
  readonly parts = signal<EditablePart[]>([]);
  readonly sending = signal(false);
  readonly error = signal<string | null>(null);
  private templateId: string | null = null;
  private batchId = '';

  readonly templates = computed(() => {
    const d = this.data();
    return d.kind === 'templates' ? d.templates : [];
  });

  ngOnInit(): void {
    const d = this.data();
    if (d.kind === 'action') this.load(d.parts, null);
    else if (d.templates.length === 1) this.pick(d.templates[0].id);
    else this.choosing.set(true);
  }

  pick(id: string): void {
    const t = this.templates().find((x) => x.id === id);
    if (t) this.load(t.parts, t.id);
  }

  private load(parts: PreviewPart[], templateId: string | null): void {
    this.templateId = templateId;
    this.batchId = crypto.randomUUID();
    this.error.set(null);
    this.parts.set(parts.map((p) => ({ include: true, part: p, text: p.type === 'TEXT' ? p.body : (p.caption ?? '') })));
    this.choosing.set(false);
  }

  includedCount(): number {
    return this.parts().filter((p) => p.include).length;
  }

  sendable(): boolean {
    const inc = this.parts().filter((p) => p.include);
    return inc.length > 0 && inc.every((p) => p.part.type === 'FILE' || p.text.trim().length > 0);
  }

  summary(parts: PreviewPart[]): string {
    const imgs = parts.filter((p) => p.type === 'FILE' && p.kind === 'IMAGE').length;
    const docs = parts.filter((p) => p.type === 'FILE' && p.kind !== 'IMAGE').length;
    const txt = parts.some((p) => p.type === 'TEXT');
    return [txt ? 'Texto' : '', imgs ? `${imgs} foto${imgs > 1 ? 's' : ''}` : '', docs ? `${docs} documento${docs > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
  }

  kindLabel(p: PreviewPart): string {
    if (p.type === 'TEXT') return 'Mensaje de texto';
    return p.kind === 'IMAGE' ? 'Imagen' : 'Documento';
  }

  rowsFor(text: string): number {
    return Math.min(12, Math.max(3, text.split('\n').length + 1));
  }

  html(text: string): string {
    return waToHtml(text);
  }

  send(): void {
    if (this.sending() || !this.sendable()) return;
    const d = this.data();
    const parts: SendPart[] = this.parts()
      .filter((p) => p.include)
      .map((p) => (p.part.type === 'FILE' ? { type: 'FILE', assetId: p.part.assetId, caption: p.text.trim() || null } : { type: 'TEXT', body: p.text.trim() }));
    this.sending.set(true);
    this.error.set(null);
    this.api
      .send(this.conversationId(), {
        batchId: this.batchId,
        ...(this.templateId ? { templateId: this.templateId } : d.kind === 'action' ? { action: d.action } : {}),
        parts,
      })
      .subscribe({
        next: (r) => {
          this.sending.set(false);
          this.sent.emit(r.data?.messageIds ?? []);
        },
        error: (e: HttpErrorResponse) => {
          this.sending.set(false);
          this.error.set(e.error?.error?.message ?? 'No se pudo enviar. Intenta nuevamente.');
        },
      });
  }
}
