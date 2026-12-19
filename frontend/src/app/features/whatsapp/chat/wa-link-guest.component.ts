import { Component, OnDestroy, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { WaChatApiService, type Conversation, type GuestMatch } from '../services/wa-chat-api.service';

/**
 * VINCULAR CON HUÉSPED: asocia de forma permanente la identidad de WhatsApp de una conversación
 * (número y/o LID) con un huésped YA registrado. No crea huéspedes. La habitación no se fija: se
 * toma de la estadía activa del huésped en cada momento.
 */
@Component({
  selector: 'app-wa-link-guest',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="backdrop" (click)="cancel.emit()"></div>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="lg-title" (keydown.escape)="cancel.emit()">
      <header>
        <h2 id="lg-title">{{ conversation().link ? 'Corregir vínculo con huésped' : 'Vincular con huésped' }}</h2>
        <button type="button" class="x" (click)="cancel.emit()" aria-label="Cerrar"><i class="pi pi-times"></i></button>
      </header>

      <div class="body">
        <div class="who">
          <span class="ico"><i class="pi pi-whatsapp"></i></span>
          <div>
            <strong>{{ conversation().waName || conversation().name }}</strong>
            @if (conversation().lidOnly) {
              <small>Número oculto por WhatsApp · identificador LID disponible</small>
            } @else {
              <small>{{ conversation().phoneDisplay }}{{ conversation().hasLid ? ' · LID asociado' : '' }}</small>
            }
            @if (conversation().link; as l) {
              <small class="cur">Vinculado actualmente a: {{ l.guestName || 'huésped' }}</small>
            }
          </div>
        </div>

        <label class="search">
          <i class="pi pi-search"></i>
          <input [ngModel]="q()" (ngModelChange)="onQuery($event)" placeholder="DNI, nombres y apellidos, teléfono o N° de habitación" aria-label="Buscar huésped" autocomplete="off" />
        </label>

        <div class="results" role="listbox" aria-label="Huéspedes encontrados">
          @if (loading()) { <p class="msg">Buscando…</p> }
          @for (g of results(); track g.id) {
            <button type="button" role="option" class="res" [class.sel]="selected()?.id === g.id" [attr.aria-selected]="selected()?.id === g.id" (click)="selected.set(g)">
              <span class="r1">
                <strong>{{ g.fullName }}</strong>
                @if (g.activeRooms.length) { <span class="room">Hab. {{ g.activeRooms.join(', ') }}</span> }
                @if (g.blacklisted) { <span class="bl">Lista negra</span> }
              </span>
              <span class="r2">{{ g.document }}<span class="dot">·</span>{{ g.phone || 'Sin teléfono registrado' }}</span>
            </button>
          } @empty {
            @if (!loading() && q().trim().length >= 2) { <p class="msg">No se encontraron huéspedes. Revisa el dato o regístralo primero en Clientes o en el check-in.</p> }
            @if (q().trim().length < 2) { <p class="msg">Escribe al menos 2 caracteres para buscar.</p> }
          }
        </div>
        @if (error()) { <p class="err">{{ error() }}</p> }
        <p class="hint">
          <i class="pi pi-info-circle"></i>
          El vínculo es con la persona, no con la habitación: el número de habitación se mostrará mientras tenga una estadía activa.
          La unión con otra conversación del mismo huésped solo ocurre si WhatsApp confirma que es el mismo número.
        </p>
      </div>

      <footer>
        <button type="button" class="ghost" (click)="cancel.emit()">Cancelar</button>
        <button type="button" class="primary" [disabled]="!selected() || saving()" (click)="save()">{{ saving() ? 'Vinculando…' : 'Vincular huésped' }}</button>
      </footer>
    </div>
  `,
  styles: [
    `
      :host { position: fixed; inset: 0; z-index: 2100; display: grid; place-items: center; padding: 1rem; }
      .backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.55); }
      .dlg { position: relative; width: min(560px, 100%); max-height: 88vh; display: flex; flex-direction: column; background: #111c24; color: #e9edef; border: 1px solid #1f2c34; border-radius: 14px; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5); }
      header { display: flex; align-items: center; justify-content: space-between; padding: 0.9rem 1rem 0.6rem; }
      h2 { margin: 0; font-size: 1.05rem; }
      .x { background: none; border: 0; color: #8696a0; cursor: pointer; font-size: 1rem; padding: 0.3rem; border-radius: 8px; }
      .body { padding: 0 1rem; overflow-y: auto; display: flex; flex-direction: column; gap: 0.7rem; min-height: 0; }
      .who { display: flex; gap: 0.6rem; align-items: center; background: #1a252c; border-radius: 10px; padding: 0.6rem 0.7rem; }
      .who .ico { width: 36px; height: 36px; border-radius: 50%; background: rgba(37, 211, 102, 0.16); color: #25d366; display: grid; place-items: center; flex: 0 0 36px; }
      .who div { display: flex; flex-direction: column; min-width: 0; }
      .who small { color: #8696a0; font-size: 0.78rem; }
      .who .cur { color: #fcd34d; }
      .search { display: flex; align-items: center; gap: 0.45rem; background: #202c33; border-radius: 9px; padding: 0 0.6rem; }
      .search .pi { color: #8696a0; }
      .search input { flex: 1; background: none; border: 0; color: #e9edef; padding: 0.6rem 0; font: inherit; font-size: 16px; min-width: 0; }
      .search input:focus { outline: none; }
      .search:focus-within { outline: 2px solid rgba(37, 211, 102, 0.45); }
      .results { display: flex; flex-direction: column; gap: 0.3rem; min-height: 120px; }
      .res { text-align: left; background: #1a252c; border: 1px solid transparent; border-radius: 10px; padding: 0.55rem 0.7rem; color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 0.15rem; }
      .res:hover { background: #202c33; }
      .res.sel { border-color: #25d366; background: rgba(37, 211, 102, 0.08); }
      .res:focus-visible, .primary:focus-visible, .ghost:focus-visible, .x:focus-visible { outline: 2px solid #25d366; outline-offset: 1px; }
      .r1 { display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
      .r2 { color: #8696a0; font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      .dot { margin: 0 0.35rem; }
      .room { font-size: 0.7rem; color: #4ade80; background: rgba(37, 211, 102, 0.14); border-radius: 5px; padding: 0 0.35rem; font-weight: 600; }
      .bl { font-size: 0.7rem; color: #fca5a5; background: rgba(239, 68, 68, 0.15); border-radius: 5px; padding: 0 0.35rem; }
      .msg { color: #8696a0; font-size: 0.85rem; margin: 0.6rem 0; text-align: center; }
      .err { color: #fca5a5; font-size: 0.85rem; margin: 0; }
      .hint { color: #8696a0; font-size: 0.76rem; margin: 0; display: flex; gap: 0.4rem; line-height: 1.35; }
      footer { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.8rem 1rem 1rem; }
      .ghost { background: #1f2c34; color: #d1d7db; border: 0; border-radius: 9px; padding: 0.55rem 1rem; cursor: pointer; }
      .primary { background: #25d366; color: #0b141a; border: 0; border-radius: 9px; padding: 0.55rem 1.1rem; font-weight: 700; cursor: pointer; }
      .primary:disabled { opacity: 0.5; cursor: not-allowed; }
    `,
  ],
})
export class WaLinkGuestComponent implements OnDestroy {
  private readonly api = inject(WaChatApiService);

  readonly conversation = input.required<Conversation>();
  readonly cancel = output<void>();
  /** Vínculo guardado: conversación resultante (otra si se unificó) y si hubo unificación. */
  readonly linked = output<{ conversation: Conversation; unified: boolean }>();

  readonly q = signal('');
  readonly results = signal<GuestMatch[]>([]);
  readonly selected = signal<GuestMatch | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

  onQuery(v: string): void {
    this.q.set(v);
    this.selected.set(null);
    if (this.timer) clearTimeout(this.timer);
    if (v.trim().length < 2) {
      this.results.set([]);
      return;
    }
    this.timer = setTimeout(() => this.search(v.trim()), 300);
  }

  private search(q: string): void {
    const seq = ++this.seq;
    this.loading.set(true);
    this.api.searchGuests(q).subscribe({
      next: (r) => {
        if (seq !== this.seq) return;
        this.loading.set(false);
        this.results.set(r.data ?? []);
      },
      error: (e: HttpErrorResponse) => {
        if (seq !== this.seq) return;
        this.loading.set(false);
        this.error.set(e.error?.error?.message ?? 'No se pudo buscar.');
      },
    });
  }

  save(): void {
    const g = this.selected();
    const id = this.conversation().id;
    if (!g || !id) return;
    this.saving.set(true);
    this.error.set(null);
    this.api.link(id, g.id).subscribe({
      next: (r) => {
        this.saving.set(false);
        if (r.data) this.linked.emit(r.data);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.error.set(e.error?.error?.message ?? 'No se pudo vincular.');
      },
    });
  }

  ngOnDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
