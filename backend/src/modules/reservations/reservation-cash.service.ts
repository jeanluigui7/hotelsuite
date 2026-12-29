import type { RequestScope } from '../../shared/context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { PAYMENT_METHOD_LABELS, PAYMENT_REFERENCE_REQUIRED, requiresReference } from '../../shared/payments';
import { recordActivity } from '../activity-log/activity.emitter';
import { cashRepository } from '../cash/cash.repository';
import { canApprove } from './payment-verification';
import { reservationCashRepository as repo, type MoneySource, type NewCashMovement } from './reservation-cash.repository';
import { paymentReconciliationRepository } from './payment-reconciliation.repository';
import { reservationsService } from './reservations.service';
import type { CorrectRegisteredDto, LinkMovementDto, RegularizeClosedDto, RejectReceiptDto, VoidRegisteredDto } from './reservation-cash.schema';

/**
 * FASE 2 · Bloque A — custodia del efectivo de reservas y anticipos (decisiones 1 y 2 del usuario):
 * - Confirmación por el DUEÑO de la caja del efectivo registrado por otro usuario.
 * - Regularización de lo «verificado sin caja»: vincular a un movimiento existente, crear el movimiento
 *   en la caja abierta o registrarlo en la caja CERRADA original (aprobación + motivo, arqueo intacto).
 * - Anular un registro incorrecto / corregir importe o método de forma consistente (pago ↔ caja).
 */
const r2 = (n: number): number => Math.round(n * 100) / 100;
const EPS = 0.009;
const ALREADY = 'Otro usuario ya resolvió este pago. Actualiza la vista.';
const limaDate = (d: Date): string => d.toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: '2-digit' });
const methodLabel = (m: string | null | undefined): string => PAYMENT_METHOD_LABELS[m ?? 'CASH'] ?? m ?? 'Efectivo';
const isCashMethod = (m: string | null | undefined): boolean => !m || m === 'CASH';

export function parseMoneySource(raw: string): MoneySource {
  const s = (raw ?? '').toUpperCase();
  if (s === 'RESERVA' || s === 'ANTICIPO') return s;
  throw new ValidationError('Origen de pago inválido.');
}

/** Normalized payment (reservation payment or advance) with what the flows need. */
async function load(branchId: string, source: MoneySource, id: string) {
  if (source === 'RESERVA') {
    const p = await repo.findReservationPayment(id);
    if (!p || p.reservation.branchId !== branchId) throw new NotFoundError('Pago no encontrado');
    const code = p.reservation.code ?? `R-${p.reservationId.slice(0, 6)}`;
    return {
      source, id, reservationId: p.reservationId as string | null, kind: p.kind, verification: p.verification, conciliated: p.conciliated,
      amount: Number(p.amount), method: p.method, reference: p.reference, note: p.note, paidAt: p.paidAt,
      verifiedAt: p.verifiedAt, verifiedByUserId: p.verifiedByUserId, createdByUserId: p.createdByUserId, applied: 0,
      cashMovementId: p.cashMovementId, cashSessionId: p.cashSessionId, cashLinkMode: p.cashLinkMode,
      cashConfirmState: p.cashConfirmState, pendingCashSessionId: p.pendingCashSessionId,
      code, client: p.reservation.contactName ?? p.reservation.guestName ?? 'Cliente', label: `Reserva ${code}`,
      category: 'RESERVA', resvTotal: Number(p.reservation.total ?? 0), resvPaid: Number(p.reservation.paid ?? 0), resvStatus: p.reservation.status,
    };
  }
  const a = await repo.findAdvance(id);
  if (!a || a.branchId !== branchId) throw new NotFoundError('Anticipo no encontrado');
  const code = a.code ?? `A-${a.id.slice(0, 6)}`;
  return {
    source, id, reservationId: null as string | null, kind: 'RECIBIDO', verification: a.verification, conciliated: a.conciliated,
    amount: Number(a.amount), method: a.method ?? 'CASH', reference: a.reference, note: a.note, paidAt: a.createdAt,
    verifiedAt: a.verifiedAt, verifiedByUserId: a.verifiedByUserId, createdByUserId: a.createdByUserId, applied: Number(a.applied),
    cashMovementId: a.cashMovementId, cashSessionId: a.cashSessionId, cashLinkMode: a.cashLinkMode,
    cashConfirmState: a.cashConfirmState, pendingCashSessionId: a.pendingCashSessionId,
    code, client: a.clientName, label: `Anticipo ${code}`,
    category: 'ANTICIPO', resvTotal: 0, resvPaid: 0, resvStatus: '',
  };
}
type Loaded = Awaited<ReturnType<typeof load>>;

/** Concept of the cash movement for a reservation payment / advance (same wording as the registration). */
function movementConcept(p: Loaded, suffix?: string): string {
  return `${p.label} · ${p.client}${suffix ? ` · ${suffix}` : ''}`;
}

/** Is the payment still waiting the confirmation of the owner of an OPEN cash? */
async function pendingInOpenCash(p: Loaded): Promise<{ number: number | null; ownerId: string } | null> {
  if (p.cashMovementId || p.cashConfirmState !== 'PENDIENTE' || !p.pendingCashSessionId) return null;
  const s = await repo.findSession(p.pendingCashSessionId);
  return s && s.status === 'OPEN' ? { number: s.number, ownerId: s.openedByUserId } : null;
}

/** Must be money received without a cash movement (the tray «verificado sin caja»). */
async function assertRegularizable(p: Loaded): Promise<void> {
  if (p.verification === 'POR_VERIFICAR') throw new ConflictError('Primero verifica el pago: un pago por verificar no entra a caja.');
  if (p.verification === 'ANULADO') throw new ConflictError('El pago está anulado.');
  if (p.kind !== 'RECIBIDO') throw new ConflictError('Un anticipo aplicado no se concilia: el dinero ya ingresó con el anticipo.');
  if (p.conciliated || p.cashMovementId) throw new ConflictError(ALREADY);
  const pend = await pendingInOpenCash(p);
  if (pend) {
    const who = (await cashRepository.userNames([pend.ownerId])).get(pend.ownerId) ?? 'el responsable';
    throw new ConflictError(`Este efectivo está por confirmar en la Caja #${pend.number ?? '—'} de ${who}. Debe confirmarlo o rechazarlo esa persona desde su sesión.`);
  }
}

/** Places a movement date inside the window of a closed cash (keeps the real payment date when it fits). */
function dateInside(paidAt: Date, openedAt: Date, closedAt: Date | null): Date {
  const t = paidAt.getTime();
  if (t < openedAt.getTime()) return openedAt;
  if (closedAt && t > closedAt.getTime()) return closedAt;
  return paidAt;
}

export const reservationCashService = {
  /** Open cash of the branch for the payment dialogs warning (whose cash it is, and whether it is mine). */
  async cashContext(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const open = await cashRepository.findOpen(branchId);
    if (!open) return { open: null };
    const ownerName = (await cashRepository.userNames([open.openedByUserId])).get(open.openedByUserId) ?? null;
    return { open: { id: open.id, number: open.number ?? null, ownerName, own: open.openedByUserId === scope.userId } };
  },

  // ── D1 · confirmación del efectivo por el dueño de la caja ──────────────────────────────────────
  /** Cash receipts waiting confirmation in the branch's open cash. Only its owner can act (canConfirm). */
  async pendingReceipts(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const open = await cashRepository.findOpen(branchId);
    if (!open) return { session: null, canConfirm: false, items: [], total: 0 };
    const { rps, ads } = await repo.listPendingReceipts(open.id);
    const ids = new Set<string>([open.openedByUserId]);
    for (const x of [...rps, ...ads]) if (x.createdByUserId) ids.add(x.createdByUserId);
    const names = await cashRepository.userNames([...ids]);
    const items = [
      ...rps.map((p) => ({
        source: 'RESERVA' as const, id: p.id, parentId: p.reservationId,
        codigo: p.reservation.code ?? `R-${p.reservationId.slice(0, 6)}`, cliente: p.reservation.contactName ?? p.reservation.guestName ?? 'Cliente',
        importe: Number(p.amount), medio: p.method, medioLabel: methodLabel(p.method), operacion: p.reference, observacion: p.note,
        registradoPor: p.createdByUserId ? names.get(p.createdByUserId) ?? null : null, fecha: p.paidAt.toISOString(),
      })),
      ...ads.map((a) => ({
        source: 'ANTICIPO' as const, id: a.id, parentId: a.id, codigo: a.code ?? `A-${a.id.slice(0, 6)}`, cliente: a.clientName,
        importe: Number(a.amount), medio: a.method ?? 'CASH', medioLabel: methodLabel(a.method), operacion: a.reference, observacion: a.note,
        registradoPor: a.createdByUserId ? names.get(a.createdByUserId) ?? null : null, fecha: a.createdAt.toISOString(),
      })),
    ].sort((a, b) => a.fecha.localeCompare(b.fecha));
    return {
      session: { id: open.id, number: open.number ?? null, ownerName: names.get(open.openedByUserId) ?? null },
      canConfirm: open.openedByUserId === scope.userId,
      items,
      total: r2(items.reduce((s, x) => s + x.importe, 0)),
    };
  },

  async confirmReceipt(scope: RequestScope, rawSource: string, id: string) {
    const branchId = requireActiveBranch(scope);
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    const open = await cashRepository.findOpen(branchId);
    if (!open || p.pendingCashSessionId !== open.id || p.cashConfirmState !== 'PENDIENTE') throw new ConflictError('Este cobro ya no está pendiente de confirmación en la caja abierta. Actualiza la vista.');
    // Only the owner of the cash receives the physical money (Super Admin cannot confirm on her behalf).
    if (open.openedByUserId !== scope.userId) throw new ForbiddenError('Solo el responsable de la caja abierta puede confirmar que recibió el efectivo.');
    const mv: NewCashMovement = {
      cashSessionId: open.id, branchId, amount: p.amount, concept: movementConcept(p), method: 'CASH',
      reference: p.reference ?? null, note: p.note ?? null, category: p.category, createdByUserId: scope.userId,
    };
    const movId = await repo.confirmReceipt(source, id, open.id, scope.userId, mv);
    if (!movId) throw new ConflictError(ALREADY);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Efectivo recibido y confirmado en Caja #${open.number ?? ''}: S/ ${p.amount.toFixed(2)} (${p.label} · ${p.client}) del ${limaDate(p.paidAt)}`,
      meta: { source, paymentId: id, amount: p.amount, cashSessionId: open.id, cashMovementId: movId, mode: 'CONFIRMACION' },
    });
    return { ok: true, cashMovementId: movId };
  },

  async rejectReceipt(scope: RequestScope, rawSource: string, id: string, dto: RejectReceiptDto) {
    const branchId = requireActiveBranch(scope);
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    const open = await cashRepository.findOpen(branchId);
    if (!open || p.pendingCashSessionId !== open.id || p.cashConfirmState !== 'PENDIENTE') throw new ConflictError('Este cobro ya no está pendiente de confirmación en la caja abierta. Actualiza la vista.');
    if (open.openedByUserId !== scope.userId) throw new ForbiddenError('Solo el responsable de la caja abierta puede rechazar la recepción del efectivo.');
    const motivo = dto.motivo.trim();
    const ok = await repo.rejectReceipt(source, id, open.id, scope.userId, motivo);
    if (!ok) throw new ConflictError(ALREADY);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Recepción de efectivo RECHAZADA en Caja #${open.number ?? ''}: S/ ${p.amount.toFixed(2)} (${p.label} · ${p.client}) · queda verificado sin caja para regularizar · Motivo: ${motivo}`,
      meta: { source, paymentId: id, amount: p.amount, cashSessionId: open.id, motivo },
    });
    return { ok: true };
  },

  // ── D2 · regularización desde la bandeja ───────────────────────────────────────────────────────
  /** Options to regularize a «verificado sin caja» item: link candidates, open cash and closed cash sessions. */
  async regularizeOptions(scope: RequestScope, rawSource: string, id: string) {
    const branchId = requireActiveBranch(scope);
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    await assertRegularizable(p);
    const since = new Date(p.paidAt.getTime() - 30 * 86_400_000);
    const cands = await repo.candidateMovements(branchId, p.amount, p.method, since);
    const taken = await repo.linkedMovementIds(cands.map((m) => m.id));
    const free = cands.filter((m) => !taken.has(m.id));
    const sess = await repo.sessionsInfo(free.map((m) => m.cashSessionId));
    const open = await cashRepository.findOpen(branchId);
    const closed = await cashRepository.listSessions({ branchId, skip: 0, take: 40 });
    const closedOnly = closed.filter((s) => s.status !== 'OPEN');
    const userIds = new Set<string>();
    for (const m of free) if (m.createdByUserId) userIds.add(m.createdByUserId);
    for (const s of closedOnly) userIds.add(s.openedByUserId);
    if (open) userIds.add(open.openedByUserId);
    const names = await cashRepository.userNames([...userIds]);
    const t = p.paidAt.getTime();
    return {
      pago: { source, id, codigo: p.code, cliente: p.client, importe: p.amount, medio: p.method, medioLabel: methodLabel(p.method), fecha: p.paidAt.toISOString(), efectivo: isCashMethod(p.method) },
      candidatos: free.map((m) => ({
        id: m.id, fecha: m.createdAt.toISOString(), concepto: m.concept, importe: Number(m.amount), medio: m.method ?? 'CASH', medioLabel: methodLabel(m.method),
        operacion: m.reference, cajaId: m.cashSessionId, cajaNumero: sess.get(m.cashSessionId)?.number ?? null, cajaEstado: sess.get(m.cashSessionId)?.status ?? null,
        registradoPor: m.createdByUserId ? names.get(m.createdByUserId) ?? null : null,
      })),
      cajaAbierta: open
        ? { id: open.id, numero: open.number ?? null, responsable: names.get(open.openedByUserId) ?? null, propia: open.openedByUserId === scope.userId }
        : null,
      cajasCerradas: closedOnly.map((s) => ({
        id: s.id, numero: s.number ?? null, estado: s.status, abiertaAt: s.openedAt.toISOString(), cerradaAt: s.closedAt?.toISOString() ?? null,
        responsable: names.get(s.openedByUserId) ?? null,
        sugerida: t >= s.openedAt.getTime() && (!s.closedAt || t <= s.closedAt.getTime()),
      })),
      puedeAprobar: canApprove(scope),
    };
  },

  /** (a) Link to an EXISTING movement (same branch, IN, same amount and method, not voided, not linked). No new money. */
  async linkMovement(scope: RequestScope, rawSource: string, id: string, dto: LinkMovementDto) {
    const branchId = requireActiveBranch(scope);
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    await assertRegularizable(p);
    const m = await repo.findMovement(dto.movementId);
    if (!m || m.branchId !== branchId) throw new NotFoundError('Movimiento de caja no encontrado');
    if (m.type !== 'IN' || m.voided) throw new ConflictError('Solo se vincula a un ingreso vigente (no anulado).');
    if (Math.abs(Number(m.amount) - p.amount) > EPS) throw new ConflictError('El importe del movimiento no coincide con el del pago.');
    if ((m.method ?? 'CASH') !== (p.method ?? 'CASH')) throw new ConflictError('El método del movimiento no coincide con el del pago.');
    const motivo = dto.motivo.trim();
    const res = await repo.linkToMovement(source, id, m.id, m.cashSessionId, scope.userId, motivo);
    if (res === 'TAKEN') throw new ConflictError('Ese movimiento ya está vinculado a otro pago, anticipo o devolución.');
    if (res === 'ALREADY') throw new ConflictError(ALREADY);
    const s = await repo.findSession(m.cashSessionId);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Pago vinculado al movimiento existente de Caja #${s?.number ?? ''} (${limaDate(m.createdAt)}): S/ ${p.amount.toFixed(2)} (${methodLabel(p.method)}) · sin nuevo ingreso · Motivo: ${motivo}`,
      meta: { source, paymentId: id, amount: p.amount, cashSessionId: m.cashSessionId, cashMovementId: m.id, mode: 'VINCULO', motivo },
    });
    return { ok: true, cashMovementId: m.id };
  },

  /**
   * (b) Create the missing movement in the OPEN cash. Virtual: any open cash. Cash: only the owner of the
   * cash (confirming that she receives the money); if someone else does it, the item is handed to the
   * owner's confirmation (D1) instead of entering her cash directly.
   */
  async conciliateOpen(scope: RequestScope, rawSource: string, id: string, opts: { confirmoEfectivo?: boolean }) {
    const branchId = requireActiveBranch(scope);
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    await assertRegularizable(p);
    const open = await cashRepository.findOpen(branchId);
    if (!open) throw new ConflictError('No hay caja abierta. Abre un turno de caja, vincúlalo a un movimiento existente o regularízalo en la caja cerrada original.');
    const cash = isCashMethod(p.method);
    if (cash && open.openedByUserId !== scope.userId) {
      const ok = await repo.assignPendingConfirmation(source, id, open.id, open.openedByUserId);
      if (!ok) throw new ConflictError(ALREADY);
      const who = (await cashRepository.userNames([open.openedByUserId])).get(open.openedByUserId) ?? 'el responsable';
      void recordActivity(scope, {
        activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
        detail: `Efectivo S/ ${p.amount.toFixed(2)} enviado a confirmación de ${who} (Caja #${open.number ?? ''}) · no afecta su efectivo esperado hasta que lo confirme`,
        meta: { source, paymentId: id, amount: p.amount, cashSessionId: open.id, mode: 'PENDIENTE' },
      });
      return { ok: true, porConfirmar: true, cajaNumero: open.number ?? null, responsable: who };
    }
    if (cash && !opts.confirmoEfectivo) throw new ValidationError('Confirma que recibes el efectivo físico en tu caja.');
    const now = new Date();
    const mv: NewCashMovement = {
      cashSessionId: open.id, branchId, amount: p.amount, concept: movementConcept(p, `conciliación del pago del ${limaDate(p.paidAt)}`),
      method: p.method ?? 'CASH', reference: p.reference ?? null, note: p.note ?? null, category: p.category, createdByUserId: scope.userId,
      verifyState: cash ? null : 'VERIFICADO', verifiedByUserId: cash ? null : p.verifiedByUserId ?? scope.userId, verifiedAt: cash ? null : p.verifiedAt ?? now,
    };
    const movId = await repo.conciliateInto(source, id, 'CONCILIACION', scope.userId, null, mv);
    if (!movId) throw new ConflictError(ALREADY);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Pago conciliado con Caja #${open.number ?? ''}: S/ ${p.amount.toFixed(2)} (${methodLabel(p.method)}) del ${limaDate(p.paidAt)}${cash ? ' · efectivo recibido en la caja' : ''}`,
      meta: { source, paymentId: id, amount: p.amount, method: p.method, cashSessionId: open.id, cashMovementId: movId, mode: 'CONCILIACION' },
    });
    return { ok: true, porConfirmar: false, cashMovementId: movId };
  },

  /**
   * (c) The money belongs to an already CLOSED cash: register it IN THAT ORIGINAL CASH (approval + reason).
   * The original arqueo is kept (closing/expected amounts and denominations untouched); the cash is marked
   * AJUSTADA with a CashIntervention trace.
   */
  async regularizeClosed(scope: RequestScope, rawSource: string, id: string, dto: RegularizeClosedDto) {
    const branchId = requireActiveBranch(scope);
    if (!canApprove(scope)) throw new ForbiddenError('Regularizar en una caja cerrada requiere permiso de aprobación.');
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    await assertRegularizable(p);
    const s = await repo.findSession(dto.cashSessionId);
    if (!s || s.branchId !== branchId) throw new NotFoundError('Caja no encontrada');
    if (s.status === 'OPEN') throw new ConflictError('Esa caja está abierta: usa «Registrar en la caja abierta».');
    const motivo = dto.motivo.trim();
    const cash = isCashMethod(p.method);
    const when = dateInside(p.paidAt, s.openedAt, s.closedAt);
    const mv: NewCashMovement = {
      cashSessionId: s.id, branchId, amount: p.amount, concept: movementConcept(p, `regularización del pago del ${limaDate(p.paidAt)}`),
      method: p.method ?? 'CASH', reference: p.reference ?? null, note: p.note ?? null, category: p.category, createdByUserId: scope.userId,
      verifyState: cash ? null : 'VERIFICADO', verifiedByUserId: cash ? null : p.verifiedByUserId ?? scope.userId, verifiedAt: cash ? null : p.verifiedAt ?? new Date(),
      createdAt: when,
    };
    const movId = await repo.conciliateInto(source, id, 'HISTORICO', scope.userId, motivo, mv);
    if (!movId) throw new ConflictError(ALREADY);
    await cashRepository.createIntervention({
      branchId, cashSessionId: s.id, type: 'CORRECTION', targetKind: 'MOVEMENT', targetId: movId,
      beforeJson: null,
      afterJson: JSON.stringify({ reservationRegularization: true, source, code: p.code, client: p.client, amount: p.amount, method: p.method, paidAt: p.paidAt.toISOString(), registeredAt: when.toISOString() }),
      reason: motivo, createdByUserId: scope.userId,
    });
    await cashRepository.markAdjusted(s.id);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Pago regularizado en la caja cerrada original Caja #${s.number ?? ''}: S/ ${p.amount.toFixed(2)} (${methodLabel(p.method)}) del ${limaDate(p.paidAt)} · arqueo original conservado, caja AJUSTADA · Motivo: ${motivo}`,
      meta: { source, paymentId: id, amount: p.amount, method: p.method, cashSessionId: s.id, cashMovementId: movId, mode: 'HISTORICO', motivo },
    });
    return { ok: true, cashMovementId: movId, cajaNumero: s.number ?? null };
  },

  // ── Anular registro incorrecto / corregir importe o método ─────────────────────────────────────
  /**
   * Anula un REGISTRO incorrecto de dinero recibido (no es una devolución): el pago queda ANULADO y su
   * movimiento de caja se anula sin borrarse (CashIntervention VOID; caja cerrada → AJUSTADA).
   * Un pago por verificar se anula con el flujo de la bandeja.
   */
  async voidRegistered(scope: RequestScope, rawSource: string, id: string, dto: VoidRegisteredDto) {
    const branchId = requireActiveBranch(scope);
    if (!canApprove(scope)) throw new ForbiddenError('Anular un registro de pago requiere permiso de aprobación.');
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    if (p.verification === 'ANULADO') throw new ConflictError(ALREADY);
    if (p.verification !== 'VERIFICADO') throw new ConflictError('Este pago está por verificar: anúlalo desde la bandeja «Conciliaciones y devoluciones».');
    if (p.kind !== 'RECIBIDO') throw new ConflictError('Un anticipo aplicado se gestiona desde el anticipo.');
    if (source === 'ANTICIPO' && p.applied > EPS) throw new ConflictError('El anticipo ya se aplicó a una reserva: no se puede anular su registro.');
    if (source === 'RESERVA' && p.resvStatus !== 'PENDING' && p.resvStatus !== 'CONFIRMED') {
      throw new ConflictError('La reserva ya no está pendiente ni confirmada: el dinero se gestiona desde su cancelación, No show o estadía.');
    }
    if (source === 'RESERVA' && p.reservationId) {
      // The money already managed in a cancellation cannot disappear: paid − amount must stay ≥ 0.
      if (p.resvPaid + EPS < p.amount) throw new ConflictError('Parte de este pago ya se gestionó en una cancelación parcial: no se puede anular su registro.');
    }
    const motivo = dto.motivo.trim();
    const mov = p.cashMovementId ? await repo.findMovement(p.cashMovementId) : null;
    const res = await repo.voidRegistered(source, id, scope.userId, motivo);
    if (!res.ok) throw new ConflictError(ALREADY);
    if (mov) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: mov.cashSessionId, type: 'VOID', targetKind: 'MOVEMENT', targetId: mov.id,
        beforeJson: JSON.stringify({ type: mov.type, amount: Number(mov.amount), concept: mov.concept, method: mov.method, reference: mov.reference, category: mov.category }),
        afterJson: JSON.stringify({ voided: true, reservationVoid: true, source, code: p.code }),
        reason: motivo, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(mov.cashSessionId);
    }
    if (p.reservationId) await reservationsService.syncMoneyState(scope, p.reservationId);
    const s = mov ? await repo.findSession(mov.cashSessionId) : null;
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Registro de pago ANULADO (registro incorrecto, no es devolución) S/ ${p.amount.toFixed(2)} (${methodLabel(p.method)}) del ${limaDate(p.paidAt)}${s ? ` · movimiento anulado en Caja #${s.number ?? ''}${s.status !== 'OPEN' ? ' (caja AJUSTADA)' : ''}` : ''} · Motivo: ${motivo}`,
      meta: { source, paymentId: id, amount: p.amount, method: p.method, cashMovementId: mov?.id ?? null, motivo },
    });
    return { ok: true };
  },

  /** Corrige importe / método / operación de un pago verificado y de su movimiento de caja (CashIntervention CORRECTION). */
  async correctRegistered(scope: RequestScope, rawSource: string, id: string, dto: CorrectRegisteredDto) {
    const branchId = requireActiveBranch(scope);
    if (!canApprove(scope)) throw new ForbiddenError('Corregir un pago registrado requiere permiso de aprobación.');
    const source = parseMoneySource(rawSource);
    const p = await load(branchId, source, id);
    if (p.verification !== 'VERIFICADO') throw new ConflictError('Solo se corrige un pago verificado (los por verificar se verifican o anulan en la bandeja).');
    if (p.kind !== 'RECIBIDO') throw new ConflictError('Un anticipo aplicado se gestiona desde el anticipo.');
    if (await pendingInOpenCash(p)) throw new ConflictError('Este efectivo está por confirmar en caja: el responsable debe confirmarlo o rechazarlo antes de corregirlo.');
    const reference = dto.operacion?.trim() || null;
    if (requiresReference(dto.medio) && !reference) throw new ValidationError(PAYMENT_REFERENCE_REQUIRED);
    const amount = r2(dto.importe);
    if (Math.abs(amount - p.amount) < EPS && dto.medio === p.method && (reference ?? null) === (p.reference ?? null)) throw new ValidationError('No hay cambios que corregir.');
    if (source === 'RESERVA') {
      if (p.resvStatus !== 'PENDING' && p.resvStatus !== 'CONFIRMED') throw new ConflictError('La reserva ya no está pendiente ni confirmada: no se corrigen sus pagos.');
      const pend = p.reservationId ? await paymentReconciliationRepository.porVerificarSum(p.reservationId) : 0;
      const newPaid = r2(p.resvPaid - p.amount + amount);
      if (newPaid < -EPS) throw new ConflictError('Parte de este pago ya se gestionó en una cancelación parcial: no se puede reducir tanto.');
      if (newPaid + pend > p.resvTotal + EPS) throw new ConflictError(`Con la corrección se excedería el total de la reserva (S/ ${p.resvTotal.toFixed(2)}). No se permiten sobrepagos.`);
    } else if (amount + EPS < p.applied) {
      throw new ConflictError(`El anticipo ya tiene S/ ${p.applied.toFixed(2)} aplicados: el importe no puede ser menor.`);
    }
    const mov = p.cashMovementId ? await repo.findMovement(p.cashMovementId) : null;
    if (mov) {
      const s = await repo.findSession(mov.cashSessionId);
      // Cash entering someone else's OPEN drawer needs her confirmation: do not switch a movement to cash there.
      if (s && s.status === 'OPEN' && isCashMethod(dto.medio) && !isCashMethod(mov.method) && s.openedByUserId !== scope.userId) {
        throw new ConflictError('No se puede convertir a efectivo un movimiento de la caja abierta de otro usuario: anula el registro y regístralo de nuevo para que el responsable confirme el efectivo.');
      }
    }
    const ok = await repo.correctRegistered(source, id, { amount, method: dto.medio, reference }, mov?.id ?? null);
    if (!ok) throw new ConflictError(ALREADY);
    const motivo = dto.motivo.trim();
    if (mov) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: mov.cashSessionId, type: 'CORRECTION', targetKind: 'MOVEMENT', targetId: mov.id,
        beforeJson: JSON.stringify({ type: mov.type, amount: Number(mov.amount), concept: mov.concept, method: mov.method, reference: mov.reference, category: mov.category }),
        afterJson: JSON.stringify({ type: mov.type, amount, concept: mov.concept, method: dto.medio, reference, category: mov.category, reservationCorrection: true }),
        reason: motivo, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(mov.cashSessionId);
    }
    if (p.reservationId) await reservationsService.syncMoneyState(scope, p.reservationId);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: p.reservationId ?? p.id, reference: p.label,
      detail: `Pago corregido: S/ ${p.amount.toFixed(2)} (${methodLabel(p.method)}) → S/ ${amount.toFixed(2)} (${methodLabel(dto.medio)})${mov ? ' · movimiento de caja corregido' : ''} · Motivo: ${motivo}`,
      meta: { source, paymentId: id, before: { amount: p.amount, method: p.method, reference: p.reference }, after: { amount, method: dto.medio, reference }, cashMovementId: mov?.id ?? null, motivo },
    });
    return { ok: true };
  },
};
