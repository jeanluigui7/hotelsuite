/** Normalización de teléfonos para WhatsApp (misma regla que el backend): E.164 sin '+'; +51 por defecto. */
export function normalizeWaPhone(raw: string | null | undefined, countryCode = '51'): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const hadPlus = trimmed.startsWith('+') || trimmed.startsWith('00');
  let digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('00')) digits = digits.slice(2);
  if (!digits) return null;
  const cc = (countryCode || '51').replace(/\D/g, '');
  if (!hadPlus) {
    if (cc === '51' && digits.length === 9 && digits.startsWith('9')) digits = `51${digits}`;
    else if (cc !== '51' && !digits.startsWith(cc)) digits = `${cc}${digits}`;
  }
  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith('51') && !(digits.length === 11 && digits[2] === '9')) return null;
  return digits;
}

export function formatWaPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  // Contacto que WhatsApp entrega con id anónimo (LID) y cuyo número aún no se conoce.
  if (phone.endsWith('@lid')) return 'Número oculto por WhatsApp';
  if (phone.startsWith('51') && phone.length === 11) return `+51 ${phone.slice(2, 5)} ${phone.slice(5, 8)} ${phone.slice(8)}`;
  return `+${phone}`;
}
