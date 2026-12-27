/**
 * Nombres y apellidos por separado a partir de RENIEC (Clientes y Fidelización · T1).
 *
 * Origen del problema: los formularios con un único campo «Nombre» (check-in, acompañantes) enviaban el
 * nombre completo en `firstName` y `lastName` vacío. Este helper NO separa nombres por reglas (los
 * nombres compuestos lo harían mal): solo usa la separación que ya devolvió RENIEC para ese mismo DNI,
 * y únicamente si el nombre visible no fue editado. En cualquier otro caso se envía lo escrito tal cual.
 */
export interface ReniecParts {
  doc: string;
  firstName: string;
  lastName: string;
  fullName: string;
}

const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toUpperCase();

export function namesForSave(typedName: string, doc: string, parts: ReniecParts | null): { firstName: string; lastName: string } {
  const typed = typedName.trim();
  if (parts && parts.firstName.trim() && parts.doc === doc.trim() && norm(typed) === norm(parts.fullName)) {
    return { firstName: parts.firstName.trim(), lastName: parts.lastName.trim() };
  }
  return { firstName: typed, lastName: '' };
}
