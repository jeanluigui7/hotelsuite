import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter } from 'rxjs';
import { toSignal, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../core/auth/auth.service';
import { LayoutService } from '../layout.service';
import { ThemeService } from '../../core/theme/theme.service';
import { FingerprintAuthModalComponent } from '../../shared/fingerprint-auth/fingerprint-auth-modal.component';
import { WaTopbarComponent } from '../../features/whatsapp/chat/wa-topbar.component';
import { ADMIN_MENU, LIMPIEZA_MENU, RECEPCION_MENU, profileForRole, type MenuItem, type MenuLeaf } from '../menu';
import { BreadcrumbService, urlSegments } from '../breadcrumb/breadcrumb.service';

/** Breadcrumb item: `link` is set only when the cumulative path is a navigable page. */
interface Crumb {
  label: string;
  link: string | null;
}

/** Etiquetas por segmento (módulos raíz y segmentos que no tienen ítem propio en el menú). */
const SEGMENT_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  operations: 'Operaciones',
  finance: 'Finanzas',
  inventory: 'Inventario',
  logistics: 'Logística',
  hr: 'RRHH',
  reports: 'Reportes',
  whatsapp: 'WhatsApp',
  settings: 'Configuraciones',
  fidelizacion: 'Fidelización',
  clientes: 'Clientes',
  wifi: 'WiFi',
  perfil: 'Mi perfil',
  recepcion: 'Recepción',
  limpieza: 'Limpieza',
  caja: 'Caja',
  cajas: 'Cajas',
  turno: 'Turno',
  habitaciones: 'Habitaciones',
  movimientos: 'Movimientos',
  configuracion: 'Configuración',
  reservas: 'Reservas',
  nueva: 'Nueva',
  editar: 'Editar',
};

/** Etiquetas por ruta completa (prevalecen sobre el menú). */
const PATH_LABELS: Record<string, string> = {
  '/operations/habitaciones': 'Panel Operativo',
  '/operations/reservas/nueva': 'Nueva reserva',
};

/**
 * Rutas navegables que no son hojas del menú. Las raíces de módulo que solo muestran un placeholder
 * (/operations, /finance, /inventory, …) NO están aquí: se muestran como texto plano.
 */
const EXTRA_ROUTES: { path: string; permission?: { module: string; action: string } }[] = [
  { path: '/dashboard' },
  { path: '/whatsapp' }, // → conversaciones
  { path: '/fidelizacion' }, // → niveles
  { path: '/wifi', permission: { module: 'settings', action: 'view' } }, // → configuración (solo administración)
  { path: '/clientes' },
  { path: '/perfil' },
  { path: '/operations/reservas/nueva' },
  { path: '/operations/habitaciones-clasico' },
];

/** Páginas con parámetro (`:id` = cualquier segmento). */
const PARAM_ROUTES: string[][] = [
  ['operations', 'reservas', ':id'],
  ['operations', 'reservas', ':id', 'editar'],
  ['finance', 'cajas', ':id', 'movimientos'],
];

/** Mapa ruta → etiqueta del menú (hojas primero; luego grupos como respaldo). Ignora pseudo-rutas `/_x`. */
function menuLabels(menu: MenuItem[]): Map<string, string> {
  const leaves = new Map<string, string>();
  const groups = new Map<string, string>();
  const addLeaf = (l: MenuLeaf): void => {
    if (!l.queryParams && !leaves.has(l.route)) leaves.set(l.route, l.label);
  };
  for (const item of menu) {
    if (!item.children?.length) {
      addLeaf(item);
      continue;
    }
    groups.set(item.route, item.label);
    for (const child of item.children) {
      if (child.children?.length) {
        groups.set(child.route, child.label);
        child.children.forEach(addLeaf);
      } else addLeaf(child);
    }
  }
  for (const [route, label] of groups) if (!leaves.has(route)) leaves.set(route, label);
  for (const route of [...leaves.keys()]) if (route.includes('/_')) leaves.delete(route);
  return leaves;
}

/** Rutas reales (hojas) de todos los menús: son navegables por construcción. */
function menuRoutes(): Set<string> {
  const routes = new Set<string>();
  const addLeaf = (l: MenuLeaf): void => {
    if (!l.route.includes('/_')) routes.add(l.route);
  };
  for (const menu of [LIMPIEZA_MENU, RECEPCION_MENU, ADMIN_MENU]) {
    for (const item of menu) {
      if (!item.children?.length) {
        addLeaf(item);
        continue;
      }
      for (const child of item.children) {
        if (child.children?.length) child.children.forEach(addLeaf);
        else addLeaf(child);
      }
    }
  }
  return routes;
}

const MENU_ROUTES = menuRoutes();
const LABELS_BY_MENU = {
  admin: menuLabels(ADMIN_MENU),
  recepcion: menuLabels(RECEPCION_MENU),
  limpieza: menuLabels(LIMPIEZA_MENU),
} as const;

/** UUID, numérico, ObjectId/cuid u otro token largo con dígitos → nunca se muestra crudo. */
function isIdLike(seg: string): boolean {
  if (/^\d+$/.test(seg)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return true;
  return seg.length >= 16 && /\d/.test(seg) && /^[A-Za-z0-9_-]+$/.test(seg);
}

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [FormsModule, RouterLink, ButtonModule, TooltipModule, FingerprintAuthModalComponent, WaTopbarComponent],
  template: `
    <header class="topbar">
      <div class="left">
        <button type="button" class="menu-btn" (click)="layout.toggleMenu()">
          <i class="pi pi-bars"></i><span>Menú</span>
        </button>
        <div class="quick">
          <button type="button" class="icon-btn home" (click)="goHome()" pTooltip="Ir al Dashboard" tooltipPosition="bottom">
            <i class="pi pi-home"></i>
          </button>
          @if (showPanelShortcut()) {
            <button type="button" class="icon-btn panel" (click)="goPanel()" pTooltip="Panel Operativo" tooltipPosition="bottom" aria-label="Panel Operativo">
              <i class="pi pi-th-large" aria-hidden="true"></i>
            </button>
          }
        </div>
        <nav class="crumbs" aria-label="Ruta de navegación">
          <ol>
            @for (c of crumbs(); track $index; let last = $last) {
              <li>
                @if (c.link && !last) {
                  <a class="crumb link" [routerLink]="c.link">{{ c.label }}</a>
                } @else {
                  <span class="crumb" [class.last]="last" [attr.aria-current]="last ? 'page' : null">{{ c.label }}</span>
                }
                @if (!last) { <i class="pi pi-angle-right sep" aria-hidden="true"></i> }
              </li>
            }
          </ol>
        </nav>
      </div>

      <div class="right">
        <!-- Selector de tema/color -->
        <div class="theme-wrap">
          <button type="button" class="icon-btn" (click)="themeOpen.set(!themeOpen())" pTooltip="Tema y color" tooltipPosition="bottom">
            <i class="pi pi-palette"></i>
          </button>
          @if (themeOpen()) {
            <div class="theme-panel" (click)="$event.stopPropagation()">
              <p class="tp-title">Apariencia</p>
              <div class="mode-toggle">
                <button type="button" [class.on]="!theme.dark()" (click)="theme.setDark(false)"><i class="pi pi-sun"></i> Claro</button>
                <button type="button" [class.on]="theme.dark()" (click)="theme.setDark(true)"><i class="pi pi-moon"></i> Oscuro</button>
              </div>
              <p class="tp-title">Color de acento</p>
              <div class="swatches">
                @for (a of theme.accents; track a.key) {
                  <button type="button" class="swatch" [class.on]="theme.accent() === a.key"
                          [style.background]="a.color" [title]="a.label" (click)="theme.setAccent(a.key)">
                    @if (theme.accent() === a.key) { <i class="pi pi-check"></i> }
                  </button>
                }
              </div>
            </div>
          }
        </div>

        <app-wa-topbar />

        <button type="button" class="icon-btn bell" pTooltip="Notificaciones" tooltipPosition="bottom">
          <i class="pi pi-bell"></i>
        </button>

        <span class="user">
          <span class="avatar">{{ initials() }}</span>
          <span class="meta">
            <strong>{{ displayName() }}</strong>
            <small>{{ auth.user()?.roleName }}</small>
          </span>
        </span>

        <button type="button" class="icon-btn" (click)="logout()" [pTooltip]="auth.requiresFingerprint() ? 'Finalizar turno (huella)' : 'Cerrar sesión'" tooltipPosition="bottom">
          <i class="pi" [class.pi-stop-circle]="auth.requiresFingerprint()" [class.pi-sign-out]="!auth.requiresFingerprint()"></i>
        </button>
      </div>

      @if (themeOpen()) { <div class="theme-backdrop" (click)="themeOpen.set(false)"></div> }
    </header>

    @if (fpOpen()) {
      <app-fingerprint-auth-modal
        mode="logout"
        [name]="auth.user()?.name ?? displayName()"
        (success)="onFpLogoutSuccess()"
        (cancelled)="fpOpen.set(false)"
      />
    }
  `,
  styles: [
    `
      .topbar {
        height: 60px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 1.25rem;
        background: var(--p-content-background, #0b1220);
        border-bottom: 1px solid var(--p-content-border-color, #1c2c44);
        position: relative;
      }
      .left { display: flex; align-items: center; gap: 1rem; min-width: 0; }
      .menu-btn {
        display: inline-flex; align-items: center; gap: 0.5rem;
        background: var(--rz-accent, #10b981); color: #04130d;
        border: 0; border-radius: 10px; padding: 0.5rem 0.9rem;
        font-weight: 700; font-size: 0.85rem; cursor: pointer;
      }
      .menu-btn:hover { filter: brightness(1.08); }
      .quick { display: flex; align-items: center; gap: 0.4rem; }
      .crumbs { display: flex; align-items: center; min-width: 0; overflow: hidden; }
      .crumbs ol { display: flex; align-items: center; gap: 0.4rem; min-width: 0; margin: 0; padding: 0; list-style: none; }
      .crumbs li { display: flex; align-items: center; gap: 0.4rem; min-width: 0; }
      .crumb { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.9rem; white-space: nowrap; }
      .crumb.last { color: var(--p-text-color, #e6edf5); font-weight: 600; }
      a.crumb.link { text-decoration: none; border-radius: 4px; cursor: pointer; }
      a.crumb.link:hover { color: var(--rz-accent, #10b981); text-decoration: underline; }
      a.crumb.link:focus-visible { outline: 2px solid var(--rz-accent, #10b981); outline-offset: 2px; color: var(--p-text-color, #e6edf5); }
      .icon-btn:focus-visible { outline: 2px solid var(--rz-accent, #10b981); outline-offset: 2px; }
      .sep { font-size: 0.7rem; color: var(--p-text-muted-color, #8aa0bd); }

      .right { display: flex; align-items: center; gap: 0.6rem; }
      .icon-btn {
        width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center;
        background: var(--p-content-hover-background, #142339); color: var(--p-text-color, #e6edf5);
        border: 1px solid var(--p-content-border-color, #1c2c44); border-radius: 10px; cursor: pointer;
      }
      .icon-btn:hover { border-color: var(--rz-accent, #10b981); color: var(--rz-accent, #10b981); }

      .theme-wrap { position: relative; }
      .theme-panel {
        position: absolute; right: 0; top: 46px; z-index: 1200;
        width: 240px; padding: 1rem;
        background: var(--p-content-background, #0f1a2b);
        border: 1px solid var(--p-content-border-color, #1c2c44);
        border-radius: 14px; box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
      }
      .theme-backdrop { position: fixed; inset: 0; z-index: 1100; }
      .tp-title { margin: 0 0 0.5rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--p-text-muted-color, #8aa0bd); }
      .mode-toggle { display: flex; gap: 0.4rem; margin-bottom: 1rem; }
      .mode-toggle button {
        flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem;
        padding: 0.5rem; border-radius: 9px; cursor: pointer; font-size: 0.82rem;
        background: var(--p-content-hover-background, #142339); color: var(--p-text-color, #e6edf5);
        border: 1px solid var(--p-content-border-color, #1c2c44);
      }
      .mode-toggle button.on { border-color: var(--rz-accent, #10b981); color: var(--rz-accent, #10b981); }
      .swatches { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; }
      .swatch {
        height: 34px; border-radius: 9px; border: 2px solid transparent; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; color: #fff;
      }
      .swatch.on { border-color: #fff; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.2); }
      .swatch .pi { font-size: 0.8rem; }

      .user { display: flex; align-items: center; gap: 0.55rem; font-size: 0.85rem; padding-left: 0.3rem; }
      .avatar {
        width: 36px; height: 36px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
        background: var(--rz-accent, #10b981); color: #04130d; font-weight: 700; font-size: 0.8rem;
      }
      .user .meta { display: flex; flex-direction: column; line-height: 1.15; }
      .user .meta small { color: var(--p-text-muted-color, #8aa0bd); font-size: 0.72rem; }

      @media (max-width: 880px) {
        .crumbs { display: none; }
        .user .meta { display: none; }
        .menu-btn span { display: none; }
      }
    `,
  ],
})
export class TopbarComponent {
  readonly auth = inject(AuthService);
  readonly layout = inject(LayoutService);
  readonly theme = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly messages = inject(MessageService);

  readonly themeOpen = signal(false);
  readonly fpOpen = signal(false);

  // «Finalizar turno» (desde el dashboard) pide el logout por huella → abrimos el modal biométrico.
  private readonly _fpLogoutSub = this.auth.fingerprintLogout$
    .pipe(takeUntilDestroyed())
    .subscribe(() => this.fpOpen.set(true));

  private readonly navUrl = toSignal(
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
    { initialValue: null },
  );

  private readonly breadcrumb = inject(BreadcrumbService);

  private readonly profile = computed(() => {
    const u = this.auth.user();
    return profileForRole(u?.roleName, u?.isSuperAdmin ?? false);
  });

  /** Atajo global al Panel Operativo: requiere operations:view y no aplica al perfil de Limpieza. */
  readonly showPanelShortcut = computed(
    () => !!this.auth.user() && this.auth.can('operations', 'view') && this.profile() !== 'limpieza',
  );

  readonly crumbs = computed<Crumb[]>(() => {
    const url = this.navUrl()?.urlAfterRedirects ?? this.router.url;
    const labels = this.breadcrumb.labels();
    const profile = this.profile();
    const segments = urlSegments(url);
    if (!segments.length) return [{ label: 'Dashboard', link: null }];

    // Etiquetas del menú del perfil actual primero (coinciden con el sidebar), luego el resto.
    const menus = [LABELS_BY_MENU[profile], LABELS_BY_MENU.admin, LABELS_BY_MENU.recepcion, LABELS_BY_MENU.limpieza];
    const menuLabel = (path: string): string | undefined => {
      for (const m of menus) {
        const l = m.get(path);
        if (l) return l;
      }
      return undefined;
    };

    return segments.map((seg, i) => {
      const prefix = segments.slice(0, i + 1);
      const path = '/' + prefix.join('/');
      const link = '/' + prefix.map((s) => encodeURIComponent(s)).join('/');
      const known = this.isKnownRoute(path);
      const param = !known && this.matchesParamRoute(prefix, true);
      let label: string;
      if (i === 0) label = SEGMENT_LABELS[seg] ?? menuLabel(path) ?? this.prettify(seg);
      else if (PATH_LABELS[path]) label = PATH_LABELS[path];
      else if (!known && (isIdLike(seg) || param)) label = labels[seg] ?? 'Detalle';
      else label = menuLabel(path) ?? SEGMENT_LABELS[seg] ?? this.prettify(seg);
      const navigable = known || this.matchesParamRoute(prefix, false);
      return { label, link: navigable ? link : null };
    });
  });

  /** Ruta exacta navegable para el usuario (hoja de menú o ruta extra con su permiso). */
  private isKnownRoute(path: string): boolean {
    if (MENU_ROUTES.has(path)) return true;
    const extra = EXTRA_ROUTES.find((r) => r.path === path);
    if (!extra) return false;
    return !extra.permission || this.auth.can(extra.permission.module, extra.permission.action);
  }

  /**
   * `prefix` coincide con una página parametrizada. Con `atParam`, solo verifica que el último
   * segmento ocupe la posición `:id` de alguna de ellas (para decidir si es un id).
   */
  private matchesParamRoute(prefix: string[], atParam: boolean): boolean {
    return PARAM_ROUTES.some((p) => {
      if (atParam ? p.length < prefix.length : p.length !== prefix.length) return false;
      if (atParam && p[prefix.length - 1] !== ':id') return false;
      return prefix.every((s, j) => p[j] === ':id' || p[j] === s);
    });
  }

  displayName(): string {
    const u = this.auth.user();
    return u?.email?.split('@')[0] ?? 'Usuario';
  }

  initials(): string {
    const name = this.displayName();
    const parts = name.replace(/[._-]/g, ' ').split(' ').filter(Boolean);
    return ((parts[0]?.[0] ?? 'U') + (parts[1]?.[0] ?? '')).toUpperCase();
  }

  private prettify(seg: string): string {
    return seg.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  goHome(): void { this.router.navigateByUrl('/dashboard'); }

  /**
   * Panel Operativo con todas las tarjetas. `?todos=<n>` always changes the URL (even when already on the
   * board with filters picked by hand), so the board resets its filters and then strips the param.
   */
  goPanel(): void { this.router.navigate(['/operations/habitaciones'], { queryParams: { todos: Date.now() } }); }

  logout(): void {
    // Roles en "modo huellero obligatorio": finalizan turno y cierran sesión con huella.
    if (this.auth.requiresFingerprint()) {
      this.fpOpen.set(true);
      return;
    }
    this.auth.logout().subscribe({
      next: () => this.router.navigateByUrl('/login'),
      error: (e: import('@angular/common/http').HttpErrorResponse) => {
        if (e.status === 409) this.messages.add({ severity: 'warn', summary: 'Turno activo', detail: e.error?.error?.message ?? 'Finaliza tu turno antes de cerrar sesión.' });
        else this.router.navigateByUrl('/login');
      },
    });
  }

  onFpLogoutSuccess(): void {
    this.fpOpen.set(false);
    this.router.navigateByUrl('/login');
  }
}
