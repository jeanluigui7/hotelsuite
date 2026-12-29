import type { RequestScope } from '../../shared/context';
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { recordActivity } from '../activity-log/activity.emitter';
import { reservationsConfigService, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { availabilityService } from './availability.service';
import { canApprove } from './payment-verification';
import { holdKindOf } from './reservation-holds';
import { priceUnits, reservationNights } from './reservation-pricing';
import { reservationRescheduleRepository as repo } from './reservation-reschedule.repository';
import { reservationSettlementRepository } from './reservation-settlement.repository';
import { reservationWaEvents } from './reservation-wa-events';
import { reservationsRepository, type ReservationFull } from './reservations.repository';
import { paymentStateOf, reservationsService } from './reservations.service';
import type { CreateReservationDto, RescheduleDatedDto, RescheduleOpenDto, ReschedulePreviewQuery } from './reservations.schema';

/**
 * R2-B · Reprogramación de reservas.
 *
 * - Con nueva fecha: misma reserva, pagos conservados. Se vuelven a validar la tarifa (modalidad,
 *   duración, noches por cortes de salida; el precio por noche pactado se recalcula por las nuevas
 *   noches) y la disponibilidad (habitaciones asignadas y cupo). Si sube el total, queda la diferencia
 *   a pagar; si baja por debajo de lo abonado, el excedente pasa a saldo a favor (anticipo).
 * - Sin fecha: la reserva se cierra, se liberan las habitaciones y el abono verificado disponible pasa
 *   a un anticipo a favor del cliente, aplicable después a otra reserva. Sin nuevo ingreso en caja.
 * - Políticas › Devoluciones: si la reprogramación no está habilitada es una excepción (aprobación);
 *   si «requiere aceptación del cliente», se exige marcarla.
 */
const EPS = 0.009;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const OPEN_UNIT = ['RESERVADA', 'ASIGNADA'];

const unitLabel = (u: ReservationFull['rooms'][number], i: number): string =>
  `${u.roomTypeName ?? 'Habitación'}${u.roomNumber ? ` · Hab. ${u.roomNumber}` : ` · unidad ${i + 1} (sin número)`}`;
const limaFmt = (d: Date): string =>
  d.toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

async function load(branchId: string, id: string): Promise<ReservationFull> {
  const r = await reservationsRepository.findById(id);
  if (!r || r.branchId !== branchId) throw new NotFoundError('Reserva no encontrada');
  if (r.status !== 'PENDING' && r.status !== 'CONFIRMED') throw new ConflictError('Solo se reprograman reservas tentativas o confirmadas.');
  if (r.rooms.some((u) => u.unitStatus === 'EN_ESTADIA')) throw new ConflictError('La reserva ya tiene habitaciones ingresadas: no se puede reprogramar.');
  if (!r.rooms.some((u) => OPEN_UNIT.includes(u.unitStatus))) throw new ConflictError('La reserva no tiene habitaciones activas.');
  return r;
}

function policyException(cfg: ReservasConfigDto): string | null {
  return cfg.devoluciones.permitirReprogramacion ? null : 'la reprogramación no está habilitada en Políticas de reservas';
}

async function moneyOf(r: ReservationFull) {
  const received = r2(r.payments.filter((p) => p.verification === 'VERIFICADO').reduce((a, p) => a + Number(p.amount), 0));
  const porVerificar = r2(r.payments.filter((p) => p.verification === 'POR_VERIFICAR').reduce((a, p) => a + Number(p.amount), 0));
  const [settled, applied] = await Promise.all([reservationSettlementRepository.settledSum(r.id), reservationsRepository.appliedPrepaid(r.id)]);
  return { received, porVerificar, settled, applied: r2(applied), available: r2(Math.max(0, received - settled - applied)), paid: r2(Number(r.paid ?? 0)) };
}

/** Calcula la nueva situación (precios, total, disponibilidad) sin guardar nada. */
async function computeDated(scope: RequestScope, r: ReservationFull, cfg: ReservasConfigDto, q: ReschedulePreviewQuery) {
  if (q.salidaAt.getTime() <= q.entradaAt.getTime()) throw new ValidationError('La salida debe ser posterior a la entrada.');
  if (q.entradaAt.getTime() < Date.now() - 5 * 60_000) throw new ValidationError('La nueva entrada no puede estar en el pasado.');
  const open = r.rooms.filter((u) => OPEN_UNIT.includes(u.unitStatus));
  const release = !!q.liberarNumeros;
  const dto = {
    modalidad: r.modalidad as 'HORAS' | 'PERNOCTE',
    entradaAt: q.entradaAt,
    salidaAt: q.salidaAt,
    habitaciones: open.map((u) => ({
      roomTypeId: u.roomTypeId ?? r.roomTypeId,
      roomId: release ? null : u.roomId,
      roomNumber: release ? null : u.roomNumber,
      rateId: u.rateId,
      precio: Number(u.price ?? 0),
      precioNoche: u.nightlyPrice != null ? Number(u.nightlyPrice) : null,
      requisitos: u.attributes.filter((a) => a.kind === 'REQUISITO').map((a) => a.attributeName),
    })),
  } as unknown as CreateReservationDto;

  let conflicto: string | null = null;
  let priced: Awaited<ReturnType<typeof priceUnits>> = [];
  try {
    priced = await priceUnits(r.branchId, dto, cfg.horarios.checkoutHora, { skipTypeOffer: true });
  } catch (e) {
    if (e instanceof AppError) conflicto = e.message;
    else throw e;
  }
  const roomsTotal = priced.length ? r2(priced.reduce((a, p) => a + p.price, 0)) : r2(open.reduce((a, u) => a + Number(u.price ?? 0), 0));
  const parking = r.parkingRequired ? Number(r.parkingPrice ?? 0) : 0;
  const totalNuevo = r2(roomsTotal + parking);
  const m = await moneyOf(r);
  const excedente = r2(Math.max(0, m.paid - totalNuevo));
  const paidAfter = r2(m.paid - excedente);
  const st = paymentStateOf(totalNuevo, paidAfter, cfg.adelantos.minimoPct);
  if (!conflicto) {
    try {
      const status = st === 'SIN_PAGO' || st === 'ABONO_INSUFICIENTE' ? 'PENDING' : 'CONFIRMED';
      await availabilityService.assertReservationFits(scope, dto, holdKindOf(status, st), r.id);
    } catch (e) {
      if (e instanceof AppError) conflicto = e.message;
      else throw e;
    }
  }
  const minimo = r2((totalNuevo * cfg.adelantos.minimoPct) / 100);
  return {
    dto, priced, open, release,
    preview: {
      entradaAntes: r.expectedCheckInAt.toISOString(),
      salidaAntes: (r.expectedCheckOutAt ?? new Date(r.expectedCheckInAt.getTime() + (r.durationMinutes || 1440) * 60000)).toISOString(),
      entradaNueva: q.entradaAt.toISOString(),
      salidaNueva: q.salidaAt.toISOString(),
      nochesNuevas: r.modalidad === 'PERNOCTE' ? reservationNights(q.entradaAt, q.salidaAt, cfg.horarios.checkoutHora) : null,
      unidades: open.map((u, i) => ({
        id: u.id, label: unitLabel(u, r.rooms.indexOf(u)), precioAntes: r2(Number(u.price ?? 0)),
        precioNuevo: priced[i]?.price ?? r2(Number(u.price ?? 0)), precioNoche: priced[i]?.nightlyPrice ?? null,
        nochesAntes: u.nights ?? null, nochesNuevas: priced[i]?.nights ?? null, seLiberaNumero: release && !!u.roomId,
      })),
      totalAntes: r2(Number(r.total ?? 0)),
      totalNuevo,
      pagado: m.paid,
      porVerificar: m.porVerificar,
      excedente,
      saldoNuevo: r2(Math.max(0, totalNuevo - paidAfter)),
      estadoPagoNuevo: st,
      faltaMinimo: r2(Math.max(0, minimo - paidAfter)),
      minimoPct: cfg.adelantos.minimoPct,
      conflicto,
      requiereAceptacion: cfg.devoluciones.reprogramacionRequiereAceptacion,
      permitido: cfg.devoluciones.permitirReprogramacion,
      puedeAprobar: canApprove(scope),
    },
  };
}

function assertPolicy(scope: RequestScope, cfg: ReservasConfigDto, aceptacion: boolean | null | undefined): boolean {
  const exc = policyException(cfg);
  if (exc && !canApprove(scope)) throw new ForbiddenError(`Esta reprogramación requiere permiso de aprobación: ${exc}.`);
  if (cfg.devoluciones.reprogramacionRequiereAceptacion && !aceptacion) throw new ValidationError('Políticas: la reprogramación requiere la aceptación del cliente. Confírmala antes de registrar.');
  return !!exc;
}

export const reservationRescheduleService = {
  async previewDated(scope: RequestScope, id: string, q: ReschedulePreviewQuery) {
    const branchId = requireActiveBranch(scope);
    const r = await load(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    return (await computeDated(scope, r, cfg, q)).preview;
  },

  async rescheduleDated(scope: RequestScope, id: string, dto: RescheduleDatedDto) {
    const branchId = requireActiveBranch(scope);
    const r = await load(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const motivo = dto.motivo.trim();
    const exception = assertPolicy(scope, cfg, dto.aceptacionCliente);
    const c = await computeDated(scope, r, cfg, dto);
    const p = c.preview;
    if (p.conflicto) throw new ConflictError(p.conflicto);
    if (p.excedente > EPS) {
      if (!dto.excedenteAAnticipo) throw new ValidationError(`El nuevo total (S/ ${p.totalNuevo.toFixed(2)}) es menor que lo abonado (S/ ${p.pagado.toFixed(2)}): confirma que el excedente de S/ ${p.excedente.toFixed(2)} pasa a saldo a favor del cliente.`);
      if (p.porVerificar > EPS) throw new ConflictError('Tiene pagos por verificar: verifícalos o anula el registro antes de pasar el excedente a saldo a favor.');
    }
    const m = await moneyOf(r);
    const codigo = r.code ?? `R-${r.id.slice(0, 6)}`;
    const cliente = r.contactName ?? r.guestName ?? 'Cliente';
    const firstRoom = c.release ? null : (c.open.find((u) => !!u.roomId)?.roomId ?? null);
    const res = await repo.applyDated({
      reservationId: id, branchId, userId: scope.userId, activeUnitIds: c.open.map((u) => u.id),
      header: {
        expectedCheckInAt: dto.entradaAt, expectedCheckOutAt: dto.salidaAt,
        durationMinutes: Math.round((dto.salidaAt.getTime() - dto.entradaAt.getTime()) / 60_000), total: p.totalNuevo,
        ...(c.release ? { roomId: firstRoom } : {}),
      },
      units: c.open.map((u, i) => ({ id: u.id, price: c.priced[i].price, nights: c.priced[i].nights, nightlyPrice: c.priced[i].nightlyPrice, releaseRoom: c.release && !!u.roomId })),
      applied: m.applied,
      excess: p.excedente,
      advanceSeed: { clientName: cliente, phone: r.contactPhone ?? r.phone ?? null, note: `Saldo a favor de la reserva ${codigo} (excedente al reprogramar)` },
      log: {
        fromCheckIn: r.expectedCheckInAt, fromCheckOut: r.expectedCheckOutAt, toCheckIn: dto.entradaAt, toCheckOut: dto.salidaAt,
        totalBefore: p.totalAntes, totalAfter: p.totalNuevo, paid: r2(p.pagado - p.excedente), roomsReleased: c.release,
        reason: motivo, clientAccepted: !!dto.aceptacionCliente, exception,
      },
      reason: motivo,
      exception,
    });
    await reservationsService.afterReschedule(scope, id);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: id, reference: `Reserva ${codigo}`,
      detail: `Reprogramada: ${limaFmt(r.expectedCheckInAt)} → ${limaFmt(dto.entradaAt)} · total S/ ${p.totalAntes.toFixed(2)} → S/ ${p.totalNuevo.toFixed(2)} · pagos conservados${res.advanceCode ? ` · excedente S/ ${p.excedente.toFixed(2)} a saldo a favor ${res.advanceCode}` : ''}${c.release ? ' · números de habitación liberados' : ''}${dto.aceptacionCliente ? ' · aceptada por el cliente' : ''}${exception ? ' · EXCEPCIÓN aprobada' : ''} · Motivo: ${motivo}`,
      meta: { reservationId: id, rescheduleId: res.rescheduleId, from: r.expectedCheckInAt.toISOString(), to: dto.entradaAt.toISOString(), totalBefore: p.totalAntes, totalAfter: p.totalNuevo, advanceId: res.advanceId, excess: p.excedente },
    });
    // FASE 2 · aviso al cliente desde el servidor (idempotente por reprogramación).
    const whatsapp = await reservationWaEvents.onRescheduled(id, res.rescheduleId, scope.userId);
    return { rescheduleId: res.rescheduleId, anticipo: res.advanceCode ? { codigo: res.advanceCode, importe: p.excedente } : null, notificar: cfg.notificaciones.reprogramacion, whatsapp };
  },

  async previewOpen(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const r = await load(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const m = await moneyOf(r);
    return {
      totalAntes: r2(Number(r.total ?? 0)), recibido: m.received, yaGestionado: m.settled, acreditado: m.applied, disponible: m.available, porVerificar: m.porVerificar,
      requiereAceptacion: cfg.devoluciones.reprogramacionRequiereAceptacion, permitido: cfg.devoluciones.permitirReprogramacion, puedeAprobar: canApprove(scope),
    };
  },

  async rescheduleOpen(scope: RequestScope, id: string, dto: RescheduleOpenDto) {
    const branchId = requireActiveBranch(scope);
    const r = await load(branchId, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const motivo = dto.motivo.trim();
    const exception = assertPolicy(scope, cfg, dto.aceptacionCliente);
    const m = await moneyOf(r);
    if (m.porVerificar > EPS) throw new ConflictError('Tiene pagos por verificar: verifícalos o anula el registro antes de pasar el abono a saldo a favor.');
    if (m.available <= EPS) throw new ConflictError('La reserva no tiene abono disponible: para quitarla usa Cancelar reserva.');
    const open = r.rooms.filter((u) => OPEN_UNIT.includes(u.unitStatus));
    const codigo = r.code ?? `R-${r.id.slice(0, 6)}`;
    const cliente = r.contactName ?? r.guestName ?? 'Cliente';
    const res = await repo.applyOpen({
      reservationId: id, branchId, userId: scope.userId, activeUnitIds: open.map((u) => u.id), applied: m.applied, expectedAvailable: m.available,
      totalBefore: r2(Number(r.total ?? 0)),
      advanceSeed: { clientName: cliente, phone: r.contactPhone ?? r.phone ?? null, note: `Saldo a favor de la reserva ${codigo} (reprogramación sin fecha)` },
      log: { fromCheckIn: r.expectedCheckInAt, fromCheckOut: r.expectedCheckOutAt, totalBefore: r2(Number(r.total ?? 0)), roomsReleased: true, reason: motivo, clientAccepted: !!dto.aceptacionCliente, exception },
      reason: motivo,
      exception,
      unitsJson: JSON.stringify(open.map((u) => ({ id: u.id, label: unitLabel(u, r.rooms.indexOf(u)), price: Number(u.price ?? 0), abono: 0 }))),
    });
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: id, reference: `Reserva ${codigo}`,
      detail: `Reprogramación sin fecha: reserva cerrada y habitaciones liberadas · abono S/ ${res.amount.toFixed(2)} pasa a saldo a favor ${res.advanceCode ?? ''} (sin nuevo ingreso en caja)${dto.aceptacionCliente ? ' · aceptada por el cliente' : ''}${exception ? ' · EXCEPCIÓN aprobada' : ''} · Motivo: ${motivo}`,
      meta: { reservationId: id, rescheduleId: res.rescheduleId, settlementId: res.settlementId, advanceId: res.advanceId, amount: res.amount },
    });
    const whatsapp = await reservationWaEvents.onRescheduled(id, res.rescheduleId, scope.userId);
    return { rescheduleId: res.rescheduleId, settlementId: res.settlementId, anticipo: { codigo: res.advanceCode, importe: res.amount }, notificar: cfg.notificaciones.reprogramacion, whatsapp };
  },
};
