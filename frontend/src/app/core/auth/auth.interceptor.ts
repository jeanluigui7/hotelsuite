import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, switchMap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

const AUTH_PATHS = ['/auth/login', '/auth/refresh', '/auth/logout'];

function isAuthEndpoint(url: string): boolean {
  return AUTH_PATHS.some((p) => url.includes(p));
}

/**
 * Pista de dispositivo para el control de acceso por perfil. El iPad/iPadOS con Safari manda un
 * User-Agent de "Macintosh" (se hace pasar por escritorio); aquí lo reconocemos por capacidad táctil
 * para que el backend lo trate como Tablet. Se calcula una sola vez por carga.
 */
function detectDeviceHint(): string {
  try {
    const ua = navigator.userAgent || '';
    const touch = (navigator.maxTouchPoints ?? 0) > 1;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'tablet';
    if (/iPhone|iPod/.test(ua) || (/Android/.test(ua) && /Mobile/.test(ua))) return 'mobile';
    if (/Android|Tablet|PlayBook|Silk/.test(ua)) return 'tablet';
    return 'desktop';
  } catch {
    return 'desktop';
  }
}
const DEVICE_HINT = detectDeviceHint();

/**
 * Attaches the access token + active branch to API requests, and transparently
 * refreshes the session once on a 401 before retrying the original request.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const isApi = req.url.startsWith(environment.apiUrl);

  const decorate = (request: typeof req) => {
    if (!isApi) return request;
    const token = auth.accessToken;
    const branchId = auth.activeBranchId();
    let updated = request.clone({ withCredentials: true, setHeaders: { 'X-Device-Hint': DEVICE_HINT } });
    if (token) {
      updated = updated.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
    }
    // Tag data requests with the active branch (read by the tenant middleware).
    // Las rutas públicas no llevan token ni branch (son sin sesión).
    if (
      branchId &&
      !isAuthEndpoint(request.url) &&
      !request.url.includes('/public/') &&
      !request.params.has('branchId')
    ) {
      updated = updated.clone({ setParams: { branchId } });
    }
    return updated;
  };

  return next(decorate(req)).pipe(
    catchError((err: unknown) => {
      const is401 = err instanceof HttpErrorResponse && err.status === 401;
      if (!is401 || !isApi || isAuthEndpoint(req.url)) {
        return throwError(() => err);
      }
      // Try to refresh once (DEDUPLICADO: un solo refresh compartido por burst de 401 para no
      // provocar la carrera de rotación del refresh token), then retry the original request.
      return auth.refreshShared().pipe(
        switchMap(() => next(decorate(req))),
        catchError(() => {
          // El refresh falló: la sesión ya no es válida (p. ej. cierre forzado administrativo).
          // Limpiamos el estado local y mandamos al login para no quedar en una pantalla muerta.
          auth.logoutLocal();
          void router.navigateByUrl('/login');
          return throwError(() => err);
        }),
      );
    }),
  );
};
