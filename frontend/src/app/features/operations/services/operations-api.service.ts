import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { CrudApi, toHttpParams, type ListParams } from '../../../core/http/crud-api';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type {
  CheckInInput,
  CheckoutSummary,
  ConciergeRequest,
  ConsumptionInput,
  FaultCatalogCategory,
  HousekeepingTask,
  InspectInput,
  Maintenance,
  MaintenanceUpsert,
  Observation,
  ReportFaultLine,
  ReportFaultsResult,
  ResolveFaultInput,
  Reservation,
  Revision,
  RevisionUpsert,
  Room,
  RoomMapItem,
  RoomStatus,
  Stay,
} from './operations.models';
import type { ReservaHistorialItem } from '../reservas/reservas.model';
import type { CajaContexto, RegularizacionOpciones } from '../reservas/reservas.model';
import type { Anticipo, AvailabilityResult, Proforma, Reserva as ReservaLike, ReservaApiInput, ReservaDocSnapshot, ReservasConfigData, ReservationNotifyResult, ConciliacionBandeja, GestionInput, GestionPropuesta, GestionResultado, GestionTipo, MedioDevolucion, ResumenDineroReservas, ReprogramacionPropuesta, ReprogramacionResultado, ReprogramacionSinFechaPropuesta } from '../reservas/reservas.model';

@Injectable({ providedIn: 'root' })
export class OperationsApiService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  /** Rooms CRUD (admin). */
  readonly rooms = new CrudApi<Room, Room>(this.http, 'rooms');
  readonly reservations = new CrudApi<Reservation>(this.http, 'reservations');
  readonly observations = new CrudApi<Observation>(this.http, 'observations');
  readonly concierge = new CrudApi<ConciergeRequest>(this.http, 'concierge-requests');
  readonly maintenances = new CrudApi<Maintenance, MaintenanceUpsert>(this.http, 'maintenances');
  readonly revisions = new CrudApi<Revision, RevisionUpsert>(this.http, 'revisions');

  map(): Observable<ApiResponse<RoomMapItem[]>> {
    return this.http.get<ApiResponse<RoomMapItem[]>>(`${this.api}/rooms/map`);
  }

  // ── Reservas (ETAPA 2: modelo rico) ──
  reservationGet(id: string): Observable<ApiResponse<ReservaLike>> {
    return this.http.get<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}`);
  }
  /** FASE 2 · historial real de la reserva (bitácora + documentos + WhatsApp + avisos), del más reciente al más antiguo. */
  reservationHistory(id: string): Observable<ApiResponse<ReservaHistorialItem[]>> {
    return this.http.get<ApiResponse<ReservaHistorialItem[]>>(`${this.api}/reservations/${id}/history`);
  }
  reservationCreate(dto: ReservaApiInput): Observable<ApiResponse<ReservaLike>> {
    return this.http.post<ApiResponse<ReservaLike>>(`${this.api}/reservations`, dto);
  }
  reservationUpdate(id: string, dto: ReservaApiInput): Observable<ApiResponse<ReservaLike>> {
    return this.http.put<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}`, dto);
  }
  reservationStatus(id: string, body: { estado: 'CONFIRMADA' | 'CANCELADA' | 'NO_SHOW' | 'VENCIDA'; motivo?: string }): Observable<ApiResponse<ReservaLike>> {
    return this.http.post<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}/status`, body);
  }
  reservationCancel(id: string, body: { rooms?: string[]; motivo?: string }): Observable<ApiResponse<ReservaLike>> {
    return this.http.post<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}/cancel`, body);
  }
  proformaList(): Observable<ApiResponse<Proforma[]>> {
    return this.http.get<ApiResponse<Proforma[]>>(`${this.api}/proformas`);
  }
  proformaCreate(dto: { cliente: string; telefono?: string; habitaciones: number; total?: number | null; validezDias?: number }): Observable<ApiResponse<Proforma>> {
    return this.http.post<ApiResponse<Proforma>>(`${this.api}/proformas`, dto);
  }
  proformaConvert(id: string, body: { reservationId: string }): Observable<ApiResponse<Proforma>> {
    return this.http.post<ApiResponse<Proforma>>(`${this.api}/proformas/${id}/convert`, body);
  }
  reservationAvailability(params: { from: string; to: string; roomTypeId?: string; vehicles?: number; excludeReservationId?: string; excludeUnitId?: string }): Observable<ApiResponse<AvailabilityResult>> {
    return this.http.get<ApiResponse<AvailabilityResult>>(`${this.api}/reservations/availability`, { params: toHttpParams(params) });
  }
  /** R1-B2 · asigna (roomId) o quita (null) el número de habitación de una unidad de la reserva. */
  reservationAssignRoom(id: string, unitId: string, roomId: string | null): Observable<ApiResponse<ReservaLike>> {
    return this.http.post<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}/rooms/${unitId}/assign`, { roomId });
  }
  /** R1-B3 · aviso al cliente tras resolver un conflicto (Evolution si está conectado; si no, enlace wa.me). */
  reservationNotify(id: string, body: { evento: 'REASIGNADA' | 'SIN_NUMERO' | 'CANCELADA' | 'REPROGRAMADA' | 'REPROGRAMADA_SIN_FECHA' | 'RECORDATORIO' | 'PAGO_PENDIENTE' | 'RETRASO' | GestionTipo; unitId?: string; settlementId?: string; rescheduleId?: string; modo?: 'AUTO' | 'ENLACE_ABIERTO' }): Observable<ApiResponse<ReservationNotifyResult>> {
    return this.http.post<ApiResponse<ReservationNotifyResult>>(`${this.api}/reservations/${id}/notify`, body);
  }
  reservationsConfig(): Observable<ApiResponse<ReservasConfigData>> {
    return this.http.get<ApiResponse<ReservasConfigData>>(`${this.api}/reservations-config`);
  }
  reservationDocument(id: string, docId: string): Observable<ApiResponse<ReservaDocSnapshot>> {
    return this.http.get<ApiResponse<ReservaDocSnapshot>>(`${this.api}/reservations/${id}/documents/${docId}`);
  }
  reservationShare(id: string, body: { canal: 'WHATSAPP' | 'CORREO'; to: string; docTipo: string }): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/reservations/${id}/share`, body);
  }
  reservationAddPayment(id: string, dto: { importe: number; medio: string; destino?: string; operacion?: string; observacion?: string; fecha?: string; porVerificar?: boolean | null }): Observable<ApiResponse<ReservaLike>> {
    return this.http.post<ApiResponse<ReservaLike>>(`${this.api}/reservations/${id}/payments`, dto);
  }
  // ── R1-B4 · bandeja «Por conciliar» (pagos de reserva y anticipos) ──
  /** R2-A · propuesta de gestión del dinero según Políticas (no guarda nada). */
  settlementPreview(id: string, tipo: GestionTipo, rooms?: string[]): Observable<ApiResponse<GestionPropuesta>> {
    return this.http.get<ApiResponse<GestionPropuesta>>(`${this.api}/reservations/${id}/settlement-preview`, { params: toHttpParams({ tipo, rooms: rooms && rooms.length ? rooms.join(',') : undefined }) });
  }
  settle(id: string, body: GestionInput): Observable<ApiResponse<GestionResultado>> {
    return this.http.post<ApiResponse<GestionResultado>>(`${this.api}/reservations/${id}/settle`, body);
  }
  /** R2-B · reprogramación con nueva fecha (propuesta sin guardar) y registro. */
  reschedulePreview(id: string, q: { entradaAt: string; salidaAt: string; liberarNumeros?: boolean }): Observable<ApiResponse<ReprogramacionPropuesta>> {
    return this.http.get<ApiResponse<ReprogramacionPropuesta>>(`${this.api}/reservations/${id}/reschedule-preview`, { params: toHttpParams({ ...q, liberarNumeros: q.liberarNumeros ? 'true' : undefined }) });
  }
  reschedule(id: string, body: { entradaAt: string; salidaAt: string; liberarNumeros?: boolean; motivo: string; aceptacionCliente?: boolean; excedenteAAnticipo?: boolean }): Observable<ApiResponse<ReprogramacionResultado>> {
    return this.http.post<ApiResponse<ReprogramacionResultado>>(`${this.api}/reservations/${id}/reschedule`, body);
  }
  /** R2-B · reprogramación sin fecha: el abono pasa a saldo a favor (anticipo). */
  rescheduleOpenPreview(id: string): Observable<ApiResponse<ReprogramacionSinFechaPropuesta>> {
    return this.http.get<ApiResponse<ReprogramacionSinFechaPropuesta>>(`${this.api}/reservations/${id}/reschedule-open-preview`);
  }
  rescheduleOpen(id: string, body: { motivo: string; aceptacionCliente?: boolean }): Observable<ApiResponse<ReprogramacionResultado>> {
    return this.http.post<ApiResponse<ReprogramacionResultado>>(`${this.api}/reservations/${id}/reschedule-open`, body);
  }
  refundExecute(id: string, body: { medio: MedioDevolucion; operacion?: string | null; nota?: string | null; confirmoEfectivo?: boolean }): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/refunds/${id}/execute`, body);
  }
  reservationsMoneySummary(params: { desde?: string; hasta?: string } = {}): Observable<ApiResponse<ResumenDineroReservas>> {
    return this.http.get<ApiResponse<ResumenDineroReservas>>(`${this.api}/reservations/money-summary`, { params: toHttpParams(params) });
  }
  reconciliationList(): Observable<ApiResponse<ConciliacionBandeja>> {
    return this.http.get<ApiResponse<ConciliacionBandeja>>(`${this.api}/payment-reconciliation`);
  }
  reconciliationCount(): Observable<ApiResponse<{ pendientes: number; porVerificar: number; devoluciones?: number }>> {
    return this.http.get<ApiResponse<{ pendientes: number; porVerificar: number; devoluciones?: number }>>(`${this.api}/payment-reconciliation/count`);
  }
  reconciliationVerify(source: 'RESERVA' | 'ANTICIPO', id: string): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/verify`, {});
  }
  reconciliationConciliate(source: 'RESERVA' | 'ANTICIPO', id: string, confirmoEfectivo: boolean): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/conciliate`, { confirmoEfectivo });
  }
  reconciliationVoid(source: 'RESERVA' | 'ANTICIPO', id: string, motivo: string): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/void`, { motivo });
  }
  // ── FASE 2 · Bloque A · custodia del efectivo y regularización ──
  /** Caja abierta de la sucursal (de quién es y si es la mía) para el aviso al registrar un cobro. */
  reservationCashContext(): Observable<ApiResponse<CajaContexto>> {
    return this.http.get<ApiResponse<CajaContexto>>(`${this.api}/reservations/cash-context`);
  }
  reconciliationOptions(source: 'RESERVA' | 'ANTICIPO', id: string): Observable<ApiResponse<RegularizacionOpciones>> {
    return this.http.get<ApiResponse<RegularizacionOpciones>>(`${this.api}/payment-reconciliation/${source}/${id}/regularize-options`);
  }
  reconciliationLink(source: 'RESERVA' | 'ANTICIPO', id: string, movementId: string, motivo: string): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/link`, { movementId, motivo });
  }
  reconciliationRegularizeClosed(source: 'RESERVA' | 'ANTICIPO', id: string, cashSessionId: string, motivo: string): Observable<ApiResponse<{ ok: boolean; cajaNumero: number | null }>> {
    return this.http.post<ApiResponse<{ ok: boolean; cajaNumero: number | null }>>(`${this.api}/payment-reconciliation/${source}/${id}/regularize-closed`, { cashSessionId, motivo });
  }
  /** Concilia en la caja abierta; si el efectivo es de otra caja, queda por confirmar por su dueño (porConfirmar). */
  reconciliationConciliateOpen(source: 'RESERVA' | 'ANTICIPO', id: string, confirmoEfectivo: boolean): Observable<ApiResponse<{ ok: boolean; porConfirmar?: boolean; cajaNumero?: number | null; responsable?: string | null }>> {
    return this.http.post<ApiResponse<{ ok: boolean; porConfirmar?: boolean; cajaNumero?: number | null; responsable?: string | null }>>(`${this.api}/payment-reconciliation/${source}/${id}/conciliate`, { confirmoEfectivo });
  }
  /** Anula un registro incorrecto de dinero recibido (no es devolución). Requiere aprobación + motivo. */
  reservationPaymentVoidRegistered(source: 'RESERVA' | 'ANTICIPO', id: string, motivo: string): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/void-registered`, { motivo });
  }
  /** Corrige importe / método / operación de un pago verificado y su movimiento de caja. */
  reservationPaymentCorrect(source: 'RESERVA' | 'ANTICIPO', id: string, body: { importe: number; medio: string; operacion?: string | null; motivo: string }): Observable<ApiResponse<{ ok: boolean }>> {
    return this.http.post<ApiResponse<{ ok: boolean }>>(`${this.api}/payment-reconciliation/${source}/${id}/correct`, body);
  }
  advanceList(): Observable<ApiResponse<Anticipo[]>> {
    return this.http.get<ApiResponse<Anticipo[]>>(`${this.api}/advances`);
  }
  advanceCreate(dto: { cliente: string; telefono?: string; importe: number; medio?: string; destino?: string; operacion?: string; referencia?: string; observacion?: string; fecha?: string; porVerificar?: boolean | null }): Observable<ApiResponse<Anticipo>> {
    return this.http.post<ApiResponse<Anticipo>>(`${this.api}/advances`, dto);
  }
  advanceApply(id: string, dto: { reservationId: string; importe: number }): Observable<ApiResponse<Anticipo>> {
    return this.http.post<ApiResponse<Anticipo>>(`${this.api}/advances/${id}/apply`, dto);
  }

  /** Catálogo de fallas (agrupado por categoría) para el modal "Reportar falla". */
  faultCatalog(): Observable<ApiResponse<FaultCatalogCategory[]>> {
    return this.http.get<ApiResponse<FaultCatalogCategory[]>>(`${this.api}/fault-types/catalog`);
  }

  /** Reporta una o más fallas de una habitación (crea un mantenimiento por cada una). */
  reportFaults(roomId: string, fallas: ReportFaultLine[]): Observable<ApiResponse<ReportFaultsResult>> {
    return this.http.post<ApiResponse<ReportFaultsResult>>(`${this.api}/maintenances/report-fault`, { roomId, fallas });
  }

  /** Resuelve una falla (solo Admin + personal de Mantenimiento). */
  resolveFault(id: string, dto: ResolveFaultInput): Observable<ApiResponse<Maintenance & { stillBlocked: boolean }>> {
    return this.http.post<ApiResponse<Maintenance & { stillBlocked: boolean }>>(`${this.api}/maintenances/${id}/resolve`, dto);
  }

  changeRoomStatus(id: string, status: RoomStatus): Observable<ApiResponse<Room>> {
    return this.http.patch<ApiResponse<Room>>(`${this.api}/rooms/${id}/status`, { status });
  }

  checkIn(input: CheckInInput): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/check-in`, input);
  }

  /** Cobro y vuelto ya registrados: el backend envía de inmediato los WhatsApp del check-in. */
  notifyCheckIn(stayId: string): Observable<ApiResponse<{ queued: boolean }>> {
    return this.http.post<ApiResponse<{ queued: boolean }>>(`${this.api}/stays/${stayId}/notify-checkin`, {});
  }

  checkOut(stayId: string, roomStatus: 'CLEANING' | 'FREE' = 'CLEANING'): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/check-out`, { roomStatus });
  }

  /** Revierte un check-out accidental: reabre la estadía y devuelve la habitación a ocupada. */
  revertCheckOut(stayId: string, reason?: string): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/revert-checkout`, { reason: reason?.trim() || undefined });
  }

  changeRoom(stayId: string, destRoomId: string, originStatus: 'CLEANING' | 'FREE'): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/change-room`, { destRoomId, originStatus });
  }

  renew(
    stayId: string,
    dto: {
      mode?: 'NIGHTS' | 'HOURS';
      newCheckoutAt?: string;
      nights?: number;
      hours?: number;
      amount: number;
      payments?: { method: string; amount: number; reference?: string }[];
      notes?: string;
      requestCleaning?: boolean;
    },
  ): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/renew`, dto);
  }
  /** Cobra el pendiente de la estancia (abona a sus ventas OPEN / adeudo). Admite pago MIXTO
   *  vía `payments[]`; se conserva la forma legada `{ method, amount }` por compatibilidad. */
  payStay(
    stayId: string,
    dto:
      | { method: string; amount: number; reference?: string }
      | { payments: { method: string; amount: number; reference?: string }[] },
  ): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/pay`, dto);
  }
  renewalCleaning(stayId: string, action: 'start' | 'advance' | 'finish' | 'reject'): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/renewal-cleaning/${action}`, {});
  }

  updateStayDetails(
    stayId: string,
    dto: {
      phone?: string;
      vehiclePlate?: string;
      addGuests?: { documentType: string; documentNumber: string; firstName: string; lastName?: string; phone?: string }[];
      removeGuestIds?: string[];
    },
  ): Observable<ApiResponse<Stay>> {
    return this.http.post<ApiResponse<Stay>>(`${this.api}/stays/${stayId}/details`, dto);
  }

  receptionPermissions(): Observable<ApiResponse<{ allowChangeRoom: boolean; allowWriteOff: boolean; allowViewCash: boolean; declareStay: boolean }>> {
    return this.http.get<ApiResponse<{ allowChangeRoom: boolean; allowWriteOff: boolean; allowViewCash: boolean; declareStay: boolean }>>(`${this.api}/reception/permissions`);
  }

  stays(params: ListParams = {}): Observable<ApiResponse<Stay[]>> {
    return this.http.get<ApiResponse<Stay[]>>(`${this.api}/stays`, { params: toHttpParams(params) });
  }

  checkoutSummary(stayId: string): Observable<ApiResponse<CheckoutSummary>> {
    return this.http.get<ApiResponse<CheckoutSummary>>(`${this.api}/stays/${stayId}/checkout-summary`);
  }

  // ── Housekeeping ──
  tasks(params: ListParams = {}): Observable<ApiResponse<HousekeepingTask[]>> {
    return this.http.get<ApiResponse<HousekeepingTask[]>>(`${this.api}/housekeeping-tasks`, {
      params: toHttpParams(params),
    });
  }
  createTask(dto: { roomId: string; assignedToUserId?: string | null; notes?: string }): Observable<ApiResponse<HousekeepingTask>> {
    return this.http.post<ApiResponse<HousekeepingTask>>(`${this.api}/housekeeping-tasks`, dto);
  }
  startTask(id: string): Observable<ApiResponse<HousekeepingTask>> {
    return this.http.post<ApiResponse<HousekeepingTask>>(`${this.api}/housekeeping-tasks/${id}/start`, {});
  }
  completeTask(id: string, consumption: ConsumptionInput[]): Observable<ApiResponse<HousekeepingTask>> {
    return this.http.post<ApiResponse<HousekeepingTask>>(`${this.api}/housekeeping-tasks/${id}/complete`, { consumption });
  }
  inspectTask(id: string, input: InspectInput): Observable<ApiResponse<HousekeepingTask>> {
    return this.http.post<ApiResponse<HousekeepingTask>>(`${this.api}/housekeeping-tasks/${id}/inspect`, input);
  }
}
