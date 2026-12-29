/**
 * FASE 2 · Estado financiero de un pago de reserva / anticipo frente a Caja (pura, sin dependencias):
 * - POR_VERIFICAR: registrado, el dinero aún no se confirmó (no cuenta).
 * - POR_CONFIRMAR_CAJA: efectivo verificado que el dueño de la caja abierta aún no confirmó haber recibido.
 * - VERIFICADO_SIN_CAJA: dinero recibido sin movimiento de caja (bandeja «Conciliaciones y devoluciones»).
 * - VINCULADO_CAJA: entró a caja al registrarlo, al confirmarlo el dueño o vinculado a un movimiento existente.
 * - CONCILIADO: regularizado después con un movimiento nuevo (caja abierta o caja cerrada original).
 * - ANULADO: registro incorrecto anulado (no es devolución).
 */
export type FinancialState = 'POR_VERIFICAR' | 'POR_CONFIRMAR_CAJA' | 'VERIFICADO_SIN_CAJA' | 'VINCULADO_CAJA' | 'CONCILIADO' | 'ANULADO';

export interface MoneyRowLike {
  verification: string;
  kind?: string | null;
  cashMovementId: string | null;
  cashLinkMode: string | null;
  cashConfirmState: string | null;
  pendingCashSessionId: string | null;
}

/** sessionOpen(id) → whether that cash session is still OPEN. */
export function financialStateOf(p: MoneyRowLike, sessionOpen: (id: string) => boolean): FinancialState {
  if (p.verification === 'ANULADO') return 'ANULADO';
  if (p.verification === 'POR_VERIFICAR') return 'POR_VERIFICAR';
  // An applied advance: the money already entered with the advance (no second cash entry).
  if (p.kind === 'ANTICIPO_APLICADO') return 'VINCULADO_CAJA';
  if (p.cashMovementId) return p.cashLinkMode === 'CONCILIACION' || p.cashLinkMode === 'HISTORICO' ? 'CONCILIADO' : 'VINCULADO_CAJA';
  if (p.cashConfirmState === 'PENDIENTE' && p.pendingCashSessionId && sessionOpen(p.pendingCashSessionId)) return 'POR_CONFIRMAR_CAJA';
  return 'VERIFICADO_SIN_CAJA';
}

export const FINANCIAL_STATE_LABEL: Record<FinancialState, string> = {
  POR_VERIFICAR: 'Por verificar',
  POR_CONFIRMAR_CAJA: 'Por confirmar en caja',
  VERIFICADO_SIN_CAJA: 'Verificado sin caja',
  VINCULADO_CAJA: 'Vinculado a caja',
  CONCILIADO: 'Conciliado',
  ANULADO: 'Anulado',
};
