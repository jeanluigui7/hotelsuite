import type { RequestScope } from '../../shared/context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { isAuditRestrictedRole } from '../../shared/rbac';
import { pageMeta, toPrismaPaging, type PaginationParams } from '../../shared/pagination';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { cashRepository } from './cash.repository';
import { RESERVATION_CASH_CATEGORIES, reservationCashRepository } from '../reservations/reservation-cash.repository';
import { refreshSaleReservationMoney } from '../reservations/reservation-money';
import { recordActivity } from '../activity-log/activity.emitter';
import { PAYMENT_METHODS, requiresReference, PAYMENT_REFERENCE_REQUIRED } from '../../shared/payments';
import { operationsConfigService, commissionSnapshot } from '../operations-config/operations-config.service';
import type { CloseCashDto, MovementDto, OpenCashDto } from './cash.schema';

interface RegularizeDebtDto {
  saleId?: string; stayId?: string; method: string; amount: number; reference?: string;
  // HISTORICAL = el dinero YA ingresó en el turno original (no suma al turno actual).
  // NOW = se está cobrando ahora (ingresa al turno abierto actual).
  mode?: 'HISTORICAL' | 'NOW'; targetSessionId?: string; paidAt?: Date | string; note?: string;
}

const FREQUENT_CONCEPTS_KEY = 'cashFrequentConcepts';

/**
 * GATING DE AUDITORÍA: los roles con caja restringida (p. ej. Encargado de Operaciones) solo pueden
 * acceder a cajas PENDIENTES de auditoría. En cuanto la caja queda AUDITADA, pierden el acceso.
 * Super Admin, Gerente y Recepción/Caja no se ven afectados. Se llama en cada lectura de una caja concreta.
 */
function assertCashVisibleToRole(scope: RequestScope, auditStatus: string | null | undefined): void {
  if (isAuditRestrictedRole(scope.roleName) && auditStatus === 'AUDITADA') {
    throw new ForbiddenError('La caja ya fue auditada: tu rol solo puede acceder a cajas pendientes de auditoría.');
  }
}

/** Snapshot serializable de un movimiento para la huella de auditoría (valor anterior/nuevo). */
function snapshotMovement(m: {
  type: string; amount: unknown; concept: string; method?: string | null; reference?: string | null; note?: string | null; category?: string | null;
}) {
  return {
    type: m.type,
    amount: Number(m.amount),
    concept: m.concept,
    method: m.method ?? null,
    reference: m.reference ?? null,
    note: m.note ?? null,
    category: m.category ?? null,
  };
}

/**
 * FASE 2 · Los movimientos de reservas, anticipos y devoluciones no se anulan/corrigen desde la caja
 * genérica: hacerlo dejaría el pago de la reserva desalineado. Se gestionan desde la reserva / bandeja
 * («Anular registro incorrecto» / «Corregir importe o método»).
 */
async function assertNotReservationMovement(mov: { id: string; category: string | null }, action: 'anular' | 'corregir'): Promise<void> {
  if (RESERVATION_CASH_CATEGORIES.includes(mov.category ?? '') || (await reservationCashRepository.isLinked(mov.id))) {
    throw new ConflictError(`Este movimiento pertenece a una reserva o anticipo: no se puede ${action} desde Caja. Hazlo desde la reserva (Reservas › detalle › Pagos) o desde la bandeja «Conciliaciones y devoluciones».`);
  }
}

/** Parsea el JSON de denominaciones del cierre; null si no hay o es inválido. */
function parseDenoms(raw: string | null): { value: number; qty: number }[] | null {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return null;
    return arr
      .map((d) => ({ value: Number((d as { value: unknown }).value), qty: Number((d as { qty: unknown }).qty) }))
      .filter((d) => Number.isFinite(d.value) && Number.isFinite(d.qty));
  } catch {
    return null;
  }
}

async function sessionSummary(id: string, opening: number) {
  const byMethod: Record<string, number> = {};
  for (const m of PAYMENT_METHODS) {
    byMethod[m] = await cashRepository.paymentsTotal(id, m);
  }
  const totalCollected = Object.values(byMethod).reduce((a, b) => a + b, 0);
  const cash = byMethod['CASH'] ?? 0;
  const movementsIn = await cashRepository.movementsTotal(id, 'IN');
  // Solo el efectivo afecta el conteo físico del cajón: ingresos CASH y egresos CASH. R2-A: los
  // egresos virtuales (devolución por Yape/transferencia) quedan aparte en movementsVirtualOut.
  // Hasta R2-A todo egreso se forzaba a CASH, así que el resultado histórico no cambia.
  const movementsOutAll = await cashRepository.movementsTotal(id, 'OUT');
  const movementsOut = await cashRepository.movementsCashOutTotal(id);
  const movementsVirtualOut = Math.round((movementsOutAll - movementsOut) * 100) / 100;
  const movementsCashIn = await cashRepository.movementsCashInTotal(id);
  const expectedCash = Math.round((opening + cash + movementsCashIn - movementsOut) * 100) / 100;
  const salesCount = await cashRepository.salesCount(id);
  // movementsCashIn = SOLO ingresos en efectivo (los virtuales tipo Yape no tocan el cajón). El ticket
  // de cierre usa este (no movementsIn) para "Ingresos en efectivo".
  return { byMethod, totalCollected, movementsIn, movementsCashIn, movementsOut, movementsVirtualOut, expectedCash, salesCount };
}

export const cashService = {
  async current(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findOpen(branchId);
    if (!session) return { session: null };
    const summary = await sessionSummary(session.id, Number(session.openingAmount));
    const movements = await cashRepository.listMovementsDetailed(session.id);
    return { session, summary, movements };
  },

  async open(scope: RequestScope, dto: OpenCashDto) {
    const branchId = requireActiveBranch(scope);
    const existing = await cashRepository.findOpen(branchId);
    if (existing) throw new ConflictError('Ya hay un turno de caja abierto en la sucursal');
    // La caja pertenece al TURNO: exige un turno activo del usuario (el super admin puede operar sin turno).
    const shift = await prisma.workShift.findFirst({ where: { branchId, userId: scope.userId, status: 'ACTIVE' } });
    if (!shift && !scope.isSuperAdmin) throw new ConflictError('Inicia tu turno antes de abrir la caja.');
    const opened = await cashRepository.open({
      branchId,
      openedByUserId: scope.userId,
      openingAmount: dto.openingAmount,
      notes: dto.notes || null,
      workShiftId: shift?.id ?? null,
    });
    void recordActivity(scope, {
      activity: 'CASH_OPEN', area: 'CAJA', entityId: opened.id,
      reference: `Caja #${opened.number ?? ''}`.trim(),
      detail: `Caja abierta · Fondo S/ ${Number(dto.openingAmount).toFixed(2)}`,
      meta: { sessionId: opened.id, number: opened.number, openingAmount: Number(dto.openingAmount) },
    });
    return opened;
  },

  async close(scope: RequestScope, dto: CloseCashDto) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findOpen(branchId);
    if (!session) throw new NotFoundError('No hay un turno abierto');
    const summary = await sessionSummary(session.id, Number(session.openingAmount));
    // FASE 2 · cobros en efectivo de reservas aún sin confirmar: no bloquean el cierre (se avisa en la UI);
    // al cerrar la caja pasan a la bandeja como «verificado sin caja».
    const pendingReceipts = await reservationCashRepository.countPendingReceipts(session.id);
    const closed = await cashRepository.close(session.id, {
      closingAmount: dto.closingAmount,
      expectedAmount: summary.expectedCash,
      notes: dto.notes || null,
      closedByUserId: scope.userId,
      closingDenominations: dto.denominations && dto.denominations.length ? JSON.stringify(dto.denominations) : null,
      // Caja chica declarada al cierre (si no se envía, por defecto la base de apertura).
      pettyCashLeft: dto.pettyCashLeft != null ? dto.pettyCashLeft : Number(session.openingAmount),
    });
    const difference = Math.round((dto.closingAmount - (summary.expectedCash - Number(session.openingAmount))) * 100) / 100;
    void recordActivity(scope, {
      activity: 'CASH_CLOSE', area: 'CAJA', entityId: closed.id,
      reference: `Caja #${closed.number ?? session.number ?? ''}`.trim(),
      detail: `Caja cerrada · Contado S/ ${Number(dto.closingAmount).toFixed(2)} · Cuadre S/ ${difference.toFixed(2)}`,
      meta: { sessionId: closed.id, number: closed.number ?? session.number, counted: Number(dto.closingAmount), expected: summary.expectedCash, difference, pendingReceipts },
    });
    return {
      session: closed,
      summary,
      pendingReceipts,
      // Cuadre = contado − esperado A ENTREGAR (esperado del cajón − caja base). El contado
      // (closingAmount) NO incluye la base; el esperado sí. Igual que el ticket de cuadre.
      difference,
    };
  },

  /**
   * CIERRE FORZADO ADMINISTRATIVO DE CAJA — SIN CONTEO FÍSICO.
   * Lo ejecuta un administrador (scope = actor, NO el dueño de la caja) sobre la caja OPEN del usuario
   * objetivo. Calcula el esperado desde los movimientos reales (sessionSummary) pero NO inventa un
   * conteo físico ni registra automáticamente una diferencia: `closingAmount` queda en null, la caja se
   * marca OBSERVADA ("pendiente de verificación") y se deja huella (CashIntervention FORCE_CLOSE).
   * Conserva TODOS los movimientos y NO genera egresos. Idempotente: si no hay caja abierta del usuario,
   * no hace nada.
   */
  async forceCloseForUser(
    scope: RequestScope,
    targetUserId: string,
    opts: { reason: string; actorName?: string | null },
  ): Promise<{ hadCash: boolean; sessionId?: string; number?: number | null; expectedCash?: number }> {
    const branchId = requireActiveBranch(scope);
    const session = await prisma.cashSession.findFirst({
      where: { branchId, status: 'OPEN', openedByUserId: targetUserId },
    });
    if (!session) return { hadCash: false };
    const opening = Number(session.openingAmount);
    const summary = await sessionSummary(session.id, opening);
    const observation =
      `CIERRE FORZADO ADMINISTRATIVO SIN CONTEO FÍSICO${opts.actorName ? ` por ${opts.actorName}` : ''}. ` +
      `Motivo: ${opts.reason}. Esperado calculado de movimientos: S/ ${summary.expectedCash.toFixed(2)} ` +
      `(no incluye conteo). Diferencia PENDIENTE DE VERIFICACIÓN.`;
    // Sin conteo físico: closingAmount = null (no se declara efectivo contado). El esperado sí se conserva.
    await cashRepository.close(session.id, {
      closingAmount: null,
      expectedAmount: summary.expectedCash,
      notes: observation,
      closedByUserId: scope.userId,
      closingDenominations: null,
      pettyCashLeft: null,
    });
    await cashRepository.setAuditStatus(session.id, { auditStatus: 'OBSERVADA', auditObservation: observation });
    await cashRepository.createIntervention({
      branchId,
      cashSessionId: session.id,
      type: 'FORCE_CLOSE',
      targetKind: 'SESSION',
      targetId: session.id,
      beforeJson: JSON.stringify({ status: 'OPEN', opening }),
      afterJson: JSON.stringify({ status: 'CLOSED', closingAmount: null, expectedCash: summary.expectedCash, forced: true, pendingVerification: true }),
      reason: opts.reason,
      createdByUserId: scope.userId,
    });
    void recordActivity(scope, {
      activity: 'CASH_FORCE_CLOSE', area: 'CAJA', entityId: session.id,
      reference: `Caja #${session.number ?? ''}`.trim(),
      detail: `Cierre forzado de caja sin conteo · Esperado S/ ${summary.expectedCash.toFixed(2)} · Pendiente de verificación`,
      meta: { sessionId: session.id, number: session.number, expected: summary.expectedCash, forced: true, reason: opts.reason, targetUserId },
    });
    return { hadCash: true, sessionId: session.id, number: session.number, expectedCash: summary.expectedCash };
  },

  async addMovement(scope: RequestScope, dto: MovementDto) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findOpen(branchId);
    if (!session) throw new ConflictError('Debe abrir un turno para registrar movimientos');
    // Los egresos siempre salen del efectivo del cajón; el método solo aplica a ingresos.
    const method = dto.type === 'OUT' ? 'CASH' : (dto.method ?? 'CASH');
    const mv = await cashRepository.addMovement({
      cashSessionId: session.id,
      branchId,
      type: dto.type,
      amount: dto.amount,
      concept: dto.concept,
      method,
      reference: dto.reference?.trim() || null,
      note: dto.note?.trim() || null,
      category: dto.category ?? 'MOVEMENT',
      createdByUserId: scope.userId,
    });
    void recordActivity(scope, {
      activity: dto.type === 'IN' ? 'CASH_IN' : 'CASH_OUT', area: 'CAJA', entityId: mv.id,
      reference: `Caja #${session.number ?? ''}`.trim(),
      detail: `${dto.type === 'IN' ? 'Ingreso' : 'Egreso'} · S/ ${Number(dto.amount).toFixed(2)}${method !== 'CASH' ? ` · ${method}` : ''} · ${dto.concept}`,
      meta: { sessionId: session.id, type: dto.type, amount: Number(dto.amount), method, concept: dto.concept, category: dto.category ?? 'MOVEMENT' },
    });
    return mv;
  },

  /** Conceptos frecuentes de movimientos de caja (por sucursal). */
  async frequentConcepts(scope: RequestScope): Promise<string[]> {
    const branchId = requireActiveBranch(scope);
    const raw = await cashRepository.getSetting(branchId, FREQUENT_CONCEPTS_KEY);
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },
  async saveFrequentConcepts(scope: RequestScope, concepts: string[]): Promise<string[]> {
    const branchId = requireActiveBranch(scope);
    const clean = [...new Set(concepts.map((c) => c.trim()).filter(Boolean))].slice(0, 50);
    await cashRepository.upsertSetting(branchId, FREQUENT_CONCEPTS_KEY, JSON.stringify(clean));
    return clean;
  },

  async listSessions(scope: RequestScope, params: PaginationParams, status?: string) {
    const branchId = requireActiveBranch(scope);
    const { skip, take } = toPrismaPaging(params);
    // GATING: el Encargado (rol con caja restringida) no ve las cajas ya AUDITADA en el listado.
    const excludeAuditStatus = isAuditRestrictedRole(scope.roleName) ? 'AUDITADA' : undefined;
    const [rows, total] = await Promise.all([
      cashRepository.listSessions({ branchId, status, skip, take, excludeAuditStatus }),
      cashRepository.countSessions(branchId, status, excludeAuditStatus),
    ]);
    const names = await cashRepository.userNames([
      ...new Set(rows.flatMap((s) => [s.openedByUserId, s.closedByUserId].filter((x): x is string => !!x))),
    ]);
    // Recaudación (total real del turno) por caja, para la columna del listado.
    const recaudacion = await cashRepository.recaudacionBySessions(rows.map((s) => s.id));
    // Cuadre de VIRTUALES por caja (esperado − verificado) para la columna CUADRE de 2 líneas.
    const vdiff = await cashRepository.virtualDiffBySessions(rows.map((s) => s.id));
    const items = await Promise.all(rows.map(async (s) => {
      const closing = s.closingAmount != null ? Number(s.closingAmount) : null;
      const base = Number(s.openingAmount);
      // Cajas AJUSTADAS (con correcciones posteriores al cierre): el esperado guardado quedó
      // desactualizado → se recalcula en vivo para que el cuadre del listado coincida con el detalle.
      let expected = s.expectedAmount != null ? Number(s.expectedAmount) : null;
      if (s.status === 'AJUSTADA' && closing != null) {
        expected = (await sessionSummary(s.id, base)).expectedCash;
      }
      return {
        id: s.id,
        number: s.number,
        status: s.status,
        openingAmount: base,
        closingAmount: closing,
        expectedAmount: expected,
        openedAt: s.openedAt,
        closedAt: s.closedAt,
        openedByName: names.get(s.openedByUserId) ?? '—',
        closedByName: s.closedByUserId ? (names.get(s.closedByUserId) ?? '—') : null,
        // Recaudación = total económico real del turno (todos los conceptos y métodos, sin la base).
        recaudacion: Math.round((recaudacion.get(s.id) ?? 0) * 100) / 100,
        // Cuadre EFECTIVO = contado − esperado A ENTREGAR (esperado del cajón − caja base). El contado
        // (closingAmount) NO incluye la base; el esperado sí. Igual que el ticket de cuadre.
        difference: closing != null && expected != null ? Math.round((closing - (expected - base)) * 100) / 100 : null,
        // Cuadre VIRTUAL = esperado virtual − verificado (0 = OK; >0 = falta verificar/regularizar).
        virtualPending: Math.round(((vdiff.get(s.id)?.expected ?? 0) - (vdiff.get(s.id)?.verified ?? 0)) * 100) / 100,
        virtualExpected: Math.round((vdiff.get(s.id)?.expected ?? 0) * 100) / 100,
        // Estado de AUDITORÍA administrativa (independiente del estado operativo).
        auditStatus: s.auditStatus,
      };
    }));
    return { items, meta: pageMeta(params, total) };
  },

  /** Cuadro de turno: resumen completo de un turno. */
  async report(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findById(id);
    if (!session || session.branchId !== branchId) throw new NotFoundError('Turno no encontrado');
    assertCashVisibleToRole(scope, session.auditStatus);

    const summary = await sessionSummary(id, Number(session.openingAmount));
    const movements = await cashRepository.listMovements(id);

    const items = await cashRepository.saleItems(id);
    const byItemMap = new Map<string, { description: string; quantity: number; total: number }>();
    for (const it of items) {
      const entry = byItemMap.get(it.description) ?? { description: it.description, quantity: 0, total: 0 };
      entry.quantity += it.quantity;
      entry.total = Math.round((entry.total + Number(it.subtotal)) * 100) / 100;
      byItemMap.set(it.description, entry);
    }

    return {
      session,
      summary,
      movements,
      byItem: [...byItemMap.values()].sort((a, b) => b.total - a.total),
      countedAmount: session.closingAmount,
      // Cuadre = contado − esperado A ENTREGAR (esperado del cajón − caja base). El contado NO incluye
      // la base; el esperado sí. Igual que el ticket de cuadre y el listado de cajas.
      difference:
        session.closingAmount != null
          ? Math.round((Number(session.closingAmount) - (summary.expectedCash - Number(session.openingAmount))) * 100) / 100
          : null,
    };
  },

  /** Detalle VER de un movimiento del feed: se adapta a venta o a movimiento de caja. Incluye historial. */
  async movementDetail(scope: RequestScope, params: { saleId?: string; movementId?: string }) {
    const branchId = requireActiveBranch(scope);
    const round = (n: number) => Math.round(n * 100) / 100;

    if (params.saleId) {
      const sale = await cashRepository.saleById(params.saleId);
      if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
      const stayMap = sale.stayId ? await cashRepository.stayInfo([sale.stayId]) : new Map();
      const info = sale.stayId ? stayMap.get(sale.stayId) : undefined;
      const names = await cashRepository.userNames([sale.createdByUserId].filter((x): x is string => !!x));
      const session = sale.cashSessionId ? await cashRepository.findById(sale.cashSessionId) : null;
      assertCashVisibleToRole(scope, session?.auditStatus);
      const history = await this.buildHistory(sale.id);
      // Comisión POS: se muestra el SNAPSHOT congelado al cobrar (neto + comisión = total cobrado en
      // POS). NO se recalcula con la tasa vigente: los pagos históricos sin snapshot muestran solo el
      // neto (dato de comisión desconocido, no se reconstruye con la configuración actual).
      const payments = sale.payments.map((p) => {
        const amount = Number(p.amount);
        const hasSnap = p.grossCharged != null;
        return {
          method: p.method, amount, code: p.reference ?? null, time: p.createdAt,
          commissionPct: hasSnap ? Number(p.commissionPct ?? 0) : null,
          commission: hasSnap ? Number(p.commissionAmount ?? 0) : null,
          grossCharged: hasSnap ? Number(p.grossCharged) : null,
        };
      });
      return {
        kind: 'SALE' as const,
        id: sale.id,
        time: sale.createdAt,
        status: sale.status,
        total: Number(sale.total),
        unregistered: sale.unregistered,
        verifyStatus: sale.verifyStatus,
        room: info?.room || null,
        guest: info?.guest || sale.customerName || null,
        folio: info?.folioCode || null,
        user: sale.createdByUserId ? (names.get(sale.createdByUserId) ?? null) : null,
        sessionId: sale.cashSessionId,
        sessionNumber: session?.number ?? null,
        items: sale.items.map((it) => ({ id: it.id, productId: it.productId, description: it.description, quantity: it.quantity, unitPrice: Number(it.unitPrice), subtotal: Number(it.subtotal) })),
        payments,
        history,
      };
    }

    if (params.movementId) {
      const m = await cashRepository.findMovement(params.movementId);
      if (!m || m.branchId !== branchId) throw new NotFoundError('Movimiento no encontrado');
      const names = await cashRepository.userNames([m.createdByUserId, m.voidedByUserId].filter((x): x is string => !!x));
      const session = await cashRepository.findById(m.cashSessionId);
      assertCashVisibleToRole(scope, session?.auditStatus);
      const history = await this.buildHistory(m.id);
      // FASE 2 · origen en reservas: código, pago/anticipo/devolución, quién recibió el dinero y cómo se vinculó a caja.
      const link = (await reservationCashRepository.linksForMovements([m.id])).get(m.id) ?? null;
      const linkNames = link ? await cashRepository.userNames([link.receivedByUserId, link.createdByUserId].filter((x): x is string => !!x)) : new Map<string, string>();
      const LINK_MODE: Record<string, string> = { REGISTRO: 'Registrado en caja al cobrar', CONFIRMACION: 'Confirmado por el responsable de caja', VINCULO: 'Vinculado a un movimiento existente', CONCILIACION: 'Conciliado en caja abierta', HISTORICO: 'Regularizado en la caja original' };
      const KIND: Record<string, string> = { ANTICIPO_RESERVA: 'Anticipo de reserva', ABONO: 'Abono adicional', ANTICIPO: 'Anticipo', DEVOLUCION: 'Devolución' };
      const reservation = link
        ? {
            source: link.source, id: link.id, reservationId: link.reservationId, code: link.code, client: link.client,
            kind: link.kind, kindLabel: KIND[link.kind] ?? link.kind, amount: link.amount, method: link.method, verification: link.verification,
            receivedBy: link.receivedByUserId ? linkNames.get(link.receivedByUserId) ?? null : null,
            registeredBy: link.createdByUserId ? linkNames.get(link.createdByUserId) ?? null : null,
            linkMode: link.cashLinkMode, linkModeLabel: link.cashLinkMode ? LINK_MODE[link.cashLinkMode] ?? link.cashLinkMode : null,
            regularizationReason: link.regularizationReason, paidAt: link.paidAt,
          }
        : null;
      return {
        kind: 'MOVEMENT' as const,
        reservation,
        id: m.id,
        time: m.createdAt,
        type: m.type,
        concept: m.concept,
        amount: round(Number(m.amount)),
        method: m.method ?? 'CASH',
        reference: m.reference ?? null,
        note: m.note ?? null,
        category: m.category ?? 'MOVEMENT',
        status: m.voided ? 'ANULADO' : 'NORMAL',
        voidReason: m.voidReason ?? null,
        voidedBy: m.voidedByUserId ? (names.get(m.voidedByUserId) ?? null) : null,
        voidedAt: m.voidedAt,
        user: m.createdByUserId ? (names.get(m.createdByUserId) ?? null) : null,
        sessionId: m.cashSessionId,
        sessionNumber: session?.number ?? null,
        history,
      };
    }

    throw new NotFoundError('Indique la venta o el movimiento a consultar');
  },

  /** Historial de intervenciones (correcciones/anulaciones) que apuntan a un objeto. */
  async buildHistory(targetId: string) {
    const rows = await cashRepository.interventionsForTarget(targetId);
    const ids = [...new Set(rows.map((r) => r.createdByUserId).filter((x): x is string => !!x))];
    const names = ids.length ? await cashRepository.userNames(ids) : new Map<string, string>();
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      before: r.beforeJson ? (JSON.parse(r.beforeJson) as unknown) : null,
      after: r.afterJson ? (JSON.parse(r.afterJson) as unknown) : null,
      reason: r.reason,
      createdAt: r.createdAt,
      user: r.createdByUserId ? (names.get(r.createdByUserId) ?? null) : null,
    }));
  },

  /**
   * Regulariza/cobra una DEUDA desde los movimientos de caja. Dos modos:
   *  - HISTORICAL: el dinero YA ingresó en el turno original (p. ej. la recepción recibió el Yape
   *    pero no lo registró). El pago se atribuye a la CAJA ORIGINAL con la FECHA original y NO suma
   *    al turno actual; la caja original queda AJUSTADA con huella.
   *  - NOW: se está cobrando ahora → el pago entra al turno ABIERTO actual, con la fecha de hoy.
   * saleId = abona a una venta con saldo; stayId = crea el cargo de hospedaje no registrado + su pago.
   */
  async regularizeDebt(scope: RequestScope, sessionId: string, dto: RegularizeDebtDto) {
    const branchId = requireActiveBranch(scope);
    if (requiresReference(dto.method) && !(dto.reference && dto.reference.trim())) throw new ValidationError(PAYMENT_REFERENCE_REQUIRED);
    const ref = dto.reference?.trim() || null;
    const mode = dto.mode ?? 'NOW';

    // Caja/turno destino del pago y fecha a registrar según el modo.
    let target;
    if (mode === 'HISTORICAL') {
      target = await cashRepository.findById(dto.targetSessionId || sessionId);
      if (!target || target.branchId !== branchId) throw new NotFoundError('Caja original no encontrada');
    } else {
      target = await cashRepository.findOpen(branchId);
      if (!target) throw new ConflictError('No hay caja abierta para cobrar ahora. Abre caja o marca "ya fue pagado en el turno original".');
    }
    const when = mode === 'HISTORICAL' ? (dto.paidAt ? new Date(dto.paidAt) : target.openedAt) : new Date();
    // Snapshot de comisión POS congelado al cobrar (misma tasa vigente que usaría el POS).
    const opsCfg = await operationsConfigService.get(scope);

    const result = await prisma.$transaction(async (tx) => {
      if (dto.saleId) {
        const sale = await tx.sale.findUnique({ where: { id: dto.saleId }, include: { payments: true } });
        if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
        const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);
        const saldo = Math.round((Number(sale.total) - paid) * 100) / 100;
        if (saldo <= 0) throw new ConflictError('La venta ya está pagada');
        const pay = Math.min(dto.amount, saldo);
        const snap = commissionSnapshot(opsCfg, dto.method, pay);
        await tx.payment.create({ data: { branchId, saleId: sale.id, method: dto.method, amount: pay, reference: ref, cashSessionId: target.id, createdByUserId: scope.userId, createdAt: when, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged } });
        if (paid + pay >= Number(sale.total) - 0.001) await tx.sale.update({ where: { id: sale.id }, data: { status: 'PAID' } });
        return { saleId: sale.id, amount: pay };
      }
      // stayId: estancia sin cargo registrado → crea la venta del hospedaje + su pago.
      const stay = await tx.stay.findUnique({ where: { id: dto.stayId! }, include: { room: true, rate: true } });
      if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
      const existing = await tx.sale.findFirst({ where: { stayId: stay.id, status: { not: 'CANCELLED' } } });
      if (existing) throw new ConflictError('La estancia ya tiene un cargo registrado');
      const price = Math.round(Number(stay.priceAgreed) * 100) / 100;
      const pay = Math.min(dto.amount, price);
      const desc = `Tarifa: ${stay.rate?.label || 'Hospedaje'}`;
      const snap = commissionSnapshot(opsCfg, dto.method, pay);
      const sale = await tx.sale.create({
        data: {
          branchId, stayId: stay.id, cashSessionId: target.id, total: price, createdAt: when,
          status: pay >= price - 0.001 ? 'PAID' : 'OPEN', createdByUserId: scope.userId,
          items: { create: [{ description: desc, quantity: 1, unitPrice: price, subtotal: price }] },
          payments: { create: [{ branchId, method: dto.method, amount: pay, reference: ref, cashSessionId: target.id, createdByUserId: scope.userId, createdAt: when, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged }] },
        },
      });
      return { saleId: sale.id, amount: pay };
    });

    // Solo se marca AJUSTADA si la caja destino ya estaba cerrada (regularización histórica).
    if (target.status !== 'OPEN') {
      await cashRepository.createIntervention({
        branchId, cashSessionId: target.id, type: 'CORRECTION', targetKind: 'SALE', targetId: result.saleId,
        beforeJson: null,
        afterJson: JSON.stringify({ regularizeDebt: true, mode, method: dto.method, amount: result.amount, paidAt: when.toISOString() }),
        reason: dto.note?.trim() || (mode === 'HISTORICAL' ? 'Regularización de pago histórico (ya ingresó en el turno original)' : 'Regularización de deuda desde movimientos de caja'),
        createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(target.id);
    }
    // FASE 2 · si la deuda es de una estancia de reserva, actualiza su «cobrado en estadía» y su saldo.
    await refreshSaleReservationMoney(result.saleId);
    return { ...result, sessionId: target.id, mode };
  },

  /** Reabre un turno cerrado. Solo Admin/Superadmin; no puede haber otro turno abierto en la sucursal. */
  async reopen(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    if (!(scope.isSuperAdmin || scope.permissions.includes('settings:edit'))) {
      throw new ConflictError('Solo un administrador puede reabrir una caja.');
    }
    const session = await cashRepository.findById(id);
    if (!session || session.branchId !== branchId) throw new NotFoundError('Turno no encontrado');
    if (session.status === 'OPEN') throw new ConflictError('El turno ya está abierto');
    const open = await cashRepository.findOpen(branchId);
    if (open) throw new ConflictError('Ya hay un turno abierto; ciérrelo antes de reabrir otro');
    // Conserva la trazabilidad del cierre original antes de reabrir.
    await cashRepository.createIntervention({
      branchId,
      cashSessionId: id,
      type: 'REOPEN',
      targetKind: 'SESSION',
      targetId: id,
      beforeJson: JSON.stringify({
        status: session.status,
        closedAt: session.closedAt,
        closingAmount: session.closingAmount != null ? Number(session.closingAmount) : null,
        expectedAmount: session.expectedAmount != null ? Number(session.expectedAmount) : null,
        closedByUserId: session.closedByUserId ?? null,
      }),
      afterJson: JSON.stringify({ status: 'OPEN' }),
      reason: null,
      createdByUserId: scope.userId,
    });
    // Reabrir invalida cualquier auditoría cerrada: vuelve a EN_PROCESO (se re-auditará al re-cerrar).
    if (session.auditStatus === 'AUDITADA') await cashRepository.setAuditStatus(id, { auditStatus: 'EN_PROCESO' });
    return cashRepository.reopen(id);
  },

  /**
   * Acción de AUDITORÍA administrativa de una caja (Fase B): iniciar / observar / finalizar.
   * Reglas: solo cajas cerradas; FINALIZAR exige efectivo y virtuales resueltos (si no, se marca
   * Observada o se regulariza). Si luego se corrige/anula/reabre algo, `markAdjusted` reabre la auditoría.
   */
  async auditAction(scope: RequestScope, id: string, dto: { action: 'START' | 'OBSERVE' | 'FINALIZE'; observation?: string }) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findById(id);
    if (!session || session.branchId !== branchId) throw new NotFoundError('Turno no encontrado');
    if (session.status === 'OPEN') throw new ConflictError('No se puede auditar una caja abierta. Ciérrela primero.');
    const stamp = { auditedByUserId: scope.userId, auditedAt: new Date() };
    if (dto.action === 'START') {
      // Límite de UNA auditoría a la vez para roles con caja restringida (Encargado de Operaciones):
      // si ya tiene otra EN_PROCESO/OBSERVADA, no puede iniciar otra hasta finalizarla.
      if (isAuditRestrictedRole(scope.roleName) && session.auditStatus !== 'EN_PROCESO' && session.auditStatus !== 'OBSERVADA') {
        const other = await cashRepository.findInProgressAuditByUser(branchId, scope.userId, id);
        if (other) throw new ConflictError(`Ya tienes una auditoría en proceso (Caja #${other.number ?? '—'}). Finalízala antes de iniciar otra.`);
      }
      await cashRepository.setAuditStatus(id, { auditStatus: 'EN_PROCESO', ...stamp });
    } else if (dto.action === 'OBSERVE') {
      const obs = dto.observation?.trim();
      if (!obs) throw new ValidationError('Indica la observación administrativa.');
      await cashRepository.setAuditStatus(id, { auditStatus: 'OBSERVADA', auditObservation: obs, ...stamp });
    } else {
      // FINALIZE: efectivo y virtuales deben estar resueltos.
      const base = Number(session.openingAmount);
      const expected = session.status === 'AJUSTADA' || session.expectedAmount == null ? (await sessionSummary(id, base)).expectedCash : Number(session.expectedAmount);
      const closing = session.closingAmount != null ? Number(session.closingAmount) : null;
      const cashDiff = closing != null ? Math.round((closing - (expected - base)) * 100) / 100 : 0;
      const vd = (await cashRepository.virtualDiffBySessions([id])).get(id) ?? { expected: 0, verified: 0 };
      const virtualPending = Math.round((vd.expected - vd.verified) * 100) / 100;
      const problems: string[] = [];
      if (cashDiff !== 0) problems.push(`efectivo sin cuadrar (${cashDiff > 0 ? '+' : ''}S/ ${cashDiff.toFixed(2)})`);
      if (virtualPending > 0.001) problems.push(`virtuales sin verificar (S/ ${virtualPending.toFixed(2)})`);
      if (problems.length) throw new ConflictError(`No se puede finalizar la auditoría: ${problems.join(' y ')}. Regulariza/verifica o marca la caja como Observada.`);
      await cashRepository.setAuditStatus(id, { auditStatus: 'AUDITADA', auditObservation: null, ...stamp });
    }
    const updated = await cashRepository.findById(id);
    const auditedByName = updated?.auditedByUserId ? ((await cashRepository.userNames([updated.auditedByUserId])).get(updated.auditedByUserId) ?? null) : null;
    return { auditStatus: updated?.auditStatus ?? null, auditedByName, auditedAt: updated?.auditedAt ?? null, auditObservation: updated?.auditObservation ?? null };
  },

  /** Edita un movimiento de caja (corrección: monto/concepto/tipo/método/comprobante/observación).
   *  Deja huella de auditoría (valor anterior → nuevo) y, si la caja ya estaba cerrada, la marca AJUSTADA. */
  async updateMovement(scope: RequestScope, id: string, dto: { type?: string; amount?: number; concept?: string; method?: string; reference?: string; note?: string; category?: string; reason?: string }) {
    const branchId = requireActiveBranch(scope);
    const mov = await cashRepository.findMovement(id);
    if (!mov || mov.branchId !== branchId) throw new NotFoundError('Movimiento no encontrado');
    if (mov.voided) throw new ConflictError('El movimiento está anulado; no puede corregirse');
    await assertNotReservationMovement(mov, 'corregir');
    const before = snapshotMovement(mov);
    const data: { type?: string; amount?: number; concept?: string; method?: string; reference?: string | null; note?: string | null; category?: string } = {
      type: dto.type, amount: dto.amount, concept: dto.concept, category: dto.category,
    };
    // FASE 2 · se conserva el método del movimiento salvo que se cambie explícitamente (antes, pasar a
    // egreso forzaba efectivo y corrompía devoluciones/egresos virtuales).
    if (dto.method !== undefined) data.method = dto.method;
    if (dto.reference !== undefined) data.reference = dto.reference.trim() || null;
    if (dto.note !== undefined) data.note = dto.note.trim() || null;
    const updated = await cashRepository.updateMovement(id, data);
    await cashRepository.createIntervention({
      branchId,
      cashSessionId: mov.cashSessionId,
      type: 'CORRECTION',
      targetKind: 'MOVEMENT',
      targetId: id,
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify(snapshotMovement(updated)),
      reason: dto.reason?.trim() || null,
      createdByUserId: scope.userId,
    });
    await cashRepository.markAdjusted(mov.cashSessionId);
    return updated;
  },

  /** Anula un movimiento de caja (soft-void: se conserva para auditoría, sale de los totales).
   *  Deja huella de auditoría y, si la caja ya estaba cerrada, la marca AJUSTADA. */
  async deleteMovement(scope: RequestScope, id: string, reason?: string) {
    const branchId = requireActiveBranch(scope);
    const mov = await cashRepository.findMovement(id);
    if (!mov || mov.branchId !== branchId) throw new NotFoundError('Movimiento no encontrado');
    if (mov.voided) throw new ConflictError('El movimiento ya está anulado');
    await assertNotReservationMovement(mov, 'anular');
    await cashRepository.voidMovement(id, scope.userId, reason?.trim() || null);
    await cashRepository.createIntervention({
      branchId,
      cashSessionId: mov.cashSessionId,
      type: 'VOID',
      targetKind: 'MOVEMENT',
      targetId: id,
      beforeJson: JSON.stringify(snapshotMovement(mov)),
      afterJson: null,
      reason: reason?.trim() || null,
      createdByUserId: scope.userId,
    });
    await cashRepository.markAdjusted(mov.cashSessionId);
    return { success: true };
  },

  /**
   * Detalle completo de un turno para el modal de caja: tarjetas por categoría,
   * barra por método y la lista de movimientos tipados (Hospedaje / Renovación /
   * Producto / Servicio / Ingreso / Egreso).
   */
  async detail(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const session = await cashRepository.findById(id);
    if (!session || session.branchId !== branchId) throw new NotFoundError('Turno no encontrado');
    assertCashVisibleToRole(scope, session.auditStatus);

    const [sales, movements] = await Promise.all([
      cashRepository.sessionSales(id),
      cashRepository.listMovementsAll(id), // FASE 2 · incluye anulados (se muestran como ANULADO)
    ]);
    // Cobros recibidos en este turno de ventas de OTRO turno (deudas previas, ej. renovación de ayer
    // pagada hoy): ya suman en el total por método, pero sin fila propia en los movimientos.
    const extPayments = await cashRepository.externalSessionPayments(id, sales.map((s) => s.id));

    const productIds = [...new Set([...sales.flatMap((s) => s.items), ...extPayments.flatMap((p) => p.sale.items)].map((i) => i.productId).filter((x): x is string => !!x))];
    const stayIds = [...new Set([...sales.map((s) => s.stayId), ...extPayments.map((p) => p.sale.stayId)].filter((x): x is string => !!x))];
    // External customers (sales linked to a guest without a stay): name + document for the debt rows.
    const externalGuestIds = [...new Set([...sales, ...extPayments.map((p) => p.sale)].filter((s) => !s.stayId && s.guestId).map((s) => s.guestId as string))];
    const [productTypes, stayInfo, names, guestInfo] = await Promise.all([
      cashRepository.productTypes(productIds),
      cashRepository.stayInfo(stayIds),
      cashRepository.userNames([session.openedByUserId, session.closedByUserId, session.auditedByUserId].filter((x): x is string => !!x)),
      cashRepository.guestInfo(externalGuestIds),
    ]);
    /** Customer label of a sale without a stay: registered guest (name + document) or the free-text name. */
    const externalCustomer = (s: { stayId: string | null; guestId: string | null; customerName: string | null }): string | null =>
      s.stayId ? null : (s.guestId ? guestInfo.get(s.guestId)?.label : null) ?? s.customerName ?? null;

    const round = (n: number) => Math.round(n * 100) / 100;
    // Clasificación: PRIORIZA el dato persistido en la línea (SaleItem.conceptKind = SERVICE | PENALTY).
    // La regex es solo respaldo para ventas legadas sin ese dato. "Tiempo extra" (extensión por horas)
    // = PENALIDAD; "renovación por noches" = HOSPEDAJE; alquileres normales (Tarifa: …) = HOSPEDAJE.
    const rxExtra = /tiempo extra|tiempo excedido|hora extra/i;
    const rxRenewal = /renovaci|extensi/i;
    const rxRoom = /^tarifa[:\s]|pernocta|hospedaje|servicio de hospedaje|early|d[ií]a hotelero/i;
    const itemType = (desc: string, productId: string | null, conceptKind?: string | null): 'HOSPEDAJE' | 'RENOVACION' | 'PRODUCTO' | 'SERVICIO' | 'PENALTY' => {
      if (conceptKind === 'PENALTY') return 'PENALTY';
      if (conceptKind === 'SERVICE') return 'SERVICIO';
      if (!productId && rxExtra.test(desc)) return 'PENALTY';
      if (rxRenewal.test(desc)) return 'RENOVACION';
      if (!productId && rxRoom.test(desc)) return 'HOSPEDAJE';
      if (productId) return productTypes.get(productId) === 'SERVICIO' ? 'SERVICIO' : 'PRODUCTO';
      return 'SERVICIO';
    };
    // Categoría de ticket a la que pertenece cada tipo de ítem (servicios y penalidades juntos).
    const ticketCat = (t: string): 'HOSPEDAJE' | 'PRODUCTO' | 'SERVICIO' => (t === 'HOSPEDAJE' || t === 'RENOVACION' ? 'HOSPEDAJE' : t === 'PRODUCTO' ? 'PRODUCTO' : 'SERVICIO');

    // ── CONCEPTO → TIPO (solo presentación; NO altera montos/cálculos). Servicios y penalidades
    // comparten CONCEPTO 'SERVPEN' (etiqueta "Servicios/Penalidades") y se distinguen por TIPO. ──
    const CONCEPTO_OF: Record<string, string> = { HOSPEDAJE: 'HOSPEDAJE', RENOVACION: 'HOSPEDAJE', PRODUCTO: 'PRODUCTOS', SERVICIO: 'SERVPEN', PENALTY: 'SERVPEN' };
    /** concepto + tipo de una línea de venta a partir de su itemType y su descripción. */
    const conceptoTipo = (t: string, desc: string): { concepto: string; tipo: string } => {
      const concepto = CONCEPTO_OF[t] ?? 'SERVPEN';
      let tipo: string;
      if (concepto === 'HOSPEDAJE') tipo = rxRenewal.test(desc) ? 'RENOVACIÓN' : /early/i.test(desc) ? 'EARLY CHECK-IN' : 'CHECK-IN';
      else if (concepto === 'PRODUCTOS') tipo = /^frigobar/i.test(desc) ? 'FRIGOBAR' : 'VENTA DIRECTA';
      else tipo = t === 'PENALTY' ? 'PENALIDAD' : 'SERVICIO';
      return { concepto, tipo };
    };
    /** Limpia la descripción para la vista: sin "Tarifa:"/"Frigobar:", sin " - Hab. N"; agrega el cliente. */
    const cleanDesc = (raw: string, guestShort?: string | null): string => {
      let d = (raw || '').trim();
      d = d.replace(/^tarifa\s*[:-]?\s*/i, '').replace(/^frigobar\s*[:-]?\s*/i, '');
      d = d.replace(/\s*[–-]\s*hab\.?\s*\S+\s*$/i, '').trim();
      return guestShort ? `${d} - ${guestShort}`.trim() : d;
    };

    // Método a nivel de venta: único → ese; varios → MIXTO; sin pago → PENDIENTE.
    const saleMethod = (payments: { method: string }[]): string => {
      const set = new Set(payments.map((p) => p.method));
      if (set.size === 0) return 'PENDIENTE';
      if (set.size === 1) return [...set][0];
      return 'MIXTO';
    };

    const cards = { ventasHospedaje: 0, ventasProductos: 0, serviciosOtros: 0, deudasPendientes: 0, efectivo: 0, ajustes: 0 };
    let anulaciones = 0;
    const feed: {
      id: string; saleId: string | null; time: Date; type: string; concepto: string; tipo: string; guest: string | null; description: string;
      amount: number; method: string; status: 'NORMAL' | 'ANULADO'; verify?: string | null; unregistered?: boolean; courtesy?: boolean; modality?: string;
      room?: string | null; stayId?: string | null;
      // FASE 2 · movimientos de reservas/anticipos/devoluciones (acciones redirigen a la reserva).
      reservationId?: string | null; reservationCode?: string | null; moneySource?: string | null; moneyId?: string | null;
      direction?: 'IN' | 'OUT'; responsable?: string | null;
    }[] = [];
    // Desglose por categoría y método basado en PAGOS reales (distribuye pagos mixtos por peso de
    // cada categoría en la venta) → el total por método SIEMPRE cuadra con el total de la categoría.
    const emptyCat = () => ({ total: 0, byMethod: {} as Record<string, number> });
    const categories = { HOSPEDAJE: emptyCat(), PRODUCTO: emptyCat(), SERVICIO: emptyCat() };
    const addCat = (cat: 'HOSPEDAJE' | 'PRODUCTO' | 'SERVICIO', method: string, amount: number) => {
      categories[cat].total = round(categories[cat].total + amount);
      categories[cat].byMethod[method] = round((categories[cat].byMethod[method] ?? 0) + amount);
    };
    // Etapa 4 — REGULARIZACIONES: desglose de ventas no registradas por clasificación (subconjunto informativo).
    const regs = {
      cobradas: { count: 0, amount: 0 },
      noCobradas: { count: 0, amount: 0 },
      porVerificar: { count: 0, amount: 0 },
    };
    // Etapa 5 — DEUDAS PENDIENTES: snapshot itemizado de obligaciones del turno al cierre.
    const debts: { saleId: string; concepto: string; tipo: string; room: string | null; importe: number; time: Date; estado: string; folio: string | null; guest?: string | null }[] = [];

    for (const sale of sales) {
      const cancelled = sale.status === 'CANCELLED';
      const method = saleMethod(sale.payments);
      const info = sale.stayId ? stayInfo.get(sale.stayId) : undefined;
      const folio = info?.folioCode ?? null;
      if (cancelled) { anulaciones = round(anulaciones + Number(sale.total)); }

      // Ventas no registradas (regularizaciones): fuente única = la propia venta marcada.
      if (!cancelled && sale.unregistered) {
        const amount = Number(sale.total);
        const vs = sale.verifyStatus ?? 'POR_VERIFICAR';
        // Descripción legible = nombre(s) del producto de la venta no registrada (antes salía el genérico
        // "Venta no registrada"); la naturaleza no-registrada la marcan el badge y el estado de verificación.
        const prodName = sale.items.map((it) => it.description).filter(Boolean).join(', ') || sale.customerName || 'Venta no registrada';
        // COBRADA/REGULARIZADA sí tiene Payment(s) real(es) con su medio → su detalle muestra el medio
        // real (no "PENDIENTE") y se distribuye por método en el desglose por categoría, para que el
        // ticket administrable y el cuadro por método la sumen igual que el card "Ventas Productos".
        let rowMethod = 'PENDIENTE';
        if (vs === 'REGULARIZADA') {
          regs.cobradas.count++; regs.cobradas.amount = round(regs.cobradas.amount + amount);
          cards.ventasProductos = round(cards.ventasProductos + amount);
          rowMethod = method;
          for (const p of sale.payments) addCat('PRODUCTO', p.method, round(Number(p.amount)));
        }
        else if (vs === 'NO_COBRADA') { regs.noCobradas.count++; regs.noCobradas.amount = round(regs.noCobradas.amount + amount); cards.deudasPendientes = round(cards.deudasPendientes + amount); debts.push({ saleId: sale.id, concepto: prodName, tipo: 'VENTA_NO_COBRADA', room: info?.room || null, importe: amount, time: sale.createdAt, estado: 'NO_COBRADA', folio }); }
        else { regs.porVerificar.count++; regs.porVerificar.amount = round(regs.porVerificar.amount + amount); }
        feed.push({ id: sale.id, saleId: sale.id, time: sale.createdAt, type: 'PRODUCTO', concepto: 'AJUSTES', tipo: 'VENTA EXTRAORDINARIA', guest: info?.guestShort || null, description: cleanDesc(prodName, info?.guestShort), amount, method: rowMethod, status: 'NORMAL', verify: vs, unregistered: true, room: info?.room ?? null, stayId: sale.stayId ?? null });
        continue;
      }

      const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);
      const pendiente = round(Math.max(0, Number(sale.total) - paid));
      if (!cancelled && pendiente > 0) {
        cards.deudasPendientes = round(cards.deudasPendientes + pendiente);
        const types = new Set(sale.items.map((it) => itemType(it.description, it.productId, it.conceptKind)));
        const tipo = types.has('RENOVACION') ? 'RENOVACION' : types.has('HOSPEDAJE') ? 'HOSPEDAJE' : types.has('PRODUCTO') ? 'PRODUCTO' : 'SERVICIO';
        const concepto = sale.items.map((it) => it.description).join(', ') || 'Venta';
        debts.push({ saleId: sale.id, concepto, tipo, room: info?.room || null, importe: pendiente, time: sale.createdAt, estado: paid > 0 ? 'PARCIAL' : 'PENDIENTE', folio, guest: externalCustomer(sale) });
      }

      const catWeight: Record<'HOSPEDAJE' | 'PRODUCTO' | 'SERVICIO', number> = { HOSPEDAJE: 0, PRODUCTO: 0, SERVICIO: 0 };
      for (const it of sale.items) {
        const t = itemType(it.description, it.productId, it.conceptKind);
        const amount = Number(it.subtotal);
        // Línea anulada (por línea) o venta completa anulada → excluida de los totales válidos.
        const itemVoided = cancelled || it.voided;
        if (!itemVoided) {
          if (t === 'HOSPEDAJE' || t === 'RENOVACION') cards.ventasHospedaje = round(cards.ventasHospedaje + amount);
          else if (t === 'PRODUCTO') cards.ventasProductos = round(cards.ventasProductos + amount);
          else cards.serviciosOtros = round(cards.serviciosOtros + amount);
          catWeight[ticketCat(t)] += amount;
        } else if (it.voided && !cancelled) {
          anulaciones = round(anulaciones + amount); // anulación de una línea (la venta sigue vigente)
        }
        const ct = conceptoTipo(t, it.description);
        feed.push({
          id: it.id,
          saleId: sale.id,
          time: sale.createdAt,
          type: t,
          concepto: ct.concepto,
          tipo: ct.tipo,
          guest: info?.guestShort || null,
          description: cleanDesc(it.description, info?.guestShort),
          amount,
          // Cortesía/Incluido: método "No aplica" (sin cobro). Un importe 0 por sí solo NO implica
          // cortesía; la etiqueta depende de la MODALIDAD guardada (courtesy o modality=INCLUIDO).
          method: (it.courtesy || it.modality === 'INCLUIDO') ? 'NO_APLICA' : method,
          status: itemVoided ? 'ANULADO' : 'NORMAL',
          courtesy: it.courtesy,
          modality: it.modality,
          room: info?.room ?? null,
          stayId: sale.stayId ?? null,
        });
      }
      // Atribuye cada PAGO al concepto que realmente cubrió. En pagos mixtos, primero se asigna por
      // COINCIDENCIA EXACTA (ej.: efectivo 50 = hospedaje 50, yape 6 = productos 6), y el resto en
      // cascada. Así el arqueo por método refleja lo que de verdad pagó cada método, sin "smearing".
      if (!cancelled) {
        const CATS = ['HOSPEDAJE', 'PRODUCTO', 'SERVICIO'] as const;
        const remW: Record<'HOSPEDAJE' | 'PRODUCTO' | 'SERVICIO', number> = { ...catWeight };
        const pays = sale.payments.map((p) => ({ method: p.method, rem: round(Number(p.amount)) }));
        // Pass 1 — coincidencia exacta: un pago cuyo monto = el total de una categoría → va entero ahí.
        for (const cat of CATS) {
          if (remW[cat] <= 0) continue;
          const p = pays.find((x) => x.rem > 0 && Math.abs(x.rem - remW[cat]) < 0.005);
          if (p) { addCat(cat, p.method, remW[cat]); p.rem = round(p.rem - remW[cat]); remW[cat] = 0; }
        }
        // Pass 2 — cascada: reparte los pagos restantes en el peso restante de cada categoría.
        for (const cat of CATS) {
          if (remW[cat] <= 0) continue;
          for (const p of pays) {
            if (remW[cat] <= 0) break;
            if (p.rem <= 0) continue;
            const take = round(Math.min(remW[cat], p.rem));
            if (take > 0) addCat(cat, p.method, take);
            remW[cat] = round(remW[cat] - take);
            p.rem = round(p.rem - take);
          }
        }
      }
    }

    let movInCash = 0; // ingresos que entran al CAJÓN (efectivo) → afectan el cuadre
    let movOut = 0;
    let movOutVirtual = 0; // R2-A · egresos virtuales (devoluciones): no salen del cajón
    let voidedMovs = 0; // FASE 2 · movimientos anulados (visibles como ANULADO, fuera de los totales)
    const virtualMovs: { method: string; amount: number }[] = []; // ingresos virtuales (Yape/etc.)
    // FASE 2 · recaudación anticipada de reservas/anticipos (y sus devoluciones) por método. NO es venta de
    // hospedaje (no entra a cards.ventasHospedaje ni a categories): el check-in acredita ese dinero con un
    // pago RESERVA fuera de caja, así que no se cuenta dos veces. Suma al total por método/recaudado y el
    // efectivo cuenta UNA vez en el esperado (vía byMethod.CASH, no en «ajustes»).
    const reservas = { total: 0, ingresos: 0, devoluciones: 0, count: 0, byMethod: {} as Record<string, number> };
    const resvLinks = await reservationCashRepository.linksForMovements(movements.map((m) => m.id));
    const resvUserIds = new Set<string>();
    for (const m of movements) if (m.createdByUserId) resvUserIds.add(m.createdByUserId);
    for (const l of resvLinks.values()) { if (l.receivedByUserId) resvUserIds.add(l.receivedByUserId); if (l.createdByUserId) resvUserIds.add(l.createdByUserId); }
    const resvNames = resvUserIds.size ? await cashRepository.userNames([...resvUserIds]) : new Map<string, string>();
    const RESV_KIND_LABEL: Record<string, string> = { ANTICIPO_RESERVA: 'Anticipo de reserva', ABONO: 'Abono adicional', ANTICIPO: 'Anticipo', DEVOLUCION: 'Devolución' };
    const CAT_KIND: Record<string, string> = { RESERVA: 'Pago de reserva', ANTICIPO: 'Anticipo', DEVOLUCION: 'Devolución' };
    for (const m of movements) {
      const amount = Number(m.amount);
      const mMethod = m.method ?? 'CASH';
      const concept = m.concept || '';
      const roomM = concept.match(/hab\.?\s*([^\s,;–-]+)/i);
      const link = resvLinks.get(m.id);
      const isResv = !!link || RESERVATION_CASH_CATEGORIES.includes(m.category ?? '');
      if (isResv) {
        // Concepto HOSPEDAJE · Tipo RESERVA (nunca AJUSTES/INGRESO). Descripción: anticipo / abono adicional /
        // devolución + código + cliente + responsable (quien recibió o entregó el dinero).
        const kindLabel = link ? RESV_KIND_LABEL[link.kind] : CAT_KIND[m.category ?? ''] ?? 'Reserva';
        const respId = link?.receivedByUserId ?? link?.createdByUserId ?? m.createdByUserId;
        const resp = respId ? resvNames.get(respId) ?? null : null;
        const description = link
          ? `${kindLabel} ${link.code} · ${link.client}${resp ? ` · Resp.: ${resp}` : ''}`
          : `${kindLabel} · ${cleanDesc(concept)}${resp ? ` · Resp.: ${resp}` : ''}`;
        if (m.voided) {
          voidedMovs = round(voidedMovs + amount);
        } else {
          const signed = m.type === 'IN' ? amount : -amount;
          reservas.total = round(reservas.total + signed);
          reservas.byMethod[mMethod] = round((reservas.byMethod[mMethod] ?? 0) + signed);
          if (m.type === 'IN') reservas.ingresos = round(reservas.ingresos + amount);
          else reservas.devoluciones = round(reservas.devoluciones + amount);
          reservas.count++;
        }
        feed.push({
          id: m.id, saleId: null, time: m.createdAt, type: 'RESERVA', concepto: 'HOSPEDAJE', tipo: 'RESERVA', guest: link?.client ?? null,
          description, amount, method: mMethod, status: m.voided ? 'ANULADO' : 'NORMAL', room: null,
          reservationId: link?.reservationId ?? null, reservationCode: link?.code ?? null, moneySource: link?.source ?? (m.category ?? null), moneyId: link?.id ?? null,
          direction: m.type === 'IN' ? 'IN' : 'OUT', responsable: resp,
        });
        continue;
      }
      const isOut = m.type !== 'IN';
      const ajTipo = /entrega de vuelto/i.test(concept) ? 'ENTREGA DE VUELTO' : /vuelto/i.test(concept) ? 'VUELTO PENDIENTE' : isOut ? 'EGRESO' : 'INGRESO';
      if (m.voided) {
        // Anulado: visible para trazabilidad, fuera de todos los totales.
        voidedMovs = round(voidedMovs + amount);
      } else if (m.type === 'IN') {
        if (mMethod === 'CASH') movInCash = round(movInCash + amount);
        else virtualMovs.push({ method: mMethod, amount }); // no es efectivo del cajón
      } else {
        if (mMethod === 'CASH') movOut = round(movOut + amount); // egresos en efectivo: restan del cajón
        else movOutVirtual = round(movOutVirtual + amount);
      }
      feed.push({
        id: m.id,
        saleId: null,
        time: m.createdAt,
        type: isOut ? 'EGRESO' : 'INGRESO',
        concepto: 'AJUSTES',
        tipo: ajTipo,
        guest: null,
        description: cleanDesc(concept),
        amount,
        method: mMethod, // método real del movimiento (antes se forzaba a Efectivo)
        status: m.voided ? 'ANULADO' : 'NORMAL',
        room: roomM ? roomM[1] : null,
      });
    }

    // Cobros de deudas de turnos previos: una fila por pago, con el concepto/tipo de la venta original.
    // El monto es lo cobrado hoy (p.amount), no el total de la venta; no se tocan las tarjetas de ventas
    // (la venta se reconoció en su turno) — es dinero que entró al cajón este turno y ya está en el total.
    for (const p of extPayments) {
      const sale = p.sale;
      const info = sale.stayId ? stayInfo.get(sale.stayId) : undefined;
      const types = new Set(sale.items.map((it) => itemType(it.description, it.productId, it.conceptKind)));
      const t = types.has('RENOVACION') ? 'RENOVACION' : types.has('HOSPEDAJE') ? 'HOSPEDAJE' : types.has('PRODUCTO') ? 'PRODUCTO' : 'SERVICIO';
      const desc = sale.items.map((it) => it.description).filter(Boolean).join(', ') || 'Cobro de deuda';
      const ct = conceptoTipo(t, desc);
      feed.push({
        id: p.id,
        saleId: sale.id,
        time: p.createdAt,
        type: t,
        concepto: ct.concepto,
        tipo: ct.tipo,
        guest: info?.guestShort || externalCustomer(sale),
        description: `${cleanDesc(desc, info?.guestShort || externalCustomer(sale))} · cobro de deuda`,
        amount: Number(p.amount),
        method: p.method,
        status: 'NORMAL',
        room: info?.room ?? null,
        stayId: sale.stayId ?? null,
      });
    }

    // Ajustes de EFECTIVO del turno (los ingresos virtuales no tocan el cajón; van al total por método).
    cards.ajustes = round(movInCash - movOut);
    feed.sort((a, b) => b.time.getTime() - a.time.getTime());

    // Detalle de pagos virtuales (para el ticket físico: MEDIO/HORA/MONTO/CLI/CONC/COD y marca de pago mixto).
    const VIRTUAL = new Set(['CARD', 'TRANSFER', 'YAPE', 'PLIN', 'OTHER', 'WALLET']);
    const virtualPayments: {
      method: string; time: Date; amount: number; commission: number; gross: number; client: string; concept: string; code: string; mixed: boolean;
    }[] = [];
    for (const sale of sales) {
      if (sale.status === 'CANCELLED') continue;
      const types = new Set(sale.items.map((it) => itemType(it.description, it.productId, it.conceptKind)));
      const hasLodging = types.has('HOSPEDAJE') || types.has('RENOVACION') || types.has('SERVICIO');
      const hasProduct = types.has('PRODUCTO');
      const concept = types.has('HOSPEDAJE') ? 'HSP' : types.has('RENOVACION') ? 'REN' : types.has('PRODUCTO') ? 'PDT' : 'SVC';
      const info = sale.stayId ? stayInfo.get(sale.stayId) : undefined;
      const client = (info?.guest || sale.customerName || 'Venta').trim();
      for (const p of sale.payments) {
        if (!VIRTUAL.has(p.method)) continue;
        const pAmount = Number(p.amount);
        virtualPayments.push({
          method: p.method,
          time: p.createdAt,
          amount: pAmount,
          commission: p.commissionAmount != null ? Number(p.commissionAmount) : 0,
          gross: p.grossCharged != null ? Number(p.grossCharged) : pAmount,
          client,
          concept,
          code: p.reference ?? '',
          mixed: hasLodging && hasProduct,
        });
      }
    }
    virtualPayments.sort((a, b) => b.time.getTime() - a.time.getTime());

    // Etapa 5 (refuerzo): estancias con check-in en el turno cuyo cargo de hospedaje NO se registró
    // como venta (el check-in dejó la estancia sin su venta). Su deuda es real pero era invisible en
    // la caja; la sumamos como "Hospedaje sin registrar" para que el turno la refleje.
    const winTo = session.closedAt ?? new Date();
    const winStays = await cashRepository.staysInWindow(branchId, session.openedAt, winTo);
    const chargedStayIds = await cashRepository.stayIdsWithSales(winStays.map((s) => s.id));
    for (const st of winStays) {
      if (chargedStayIds.has(st.id)) continue; // ya tiene una venta (el cargo se registró)
      const importe = round(Number(st.priceAgreed));
      if (importe <= 0) continue;
      cards.deudasPendientes = round(cards.deudasPendientes + importe);
      debts.push({
        saleId: `stay:${st.id}`,
        concepto: `Hospedaje sin registrar${st.guest ? ` — ${st.guest.firstName} ${st.guest.lastName ?? ''}`.trim() : ''}`,
        tipo: 'HOSPEDAJE',
        room: st.room?.number ?? null,
        importe,
        time: st.checkInAt,
        estado: 'SIN_REGISTRAR',
        folio: st.folioCode ?? null,
      });
    }

    // Las DEUDAS también figuran como filas en la lista de movimientos (tipo DEUDA), con su habitación,
    // para localizarlas y poder regularizarlas desde aquí (aunque la estancia ya haya terminado).
    for (const d of debts) {
      const dStayId = d.saleId.startsWith('stay:') ? d.saleId.slice(5) : null;
      const dGuest = dStayId ? stayInfo.get(dStayId)?.guestShort ?? null : d.guest ?? null;
      const dct = d.tipo === 'VENTA_NO_COBRADA' ? { concepto: 'AJUSTES', tipo: 'VENTA EXTRAORDINARIA' } : conceptoTipo(d.tipo, d.concepto);
      feed.push({
        id: `debt:${d.saleId}`,
        saleId: d.saleId.startsWith('stay:') ? null : d.saleId,
        stayId: dStayId,
        time: d.time,
        type: 'DEUDA',
        concepto: dct.concepto,
        tipo: dct.tipo,
        guest: dGuest,
        description: cleanDesc(d.concepto, dGuest),
        amount: d.importe,
        method: 'PENDIENTE',
        status: 'NORMAL',
        room: d.room,
      });
    }

    const byMethod: Record<string, number> = {};
    for (const m of PAYMENT_METHODS) byMethod[m] = await cashRepository.paymentsTotal(id, m);
    // Los ingresos VIRTUALES registrados como movimiento (ej. FRIOBAR por Yape) suman a su método,
    // no al efectivo (así el total por método está completo y no inflan el cuadre de caja).
    for (const v of virtualMovs) byMethod[v.method] = round((byMethod[v.method] ?? 0) + v.amount);
    // FASE 2 · reservas/anticipos (efectivo y virtual) suman a su método; las devoluciones restan del suyo.
    // El efectivo de reservas entra al esperado UNA vez por byMethod.CASH (ya no está en ingresos/ajustes).
    for (const [mth, amt] of Object.entries(reservas.byMethod)) byMethod[mth] = round((byMethod[mth] ?? 0) + amt);
    cards.efectivo = byMethod['CASH'] ?? 0;
    const total = round(Object.values(byMethod).reduce((a, b) => a + b, 0));

    // Huella de auditoría: intervenciones posteriores sobre esta caja (correcciones, anulaciones, reaperturas).
    const interventionRows = await cashRepository.listInterventions(id);
    const interventionUserIds = [...new Set(interventionRows.map((r) => r.createdByUserId).filter((x): x is string => !!x))];
    const interventionNames = interventionUserIds.length ? await cashRepository.userNames(interventionUserIds) : new Map<string, string>();
    const interventions = interventionRows.map((r) => ({
      id: r.id,
      type: r.type,
      targetKind: r.targetKind,
      targetId: r.targetId,
      before: r.beforeJson ? (JSON.parse(r.beforeJson) as unknown) : null,
      after: r.afterJson ? (JSON.parse(r.afterJson) as unknown) : null,
      reason: r.reason,
      createdAt: r.createdAt,
      user: r.createdByUserId ? (interventionNames.get(r.createdByUserId) ?? null) : null,
    }));

    return {
      session: {
        id: session.id,
        number: session.number,
        status: session.status,
        openedAt: session.openedAt,
        closedAt: session.closedAt,
        openedByName: names.get(session.openedByUserId) ?? '—',
        closedByName: session.closedByUserId ? (names.get(session.closedByUserId) ?? '—') : null,
        openingAmount: Number(session.openingAmount),
        closingAmount: session.closingAmount != null ? Number(session.closingAmount) : null,
        pettyCashLeft: session.pettyCashLeft != null ? Number(session.pettyCashLeft) : null,
        denominations: parseDenoms(session.closingDenominations),
        // Auditoría administrativa (Fase B): estado + quién/cuándo + observación.
        auditStatus: session.auditStatus,
        auditedByName: session.auditedByUserId ? (names.get(session.auditedByUserId) ?? null) : null,
        auditedAt: session.auditedAt,
        auditObservation: session.auditObservation,
      },
      cards,
      methodBar: { byMethod, ingresos: movInCash, egresos: movOut, egresosVirtuales: movOutVirtual, anulaciones, anulacionesMovimientos: voidedMovs, total },
      reservas, // FASE 2 · recaudación anticipada de reservas/anticipos (− devoluciones), por método; ya incluida en byMethod/total
      movements: feed,
      virtualPayments,
      interventions,
      regularizaciones: regs,
      categories, // desglose por categoría (HOSPEDAJE/PRODUCTO/SERVICIO) y método, cuadra con el total
      deudas: debts.sort((a, b) => b.time.getTime() - a.time.getTime()),
    };
  },
};
