import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { newId, type OfferCta, type OfferPromotion, type OfferService, type OffersConfig } from '../site-model';
import type { OffersSource, OffersSourcePromotion } from '../services/web-site-api.service';
import { MediaPickerComponent, MediaPickerService, MediaSlotComponent } from '../diseno/media-picker.component';
import { WebPreviewComponent } from '../diseno/preview.component';
import { PublicationBarComponent } from '../diseno/publication-bar.component';
import { WebDesignStore } from '../diseno/web-design.store';

type Tab = 'promociones' | 'servicios';
const TABS: Tab[] = ['promociones', 'servicios'];

const CTA_OPTS: { value: OfferCta; label: string }[] = [
  { value: 'NONE', label: 'Sin botón' }, { value: 'BOOKING', label: 'Solicitar reserva' }, { value: 'WHATSAPP', label: 'Consultar por WhatsApp' },
];
/** Icons offered for services (PrimeIcons already bundled with the app). */
const ICONS = [
  'pi pi-check-circle', 'pi pi-wifi', 'pi pi-car', 'pi pi-clock', 'pi pi-shield', 'pi pi-star', 'pi pi-sun', 'pi pi-moon',
  'pi pi-phone', 'pi pi-desktop', 'pi pi-box', 'pi pi-briefcase', 'pi pi-heart', 'pi pi-gift', 'pi pi-map-marker', 'pi pi-bolt',
  'pi pi-key', 'pi pi-globe', 'pi pi-truck', 'pi pi-shopping-bag', 'pi pi-video', 'pi pi-users', 'pi pi-home', 'pi pi-tag',
];

interface PromoRow { pms: OffersSourcePromotion; cfg: OfferPromotion | null; idx: number; shown: boolean }
interface ServiceRow {
  key: string; source: OfferService['source']; refId: string | null; cfg: OfferService | null; idx: number;
  pmsName: string; pmsDescription: string; origin: string; priceLabel: string | null; active: boolean; icon: string | null;
}

/**
 * WEB Y RESERVAS ONLINE › Promociones y servicios (FASE 05). Chooses which promotions of the single
 * promotions engine and which hotel services appear on the web, and how. The decisions are saved in
 * the SAME draft as the rest of the web (one «Publicar»). Live state always wins: a promotion is shown
 * only if it is active, with the Landing Page channel and within its dates; a service only if it is
 * active in the PMS. The web never applies discounts: reception confirms them.
 */
@Component({
  selector: 'app-web-promociones',
  standalone: true,
  imports: [FormsModule, RouterLink, ToggleSwitchModule, PublicationBarComponent, MediaPickerComponent, MediaSlotComponent, WebPreviewComponent],
  providers: [WebDesignStore, MediaPickerService],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Promociones y servicios</h1>
          <p class="muted">Elige qué promociones y qué servicios del hotel se muestran en la web y cómo se presentan. Las promociones se crean y editan en <a class="lnk" routerLink="/fidelizacion/promociones">Promociones y campañas</a>; los servicios, en <a class="lnk" routerLink="/settings/items">Servicios/Penalidades</a> y en los atributos de habitación. Aquí solo se guardan las decisiones de la web, en el mismo borrador.</p>
        </div>
      </header>

      @if (store.state() && offers(); as of) {
        <app-publication-bar previewLabel="Vista previa" (preview)="preview.set($event)" />

        <div class="tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'promociones'" [class.on]="tab() === 'promociones'" (click)="setTab('promociones')"><i class="pi pi-megaphone"></i> Promociones <span class="cnt">{{ shownPromos() }}</span></button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'servicios'" [class.on]="tab() === 'servicios'" (click)="setTab('servicios')"><i class="pi pi-th-large"></i> Servicios <span class="cnt">{{ shownServices() }}</span></button>
        </div>

        @if (tab() === 'promociones') {
          @if (!store.draft()?.offers?.promotions?.initialized) {
            <p class="hint"><i class="pi pi-info-circle"></i><span><b>Propuesta inicial:</b> refleja lo que la web muestra hoy (todas las promociones vigentes con canal Landing Page). Al hacer el primer cambio pasas a elegir cuáles se publican.</span></p>
          }
          @if (!sectionOn('promotions')) {
            <p class="note"><i class="pi pi-eye-slash"></i><span>La sección <b>Promociones</b> está apagada en <a class="lnk" routerLink="/web/diseno" [queryParams]="{ tab: 'secciones' }">Diseño y contenido › Secciones</a>: actívala para que las promociones se vean en la web.</span></p>
          }
          <p class="hint rule"><i class="pi pi-shield"></i><span>Regla: una promoción se ve solo si está <b>publicada aquí</b> y, en el motor, está <b>activa, con canal Landing Page y dentro de sus fechas</b>. Se oculta sola al vencer o pausarse. La web <b>no aplica descuentos</b>: el cliente ve «se confirma con recepción».</span></p>

          <div class="layout">
            <nav class="list panel" aria-label="Promociones">
              <ul>
                @for (r of promoRows(); track r.pms.id; let i = $index) {
                  <li [class.sel]="selectedPromo() === r.pms.id">
                    <button type="button" class="pick" (click)="selectedPromo.set(r.pms.id)" [attr.aria-current]="selectedPromo() === r.pms.id">
                      <span class="nm">{{ r.cfg?.title || r.pms.name }}</span>
                      <span class="chips">
                        @if (r.shown) { <span class="pill ok">Se muestra</span> }
                        @else if (r.cfg?.published) { <span class="pill warn" [title]="r.pms.hiddenReason">Marcada · no se muestra</span> }
                        @else if (!r.pms.landing) { <span class="pill">Sin canal web</span> }
                        @else { <span class="pill">Sin publicar</span> }
                        <span class="pill soft">{{ r.pms.phase }}</span>
                        @if (r.cfg?.featured) { <span class="pill star"><i class="pi pi-star-fill"></i> Destacada</span> }
                      </span>
                    </button>
                    <div class="ops">
                      <button type="button" class="icon-btn" [disabled]="!store.canEdit || !r.cfg || r.idx === 0" (click)="movePromo(r.idx, -1)" [attr.aria-label]="'Subir ' + r.pms.name"><i class="pi pi-arrow-up"></i></button>
                      <button type="button" class="icon-btn" [disabled]="!store.canEdit || !r.cfg || r.idx >= of.promotions.items.length - 1" (click)="movePromo(r.idx, 1)" [attr.aria-label]="'Bajar ' + r.pms.name"><i class="pi pi-arrow-down"></i></button>
                    </div>
                  </li>
                } @empty { <li class="muted pad">No hay promociones en el motor. Créalas en <a routerLink="/fidelizacion/promociones">Promociones y campañas</a> con el canal Landing Page.</li> }
              </ul>
            </nav>

            @if (promoRow(); as r) {
              <fieldset class="stack editor panel" [disabled]="!store.canEdit">
                <div class="ed-head">
                  <h3>{{ r.cfg?.title || r.pms.name }}</h3>
                  <small class="muted">En el motor: «{{ r.pms.name }}» · {{ r.pms.phase }}{{ r.pms.global ? ' · todas las sucursales' : '' }}{{ r.pms.startsAt || r.pms.endsAt ? ' · vigencia ' + range(r.pms) : '' }} · <a routerLink="/fidelizacion/promociones">Editar en Promociones y campañas</a></small>
                </div>
                @if (r.pms.hiddenReason) {
                  <p class="note"><i class="pi pi-ban"></i><span><b>No se mostrará en la web:</b> {{ r.pms.hiddenReason }}.{{ !r.pms.landing ? ' Agrega el canal Landing Page en el motor de promociones.' : '' }}</span></p>
                }

                <div class="facts">
                  <div><span class="lbl">Beneficio que verá el cliente</span>
                    @if (r.pms.benefits.length) { <ul class="bul">@for (b of r.pms.benefits; track b) { <li>{{ b }}</li> }</ul> }
                    @else { <p class="muted small">Sin beneficios visibles{{ r.pms.pointsOnly ? ' (solo puntos del Club, que no se muestran hasta lanzar el Club)' : '' }}.</p> }
                  </div>
                  <div><span class="lbl">Condiciones</span>
                    @if (r.pms.conditions.length || r.pms.schedule) {
                      <ul class="bul">@for (c of r.pms.conditions; track c) { <li>{{ c }}</li> } @if (r.pms.schedule) { <li>Días y horario: {{ r.pms.schedule }}</li> }</ul>
                    } @else { <p class="muted small">Sin condiciones especiales.</p> }
                  </div>
                </div>

                <div class="grid2">
                  <div class="row-sw"><div><strong>Publicar en la web</strong><small>Se muestra mientras siga vigente en el motor.</small></div>
                    <p-toggleswitch [ngModel]="r.cfg?.published ?? false" (ngModelChange)="setPromo(r.pms.id, 'published', $event)" [disabled]="!store.canEdit" ariaLabel="Publicar promoción" /></div>
                  <div class="row-sw"><div><strong>Destacada</strong><small>Aparece primero y más grande.</small></div>
                    <p-toggleswitch [ngModel]="r.cfg?.featured ?? false" (ngModelChange)="setPromo(r.pms.id, 'featured', $event)" [disabled]="!store.canEdit" ariaLabel="Promoción destacada" /></div>
                </div>

                <div class="grid2">
                  <div class="field">
                    <label for="pt">Título en la web</label>
                    <input id="pt" class="inp" maxlength="120" [placeholder]="r.pms.name" [ngModel]="r.cfg?.title ?? ''" (ngModelChange)="setPromo(r.pms.id, 'title', $event)" />
                    <small class="muted">Vacío = nombre del motor.</small>
                  </div>
                  <div class="field"><span class="lbl">Imagen</span>
                    <app-media-slot [assetId]="r.cfg?.imageAssetId ?? null" label="imagen de la promoción" folder="PROMOCIONES" help="Opcional. Se muestra en la tarjeta de la promoción." [disabled]="!store.canEdit" (changed)="setPromo(r.pms.id, 'imageAssetId', $event)" />
                  </div>
                </div>
                <div class="field">
                  <label for="px">Texto comercial</label>
                  <textarea id="px" class="ta" rows="3" maxlength="600" [placeholder]="r.pms.description || 'Sin descripción en el motor'" [ngModel]="r.cfg?.text ?? ''" (ngModelChange)="setPromo(r.pms.id, 'text', $event)"></textarea>
                  <small class="muted">Vacío = descripción del motor. El beneficio, la vigencia y las condiciones se agregan solos.</small>
                </div>

                <div class="field"><span class="lbl">Botón de la tarjeta</span>
                  <div class="seg" role="radiogroup" aria-label="Botón de la promoción">
                    @for (o of ctaOpts; track o.value) {
                      <button type="button" role="radio" [attr.aria-checked]="(r.cfg?.cta ?? 'NONE') === o.value" [class.on]="(r.cfg?.cta ?? 'NONE') === o.value" (click)="setPromo(r.pms.id, 'cta', o.value)">{{ o.label }}</button>
                    }
                  </div>
                  @if (r.cfg?.cta === 'BOOKING') {
                    @if (!bookingOn()) { <small class="warn-t"><i class="pi pi-info-circle"></i> Las reservas online no están activas en el borrador: el botón abrirá WhatsApp hasta que las actives en <a routerLink="/web/reservas-online">Reservas online</a>.</small> }
                    <small class="muted">La solicitud llega a Reservas con la nota «Promoción: … (por validar)». El descuento no se aplica solo.</small>
                  }
                </div>
                @if (r.cfg?.cta === 'BOOKING') {
                  <div class="field">
                    <label for="prt">Categoría preseleccionada</label>
                    <select id="prt" class="inp sel" [ngModel]="r.cfg?.roomTypeId ?? ''" (ngModelChange)="setPromo(r.pms.id, 'roomTypeId', $event || null)">
                      <option value="">La que elija el cliente</option>
                      @for (t of src()?.roomTypes ?? []; track t.id) { <option [value]="t.id">{{ t.name }}</option> }
                    </select>
                  </div>
                }
                @if (r.pms.code) { <p class="muted small"><i class="pi pi-ticket"></i> Código promocional del motor: <b>{{ r.pms.code }}</b> (se muestra en la web).</p> }
              </fieldset>
            } @else {
              <div class="panel muted pad">Elige una promoción de la lista.</div>
            }
          </div>
        } @else {
          @if (!store.draft()?.offers?.services?.initialized) {
            <p class="hint"><i class="pi pi-info-circle"></i><span><b>Propuesta inicial:</b> refleja lo que la web muestra hoy (todos los atributos de las habitaciones y todos los servicios activos). Al hacer el primer cambio pasas a elegir cuáles se destacan y cómo.</span></p>
          }
          @if (!sectionOn('services')) {
            <p class="note"><i class="pi pi-eye-slash"></i><span>La sección <b>Servicios</b> está apagada en <a class="lnk" routerLink="/web/diseno" [queryParams]="{ tab: 'secciones' }">Diseño y contenido › Secciones</a>: actívala para que se vean en la web.</span></p>
          }
          <p class="hint rule"><i class="pi pi-shield"></i><span>Solo se ofrecen servicios (nunca penalidades). Lo desactivado en el PMS desaparece de la web al instante. Los precios están <b>ocultos</b> salvo que los actives por servicio.</span></p>

          <div class="layout">
            <nav class="list panel" aria-label="Servicios">
              <div class="list-tool">
                <button type="button" class="btn-lite" [disabled]="!store.canEdit" (click)="addCustom()"><i class="pi pi-plus"></i> Servicio informativo</button>
              </div>
              <ul>
                @for (r of serviceRows(); track r.key) {
                  <li [class.sel]="selectedService() === r.key">
                    <button type="button" class="pick" (click)="selectedService.set(r.key)" [attr.aria-current]="selectedService() === r.key">
                      <span class="nm"><i [class]="r.cfg?.icon || r.icon || 'pi pi-check-circle'"></i> {{ r.cfg?.name || r.pmsName }}</span>
                      <span class="chips">
                        @if (!r.active) { <span class="pill bad">Inactivo en el PMS</span> }
                        @else if (r.cfg?.visible) { <span class="pill ok">Se muestra</span> }
                        @else { <span class="pill">No se muestra</span> }
                        <span class="pill soft">{{ r.origin }}</span>
                        @if (r.cfg?.featured) { <span class="pill star"><i class="pi pi-star-fill"></i></span> }
                      </span>
                    </button>
                    <div class="ops">
                      <button type="button" class="icon-btn" [disabled]="!store.canEdit || !r.cfg || r.idx === 0" (click)="moveService(r.idx, -1)" [attr.aria-label]="'Subir ' + r.pmsName"><i class="pi pi-arrow-up"></i></button>
                      <button type="button" class="icon-btn" [disabled]="!store.canEdit || !r.cfg || r.idx >= of.services.items.length - 1" (click)="moveService(r.idx, 1)" [attr.aria-label]="'Bajar ' + r.pmsName"><i class="pi pi-arrow-down"></i></button>
                    </div>
                  </li>
                } @empty { <li class="muted pad">No hay servicios en el PMS. Agrega uno informativo o créalos en <a routerLink="/settings/items">Servicios/Penalidades</a>.</li> }
              </ul>
            </nav>

            @if (serviceRow(); as r) {
              <fieldset class="stack editor panel" [disabled]="!store.canEdit">
                <div class="ed-head">
                  <h3>{{ r.cfg?.name || r.pmsName }}</h3>
                  <small class="muted">
                    @if (r.source === 'CUSTOM') { Servicio informativo: solo existe en la web. }
                    @else { En el PMS: «{{ r.pmsName }}» · {{ r.origin }}{{ r.priceLabel ? ' · precio de referencia ' + r.priceLabel : '' }} · <a [routerLink]="r.source === 'CONCEPT' ? '/settings/items' : '/settings/atributos'">Editar en el PMS</a> }
                  </small>
                </div>
                @if (!r.active) { <p class="note"><i class="pi pi-ban"></i><span><b>Inactivo en el PMS:</b> no aparecerá en la web mientras siga desactivado.</span></p> }

                <div class="grid2">
                  <div class="row-sw"><div><strong>Mostrar en la web</strong><small>En la sección Servicios.</small></div>
                    <p-toggleswitch [ngModel]="r.cfg?.visible ?? false" (ngModelChange)="setService(r, 'visible', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar servicio" /></div>
                  <div class="row-sw"><div><strong>Destacado</strong><small>Aparece primero en su grupo.</small></div>
                    <p-toggleswitch [ngModel]="r.cfg?.featured ?? false" (ngModelChange)="setService(r, 'featured', $event)" [disabled]="!store.canEdit" ariaLabel="Servicio destacado" /></div>
                </div>
                <div class="grid2">
                  <div class="field">
                    <label for="sn">Nombre en la web{{ r.source === 'CUSTOM' ? ' *' : '' }}</label>
                    <input id="sn" class="inp" maxlength="80" [placeholder]="r.pmsName" [ngModel]="r.cfg?.name ?? ''" (ngModelChange)="setService(r, 'name', $event)" />
                    @if (r.source !== 'CUSTOM') { <small class="muted">Vacío = nombre del PMS.</small> }
                  </div>
                  <div class="field">
                    <label for="sg">Grupo</label>
                    <input id="sg" class="inp" maxlength="60" list="sgroups" [placeholder]="defaultGroup(r)" [ngModel]="r.cfg?.group ?? ''" (ngModelChange)="setService(r, 'group', $event)" />
                    <datalist id="sgroups">@for (g of groups(); track g) { <option [value]="g"></option> }</datalist>
                    <small class="muted">Vacío = «{{ defaultGroup(r) }}».</small>
                  </div>
                </div>
                <div class="field">
                  <label for="sd">Descripción corta</label>
                  <textarea id="sd" class="ta" rows="2" maxlength="400" [placeholder]="r.pmsDescription || 'Qué incluye, horario, dónde se solicita…'" [ngModel]="r.cfg?.description ?? ''" (ngModelChange)="setService(r, 'description', $event)"></textarea>
                </div>
                <div class="field"><span class="lbl">Ícono</span>
                  <div class="icons" role="radiogroup" aria-label="Ícono del servicio">
                    @for (ic of icons; track ic) {
                      <button type="button" role="radio" class="ic" [attr.aria-checked]="(r.cfg?.icon || r.icon || 'pi pi-check-circle') === ic" [class.on]="(r.cfg?.icon || r.icon || 'pi pi-check-circle') === ic" (click)="setService(r, 'icon', ic)" [attr.aria-label]="ic"><i [class]="ic"></i></button>
                    }
                  </div>
                </div>
                <div class="grid2">
                  <div class="field"><span class="lbl">Foto (opcional)</span>
                    <app-media-slot [assetId]="r.cfg?.imageAssetId ?? null" label="foto del servicio" folder="FOTOS" help="Reemplaza al ícono en la tarjeta." [disabled]="!store.canEdit" (changed)="setService(r, 'imageAssetId', $event)" />
                  </div>
                  @if (r.source === 'CONCEPT') {
                    <div class="row-sw"><div><strong>Mostrar precio</strong><small>{{ r.priceLabel && r.priceLabel !== 'S/ 0.00' ? 'Precio de referencia del PMS: ' + r.priceLabel : 'Sin precio en el PMS: no se mostrará.' }}</small></div>
                      <p-toggleswitch [ngModel]="r.cfg?.showPrice ?? false" (ngModelChange)="setService(r, 'showPrice', $event)" [disabled]="!store.canEdit" ariaLabel="Mostrar precio" /></div>
                  }
                </div>
                @if (r.source === 'CUSTOM') {
                  <div><button type="button" class="btn-lite danger" (click)="removeCustom(r.key)"><i class="pi pi-trash"></i> Quitar servicio informativo</button></div>
                }
              </fieldset>
            } @else {
              <div class="panel muted pad">Elige un servicio de la lista.</div>
            }
          </div>
        }
      } @else {
        <p class="muted"><i class="pi pi-spin pi-spinner"></i> Cargando promociones y servicios…</p>
      }
    </section>

    <app-media-picker />
    @if (preview(); as dev) { <app-web-preview [initialDevice]="dev" [anchor]="tab() === 'promociones' ? 'promociones' : 'servicios'" (closed)="preview.set(null)" /> }
  `,
  styles: [`
    .rule { margin-top: -0.3rem; }
    .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--p-content-border-color, #334155); overflow-x: auto; margin: 1rem 0 1.1rem; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--p-text-muted-color, #94a3b8); padding: 0.6rem 0.9rem; font: inherit; font-weight: 600; cursor: pointer; display: flex; gap: 0.4rem; align-items: center; white-space: nowrap; }
    .tabs button.on { color: var(--p-primary-color, #10b981); border-bottom-color: var(--p-primary-color, #10b981); }
    .tabs button:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: -2px; }
    .cnt { font-size: 0.68rem; background: rgba(148,163,184,0.2); border-radius: 999px; padding: 0 0.45rem; }
    .layout { display: grid; grid-template-columns: minmax(260px, 340px) 1fr; gap: 1rem; align-items: start; }
    @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
    .list-tool { display: flex; justify-content: flex-end; margin-bottom: 0.5rem; }
    .list ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.3rem; max-height: 70vh; overflow-y: auto; }
    .list li { display: flex; align-items: center; gap: 0.3rem; border-radius: 10px; padding: 0.2rem; border: 1px solid transparent; }
    .list li.sel { border-color: var(--p-primary-color, #10b981); background: rgba(16,185,129,0.06); }
    .pick { flex: 1; text-align: left; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0.45rem 0.5rem; display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
    .pick .nm { font-weight: 600; display: flex; gap: 0.4rem; align-items: center; }
    .chips { display: flex; gap: 0.3rem; flex-wrap: wrap; }
    .ops { display: flex; flex-direction: column; }
    .pad { padding: 0.8rem; }
    .pill.bad { background: rgba(239,68,68,0.14); color: #ef4444; }
    .pill.warn { background: rgba(245,158,11,0.16); color: #d97706; }
    .pill.star { background: rgba(234,179,8,0.16); color: #ca8a04; }
    .pill.soft { background: rgba(148,163,184,0.14); color: var(--p-text-muted-color, #94a3b8); }
    .ed-head h3 { margin: 0; }
    .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.8rem; padding: 0.7rem 0.85rem; border-radius: 10px; background: rgba(148,163,184,0.08); }
    .bul { margin: 0.3rem 0 0; padding-left: 1.1rem; font-size: 0.86rem; display: flex; flex-direction: column; gap: 0.15rem; }
    .small { font-size: 0.8rem; }
    .warn-t { color: #d97706; display: block; margin-top: 0.35rem; }
    .icons { display: flex; flex-wrap: wrap; gap: 0.35rem; }
    .ic { width: 2.3rem; height: 2.3rem; border-radius: 8px; border: 1px solid var(--p-content-border-color, #3f3f46); background: none; color: inherit; cursor: pointer; display: grid; place-items: center; }
    .ic.on { border-color: var(--p-primary-color, #10b981); background: rgba(16,185,129,0.12); color: var(--p-primary-color, #10b981); }
    .ic:focus-visible { outline: 2px solid var(--p-primary-color, #10b981); outline-offset: 1px; }
    .sel { width: auto; min-width: 220px; }
    .danger { color: #ef4444; }
  `],
  styleUrls: ['../../settings/catalogs/catalog.styles.scss', '../diseno/diseno.styles.scss'],
})
export class WebPromocionesComponent implements OnInit {
  readonly store = inject(WebDesignStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly tab = signal<Tab>('promociones');
  readonly preview = signal<'desktop' | 'mobile' | null>(null);
  readonly selectedPromo = signal<string | null>(null);
  readonly selectedService = signal<string | null>(null);
  readonly ctaOpts = CTA_OPTS;
  readonly icons = ICONS;

  readonly src = computed<OffersSource | null>(() => this.store.offersSource());
  readonly offers = computed<OffersConfig | null>(() => this.store.offers());
  readonly bookingOn = computed(() => {
    const b = this.store.draft()?.booking;
    return !!b?.enabled && b.mode === 'REQUEST';
  });

  /** Engine promotions: the ones chosen for the web first (in their order), then the rest. */
  readonly promoRows = computed<PromoRow[]>(() => {
    const src = this.src();
    const of = this.offers();
    if (!src || !of) return [];
    const byId = new Map(src.promotions.map((p) => [p.id, p]));
    const rows: PromoRow[] = [];
    of.promotions.items.forEach((cfg, idx) => {
      const pms = byId.get(cfg.promotionId);
      if (pms) rows.push({ pms, cfg, idx, shown: cfg.published && !pms.hiddenReason });
    });
    const chosen = new Set(of.promotions.items.map((i) => i.promotionId));
    for (const pms of src.promotions) if (!chosen.has(pms.id)) rows.push({ pms, cfg: null, idx: -1, shown: false });
    return rows;
  });
  readonly shownPromos = computed(() => this.promoRows().filter((r) => r.shown).length);
  readonly promoRow = computed(() => {
    const rows = this.promoRows();
    return rows.find((r) => r.pms.id === this.selectedPromo()) ?? rows[0] ?? null;
  });

  /** Web services (in their order), then PMS services/attributes not yet chosen. */
  readonly serviceRows = computed<ServiceRow[]>(() => {
    const src = this.src();
    const of = this.offers();
    if (!src || !of) return [];
    const concept = new Map(src.concepts.map((c) => [c.id, c]));
    const attr = new Map(src.attributes.map((a) => [a.id, a]));
    const row = (source: OfferService['source'], refId: string | null, key: string, cfg: OfferService | null, idx: number): ServiceRow | null => {
      if (source === 'CONCEPT') {
        const c = refId ? concept.get(refId) : undefined;
        if (!c) return null;
        return { key, source, refId, cfg, idx, pmsName: c.name, pmsDescription: c.description, origin: `${c.category} · ${c.group}`, priceLabel: c.price > 0 ? c.priceLabel : null, active: c.active, icon: null };
      }
      if (source === 'ATTRIBUTE') {
        const a = refId ? attr.get(refId) : undefined;
        if (!a) return null;
        return { key, source, refId, cfg, idx, pmsName: a.name, pmsDescription: '', origin: 'Comodidad de habitación', priceLabel: null, active: a.active, icon: a.icon };
      }
      return { key, source, refId: null, cfg, idx, pmsName: cfg?.name || 'Servicio informativo', pmsDescription: '', origin: 'Informativo', priceLabel: null, active: true, icon: null };
    };
    const rows: ServiceRow[] = [];
    of.services.items.forEach((cfg, idx) => {
      const r = row(cfg.source, cfg.refId, cfg.id, cfg, idx);
      if (r) rows.push(r);
    });
    const used = new Set(of.services.items.map((i) => i.id));
    for (const a of src.attributes) if (!used.has(`A:${a.id}`)) { const r = row('ATTRIBUTE', a.id, `A:${a.id}`, null, -1); if (r) rows.push(r); }
    for (const c of src.concepts) if (!used.has(`C:${c.id}`)) { const r = row('CONCEPT', c.id, `C:${c.id}`, null, -1); if (r) rows.push(r); }
    return rows;
  });
  readonly shownServices = computed(() => this.serviceRows().filter((r) => r.active && r.cfg?.visible).length);
  readonly serviceRow = computed(() => {
    const rows = this.serviceRows();
    return rows.find((r) => r.key === this.selectedService()) ?? rows[0] ?? null;
  });
  readonly groups = computed(() => [...new Set(this.serviceRows().map((r) => r.cfg?.group || this.defaultGroup(r)))]);

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    if (t && TABS.includes(t)) this.tab.set(t);
    this.store.load();
    this.store.loadOffersSource();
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
  sectionOn(key: 'promotions' | 'services'): boolean {
    return !!this.store.draft()?.sections.find((s) => s.key === key)?.enabled;
  }
  range(p: OffersSourcePromotion): string {
    const f = (d: string | null): string => (d ? d.split('-').reverse().join('/') : '…');
    return `${f(p.startsAt)} – ${f(p.endsAt)}`;
  }
  defaultGroup(r: ServiceRow): string {
    if (r.source === 'CONCEPT') return r.origin.split(' · ')[0] || 'Servicios';
    return r.source === 'ATTRIBUTE' ? 'Comodidades' : 'Servicios';
  }

  // ── Promotions ──
  setPromo<K extends keyof OfferPromotion>(id: string, field: K, value: OfferPromotion[K]): void {
    this.selectedPromo.set(id);
    this.store.updateOffers('promotions', (o) => {
      let it = o.promotions.items.find((x) => x.promotionId === id);
      if (!it) {
        it = { promotionId: id, published: false, featured: false, title: '', text: '', imageAssetId: null, cta: 'NONE', roomTypeId: null };
        o.promotions.items.push(it);
      }
      it[field] = value;
      if (field === 'cta' && value !== 'BOOKING') it.roomTypeId = null;
    });
  }
  movePromo(idx: number, dir: -1 | 1): void {
    this.store.updateOffers('promotions', (o) => {
      const j = idx + dir;
      if (idx < 0 || j < 0 || j >= o.promotions.items.length) return;
      [o.promotions.items[idx], o.promotions.items[j]] = [o.promotions.items[j], o.promotions.items[idx]];
    });
  }

  // ── Services ──
  setService<K extends keyof OfferService>(r: ServiceRow, field: K, value: OfferService[K]): void {
    this.selectedService.set(r.key);
    this.store.updateOffers('services', (o) => {
      let it = o.services.items.find((x) => x.id === r.key);
      if (!it) {
        it = { id: r.key, source: r.source, refId: r.refId, visible: false, featured: false, name: '', description: '', icon: '', imageAssetId: null, showPrice: false, group: '' };
        o.services.items.push(it);
      }
      it[field] = value;
    });
  }
  moveService(idx: number, dir: -1 | 1): void {
    this.store.updateOffers('services', (o) => {
      const j = idx + dir;
      if (idx < 0 || j < 0 || j >= o.services.items.length) return;
      [o.services.items[idx], o.services.items[j]] = [o.services.items[j], o.services.items[idx]];
    });
  }
  addCustom(): void {
    const id = `X:${newId('srv')}`;
    this.store.updateOffers('services', (o) => {
      o.services.items.unshift({ id, source: 'CUSTOM', refId: null, visible: true, featured: false, name: 'Nuevo servicio', description: '', icon: 'pi pi-check-circle', imageAssetId: null, showPrice: false, group: '' });
    });
    this.selectedService.set(id);
  }
  removeCustom(id: string): void {
    if (!window.confirm('¿Quitar este servicio informativo de la web?')) return;
    this.store.updateOffers('services', (o) => { o.services.items = o.services.items.filter((x) => x.id !== id); });
    this.selectedService.set(null);
  }
}
