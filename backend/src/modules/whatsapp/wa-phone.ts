/**
 * Normalización de teléfonos para WhatsApp: formato E.164 SIN '+', solo dígitos (ej. 51987654321).
 * Perú (+51) es el país por defecto: un celular nacional de 9 dígitos que empieza en 9 se completa con 51.
 */
export const DEFAULT_COUNTRY_CODE = '51';

/**
 * Dirección anónima de WhatsApp ("LID"): algunos contactos llegan identificados por un id interno en
 * lugar de su número. Mientras no se conoce el número real se conversa con "<lid>@lid" (Evolution
 * acepta esa dirección para enviar), y el contacto se fusiona con su número apenas se resuelve.
 */
const LID_ADDRESS = /^(\d{5,24})@lid$/;

export function isLidAddress(value: string | null | undefined): boolean {
  return !!value && LID_ADDRESS.test(value);
}

export function lidAddress(lid: string): string {
  return `${lid}@lid`;
}

/** "1234@lid" → "1234"; cualquier otra cosa → null. */
export function lidOf(value: string | null | undefined): string | null {
  const m = value ? LID_ADDRESS.exec(value) : null;
  return m ? m[1] : null;
}

/** Devuelve el número normalizado o null si no es un número de WhatsApp válido. */
export function normalizePhone(raw: string | null | undefined, countryCode: string = DEFAULT_COUNTRY_CODE): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (isLidAddress(trimmed)) return trimmed;
  const hadPlus = trimmed.startsWith('+') || trimmed.startsWith('00');
  let digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('00')) digits = digits.slice(2);
  if (!digits) return null;
  const cc = (countryCode || DEFAULT_COUNTRY_CODE).replace(/\D/g, '');

  if (!hadPlus) {
    // Celular peruano nacional (9 dígitos que empiezan en 9) → antepone el código de país.
    if (cc === '51' && digits.length === 9 && digits.startsWith('9')) digits = `51${digits}`;
    // Número nacional de otro país indicado explícitamente con su código.
    else if (cc !== '51' && !digits.startsWith(cc)) digits = `${cc}${digits}`;
  }
  // E.164: máximo 15 dígitos; mínimo razonable 8 (código + abonado).
  if (digits.length < 8 || digits.length > 15) return null;
  // Un número peruano con código debe tener 11 dígitos y celular empezando en 9.
  if (digits.startsWith('51') && !(digits.length === 11 && digits[2] === '9')) return null;
  return digits;
}

/** Para mostrar: +51 987 654 321 (agrupa solo los números peruanos). */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  if (isLidAddress(phone)) return 'Número oculto por WhatsApp';
  if (phone.startsWith('51') && phone.length === 11) return `+51 ${phone.slice(2, 5)} ${phone.slice(5, 8)} ${phone.slice(8)}`;
  return `+${phone}`;
}
