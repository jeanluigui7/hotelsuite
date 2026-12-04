/**
 * Motor PURO de conciliación de dotación BASE de ropa al finalizar una limpieza.
 *
 * Reglas (autorizadas por el usuario):
 *  - La habitación NO puede quedar Disponible si su dotación BASE (por categoría + tamaño) queda
 *    incompleta o con inconsistencias sin resolver.
 *  - Si todos los ítems BASE "se quedan" y la dotación ya está completa → se finaliza SIN reposición
 *    y SIN generar movimientos de inventario.
 *  - Cada faltante se resuelve como REPOSICIÓN FÍSICA (sale del subalmacén del piso) o como
 *    REGULARIZACIÓN (corrección de registro de una prenda físicamente presente; no toca el piso).
 *  - Cada exceso se resuelve retirándolo a LAVANDERÍA (físico) o corrigiendo el REGISTRO (fantasma).
 *
 * Este módulo no conoce Prisma ni Express: solo aritmética + validación, para poder probarlo
 * de forma determinista.
 */

export const normKey = (category: string | null | undefined, size: string | null | undefined): string =>
  `${(category ?? '').trim().toUpperCase()}|${(size ?? '').trim().toUpperCase()}`;

/** Resolución declarada por el usuario para una línea (categoría + tamaño) de la dotación. */
export interface LineResolution {
  category: string;
  size: string | null;
  required: number;          // dotación base (tope = piso)
  presentAfterPickup: number; // unidades físicas que quedan tras el recojo de esta limpieza
  fisico: number;            // reposición física desde el subalmacén (+)
  regulariza: number;        // regularización: prenda ya presente, corrige registro (+)
  lavanderia: number;        // exceso retirado físicamente a lavandería (−)
  registro: number;          // exceso fantasma: corrige registro, sin movimiento físico (−)
}

export interface ReconResult {
  ok: boolean;
  errors: string[];
}

/**
 * Valida que CADA línea de dotación quede EXACTAMENTE en `required` tras aplicar la resolución,
 * y que no se retire más de lo que hay. Devuelve todos los errores (no corta en el primero) para
 * que el frontend/usuario vea el panorama completo.
 */
export function validateReconciliation(lines: LineResolution[]): ReconResult {
  const errors: string[] = [];
  for (const l of lines) {
    const label = `${l.category}${l.size ? ' ' + l.size : ''}`;
    const nums = [l.fisico, l.regulariza, l.lavanderia, l.registro, l.required, l.presentAfterPickup];
    if (nums.some((n) => !Number.isInteger(n) || n < 0)) {
      errors.push(`${label}: cantidades inválidas (deben ser enteros ≥ 0).`);
      continue;
    }
    const removed = l.lavanderia + l.registro;
    const added = l.fisico + l.regulariza;
    if (removed > l.presentAfterPickup + added) {
      errors.push(`${label}: no puede retirar ${removed} (presente ${l.presentAfterPickup}).`);
    }
    const finalQty = l.presentAfterPickup + added - removed;
    if (finalQty !== l.required) {
      errors.push(`${label}: la dotación base requiere ${l.required}, quedaría ${finalQty}. Resuelve el ${finalQty < l.required ? 'faltante' : 'exceso'}.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Estado de una línea para construir el modal (faltante/exceso/ok). */
export interface LinePlan {
  category: string;
  size: string | null;
  required: number;
  presentAfterPickup: number;
  shortfall: number; // unidades que faltan para la dotación
  excess: number;    // unidades por encima de la dotación
}

/** Calcula el plan (faltante/exceso) por línea, dado required y presentAfterPickup. */
export function buildLinePlan(required: number, presentAfterPickup: number): { shortfall: number; excess: number } {
  return {
    shortfall: Math.max(0, required - presentAfterPickup),
    excess: Math.max(0, presentAfterPickup - required),
  };
}

/** ¿La habitación está conciliada (toda línea exactamente en su dotación) sin ninguna acción? */
export function isAlreadyBalanced(lines: { required: number; presentAfterPickup: number }[]): boolean {
  return lines.every((l) => l.presentAfterPickup === l.required);
}
