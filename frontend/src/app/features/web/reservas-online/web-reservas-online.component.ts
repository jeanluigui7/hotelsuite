import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import type { BookingConfig, BookingType, FieldRule } from '../site-model';
import type { PmsRate } from '../services/web-site-api.service';
import { WebSiteApiService, type BookingContext } from '../services/web-site-api.service';
import { MediaPickerService } from '../diseno/media-picker.component';
import { WebPreviewComponent } from '../diseno/preview.component';
import { PublicationBarComponent } from '../diseno/publication-bar.component';
import { WebDesignStore } from '../diseno/web-design.store';

type Tab = 'general' | 'reservable' | 'datos' | 'avisos';
const TABS: Tab[] = ['general', 'reservable', 'datos', 'avisos'];
const CURRENCY: Record<string, string> = { PEN: 'S/', USD: 'US$', EUR: '€' };
const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Tentativa', CONFIRMED: 'Confirmada', CANCELLED: 'Cancelada', FULFILLED: 'Atendida', EXPIRED: 'Vencida', NO_SHOW: 'No show', IN_STAY: 'En estadía',
};
const FIELD_OPTS: { value: FieldRule; label: string }[] = [
  { value: 'HIDDEN', label: 'No pedir' }, { value: 'OPTIONAL', label: 'Opcional' }, { value: 'REQUIRED', label: 'Obligatorio' },
];

/** Same rule as the backend (isPernoctaRate): flag, or legacy labels. */
const isNight = (r: Pick<PmsRate, 'pernocta' | 'label'>): boolean => !!r.pernocta || /hotelero|pernocta|pernoctaci/i.test(r.label);

/**
 * WEB Y RESERVAS ONLINE › Configuración de reservas online (FASE 04). The rules are saved in the SAME
 * draft as Diseño y contenido and Catálogo web (one «Publicar»). A web request always enters the
 * existing Reservas module as a tentative reservation (origin Web); reception confirms it. Commercial
 * rules (advance, conditions, hours) are read from Políticas de reservas, never duplicated here.
 */
@Component({
  selector: 'app-web-reservas-online',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, ToggleSwitchModule, PublicationBarComponent, WebPreviewComponent],
  providers: [WebDesignStore, MediaPickerService],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Configuración de reservas online</h1>
          <p class="muted">Define qué pueden reservar los clientes desde la web y con qué reglas. Cada solicitud entra al módulo <a class="lnk" routerLink="/operations/reservas">Reservas</a> como <b>tentativa</b> (origen Web, sin habitación asignada) y recepción la confirma al registrar el adelanto. No hay pagos en línea.</p>
        </div>
      </header>

      @if (store.state() && b(); as bk) {
        <app-publication-bar previewLabel="Vista previa" (preview)="preview.set($event)" />

        <div class="status panel">
          <div>
            <span class="lbl">En la web publicada</span>
            @if (ctx(); as c) {
              @if (c.published.effectiveMode === 'REQUEST') {
                <p><span class="pill ok">Solicitudes de reserva activas</span> {{ c.published.categories }} categoría(s) reservable(s).</p>
              } @else if (c.published.enabled) {
                <p><span class="pill">Consulta por WhatsApp</span> La web envía un mensaje de WhatsApp en lugar del formulario.</p>
              } @else {
                <p><span class="pill">Desactivadas</span> La web consulta la disponibilidad por WhatsApp, como hasta ahora.</p>
              }
            } @else { <p class="muted">Cargando…</p> }
          </div>
          <div>
            <span class="lbl">En el borrador</span>
            <p>
              @if (!bk.enabled) { <span class="pill">Desactivadas</span> }
              @else if (bk.mode === 'WHATSAPP') { <span class="pill">Consulta por WhatsApp</span> }
              @else if (bookableCount()) { <span class="pill ok">Solicitudes de reserva</span> {{ bookableCount() }} categoría(s) reservable(s). }
              @else { <span class="pill warn">Sin categorías reservables</span> La web seguirá consultando por WhatsApp. }
            </p>
          </div>
          @if (ctx(); as c) {
            <div>
              <span class="lbl">Solicitudes web por atender</span>
              <p><a class="lnk" routerLink="/operations/reservas" [queryParams]="{ origen: 'WEB' }">{{ c.pendingRequests }} tentativa(s) en Reservas</a></p>
            </div>
          }
        </div>

        <div class="tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'general'" [class.on]="tab() === 'general'" (click)="setTab('general')"><i class="pi pi-sliders-h"></i> General</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'reservable'" [class.on]="tab() === 'reservable'" (click)="setTab('reservable')"><i class="pi pi-th-large"></i> Qué se puede reservar <span class="cnt">{{ bookableCount() }}</span></button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'datos'" [class.on]="tab() === 'datos'" (click)="setTab('datos')"><i class="pi pi-id-card"></i> Datos y condiciones</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'avisos'" [class.on]="tab() === 'avisos'" (click)="setTab('avisos')"><i class="pi pi-shield"></i> Avisos y seguridad</button>
        </div>

        <fieldset class="stack" [disabled]="!store.canEdit">
          @switch (tab()) {
            @case ('general') {
              <div class="panel stack">
                <div class="row-sw">
                  <div><strong>Activar reservas desde la web</strong><small>{{ bk.enabled ? 'Encendido: la web aplica las reglas de abajo.' : 'Apagado: la web funciona como hasta ahora (consulta por WhatsApp).' }}</small></div>
                  <p-toggleswitch [ngModel]="bk.enabled" (ngModelChange)="set('enabled', $event)" [disabled]="!store.canEdit" ariaLabel="Activar reservas desde la web" />
                </div>
                <div class="field">
                  <span class="lbl">Cómo reserva el cliente</span>
                  <div class="seg" role="radiogroup" aria-label="Modo de reserva">
                    <button type="button" role="radio" [attr.aria-checked]="bk.mode === 'WHATSAPP'" [class.on]="bk.mode === 'WHATSAPP'" [disabled]="!store.canEdit || !bk.enabled" (click)="set('mode', 'WHATSAPP')"><i class="pi pi-whatsapp"></i> Solo consulta por WhatsApp</button>
                    <button type="button" role="radio" [attr.aria-checked]="bk.mode === 'REQUEST'" [class.on]="bk.mode === 'REQUEST'" [disabled]="!store.canEdit || !bk.enabled" (click)="set('mode', 'REQUEST')"><i class="pi pi-calendar-plus"></i> Solicitud de reserva</button>
                  </div>
                  <small>
                    @if (bk.mode === 'REQUEST') { El cliente elige fechas y categoría, ve la disponibilidad real y el precio estimado, y envía sus datos. Recibe un código (por ejemplo R-0012). }
                    @else { El botón de reserva abre WhatsApp con un mensaje armado, igual que hoy. }
                  </small>
                </div>
                @if (bk.enabled && bk.mode === 'REQUEST' && !bookableCount()) {
                  <p class="note"><i class="pi pi-exclamation-triangle"></i><span>No hay categorías reservables: elige al menos una en «Qué se puede reservar». Mientras tanto la web seguirá consultando por WhatsApp.</span></p>
                }
                <p class="note info"><i class="pi pi-info-circle"></i><span>Una solicitud web <b>no garantiza la habitación</b>: queda como tentativa hasta que recepción la confirme. El cliente lo ve claramente antes de enviarla y en la pantalla final.</span></p>
              </div>

              <div class="panel stack">
                <h3><i class="pi pi-comment"></i> Mensajes al cliente</h3>
                <div class="field">
                  <label for="sm">Mensaje al enviar la solicitud</label>
                  <textarea id="sm" class="ta" rows="3" maxlength="600" [placeholder]="defaultSuccess" [ngModel]="bk.successMessage" (ngModelChange)="set('successMessage', $event)"></textarea>
                  <small>Vacío = se usa el texto sugerido. Se muestra junto al código de la reserva.</small>
                </div>
                <div class="field">
                  <label for="rt">Tiempo de respuesta que se le indica</label>
                  <input id="rt" class="inp" maxlength="120" placeholder="Ej.: Te confirmamos en menos de 2 horas (de 8:00 a 22:00)." [ngModel]="bk.responseTime" (ngModelChange)="set('responseTime', $event)" />
                </div>
              </div>
            }

            @case ('reservable') {
              <div class="panel stack">
                <h3><i class="pi pi-clock"></i> Modalidades y plazos</h3>
                <div class="grid2">
                  <div class="row-sw"><div><strong>Por noches (pernocte)</strong><small>Llegada a las {{ ctx()?.politicas?.checkinTime ?? '—' }} y salida a las {{ ctx()?.politicas?.checkoutTime ?? '—' }} (Políticas de reservas).</small></div>
                    <p-toggleswitch [ngModel]="bk.allowNights" (ngModelChange)="set('allowNights', $event)" [disabled]="!store.canEdit" ariaLabel="Permitir por noches" /></div>
                  <div class="row-sw"><div><strong>Por horas</strong><small>El cliente elige la hora de llegada; la salida sale de la duración de la tarifa.</small></div>
                    <p-toggleswitch [ngModel]="bk.allowHours" (ngModelChange)="set('allowHours', $event)" [disabled]="!store.canEdit" ariaLabel="Permitir por horas" /></div>
                </div>
                @if (!bk.allowNights && !bk.allowHours) { <p class="note"><i class="pi pi-exclamation-triangle"></i><span>Permite al menos una modalidad.</span></p> }
                <div class="grid3">
                  <div class="field"><label for="mah">Anticipación mínima (horas)</label><input id="mah" class="inp" type="number" min="0" max="720" [ngModel]="bk.minAdvanceHours" (ngModelChange)="setNum('minAdvanceHours', $event, 0, 720)" /><small>0 = puede llegar ahora mismo.</small></div>
                  <div class="field"><label for="mad">Anticipación máxima (días)</label><input id="mad" class="inp" type="number" min="1" max="730" [ngModel]="bk.maxAdvanceDays" (ngModelChange)="setNum('maxAdvanceDays', $event, 1, 730)" /></div>
                  <div class="field"><label for="mnn">Noches mínimas</label><input id="mnn" class="inp" type="number" min="1" max="60" [ngModel]="bk.minNights" (ngModelChange)="setNum('minNights', $event, 1, 60)" /></div>
                  <div class="field"><label for="mxn">Noches máximas</label><input id="mxn" class="inp" type="number" min="1" max="60" [ngModel]="bk.maxNights" (ngModelChange)="setNum('maxNights', $event, 1, 60)" />@if (bk.minNights > bk.maxNights) { <small class="err">Debe ser mayor o igual a las mínimas.</small> }</div>
                  <div class="field"><label for="mxr">Habitaciones por solicitud</label><input id="mxr" class="inp" type="number" min="1" max="5" [ngModel]="bk.maxRooms" (ngModelChange)="setNum('maxRooms', $event, 1, 5)" /></div>
                </div>
              </div>

              <div class="panel stack">
                <h3><i class="pi pi-th-large"></i> Categorías y tarifas reservables</h3>
                <p class="sub">Solo se pueden reservar categorías que ya se venden en la web (publicadas en el <a class="lnk" routerLink="/web/catalogo">Catálogo web</a> y activas en el PMS), con las tarifas publicadas allí. Los precios se leen en vivo del PMS.</p>
                @if (!store.catalogSource()) {
                  <p class="muted"><i class="pi pi-spin pi-spinner"></i> Cargando categorías del PMS…</p>
                }
                @for (row of rows(); track row.id) {
                  <div class="cat" [class.dim]="!row.sold">
                    <div class="cat-h">
                      <label class="ck main">
                        <input type="checkbox" [checked]="row.enabled" [disabled]="!store.canEdit || !row.sold" (change)="toggleType(row.id, $any($event.target).checked)" />
                        <strong>{{ row.name }}</strong>
                      </label>
                      <span class="muted small">capacidad {{ row.capacity }}</span>
                      @if (!row.sold) { <span class="pill">{{ row.reason }}</span> }
                      @else if (row.enabled) { <span class="pill ok">Reservable</span> }
                    </div>
                    @if (row.sold) {
                      <div class="rates">
                        @for (r of row.rates; track r.id) {
                          <label class="ck" [class.off]="!r.modeOk">
                            <input type="checkbox" [checked]="row.enabled && r.on" [disabled]="!store.canEdit || !row.enabled || !r.modeOk" (change)="toggleRate(row.id, r.id, $any($event.target).checked)" />
                            <span class="rl">{{ r.label }}</span><span class="pill">{{ r.night ? 'Por noche' : 'Por horas' }}</span><b>{{ cur() }} {{ r.price | number: '1.2-2' }}</b>
                            @if (!r.modeOk) { <small>· modalidad no permitida</small> }
                          </label>
                        } @empty { <small class="muted">Sin tarifas publicadas en el Catálogo web.</small> }
                      </div>
                    }
                  </div>
                } @empty {
                  @if (store.catalogSource()) { <p class="muted">No hay categorías en el PMS.</p> }
                }
              </div>
            }

            @case ('datos') {
              <div class="panel stack">
                <h3><i class="pi pi-id-card"></i> Datos que se piden al cliente</h3>
                <p class="hint"><i class="pi pi-info-circle"></i><span>Nombre y celular son siempre obligatorios (recepción los necesita para confirmar). Los datos escritos en la web no se registran como clientes del PMS hasta que recepción revisa la reserva.</span></p>
                <div class="grid2">
                  <div class="field"><span class="lbl">Documento de identidad</span>
                    <div class="seg" role="radiogroup" aria-label="Documento">
                      @for (o of fieldOpts; track o.value) { <button type="button" role="radio" [attr.aria-checked]="bk.documentField === o.value" [class.on]="bk.documentField === o.value" (click)="set('documentField', o.value)">{{ o.label }}</button> }
                    </div>
                  </div>
                  <div class="field"><span class="lbl">Correo electrónico</span>
                    <div class="seg" role="radiogroup" aria-label="Correo">
                      @for (o of fieldOpts; track o.value) { <button type="button" role="radio" [attr.aria-checked]="bk.emailField === o.value" [class.on]="bk.emailField === o.value" (click)="set('emailField', o.value)">{{ o.label }}</button> }
                    </div>
                  </div>
                </div>
                <div class="row-sw"><div><strong>Permitir solicitar cochera</strong><small>Queda como «solicitada» en la reserva; recepción la confirma.</small></div>
                  <p-toggleswitch [ngModel]="bk.allowParking" (ngModelChange)="set('allowParking', $event)" [disabled]="!store.canEdit" ariaLabel="Permitir cochera" /></div>
              </div>

              <div class="panel stack">
                <h3><i class="pi pi-file"></i> Condiciones</h3>
                <div class="row-sw"><div><strong>Exigir que acepte las condiciones</strong><small>La aceptación queda registrada en la reserva con la fecha.</small></div>
                  <p-toggleswitch [ngModel]="bk.requireTerms" (ngModelChange)="set('requireTerms', $event)" [disabled]="!store.canEdit" ariaLabel="Exigir condiciones" /></div>
                @if (ctx(); as c) {
                  <p class="hint"><i class="pi pi-link"></i><span>Los textos se leen de <a routerLink="/settings/reservas">Políticas de reservas</a> (no se copian aquí). Adelanto para confirmar: <b>{{ c.politicas.advancePct }}%</b> (se sugiere {{ c.politicas.optimalPct }}%).</span></p>
                  @for (t of c.politicas.terms; track t.title) {
                    <div class="term"><strong>{{ t.title }}</strong><p>{{ t.text }}</p></div>
                  } @empty {
                    <p class="note"><i class="pi pi-exclamation-triangle"></i><span>Políticas de reservas no tiene textos de condiciones. El cliente solo verá el aviso de que la solicitud no garantiza la habitación hasta que recepción la confirme.</span></p>
                  }
                }
              </div>
            }

            @case ('avisos') {
              <div class="panel stack">
                <h3><i class="pi pi-bell"></i> Aviso a recepción</h3>
                @if (ctx(); as c) {
                  <div class="row-info"><i class="pi pi-calendar"></i><div><strong>Contador en Reservas</strong><small>Cada solicitud aparece en Reservas con origen «Web» y suma al contador de solicitudes por atender ({{ c.pendingRequests }} ahora).</small></div></div>
                  <div class="row-info"><i class="pi pi-whatsapp"></i><div><strong>WhatsApp al administrador</strong>
                    <small>
                      @if (c.whatsapp.enabled && c.whatsapp.recipients) { <span class="pill ok">Activo</span> Se avisa a {{ c.whatsapp.recipients }} número(s). }
                      @else if (c.whatsapp.enabled) { <span class="pill warn">Sin destinatarios</span> Agrega números en WhatsApp › Mensajes. }
                      @else { <span class="pill">Apagado</span> Actívalo en WhatsApp › Mensajes › Notificaciones internas › «Solicitud de reserva web». }
                    </small></div>
                    <a class="btn-lite" routerLink="/whatsapp/mensajes">Configurar</a>
                  </div>
                  <div class="row-info"><i class="pi pi-send"></i><div><strong>Mensaje automático al cliente</strong>
                    <small>
                      @if (c.whatsapp.autoSend && c.whatsapp.guestTentativeEnabled) { <span class="pill ok">Activo</span> Recibe el mensaje de «Reserva tentativa» del módulo WhatsApp. }
                      @else { <span class="pill">Apagado</span> Solo se envía si «Reserva tentativa» está activo en WhatsApp › Mensajes. }
                    </small></div>
                  </div>
                }
              </div>

              <div class="panel stack">
                <h3><i class="pi pi-shield"></i> Seguridad</h3>
                <div class="grid2">
                  <div class="field"><label for="ppd">Solicitudes por celular al día</label><input id="ppd" class="inp" type="number" min="1" max="20" [ngModel]="bk.perPhonePerDay" (ngModelChange)="setNum('perPhonePerDay', $event, 1, 20)" /></div>
                  <div class="field"><label for="pih">Solicitudes por conexión por hora</label><input id="pih" class="inp" type="number" min="1" max="50" [ngModel]="bk.perIpPerHour" (ngModelChange)="setNum('perIpPerHour', $event, 1, 50)" /></div>
                </div>
                <p class="hint"><i class="pi pi-check-circle"></i><span>Además: campo invisible contra bots, tiempo mínimo para llenar el formulario y un tope fijo por conexión en el servidor.</span></p>
                @if (ctx(); as c) {
                  @if (c.politicas.tentativesBlock) {
                    <p class="note"><i class="pi pi-exclamation-triangle"></i><span>En Políticas de reservas las tentativas <b>bloquean disponibilidad</b>: las solicitudes web también bloquearán habitaciones hasta que recepción las atienda.</span></p>
                  } @else {
                    <p class="hint"><i class="pi pi-lock-open"></i><span>Las tentativas no bloquean disponibilidad (Políticas de reservas): una solicitud falsa o repetida no puede trabar habitaciones.</span></p>
                  }
                }
              </div>

              <div class="panel stack">
                <h3><i class="pi pi-list"></i> Últimas solicitudes web</h3>
                @if (ctx(); as c) {
                  <div class="list-wrap">
                    <table class="reqs">
                      <thead><tr><th>Código</th><th>Cliente</th><th>Categoría</th><th>Llegada</th><th>Total</th><th>Estado</th><th>Recibida</th></tr></thead>
                      <tbody>
                        @for (r of c.latestRequests; track r.id) {
                          <tr>
                            <td><strong>{{ r.code || '—' }}</strong></td><td>{{ r.contactName || '—' }}</td><td>{{ r.roomTypes.join(', ') || '—' }}</td>
                            <td>{{ r.entradaAt | date: 'dd/MM/yy HH:mm' }}</td><td>{{ r.total === null ? '—' : cur() + ' ' + (r.total | number: '1.2-2') }}</td>
                            <td><span class="pill" [class.warn]="r.status === 'PENDING'" [class.ok]="r.status === 'CONFIRMED'">{{ statusLabel(r.status) }}</span></td>
                            <td>{{ r.createdAt | date: 'dd/MM/yy HH:mm' }}</td>
                          </tr>
                        } @empty { <tr><td colspan="7" class="empty">Aún no hay solicitudes desde la web.</td></tr> }
                      </tbody>
                    </table>
                  </div>
                }
              </div>
            }
          }
        </fieldset>
      } @else {
        <p class="muted">@if (store.loading()) { <i class="pi pi-spin pi-spinner"></i> Cargando… } @else { No se pudo cargar la configuración web. }</p>
      }
    </section>

    @if (preview(); as dev) { <app-web-preview [initialDevice]="dev" anchor="disponibilidad" (closed)="preview.set(null)" /> }
  `,
  styles: [`
    .status { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; margin-top: 1rem; }
    .status p { margin: 0.3rem 0 0; font-size: 0.86rem; display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin: 1rem 0 1.1rem; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: -2px; }
    .cnt { font-size: 0.68rem; background: rgba(148,163,184,0.2); border-radius: 999px; padding: 0 0.45rem; }
    .cat { border: 1px solid var(--p-content-border-color, #2b2b30); border-radius: 10px; padding: 0.7rem 0.85rem; }
    .cat.dim { opacity: 0.7; }
    .cat-h { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
    .rates { display: flex; flex-direction: column; gap: 0.35rem; margin: 0.55rem 0 0 1.6rem; }
    .ck { display: flex; align-items: center; gap: 0.45rem; font-size: 0.88rem; cursor: pointer; }
    .ck.main { font-size: 0.92rem; }
    .ck.off { opacity: 0.55; cursor: default; }
    .ck .rl { flex: 1; }
    .small { font-size: 0.78rem; }
    .err { color: #ef4444 !important; }
    .term { border-left: 3px solid var(--p-content-border-color, #3f3f46); padding: 0.1rem 0 0.1rem 0.7rem; }
    .term strong { font-size: 0.82rem; }
    .term p { margin: 0.2rem 0 0; font-size: 0.82rem; white-space: pre-line; color: var(--p-text-muted-color, #a1a1aa); }
    .row-info { display: flex; gap: 0.7rem; align-items: flex-start; }
    .row-info > .pi { margin-top: 0.2rem; color: var(--p-primary-color, #10b981); }
    .row-info > div { flex: 1; display: flex; flex-direction: column; gap: 0.15rem; }
    .row-info strong { font-size: 0.88rem; }
    .row-info small { font-size: 0.78rem; color: var(--p-text-muted-color, #a1a1aa); display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap; }
    .row-info .btn-lite { text-decoration: none; }
    .list-wrap { overflow-x: auto; }
    table.reqs { width: 100%; border-collapse: collapse; font-size: 0.85rem; font-variant-numeric: tabular-nums; }
    table.reqs th { text-align: left; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--p-text-muted-color, #a1a1aa); padding: 0.45rem; border-bottom: 1px solid var(--p-content-border-color, #3f3f46); white-space: nowrap; }
    table.reqs td { padding: 0.45rem; border-bottom: 1px solid var(--p-content-border-color, #2b2b30); white-space: nowrap; }
    .empty { text-align: center; color: var(--p-text-muted-color, #a1a1aa); padding: 1.2rem; white-space: normal; }
  `],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss', '../diseno/diseno.styles.scss'],
})
export class WebReservasOnlineComponent implements OnInit {
  readonly store = inject(WebDesignStore);
  private readonly api = inject(WebSiteApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly tab = signal<Tab>('general');
  readonly preview = signal<'desktop' | 'mobile' | null>(null);
  readonly ctx = signal<BookingContext | null>(null);
  readonly fieldOpts = FIELD_OPTS;
  readonly defaultSuccess = 'Recibimos tu solicitud. Te contactaremos por WhatsApp para confirmar la disponibilidad y coordinar el adelanto.';

  readonly b = computed<BookingConfig | null>(() => this.store.draft()?.booking ?? null);
  readonly cur = computed(() => CURRENCY[this.store.catalogSource()?.currency ?? 'PEN'] ?? '');

  /**
   * Every PMS category with what online booking may use: sold on the web (catalog published + active)
   * and the catalog-published rates. Same rule as the server (booking.view.ts).
   */
  readonly rows = computed(() => {
    const src = this.store.catalogSource();
    const cat = this.store.catalog();
    const bk = this.b();
    if (!src || !cat || !bk) return [];
    const byId = new Map(cat.types.map((t) => [t.roomTypeId, t]));
    const enabled = new Map(bk.types.map((t) => [t.roomTypeId, new Set(t.rateIds)]));
    const order = [...cat.types.map((t) => t.roomTypeId), ...src.types.map((t) => t.id).filter((id) => !byId.has(id))];
    return order.map((id) => src.types.find((t) => t.id === id)).filter((t) => !!t).map((t) => {
      const c = byId.get(t!.id);
      const active = t!.status === 'active';
      const sold = active && !!c?.published;
      const chosen = enabled.get(t!.id);
      const rates = t!.rates
        .filter((r) => r.status === 'active' && (c?.rateIds ?? []).includes(r.id) && r.price > 0)
        .map((r) => {
          const night = isNight(r);
          return { id: r.id, label: r.label, price: r.price, night, modeOk: night ? bk.allowNights : bk.allowHours, on: !!chosen?.has(r.id) };
        });
      return {
        id: t!.id, name: c?.name || t!.name, capacity: t!.capacity, sold, enabled: sold && !!chosen, rates,
        reason: !active ? 'Inactiva en el PMS' : 'No se vende en la web',
        bookable: sold && !!chosen && rates.some((r) => r.on && r.modeOk),
      };
    });
  });
  readonly bookableCount = computed(() => this.rows().filter((r) => r.bookable).length);

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t && TABS.includes(t)) this.tab.set(t);
    this.store.load();
    this.store.loadCatalogSource();
    this.api.bookingContext().subscribe({
      next: (r) => this.ctx.set(r.data),
      error: (e) => this.store.toastError(e, 'No se pudo cargar el estado de las reservas online.'),
    });
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(ev: BeforeUnloadEvent): void {
    if (this.store.dirty()) ev.preventDefault();
  }
  canLeave(): boolean {
    return !this.store.dirty() || window.confirm('Tienes cambios sin guardar en el borrador de la web. ¿Salir sin guardarlos?');
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  statusLabel(s: string): string {
    return STATUS_LABEL[s] ?? s;
  }

  set<K extends keyof BookingConfig>(field: K, value: BookingConfig[K]): void {
    this.store.updateBooking((b) => { b[field] = value; });
  }
  setNum(field: 'minAdvanceHours' | 'maxAdvanceDays' | 'minNights' | 'maxNights' | 'maxRooms' | 'perPhonePerDay' | 'perIpPerHour', raw: unknown, min: number, max: number): void {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return;
    this.set(field, Math.min(max, Math.max(min, n)));
  }

  /** Enabling a category selects all its catalog-published rates of an allowed modality. */
  toggleType(id: string, on: boolean): void {
    const row = this.rows().find((r) => r.id === id);
    this.store.updateBooking((b) => {
      b.types = b.types.filter((t) => t.roomTypeId !== id);
      if (on && row) b.types.push({ roomTypeId: id, rateIds: row.rates.filter((r) => r.modeOk).map((r) => r.id) } satisfies BookingType);
    });
  }
  toggleRate(typeId: string, rateId: string, on: boolean): void {
    this.store.updateBooking((b) => {
      const t = b.types.find((x) => x.roomTypeId === typeId);
      if (!t) return;
      t.rateIds = on ? [...new Set([...t.rateIds, rateId])] : t.rateIds.filter((x) => x !== rateId);
    });
  }
}
