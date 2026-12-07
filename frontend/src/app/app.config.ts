import { APP_INITIALIZER, ApplicationConfig, ErrorHandler, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withComponentInputBinding, withNavigationErrorHandler } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { providePrimeNG } from 'primeng/config';
import { MessageService, ConfirmationService } from 'primeng/api';
import Aura from '@primeng/themes/aura';
import { catchError, firstValueFrom, of, switchMap } from 'rxjs';

import { routes } from './app.routes';
import { AuthService } from './core/auth/auth.service';
import { authInterceptor } from './core/auth/auth.interceptor';
import { ChunkErrorHandler, isChunkLoadError, reloadOnceForChunkError } from './core/errors/chunk-error.handler';

/** Restores the session from the refresh cookie (if any) before the app starts. */
function restoreSession(auth: AuthService) {
  return () =>
    firstValueFrom(
      auth.refreshShared().pipe(
        switchMap(() => auth.loadBranches()),
        catchError(() => of(null)),
      ),
    );
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(
      routes,
      withComponentInputBinding(),
      // Si una ruta diferida no carga su chunk tras un deploy, recargamos para tomar la versión nueva.
      withNavigationErrorHandler((event) => {
        const err = (event as { error?: unknown })?.error ?? event;
        if (isChunkLoadError(err)) reloadOnceForChunkError();
      }),
    ),
    provideHttpClient(withInterceptors([authInterceptor])),
    provideAnimationsAsync(),
    providePrimeNG({
      theme: {
        preset: Aura,
        options: {
          darkModeSelector: '.dark',
          cssLayer: false,
        },
      },
      // Los overlays (selects, dropdowns, datepickers) se montan en <body> para que
      // no los recorte/oculte el contenedor con scroll y se reposicionen al hacer scroll.
      overlayOptions: {
        appendTo: 'body',
      },
    }),
    MessageService,
    ConfirmationService,
    // Auto-recuperación tras deploy: recarga una vez si un chunk viejo ya no existe (ver ChunkErrorHandler).
    { provide: ErrorHandler, useClass: ChunkErrorHandler },
    {
      provide: APP_INITIALIZER,
      useFactory: restoreSession,
      deps: [AuthService],
      multi: true,
    },
  ],
};
