import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MessageService } from 'primeng/api';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import QRCode from 'qrcode';
import { AuthService } from '../../../core/auth/auth.service';
import { DEFAULT_SEO, mediaUrl, type SeoConfig } from '../site-model';
import { WebApiService, type WebConfigData, type WebStatus } from '../services/web-api.service';
import { MediaPickerComponent, MediaPickerService, MediaSlotComponent } from '../diseno/media-picker.component';
import { PublicationBarComponent } from '../diseno/publication-bar.component';
import { WebDesignStore } from '../diseno/web-design.store';

type Tab = 'estado' | 'enlaces' | 'buscadores' | 'contacto';
const TABS: Tab[] = ['estado', 'enlaces', 'buscadores', 'contacto'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;
const STATUS_OPTS: { value: WebStatus; label: string; icon: string; desc: string }[] = [
  { value: 'ONLINE', label: 'En línea', icon: 'pi pi-globe', desc: 'La web se muestra normalmente.' },
  { value: 'MAINTENANCE', label: 'En mantenimiento', icon: 'pi pi-wrench', desc: 'Se muestra solo un aviso con tu mensaje y el botón de WhatsApp.' },
  { value: 'OFF', label: 'Desactivada', icon: 'pi pi-ban', desc: 'La página muestra «no disponible». Nada del hotel se ve.' },
];
const ACTIVITY_LABEL: Record<string, string> = { WEB_STATUS: 'Estado', WEB_LINKS: 'Enlaces', WEB_PRIVACY: 'Privacidad' };

interface StatusForm { status: WebStatus; maintenanceMessage: string; bookingPaused: boolean; bookingPausedMessage: string }

/**
 * WEB Y RESERVAS ONLINE › Configuración (FASE 07). Four tabs:
 * - Estado de la web / Enlaces y dominio / Contacto y privacidad: applied IMMEDIATELY (no publishing),
 *   stored per branch in the `web.config` setting with an activity log.
 * - Buscadores y redes: part of the web draft (seo), published with «Publicar» like the rest.
 */
@Component({
  selector: 'app-web-configuracion',
  standalone: true,
  imports: [FormsModule, RouterLink, ToggleSwitchModule, PublicationBarComponent, MediaPickerComponent, MediaSlotComponent],
  providers: [WebDesignStore, MediaPickerService],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Configuración de la web</h1>
          <p class="muted">Estado de la página pública, enlaces para compartir, cómo se ve en Google y redes, y la política de privacidad. Los cambios de <b>Estado</b>, <b>Enlaces</b> y <b>Privacidad</b> se aplican al instante; los de <b>Buscadores y redes</b> se publican con el resto de la web.</p>
        </div>
      </header>

      <div class="tabs" role="tablist">
        <button type="button" role="tab" [attr.aria-selected]="tab() === 'estado'" [class.on]="tab() === 'estado'" (click)="setTab('estado')"><i class="pi pi-power-off"></i> Estado de la web</button>
        <button type="button" role="tab" [attr.aria-selected]="tab() === 'enlaces'" [class.on]="tab() === 'enlaces'" (click)="setTab('enlaces')"><i class="pi pi-link"></i> Enlaces y dominio</button>
        <button type="button" role="tab" [attr.aria-selected]="tab() === 'buscadores'" [class.on]="tab() === 'buscadores'" (click)="setTab('buscadores')"><i class="pi pi-search"></i> Buscadores y redes</button>
        <button type="button" role="tab" [attr.aria-selected]="tab() === 'contacto'" [class.on]="tab() === 'contacto'" (click)="setTab('contacto')"><i class="pi pi-id-card"></i> Contacto y privacidad</button>
      </div>

      @if (loading()) {
        <div class="panel muted">Cargando configuración…</div>
      } @else {
      @if (data(); as d) {
        @if (!d.branch.active) {
          <p class="note"><i class="pi pi-exclamation-triangle"></i><span>La sucursal <b>{{ d.branch.name }}</b> está inactiva: la web pública no se muestra aunque esté «En línea».</span></p>
        }

        <!-- ── Estado ── -->
        @if (tab() === 'estado') {
          <fieldset class="stack" [disabled]="!canEdit || busy()">
            <div class="panel">
              <h3><i class="pi pi-power-off"></i> Estado de la web</h3>
              <p class="sub">Se aplica al instante, sin publicar. La vista previa del editor no se ve afectada.</p>
              <div class="opts" role="radiogroup" aria-label="Estado de la web">
                @for (o of STATUS_OPTS; track o.value) {
                  <button type="button" role="radio" [attr.aria-checked]="sf().status === o.value" [class]="'opt st-' + o.value" [class.on]="sf().status === o.value" (click)="patchStatus({ status: o.value })">
                    <i [class]="o.icon"></i>
                    <span><strong>{{ o.label }}</strong><small>{{ o.desc }}</small></span>
                  </button>
                }
              </div>
              @if (sf().status === 'MAINTENANCE') {
                <div class="field mt">
                  <label for="mm">Mensaje del aviso de mantenimiento</label>
                  <textarea id="mm" class="ta" rows="3" maxlength="400" placeholder="Estamos actualizando nuestra web. Escríbenos por WhatsApp para reservar." [ngModel]="sf().maintenanceMessage" (ngModelChange)="patchStatus({ maintenanceMessage: $event })"></textarea>
                  <small class="count">{{ sf().maintenanceMessage.length }}/400 · Vacío = mensaje estándar.</small>
                  @if (!hasWhatsapp()) { <small class="warn-t"><i class="pi pi-info-circle"></i> La sucursal no tiene WhatsApp registrado: el aviso no mostrará botón. Agrégalo en <a routerLink="/settings/hotel">Configuraciones › Hotel</a>.</small> }
                </div>
              }
            </div>

            <div class="panel">
              <div class="row-sw">
                <div><strong>Pausar solicitudes de reserva</strong><small>Oculta el formulario «Solicitar reserva» y la cotización; el botón de WhatsApp sigue visible.</small></div>
                <p-toggleswitch [ngModel]="sf().bookingPaused" (ngModelChange)="patchStatus({ bookingPaused: $event })" [disabled]="!canEdit" ariaLabel="Pausar solicitudes de reserva" />
              </div>
              @if (sf().bookingPaused) {
                <div class="field">
                  <label for="pm">Aviso para los visitantes</label>
                  <input id="pm" class="inp" maxlength="200" placeholder="Por ahora recibimos reservas solo por WhatsApp." [ngModel]="sf().bookingPausedMessage" (ngModelChange)="patchStatus({ bookingPausedMessage: $event })" />
                  <small class="count">{{ sf().bookingPausedMessage.length }}/200 · Vacío = mensaje estándar.</small>
                </div>
              }
            </div>

            <div class="save-row">
              @if (statusDirty()) { <span class="pill warn">Cambios sin guardar</span> }
              <button type="button" class="btn-lite" [disabled]="!statusDirty()" (click)="resetStatus()">Deshacer</button>
              <button type="button" class="btn-main" [disabled]="!canEdit || !statusDirty() || busy()" (click)="saveStatus()"><i class="pi pi-check"></i> Aplicar ahora</button>
            </div>
          </fieldset>

          <div class="panel mt">
            <h3><i class="pi pi-history"></i> Historial de cambios</h3>
            <p class="sub">Estado, enlaces y privacidad: quién cambió qué y cuándo.</p>
            @if (d.history.length) {
              <ul class="hist">
                @for (h of d.history; track h.id) {
                  <li><span class="pill soft">{{ ACTIVITY_LABEL[h.activity] || h.activity }}</span><span class="hd">{{ h.detail }}</span><small>{{ h.user }} · {{ fmt(h.at) }}</small></li>
                }
              </ul>
            } @else { <p class="muted small">Sin cambios registrados todavía.</p> }
          </div>
        }

        <!-- ── Enlaces ── -->
        @if (tab() === 'enlaces') {
          <fieldset class="stack" [disabled]="!canEdit || busy()">
            <div class="panel">
              <h3><i class="pi pi-share-alt"></i> Enlace corto para compartir</h3>
              <p class="sub">Un enlace fácil de recordar que, al compartirlo por WhatsApp o redes, muestra la imagen, el título y la descripción de <b>Buscadores y redes</b>. El enlace largo sigue funcionando.</p>
              <div class="field">
                <label for="sl">Nombre del enlace</label>
                <div class="slug">
                  <span class="pre">{{ host }}/w/</span>
                  <input id="sl" class="inp" maxlength="40" placeholder="rizzos" autocomplete="off" [ngModel]="slug()" (ngModelChange)="slug.set(cleanSlug($event))" />
                </div>
                @if (slugError(); as e) { <small class="err">{{ e }}</small> }
                @else { <small>Solo minúsculas, números y guiones (2 a 40). Vacío = sin enlace corto.</small> }
              </div>
            </div>

            <div class="panel">
              <h3><i class="pi pi-home"></i> Dirección principal</h3>
              <div class="row-sw">
                <div><strong>La dirección principal muestra la web</strong><small>Quien entre a <b>{{ host }}</b> sin sesión verá la web de esta sucursal. El personal con sesión sigue entrando al PMS.</small></div>
                <p-toggleswitch [ngModel]="rootHome()" (ngModelChange)="rootHome.set($event)" [disabled]="!canEdit || (!!d.rootHomeOwner && !rootHome())" ariaLabel="La dirección principal muestra la web" />
              </div>
              @if (d.rootHomeOwner && !d.config.rootHome) {
                <p class="note"><i class="pi pi-info-circle"></i><span>Ya la usa la sucursal <b>{{ d.rootHomeOwner.name }}</b>. Apágala allí primero.</span></p>
              }
              @if (rootHome()) {
                <p class="note"><i class="pi pi-exclamation-triangle"></i><span><b>Avisa al personal antes de activarla:</b> el inicio de sesión del PMS quedará en <b>{{ host }}/login</b>. Quien ya tiene sesión abierta no nota el cambio.</span></p>
              }
            </div>

            <div class="save-row">
              @if (linksDirty()) { <span class="pill warn">Cambios sin guardar</span> }
              <button type="button" class="btn-lite" [disabled]="!linksDirty()" (click)="resetLinks()">Deshacer</button>
              <button type="button" class="btn-main" [disabled]="!canEdit || !linksDirty() || !!slugError() || busy()" (click)="saveLinks()"><i class="pi pi-check"></i> Guardar enlaces</button>
            </div>
          </fieldset>

          <div class="panel mt">
            <h3><i class="pi pi-link"></i> Enlaces de la web</h3>
            <div class="links">
              @if (d.links.short) {
                <div class="lk"><span class="lbl">Enlace corto</span><code>{{ origin + d.links.short }}</code>
                  <span class="la"><button type="button" class="btn-lite" (click)="copy(origin + d.links.short)"><i class="pi pi-copy"></i> Copiar</button><a class="btn-lite" [href]="origin + d.links.short" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Abrir</a></span></div>
              }
              <div class="lk"><span class="lbl">Página principal</span><code>{{ origin + d.links.landing }}</code>
                <span class="la"><button type="button" class="btn-lite" (click)="copy(origin + d.links.landing)"><i class="pi pi-copy"></i> Copiar</button><a class="btn-lite" [href]="origin + d.links.landing" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Abrir</a></span></div>
            </div>
            <div class="qr">
              @if (qr(); as q) { <img [src]="q" width="180" height="180" alt="Código QR de la web" /> }
              <div class="stack">
                <strong>Código QR</strong>
                <small class="muted">Para recepción, tarjetas o afiches. Abre {{ d.links.short ? 'el enlace corto' : 'la página principal' }}.</small>
                <button type="button" class="btn-lite" [disabled]="!qr()" (click)="downloadQr()"><i class="pi pi-download"></i> Descargar PNG</button>
              </div>
            </div>
          </div>
        }

        <!-- ── Buscadores y redes ── -->
        @if (tab() === 'buscadores') {
          @if (store.state() && seo(); as s) {
            <app-publication-bar previewLabel="Ver web" (preview)="openWeb()" />
            <p class="hint"><i class="pi pi-info-circle"></i><span>Estos datos van en el <b>borrador</b> de la web: guárdalos y publícalos para que Google y las redes los usen. Las redes pueden tardar en actualizar una vista previa ya compartida.</span></p>
            <fieldset class="stack mt" [disabled]="!store.canEdit">
              <div class="panel stack">
                <div class="field">
                  <label for="st">Título para Google y redes</label>
                  <input id="st" class="inp" maxlength="70" [placeholder]="fallbackTitle()" [ngModel]="s.title" (ngModelChange)="setSeo('title', $event)" />
                  <small class="count" [class.warn-c]="s.title.length > 60">{{ s.title.length }}/70 · Vacío = nombre de la web. Ideal: hasta 60.</small>
                </div>
                <div class="field">
                  <label for="sd">Descripción</label>
                  <textarea id="sd" class="ta" rows="3" maxlength="170" [placeholder]="fallbackDesc() || 'Describe el hotel en una o dos frases.'" [ngModel]="s.description" (ngModelChange)="setSeo('description', $event)"></textarea>
                  <small class="count" [class.warn-c]="s.description.length > 155">{{ s.description.length }}/170 · Vacío = subtítulo de la portada. Ideal: hasta 155.</small>
                </div>
                <div class="field"><span class="lbl">Imagen para compartir</span>
                  <app-media-slot [assetId]="s.imageAssetId" label="imagen para compartir" folder="GENERAL" help="Ideal 1200 × 630 px. Vacío = imagen de la portada." [disabled]="!store.canEdit" (changed)="setSeo('imageAssetId', $event)" />
                  @if (imgWarn(); as w) { <small class="warn-t"><i class="pi pi-info-circle"></i> {{ w }}</small> }
                </div>
                <div class="row-sw">
                  <div><strong>Permitir que Google muestre la web</strong><small>Apagado: se pide a los buscadores no mostrarla. En mantenimiento o desactivada nunca se muestra.</small></div>
                  <p-toggleswitch [ngModel]="s.allowIndexing" (ngModelChange)="setSeo('allowIndexing', $event)" [disabled]="!store.canEdit" ariaLabel="Permitir que Google muestre la web" />
                </div>
              </div>

              <div class="grid2">
                <div class="panel">
                  <h3><i class="pi pi-search"></i> Así se vería en Google</h3>
                  <div class="g-card">
                    <small class="g-url">{{ host }} › {{ data()?.links?.short ? 'w › ' + data()?.config?.slug : 'landing' }}</small>
                    <span class="g-title">{{ s.title || fallbackTitle() }}</span>
                    <span class="g-desc">{{ s.description || fallbackDesc() || 'Sin descripción.' }}</span>
                  </div>
                </div>
                <div class="panel">
                  <h3><i class="pi pi-whatsapp"></i> Al compartir el enlace</h3>
                  <div class="w-card">
                    @if (shareImg(); as img) { <img [src]="img" alt="" /> } @else { <div class="w-noimg"><i class="pi pi-image"></i> Sin imagen</div> }
                    <div class="w-body">
                      <strong>{{ s.title || fallbackTitle() }}</strong>
                      <span>{{ s.description || fallbackDesc() }}</span>
                      <small>{{ host }}</small>
                    </div>
                  </div>
                  @if (!data()?.links?.short) { <p class="muted small">Usa el <a class="lnk" (click)="setTab('enlaces')">enlace corto</a> al compartir: es el que muestra esta tarjeta.</p> }
                </div>
              </div>
            </fieldset>
          } @else { <div class="panel muted">Cargando borrador…</div> }
        }

        <!-- ── Contacto y privacidad ── -->
        @if (tab() === 'contacto') {
          <div class="panel">
            <h3><i class="pi pi-id-card"></i> Contacto y redes que muestra la web</h3>
            <p class="sub">Se toman de <a class="lnk" routerLink="/settings/hotel">Configuraciones › Hotel</a>. Edítalos allí: la web se actualiza sola.</p>
            @if (d.contactMissing.length) {
              <p class="note"><i class="pi pi-exclamation-triangle"></i><span>Faltan datos recomendados: <b>{{ d.contactMissing.join(', ') }}</b>.</span></p>
            }
            <dl class="contact">
              @for (c of d.contact; track c.key) {
                <div><dt>{{ c.label }}</dt><dd [class.miss]="!c.value">{{ c.value || (c.recommended ? 'Falta' : 'No registrado') }}</dd></div>
              }
            </dl>
            <a class="btn-lite" routerLink="/settings/hotel"><i class="pi pi-pencil"></i> Editar en Hotel</a>
          </div>

          <fieldset class="panel mt stack" [disabled]="!canEdit || busy()">
            <h3><i class="pi pi-lock"></i> Política de privacidad</h3>
            <p class="sub">Se enlaza en el pie de la web y en el formulario de reserva. Vacía = no se muestra el enlace. El texto base sigue la Ley 29733 de Protección de Datos Personales: <b>revísalo antes de guardarlo</b> (no reemplaza asesoría legal).</p>
            <textarea class="ta priv" rows="14" maxlength="20000" aria-label="Texto de la política de privacidad" [ngModel]="privacy()" (ngModelChange)="privacy.set($event)"></textarea>
            <small class="muted count">{{ privacy().length }}/20000{{ d.config.privacyUpdatedAt ? ' · Última actualización: ' + fmt(d.config.privacyUpdatedAt) : '' }}</small>
            <div class="save-row">
              <button type="button" class="btn-lite" (click)="useTemplate()"><i class="pi pi-file"></i> Usar texto base</button>
              @if (d.config.privacyText) { <a class="btn-lite" [href]="origin + d.links.landing + '/privacidad'" target="_blank" rel="noopener"><i class="pi pi-external-link"></i> Ver página</a> }
              <span class="sp"></span>
              @if (privacyDirty()) { <span class="pill warn">Cambios sin guardar</span> }
              <button type="button" class="btn-main" [disabled]="!canEdit || !privacyDirty() || busy()" (click)="savePrivacy()"><i class="pi pi-check"></i> Guardar política</button>
            </div>
          </fieldset>
        }
      } @else {
        <div class="panel muted">No se pudo cargar la configuración. <button type="button" class="btn-lite" (click)="reload()">Reintentar</button></div>
      }
      }
    </section>
    <app-media-picker />
  `,
  styles: [`
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin: 1rem 0 1.1rem; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: -2px; }
    .mt { margin-top: 1rem; }
    .small { font-size: 0.8rem; }
    .opts { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.6rem; }
    .opt { display: flex; gap: 0.7rem; align-items: flex-start; text-align: left; padding: 0.8rem 0.9rem; border-radius: 10px; border: 1px solid var(--p-content-border-color, #3f3f46); background: none; color: inherit; font: inherit; cursor: pointer; }
    .opt > i { font-size: 1.15rem; margin-top: 0.1rem; color: var(--p-text-muted-color, #94a3b8); }
    .opt strong { display: block; font-size: 0.9rem; }
    .opt small { color: var(--p-text-muted-color, #94a3b8); font-size: 0.76rem; line-height: 1.35; }
    .opt.on { border-width: 2px; padding: calc(0.8rem - 1px) calc(0.9rem - 1px); }
    .opt.on.st-ONLINE { border-color: #10b981; background: rgba(16,185,129,0.08); } .opt.on.st-ONLINE > i { color: #10b981; }
    .opt.on.st-MAINTENANCE { border-color: #f59e0b; background: rgba(245,158,11,0.08); } .opt.on.st-MAINTENANCE > i { color: #f59e0b; }
    .opt.on.st-OFF { border-color: #ef4444; background: rgba(239,68,68,0.07); } .opt.on.st-OFF > i { color: #ef4444; }
    .opt:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    .opt:disabled { cursor: not-allowed; opacity: 0.7; }
    .save-row { display: flex; gap: 0.5rem; align-items: center; justify-content: flex-end; flex-wrap: wrap; }
    .save-row .sp { flex: 1; }
    .btn-main { display: inline-flex; gap: 0.4rem; align-items: center; background: var(--p-primary-color, #10b981); color: var(--p-primary-contrast-color, #fff); border: 0; border-radius: 8px; padding: 0.55rem 1rem; font: inherit; font-weight: 600; cursor: pointer; }
    .btn-main:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-main:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 2px; }
    a.btn-lite { text-decoration: none; display: inline-flex; gap: 0.35rem; align-items: center; }
    .pill.soft { background: rgba(148,163,184,0.14); color: var(--p-text-muted-color, #94a3b8); }
    .warn-t { color: #d97706; display: block; margin-top: 0.2rem; }
    .warn-t a { color: inherit; font-weight: 600; }
    .err { color: #ef4444 !important; }
    .warn-c { color: #d97706 !important; }
    .hist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
    .hist li { display: grid; grid-template-columns: auto 1fr auto; gap: 0.6rem; align-items: baseline; font-size: 0.85rem; padding-bottom: 0.45rem; border-bottom: 1px solid var(--p-content-border-color, #2b2b30); }
    .hist li small { color: var(--p-text-muted-color, #94a3b8); white-space: nowrap; }
    @media (max-width: 640px) { .hist li { grid-template-columns: 1fr; gap: 0.2rem; } .hist li .pill { justify-self: start; } }
    .slug { display: flex; align-items: stretch; min-width: 0; }
    .slug .pre { display: flex; align-items: center; padding: 0 0.6rem; border: 1px solid var(--p-form-field-border-color, #3f3f46); border-right: 0; border-radius: 8px 0 0 8px; font-size: 0.85rem; color: var(--p-text-muted-color, #94a3b8); white-space: nowrap; flex: none; }
    .slug .inp { border-radius: 0 8px 8px 0; min-width: 0; flex: 1; }
    .links { display: flex; flex-direction: column; gap: 0.7rem; margin-top: 0.6rem; }
    .lk { display: flex; flex-wrap: wrap; gap: 0.4rem 0.7rem; align-items: center; }
    .lk .lbl { min-width: 8rem; }
    .lk code { flex: 1 1 16rem; min-width: 0; overflow-wrap: anywhere; font-size: 0.82rem; padding: 0.35rem 0.55rem; border-radius: 6px; background: rgba(148,163,184,0.1); }
    .lk .la { display: flex; gap: 0.35rem; }
    .qr { display: flex; gap: 1rem; align-items: center; flex-wrap: wrap; margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--p-content-border-color, #2b2b30); }
    .qr img { border-radius: 8px; background: #fff; padding: 6px; }
    .qr .stack { gap: 0.4rem; align-items: flex-start; }
    .g-card { display: flex; flex-direction: column; gap: 0.2rem; padding: 0.9rem 1rem; border-radius: 10px; background: #fff; color: #202124; font-family: Arial, sans-serif; }
    .g-url { color: #4d5156; font-size: 0.78rem; overflow-wrap: anywhere; }
    .g-title { color: #1a0dab; font-size: 1.15rem; line-height: 1.3; overflow-wrap: anywhere; }
    .g-desc { color: #4d5156; font-size: 0.84rem; line-height: 1.45; overflow-wrap: anywhere; }
    .w-card { border-radius: 10px; overflow: hidden; background: #e7f7ee; color: #111b21; font-family: Arial, sans-serif; max-width: 380px; }
    .w-card img { width: 100%; aspect-ratio: 1200 / 630; object-fit: cover; display: block; }
    .w-noimg { aspect-ratio: 1200 / 630; display: grid; place-items: center; background: #d1e7dd; color: #54656f; font-size: 0.85rem; }
    .w-body { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.6rem 0.75rem; background: #f0f2f5; }
    .w-body strong { font-size: 0.88rem; overflow-wrap: anywhere; }
    .w-body span { font-size: 0.78rem; color: #54656f; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .w-body small { font-size: 0.72rem; color: #667781; }
    .lnk { cursor: pointer; }
    .contact { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem 1rem; margin: 0 0 1rem; }
    .contact dt { font-size: 0.74rem; font-weight: 600; color: var(--p-text-muted-color, #94a3b8); }
    .contact dd { margin: 0.1rem 0 0; font-size: 0.88rem; overflow-wrap: anywhere; }
    .contact dd.miss { color: #d97706; font-style: italic; }
    .priv { font-size: 0.86rem; min-height: 18rem; }
    .count { text-align: right; }
  `],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss', '../diseno/diseno.styles.scss'],
})
export class WebConfiguracionComponent implements OnInit {
  readonly store = inject(WebDesignStore);
  private readonly api = inject(WebApiService);
  private readonly messages = inject(MessageService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly canEdit = inject(AuthService).can('settings', 'edit');

  readonly STATUS_OPTS = STATUS_OPTS;
  readonly ACTIVITY_LABEL = ACTIVITY_LABEL;
  readonly origin = window.location.origin;
  readonly host = window.location.host;

  readonly tab = signal<Tab>('estado');
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly data = signal<WebConfigData | null>(null);

  // Local forms (applied immediately with their own save button).
  readonly sf = signal<StatusForm>({ status: 'ONLINE', maintenanceMessage: '', bookingPaused: false, bookingPausedMessage: '' });
  readonly slug = signal('');
  readonly rootHome = signal(false);
  readonly privacy = signal('');
  readonly qr = signal<string | null>(null);

  readonly statusDirty = computed(() => {
    const c = this.data()?.config;
    const f = this.sf();
    return !!c && (c.status !== f.status || c.maintenanceMessage !== f.maintenanceMessage || c.bookingPaused !== f.bookingPaused || c.bookingPausedMessage !== f.bookingPausedMessage);
  });
  readonly linksDirty = computed(() => {
    const c = this.data()?.config;
    return !!c && ((c.slug ?? '') !== this.slug() || c.rootHome !== this.rootHome());
  });
  readonly privacyDirty = computed(() => (this.data()?.config.privacyText ?? '') !== this.privacy());
  readonly slugError = computed(() => {
    const s = this.slug();
    if (!s) return null;
    if (s.length < 2) return 'Usa al menos 2 caracteres.';
    return SLUG_RE.test(s) ? null : 'Solo minúsculas, números y guiones; no puede empezar ni terminar en guion.';
  });
  readonly hasWhatsapp = computed(() => !!this.data()?.contact.find((c) => c.key === 'whatsapp')?.value);

  readonly seo = computed<SeoConfig | null>(() => {
    const d = this.store.draft();
    return d ? { ...DEFAULT_SEO, ...d.seo } : null;
  });
  readonly fallbackTitle = computed(() => this.store.draft()?.identity.displayName || this.data()?.branch.name || 'Tu hotel');
  readonly fallbackDesc = computed(() => {
    const h = this.store.draft()?.hero;
    const t = h?.subtitle || h?.welcome || '';
    return t.length > 170 ? `${t.slice(0, 169).trimEnd()}…` : t;
  });
  /** Image shown in the share card: SEO image, then the hero image/carousel/fallback (as the server does). */
  readonly shareImg = computed(() => {
    const d = this.store.draft();
    if (!d) return null;
    const s = { ...DEFAULT_SEO, ...d.seo };
    const map = this.store.mediaById();
    for (const id of [s.imageAssetId, d.hero.imageAssetId, d.hero.carouselAssetIds[0] ?? null, d.hero.fallbackAssetId, d.identity.logoAssetId]) {
      const a = id ? map.get(id) : undefined;
      const p = a ? (a.kind === 'VIDEO' ? a.poster?.md ?? null : a.kind === 'IMAGE' ? a.md ?? a.lg : null) : null;
      if (p) return mediaUrl(p);
    }
    return null;
  });
  readonly imgWarn = computed(() => {
    const id = this.seo()?.imageAssetId;
    const a = id ? this.store.mediaById().get(id) : undefined;
    if (!a || !a.width || !a.height) return null;
    if (a.width < 600) return 'La imagen es pequeña (menos de 600 px de ancho): puede verse borrosa.';
    const r = a.width / a.height;
    return r < 1.5 || r > 2.2 ? 'La imagen no es horizontal (1,91:1): las redes la recortarán.' : null;
  });

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t && TABS.includes(t)) this.tab.set(t);
    this.reload();
    this.store.load();
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(ev: BeforeUnloadEvent): void {
    if (this.anyDirty()) ev.preventDefault();
  }
  canLeave(): boolean {
    return !this.anyDirty() || window.confirm('Tienes cambios sin guardar en la configuración de la web. ¿Salir sin guardarlos?');
  }
  private anyDirty(): boolean {
    return this.store.dirty() || this.statusDirty() || this.linksDirty() || this.privacyDirty();
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  reload(): void {
    this.loading.set(true);
    this.api.config().subscribe({
      next: (r) => { this.apply(r.data); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.toastError(e, 'No se pudo cargar la configuración de la web.'); },
    });
  }

  private apply(d: WebConfigData): void {
    this.data.set(d);
    const c = d.config;
    this.sf.set({ status: c.status, maintenanceMessage: c.maintenanceMessage, bookingPaused: c.bookingPaused, bookingPausedMessage: c.bookingPausedMessage });
    this.slug.set(c.slug ?? '');
    this.rootHome.set(c.rootHome);
    this.privacy.set(c.privacyText);
    void this.buildQr(this.origin + (d.links.short ?? d.links.landing));
  }

  // ── Estado ──
  patchStatus(p: Partial<StatusForm>): void {
    this.sf.update((f) => ({ ...f, ...p }));
  }
  resetStatus(): void {
    const c = this.data()?.config;
    if (c) this.sf.set({ status: c.status, maintenanceMessage: c.maintenanceMessage, bookingPaused: c.bookingPaused, bookingPausedMessage: c.bookingPausedMessage });
  }
  saveStatus(): void {
    const f = this.sf();
    if (f.status === 'OFF' && this.data()?.config.status !== 'OFF' && !window.confirm('La web dejará de mostrarse a los visitantes. ¿Desactivarla ahora?')) return;
    this.run(this.api.saveStatus(f), 'Estado aplicado', 'La web pública ya refleja el cambio.');
  }

  // ── Enlaces ──
  cleanSlug(v: string): string {
    return (v ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 40);
  }
  resetLinks(): void {
    const c = this.data()?.config;
    if (!c) return;
    this.slug.set(c.slug ?? '');
    this.rootHome.set(c.rootHome);
  }
  saveLinks(): void {
    if (this.slugError()) return;
    if (this.rootHome() && !this.data()?.config.rootHome
      && !window.confirm(`Desde ahora ${this.host} mostrará la web y el inicio de sesión del PMS quedará en ${this.host}/login. ¿Avisaste al personal?`)) return;
    this.run(this.api.saveLinks({ slug: this.slug() || null, rootHome: this.rootHome() }), 'Enlaces guardados', 'Los enlaces ya funcionan.');
  }
  private async buildQr(url: string): Promise<void> {
    try {
      this.qr.set(await QRCode.toDataURL(url, { width: 360, margin: 1, errorCorrectionLevel: 'M' }));
    } catch {
      this.qr.set(null);
    }
  }
  downloadQr(): void {
    const q = this.qr();
    if (!q) return;
    const a = document.createElement('a');
    a.href = q;
    a.download = `qr-web-${this.data()?.config.slug || 'hotel'}.png`;
    a.click();
  }
  copy(text: string): void {
    void navigator.clipboard?.writeText(text).then(
      () => this.messages.add({ severity: 'success', summary: 'Enlace copiado', life: 2000 }),
      () => this.messages.add({ severity: 'warn', summary: 'No se pudo copiar', detail: text }),
    );
  }

  // ── Buscadores y redes (draft) ──
  setSeo<K extends keyof SeoConfig>(field: K, value: SeoConfig[K]): void {
    this.store.update((c) => { c.seo = { ...DEFAULT_SEO, ...c.seo, [field]: value }; });
  }
  openWeb(): void {
    const d = this.data();
    if (d) window.open(this.origin + d.links.landing, '_blank', 'noopener');
  }

  // ── Privacidad ──
  useTemplate(): void {
    const t = this.data()?.privacyTemplate ?? '';
    if (this.privacy().trim() && !window.confirm('Se reemplazará el texto actual por el texto base. ¿Continuar?')) return;
    this.privacy.set(t);
  }
  savePrivacy(): void {
    this.run(this.api.savePrivacy(this.privacy()), 'Política guardada', this.privacy().trim() ? 'Ya se enlaza en la web.' : 'Se quitó el enlace de la web.');
  }

  fmt(iso: string): string {
    return new Date(iso).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  private run(obs: ReturnType<WebApiService['config']>, summary: string, detail: string): void {
    this.busy.set(true);
    obs.subscribe({
      next: (r) => { this.apply(r.data); this.busy.set(false); this.messages.add({ severity: 'success', summary, detail }); },
      error: (e) => { this.busy.set(false); this.toastError(e, 'No se pudo guardar.'); },
    });
  }
  private toastError(e: unknown, fallback: string): void {
    const err = e as { error?: { error?: { message?: string } } };
    this.messages.add({ severity: 'error', summary: 'Error', detail: err?.error?.error?.message || fallback });
  }
}
