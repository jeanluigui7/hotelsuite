import type { CashSession } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ForbiddenError } from '../../shared/errors';
import { PAYMENT_METHOD_LABELS } from '../../shared/payments';
import { cashRepository } from '../cash/cash.repository';
import { defaultPorVerificar, type ReservasConfigDto } from '../reservations-config/reservations-config.service';

/**
 * R1-B4 · Reglas compartidas al REGISTRAR un pago de reserva o un anticipo.
 * - Por verificar: no suma al pagado ni al adelanto mínimo y no entra a caja.
 * - Verificado: entra a la caja abierta si corresponde; si no, queda «verificado sin caja».
 */

/** ¿El usuario tiene permiso de aprobación (operations:approve)? */
export function canApprove(scope: RequestScope): boolean {
  return scope.isSuperAdmin || scope.permissions.includes('operations:approve');
}

/**
 * Estado con el que nace el pago. El medio define el valor por defecto (Políticas › Pagos por
 * verificar). Marcar «por verificar» un medio que no lo es por defecto (más prudente) lo puede hacer
 * cualquiera; declarar verificado un medio que por defecto queda por verificar exige aprobación.
 */
export function resolvePorVerificar(scope: RequestScope, cfg: ReservasConfigDto, method: string, requested?: boolean | null): boolean {
  const def = defaultPorVerificar(cfg, method);
  if (requested == null) return def;
  if (def && requested === false && !canApprove(scope)) {
    throw new ForbiddenError(`Los pagos por ${PAYMENT_METHOD_LABELS[method] ?? method} quedan «por verificar» según las Políticas. Solo un perfil con aprobación puede registrarlos como verificados.`);
  }
  return requested;
}

/**
 * Caja en la que entra un pago verificado al registrarlo. El efectivo solo entra a la caja de quien
 * la tiene abierta (es quien recibe el dinero físico); si lo registra otro usuario queda «verificado
 * sin caja» y se concilia luego desde la bandeja. Los virtuales no afectan el efectivo esperado.
 */
export async function registrationCashSession(scope: RequestScope, branchId: string, method: string): Promise<CashSession | null> {
  const open = await cashRepository.findOpen(branchId);
  if (!open) return null;
  if (method === 'CASH' && open.openedByUserId !== scope.userId) return null;
  return open;
}

/**
 * FASE 2 · Custodia del dinero de un pago VERIFICADO al registrarlo (decisión 1 del usuario):
 * - REGISTRO: entra ya a la caja abierta (virtual en cualquier caja abierta; efectivo solo si la caja es
 *   de quien registra). Recibió el dinero quien registra.
 * - PENDIENTE: efectivo registrado por alguien que NO es el dueño de la caja abierta → no entra todavía;
 *   el dueño debe confirmar la recepción física desde su sesión (no afecta su efectivo esperado hasta
 *   entonces). Se declara como receptor al dueño de la caja.
 * - SIN_CAJA: no hay caja abierta → «verificado sin caja» (se regulariza desde la bandeja).
 */
export type CashCustody =
  | { mode: 'REGISTRO'; session: CashSession; receivedByUserId: string }
  | { mode: 'PENDIENTE'; session: CashSession; receivedByUserId: string }
  | { mode: 'SIN_CAJA'; session: null; receivedByUserId: string };

export async function resolveCashCustody(scope: RequestScope, branchId: string, method: string): Promise<CashCustody> {
  const open = await cashRepository.findOpen(branchId);
  if (!open) return { mode: 'SIN_CAJA', session: null, receivedByUserId: scope.userId };
  if (method === 'CASH' && open.openedByUserId !== scope.userId) return { mode: 'PENDIENTE', session: open, receivedByUserId: open.openedByUserId };
  return { mode: 'REGISTRO', session: open, receivedByUserId: scope.userId };
}
