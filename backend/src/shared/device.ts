import { UAParser } from 'ua-parser-js';

/** Tipos de dispositivo que el control de acceso reconoce. */
export type DeviceType = 'mobile' | 'tablet' | 'desktop' | 'other';

export const ALL_DEVICE_TYPES: DeviceType[] = ['mobile', 'tablet', 'desktop', 'other'];

export const DEVICE_LABELS: Record<DeviceType, string> = {
  mobile: 'Móvil',
  tablet: 'Tablet',
  desktop: 'Escritorio',
  other: 'Otro',
};

/**
 * Clasifica el dispositivo a partir del User-Agent del navegador.
 * ua-parser-js deja `device.type` indefinido para escritorio; móvil/tablet vienen explícitos.
 *
 * iPad/iPadOS: Safari manda un User-Agent de "Macintosh" (se hace pasar por escritorio), así que por
 * UA solo no se distingue de un Mac. Por eso aceptamos una PISTA del cliente (`hint`, cabecera
 * X-Device-Hint): el frontend detecta el iPad por capacidad táctil. Solo usamos la pista para SUBIR
 * Escritorio→Tablet cuando el UA es "Macintosh" (un PC Windows real nunca cambia); nunca degrada.
 */
export function classifyDevice(userAgent: string | undefined | null, hint?: string | null): DeviceType {
  if (!userAgent) return 'other';
  const type = new UAParser(userAgent).getDevice().type;
  if (type === 'mobile') return 'mobile';
  if (type === 'tablet') return 'tablet';
  if (!type) {
    // Escritorio por UA. iPad con UA de "Macintosh" + pista táctil del cliente ⇒ Tablet.
    if (/Macintosh/i.test(userAgent) && (hint === 'tablet' || hint === 'mobile')) return 'tablet';
    return 'desktop';
  }
  return 'other';
}

/** Normaliza el valor de la cabecera X-Device-Hint (puede venir como string | string[]). */
export function readDeviceHint(raw: string | string[] | undefined | null): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === 'mobile' || v === 'tablet' || v === 'desktop' ? v : null;
}
