import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';

type SessionState = 'EN_LINEA' | 'ANOMALIA';
type Filter = 'TOTAL' | 'EN_LINEA' | 'ANOMALIA';

interface Puntualidad {
  kind: 'PUNTUAL' | 'TARDE' | 'SIN_CALCULAR' | 'PENDIENTE';
  lateMinutes: number | null;
}
interface ActiveSessionCard {
  sessionId: string;
  userId: string;
  name: string;
  roleName: string;
  deviceType: string | null;
  deviceLabel: string | null;
  horario: string | null;
  shiftLabel: string | null;
  entradaBiometricaAt: string | null;
  puntualidad: Puntualidad | null;
  inicioTurnoAt: string | null;
  estadoTurno: 'ACTIVO' | 'SIN_TURNO';
  inicioSesionAt: string;
  ultimaActividadAt: string;
  estadoSesion: SessionState;
  anomalias: string[];
}
interface ActiveSessionsResult {
  counts: { total: number; online: number; anomalies: number };
  generatedAt: string;
  sessions: ActiveSessionCard[];
}

/**
 * Herramienta administrativa USUARIOS — FASE 1 (solo ver): botón en el Dashboard + modal con la lista
 * de sesiones abiertas clasificadas (Total / En línea / Anomalías). Sin acciones de cierre todavía.
 */
@Component({
  selector: 'app-users-sessions',
  standalone: true,
  imports: [DatePipe, FormsModule],
  template: `
    <button type="button" class="us-btn" (click)="open()" title="Control de usuarios y sesiones">
      USUARIOS <span class="us-count">{{ counts().total }}</span>
    </button>

    @if (visible()) {
      <div class="us-mask" (click)="close()">
        <div class="us-modal" role="dialog" aria-label="Usuarios con sesión activa" (click)="$event.stopPropagation()">
          <header class="us-head">
            <h2>USUARIOS</h2>
            <div class="us-head-actions">
              <button type="button" class="us-refresh" (click)="load()" [disabled]="loading()" title="Actualizar">
                <i class="pi" [class.pi-spin]="loading()" [class.pi-refresh]="true"></i>
              </button>
              <button type="button" class="us-x" (click)="close()" aria-label="Cerrar">✕</button>
            </div>
          </header>

          <div class="us-filters">
            <button type="button" class="us-f us-f-total" [class.active]="filter() === 'TOTAL'" (click)="setFilter('TOTAL')">
              <span class="n">{{ counts().total }}</span><span class="t">Total</span>
            </button>
            <button type="button" class="us-f us-f-online" [class.active]="filter() === 'EN_LINEA'" (click)="setFilter('EN_LINEA')">
              <span class="n">{{ counts().online }}</span><span class="t">En línea</span>
            </button>
            <button type="button" class="us-f us-f-anom" [class.active]="filter() === 'ANOMALIA'" (click)="setFilter('ANOMALIA')">
              <span class="n">{{ counts().anomalies }}</span><span class="t">Anomalías</span>
            </button>
          </div>

          <div class="us-search">
            <i class="pi pi-search"></i>
            <input type="text" [(ngModel)]="search" placeholder="Buscar usuario por nombre…" />
          </div>

          <div class="us-list">
            @if (loading()) {
              <p class="us-empty">Cargando sesiones…</p>
            } @else if (visibleSessions().length === 0) {
              <p class="us-empty">No hay sesiones en esta vista.</p>
            } @else {
              @for (s of visibleSessions(); track s.sessionId) {
                <div class="us-card" [class.anom]="s.estadoSesion === 'ANOMALIA'">
                  <div class="us-card-top">
                    <div class="us-id">
                      <strong>{{ s.name }}</strong>
                      <span class="us-sub">{{ s.roleName }} · <i class="pi" [class]="deviceIcon(s.deviceType)"></i> {{ s.deviceLabel ?? 'Dispositivo sin registrar' }}</span>
                    </div>
                    <span class="us-pill" [class.on]="s.estadoSesion === 'EN_LINEA'" [class.an]="s.estadoSesion === 'ANOMALIA'">
                      {{ s.estadoSesion === 'EN_LINEA' ? 'En línea' : 'Anomalía' }}
                    </span>
                  </div>

                  <div class="us-grid">
                    <div class="us-kv"><span>Horario asignado</span><strong>{{ s.horario ?? '—' }} {{ s.shiftLabel ? '(' + s.shiftLabel + ')' : '' }}</strong></div>
                    <div class="us-kv"><span>Entrada biométrica</span><strong>{{ s.entradaBiometricaAt ? (s.entradaBiometricaAt | date: 'HH:mm') : 'Sin marca' }}</strong></div>
                    <div class="us-kv">
                      <span>Puntualidad</span>
                      <strong [class]="'punt ' + puntClass(s.puntualidad)">{{ puntLabel(s.puntualidad) }}</strong>
                    </div>
                    <div class="us-kv"><span>Inicio de turno</span><strong>{{ s.inicioTurnoAt ? (s.inicioTurnoAt | date: 'HH:mm') : 'Sin turno' }}</strong></div>
                    <div class="us-kv"><span>Inicio de sesión</span><strong>{{ s.inicioSesionAt | date: 'HH:mm' }} · {{ elapsed(s.inicioSesionAt) }}</strong></div>
                    <div class="us-kv"><span>Última actividad</span><strong>{{ elapsed(s.ultimaActividadAt) }}</strong></div>
                    <div class="us-kv"><span>Estado del turno</span><strong>{{ s.estadoTurno === 'ACTIVO' ? 'Activo' : 'Sin turno' }}</strong></div>
                  </div>

                  @if (s.anomalias.length > 0) {
                    <div class="us-anoms">
                      <span class="us-anoms-title">Anomalías detectadas</span>
                      <ul>
                        @for (a of s.anomalias; track a) { <li>{{ a }}</li> }
                      </ul>
                    </div>
                  }

                  <div class="us-card-actions">
                    <button type="button" class="us-link" (click)="verAsistencia(s)">Ver asistencia</button>
                  </div>
                </div>
              }
            }
          </div>

          <footer class="us-foot">
            <span>Actualizado: {{ generatedAt() ? (generatedAt() | date: 'HH:mm:ss') : '—' }}</span>
            <span class="us-note">La tardanza es informativa y no clasifica la sesión como anomalía.</span>
          </footer>
        </div>
      </div>
    }
  `,
  styles: [
    `
      /* Botón del Dashboard */
      .us-btn {
        display: inline-flex; align-items: center; gap: 0.5rem; cursor: pointer;
        background: #102c29; border: 1px solid #258367; color: #45d5a3;
        text-transform: uppercase; font-weight: 800; letter-spacing: 0.04em; font-size: 0.82rem;
        padding: 0.5rem 0.9rem; border-radius: 10px; transition: filter 0.12s, transform 0.12s;
      }
      .us-btn:hover { filter: brightness(1.12); transform: translateY(-1px); }
      .us-count {
        display: inline-flex; align-items: center; justify-content: center; min-width: 1.5rem; height: 1.5rem;
        padding: 0 0.4rem; border-radius: 999px; background: #20523f; color: #c9f5e3; font-size: 0.8rem; font-weight: 800;
      }

      /* Modal oscuro (panel autocontenido) */
      .us-mask {
        position: fixed; inset: 0; background: rgba(4, 8, 14, 0.62); backdrop-filter: blur(2px);
        display: flex; align-items: flex-start; justify-content: center; padding: 3vh 16px; z-index: 1200;
      }
      .us-modal {
        width: 100%; max-width: 920px; max-height: 92vh; display: flex; flex-direction: column;
        background: #0d1423; border: 1px solid #304057; border-radius: 16px; color: #e6edf5;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5); overflow: hidden;
      }
      .us-head { display: flex; align-items: center; justify-content: space-between; padding: 1rem 1.25rem; border-bottom: 1px solid #1f2d40; }
      .us-head h2 { margin: 0; font-size: 1.1rem; font-weight: 800; letter-spacing: 0.06em; }
      .us-head-actions { display: flex; align-items: center; gap: 0.5rem; }
      .us-refresh, .us-x { background: #16233a; border: 1px solid #304057; color: #9fb3cf; border-radius: 8px; cursor: pointer; width: 2rem; height: 2rem; display: inline-flex; align-items: center; justify-content: center; font-size: 0.9rem; }
      .us-refresh:hover, .us-x:hover { color: #fff; border-color: #45607f; }

      .us-filters { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 0.7rem; padding: 1rem 1.25rem 0.4rem; }
      .us-f { display: flex; flex-direction: column; gap: 0.1rem; align-items: flex-start; padding: 0.7rem 0.9rem; border-radius: 12px; cursor: pointer; border: 1px solid transparent; transition: transform 0.1s, filter 0.1s; }
      .us-f:hover { filter: brightness(1.08); } .us-f.active { outline: 2px solid rgba(255, 255, 255, 0.5); }
      .us-f .n { font-size: 1.5rem; font-weight: 800; line-height: 1.1; }
      .us-f .t { font-size: 0.78rem; opacity: 0.95; }
      .us-f-total { background: #1d293c; color: #fff; }
      .us-f-online { background: #13352c; color: #43d5a0; }
      .us-f-anom { background: #38291e; color: #ffad5b; }

      .us-search { display: flex; align-items: center; gap: 0.5rem; margin: 0.6rem 1.25rem; padding: 0.55rem 0.8rem; background: #0a111d; border: 1px solid #243449; border-radius: 10px; }
      .us-search i { color: #6c8099; } .us-search input { flex: 1; background: transparent; border: none; outline: none; color: #e6edf5; font-size: 0.95rem; }

      .us-list { overflow-y: auto; padding: 0.3rem 1.25rem 1rem; display: flex; flex-direction: column; gap: 0.8rem; }
      .us-empty { color: #8aa0bd; text-align: center; padding: 2rem 0; }

      .us-card { background: #131e30; border: 1px solid #285b49; border-radius: 13px; padding: 0.9rem 1rem; }
      .us-card.anom { border-color: #81522c; }
      .us-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.8rem; }
      .us-id strong { display: block; font-size: 1rem; font-weight: 800; }
      .us-sub { font-size: 0.8rem; color: #9fb3cf; } .us-sub .pi { font-size: 0.72rem; }
      .us-pill { font-size: 0.72rem; font-weight: 800; padding: 0.2rem 0.6rem; border-radius: 999px; white-space: nowrap; }
      .us-pill.on { background: rgba(67, 213, 160, 0.16); color: #43d5a0; border: 1px solid #285b49; }
      .us-pill.an { background: rgba(255, 173, 91, 0.14); color: #ffad5b; border: 1px solid #81522c; }

      .us-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.55rem; margin-top: 0.8rem; }
      .us-kv { display: flex; flex-direction: column; gap: 0.1rem; background: #0e1726; border-radius: 8px; padding: 0.45rem 0.6rem; }
      .us-kv span { font-size: 0.68rem; color: #7f93ad; text-transform: uppercase; letter-spacing: 0.03em; }
      .us-kv strong { font-size: 0.9rem; font-weight: 700; }
      .punt.ok { color: #43d5a0; } .punt.late { color: #ff6b6b; } .punt.warn { color: #ffad5b; } .punt.none { color: #9fb3cf; }

      .us-anoms { margin-top: 0.8rem; background: #38291e; border-radius: 10px; padding: 0.6rem 0.8rem; }
      .us-anoms-title { font-size: 0.74rem; font-weight: 800; color: #ffad5b; text-transform: uppercase; letter-spacing: 0.03em; }
      .us-anoms ul { margin: 0.35rem 0 0; padding-left: 1.1rem; } .us-anoms li { color: #ffad5b; font-size: 0.84rem; margin: 0.1rem 0; }

      .us-card-actions { margin-top: 0.7rem; display: flex; gap: 0.5rem; }
      .us-link { background: transparent; border: 1px solid #304057; color: #9fb3cf; border-radius: 8px; padding: 0.35rem 0.7rem; font-size: 0.8rem; cursor: pointer; }
      .us-link:hover { color: #fff; border-color: #45607f; }

      .us-foot { display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; padding: 0.7rem 1.25rem; border-top: 1px solid #1f2d40; font-size: 0.74rem; color: #8aa0bd; flex-wrap: wrap; }

      @media (max-width: 720px) {
        .us-grid { grid-template-columns: 1fr 1fr; }
        .us-filters { padding: 0.8rem 0.9rem 0.3rem; gap: 0.5rem; }
      }
      @media (max-width: 460px) { .us-grid { grid-template-columns: 1fr; } }
    `,
  ],
})
export class UsersSessionsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly api = environment.apiUrl;

  readonly visible = signal(false);
  readonly loading = signal(false);
  readonly search = signal('');
  readonly filter = signal<Filter>('TOTAL');
  readonly sessions = signal<ActiveSessionCard[]>([]);
  readonly counts = signal<{ total: number; online: number; anomalies: number }>({ total: 0, online: 0, anomalies: 0 });
  readonly generatedAt = signal<string | null>(null);

  readonly visibleSessions = computed<ActiveSessionCard[]>(() => {
    const f = this.filter();
    const q = this.search().trim().toLowerCase();
    return this.sessions().filter((s) => {
      if (f === 'EN_LINEA' && s.estadoSesion !== 'EN_LINEA') return false;
      if (f === 'ANOMALIA' && s.estadoSesion !== 'ANOMALIA') return false;
      if (q && !s.name.toLowerCase().includes(q)) return false;
      return true;
    });
  });

  ngOnInit(): void {
    // Carga ligera para poblar el contador del botón (silenciosa).
    this.load(true);
  }

  open(): void {
    this.visible.set(true);
    this.load();
  }
  close(): void {
    this.visible.set(false);
  }
  setFilter(f: Filter): void {
    this.filter.set(f);
  }

  load(silent = false): void {
    if (!silent) this.loading.set(true);
    this.http.get<ApiResponse<ActiveSessionsResult>>(`${this.api}/sessions/active`).subscribe({
      next: (r) => {
        const d = r.data;
        this.sessions.set(d.sessions);
        this.counts.set(d.counts);
        this.generatedAt.set(d.generatedAt);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  verAsistencia(s: ActiveSessionCard): void {
    this.close();
    void this.router.navigate(['/hr/asistencias'], { queryParams: { userId: s.userId } });
  }

  deviceIcon(type: string | null): string {
    if (type === 'mobile') return 'pi-mobile';
    if (type === 'tablet') return 'pi-tablet';
    if (type === 'desktop') return 'pi-desktop';
    return 'pi-question-circle';
  }

  puntClass(p: Puntualidad | null): string {
    if (!p) return 'none';
    if (p.kind === 'PUNTUAL') return 'ok';
    if (p.kind === 'TARDE') return 'late';
    return 'warn'; // SIN_CALCULAR / PENDIENTE (sin marca)
  }
  puntLabel(p: Puntualidad | null): string {
    if (!p || p.kind === 'SIN_CALCULAR') return 'Sin calcular';
    if (p.kind === 'PENDIENTE') return 'Sin marca';
    if (p.kind === 'PUNTUAL') return p.lateMinutes && p.lateMinutes > 0 ? `Puntual (+${p.lateMinutes} min)` : 'Puntual';
    return `Tardanza ${p.lateMinutes ?? 0} min`;
  }

  /** Tiempo transcurrido legible desde un ISO hasta ahora. */
  elapsed(iso: string): string {
    const ms = Date.now() - new Date(iso).getTime();
    if (ms < 60000) return 'hace instantes';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `hace ${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `hace ${h} h${m > 0 ? ` ${m} min` : ''}`;
  }
}
