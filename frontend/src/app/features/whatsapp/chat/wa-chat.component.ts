import {
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../../core/auth/auth.service';
import {
  WaChatApiService,
  type ChatMessage,
  type Conversation,
  type ConversationStatus,
  type SendChatInput,
} from '../services/wa-chat-api.service';
import { WaUnreadService } from '../services/wa-unread.service';
import { waToHtml } from './wa-format';
import { WaLinkGuestComponent } from './wa-link-guest.component';

/** Qué conversación mostrar: una existente o la de un número (se crea con el primer mensaje). */
export type ChatTarget = { conversationId: string } | { phone: string; name?: string | null; guestId?: string | null };

const POLL_MS = 5_000;
const MAX_FILE = 5 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

const EVENT_LABEL: Record<string, string> = {
  CHECKIN_WELCOME: 'Bienvenida',
  RENEWAL_CONFIRMED: 'Renovación',
  ROOM_CHANGE: 'Cambio de habitación',
  CHECKOUT_REMINDER: 'Recordatorio de salida',
  CHECKOUT_CONFIRMED: 'Salida confirmada',
  CHANGE_DELIVERED: 'Vuelto entregado',
  RESERVATION_CONFIRMED: 'Reserva confirmada',
};

const STATUS_LABEL: Record<ConversationStatus, string> = {
  OPEN: 'Abierta',
  PENDING: 'Pendiente',
  ATTENDED: 'Atendida',
  ARCHIVED: 'Archivada',
};

const EMOJIS = [
  '😀', '😊', '🙂', '😉', '😍', '🤗', '😅', '😂', '🙏', '👍', '👌', '👋', '👏', '💪', '🙌', '✅',
  '❌', '⚠️', '❗', '❓', 'ℹ️', '⭐', '🎉', '🎁', '❤️', '💚', '🔥', '✨', '🛏️', '🏨', '🚪', '🔑',
  '🧹', '🧺', '🛁', '🚿', '🧴', '🍽️', '☕', '🍺', '🥤', '🍕', '📶', '📍', '🕒', '📅', '💵', '💳',
  '🧾', '📄', '📷', '🚗', '🅿️', '🛎️', '📞', '🙋', '😴', '🌙', '☀️', '🎂', '🤝', '😔', '😢', '🙈',
];

interface PendingFile {
  name: string;
  mime: string;
  data: string; // data URL
  size: number;
  isImage: boolean;
}

interface DayGroup {
  key: string;
  label: string;
  items: ChatMessage[];
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Hoy';
  if (dayKey(iso) === dayKey(y.toISOString())) return 'Ayer';
  return d.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** Lee un archivo como data URL; las fotos grandes se reducen (máx. 1600 px, JPEG 80 %). */
async function readFile(file: File): Promise<PendingFile> {
  const asDataUrl = (blob: Blob) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => rej(new Error('No se pudo leer el archivo.'));
      r.readAsDataURL(blob);
    });
  const isImage = file.type.startsWith('image/');
  if (isImage && file.size > 900 * 1024) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('Imagen no válida.'));
        i.src = url;
      });
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.8));
      if (blob) {
        const name = file.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
        return { name, mime: 'image/jpeg', data: await asDataUrl(blob), size: blob.size, isImage: true };
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { name: file.name, mime: file.type, data: await asDataUrl(file), size: file.size, isImage };
}

/**
 * CONVERSACIÓN DE WHATSAPP reutilizable (modal y bandeja).
 * Cabecera con la estadía ACTUAL, historial paginado con separadores por día, estados de envío,
 * adjuntos (imágenes/PDF), emojis y envío con Enter (Shift+Enter = salto de línea).
 * Al verla, marca como leídos en el PMS los mensajes entrantes y actualiza los contadores.
 */
@Component({
  selector: 'app-wa-chat',
  standalone: true,
  imports: [FormsModule, DatePipe, WaLinkGuestComponent],
  template: `
    @if (linkOpen() && conv(); as lc) {
      <app-wa-link-guest [conversation]="lc" (cancel)="linkOpen.set(false)" (linked)="onLinked($event)" />
    }
    <section class="chat">
      <header class="c-head">
        <span class="wa-ico" aria-hidden="true"><i class="pi pi-whatsapp"></i></span>
        <div class="who">
          @if (conv(); as c) {
            <strong class="nm" [title]="c.displayName">
              @if (c.prefix) { <span class="pfx" [class.res]="!c.stays.length">{{ c.prefix }}</span><span class="sep">|</span> }{{ c.name }}
            </strong>
            <span class="ph">
              {{ c.phoneDisplay }}
              @if (c.legalName) { · {{ c.legalName }} }
              @if (c.link && !c.stays.length) { · <span class="lnk"><i class="pi pi-link"></i> {{ c.link.guestName || 'Huésped vinculado' }}</span> }
            </span>
            <div class="stay">
              @if (c.stays.length) {
                @for (s of c.stays; track s.stayId) {
                  <span class="chip room"><i class="pi pi-home"></i> Hab. {{ s.roomNumber }}</span>
                  <span class="chip">{{ s.stayType }}</span>
                  <span class="chip ok">En estadía</span>
                  <span class="chip"><i class="pi pi-clock"></i> Salida {{ s.checkoutAt | date: 'dd/MM h:mm a' }}</span>
                }
              } @else {
                <span class="chip muted">Sin estadía activa</span>
              }
              @if (c.reservation; as r) {
                <span class="chip res"><i class="pi pi-calendar"></i> Reserva {{ r.code || '' }} · {{ r.expectedCheckInAt | date: 'dd/MM' }}</span>
              }
            </div>
          } @else {
            <strong class="nm">{{ loading() ? 'Cargando…' : 'WhatsApp' }}</strong>
          }
        </div>
        @if (conv(); as c) {
          @if (c.id) {
            <span class="st st-{{ c.status }}">{{ statusLabel(c.status) }}</span>
            @if (canEdit) {
              <div class="menu-wrap">
                <button type="button" class="icon-btn" (click)="menuOpen.set(!menuOpen())" aria-label="Acciones de la conversación" [attr.aria-expanded]="menuOpen()"><i class="pi pi-ellipsis-v"></i></button>
                @if (menuOpen()) {
                  <div class="menu" role="menu">
                    @if (c.status !== 'PENDING' && c.status !== 'ARCHIVED') { <button type="button" role="menuitem" (click)="setStatus('PENDING')"><i class="pi pi-flag"></i> Marcar como pendiente</button> }
                    @if (c.status !== 'ATTENDED' && c.status !== 'ARCHIVED') { <button type="button" role="menuitem" (click)="setStatus('ATTENDED')"><i class="pi pi-check-circle"></i> Marcar como atendida</button> }
                    @if (c.status !== 'ARCHIVED') { <button type="button" role="menuitem" (click)="setStatus('ARCHIVED')"><i class="pi pi-inbox"></i> Archivar</button> }
                    @if (c.status !== 'OPEN') { <button type="button" role="menuitem" (click)="setStatus('OPEN')"><i class="pi pi-replay"></i> Reabrir</button> }
                    @if (!c.link) {
                      <button type="button" role="menuitem" (click)="openLink()"><i class="pi pi-user-plus"></i> Vincular con huésped</button>
                    } @else if (canCorrect) {
                      <button type="button" role="menuitem" (click)="openLink()"><i class="pi pi-user-edit"></i> Corregir vínculo</button>
                      <button type="button" role="menuitem" class="danger" (click)="unlink()"><i class="pi pi-times-circle"></i> Desvincular huésped</button>
                    }
                  </div>
                }
              </div>
            }
          }
        }
        @if (showClose()) {
          <button type="button" class="icon-btn close" (click)="closed.emit()" aria-label="Cerrar"><i class="pi pi-times"></i></button>
        }
      </header>

      <div class="c-body" #scroller (scroll)="onScroll()">
        @if (notice()) {
          <p class="banner note"><i class="pi pi-check-circle"></i> {{ notice() }}</p>
        }
        @if (error()) {
          <p class="banner err"><i class="pi pi-exclamation-triangle"></i> {{ error() }}</p>
        }
        @if (hasMore()) {
          <button type="button" class="older" [disabled]="loadingOlder()" (click)="loadOlder()">{{ loadingOlder() ? 'Cargando…' : 'Ver mensajes anteriores' }}</button>
        }
        @if (!loading() && !messages().length && !error()) {
          <div class="empty">
            <i class="pi pi-comments"></i>
            <p>{{ conv()?.id ? 'Aún no hay mensajes en esta conversación.' : 'Todavía no hay conversación con este número. Escribe el primer mensaje.' }}</p>
          </div>
        }
        @for (g of groups(); track g.key) {
          <div class="day"><span>{{ g.label }}</span></div>
          @for (m of g.items; track m.id) {
            <div class="row" [class.out]="m.direction === 'OUT'">
              <div class="bubble" [class.out]="m.direction === 'OUT'" [class.failed]="m.status === 'FAILED'">
                @if (m.direction === 'OUT') {
                  <span class="by">{{ senderLabel(m) }}</span>
                }
                @if (m.type === 'IMAGE') {
                  @if (mediaUrls()[m.id]; as url) {
                    <a [href]="url" target="_blank" rel="noopener"><img [src]="url" [alt]="m.mediaName || 'Imagen'" class="img" /></a>
                  } @else {
                    <button type="button" class="media-load" (click)="loadMedia(m)">{{ mediaState()[m.id] === 'loading' ? 'Cargando imagen…' : mediaState()[m.id] === 'error' ? 'No se pudo cargar · reintentar' : '📷 Ver imagen' }}</button>
                  }
                } @else if (m.type === 'DOCUMENT') {
                  <button type="button" class="doc" (click)="openDoc(m)">
                    <i class="pi pi-file-pdf"></i>
                    <span>{{ m.mediaName || 'Documento' }}</span>
                    <small>{{ mediaState()[m.id] === 'loading' ? 'Abriendo…' : mediaState()[m.id] === 'error' ? 'No disponible' : 'Abrir' }}</small>
                  </button>
                } @else if (m.type === 'AUDIO') {
                  @if (mediaUrls()[m.id]; as url) {
                    <audio controls [src]="url"></audio>
                  } @else {
                    <button type="button" class="media-load" (click)="loadMedia(m)">{{ mediaState()[m.id] === 'loading' ? 'Cargando audio…' : '🎤 Escuchar audio' }}</button>
                  }
                } @else if (m.type === 'LOCATION') {
                  <span class="loc">📍 Ubicación</span>
                }
                @if (m.body) {
                  <div class="txt" [innerHTML]="html(m.body)"></div>
                }
                <div class="meta">
                  <span>{{ m.createdAt | date: 'h:mm a' }}</span>
                  @if (m.direction === 'OUT') {
                    <span class="tick tick-{{ m.status }}" [title]="statusTitle(m)">{{ tick(m) }}</span>
                  }
                </div>
                @if (m.status === 'FAILED' && m.lastError) {
                  <div class="fail-msg"><i class="pi pi-exclamation-circle"></i> {{ m.lastError }}</div>
                }
              </div>
            </div>
          }
        }
      </div>

      @if (canSend) {
        <footer class="c-foot">
          @if (file(); as f) {
            <div class="file">
              @if (f.isImage) { <img [src]="f.data" alt="Vista previa" /> } @else { <i class="pi pi-file-pdf big"></i> }
              <div class="f-info"><strong>{{ f.name }}</strong><small>{{ sizeText(f.size) }} · se enviará con el texto como descripción</small></div>
              <button type="button" class="icon-btn" (click)="file.set(null)" aria-label="Quitar archivo"><i class="pi pi-times"></i></button>
            </div>
          }
          @if (emojiOpen()) {
            <div class="emojis" role="listbox" aria-label="Emojis">
              @for (e of emojis; track e) {
                <button type="button" (click)="addEmoji(e)" [attr.aria-label]="e">{{ e }}</button>
              }
            </div>
          }
          <div class="composer">
            <button type="button" class="icon-btn" (click)="emojiOpen.set(!emojiOpen())" aria-label="Emojis" [class.on]="emojiOpen()"><i class="pi pi-face-smile"></i></button>
            <button type="button" class="icon-btn" (click)="picker.click()" aria-label="Adjuntar archivo"><i class="pi pi-paperclip"></i></button>
            <input #picker type="file" hidden [accept]="accept" (change)="onPick($event)" />
            <textarea
              #ta
              rows="1"
              [(ngModel)]="draft"
              (keydown)="onKey($event)"
              (input)="autoGrow()"
              placeholder="Escribe un mensaje…  (Enter envía · Shift+Enter salto de línea)"
              aria-label="Mensaje"
              maxlength="4000"
            ></textarea>
            <button type="button" class="send" [disabled]="sending() || (!draft.trim() && !file())" (click)="send()" aria-label="Enviar">
              <i class="pi" [class.pi-send]="!sending()" [class.pi-spin]="sending()" [class.pi-spinner]="sending()"></i>
            </button>
          </div>
        </footer>
      } @else {
        <footer class="c-foot ro"><i class="pi pi-lock"></i> Tu perfil puede ver conversaciones, pero no enviar mensajes.</footer>
      }
    </section>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
      .chat { display: flex; flex-direction: column; height: 100%; min-height: 0; background: #0b141a; }
      .c-head { display: flex; align-items: center; gap: 0.7rem; padding: 0.7rem 0.9rem; background: #111c24; border-bottom: 1px solid #1f2c34; }
      .wa-ico { width: 38px; height: 38px; border-radius: 50%; background: #25d366; color: #fff; display: grid; place-items: center; flex: 0 0 auto; font-size: 1.15rem; }
      .who { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.1rem; }
      .nm { font-size: 1rem; color: #e9edef; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ph { font-size: 0.78rem; color: #8696a0; }
      .stay { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-top: 0.25rem; }
      .chip { font-size: 0.72rem; padding: 0.12rem 0.45rem; border-radius: 999px; background: #1f2c34; color: #d1d7db; display: inline-flex; gap: 0.25rem; align-items: center; }
      .chip .pi { font-size: 0.68rem; }
      .chip.room { background: rgba(37, 211, 102, 0.16); color: #4ade80; font-weight: 600; }
      .chip.ok { background: rgba(34, 197, 94, 0.12); color: #86efac; }
      .chip.res { background: rgba(59, 130, 246, 0.15); color: #93c5fd; }
      .chip.muted { color: #8696a0; }
      .pfx { color: #4ade80; font-weight: 700; font-variant-numeric: tabular-nums; }
      .pfx.res { color: #93c5fd; font-weight: 600; }
      .sep { color: #54656f; margin: 0 0.35rem; font-weight: 400; }
      .lnk { color: #93c5fd; }
      .lnk .pi { font-size: 0.7rem; }
      .menu .danger { color: #f87171; }
      .banner.note { background: rgba(37, 211, 102, 0.1); color: #86efac; border: 1px solid rgba(37, 211, 102, 0.3); padding: 0.5rem 0.7rem; border-radius: 8px; font-size: 0.85rem; margin: 0 0 0.4rem; }
      .st { font-size: 0.72rem; padding: 0.15rem 0.5rem; border-radius: 6px; font-weight: 600; white-space: nowrap; }
      .st-OPEN { background: rgba(59, 130, 246, 0.16); color: #93c5fd; }
      .st-PENDING { background: rgba(251, 191, 36, 0.16); color: #fcd34d; }
      .st-ATTENDED { background: rgba(34, 197, 94, 0.14); color: #86efac; }
      .st-ARCHIVED { background: #1f2c34; color: #8696a0; }
      .icon-btn { background: none; border: 0; color: #aebac1; width: 36px; height: 36px; border-radius: 50%; cursor: pointer; display: grid; place-items: center; flex: 0 0 auto; }
      .icon-btn:hover, .icon-btn.on { background: #1f2c34; color: #e9edef; }
      .icon-btn:focus-visible, .send:focus-visible, .older:focus-visible, .doc:focus-visible { outline: 2px solid #25d366; outline-offset: 2px; }
      .menu-wrap { position: relative; }
      .menu { position: absolute; right: 0; top: 40px; z-index: 5; background: #233138; border-radius: 10px; padding: 0.3rem; min-width: 220px; box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45); display: flex; flex-direction: column; }
      .menu button { background: none; border: 0; color: #e9edef; text-align: left; padding: 0.55rem 0.7rem; border-radius: 7px; cursor: pointer; display: flex; gap: 0.5rem; align-items: center; font-size: 0.88rem; }
      .menu button:hover { background: #2a3942; }
      .c-body { flex: 1; min-height: 0; overflow-y: auto; padding: 0.8rem 1rem; display: flex; flex-direction: column; gap: 0.3rem;
                background: #0b141a radial-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px) 0 0 / 18px 18px; }
      .banner.err { background: rgba(239, 68, 68, 0.14); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.35); padding: 0.5rem 0.7rem; border-radius: 8px; font-size: 0.85rem; margin: 0 0 0.4rem; }
      .older { align-self: center; background: #1f2c34; color: #d1d7db; border: 0; border-radius: 999px; padding: 0.35rem 0.9rem; font-size: 0.8rem; cursor: pointer; }
      .empty { margin: auto; text-align: center; color: #8696a0; max-width: 320px; }
      .empty .pi { font-size: 2rem; color: #2a3942; }
      .day { display: flex; justify-content: center; margin: 0.5rem 0 0.2rem; }
      .day span { background: #182229; color: #8696a0; font-size: 0.72rem; padding: 0.2rem 0.6rem; border-radius: 7px; text-transform: capitalize; }
      .row { display: flex; }
      .row.out { justify-content: flex-end; }
      .bubble { max-width: min(78%, 520px); background: #202c33; color: #e9edef; border-radius: 9px; padding: 0.4rem 0.6rem 0.3rem; font-size: 0.9rem; line-height: 1.38; box-shadow: 0 1px 1px rgba(0, 0, 0, 0.25); }
      .bubble.out { background: #005c4b; }
      .bubble.failed { background: #4a1f24; }
      .by { display: block; font-size: 0.7rem; font-weight: 600; color: #7ee2b8; margin-bottom: 0.1rem; }
      .txt { white-space: normal; overflow-wrap: anywhere; }
      .txt :is(a) { color: #53bdeb; }
      .meta { display: flex; justify-content: flex-end; gap: 0.3rem; font-size: 0.68rem; color: rgba(233, 237, 239, 0.6); margin-top: 0.1rem; }
      .tick { font-weight: 700; letter-spacing: -0.12em; }
      .tick-READ { color: #53bdeb; }
      .tick-FAILED { color: #f87171; letter-spacing: 0; }
      .fail-msg { font-size: 0.75rem; color: #fca5a5; margin-top: 0.2rem; }
      .img { display: block; max-width: 100%; max-height: 300px; border-radius: 6px; margin-bottom: 0.2rem; }
      .media-load, .doc { background: rgba(0, 0, 0, 0.2); color: #e9edef; border: 0; border-radius: 7px; padding: 0.55rem 0.7rem; cursor: pointer; font-size: 0.85rem; margin-bottom: 0.2rem; }
      .doc { display: flex; align-items: center; gap: 0.5rem; text-align: left; min-width: 220px; }
      .doc .pi { font-size: 1.4rem; color: #f87171; }
      .doc span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .doc small { color: #53bdeb; }
      audio { max-width: 260px; height: 36px; }
      .c-foot { background: #111c24; border-top: 1px solid #1f2c34; padding: 0.5rem 0.6rem; display: flex; flex-direction: column; gap: 0.4rem; }
      .c-foot.ro { flex-direction: row; gap: 0.4rem; align-items: center; color: #8696a0; font-size: 0.85rem; padding: 0.8rem; }
      .composer { display: flex; align-items: flex-end; gap: 0.35rem; }
      textarea { flex: 1; resize: none; background: #2a3942; color: #e9edef; border: 0; border-radius: 10px; padding: 0.6rem 0.75rem; font: inherit; font-size: 0.92rem; max-height: 140px; line-height: 1.35; }
      textarea:focus { outline: 2px solid rgba(37, 211, 102, 0.5); }
      .send { width: 42px; height: 42px; border-radius: 50%; border: 0; background: #25d366; color: #0b141a; cursor: pointer; display: grid; place-items: center; flex: 0 0 auto; }
      .send:disabled { opacity: 0.45; cursor: default; }
      .emojis { display: grid; grid-template-columns: repeat(auto-fill, minmax(36px, 1fr)); gap: 0.15rem; max-height: 150px; overflow-y: auto; background: #1f2c34; border-radius: 10px; padding: 0.35rem; }
      .emojis button { background: none; border: 0; font-size: 1.3rem; cursor: pointer; border-radius: 6px; height: 36px; }
      .emojis button:hover { background: #2a3942; }
      .file { display: flex; align-items: center; gap: 0.6rem; background: #1f2c34; border-radius: 10px; padding: 0.45rem 0.55rem; }
      .file img { width: 52px; height: 52px; object-fit: cover; border-radius: 6px; }
      .file .big { font-size: 2rem; color: #f87171; }
      .f-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .f-info strong { font-size: 0.85rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #e9edef; }
      .f-info small { font-size: 0.72rem; color: #8696a0; }
      @media (prefers-reduced-motion: reduce) { .pi-spin { animation: none; } }
    `,
  ],
})
export class WaChatComponent implements OnDestroy {
  private readonly api = inject(WaChatApiService);
  private readonly unread = inject(WaUnreadService);
  private readonly auth = inject(AuthService);

  readonly target = input.required<ChatTarget>();
  readonly showClose = input(false);
  readonly closed = output<void>();
  /** La conversación cambió (primer mensaje, estado, lectura): la bandeja refresca su lista. */
  readonly changed = output<Conversation>();

  @ViewChild('scroller') scroller?: ElementRef<HTMLDivElement>;
  @ViewChild('ta') ta?: ElementRef<HTMLTextAreaElement>;

  readonly canSend = this.auth.can('whatsapp', 'create');
  readonly canEdit = this.auth.can('whatsapp', 'edit');
  /** Corregir/desvincular un vínculo ya hecho: solo administración de WhatsApp. */
  readonly canCorrect = this.auth.can('whatsappadmin', 'edit');
  readonly linkOpen = signal(false);
  readonly notice = signal<string | null>(null);
  readonly emojis = EMOJIS;
  readonly accept = ACCEPT;

  readonly conv = signal<Conversation | null>(null);
  readonly messages = signal<ChatMessage[]>([]);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly loadingOlder = signal(false);
  readonly sending = signal(false);
  readonly error = signal<string | null>(null);
  readonly menuOpen = signal(false);
  readonly emojiOpen = signal(false);
  readonly file = signal<PendingFile | null>(null);
  readonly mediaUrls = signal<Record<string, string>>({});
  readonly mediaState = signal<Record<string, 'loading' | 'error'>>({});

  draft = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private loadSeq = 0;
  private atBottom = true;
  private polls = 0;

  readonly groups = computed<DayGroup[]>(() => {
    const out: DayGroup[] = [];
    for (const m of this.messages()) {
      const k = dayKey(m.createdAt);
      const last = out[out.length - 1];
      if (last?.key === k) last.items.push(m);
      else out.push({ key: k, label: dayLabel(m.createdAt), items: [m] });
    }
    return out;
  });

  constructor() {
    effect(() => {
      const t = this.target();
      untracked(() => this.open(t));
    });
  }

  ngOnDestroy(): void {
    this.stopPolling();
    for (const url of Object.values(this.mediaUrls())) URL.revokeObjectURL(url);
  }

  // ───────── Carga ─────────

  private open(t: ChatTarget): void {
    const seq = ++this.loadSeq;
    this.stopPolling();
    this.conv.set(null);
    this.messages.set([]);
    this.hasMore.set(false);
    this.error.set(null);
    this.menuOpen.set(false);
    this.loading.set(true);
    const req = 'conversationId' in t ? this.api.get(t.conversationId) : this.api.resolve(t.phone);
    req.subscribe({
      next: (r) => {
        if (seq !== this.loadSeq) return;
        const c = r.data;
        // Conversación aún sin mensajes: el nombre que trae quien la abre (p. ej. la card) es mejor que el número.
        if ('phone' in t && c && t.name && (!c.name || c.name === c.phoneDisplay)) {
          c.name = t.name;
          c.displayName = c.prefix ? `${c.prefix} | ${t.name}` : t.name;
        }
        this.conv.set(c ?? null);
        if (c?.id) this.loadLatest(seq);
        else this.loading.set(false);
        this.startPolling();
      },
      error: (e: HttpErrorResponse) => {
        if (seq !== this.loadSeq) return;
        this.loading.set(false);
        this.error.set(e.error?.error?.message ?? 'No se pudo abrir la conversación.');
      },
    });
  }

  private loadLatest(seq: number): void {
    const id = this.conv()?.id;
    if (!id) return;
    this.api.messages(id).subscribe({
      next: (r) => {
        if (seq !== this.loadSeq) return;
        this.messages.set(r.data ?? []);
        this.hasMore.set(!!r.meta?.['hasMore']);
        this.loading.set(false);
        this.scrollToBottom();
        this.autoLoadImages(r.data ?? []);
        this.markReadIfNeeded();
      },
      error: (e: HttpErrorResponse) => {
        if (seq !== this.loadSeq) return;
        this.loading.set(false);
        this.error.set(e.error?.error?.message ?? 'No se pudieron cargar los mensajes.');
      },
    });
  }

  loadOlder(): void {
    const id = this.conv()?.id;
    const first = this.messages()[0];
    if (!id || !first) return;
    const el = this.scroller?.nativeElement;
    const prevHeight = el?.scrollHeight ?? 0;
    this.loadingOlder.set(true);
    this.api.messages(id, first.createdAt).subscribe({
      next: (r) => {
        this.loadingOlder.set(false);
        this.messages.set([...(r.data ?? []), ...this.messages()]);
        this.hasMore.set(!!r.meta?.['hasMore']);
        this.autoLoadImages(r.data ?? []);
        // Mantiene la posición de lectura al anteponer mensajes.
        queueMicrotask(() => setTimeout(() => el && (el.scrollTop = el.scrollHeight - prevHeight)));
      },
      error: () => this.loadingOlder.set(false),
    });
  }

  // ───────── Refresco periódico ─────────

  private startPolling(): void {
    this.stopPolling();
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private poll(): void {
    if (document.hidden) return;
    const c = this.conv();
    if (!c) return;
    const seq = this.loadSeq;
    this.polls++;
    if (!c.id) {
      // Aún sin conversación: aparece cuando el huésped escribe primero.
      this.api.resolve(c.phone).subscribe({
        next: (r) => {
          if (seq !== this.loadSeq || !r.data?.id) return;
          this.conv.set(r.data);
          this.loadLatest(seq);
          this.changed.emit(r.data);
        },
        error: () => undefined,
      });
      return;
    }
    // Ventana amplia: los cambios de estado (entregado/leído) también llegan; se fusiona por id.
    const since = new Date(Date.now() - 120_000).toISOString();
    this.api.messagesSince(c.id, since).subscribe({
      next: (r) => {
        if (seq !== this.loadSeq) return;
        const incoming = r.data ?? [];
        if (incoming.length) this.merge(incoming);
        if (incoming.some((m) => m.direction === 'IN' && !m.readInternallyAt)) this.markReadIfNeeded(true);
      },
      error: () => undefined,
    });
    // La cabecera (estadía actual, estado) se refresca cada ~30 s.
    if (this.polls % 6 === 0) {
      this.api.get(c.id).subscribe({ next: (r) => seq === this.loadSeq && r.data && this.conv.set(r.data), error: () => undefined });
    }
  }

  private merge(incoming: ChatMessage[]): void {
    const map = new Map(this.messages().map((m) => [m.id, m]));
    let added = false;
    for (const m of incoming) {
      if (!map.has(m.id)) added = true;
      map.set(m.id, m);
    }
    const list = [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.messages.set(list);
    if (added) {
      this.autoLoadImages(incoming);
      if (this.atBottom) this.scrollToBottom();
    }
  }

  private markReadIfNeeded(force = false): void {
    const c = this.conv();
    if (!c?.id || (!force && !c.unreadCount)) return;
    this.api.markRead(c.id).subscribe({
      next: () => {
        const cur = this.conv();
        if (cur) {
          const updated = { ...cur, unreadCount: 0 };
          this.conv.set(updated);
          this.changed.emit(updated);
        }
        this.unread.refresh();
      },
      error: () => undefined,
    });
  }

  // ───────── Acciones ─────────

  setStatus(status: ConversationStatus): void {
    const id = this.conv()?.id;
    this.menuOpen.set(false);
    if (!id) return;
    this.api.setStatus(id, status).subscribe({
      next: (r) => {
        if (r.data) {
          this.conv.set(r.data);
          this.changed.emit(r.data);
        }
      },
      error: (e: HttpErrorResponse) => this.error.set(e.error?.error?.message ?? 'No se pudo cambiar el estado.'),
    });
  }

  openLink(): void {
    this.menuOpen.set(false);
    this.linkOpen.set(true);
  }

  /** Vínculo guardado. Si WhatsApp confirmó que era el mismo número, la conversación se unificó con otra. */
  onLinked(r: { conversation: Conversation; unified: boolean }): void {
    this.linkOpen.set(false);
    const before = this.conv()?.id;
    this.notice.set(r.unified ? 'Vinculado y unificado con la conversación del número registrado del huésped.' : 'Conversación vinculada con el huésped.');
    setTimeout(() => this.notice.set(null), 6000);
    if (r.conversation.id && r.conversation.id !== before) {
      this.open({ conversationId: r.conversation.id });
    } else {
      this.conv.set(r.conversation);
    }
    this.changed.emit(r.conversation);
    this.unread.refresh();
  }

  unlink(): void {
    const c = this.conv();
    this.menuOpen.set(false);
    if (!c?.id || !c.link) return;
    if (!confirm(`¿Desvincular esta conversación de ${c.link.guestName ?? 'el huésped'}? Quedará registrado en la bitácora.`)) return;
    this.api.unlink(c.id).subscribe({
      next: (r) => {
        if (!r.data) return;
        this.conv.set(r.data);
        this.changed.emit(r.data);
        this.unread.refresh();
      },
      error: (e: HttpErrorResponse) => this.error.set(e.error?.error?.message ?? 'No se pudo desvincular.'),
    });
  }

  onKey(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      this.send();
    }
  }

  autoGrow(): void {
    const el = this.ta?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  addEmoji(e: string): void {
    const el = this.ta?.nativeElement;
    if (!el) {
      this.draft += e;
      return;
    }
    const start = el.selectionStart ?? this.draft.length;
    const end = el.selectionEnd ?? start;
    this.draft = this.draft.slice(0, start) + e + this.draft.slice(end);
    queueMicrotask(() => {
      el.focus();
      el.setSelectionRange(start + e.length, start + e.length);
    });
  }

  async onPick(ev: Event): Promise<void> {
    const inputEl = ev.target as HTMLInputElement;
    const f = inputEl.files?.[0];
    inputEl.value = '';
    if (!f) return;
    if (!ACCEPT.split(',').includes(f.type)) {
      this.error.set('Solo se pueden adjuntar imágenes (JPG, PNG, WEBP) o PDF.');
      return;
    }
    try {
      const pf = await readFile(f);
      if (pf.size > MAX_FILE) {
        this.error.set('El archivo supera el máximo de 5 MB.');
        return;
      }
      this.error.set(null);
      this.file.set(pf);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'No se pudo leer el archivo.');
    }
  }

  send(): void {
    const c = this.conv();
    const text = this.draft.trim();
    const f = this.file();
    if (!c || this.sending() || (!text && !f)) return;
    const t = this.target();
    const body: SendChatInput = c.id
      ? { conversationId: c.id }
      : { phone: c.phone, name: c.name || undefined, guestId: ('guestId' in t ? t.guestId : null) ?? c.guestId ?? undefined };
    if (text) body.body = text;
    if (f) body.attachment = { name: f.name, mime: f.mime, data: f.data };
    this.sending.set(true);
    this.error.set(null);
    this.api.send(body).subscribe({
      next: (r) => {
        this.sending.set(false);
        const msg = r.data?.message;
        if (msg) this.merge([msg]);
        this.scrollToBottom();
        if (msg?.status === 'FAILED') {
          // No se borra lo escrito: se puede corregir/reintentar.
          this.error.set(`No se envió: ${msg.lastError ?? 'error del proveedor'}`);
          return;
        }
        this.draft = '';
        this.file.set(null);
        this.emojiOpen.set(false);
        queueMicrotask(() => this.autoGrow());
        if (!c.id && r.data?.conversationId) {
          // Primer mensaje: la conversación ya existe.
          this.api.get(r.data.conversationId).subscribe({
            next: (g) => {
              if (g.data) {
                this.conv.set(g.data);
                this.changed.emit(g.data);
              }
            },
            error: () => undefined,
          });
        } else if (c.id) {
          this.changed.emit(c);
        }
      },
      error: (e: HttpErrorResponse) => {
        this.sending.set(false);
        this.error.set(
          e.status === 413 ? 'El archivo es demasiado grande para enviarlo.' : (e.error?.error?.message ?? 'No se pudo enviar el mensaje.'),
        );
      },
    });
  }

  // ───────── Archivos ─────────

  private autoLoadImages(list: ChatMessage[]): void {
    for (const m of list) if (m.type === 'IMAGE' && !this.mediaUrls()[m.id]) this.loadMedia(m);
  }

  loadMedia(m: ChatMessage, then?: (url: string) => void): void {
    const existing = this.mediaUrls()[m.id];
    if (existing) {
      then?.(existing);
      return;
    }
    if (this.mediaState()[m.id] === 'loading') return;
    this.mediaState.update((s) => ({ ...s, [m.id]: 'loading' }));
    this.api.media(m.id).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        this.mediaUrls.update((u) => ({ ...u, [m.id]: url }));
        this.mediaState.update((s) => {
          const { [m.id]: _drop, ...rest } = s;
          return rest;
        });
        then?.(url);
      },
      error: () => this.mediaState.update((s) => ({ ...s, [m.id]: 'error' })),
    });
  }

  openDoc(m: ChatMessage): void {
    this.loadMedia(m, (url) => window.open(url, '_blank', 'noopener'));
  }

  // ───────── Presentación ─────────

  html(text: string): string {
    return waToHtml(text, true);
  }

  statusLabel(s: ConversationStatus): string {
    return STATUS_LABEL[s] ?? s;
  }

  senderLabel(m: ChatMessage): string {
    if (m.origin === 'AUTO') return `Automático${m.eventKey && EVENT_LABEL[m.eventKey] ? ` · ${EVENT_LABEL[m.eventKey]}` : ''}`;
    if (m.origin === 'PHONE') return 'Desde el teléfono';
    if (m.origin === 'TEST') return 'Prueba';
    return m.sentByName ?? 'PMS';
  }

  tick(m: ChatMessage): string {
    switch (m.status) {
      case 'PENDING':
      case 'PROCESSING':
        return '🕓';
      case 'SIMULATED':
        return 'simulado';
      case 'SENT':
        return '✓';
      case 'DELIVERED':
      case 'READ':
        return '✓✓';
      case 'FAILED':
        return '⚠ no enviado';
      case 'CANCELLED':
        return 'cancelado';
      default:
        return '';
    }
  }

  statusTitle(m: ChatMessage): string {
    const map: Record<string, string> = {
      PENDING: 'Pendiente de envío',
      PROCESSING: 'Enviando',
      SIMULATED: 'Simulado (proveedor Mock): no salió a WhatsApp',
      SENT: 'Enviado',
      DELIVERED: 'Entregado en el teléfono del destinatario',
      READ: 'Leído por el destinatario en WhatsApp',
      FAILED: m.lastError ?? 'No se pudo enviar',
      CANCELLED: m.lastError ?? 'Cancelado',
    };
    return map[m.status] ?? m.status;
  }

  sizeText(bytes: number): string {
    return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  onScroll(): void {
    const el = this.scroller?.nativeElement;
    if (el) this.atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  private scrollToBottom(): void {
    setTimeout(() => {
      const el = this.scroller?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
      this.atBottom = true;
    });
  }
}
