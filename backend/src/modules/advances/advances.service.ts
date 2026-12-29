import type { Advance } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { recordActivity } from '../activity-log/activity.emitter';
import { reservationsRepository } from '../reservations/reservations.repository';
import { reservationsService } from '../reservations/reservations.service';
import { advancesRepository } from './advances.repository';
import type { ApplyAdvanceDto, CreateAdvanceDto } from './advances.schema';
import { paymentReconciliationRepository } from '../reservations/payment-reconciliation.repository';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';
import { resolveCashCustody, resolvePorVerificar } from '../reservations/payment-verification';
import { reservationCashRepository, type NewCashMovement } from '../reservations/reservation-cash.repository';
import { PAYMENT_METHOD_LABELS } from '../../shared/payments';

function serialize(a: Advance) {
  const amount = Number(a.amount);
  const applied = Number(a.applied);
  return {
    id: a.id,
    codigo: a.code ?? `A-${a.id.slice(0, 6)}`,
    cliente: a.clientName,
    telefono: a.phone ?? undefined,
    fecha: a.createdAt.toISOString(),
    recibido: amount,
    aplicado: applied,
    // R1-B4 · un anticipo por verificar o anulado no tiene saldo disponible para aplicar.
    disponible: a.verification === 'VERIFICADO' ? Math.max(0, amount - applied) : 0,
    estado: a.status,
    verificacion: a.verification,
    medio: a.method ?? 'CASH',
    medioLabel: PAYMENT_METHOD_LABELS[a.method ?? 'CASH'] ?? a.method,
    conciliado: a.conciliated,
    pendienteConciliar: a.verification === 'VERIFICADO' && !a.conciliated,
    // FASE 2 · efectivo registrado por otro usuario, a la espera de que el dueño de la caja lo confirme.
    porConfirmarCaja: a.verification === 'VERIFICADO' && !a.cashMovementId && a.cashConfirmState === 'PENDIENTE',
    motivoAnulacion: a.voidReason ?? null,
    // R2-B · saldo a favor de una reserva reprogramada (no es un ingreso nuevo de caja).
    origenReservaId: a.sourceReservationId ?? null,
    nota: a.note ?? null,
    origin: 'REAL' as const,
  };
}

export const advancesService = {
  async list(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const rows = await advancesRepository.list(branchId);
    return rows.map(serialize);
  },

  async create(scope: RequestScope, dto: CreateAdvanceDto) {
    const branchId = requireActiveBranch(scope);
    const code = `A-${String((await advancesRepository.maxCodeNumber(branchId)) + 1).padStart(4, '0')}`;
    // ETAPA 3 (3B): recibir un anticipo es dinero que entra. Con caja abierta genera un CashMovement
    // IN y queda conciliado; sin caja abierta se registra igual y queda "pendiente de conciliar".
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const method = dto.medio ?? 'CASH';
    const porVerificar = resolvePorVerificar(scope, cfg, method, dto.porVerificar);
    // R1-B4 · por verificar: no entra a caja. FASE 2 · custodia (decisión 1): REGISTRO → movimiento IN en
    // la misma transacción; PENDIENTE → efectivo por confirmar por el dueño de la caja; SIN_CAJA → bandeja.
    const custody = porVerificar ? null : await resolveCashCustody(scope, branchId, method);
    const into = custody?.mode === 'REGISTRO' ? custody.session : null;
    const pending = custody?.mode === 'PENDIENTE' ? custody.session : null;
    const now = new Date();
    const mv: NewCashMovement | null = into
      ? {
          cashSessionId: into.id, branchId, amount: dto.importe, concept: `Anticipo ${code} · ${dto.cliente}`,
          method, reference: dto.operacion ?? null, note: dto.observacion ?? null, category: 'ANTICIPO', createdByUserId: scope.userId,
        }
      : null;
    const a = await reservationCashRepository.createAdvance({
      branchId,
      code,
      clientName: dto.cliente,
      phone: dto.telefono ?? null,
      amount: dto.importe,
      applied: 0,
      status: 'POR_APLICAR',
      method: dto.medio ?? null,
      destination: dto.destino ?? null,
      reference: dto.operacion ?? null,
      note: dto.observacion ?? null,
      createdByUserId: scope.userId,
      createdAt: dto.fecha ?? now,
      cashSessionId: into?.id ?? null,
      conciliated: !!into,
      verification: porVerificar ? 'POR_VERIFICAR' : 'VERIFICADO',
      verifiedAt: porVerificar ? null : now,
      verifiedByUserId: porVerificar ? null : scope.userId,
      conciliatedAt: into ? now : null,
      conciliatedByUserId: into ? scope.userId : null,
      receivedByUserId: custody?.receivedByUserId ?? null,
      cashLinkMode: into ? 'REGISTRO' : null,
      pendingCashSessionId: pending?.id ?? null,
      cashConfirmState: pending ? 'PENDIENTE' : null,
    }, mv);
    const open = into;
    const cashSessionId = into?.id ?? null;
    void recordActivity(scope, {
      activity: 'RESERVATION_CREATE', area: 'RESERVAS', entityId: a.id, reference: `Anticipo ${code}`,
      detail: `Anticipo de ${dto.cliente} · S/ ${dto.importe.toFixed(2)}${porVerificar ? ' · POR VERIFICAR (no se puede aplicar hasta verificarlo)' : open ? '' : pending ? ' · efectivo por confirmar por el responsable de la caja abierta' : ' · verificado sin caja, pendiente de regularizar'}`,
      meta: { advanceId: a.id, amount: dto.importe, porVerificar, conciliated: !!open, cashSessionId },
    });
    return serialize(a);
  },

  /** Aplica parte de un anticipo a una reserva: crea un pago ANTICIPO_APLICADO (sin segundo ingreso en caja). */
  async apply(scope: RequestScope, advanceId: string, dto: ApplyAdvanceDto) {
    const branchId = requireActiveBranch(scope);
    const adv = await advancesRepository.findById(advanceId);
    if (!adv || adv.branchId !== branchId) throw new NotFoundError('Anticipo no encontrado');
    if (adv.verification === 'POR_VERIFICAR') throw new ConflictError('El anticipo está por verificar: verifícalo en la bandeja «Por conciliar» antes de aplicarlo.');
    if (adv.verification === 'ANULADO') throw new ConflictError('El anticipo está anulado.');
    const available = Number(adv.amount) - Number(adv.applied);
    if (dto.importe <= 0) throw new ValidationError('Importe inválido');
    if (dto.importe > available + 0.009) throw new ConflictError(`Anticipo insuficiente (disponible S/ ${available.toFixed(2)}).`);

    const resv = await reservationsRepository.findById(dto.reservationId);
    if (!resv || resv.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');
    // Los pagos por verificar de la reserva ocupan saldo (evita sobrepagos al verificarlos).
    const balance = Number(resv.total ?? 0) - Number(resv.paid ?? 0) - (await paymentReconciliationRepository.porVerificarSum(dto.reservationId));
    if (Number(resv.total ?? 0) > 0 && dto.importe > balance + 0.009) {
      throw new ConflictError(`El importe excede el saldo de la reserva (S/ ${balance.toFixed(2)}).`);
    }

    await reservationsRepository.addPayment(dto.reservationId, {
      amount: dto.importe,
      method: 'Anticipo',
      kind: 'ANTICIPO_APLICADO',
      advanceId,
      paidAt: new Date(),
      createdByUserId: scope.userId,
      // El dinero ya ingresó a caja al crear el anticipo; aplicarlo no es un segundo ingreso.
      conciliated: true,
      verification: 'VERIFICADO',
      verifiedAt: new Date(),
      verifiedByUserId: scope.userId,
    });
    // Recalcula estado de pago / confirmación según el adelanto mínimo de las Políticas.
    await reservationsService.syncMoneyState(scope, dto.reservationId);
    const updated = await advancesRepository.applyAmount(advanceId, dto.importe);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: advanceId, reference: `Anticipo ${adv.code ?? advanceId.slice(0, 6)}`,
      detail: `Aplicado S/ ${dto.importe.toFixed(2)} a reserva ${resv.code ?? dto.reservationId.slice(0, 6)}`,
      meta: { advanceId, reservationId: dto.reservationId, amount: dto.importe },
    });
    return serialize(updated);
  },
};
