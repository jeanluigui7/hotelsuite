import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { InputTextarea } from 'primeng/inputtextarea';
import { TooltipModule } from 'primeng/tooltip';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { LandingApiService, type LandingClubConfig } from '../services/landing-api.service';

const CLUB_DEFAULT: LandingClubConfig = { showClub: false, showLevels: false, showPromotions: false, showRewards: false, showPointsLookup: false };

@Component({
  selector: 'app-landing-config',
  standalone: true,
  imports: [FormsModule, RouterLink, ButtonModule, InputTextarea, TooltipModule, ToggleSwitchModule],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1>Landing Page</h1>
          <p class="muted">Texto de bienvenida y enlaces públicos de la sucursal.</p>
        </div>
      </header>

      <div class="panel">
        <h3>URLs públicas</h3>
        <div class="url">
          <span>{{ landingUrl() }}</span>
          <p-button icon="pi pi-copy" [text]="true" (onClick)="copy(landingUrl())" pTooltip="Copiar" />
          <a [href]="landingUrl()" target="_blank"><p-button icon="pi pi-external-link" [text]="true" /></a>
        </div>
        <div class="url">
          <span>{{ roomsUrl() }}</span>
          <p-button icon="pi pi-copy" [text]="true" (onClick)="copy(roomsUrl())" pTooltip="Copiar" />
          <a [href]="roomsUrl()" target="_blank"><p-button icon="pi pi-external-link" [text]="true" /></a>
        </div>

        <h3 class="mt">Texto de bienvenida</h3>
        <textarea pInputTextarea [(ngModel)]="welcome" rows="4" [disabled]="!canEdit"></textarea>
        @if (canEdit) {
          <div class="actions"><p-button label="Guardar" icon="pi pi-check" [loading]="saving()" (onClick)="save()" /></div>
        }
      </div>

      <div class="panel club">
        <div class="club-head">
          <h3><i class="pi pi-star"></i> Club RIZZOS</h3>
          <span class="soon">Sin publicar</span>
        </div>
        <p class="note"><i class="pi pi-lock"></i><span>Secciones preparadas: puedes dejar elegido qué se mostrará, pero la página pública <b>no publica nada del Club</b> hasta que se autorice la puesta en marcha de la fidelización. Nunca se muestran datos privados de clientes.</span></p>
        <div class="sw">
          @for (o of CLUB_OPTIONS; track o.key) {
            <div class="row">
              <div><strong>{{ o.label }}</strong><small>{{ o.desc }}</small></div>
              <p-toggleswitch [(ngModel)]="club[o.key]" [disabled]="!canEdit" [attr.aria-label]="o.label" />
            </div>
          }
        </div>
        @if (promoCount() !== null) {
          <p class="hint"><i class="pi pi-megaphone"></i><span>Las promociones salen del motor único de <a routerLink="/fidelizacion/promociones">Promociones y campañas</a>: hoy {{ promoCount() }} promoción(es) activa(s) tienen el canal Landing Page.</span></p>
        } @else {
          <p class="hint"><i class="pi pi-megaphone"></i> Las promociones salen del motor único de Promociones y campañas (Clientes y Fidelización); aquí no se crean promociones.</p>
        }
        @if (canEdit) {
          <div class="actions"><p-button label="Guardar secciones del Club" icon="pi pi-check" [outlined]="true" [loading]="savingClub()" (onClick)="saveClub()" /></div>
        }
      </div>
    </section>
  `,
  styles: [
    `
      .panel { max-width: 720px; background: var(--p-content-background, #1f1f23); border: 1px solid var(--p-content-border-color, #2b2b30); border-radius: 12px; padding: 1.5rem; }
      .panel + .panel { margin-top: 1.25rem; }
      h3 { margin: 0 0 0.6rem; font-size: 1rem; }
      .mt { margin-top: 1.5rem; }
      .url { display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.4rem; font-size: 0.85rem; }
      .url span { font-family: monospace; color: var(--p-text-muted-color, #a1a1aa); }
      textarea { width: 100%; }
      .actions { margin-top: 1rem; }
      .club-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
      .club-head h3 { margin: 0; display: flex; align-items: center; gap: 0.45rem; }
      .club-head .pi-star { color: #facc15; }
      .soon { font-size: 0.7rem; font-weight: 700; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(148, 163, 184, 0.2); color: var(--p-text-muted-color, #a1a1aa); white-space: nowrap; }
      .note { margin: 0.75rem 0 0.25rem; font-size: 0.83rem; display: flex; gap: 0.45rem; align-items: flex-start; padding: 0.55rem 0.7rem; border-radius: 10px; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); }
      .sw .row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.6rem 0; border-bottom: 1px solid rgba(148, 163, 184, 0.12); }
      .sw .row strong { display: block; font-size: 0.9rem; }
      .sw .row small { color: var(--p-text-muted-color, #a1a1aa); font-size: 0.78rem; }
      .hint { margin: 0.8rem 0 0; font-size: 0.82rem; color: var(--p-text-muted-color, #a1a1aa); display: flex; gap: 0.45rem; align-items: flex-start; }
      .hint a { color: var(--p-primary-color, #10b981); font-weight: 600; }
    `,
  ],
  styleUrls: ['../catalogs/catalog.styles.scss'],
})
export class LandingConfigComponent implements OnInit {
  private readonly api = inject(LandingApiService);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);

  readonly CLUB_OPTIONS: { key: keyof LandingClubConfig; label: string; desc: string }[] = [
    { key: 'showClub', label: 'Club RIZZOS', desc: 'Presentación del programa y cómo inscribirse.' },
    { key: 'showLevels', label: 'Niveles y beneficios', desc: 'Niveles activos del Club con sus beneficios.' },
    { key: 'showPromotions', label: 'Promociones vigentes', desc: 'Solo promociones en curso con el canal Landing Page.' },
    { key: 'showRewards', label: 'Recompensas', desc: 'Catálogo de recompensas activas y visibles.' },
    { key: 'showPointsLookup', label: 'Consulta autenticada de puntos', desc: 'El cliente consulta su saldo tras verificar su identidad.' },
  ];

  readonly saving = signal(false);
  readonly savingClub = signal(false);
  readonly promoCount = signal<number | null>(null);
  welcome = '';
  club: LandingClubConfig = { ...CLUB_DEFAULT };

  readonly canEdit = this.auth.can('settings', 'edit');

  private origin = window.location.origin;
  landingUrl(): string {
    return `${this.origin}/landing/${this.auth.activeBranchId() ?? ''}`;
  }
  roomsUrl(): string {
    return `${this.landingUrl()}/habitaciones`;
  }

  ngOnInit(): void {
    this.api.get().subscribe((res) => {
      this.welcome = res.data.welcome;
      this.club = { ...CLUB_DEFAULT, ...(res.data.club ?? {}) };
    });
    if (this.auth.can('loyalty', 'view')) {
      this.http
        .get<ApiResponse<unknown[]>>(`${environment.apiUrl}/loyalty/promotions`, { params: { channel: 'LANDING', status: 'ACTIVE', pageSize: 1 } })
        .subscribe({ next: (r) => this.promoCount.set(Number(r.meta?.total ?? 0)), error: () => undefined });
    }
  }

  copy(text: string): void {
    navigator.clipboard?.writeText(text);
    this.messages.add({ severity: 'info', summary: 'Copiado', detail: 'Enlace copiado.' });
  }

  save(): void {
    this.saving.set(true);
    this.api.update({ welcome: this.welcome }).subscribe({
      next: () => { this.saving.set(false); this.messages.add({ severity: 'success', summary: 'Guardado', detail: 'Landing actualizado.' }); },
      error: (err: HttpErrorResponse) => { this.saving.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }

  saveClub(): void {
    this.savingClub.set(true);
    this.api.update({ club: this.club }).subscribe({
      next: (r) => {
        this.savingClub.set(false);
        this.club = { ...CLUB_DEFAULT, ...(r.data.club ?? {}) };
        this.messages.add({ severity: 'success', summary: 'Guardado', detail: 'Secciones del Club guardadas (sin publicar).' });
      },
      error: (err: HttpErrorResponse) => { this.savingClub.set(false); this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? 'No se pudo guardar.' }); },
    });
  }
}
