import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { AuthService } from './auth.service';
import { PublicApiService } from '../../features/public/public-api.service';

/**
 * Blocks access to protected routes unless a session is active. WEB · FASE 07: a visitor without a
 * session who opens the main address (/) sees the web chosen in Configuración, if any; otherwise the
 * login, as always. Staff with an open session keep going to the PMS.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (auth.isAuthenticated()) return true;
  const login = router.createUrlTree(['/login']);
  // The shell redirects '' → 'dashboard' before guards run, so look at the URL the navigation started
  // from (path only; query params such as utm_* are kept for the web).
  const initial = router.getCurrentNavigation()?.initialUrl;
  const atRoot = initial ? !initial.root.hasChildren() : state.url === '/' || state.url === '';
  if (!atRoot) return login;
  return inject(PublicApiService).home().pipe(
    map((r) => (r.data ? router.createUrlTree(['/landing', r.data.branchId], { queryParams: initial?.queryParams }) : login)),
    catchError(() => of(login)),
  );
};

/**
 * Guards a route by required permission. Configure via route data:
 *   data: { permission: { module: 'hr', action: 'view' } }
 * or, to allow access with ANY of several permissions (ej. recepción u administración):
 *   data: { anyOf: [{ module: 'operations', action: 'view' }, { module: 'settings', action: 'view' }] }
 */
export const permissionGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const anyOf = route.data?.['anyOf'] as { module: string; action: string }[] | undefined;
  if (anyOf?.length) {
    if (anyOf.some((p) => auth.can(p.module, p.action))) return true;
    return router.createUrlTree(['/dashboard']);
  }
  const perm = route.data?.['permission'] as { module: string; action: string } | undefined;
  if (!perm) return true;
  if (auth.can(perm.module, perm.action)) return true;
  return router.createUrlTree(['/dashboard']);
};
