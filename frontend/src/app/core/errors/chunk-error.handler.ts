import { ErrorHandler, Injectable } from '@angular/core';

/** ¿El error es un fallo de carga de un chunk/módulo diferido (típico tras un deploy)? */
export function isChunkLoadError(error: unknown): boolean {
  const msg =
    (error as { message?: string } | null)?.message ??
    (typeof error === 'string' ? error : String(error ?? ''));
  const name = (error as { name?: string } | null)?.name ?? '';
  return (
    name === 'ChunkLoadError' ||
    /ChunkLoadError/i.test(msg) ||
    /Loading chunk [\w-]+ failed/i.test(msg) ||
    /Loading CSS chunk/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg)
  );
}

/** Recarga la página UNA vez ante un fallo de chunk (guardacontra-bucle de 20s). Devuelve true si recargó. */
export function reloadOnceForChunkError(): boolean {
  const KEY = 'hs_chunk_reload_at';
  const WINDOW_MS = 20_000;
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(KEY) || '0');
  } catch {
    /* sin sessionStorage: seguimos y recargamos igual */
  }
  if (Date.now() - last <= WINDOW_MS) return false;
  try {
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
  window.location.reload();
  return true;
}

/**
 * Manejador global de errores con AUTO-RECUPERACIÓN tras un despliegue.
 *
 * Problema: cuando se despliega una versión nueva del frontend, los .js llevan un hash nuevo y los
 * viejos dejan de existir en el servidor. Un navegador que tenía la pestaña ABIERTA desde antes del
 * deploy sigue con el `index.html` viejo en memoria y, al navegar a una ruta con carga diferida, pide
 * un chunk con hash viejo que ya no está → "ChunkLoadError" → la pantalla (p. ej. el POS / lista de
 * productos) no carga y la operación queda a medias.
 *
 * Solución: al detectar ese error, recargamos la página UNA vez. Como el servidor sirve `index.html`
 * con `no-cache`, la recarga trae la versión nueva y todo vuelve a funcionar, sin que el usuario tenga
 * que hacer Ctrl+Shift+R manualmente. Un guardacontra-bucle (ventana de 20s en sessionStorage) evita
 * recargas infinitas si el chunk falla por otra razón (p. ej. corte de red real).
 */
@Injectable()
export class ChunkErrorHandler implements ErrorHandler {
  handleError(error: unknown): void {
    if (isChunkLoadError(error) && reloadOnceForChunkError()) {
      return;
    }
    // Cualquier otro error: comportamiento normal (log en consola).
    console.error(error);
  }
}
