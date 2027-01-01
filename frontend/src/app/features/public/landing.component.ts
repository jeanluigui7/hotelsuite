import { Component, HostListener, Input, OnDestroy, OnInit, computed, effect, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { PublicApiService, type PublicLanding, type PublicRoom } from './public-api.service';
import { BookingRequestComponent, type BookingPreset } from './booking-request.component';
import { WebTrackerService, type WebTrackType } from './web-tracker.service';
import {
  SERIF_FONTS, fontsHref, legacySiteConfig, mediaUrl,
  type PreviewMessage, type PublicAsset, type PublicBooking, type PublicPromotion, type PublicServices, type ResolvedCatalog, type ResolvedCategory, type SectionConfig, type SectionKey, type SiteConfig,
} from '../web/site-model';

/** Anchor ids (kept from the previous page so old links still work). */
const ANCHOR: Record<SectionKey, string> = {
  hero: 'top', about: 'nosotros', rooms: 'habitaciones', availability: 'disponibilidad', experiences: 'experiencias',
  services: 'servicios', promotions: 'promociones', club: 'club', testimonials: 'testimonios', location: 'ubicacion',
  contact: 'contacto', social: 'redes', footer: 'pie',
};
/** Fonts already loaded by index.html. */
const PRELOADED_FONTS = ['Poppins', 'Playfair Display', 'Inter'];
const FONTS_LINK_ID = 'web-public-fonts';

interface RenderSection extends SectionConfig { alt: boolean; empty: boolean }

/**
 * Public landing page. It renders ONLY the published web configuration (WEB · FASE 02); while nothing
 * is published it renders the equivalent of the previous page. In «vista previa» mode it renders the
 * editor draft received by postMessage from the PMS (same origin only) and never the published one.
 */
/** FASE 07 · sets (or removes, with '') a <meta name> tag for search engines. */
function setMeta(name: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!content) { el?.remove(); return; }
  if (!el) { el = document.createElement('meta'); el.name = name; document.head.appendChild(el); }
  el.content = content;
}

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [DecimalPipe, DatePipe, FormsModule, NgTemplateOutlet, ToggleSwitchModule, BookingRequestComponent],
  template: `
    @if (ready(); as d) {
      @if (statusScreen(); as st) {
        <!-- FASE 07 · web en mantenimiento o desactivada (Configuración) -->
        <main class="status-screen">
          <div class="st-card">
            @if (st.logo) { <img class="st-logo" [src]="st.logo" [alt]="st.name" /> }
            <p class="st-name">{{ st.name }}</p>
            @if (st.status === 'MAINTENANCE') {
              <h1><i class="pi pi-wrench"></i> Estamos actualizando nuestra web</h1>
              <p>{{ st.message || 'Volvemos muy pronto. Mientras tanto, escríbenos y te ayudamos con tu reserva.' }}</p>
              @if (st.wa) {
                <a class="st-btn" [href]="'https://wa.me/' + st.wa" target="_blank" rel="noopener" (click)="track('WHATSAPP_CLICK')"><i class="pi pi-whatsapp"></i> Escríbenos por WhatsApp</a>
              }
            } @else {
              <h1>Esta página no está disponible por ahora</h1>
              <p>Vuelve a intentarlo más tarde.</p>
            }
          </div>
        </main>
      } @else {
      <div class="site" [class]="'site ap-' + cfg().identity.appearance.toLowerCase()" [style]="vars()">
        <!-- NAVBAR -->
        <header class="nav">
          <div class="wrap nav-inner">
            <a class="logo" href="#top" (click)="go($event, 'hero')">
              @if (logo(); as l) { <img [src]="l" [alt]="brand()" /> }
              <span>{{ brand() }}</span>
            </a>
            <nav class="links" [class.open]="menuOpen()" aria-label="Menú principal">
              @for (n of navItems(); track n.id) {
                @if (n.type === 'SECTION') { <a [href]="'#' + anchor(n.target)" (click)="go($event, n.target)">{{ n.label }}</a> }
                @else { <a [href]="n.target" [attr.target]="n.newTab ? '_blank' : null" [attr.rel]="n.newTab ? 'noopener' : null">{{ n.label }}</a> }
              }
              @if (cfg().navigation.social.inHeader) {
                <span class="soc-inline">@for (s of socials(); track s.label) { <a [href]="s.url" target="_blank" rel="noopener" [attr.aria-label]="s.label"><i [class]="s.icon"></i></a> }</span>
              }
            </nav>
            @if (navItems().length) {
              <button type="button" class="burger" (click)="menuOpen.set(!menuOpen())" [attr.aria-expanded]="menuOpen()" aria-label="Abrir menú"><i class="pi" [class.pi-bars]="!menuOpen()" [class.pi-times]="menuOpen()"></i></button>
            }
          </div>
        </header>
        @if (pausedNotice(); as pm) {
          <div class="paused-bar" role="status"><i class="pi pi-calendar-times"></i> <span>{{ pm }}</span></div>
        }

        <ng-template #head let-s>
          @if (s.eyebrow && cfg().identity.appearance !== 'MINIMAL') { <div class="eyebrow">{{ s.eyebrow }}</div> }
          @if (s.title) { <h2 class="serif">{{ s.title }}</h2> }
          @if (s.subtitle) { <p class="muted lead">{{ s.subtitle }}</p> }
          @if (s.description) { <p class="desc">{{ s.description }}</p> }
        </ng-template>

        <ng-template #search>
          <div class="search">
            <div class="field"><label for="ci">Check-in</label><input id="ci" type="date" [(ngModel)]="checkIn" /></div>
            <div class="field"><label for="co">Check-out</label><input id="co" type="date" [(ngModel)]="checkOut" /></div>
            <div class="field"><label for="gu">Huéspedes</label>
              <select id="gu" [(ngModel)]="guests">
                <option [value]="1">1 Huésped</option>
                <option [value]="2">2 Huéspedes</option>
                <option [value]="3">3 Huéspedes</option>
                <option [value]="4">4+ Huéspedes</option>
              </select>
            </div>
            @if (bookingOn()) { <button class="btn-primary" (click)="openBooking({ from: checkIn, to: checkOut, guests: +guests })">Ver disponibilidad</button> }
            @else { <button class="btn-primary" (click)="consult()">Consultar</button> }
          </div>
        </ng-template>

        @if (detail(); as c) {
          <section class="section detail" id="categoria">
            <div class="wrap">
              <button type="button" class="back" (click)="closeCategory()"><i class="pi pi-arrow-left"></i> Todas las habitaciones</button>
              <div class="det-grid">
                <div class="det-media">
                  @if (galleryOf(c)[galleryIdx()]; as m) {
                    @if (m.kind === 'VIDEO') {
                      <video class="det-main" [src]="mediaSrc(m.video)" [poster]="mediaSrc(m.poster?.lg) || ''" controls playsinline preload="metadata"></video>
                    } @else {
                      <img class="det-main" [src]="mediaSrc(m.lg)" [attr.srcset]="srcset(m.id)" sizes="(max-width: 900px) 100vw, 60vw" [alt]="c.name" />
                    }
                  } @else {
                    <div class="det-main ph-ic"><i class="pi pi-image"></i></div>
                  }
                  @if (galleryOf(c).length > 1) {
                    <div class="det-thumbs" role="tablist" aria-label="Galería">
                      @for (m of galleryOf(c); track m.id; let i = $index) {
                        <button type="button" role="tab" [class.on]="i === galleryIdx()" [attr.aria-selected]="i === galleryIdx()" (click)="galleryIdx.set(i)" [attr.aria-label]="(m.kind === 'VIDEO' ? 'Video ' : 'Foto ') + (i + 1)">
                          @if (thumbSrc(m); as t) { <img [src]="t" alt="" loading="lazy" /> }
                          @if (m.kind === 'VIDEO') { <span class="vid"><i class="pi pi-play"></i></span> }
                        </button>
                      }
                    </div>
                  }
                </div>
                <div class="det-info">
                  @if (c.featured && cfg().identity.appearance !== 'MINIMAL') { <div class="eyebrow"><i class="pi pi-star-fill"></i> DESTACADA</div> }
                  <h1 class="serif">{{ c.name }}</h1>
                  @if (c.summary) { <p class="det-sum">{{ c.summary }}</p> }
                  @if (c.description) { <p class="desc left">{{ c.description }}</p> }
                  <div class="cap"><i class="pi pi-users"></i> Hasta {{ c.capacity }} persona{{ c.capacity === 1 ? '' : 's' }} · {{ c.roomsAvailable }} de {{ c.roomsTotal }} disponible{{ c.roomsTotal === 1 ? '' : 's' }} ahora</div>
                  @if (c.attributes.length) {
                    <div class="attrs">@for (a of c.attributes; track a.id) { <span class="chip-attr"><i [class]="a.icon || 'pi pi-check-circle'"></i> {{ a.name }}</span> }</div>
                  }
                  <div class="tarifas">
                    <div class="t-head"><i class="pi pi-wallet"></i> TARIFAS</div>
                    @for (rate of c.rates; track rate.id) {
                      <div class="t-row"><span>{{ rate.label }}</span><strong>{{ cur(d) }} {{ rate.price | number: '1.2-2' }}</strong></div>
                    } @empty { <div class="t-row"><span>Consultar tarifas</span></div> }
                  </div>
                  @if (bookable(c.id)) { <button class="btn-primary full" (click)="openBooking({ typeId: c.id })"><i class="pi pi-calendar-plus"></i> Solicitar reserva</button> }
                  @else { <button class="btn-primary full" (click)="reserveCategory(d, c.name)"><i class="pi pi-whatsapp"></i> Consultar disponibilidad</button> }
                </div>
              </div>

              @if (detailRooms().length) {
                <h2 class="serif sub-h">Habitaciones de esta categoría</h2>
                <div class="grid">
                  @for (r of detailRooms(); track r.id) {
                    <article class="room" [class.unavailable]="!r.available">
                      <div class="room-photo small" [class.has-img]="!!roomPhoto(r)">
                        @if (roomPhoto(r); as src) { <img class="room-img" [src]="src" alt="" loading="lazy" /> } @else { <i class="pi pi-image"></i> }
                        <span class="badge" [class.up]="r.available">{{ r.available ? '● Disponible' : 'No disponible' }}</span>
                        @if (r.featured) { <span class="feat"><i class="pi pi-star-fill"></i> Destacada</span> }
                      </div>
                      <div class="room-body">
                        <div class="room-no">N° {{ r.number }} · PISO {{ r.floor || '-' }}</div>
                        <h3>{{ r.name || 'Habitación ' + r.number }}</h3>
                        @if (r.description && r.description !== c.description && r.description !== c.summary) { <p class="room-desc">{{ r.description }}</p> }
                        @if (bookable(r.typeId)) { <button class="btn-primary full" (click)="openBooking({ typeId: r.typeId })">Solicitar reserva</button> }
                        @else if (r.available) { <button class="btn-primary full" (click)="reserve(d, r)">Reservar</button> }
                        @else { <button class="btn-disabled full" disabled>No disponible</button> }
                      </div>
                    </article>
                  }
                </div>
              }
            </div>
          </section>
        }

        @for (s of renderSections(); track s.key) {
          @switch (s.key) {
            @case ('hero') {
              <section id="top" class="hero" [class.has-media]="heroHasMedia()">
                @switch (heroMode()) {
                  @case ('IMAGE') { <img class="hero-media" [src]="img(cfg().hero.imageAssetId, 'lg')" [attr.srcset]="srcset(cfg().hero.imageAssetId)" sizes="100vw" alt="" /> }
                  @case ('VIDEO') {
                    <video class="hero-media" autoplay muted loop playsinline preload="auto" [muted]="true" [poster]="videoPoster() || ''" (loadedmetadata)="playMuted($event)" (error)="videoFailed.set(true)">
                      <source [src]="videoSrc()" [type]="videoMime()" (error)="videoFailed.set(true)" />
                    </video>
                  }
                  @case ('FALLBACK') { @if (videoPoster(); as p) { <img class="hero-media" [src]="p" alt="" /> } }
                  @case ('CAROUSEL') {
                    @for (id of cfg().hero.carouselAssetIds; track id; let i = $index) {
                      <img class="hero-media slide" [class.on]="i === slide()" [src]="img(id, 'lg')" [attr.srcset]="srcset(id)" sizes="100vw" alt="" [attr.loading]="i === 0 ? 'eager' : 'lazy'" />
                    }
                  }
                }
                <div class="hero-overlay" [style.background]="heroHasMedia() ? 'rgba(0,0,0,' + cfg().hero.overlay / 100 + ')' : null"></div>
                <div class="wrap hero-content">
                  <h1 class="serif">{{ cfg().hero.title || brand() }}</h1>
                  @if (cfg().hero.subtitle) { <p class="hero-sub strong">{{ cfg().hero.subtitle }}</p> }
                  @if (cfg().hero.welcome) { <p class="hero-sub">{{ cfg().hero.welcome }}</p> }
                  @if (cfg().hero.ctaEnabled && cfg().hero.ctaLabel) {
                    <div class="cta"><button class="btn-primary lg" (click)="cta()">{{ cfg().hero.ctaLabel }}</button></div>
                  }
                  @if (searchInHero()) { <ng-container [ngTemplateOutlet]="search" /> }
                </div>
                @if (cfg().hero.mediaType === 'CAROUSEL' && cfg().hero.carouselAssetIds.length > 1) {
                  <div class="dots">@for (id of cfg().hero.carouselAssetIds; track id; let i = $index) { <button type="button" [class.on]="i === slide()" (click)="slide.set(i)" [attr.aria-label]="'Imagen ' + (i + 1)"></button> }</div>
                }
              </section>
            }

            @case ('availability') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                <div class="wrap avail"><ng-container [ngTemplateOutlet]="search" /></div>
              </section>
            }

            @case ('about') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap about" [class.solo]="!s.mediaAssetIds.length">
                  <div class="about-text"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                  @if (s.mediaAssetIds.length) {
                    <div class="gallery" [class]="'gallery n' + min(s.mediaAssetIds.length, 4)">
                      @for (id of s.mediaAssetIds.slice(0, 4); track id) { <img [src]="img(id, 'md')" [attr.srcset]="srcset(id)" sizes="(max-width: 760px) 100vw, 50vw" alt="" loading="lazy" /> }
                    </div>
                  }
                </div>
                @if (s.empty) { <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'Escribe la descripción o agrega fotos de Nosotros.' }" /></div> }
              </section>
            }

            @case ('services') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center">
                  <ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" />
                  @if (webServices(); as ws) {
                    <!-- FASE 05: services chosen for the web, grouped -->
                    @for (g of ws.groups; track g.name) {
                      @if (ws.groups.length > 1) { <h3 class="svc-group serif">{{ g.name }}</h3> }
                      <div class="services rich">
                        @for (sv of g.items; track sv.id) {
                          <div class="service-card" [class.featured]="sv.featured">
                            @if (sv.imageAssetId && img(sv.imageAssetId, 'md'); as src) { <img class="svc-img" [src]="src" [attr.srcset]="srcset(sv.imageAssetId)" sizes="(max-width: 760px) 100vw, 25vw" alt="" loading="lazy" /> }
                            @else { <i [class]="sv.icon || 'pi pi-check-circle'"></i> }
                            <span>{{ sv.name }}</span>
                            @if (sv.description) { <p class="svc-desc">{{ sv.description }}</p> }
                            @if (sv.price !== null) { <small class="svc-price">{{ cur(d) }} {{ sv.price | number: '1.2-2' }}{{ sv.unit ? ' por ' + sv.unit : '' }}</small> }
                          </div>
                        }
                      </div>
                    } @empty { <p class="muted">Pronto publicaremos nuestros servicios.</p> }
                  } @else {
                    <div class="services">
                      @for (sv of d.services; track sv.name) {
                        <div class="service-card"><i [class]="sv.icon || 'pi pi-check-circle'"></i><span>{{ sv.name }}</span></div>
                      } @empty { <p class="muted">Pronto publicaremos nuestros servicios.</p> }
                    </div>
                  }
                </div>
              </section>
            }

            @case ('rooms') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                @if (catalog(); as cat) {
                  @if (s.roomsMode !== 'ROOMS') {
                    <div class="wrap cats">
                      @for (c of cat.categories; track c.id) {
                        <article class="cat" [class.featured]="c.featured">
                          <button type="button" class="cat-photo" (click)="openCategory(c.id)" [attr.aria-label]="'Ver ' + c.name">
                            @if (categoryCover(c); as src) { <img [src]="src" alt="" loading="lazy" /> } @else { <span class="ph-ic"><i class="pi pi-image"></i></span> }
                            @if (c.featured) { <span class="feat"><i class="pi pi-star-fill"></i> Destacada</span> }
                            @if (hasVideo(c.galleryAssetIds)) { <span class="has-vid"><i class="pi pi-video"></i> Video</span> }
                          </button>
                          <div class="cat-body">
                            <h3 class="serif">{{ c.name }}</h3>
                            @if (c.summary || c.description) { <p class="room-desc clamp">{{ c.summary || c.description }}</p> }
                            <div class="cap"><i class="pi pi-users"></i> Hasta {{ c.capacity }} persona{{ c.capacity === 1 ? '' : 's' }}</div>
                            @if (c.attributes.length) {
                              <div class="attrs">
                                @for (a of c.attributes.slice(0, 4); track a.id) { <span class="chip-attr"><i [class]="a.icon || 'pi pi-check-circle'"></i> {{ a.name }}</span> }
                                @if (c.attributes.length > 4) { <span class="chip-attr">+{{ c.attributes.length - 4 }}</span> }
                              </div>
                            }
                            <div class="cat-foot">
                              @if (c.priceFrom; as pf) {
                                <div class="from"><small>Desde</small><strong>{{ cur(d) }} {{ pf.price | number: '1.2-2' }}</strong><small>{{ pf.label }}</small></div>
                              } @else { <div class="from"><small>Consultar tarifas</small></div> }
                              <div class="cat-btns">
                                @if (bookable(c.id)) { <button class="btn-ghost" (click)="openCategory(c.id)">Ver detalle</button><button class="btn-primary" (click)="openBooking({ typeId: c.id })">Reservar</button> }
                                @else { <button class="btn-primary" (click)="openCategory(c.id)">Ver detalle</button> }
                              </div>
                            </div>
                          </div>
                        </article>
                      } @empty { <p class="muted center" style="grid-column:1/-1">Pronto publicaremos nuestras habitaciones.</p> }
                    </div>
                  }
                }
                @if (!catalog() || s.roomsMode !== 'CATEGORIES') {
                  <div class="wrap rooms-head">
                    <div class="count"><strong>{{ roomsList().length }}</strong> habitaciones · <strong class="ok">{{ availableCount() }} disponibles</strong></div>
                    <label class="only-avail"><p-toggleswitch [(ngModel)]="onlyAvailable" /><span>Solo disponibles</span></label>
                  </div>
                  <div class="wrap chips">
                    <button class="chip" [class.active]="typeFilter() === null" (click)="setType(null)">Todos los tipos</button>
                    @for (t of roomTypesList(); track t.id) { <button class="chip" [class.active]="typeFilter() === t.id" (click)="setType(t.id)">{{ t.name }}</button> }
                  </div>
                  <div class="wrap grid">
                    @for (r of filteredRooms(); track r.id) {
                      <article class="room" [class.unavailable]="!r.available">
                        <div class="room-photo" [class.has-img]="!!roomPhoto(r)">
                          @if (roomPhoto(r); as src) { <img class="room-img" [src]="src" alt="" loading="lazy" /> }
                          <span class="badge" [class.up]="r.available">{{ r.available ? '● Disponible' : 'No disponible' }}</span>
                          @if (r.featured) { <span class="feat"><i class="pi pi-star-fill"></i> Destacada</span> }
                          @if (!roomPhoto(r)) {
                            <i class="pi pi-image"></i>
                            <div class="photo-text serif">Imagen no disponible</div>
                            <div class="photo-sub">FOTOGRAFÍA PRÓXIMAMENTE</div>
                          }
                        </div>
                        <div class="room-body">
                          <div class="room-no">N° {{ r.number }} · PISO {{ r.floor || '-' }}</div>
                          <h3>{{ r.name || r.typeName }}</h3>
                          @if (r.name) { <div class="room-type">{{ r.typeName }}</div> }
                          @if (r.description) { <p class="room-desc">{{ r.description }}</p> }
                          @if (r.attributes.length) { <div class="chip-attr"><i class="pi pi-check-circle"></i> {{ r.attributes[0].name }}</div> }
                          <div class="cap"><i class="pi pi-users"></i> Capacidad: {{ r.capacity }} persona{{ r.capacity === 1 ? '' : 's' }}</div>
                          @if (r.rates.length) {
                            <div class="tarifas">
                              <div class="t-head"><i class="pi pi-wallet"></i> TARIFAS</div>
                              @for (rate of r.rates.slice(0, 2); track rate.label) {
                                <div class="t-row"><span>{{ rate.label }}</span><strong>{{ cur(d) }} {{ rate.price | number: '1.2-2' }}</strong></div>
                              }
                              @if (r.rates.length > 2) { <div class="t-more">+ {{ r.rates.length - 2 }} opciones más</div> }
                            </div>
                          }
                          @if (catalog()) { <button type="button" class="link-btn" (click)="openCategory(r.typeId)">Ver categoría</button> }
                          @if (bookable(r.typeId)) { <button class="btn-primary full" (click)="openBooking({ typeId: r.typeId })">Solicitar reserva</button> }
                          @else if (r.available) { <button class="btn-primary full" (click)="reserve(d, r)">Reservar</button> }
                          @else { <button class="btn-disabled full" disabled>No disponible</button> }
                        </div>
                      </article>
                    } @empty { <p class="muted center" style="grid-column:1/-1">No hay habitaciones que coincidan con el filtro.</p> }
                  </div>
                }
              </section>
            }

            @case ('experiences') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                <div class="wrap exps">
                  @for (it of validExperiences(s); track it.id) {
                    <article class="exp">
                      @if (it.assetId && assets()[it.assetId]) { <img [src]="img(it.assetId, 'md')" [attr.srcset]="srcset(it.assetId)" sizes="(max-width: 760px) 100vw, 33vw" alt="" loading="lazy" /> }
                      <div class="exp-body">@if (it.title) { <h3 class="serif">{{ it.title }}</h3> }@if (it.text) { <p>{{ it.text }}</p> }</div>
                    </article>
                  }
                </div>
                @if (s.empty) { <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'Agrega experiencias con su foto en Secciones › Experiencias.' }" /></div> }
              </section>
            }

            @case ('promotions') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                @if (s.mediaAssetIds.length) {
                  <div class="wrap banners">@for (id of s.mediaAssetIds.slice(0, 3); track id) { <img [src]="img(id, 'lg')" [attr.srcset]="srcset(id)" sizes="100vw" alt="" loading="lazy" /> }</div>
                }
                <div class="wrap promos">
                  @for (p of promotions(); track p.id) {
                    <article class="promo" [class.featured]="p.featured" [class.has-img]="!!p.imageAssetId">
                      @if (p.imageAssetId && img(p.imageAssetId, 'md'); as src) { <img class="promo-img" [src]="src" [attr.srcset]="srcset(p.imageAssetId)" sizes="(max-width: 760px) 100vw, 33vw" alt="" loading="lazy" /> }
                      <div class="promo-body">
                        @if (!p.imageAssetId) { <i class="pi pi-tag"></i> }
                        @if (p.benefits?.length) { <div class="promo-benefits">@for (b of p.benefits; track b) { <span>{{ b }}</span> }</div> }
                        <h3 class="serif">{{ p.name }}</h3>
                        @if (p.description) { <p>{{ p.description }}</p> }
                        @if (p.conditions?.length || p.schedule) {
                          <ul class="promo-cond">@for (c of p.conditions; track c) { <li>{{ c }}</li> } @if (p.schedule) { <li>{{ p.schedule }}</li> }</ul>
                        }
                        @if (p.code) { <small class="promo-code">Código: <b>{{ p.code }}</b></small> }
                        @if (p.endsAt) { <small>Vigente hasta el {{ p.endsAt | date: 'dd/MM/yyyy' }}</small> }
                        @if (p.benefits?.length) { <small class="promo-legal">Sujeto a condiciones; se confirma con recepción.</small> }
                        @if (p.cta === 'BOOKING' || p.cta === 'WHATSAPP') {
                          <button type="button" class="btn-primary promo-cta" (click)="promoAction(d, p)">
                            @if (p.cta === 'BOOKING' && bookingOn()) { <i class="pi pi-calendar-plus"></i> Solicitar reserva } @else { <i class="pi pi-whatsapp"></i> Consultar por WhatsApp }
                          </button>
                        }
                      </div>
                    </article>
                  }
                </div>
                @if (s.empty) { <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'No hay promociones activas con el canal Landing Page: la sección no se mostrará.' }" /></div> }
              </section>
            }

            @case ('club') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center"><ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" /></div>
                <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'Club RIZZOS preparado: no se publica en la web hasta autorizar la puesta en marcha de la fidelización.' }" /></div>
              </section>
            }

            @case ('testimonials') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center">
                  <ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" />
                  <div class="testimonials">
                    @for (t of validTestimonials(s); track t.id) {
                      <figure class="testi">
                        @if (t.rating) { <div class="stars" [attr.aria-label]="t.rating + ' de 5 estrellas'">{{ stars(t.rating) }}</div> }
                        <blockquote>“{{ t.text }}”</blockquote>
                        <figcaption class="who">{{ t.author }}<small>{{ t.source }}{{ t.date ? ' · ' + (t.date | date: 'MM/yyyy') : '' }}</small></figcaption>
                      </figure>
                    }
                  </div>
                </div>
                @if (s.empty) { <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'Sin testimonios reales (con autor y fuente): la sección no se mostrará.' }" /></div> }
              </section>
            }

            @case ('location') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center">
                  <ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" />
                  <p class="muted lead">{{ d.hotel.address || 'Consúltanos por nuestra dirección.' }}</p>
                  @if (!legacy() && d.hotel.mapsUrl) { <a class="btn-ghost" [href]="d.hotel.mapsUrl" target="_blank" rel="noopener"><i class="pi pi-map-marker"></i> Abrir en Google Maps</a> }
                </div>
                @if (s.showMap && mapUrl()) {
                  <div class="wrap map"><iframe [src]="mapUrl()" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Mapa de ubicación"></iframe></div>
                }
              </section>
            }

            @case ('contact') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center">
                  <ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" />
                  <div class="contact">
                    @if (legacy()) {
                      @if (d.hotel.phone) { <div class="c-item"><i class="pi pi-phone"></i> {{ d.hotel.phone }}</div> }
                    } @else {
                      @if (d.hotel.landline) { <a class="c-item" [href]="'tel:' + d.hotel.landline" (click)="track('PHONE_CLICK')"><i class="pi pi-phone"></i> {{ d.hotel.landline }}</a> }
                      @if (d.hotel.mobile) { <a class="c-item" [href]="'tel:' + d.hotel.mobile" (click)="track('PHONE_CLICK')"><i class="pi pi-mobile"></i> {{ d.hotel.mobile }}</a> }
                    }
                    @if (d.hotel.email) { <a class="c-item" [href]="'mailto:' + d.hotel.email"><i class="pi pi-envelope"></i> {{ d.hotel.email }}</a> }
                    @if (d.hotel.address) { <div class="c-item"><i class="pi pi-map-marker"></i> {{ d.hotel.address }}</div> }
                  </div>
                  @if (waNumber()) {
                    <button class="btn-primary" (click)="openWa('Hola, quisiera más información sobre el hospedaje.')"><i class="pi pi-whatsapp"></i> Escríbenos por WhatsApp</button>
                  }
                </div>
              </section>
            }

            @case ('social') {
              <section [id]="anchor(s.key)" class="section" [class.alt]="s.alt">
                <div class="wrap center">
                  <ng-container [ngTemplateOutlet]="head" [ngTemplateOutletContext]="{ $implicit: s }" />
                  <div class="socials">@for (n of socials(); track n.label) { <a class="soc" [href]="n.url" target="_blank" rel="noopener"><i [class]="n.icon"></i> {{ n.label }}</a> }</div>
                </div>
                @if (s.empty) { <div class="wrap"><ng-container [ngTemplateOutlet]="emptyPh" [ngTemplateOutletContext]="{ $implicit: 'El Hotel no tiene redes sociales configuradas: la sección no se mostrará.' }" /></div> }
              </section>
            }

            @case ('footer') {
              <footer class="footer">
                <div class="wrap">
                  @if (s.description) { <p class="foot-text">{{ s.description }}</p> }
                  @if (cfg().navigation.social.inFooter && socials().length) {
                    <div class="soc-inline foot">@for (n of socials(); track n.label) { <a [href]="n.url" target="_blank" rel="noopener" [attr.aria-label]="n.label"><i [class]="n.icon"></i></a> }</div>
                  }
                  <div>© {{ year }} {{ d.hotel.legalName || d.hotel.name }}. Todos los derechos reservados.</div>
                  @if (d.webState?.hasPrivacy && !preview) { <a class="foot-link" [href]="'/landing/' + branchId + '/privacidad'">Política de privacidad</a> }
                </div>
              </footer>
            }
          }
        }

        <ng-template #emptyPh let-msg>
          <div class="ph-empty"><i class="pi pi-eye-slash"></i> <span><b>Vista previa:</b> {{ msg }}</span></div>
        </ng-template>

        <!-- MÚSICA DE AMBIENTE: solo suena cuando el visitante pulsa el botón -->
        @if (music(); as mu) {
          <audio #bgm [src]="mu.src" [loop]="mu.loop" preload="none" (play)="musicOn.set(true)" (pause)="musicOn.set(false)" (ended)="musicOn.set(false)"></audio>
          <button type="button" class="music-float" [class.left]="mu.left" [class.stack]="mu.stack" (click)="toggleMusic(bgm, mu.volume)" [attr.aria-pressed]="musicOn()" [attr.aria-label]="musicOn() ? 'Pausar la música' : 'Reproducir música de ambiente'">
            <i class="pi" [class.pi-pause]="musicOn()" [class.pi-volume-up]="!musicOn()"></i><span>{{ mu.label }}</span>
          </button>
        }

        <!-- RESERVAS ONLINE (FASE 04): formulario de solicitud -->
        @if (bookingPreset(); as bp) {
          @if (booking(); as bk) {
            <app-booking-request [branchId]="branchId" [booking]="bk" [currency]="cur(d)" [preset]="bp" [preview]="preview" [waNumber]="waNumber()" [brand]="brand()" [privacyUrl]="d.webState?.hasPrivacy ? '/landing/' + branchId + '/privacidad' : null" (closed)="bookingPreset.set(null)" />
          }
        }
        <!-- WHATSAPP FLOTANTE -->
        @if (showWaFloat()) {
          <button class="wa-float" [class.left]="cfg().navigation.whatsapp.position === 'LEFT'" (click)="openWa(waFloatMessage())" aria-label="Escríbenos por WhatsApp">
            <i class="pi pi-whatsapp"></i>
          </button>
        }
      </div>
      }
    } @else if (notFound()) {
      <div class="loading">No encontramos esta página.</div>
    } @else {
      <div class="loading">{{ preview ? 'Preparando la vista previa…' : 'Cargando…' }}</div>
    }
  `,
  styles: [
    `
      :host { display: block; min-height: 100vh; background: #0b0b12; }
      .site {
        display: block; min-height: 100vh; background: var(--bg); color: var(--tx); font-family: var(--fb);
      }
      .serif { font-family: var(--fh); }
      .wrap { max-width: 1180px; margin: 0 auto; padding: 0 1.25rem; }
      .center { text-align: center; }
      .muted { color: var(--muted); }
      .eyebrow { color: var(--pr); letter-spacing: 0.28em; font-size: 0.78rem; font-weight: 700; margin-bottom: 0.5rem; }
      h2.serif { font-size: 2.4rem; margin: 0 0 0.5rem; font-weight: 600; text-wrap: balance; }
      .lead { max-width: 640px; margin: 0.5rem auto 0; }
      .desc { max-width: 68ch; margin: 1rem auto 0; color: var(--soft); line-height: 1.65; white-space: pre-line; }
      .btn-primary { background: var(--btn); color: var(--btn-tx); border: 0; border-radius: var(--br); padding: 0.8rem 1.8rem; font-weight: 600; cursor: pointer; font-size: 0.95rem; display: inline-flex; align-items: center; gap: 0.5rem; justify-content: center; transition: background 0.15s; font-family: inherit; }
      .btn-primary:hover { background: var(--btn-hover); }
      .btn-primary.lg { padding: 0.95rem 2.2rem; font-size: 1rem; }
      .btn-primary.full { width: 100%; }
      .btn-primary:focus-visible, .chip:focus-visible, .btn-ghost:focus-visible { outline: 2px solid var(--pr); outline-offset: 3px; }
      .btn-disabled { width: 100%; background: transparent; color: var(--muted); border: 1px solid var(--bd2); border-radius: var(--br); padding: 0.8rem; font-weight: 600; }
      .btn-ghost { display: inline-flex; gap: 0.45rem; align-items: center; margin-top: 1rem; color: var(--pr); border: 1px solid var(--bd2); border-radius: var(--br); padding: 0.6rem 1.2rem; text-decoration: none; font-weight: 600; font-size: 0.9rem; }

      /* NAVBAR */
      .nav { position: sticky; top: 0; z-index: 50; background: var(--nav-bg); backdrop-filter: blur(10px); border-bottom: 1px solid var(--bd); }
      .nav-inner { display: flex; align-items: center; justify-content: space-between; height: 64px; gap: 1rem; }
      .logo { display: flex; align-items: center; gap: 0.6rem; font-weight: 800; font-size: 1.1rem; color: var(--tx); text-decoration: none; letter-spacing: 0.06em; min-width: 0; }
      .logo span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .logo img { height: 34px; max-width: 140px; object-fit: contain; }
      .links { display: flex; gap: 1.6rem; align-items: center; }
      .links a { color: var(--soft); text-decoration: none; font-size: 0.95rem; }
      .links a:hover { color: var(--pr); }
      .soc-inline { display: inline-flex; gap: 0.8rem; }
      .burger { display: none; background: none; border: 1px solid var(--bd2); color: var(--tx); width: 40px; height: 40px; border-radius: 10px; cursor: pointer; font-size: 1.1rem; }

      /* HERO */
      .hero { position: relative; min-height: 78vh; display: flex; align-items: center; background: var(--hero-bg); overflow: hidden; }
      .hero-media { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .slide { opacity: 0; transition: opacity 1.2s ease; }
      .slide.on { opacity: 1; }
      .hero-overlay { position: absolute; inset: 0; background: radial-gradient(circle at 70% 30%, var(--glow), transparent 60%); }
      .hero-content { position: relative; z-index: 1; padding: 3rem 1.25rem; width: 100%; }
      .hero h1 { font-size: clamp(2.6rem, 6vw, 4.6rem); line-height: 1.05; margin: 0 0 1rem; color: var(--hero-title); font-weight: 600; text-wrap: balance; max-width: 18ch; }
      .hero-sub { font-size: 1.25rem; color: var(--hero-sub); margin: 0 0 2rem; max-width: 60ch; white-space: pre-line; }
      .hero-sub.strong { font-size: 1.4rem; margin-bottom: 0.8rem; color: var(--hero-title); }
      .hero.has-media h1, .hero.has-media .hero-sub.strong { color: #fff; }
      .hero.has-media .hero-sub { color: rgba(255, 255, 255, 0.86); }
      .cta { margin: -0.5rem 0 2rem; }
      .dots { position: absolute; bottom: 1.2rem; left: 50%; transform: translateX(-50%); display: flex; gap: 0.5rem; z-index: 2; }
      .dots button { width: 10px; height: 10px; border-radius: 50%; border: 0; background: rgba(255,255,255,0.45); cursor: pointer; padding: 0; }
      .dots button.on { background: #fff; }
      .search { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: flex-end; background: var(--search-bg); border: 1px solid var(--bd2); border-radius: var(--r); padding: 1rem; max-width: 860px; backdrop-filter: blur(6px); }
      .search .field { display: flex; flex-direction: column; gap: 0.3rem; flex: 1; min-width: 150px; }
      .search label { font-size: 0.75rem; color: var(--muted); }
      .search input, .search select { background: var(--input-bg); border: 1px solid var(--bd2); color: var(--tx); border-radius: 8px; padding: 0.6rem 0.7rem; font-size: 0.95rem; font-family: inherit; }
      .avail { display: flex; justify-content: center; margin-top: 2rem; }
      .avail .search { width: 100%; }

      /* SECTIONS */
      .section { padding: 4.5rem 0; }
      .section.alt { background: var(--alt); }

      /* NOSOTROS */
      .about { display: grid; grid-template-columns: 1fr 1fr; gap: 2.5rem; align-items: center; }
      .about.solo { grid-template-columns: 1fr; text-align: center; }
      .about:not(.solo) .lead, .about:not(.solo) .desc { margin-left: 0; }
      .gallery { display: grid; gap: 0.75rem; }
      .gallery.n2, .gallery.n4 { grid-template-columns: 1fr 1fr; }
      .gallery.n3 { grid-template-columns: 1fr 1fr; }
      .gallery.n3 img:first-child { grid-column: 1 / -1; }
      .gallery img { width: 100%; height: 100%; min-height: 160px; max-height: 360px; object-fit: cover; border-radius: var(--r); display: block; }

      /* SERVICIOS */
      .services { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1.25rem; margin-top: 2.5rem; }
      .service-card { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 2.2rem 1rem; display: flex; flex-direction: column; align-items: center; gap: 1rem; }
      .service-card i { font-size: 1.8rem; color: var(--pr); }
      .service-card span { font-size: 1.05rem; }
      .svc-group { margin: 2.2rem 0 0; font-size: 1.35rem; }
      .services.rich { margin-top: 1.2rem; display: flex; flex-wrap: wrap; justify-content: center; }
      .services.rich .service-card { flex: 1 1 230px; max-width: 300px; }
      .services.rich .service-card { padding: 1.6rem 1.1rem; text-align: center; }
      .service-card.featured { border-color: var(--pr); }
      .svc-img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; border-radius: calc(var(--r) * 0.7); }
      .svc-desc { margin: 0; color: var(--soft); font-size: 0.92rem; line-height: 1.5; }
      .svc-price { color: var(--pr); font-weight: 600; font-variant-numeric: tabular-nums; }

      /* ROOMS */
      .rooms-head { display: flex; align-items: center; justify-content: space-between; margin: 2rem auto 1rem; flex-wrap: wrap; gap: 1rem; }
      .count { color: var(--soft); } .count .ok { color: #34d399; }
      .only-avail { display: inline-flex; align-items: center; gap: 0.6rem; background: var(--sf); border: 1px solid var(--bd); border-radius: 999px; padding: 0.4rem 1rem; }
      .chips { display: flex; flex-wrap: wrap; gap: 0.6rem; margin-bottom: 1.5rem; }
      .chip { background: transparent; border: 1px solid var(--bd2); color: var(--soft); border-radius: 999px; padding: 0.55rem 1.3rem; cursor: pointer; font-size: 0.9rem; font-family: inherit; }
      .chip:hover { border-color: var(--pr); }
      .chip.active { background: var(--pr); border-color: var(--pr); color: var(--btn-tx); font-weight: 600; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1.5rem; }
      .room { background: var(--sf2); border: 1px solid var(--bd); border-radius: var(--r-lg); overflow: hidden; display: flex; flex-direction: column; }
      .room.unavailable { opacity: 0.72; }
      .room-photo { position: relative; height: 200px; background: var(--photo-bg); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.25rem; }
      .room-photo > .pi-image { font-size: 2.4rem; color: var(--photo-ic); }
      .photo-text { color: var(--photo-tx); font-size: 1.2rem; }
      .photo-sub { color: var(--photo-sub); font-size: 0.65rem; letter-spacing: 0.2em; }
      .badge { position: absolute; top: 0.85rem; right: 0.85rem; background: rgba(0,0,0,0.55); color: #cfd2da; border: 1px solid #3a3a48; padding: 0.3rem 0.8rem; border-radius: 999px; font-size: 0.8rem; }
      .badge.up { color: #34d399; border-color: #14633f; }
      .room-body { padding: 1.25rem; display: flex; flex-direction: column; gap: 0.5rem; flex: 1; }
      .room-no { color: var(--pr); font-size: 0.8rem; letter-spacing: 0.1em; }
      .room-body h3 { margin: 0; font-size: 1.35rem; }
      .room-desc { color: var(--muted); margin: 0; font-size: 0.92rem; }
      .chip-attr { display: inline-flex; align-items: center; gap: 0.4rem; background: var(--chip-bg); border: 1px solid var(--bd); border-radius: 999px; padding: 0.25rem 0.7rem; font-size: 0.8rem; color: var(--soft); width: fit-content; }
      .chip-attr i { color: #34d399; font-size: 0.8rem; }
      .cap { color: var(--pr); font-size: 0.9rem; display: flex; align-items: center; gap: 0.45rem; }
      .tarifas { background: var(--alt); border: 1px solid var(--bd); border-radius: 12px; padding: 0.85rem; margin-top: 0.4rem; }
      .t-head { color: var(--muted); font-size: 0.75rem; letter-spacing: 0.1em; display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.5rem; }
      .t-row { display: flex; justify-content: space-between; padding: 0.2rem 0; font-size: 0.95rem; font-variant-numeric: tabular-nums; }
      .t-more { color: var(--pr); font-size: 0.82rem; text-align: right; margin-top: 0.3rem; }
      .room-photo.has-img { background: #000; }
      .room-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .room-photo.small { height: 170px; }
      .room-type { color: var(--muted); font-size: 0.85rem; margin-top: -0.25rem; }
      .feat { position: absolute; top: 0.85rem; left: 0.85rem; background: var(--pr); color: var(--btn-tx); padding: 0.25rem 0.7rem; border-radius: 999px; font-size: 0.75rem; font-weight: 700; display: inline-flex; gap: 0.3rem; align-items: center; }
      .link-btn { background: none; border: 0; color: var(--pr); font: inherit; font-size: 0.85rem; cursor: pointer; padding: 0; text-align: left; width: fit-content; }
      .link-btn:hover { text-decoration: underline; }

      /* CATÁLOGO · CATEGORÍAS */
      .cats { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1.5rem; margin-top: 2.5rem; margin-bottom: 1rem; }
      .cat { background: var(--sf2); border: 1px solid var(--bd); border-radius: var(--r-lg); overflow: hidden; display: flex; flex-direction: column; }
      .cat.featured { border-color: color-mix(in srgb, var(--pr) 55%, var(--bd)); }
      .cat-photo { position: relative; aspect-ratio: 16 / 10; border: 0; padding: 0; cursor: pointer; background: var(--photo-bg); display: block; width: 100%; overflow: hidden; }
      .cat-photo img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.5s ease; }
      .cat-photo:hover img { transform: scale(1.04); }
      .cat-photo:focus-visible { outline: 2px solid var(--pr); outline-offset: -2px; }
      .ph-ic { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--photo-ic); font-size: 2.4rem; background: var(--photo-bg); }
      .has-vid { position: absolute; bottom: 0.75rem; right: 0.75rem; background: rgba(0,0,0,0.6); color: #fff; padding: 0.2rem 0.6rem; border-radius: 999px; font-size: 0.75rem; }
      .cat-body { padding: 1.25rem; display: flex; flex-direction: column; gap: 0.55rem; flex: 1; }
      .cat-body h3 { margin: 0; font-size: 1.5rem; font-weight: 600; }
      .clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
      .attrs { display: flex; flex-wrap: wrap; gap: 0.4rem; }
      .attrs .chip-attr i { color: var(--pr); }
      .cat-foot { margin-top: auto; padding-top: 0.6rem; display: flex; align-items: flex-end; justify-content: space-between; gap: 0.8rem; flex-wrap: wrap; }
      .from { display: flex; flex-direction: column; font-variant-numeric: tabular-nums; }
      .from small { color: var(--muted); font-size: 0.78rem; }
      .from strong { font-size: 1.35rem; color: var(--tx); }

      /* CATÁLOGO · DETALLE */
      .detail { padding-top: 2rem; }
      .back { background: none; border: 1px solid var(--bd2); color: var(--soft); border-radius: var(--br); padding: 0.5rem 1rem; cursor: pointer; font: inherit; font-size: 0.9rem; display: inline-flex; gap: 0.45rem; align-items: center; margin-bottom: 1.5rem; }
      .back:hover { border-color: var(--pr); color: var(--pr); }
      .det-grid { display: grid; grid-template-columns: 1.35fr 1fr; gap: 2rem; align-items: start; }
      .det-main { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; border-radius: var(--r-lg); display: block; background: #000; }
      .det-thumbs { display: flex; gap: 0.5rem; margin-top: 0.6rem; overflow-x: auto; padding-bottom: 0.2rem; }
      .det-thumbs button { position: relative; flex: none; width: 92px; height: 64px; border-radius: 10px; overflow: hidden; border: 2px solid transparent; padding: 0; cursor: pointer; background: var(--photo-bg); }
      .det-thumbs button.on { border-color: var(--pr); }
      .det-thumbs img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .det-thumbs .vid { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff; background: rgba(0,0,0,0.35); }
      .det-info { display: flex; flex-direction: column; gap: 0.8rem; }
      .det-info h1 { font-size: clamp(2rem, 4vw, 3rem); margin: 0; line-height: 1.1; font-weight: 600; text-wrap: balance; }
      .det-sum { font-size: 1.15rem; color: var(--soft); margin: 0; }
      .desc.left { margin: 0; }
      h2.serif.sub-h { font-size: 1.8rem; margin: 3rem 0 1.25rem; }

      /* MÚSICA */
      .cat-btns { display: flex; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; }
      .btn-ghost { background: transparent; color: var(--tx); border: 1px solid var(--bd2); border-radius: var(--br); padding: 0.6rem 1rem; font: inherit; font-weight: 600; cursor: pointer; }
      .btn-ghost:hover { border-color: var(--pr); color: var(--pr); }
      .music-float { position: fixed; bottom: 1.5rem; left: auto; right: 1.5rem; z-index: 60; display: inline-flex; align-items: center; gap: 0.5rem; height: 48px; padding: 0 1.1rem; border-radius: 999px; border: 1px solid var(--bd2); background: var(--sf); color: var(--tx); cursor: pointer; font: inherit; font-size: 0.9rem; box-shadow: 0 6px 18px rgba(0,0,0,0.3); }
      .music-float.left { right: auto; left: 1.5rem; }
      .music-float.stack { bottom: calc(1.5rem + 70px); }
      .music-float[aria-pressed='true'] { border-color: var(--pr); color: var(--pr); }
      .music-float:focus-visible { outline: 2px solid var(--pr); outline-offset: 3px; }

      /* EXPERIENCIAS */
      .exps { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1.5rem; margin-top: 2.5rem; }
      .exp { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r-lg); overflow: hidden; }
      .exp img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; display: block; }
      .exp-body { padding: 1.25rem; }
      .exp h3 { margin: 0 0 0.5rem; font-size: 1.35rem; }
      .exp p { margin: 0; color: var(--soft); line-height: 1.6; white-space: pre-line; }

      /* PROMOCIONES */
      .banners { display: grid; gap: 1rem; margin-top: 2rem; }
      .banners img { width: 100%; max-height: 380px; object-fit: cover; border-radius: var(--r-lg); display: block; }
      .promos { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1.25rem; margin-top: 2rem; }
      .promo { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 1.5rem; }
      .promo i { color: var(--pr); font-size: 1.3rem; }
      .promo h3 { margin: 0.6rem 0 0.4rem; font-size: 1.3rem; }
      .promo p { margin: 0 0 0.6rem; color: var(--soft); }
      .promo small { color: var(--muted); display: block; }
      .promo.has-img { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
      .promo.has-img .promo-body { padding: 1.3rem 1.5rem 1.5rem; }
      .promo.featured { border-color: var(--pr); box-shadow: 0 10px 30px rgba(0,0,0,0.18); }
      .promo-img { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; display: block; }
      .promo-body { display: flex; flex-direction: column; gap: 0.35rem; height: 100%; }
      .promo-benefits { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.3rem; }
      .promo-benefits span { background: var(--pr); color: var(--btn-tx, #fff); font-weight: 700; font-size: 0.85rem; padding: 0.2rem 0.6rem; border-radius: 999px; }
      .promo-cond { margin: 0 0 0.4rem; padding-left: 1.1rem; color: var(--soft); font-size: 0.88rem; display: flex; flex-direction: column; gap: 0.15rem; }
      .promo-code b { letter-spacing: 0.04em; }
      .promo-legal { font-style: italic; }
      .promo-cta { margin-top: auto; align-self: flex-start; }
      .promo .promo-cta i { color: inherit; font-size: 1rem; margin: 0; }
      .promo-cta:not(:first-child) { margin-top: 0.8rem; }

      /* TESTIMONIOS */
      .testimonials { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1.25rem; margin-top: 2.5rem; text-align: left; }
      .testi { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 1.5rem; margin: 0; }
      .stars { color: #f59e0b; margin-bottom: 0.5rem; letter-spacing: 2px; }
      .testi blockquote { color: var(--soft); font-style: italic; margin: 0; }
      .who { color: var(--pr); font-weight: 600; margin-top: 0.75rem; }
      .who small { display: block; color: var(--muted); font-weight: 400; font-size: 0.8rem; }

      /* UBICACIÓN */
      .map { margin-top: 2rem; border-radius: var(--r); overflow: hidden; border: 1px solid var(--bd); }
      .map iframe { width: 100%; height: 380px; border: 0; display: block; filter: grayscale(0.2) contrast(1.05); }

      /* CONTACTO / REDES */
      .contact { display: flex; flex-wrap: wrap; gap: 1.5rem; justify-content: center; margin: 2rem 0; }
      .c-item { display: flex; align-items: center; gap: 0.5rem; color: var(--soft); text-decoration: none; }
      .c-item i { color: var(--pr); }
      .socials { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.8rem; margin-top: 2rem; }
      .soc { display: inline-flex; align-items: center; gap: 0.5rem; padding: 0.7rem 1.3rem; border: 1px solid var(--bd2); border-radius: var(--br); color: var(--tx); text-decoration: none; }
      .soc i { color: var(--pr); }
      .soc-inline a { color: var(--soft); font-size: 1.05rem; }
      .soc-inline a:hover { color: var(--pr); }

      .foot-link { display: inline-block; margin-top: 0.5rem; color: inherit; text-decoration: underline; text-underline-offset: 3px; }
      .paused-bar { display: flex; gap: 0.5rem; align-items: center; justify-content: center; padding: 0.55rem 1rem; font-size: 0.9rem; background: var(--btn, #c8a15a); color: var(--btn-tx, #14110b); text-align: center; }
      .status-screen { min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; background: #0f1419; color: #ede8e0; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
      .st-card { max-width: 30rem; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 0.6rem; }
      .st-logo { max-height: 72px; max-width: 200px; object-fit: contain; }
      .st-name { margin: 0; font-size: 0.85rem; letter-spacing: 0.12em; text-transform: uppercase; color: #c8a15a; font-weight: 700; }
      .st-card h1 { margin: 0.2rem 0; font-size: 1.6rem; line-height: 1.25; text-wrap: balance; display: flex; gap: 0.5rem; align-items: center; justify-content: center; flex-wrap: wrap; }
      .st-card p { margin: 0; line-height: 1.55; color: #c9c3b8; }
      .st-btn { margin-top: 0.8rem; display: inline-flex; gap: 0.5rem; align-items: center; padding: 0.75rem 1.3rem; border-radius: 999px; background: #25d366; color: #06230f; font-weight: 700; text-decoration: none; }
      .st-btn:focus-visible { outline: 3px solid #ede8e0; outline-offset: 3px; }
      .footer { border-top: 1px solid var(--bd); padding: 1.5rem 0; color: var(--foot); text-align: center; font-size: 0.85rem; }
      .foot-text { margin: 0 auto 0.8rem; max-width: 70ch; color: var(--muted); white-space: pre-line; }
      .soc-inline.foot { justify-content: center; margin-bottom: 0.8rem; }

      .ph-empty { margin-top: 1.5rem; display: flex; gap: 0.6rem; align-items: center; justify-content: center; text-align: center; padding: 1rem; border: 1px dashed var(--bd2); border-radius: var(--r); color: var(--muted); font-size: 0.9rem; }

      /* WHATSAPP FLOAT */
      .wa-float { position: fixed; bottom: 1.5rem; right: 1.5rem; width: 58px; height: 58px; border-radius: 50%; background: #25d366; color: #fff; border: 0; font-size: 1.7rem; cursor: pointer; box-shadow: 0 6px 20px rgba(37,211,102,0.45); z-index: 60; display: flex; align-items: center; justify-content: center; }
      .wa-float.left { right: auto; left: 1.5rem; }
      .wa-float:hover { background: #1ebe5b; }

      .loading { min-height: 100vh; display: flex; align-items: center; justify-content: center; color: #9aa0ad; }

      /* Estilo visual */
      .ap-moderno h2.serif, .ap-moderno .hero h1 { font-weight: 700; letter-spacing: -0.02em; }
      .ap-moderno .eyebrow { letter-spacing: 0.14em; font-size: 0.72rem; }
      .ap-minimal .service-card, .ap-minimal .room, .ap-minimal .exp, .ap-minimal .promo, .ap-minimal .testi { border-color: transparent; }
      .ap-minimal .section { padding: 5.5rem 0; }

      @media (max-width: 760px) {
        .links { display: none; }
        .links.open { display: flex; position: absolute; top: 64px; left: 0; right: 0; flex-direction: column; gap: 0; background: var(--bg); border-bottom: 1px solid var(--bd); padding: 0.5rem 1.25rem 1rem; }
        .links.open a { padding: 0.75rem 0; border-bottom: 1px solid var(--bd); }
        .burger { display: inline-flex; align-items: center; justify-content: center; flex: none; }
        h2.serif { font-size: 1.9rem; }
        .section { padding: 3rem 0; }
        .grid { grid-template-columns: 1fr; }
        .about { grid-template-columns: 1fr; }
        .hero { min-height: 82vh; }
        .wa-float { bottom: 1rem; right: 1rem; }
        .wa-float.left { left: 1rem; }
        .det-grid { grid-template-columns: 1fr; }
        .cats { grid-template-columns: 1fr; }
        .music-float { bottom: 1rem; right: 1rem; }
        .music-float.left { left: 1rem; }
        .music-float.stack { bottom: calc(1rem + 70px); }
        .music-float span { display: none; }
        .music-float { width: 48px; padding: 0; justify-content: center; }
      }
      @media (prefers-reduced-motion: reduce) {
        .slide { transition: none; }
        .cat-photo img { transition: none; }
      }
    `,
  ],
})
export class LandingComponent implements OnInit, OnDestroy {
  @Input() branchId = '';
  /** Route data flag of /landing/:branchId/vista-previa. */
  @Input() preview = false;

  private readonly api = inject(PublicApiService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly tracker = inject(WebTrackerService);

  readonly data = signal<PublicLanding | null>(null);
  readonly notFound = signal(false);
  readonly previewMsg = signal<PreviewMessage | null>(null);
  readonly typeFilter = signal<string | null>(null);
  readonly menuOpen = signal(false);
  readonly slide = signal(0);
  readonly videoFailed = signal(false);
  /** Category shown in detail (?categoria=<id>). */
  readonly detailId = signal<string | null>(null);
  readonly galleryIdx = signal(0);
  readonly musicOn = signal(false);
  private scrolledToHash = false;
  onlyAvailable = false;
  readonly year = new Date().getFullYear();
  private readonly reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  private timer: ReturnType<typeof setInterval> | null = null;
  private originalTitle = '';
  private originalFavicon: string | null = null;

  checkIn = '';
  checkOut = '';
  guests = 2;

  /** Page data is ready (in preview mode, also the draft from the editor). */
  readonly ready = computed(() => {
    const d = this.data();
    if (!d) return null;
    if (this.preview && !this.previewMsg()) return null;
    return d;
  });

  /** Nothing published and not previewing → render the previous page. */
  readonly legacy = computed(() => !this.preview && !this.data()?.web?.site);

  readonly cfg = computed<SiteConfig>(() => {
    const p = this.previewMsg();
    if (this.preview && p) return p.site;
    const d = this.data();
    return d?.web?.site ?? legacySiteConfig(d?.hotel.name ?? '', d?.hotel.welcome);
  });
  readonly assets = computed<Record<string, PublicAsset>>(() => (this.preview ? this.previewMsg()?.assets : this.data()?.web?.assets) ?? {});
  readonly promotions = computed<PublicPromotion[]>(() => (this.preview ? this.previewMsg()?.promotions : this.data()?.web?.promotions) ?? []);
  /** FASE 05 · services chosen for the web (null = the usual list from the PMS). */
  readonly webServices = computed<PublicServices | null>(() => (this.preview ? this.previewMsg()?.services : this.data()?.web?.services) ?? null);

  // ── FASE 03 · Catálogo (resolved on the server: only what is sold on the web) ──
  readonly catalog = computed<ResolvedCatalog | null>(() => (this.preview ? this.previewMsg()?.catalog : this.data()?.web?.catalog) ?? null);
  /** FASE 04 · online booking rules (published, or the draft in the preview). */
  readonly booking = computed<PublicBooking | null>(() => (this.preview ? this.previewMsg()?.booking : this.data()?.web?.booking) ?? null);
  readonly bookingOn = computed(() => this.booking()?.mode === 'REQUEST');
  private readonly bookableIds = computed(() => new Set((this.booking()?.mode === 'REQUEST' ? this.booking()!.categories : []).map((c) => c.id)));
  /** Open request form (null = closed). */
  readonly bookingPreset = signal<BookingPreset | null>(null);
  /** Rooms shown by the room grid: the catalog when there is one, otherwise the usual list. */
  readonly roomsList = computed<PublicRoom[]>(() => {
    const c = this.catalog();
    if (!c) return this.data()?.rooms ?? [];
    return c.rooms.map((r) => ({
      id: r.id, number: r.number, floor: r.floor, available: r.available, typeId: r.typeId, typeName: r.typeName,
      description: r.description || null, capacity: r.capacity, attributes: r.attributes, rates: r.rates,
      name: r.name, featured: r.featured, galleryAssetIds: r.galleryAssetIds,
    }));
  });
  readonly roomTypesList = computed(() => {
    const c = this.catalog();
    return c ? c.categories.map((k) => ({ id: k.id, name: k.name })) : this.data()?.roomTypes ?? [];
  });
  readonly availableCount = computed(() => this.roomsList().filter((r) => r.available).length);
  readonly detail = computed<ResolvedCategory | null>(() => {
    const id = this.detailId();
    return id ? this.catalog()?.categories.find((c) => c.id === id) ?? null : null;
  });
  readonly detailRooms = computed(() => {
    const c = this.detail();
    return c ? this.roomsList().filter((r) => r.typeId === c.id) : [];
  });
  /** In the category detail only the footer follows. */
  readonly renderSections = computed<RenderSection[]>(() => (this.detail() ? this.sections().filter((s) => s.key === 'footer') : this.sections()));

  /** Background music button (never plays by itself). */
  readonly music = computed(() => {
    if (this.legacy()) return null;
    const m = this.cfg().navigation.music;
    const a = m?.enabled && m.assetId ? this.assets()[m.assetId] : undefined;
    if (!a || a.kind !== 'AUDIO' || !a.audio) return null;
    const wa = this.cfg().navigation.whatsapp;
    return {
      src: mediaUrl(a.audio) ?? '', loop: m.loop, volume: m.volume, label: m.label || 'Música',
      left: m.position === 'LEFT', stack: this.showWaFloat() && wa.position === m.position,
    };
  });

  readonly brand = computed(() => this.cfg().identity.displayName || this.data()?.hotel.name || '');
  readonly logo = computed(() => {
    const id = this.cfg().identity;
    if (id.logoMode === 'HOTEL') return this.data()?.hotel.logoUrl ?? null;
    if (id.logoMode === 'ASSET' && id.logoAssetId) return this.img(id.logoAssetId, 'sm');
    return null;
  });

  readonly socials = computed(() => {
    const h = this.data()?.hotel;
    if (!h || this.legacy()) return [];
    const norm = (u: string | null | undefined): string | null => {
      const v = (u ?? '').trim();
      if (!v) return null;
      return /^https?:\/\//i.test(v) ? v : `https://${v.replace(/^\/+/, '')}`;
    };
    return [
      { label: 'Facebook', icon: 'pi pi-facebook', url: norm(h.facebook) },
      { label: 'Instagram', icon: 'pi pi-instagram', url: norm(h.instagram) },
      { label: 'TikTok', icon: 'pi pi-tiktok', url: norm(h.tiktok) },
      { label: 'Sitio web', icon: 'pi pi-globe', url: norm(h.website) },
    ].filter((s): s is { label: string; icon: string; url: string } => !!s.url);
  });

  readonly heroHasMedia = computed(() => this.heroMode() !== 'NONE');
  /** What the hero background actually shows (video falls back to its image). */
  readonly heroMode = computed<'NONE' | 'IMAGE' | 'VIDEO' | 'FALLBACK' | 'CAROUSEL'>(() => {
    const h = this.cfg().hero;
    const a = this.assets();
    if (h.mediaType === 'IMAGE') return h.imageAssetId && a[h.imageAssetId] ? 'IMAGE' : 'NONE';
    if (h.mediaType === 'CAROUSEL') return h.carouselAssetIds.some((id) => a[id]) ? 'CAROUSEL' : 'NONE';
    if (h.mediaType === 'VIDEO') {
      const v = h.videoAssetId ? a[h.videoAssetId] : undefined;
      if (v?.video && !this.videoFailed() && !this.reducedMotion) return 'VIDEO';
      return this.videoPoster() ? 'FALLBACK' : 'NONE';
    }
    return 'NONE';
  });
  readonly videoSrc = computed(() => {
    const id = this.cfg().hero.videoAssetId;
    return id ? mediaUrl(this.assets()[id]?.video) ?? '' : '';
  });
  readonly videoMime = computed(() => {
    const id = this.cfg().hero.videoAssetId;
    return (id && this.assets()[id]?.mime) || 'video/mp4';
  });
  readonly videoPoster = computed(() => {
    const h = this.cfg().hero;
    if (h.fallbackAssetId && this.assets()[h.fallbackAssetId]) return this.img(h.fallbackAssetId, 'lg');
    const v = h.videoAssetId ? this.assets()[h.videoAssetId] : undefined;
    return mediaUrl(v?.poster?.lg ?? null);
  });

  readonly searchInHero = computed(() => {
    const av = this.cfg().sections.find((s) => s.key === 'availability');
    return !!av?.enabled && av.embedInHero;
  });

  /** Sections to render, in order. Published page hides empty ones; the preview shows a placeholder. */
  readonly sections = computed<RenderSection[]>(() => {
    const cfg = this.cfg();
    const d = this.data();
    const legacyAlt = new Set<SectionKey>(['rooms', 'location']);
    const heroOn = cfg.sections.some((s) => s.key === 'hero' && s.enabled);
    const out: RenderSection[] = [];
    let n = 0;
    for (const s of cfg.sections) {
      if (!s.enabled) continue;
      if (s.key === 'availability' && s.embedInHero && heroOn) continue;
      if (s.key === 'club' && !this.preview) continue; // the Club is not published yet
      const empty = this.isEmpty(s, d);
      if (empty && !this.preview) continue;
      const alt = s.key === 'hero' || s.key === 'footer' ? false : this.legacy() ? legacyAlt.has(s.key) : n++ % 2 === 1;
      out.push({ ...s, alt, empty });
    }
    return out;
  });

  readonly navItems = computed(() => {
    const rendered = new Set(this.sections().map((s) => s.key));
    if (this.searchInHero()) rendered.add('availability');
    return this.cfg().navigation.items.filter((n) => n.visible && (n.type === 'URL' || rendered.has(n.target as SectionKey)));
  });

  readonly filteredRooms = computed<PublicRoom[]>(() => {
    const d = this.data();
    if (!d) return [];
    let rooms = this.roomsList();
    const t = this.typeFilter();
    if (t) rooms = rooms.filter((r) => r.typeId === t);
    if (this.onlyAvailable) rooms = rooms.filter((r) => r.available);
    return rooms;
  });

  readonly mapUrl = computed<SafeResourceUrl | null>(() => {
    const addr = this.data()?.hotel.address;
    if (!addr) return null;
    return this.sanitizer.bypassSecurityTrustResourceUrl(`https://www.google.com/maps?q=${encodeURIComponent(addr)}&output=embed`);
  });

  /** Before FASE 02 the page used the legacy phone; the published page uses the Hotel WhatsApp. */
  readonly waNumber = computed<string | null>(() => {
    const h = this.data()?.hotel;
    const raw = this.legacy() ? h?.phone : h?.whatsapp || h?.mobile || h?.phone;
    if (!raw) return null;
    let digits = raw.replace(/\D/g, '');
    if (digits.length === 9) digits = '51' + digits; // móvil Perú sin código de país
    return digits.length >= 9 ? digits : null;
  });
  /** FASE 07 · maintenance / off screen (never in the editor preview). */
  readonly statusScreen = computed(() => {
    const d = this.data();
    const st = d?.webState;
    if (this.preview || !d || !st || st.status === 'ONLINE') return null;
    let wa = (d.hotel.whatsapp ?? '').replace(/\D/g, '');
    if (wa.length === 9) wa = '51' + wa;
    const logo = d.hotel.logoUrl && /^(https?:|\/|data:image\/)/.test(d.hotel.logoUrl) ? d.hotel.logoUrl : null;
    return { status: st.status, message: st.message, name: d.hotel.name, logo, wa: wa.length >= 9 ? wa : null };
  });
  /** FASE 07 · online requests paused from Configuración: the page consults by WhatsApp. */
  readonly pausedNotice = computed(() => {
    const st = this.data()?.webState;
    if (this.preview || !st?.bookingPaused) return null;
    return st.bookingPausedMessage || 'Por ahora atendemos las reservas por WhatsApp. ¡Escríbenos!';
  });
  readonly showWaFloat = computed(() => !!this.waNumber() && this.cfg().navigation.whatsapp.enabled);
  readonly waFloatMessage = computed(() => this.cfg().navigation.whatsapp.message || 'Hola, quisiera información sobre disponibilidad.');

  /** Theme as CSS variables. The legacy page keeps its exact previous colors. */
  readonly vars = computed<Record<string, string>>(() => {
    const c = this.cfg();
    const fam = (f: string): string => `'${f}', ${(SERIF_FONTS as readonly string[]).includes(f) ? 'Georgia, serif' : '-apple-system, system-ui, sans-serif'}`;
    if (this.legacy()) {
      return {
        '--bg': '#0b0b12', '--tx': '#e6e6ec', '--muted': '#9aa0ad', '--soft': '#cfd2da', '--pr': '#ec4899',
        '--sf': '#15151f', '--sf2': '#13131c', '--alt': '#0e0e16', '--bd': '#20202c', '--bd2': '#2a2a3a', '--chip-bg': '#1b1b26',
        '--btn': '#ec4899', '--btn-hover': '#db2777', '--btn-tx': '#fff', '--hero-title': '#fbeff5', '--hero-sub': '#c8b6c5',
        '--hero-bg': 'linear-gradient(135deg, #1a1326 0%, #0b0b12 55%, #14101c 100%)', '--glow': 'rgba(236, 72, 153, 0.18)',
        '--nav-bg': 'rgba(11, 11, 18, 0.85)', '--search-bg': 'rgba(20, 20, 30, 0.75)', '--input-bg': '#0e0e16', '--foot': '#6b7280',
        '--photo-bg': 'linear-gradient(135deg, #241420, #14101a)', '--photo-ic': '#46303f', '--photo-tx': '#c9b3c1', '--photo-sub': '#7a4a63',
        '--fh': fam('Playfair Display'), '--fb': fam('Inter'), '--r': '16px', '--r-lg': '18px', '--br': '999px',
      };
    }
    const k = c.identity.colors;
    const mix = (a: string, pct: number, b: string): string => `color-mix(in srgb, ${a} ${pct}%, ${b})`;
    const r = { RECTO: ['4px', '4px'], SUAVE: ['16px', '18px'], REDONDEADO: ['22px', '26px'] }[c.identity.radius];
    return {
      '--bg': k.background, '--tx': k.text, '--muted': mix(k.text, 62, k.background), '--soft': mix(k.text, 84, k.background), '--pr': k.primary,
      '--sf': k.surface, '--sf2': k.surface, '--alt': mix(k.surface, 45, k.background), '--bd': mix(k.text, 10, k.surface), '--bd2': mix(k.text, 18, k.surface),
      '--chip-bg': mix(k.text, 6, k.surface),
      '--btn': k.button, '--btn-hover': mix(k.button, 84, k.text), '--btn-tx': k.buttonText, '--hero-title': k.text, '--hero-sub': mix(k.text, 74, k.background),
      '--hero-bg': `linear-gradient(135deg, ${mix(k.primary, 14, k.background)} 0%, ${k.background} 55%, ${mix(k.secondary, 12, k.background)} 100%)`,
      '--glow': mix(k.primary, 20, 'transparent'), '--nav-bg': mix(k.background, 86, 'transparent'), '--search-bg': mix(k.surface, 80, 'transparent'),
      '--input-bg': mix(k.background, 70, k.surface), '--foot': mix(k.text, 50, k.background),
      '--photo-bg': `linear-gradient(135deg, ${mix(k.secondary, 30, k.surface)}, ${mix(k.primary, 18, k.surface)})`, '--photo-ic': mix(k.text, 30, k.surface),
      '--photo-tx': mix(k.text, 75, k.surface), '--photo-sub': mix(k.primary, 70, k.surface),
      '--fh': fam(c.identity.fonts.heading), '--fb': fam(c.identity.fonts.body), '--r': r[0], '--r-lg': r[1],
      '--br': { PILL: '999px', REDONDEADO: '10px', RECTO: '3px' }[c.identity.buttonShape],
    };
  });

  constructor() {
    // Fonts, tab title and favicon follow the published (or previewed) identity.
    effect(() => {
      if (!this.ready() || this.legacy()) return;
      const id = this.cfg().identity;
      const needed = [id.fonts.heading, id.fonts.body].filter((f) => !PRELOADED_FONTS.includes(f));
      let link = document.getElementById(FONTS_LINK_ID) as HTMLLinkElement | null;
      if (needed.length) {
        if (!link) {
          link = document.createElement('link');
          link.id = FONTS_LINK_ID;
          link.rel = 'stylesheet';
          document.head.appendChild(link);
        }
        const href = fontsHref(needed);
        if (link.href !== href) link.href = href;
      }
      const seo = this.cfg().seo;
      document.title = (!this.preview && seo?.title) || this.brand();
      if (!this.preview) {
        setMeta('description', seo?.description || this.cfg().hero.subtitle || '');
        setMeta('robots', seo && !seo.allowIndexing ? 'noindex, nofollow' : '');
      }
      const fav = id.faviconAssetId ? this.img(id.faviconAssetId, 'sm') : null;
      const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (icon && fav) icon.href = fav;
    });
    // Carousel autoplay (not when the visitor asked for reduced motion).
    effect((onCleanup) => {
      const h = this.cfg().hero;
      if (h.mediaType !== 'CAROUSEL' || h.carouselAssetIds.length < 2 || this.reducedMotion) return;
      const t = setInterval(() => this.slide.update((i) => (i + 1) % h.carouselAssetIds.length), h.carouselIntervalSec * 1000);
      onCleanup(() => clearInterval(t));
    });
  }

  ngOnInit(): void {
    this.originalTitle = document.title;
    this.originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.getAttribute('href') ?? null;
    if (!this.branchId) return;
    this.route.queryParamMap.subscribe((q) => {
      const id = q.get('categoria');
      if (id !== this.detailId()) { this.detailId.set(id); this.galleryIdx.set(0); }
      if (id) this.track('CATEGORY_VIEW', { roomTypeId: id }, id);
    });
    this.api.landing(this.branchId).subscribe({
      next: (res) => { this.data.set(res.data); this.scrollToHashSoon(); this.track('PAGE_VIEW', {}, 'page'); },
      error: () => this.notFound.set(true),
    });
    if (this.preview && window.parent !== window) {
      window.parent.postMessage({ type: 'rizzos-web-preview-ready' }, window.location.origin);
    }
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    document.getElementById(FONTS_LINK_ID)?.remove();
    if (this.originalTitle) document.title = this.originalTitle;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon && this.originalFavicon) icon.setAttribute('href', this.originalFavicon);
    setMeta('description', '');
    setMeta('robots', '');
  }

  /** Draft sent by the editor (preview mode only, same origin only). */
  @HostListener('window:message', ['$event'])
  onMessage(ev: MessageEvent): void {
    if (!this.preview || ev.origin !== window.location.origin) return;
    const msg = ev.data as PreviewMessage | null;
    if (msg?.type !== 'rizzos-web-preview' || !msg.site) return;
    this.videoFailed.set(false);
    if (this.slide() >= (msg.site.hero.carouselAssetIds.length || 1)) this.slide.set(0);
    // A different background audio stops the current one.
    if (this.previewMsg()?.site.navigation.music?.assetId !== msg.site.navigation.music?.assetId) this.musicOn.set(false);
    this.previewMsg.set(msg);
    this.scrollToHashSoon();
  }

  /** Opening the page at #habitaciones (links, redirect from /habitaciones, preview of the catalog). */
  private scrollToHashSoon(): void {
    if (this.scrolledToHash) return;
    const hash = window.location.hash.replace('#', '');
    if (!hash) return;
    this.scrolledToHash = true;
    setTimeout(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }), 350);
  }

  private isEmpty(s: SectionConfig, d: PublicLanding | null): boolean {
    switch (s.key) {
      case 'about': return !s.description.trim() && !s.mediaAssetIds.some((id) => this.assets()[id]);
      case 'experiences': return !this.validExperiences(s).length;
      case 'testimonials': return !this.validTestimonials(s).length;
      case 'promotions': return !this.promotions().length;
      case 'social': return !this.socials().length;
      case 'club': return true;
      case 'services': { const ws = this.webServices(); return !!ws && !ws.groups.length; }
      case 'rooms': { const c = this.catalog(); return !!c && !c.categories.length; }
      default: return !d;
    }
  }

  validExperiences(s: SectionConfig): SectionConfig['items'] {
    return s.items.filter((it) => it.title.trim() || it.text.trim());
  }
  validTestimonials(s: SectionConfig): SectionConfig['items'] {
    return s.items.filter((it) => it.text.trim() && it.author.trim() && it.source.trim());
  }
  stars(n: number): string {
    return '★'.repeat(n) + '☆'.repeat(5 - n);
  }
  min(a: number, b: number): number {
    return Math.min(a, b);
  }
  anchor(key: string): string {
    return ANCHOR[key as SectionKey] ?? key;
  }
  img(id: string | null, size: 'lg' | 'md' | 'sm'): string | null {
    if (!id) return null;
    const a = this.assets()[id];
    return a ? mediaUrl(a[size] ?? a.lg) : null;
  }
  srcset(id: string | null): string | null {
    if (!id) return null;
    const a = this.assets()[id];
    if (!a?.sm || !a.md || !a.lg) return null;
    return `${mediaUrl(a.sm)} 480w, ${mediaUrl(a.md)} 1200w, ${mediaUrl(a.lg)} 2400w`;
  }

  playMuted(ev: Event): void {
    const v = ev.target as HTMLVideoElement;
    v.muted = true;
    void v.play().catch(() => this.videoFailed.set(true));
  }

  go(ev: Event, key: string): void {
    ev.preventDefault();
    this.menuOpen.set(false);
    document.getElementById(this.anchor(key))?.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }

  cta(): void {
    const t = this.cfg().hero.ctaTarget;
    if (t.type === 'SECTION') {
      document.getElementById(this.anchor(t.value))?.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth' });
    } else if (t.type === 'WHATSAPP') {
      this.openWa(this.waFloatMessage());
    } else if (t.value) {
      window.open(t.value, /^https?:\/\//i.test(t.value) ? '_blank' : '_self', 'noopener');
    }
  }

  // ── Catálogo ──
  openCategory(id: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { categoria: id }, queryParamsHandling: 'merge' });
    window.scrollTo({ top: 0 });
  }
  closeCategory(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { categoria: null }, queryParamsHandling: 'merge' }).then(() => {
      setTimeout(() => document.getElementById(this.anchor('rooms'))?.scrollIntoView({ block: 'start' }), 60);
    });
  }
  /** Cover + gallery of a category, without repeats, only files that exist. */
  galleryOf(c: ResolvedCategory): PublicAsset[] {
    const ids = [...new Set([c.coverAssetId, ...c.galleryAssetIds].filter((x): x is string => !!x))];
    return ids.map((id) => this.assets()[id]).filter((a): a is PublicAsset => !!a && a.kind !== 'AUDIO');
  }
  categoryCover(c: ResolvedCategory): string | null {
    const first = this.galleryOf(c)[0];
    return first ? this.thumbSrc(first, 'md') : null;
  }
  /** Photo of a room card: its own gallery, otherwise its category cover. */
  roomPhoto(r: PublicRoom): string | null {
    const own = (r.galleryAssetIds ?? []).map((id) => this.assets()[id]).find((a) => !!a && a.kind !== 'AUDIO');
    if (own) return this.thumbSrc(own, 'md');
    const cat = this.catalog()?.categories.find((c) => c.id === r.typeId);
    return cat ? this.categoryCover(cat) : null;
  }
  hasVideo(ids: string[]): boolean {
    return ids.some((id) => this.assets()[id]?.kind === 'VIDEO');
  }
  thumbSrc(a: PublicAsset, size: 'md' | 'sm' = 'sm'): string | null {
    return a.kind === 'VIDEO' ? mediaUrl(a.poster?.[size] ?? null) : mediaUrl(a[size] ?? a.lg);
  }
  mediaSrc(p: string | null | undefined): string | null {
    return mediaUrl(p ?? null);
  }
  bookable(typeId: string): boolean {
    return this.bookableIds().has(typeId);
  }
  openBooking(preset: BookingPreset): void {
    this.bookingPreset.set(preset);
  }
  /** FASE 05 · promotion button: booking form (tagged with the promotion) or WhatsApp. */
  promoAction(d: PublicLanding, p: PublicPromotion): void {
    this.track('PROMO_CLICK', { promotionId: p.id });
    if (p.cta === 'BOOKING' && this.bookingOn()) {
      const typeId = p.roomTypeId && this.bookable(p.roomTypeId) ? p.roomTypeId : null;
      this.openBooking({ typeId, promotionId: p.id, promotionName: p.name });
      return;
    }
    this.openWa(`Hola, quisiera información sobre la promoción «${p.name}» en ${this.brand() || d.hotel.name}.`);
  }
  reserveCategory(d: PublicLanding, name: string): void {
    this.openWa(`Hola, quisiera consultar disponibilidad para ${name} en ${this.brand() || d.hotel.name}.`);
  }
  /** Plays/pauses the background music. It only ever starts from this click. */
  toggleMusic(a: HTMLAudioElement, volume: number): void {
    if (a.paused) {
      a.volume = Math.min(1, Math.max(0.05, volume / 100));
      void a.play().catch(() => this.musicOn.set(false));
    } else {
      a.pause();
    }
  }

  setType(id: string | null): void {
    this.typeFilter.set(id);
  }

  cur(d: PublicLanding): string {
    return d.hotel.currency === 'PEN' ? 'S/' : d.hotel.currency;
  }

  // ── WhatsApp ──
  reserve(d: PublicLanding, r: PublicRoom): void {
    this.openWa(`Hola, quiero reservar la habitación N° ${r.number} (${r.typeName}) en ${this.brand() || d.hotel.name}.`);
  }
  consult(): void {
    const parts = ['Hola, quisiera consultar disponibilidad'];
    if (this.checkIn) parts.push(`del ${this.checkIn}`);
    if (this.checkOut) parts.push(`al ${this.checkOut}`);
    parts.push(`para ${this.guests} huésped(es).`);
    this.openWa(parts.join(' '));
  }
  openWa(text: string): void {
    const num = this.waNumber();
    if (!num) return;
    this.track('WHATSAPP_CLICK');
    window.open(`https://wa.me/${num}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }

  /** FASE 06 · anonymous measurement (never from the editor preview). */
  track(type: WebTrackType, extra: { roomTypeId?: string | null; promotionId?: string | null } = {}, once?: string): void {
    if (this.preview || !this.branchId) return;
    this.tracker.track(this.branchId, type, extra, once);
  }
}
