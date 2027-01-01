import type { Prisma } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { buildOrderBy, pageMeta, toPrismaPaging, type PaginationParams } from '../../shared/pagination';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { recordActivity } from '../activity-log/activity.emitter';
import { cashRepository } from '../cash/cash.repository';
import { reservationNoticesService } from './reservation-notices.service';
import { reservationsRepository, type ReservationFull, type ReservationListRow, type RichReservationInput } from './reservations.repository';
import { availabilityService } from './availability.service';
import { holdKindOf } from './reservation-holds';
import { priceUnits, type PricedUnit } from './reservation-pricing';
import { reservationsConfigService, pctOf, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import type { AddPaymentDto, AssignRoomDto, ChangeStatusDto, CreateReservationDto, ShareReservationDto, UpdateReservationDto } from './reservations.schema';
import { waEvents } from '../whatsapp/events/wa-events.service';
import { normalizePhone } from '../whatsapp/wa-phone';
import { guestsRepository } from '../guests/guests.repository';
import { PAYMENT_METHOD_LABELS } from '../../shared/payments';
import { resolveCashCustody, resolvePorVerificar } from './payment-verification';
import { reservationCashRepository, type NewCashMovement } from './reservation-cash.repository';
import { financialStateOf } from './reservation-cash-state';
import { paymentReconciliationRepository } from './payment-reconciliation.repository';
import { reservationSettlementRepository } from './reservation-settlement.repository';
import { reservationSettlementService } from './reservation-settlement.service';
import { reservationRescheduleRepository } from './reservation-reschedule.repository';
import { reservationWaEvents } from './reservation-wa-events';
import { buildConditionFields, serializeConditions } from './reservation-conditions';

/**
 * Estado de pago de una reserva frente a las Políticas de reservas:
 * - SIN_PAGO: tentativa (sin ningún abono).
 * - ABONO_INSUFICIENTE: abonó menos del adelanto mínimo → sigue pendiente de confirmación.
 * - PARCIAL: abono ≥ mínimo y < total → confirmada.
 * - PAGADO: pagada por completo → confirmada.
 */
export type PayState = 'SIN_PAGO' | 'ABONO_INSUFICIENTE' | 'PARCIAL' | 'PAGADO';
const EPS = 0.009;
export function paymentStateOf(total: number, paid: number, minPct: number): PayState {
  if (paid <= EPS) return 'SIN_PAGO';
  if (total > 0 && paid >= total - EPS) return 'PAGADO';
  if (paid + EPS < pctOf(total, minPct)) return 'ABONO_INSUFICIENTE';
  return 'PARCIAL';
}
const statusForState = (st: PayState): 'PENDING' | 'CONFIRMED' => (st === 'SIN_PAGO' || st === 'ABONO_INSUFICIENTE' ? 'PENDING' : 'CONFIRMED');
const STATE_LABEL: Record<PayState, string> = { SIN_PAGO: 'una tentativa', ABONO_INSUFICIENTE: 'una reserva con abono insuficiente', PARCIAL: 'una reserva con pago parcial', PAGADO: 'una reserva pagada' };
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Importes de adelanto según Políticas: mínimo/óptimo y cuánto falta para cada uno. */
function advanceInfo(total: number, paid: number, cfg: ReservasConfigDto) {
  const minimo = pctOf(total, cfg.adelantos.minimoPct);
  const optimo = pctOf(total, cfg.adelantos.optimoPct);
  return {
    minimoPct: cfg.adelantos.minimoPct,
    optimoPct: cfg.adelantos.optimoPct,
    minimo,
    optimo,
    faltaMinimo: r2(Math.max(0, minimo - paid)),
    faltaOptimo: r2(Math.max(0, optimo - paid)),
    nota: cfg.adelantos.notaInterna,
  };
}

/** WhatsApp del responsable: obligatorio según el estado de pago (Políticas › Requisitos de contacto). */
function assertContactPhone(cfg: ReservasConfigDto, st: PayState, phone: string | null | undefined): void {
  const raw = (phone ?? '').trim();
  const required =
    st === 'SIN_PAGO' ? cfg.contacto.whatsappTentativa :
    st === 'ABONO_INSUFICIENTE' ? cfg.contacto.whatsappAbonoInsuficiente :
    st === 'PARCIAL' ? cfg.contacto.whatsappPagoParcial :
    cfg.contacto.whatsappPagoTotal;
  if (!raw) {
    if (required) throw new ValidationError(`El número de WhatsApp del responsable es obligatorio para ${STATE_LABEL[st]}.`);
    return;
  }
  if (!normalizePhone(raw)) throw new ValidationError('El número de WhatsApp del responsable no es válido (ej. 987 654 321 o +51 987 654 321).');
}

/** WhatsApp: confirmación de reserva al contacto (idempotente por reserva: se envía una sola vez). */
function notifyConfirmed(branchId: string, userId: string, r: { id: string; contactPhone: string | null; phone: string | null; contactName: string | null; guestName: string | null; guestId: string | null }): void {
  waEvents.reservationConfirmed({
    branchId,
    reservationId: r.id,
    phone: r.contactPhone || r.phone,
    name: r.contactName || r.guestName,
    guestId: r.guestId,
    userId,
  });
}

const SORTABLE = ['expectedCheckInAt', 'createdAt', 'status'] as const;

const STATUS_FROM_ESTADO: Record<string, string> = { TENTATIVA: 'PENDING', CONFIRMADA: 'CONFIRMED', CANCELADA: 'CANCELLED', NO_SHOW: 'NO_SHOW', VENCIDA: 'EXPIRED' };
const ESTADO_FROM_STATUS: Record<string, string> = { PENDING: 'TENTATIVA', CONFIRMED: 'CONFIRMADA', CANCELLED: 'CANCELADA', FULFILLED: 'FINALIZADA', EXPIRED: 'VENCIDA', NO_SHOW: 'NO_SHOW', IN_STAY: 'EN_ESTADIA' };

const num = (d: Prisma.Decimal | number | null | undefined): number | null => (d == null ? null : Number(d));
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);


interface SerializeCtx {
  cfg?: ReservasConfigDto;
  prepagoAplicado?: number;
  createdByName?: string | null;
  /** FASE 2 · user names (received by) and cash sessions (number/status) for the payment states. */
  names?: Map<string, string>;
  sessions?: Map<string, { number: number | null; status: string; openedByUserId?: string }>;
  /** FASE 2 · names of the cash owners (openedByUserId → name) for «Por confirmar en caja #N (dueño)». */
  owners?: Map<string, string>;
}

function serialize(r: ReservationFull, ctx: SerializeCtx = {}) {
  const cond = serializeConditions(r, ctx.cfg);
  const rooms = r.rooms.map((h) => ({
    uid: h.id,
    roomTypeId: h.roomTypeId,
    roomTypeName: h.roomTypeName,
    roomId: h.roomId,
    roomNumber: h.roomNumber,
    rateId: h.rateId,
    precio: num(h.price),
    noches: h.nights ?? null,
    precioNoche: num(h.nightlyPrice),
    adults: h.adults,
    children: h.children,
    guestsCount: h.adults + h.children,
    requisitos: h.attributes.filter((a) => a.kind === 'REQUISITO').map((a) => a.attributeName),
    preferencias: h.attributes.filter((a) => a.kind === 'PREFERENCIA').map((a) => a.attributeName),
    huespedes: h.guests.map((g) => ({ uid: g.id, guestId: g.guestId ?? null, firstName: g.firstName, lastName: g.lastName ?? undefined, documentType: g.documentType ?? undefined, documentNumber: g.documentNumber ?? undefined, nationality: g.nationality ?? undefined, phone: g.phone ?? undefined })),
    estadoUnidad: h.unitStatus,
  }));
  const asignadas = rooms.filter((h) => !!h.roomId).length;
  const estadoAsignacion = asignadas === 0 ? 'SIN_ASIGNAR' : asignadas === rooms.length ? 'ASIGNADA' : 'PARCIAL';
  return {
    id: r.id,
    codigo: r.code ?? `R-${r.id.slice(0, 6)}`,
    estadoReserva: ESTADO_FROM_STATUS[r.status] ?? 'TENTATIVA',
    estadoPago: r.paymentStatus,
    estadoAsignacion,
    modalidad: r.modalidad,
    entradaAt: r.expectedCheckInAt.toISOString(),
    salidaAt: iso(r.expectedCheckOutAt) ?? new Date(r.expectedCheckInAt.getTime() + (r.durationMinutes || 1440) * 60000).toISOString(),
    contacto: {
      tipo: r.contactType,
      guestId: r.guestId,
      documentType: r.contactDocType ?? undefined,
      documentNumber: r.contactDocNumber ?? undefined,
      nombre: r.contactName ?? r.guestName ?? 'Cliente',
      telefono: r.contactPhone ?? r.phone ?? undefined,
      telefonoAlt: r.contactPhoneAlt ?? undefined,
      email: r.contactEmail ?? undefined,
    },
    habitaciones: rooms,
    cochera: {
      requiere: r.parkingRequired,
      vehiculos: r.parkingVehicles,
      estado: r.parkingStatus,
      precio: num(r.parkingPrice),
      placas: r.parkingPlates ? r.parkingPlates.split(',').map((s) => s.trim()).filter(Boolean) : [],
    },
    origen: r.origin,
    total: num(r.total),
    pagado: num(r.paid),
    saldo: num(r.balance),
    // FASE 2 · cobrado en la estadía (pagos reales del hospedaje tras el check-in; no es parte de «pagado»).
    cobradoEstadia: num(r.stayPaid) ?? 0,
    adelanto: ctx.cfg ? advanceInfo(Number(r.total ?? 0), Number(r.paid ?? 0), ctx.cfg) : null,
    prepagoAplicado: ctx.prepagoAplicado ?? null,
    prepagoDisponible: ctx.prepagoAplicado != null ? r2(Math.max(0, Number(r.paid ?? 0) - ctx.prepagoAplicado)) : null,
    pagos: r.payments.map((p) => {
      // FASE 2 · estado financiero frente a Caja + quién recibió el dinero y en qué caja quedó.
      const sesId = p.cashSessionId ?? (p.cashConfirmState === 'PENDIENTE' ? p.pendingCashSessionId : null);
      return {
        id: p.id, importe: num(p.amount) ?? 0, medio: p.method, medioLabel: PAYMENT_METHOD_LABELS[p.method] ?? p.method, destino: p.destination ?? undefined, fecha: p.paidAt.toISOString(), operacion: p.reference ?? undefined, observacion: p.note ?? undefined, tipo: p.kind, conciliado: p.conciliated, estado: p.verification, verificadoAt: iso(p.verifiedAt) ?? null, conciliadoAt: iso(p.conciliatedAt) ?? null, anuladoAt: iso(p.voidedAt) ?? null, motivoAnulacion: p.voidReason ?? null,
        estadoFinanciero: financialStateOf(p, (id) => ctx.sessions?.get(id)?.status === 'OPEN'),
        receivedByName: p.receivedByUserId ? ctx.names?.get(p.receivedByUserId) ?? null : null,
        cashNumber: sesId ? ctx.sessions?.get(sesId)?.number ?? null : null,
        cashOwnerName: sesId ? ctx.owners?.get(ctx.sessions?.get(sesId)?.openedByUserId ?? '') ?? null : null,
        regularizationReason: p.regularizationReason ?? null,
        cashLinkMode: p.cashLinkMode ?? null,
      };
    }),
    porVerificar: r2(r.payments.filter((p) => p.verification === 'POR_VERIFICAR').reduce((acc, p) => acc + Number(p.amount), 0)),
    pagosProgramados: r.scheduledPayments.map((s) => ({ id: s.id, vence: iso(s.dueAt) ?? '', modo: s.mode, valor: num(s.value) ?? 0, base: s.base, importeCalculado: num(s.amount) ?? 0 })),
    documentos: r.documents.map((d) => ({ id: d.id, tipo: d.type, version: d.version, vigente: d.current, final: d.final, emitidoAt: d.issuedAt.toISOString() })),
    // FASE 2 · condiciones congeladas (textos completos, tolerancia con su origen, política) + comprobante.
    condiciones: {
      politicaNombre: r.policyName,
      politicaVersion: r.policyVersion,
      adelantoRequerido: num(r.advanceRequired),
      plazoPago: cond.condiciones.pago,
      venceTentativaAt: iso(r.tentativeDueAt),
      ...cond.condiciones,
      aceptacion: r.acceptance,
    },
    comprobante: cond.comprobante,
    toleranciaMin: r.toleranceMin ?? null,
    notaInterna: r.internalNote ?? r.notes,
    observacionCliente: r.clientNote,
    createdAt: r.createdAt.toISOString(),
    createdByName: ctx.createdByName ?? null,
    origin: 'REAL',
    persistencia: 'CONECTADO',
  };
}

/**
 * ETAPA 4C · snapshot inmutable del documento (JSON de términos + montos + cliente + habitaciones +
 * identidad del hotel) congelado al emitirlo, para reproducir el documento aunque la reserva cambie.
 */
async function buildDocSnapshot(branchId: string, full: ReservationFull): Promise<string> {
  const branch = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { name: true, legalName: true, taxId: true, address: true, phone: true, email: true, logoUrl: true },
  });
  const snap = {
    emitidoAt: new Date().toISOString(),
    hotel: branch
      ? { nombre: branch.name, legalName: branch.legalName, ruc: branch.taxId, direccion: branch.address, telefono: branch.phone, email: branch.email, logoUrl: branch.logoUrl }
      : null,
    reserva: serialize(full),
  };
  return JSON.stringify(snap);
}

function serializeList(r: ReservationListRow) {
  const asignadas = r.rooms.filter((h) => !!h.roomId).length;
  const estadoAsignacion = asignadas === 0 ? 'SIN_ASIGNAR' : asignadas === r.rooms.length ? 'ASIGNADA' : 'PARCIAL';
  return {
    id: r.id,
    codigo: r.code ?? `R-${r.id.slice(0, 6)}`,
    estadoReserva: ESTADO_FROM_STATUS[r.status] ?? 'TENTATIVA',
    estadoPago: r.paymentStatus,
    estadoAsignacion,
    modalidad: r.modalidad,
    entradaAt: r.expectedCheckInAt.toISOString(),
    salidaAt: iso(r.expectedCheckOutAt) ?? new Date(r.expectedCheckInAt.getTime() + (r.durationMinutes || 1440) * 60000).toISOString(),
    contacto: { tipo: r.contactType, guestId: r.guestId, nombre: r.contactName ?? r.guestName ?? 'Cliente', telefono: r.contactPhone ?? r.phone ?? undefined },
    habitaciones: r.rooms.map((h, i) => ({ uid: `${r.id}-${i}`, roomTypeId: null, roomTypeName: h.roomTypeName, roomId: h.roomId, roomNumber: h.roomNumber, guestsCount: 0, requisitos: [], preferencias: [], huespedes: [], estadoUnidad: h.unitStatus, precio: null })),
    cochera: { requiere: r.parkingRequired, vehiculos: r.parkingVehicles, estado: r.parkingStatus, precio: num(r.parkingPrice), placas: [] },
    origen: r.origin,
    total: num(r.total),
    pagado: num(r.paid),
    saldo: num(r.balance),
    pagos: [],
    pagosProgramados: [],
    documentos: [],
    condiciones: { venceTentativaAt: iso(r.tentativeDueAt), aceptacion: r.acceptance },
    notaInterna: r.internalNote ?? r.notes,
    observacionCliente: r.clientNote,
    createdAt: r.createdAt.toISOString(),
    createdByName: null,
    origin: 'REAL',
    persistencia: 'CONECTADO',
  };
}

async function assertRefs(branchId: string, dto: CreateReservationDto): Promise<void> {
  const typeIds = [...new Set(dto.habitaciones.map((h) => h.roomTypeId))];
  const types = await prisma.roomType.findMany({ where: { id: { in: typeIds }, branchId }, select: { id: true, name: true } });
  const typeMap = new Map(types.map((t) => [t.id, t.name]));
  for (const id of typeIds) if (!typeMap.has(id)) throw new ValidationError('Tipo de habitación inválido');
  const roomIds = dto.habitaciones.map((h) => h.roomId).filter((x): x is string => !!x);
  if (roomIds.length) {
    const rooms = await prisma.room.findMany({ where: { id: { in: roomIds }, branchId }, select: { id: true } });
    const ok = new Set(rooms.map((r) => r.id));
    for (const id of roomIds) if (!ok.has(id)) throw new ValidationError('Habitación inválida');
  }
}

/** ¿El documento es válido para registrar un cliente? (DNI 8 dígitos, RUC 11; otros ≥ 4 caracteres). */
function validDoc(type: string, num: string): boolean {
  if (type === 'DNI') return /^\d{8}$/.test(num);
  if (type === 'RUC') return /^\d{11}$/.test(num);
  return num.length >= 4;
}

/**
 * Fase 1 · vincula al responsable y a cada huésped con su cliente del PMS por tipo + número de documento;
 * si no existe, lo registra (datos de RENIEC/SUNAT o escritos a mano). Nunca duplica: el par
 * (tipo, número) es único. Responsable (p. ej. empresa por RUC) y huéspedes (DNI) son registros distintos.
 * Muta el DTO con los guestId resueltos.
 */
async function linkPeople(dto: CreateReservationDto): Promise<void> {
  const resolve = async (p: { documentType?: string | null; documentNumber?: string | null; firstName: string; lastName?: string | null; phone?: string | null; email?: string | null; nationality?: string | null }): Promise<string | null> => {
    const type = (p.documentType ?? '').trim().toUpperCase();
    const num = (p.documentNumber ?? '').trim();
    if (!type || !num || !validDoc(type, num) || !p.firstName.trim()) return null;
    const found = await guestsRepository.findByDocument(type, num);
    if (found) return found.id;
    try {
      const g = await guestsRepository.create({
        documentType: type, documentNumber: num, firstName: p.firstName.trim(), lastName: p.lastName?.trim() || null,
        phone: p.phone?.trim() || null, email: p.email?.trim() || null, nationality: p.nationality?.trim() || null, status: 'active',
      });
      return g.id;
    } catch (e) {
      // Carrera: otro guardado lo registró al mismo tiempo → se reutiliza.
      if ((e as { code?: string }).code === 'P2002') return (await guestsRepository.findByDocument(type, num))?.id ?? null;
      throw e;
    }
  };
  const c = dto.contacto;
  const contactName = (c.firstName ?? '').trim() || (c.nombre ?? '').trim();
  const cid = await resolve({ documentType: c.documentType, documentNumber: c.documentNumber, firstName: contactName, lastName: (c.firstName ?? '').trim() ? c.lastName : null, phone: c.telefono, email: c.email });
  if (cid) c.guestId = cid;
  for (const h of dto.habitaciones) {
    for (const g of h.huespedes) {
      const gid = await resolve(g);
      if (gid) g.guestId = gid;
    }
  }
}

/** Total de la reserva (habitaciones + cochera) según el DTO. */
function totalOf(dto: CreateReservationDto): number {
  const roomsTotal = dto.habitaciones.reduce((acc, h) => acc + (h.precio ?? 0), 0);
  const parkingTotal = dto.cochera?.requiere ? dto.cochera.precio ?? 0 : 0;
  return r2(roomsTotal + parkingTotal);
}

/**
 * Arma la reserva a persistir. NO incluye pagos: el dinero se registra aparte (registerPayment) para que
 * pase por Caja; editar nunca reescribe pagos. Estado y estado de pago vienen calculados por el caller.
 */
async function buildInput(
  branchId: string,
  scope: RequestScope,
  dto: CreateReservationDto,
  code: string,
  money: { paid: number; status: string; paymentStatus: string; cfg: ReservasConfigDto; priced: PricedUnit[] },
  existing: ReservationFull | null = null,
): Promise<{ input: RichReservationInput; total: number }> {
  const typeIds = [...new Set(dto.habitaciones.map((h) => h.roomTypeId))];
  const types = await prisma.roomType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true } });
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  const roomIds = dto.habitaciones.map((h) => h.roomId).filter((x): x is string => !!x);
  const rooms = roomIds.length ? await prisma.room.findMany({ where: { id: { in: roomIds } }, select: { id: true, number: true } }) : [];
  const roomNumber = new Map(rooms.map((r) => [r.id, r.number]));

  const total = totalOf(dto);
  const paid = money.paid;
  const balance = r2(total - paid);
  const durationMinutes = Math.max(1, Math.round((dto.salidaAt.getTime() - dto.entradaAt.getTime()) / 60000));
  const primary = dto.habitaciones[0];

  // FASE 2 · condiciones congeladas: al crear se toman de Políticas (solo políticas vigentes); al
  // editar se conservan las congeladas salvo lo que el asistente cambie (reservation-conditions.ts).
  const cfg = money.cfg;
  const conditions = buildConditionFields(cfg, dto, existing);

  const reservation: Prisma.ReservationUncheckedCreateInput = {
    branchId,
    code,
    roomTypeId: primary.roomTypeId,
    roomId: primary.roomId ?? null,
    guestId: dto.contacto.guestId ?? null,
    guestName: dto.contacto.nombre ?? null,
    phone: dto.contacto.telefono ?? null,
    modalidad: dto.modalidad,
    expectedCheckInAt: dto.entradaAt,
    expectedCheckOutAt: dto.salidaAt,
    durationMinutes,
    adults: dto.habitaciones.reduce((s, h) => s + h.adults, 0),
    children: dto.habitaciones.reduce((s, h) => s + h.children, 0),
    status: money.status,
    paymentStatus: money.paymentStatus,
    origin: dto.origen,
    contactType: dto.contacto.tipo,
    contactDocType: dto.contacto.documentType ?? null,
    contactDocNumber: dto.contacto.documentNumber ?? null,
    contactName: dto.contacto.nombre ?? null,
    contactPhone: dto.contacto.telefono ?? null,
    contactPhoneAlt: dto.contacto.telefonoAlt ?? null,
    contactEmail: dto.contacto.email ?? null,
    total,
    paid,
    balance,
    ...conditions,
    // Adelanto mínimo de las Políticas (se congela en la reserva).
    advanceRequired: pctOf(total, cfg.adelantos.minimoPct),
    // Sin vencimiento obligatorio de tentativas (Políticas 2026-12): solo si recepción lo fija.
    tentativeDueAt: dto.condiciones?.venceTentativaAt ?? null,
    parkingRequired: dto.cochera?.requiere ?? false,
    parkingVehicles: dto.cochera?.vehiculos ?? 0,
    parkingStatus: dto.cochera?.estado ?? 'SOLICITADA',
    parkingPrice: dto.cochera?.precio ?? null,
    parkingPlates: dto.cochera?.placas?.length ? dto.cochera.placas.join(', ') : null,
    internalNote: dto.notaInterna ?? null,
    clientNote: dto.observacionCliente ?? null,
    // Web requests (FASE 04) have no PMS user: stored as null.
    createdByUserId: scope.userId || null,
  };

  const inputRooms = dto.habitaciones.map((h, i) => ({
    room: {
      roomTypeId: h.roomTypeId,
      roomTypeName: h.roomTypeName ?? typeName.get(h.roomTypeId) ?? null,
      roomId: h.roomId ?? null,
      roomNumber: h.roomId ? roomNumber.get(h.roomId) ?? h.roomNumber ?? null : null,
      rateId: money.priced[i]?.rateId ?? h.rateId ?? null,
      price: money.priced[i]?.price ?? h.precio ?? null,
      nights: money.priced[i]?.nights ?? null,
      nightlyPrice: money.priced[i]?.nightlyPrice ?? null,
      adults: h.adults,
      children: h.children,
      unitStatus: h.roomId ? 'ASIGNADA' : 'RESERVADA',
      sortOrder: i,
    },
    attributes: [
      ...h.requisitos.map((name) => ({ attributeName: name, kind: 'REQUISITO' })),
      ...h.preferencias.map((name) => ({ attributeName: name, kind: 'PREFERENCIA' })),
    ],
    guests: h.huespedes.map((g) => ({ guestId: g.guestId ?? null, firstName: g.firstName, lastName: g.lastName ?? null, documentType: g.documentType ?? null, documentNumber: g.documentNumber ?? null, nationality: g.nationality ?? null, phone: g.phone ?? null })),
  }));

  const scheduled = dto.pagosProgramados.map((s) => {
    const base = s.base === 'TOTAL' ? total : balance;
    const amount = s.modo === 'FIJO' ? s.valor : Math.round(base * (s.valor / 100) * 100) / 100;
    return { dueAt: s.vence ?? null, mode: s.modo, value: s.valor, base: s.base, amount };
  });

  return { input: { reservation, rooms: inputRooms, payments: [], scheduled }, total };
}

type ResvRef = { id: string; code: string | null; contactName: string | null; guestName: string | null };
type PaymentInputDto = AddPaymentDto;

/**
 * Registra un pago recibido de una reserva. Es dinero que entra: con caja abierta genera un
 * CashMovement IN (método real del catálogo) y queda conciliado; sin caja abierta se registra igual y
 * queda "pendiente de conciliar". Nunca se borra ni se reescribe al editar la reserva.
 */
async function registerPayment(scope: RequestScope, branchId: string, resv: ResvRef, p: PaymentInputDto, porVerificar: boolean): Promise<{ total: number; paid: number; conciliated: boolean }> {
  // R1-B4 · por verificar: no entra a caja ni suma al pagado. FASE 2 · verificado: custodia del dinero
  // (decisión 1): REGISTRO → entra a la caja abierta en la MISMA transacción que el pago; PENDIENTE →
  // efectivo registrado por quien no es el dueño de la caja: queda por confirmar por el dueño (sin afectar
  // su efectivo esperado); SIN_CAJA → «verificado sin caja» para la bandeja.
  const custody = porVerificar ? null : await resolveCashCustody(scope, branchId, p.medio);
  const into = custody?.mode === 'REGISTRO' ? custody.session : null;
  const mv: NewCashMovement | null = into
    ? {
        cashSessionId: into.id, branchId, amount: p.importe,
        concept: `Reserva ${resv.code ?? resv.id.slice(0, 6)} · ${resv.contactName ?? resv.guestName ?? 'Cliente'}`,
        method: p.medio, reference: p.operacion ?? null, note: p.observacion ?? null, category: 'RESERVA', createdByUserId: scope.userId,
      }
    : null;
  const now = new Date();
  const pending = custody?.mode === 'PENDIENTE' ? custody.session : null;
  const totals = await reservationCashRepository.createReservationPayment(resv.id, {
    amount: p.importe,
    method: p.medio,
    destination: p.destino ?? null,
    reference: p.operacion ?? null,
    note: p.observacion ?? null,
    kind: 'RECIBIDO',
    paidAt: p.fecha ?? now,
    createdByUserId: scope.userId,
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
  const owner = pending ? (await cashRepository.userNames([pending.openedByUserId])).get(pending.openedByUserId) ?? 'el responsable de caja' : null;
  void recordActivity(scope, {
    activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: resv.id, reference: `Reserva ${resv.code ?? resv.id.slice(0, 6)}`,
    detail: porVerificar
      ? `Pago registrado POR VERIFICAR S/ ${p.importe.toFixed(2)} (${PAYMENT_METHOD_LABELS[p.medio] ?? p.medio}) · no cuenta para el adelanto hasta verificarlo`
      : `Pago recibido S/ ${p.importe.toFixed(2)} (${PAYMENT_METHOD_LABELS[p.medio] ?? p.medio})${into ? ` · Caja #${into.number ?? ''}` : pending ? ` · efectivo por confirmar por ${owner} (Caja #${pending.number ?? ''})` : ' · verificado sin caja, pendiente de regularizar'}`,
    meta: { reservationId: resv.id, amount: p.importe, method: p.medio, porVerificar, conciliated: !!into, cashSessionId: into?.id ?? null, cashMovementId: totals.cashMovementId, custody: custody?.mode ?? null, pendingCashSessionId: pending?.id ?? null },
  });
  return { total: totals.total, paid: totals.paid, conciliated: !!into };
}

/** Actualiza el teléfono del cliente vinculado si recepción lo cambió en la reserva. */
async function syncGuestPhone(guestId: string | null | undefined, phone: string | null | undefined): Promise<void> {
  const norm = normalizePhone(phone ?? '');
  if (!guestId || !norm) return;
  const g = await guestsRepository.findById(guestId);
  if (g && normalizePhone(g.phone ?? '') !== norm) await guestsRepository.update(guestId, { phone: (phone ?? '').trim() });
}

const PENDING_VERIFY_LOCKED = 'Tiene pagos por verificar. Verifícalos o anula el registro en la bandeja «Por conciliar» antes de cancelar la reserva.';
const MONEY_LOCKED = 'Tiene dinero recibido. Usa «Cancelar reserva» / «Registrar No show» del detalle para gestionar la retención y la devolución.';

export const reservationsService = {
  async list(scope: RequestScope, params: PaginationParams, status?: string) {
    const branchId = requireActiveBranch(scope);
    // Sin vencimiento automático de tentativas (Políticas de reservas): recepción decide mantenerlas o quitarlas.
    const where: Prisma.ReservationWhereInput = { branchId };
    if (status) where.status = status;
    if (params.search) {
      where.OR = [
        { contactName: { contains: params.search } },
        { guestName: { contains: params.search } },
        { code: { contains: params.search } },
        { contactPhone: { contains: params.search } },
        { contactDocNumber: { contains: params.search } },
      ];
    }
    const { skip, take } = toPrismaPaging(params);
    const [rows, total] = await Promise.all([
      reservationsRepository.list({ where, skip, take, orderBy: buildOrderBy(params, SORTABLE, 'expectedCheckInAt') }),
      reservationsRepository.count(where),
    ]);
    return { items: rows.map(serializeList), meta: pageMeta(params, total) };
  },

  async getEntity(scope: RequestScope, id: string): Promise<ReservationFull> {
    const r = await reservationsRepository.findById(id);
    if (!r || r.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Reserva no encontrada');
    return r;
  },

  async getById(scope: RequestScope, id: string) {
    const r = await this.getEntity(scope, id);
    const cfg = await reservationsConfigService.getForBranch(r.branchId);
    const [applied, gestiones, reprogramaciones, avisos] = await Promise.all([
      reservationsRepository.appliedPrepaid(id),
      reservationSettlementService.history(r.branchId, id),
      reservationRescheduleRepository.history(id),
      reservationNoticesService.forReservation(id, r.branchId, cfg),
    ]);
    // R2-A · recibido (verificado) y gestionado (retenido + devuelto) para no confundir con «pagado».
    const recibido = r2(r.payments.filter((p) => p.verification === 'VERIFICADO').reduce((a, p) => a + Number(p.amount), 0));
    const gestionado = r2(gestiones.reduce((a, g) => a + g.gestionado, 0));
    const createdByName = r.createdByUserId ? (await cashRepository.userNames([r.createdByUserId])).get(r.createdByUserId) ?? null : null;
    // FASE 2 · quién recibió cada pago y en qué caja (número/estado) para el estado financiero.
    const [names, sessions] = await Promise.all([
      cashRepository.userNames([...new Set(r.payments.map((p) => p.receivedByUserId).filter((x): x is string => !!x))]),
      reservationCashRepository.sessionsInfo(r.payments.flatMap((p) => [p.cashSessionId, p.pendingCashSessionId]).filter((x): x is string => !!x)),
    ]);
    const owners = await cashRepository.userNames([...new Set([...sessions.values()].map((s) => s.openedByUserId).filter(Boolean))]);
    return { ...serialize(r, { cfg, prepagoAplicado: applied, createdByName, names, sessions, owners }), recibido, gestionado, gestiones, reprogramaciones, avisos };
  },

  /**
   * R2-B · tras reprogramar con nueva fecha: recalcula el estado de pago con el nuevo total (puede
   * pasar a abono insuficiente o a confirmada) y emite UNA nueva versión del documento (los anteriores
   * se conservan como versiones sustituidas).
   */
  async afterReschedule(scope: RequestScope, id: string): Promise<void> {
    const branchId = requireActiveBranch(scope);
    const r = await this.getEntity(scope, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const st = paymentStateOf(Number(r.total ?? 0), Number(r.paid ?? 0), cfg.adelantos.minimoPct);
    await reservationsRepository.patchHeader(id, { paymentStatus: st, status: statusForState(st) });
    const full = (await reservationsRepository.findById(id))!;
    const confirmed = full.status === 'CONFIRMED';
    await reservationsRepository.addDocument(id, confirmed ? 'CONFIRMACION' : 'TENTATIVA', { final: confirmed, snapshot: await buildDocSnapshot(branchId, full) });
  },

  /** ETAPA 4C · snapshot congelado de un documento emitido (para imprimir/descargar el definitivo). */
  async getDocumentSnapshot(scope: RequestScope, reservationId: string, docId: string) {
    await this.getEntity(scope, reservationId); // valida pertenencia a la sucursal del usuario
    const doc = await reservationsRepository.getDocument(docId);
    if (!doc || doc.reservationId !== reservationId) throw new NotFoundError('Documento no encontrado');
    return {
      id: doc.id,
      tipo: doc.type,
      version: doc.version,
      vigente: doc.current,
      final: doc.final,
      emitidoAt: doc.issuedAt.toISOString(),
      snapshot: doc.snapshot ? (JSON.parse(doc.snapshot) as unknown) : null,
    };
  },

  /**
   * Recalcula estado de pago y estado de la reserva tras un cambio de dinero o de total. Una reserva
   * PENDIENTE que alcanza el adelanto mínimo queda CONFIRMADA (documento definitivo + aviso WhatsApp).
   * Solo afecta reservas activas (pendiente/confirmada).
   */
  async syncMoneyState(scope: RequestScope, id: string): Promise<ReservationFull> {
    const branchId = requireActiveBranch(scope);
    const r = await this.getEntity(scope, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    // FASE 2 · el estado de pago considera también lo cobrado en la estadía (stayPaid), sin tocar «pagado».
    const st = paymentStateOf(Number(r.total ?? 0), r2(Number(r.paid ?? 0) + Number(r.stayPaid ?? 0)), cfg.adelantos.minimoPct);
    const data: Prisma.ReservationUncheckedUpdateInput = { paymentStatus: st };
    const wasActive = r.status === 'PENDING' || r.status === 'CONFIRMED';
    const next = statusForState(st);
    if (wasActive) data.status = next;
    await reservationsRepository.patchHeader(id, data);
    const full = (await reservationsRepository.findById(id))!;
    // FASE 2 · aviso diferenciado por WhatsApp cuando cambia el estado de pago derivado (nunca lanza).
    if (r.paymentStatus !== st) void reservationWaEvents.onMoneyStateChanged(id, r.paymentStatus ?? null, st).catch(() => undefined);
    if (wasActive && r.status === 'PENDING' && next === 'CONFIRMED') {
      await reservationsRepository.addDocument(id, 'CONFIRMACION', { final: true, snapshot: await buildDocSnapshot(branchId, full) });
      void recordActivity(scope, {
        activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: id, reference: `Reserva ${full.code ?? id.slice(0, 6)}`,
        detail: `Reserva confirmada al alcanzar el adelanto mínimo (${cfg.adelantos.minimoPct}%)`,
        meta: { reservationId: id, paymentStatus: st },
      });
      if (cfg.notificaciones.confirmacion) notifyConfirmed(branchId, scope.userId, full);
    }
    return full;
  },

  /**
   * `opts.linkPeople = false` (web requests, FASE 04): the client data typed on the public page is NOT
   * turned into PMS clients until reception reviews the request (avoids registering unverified
   * documents). Reception links them when it edits/confirms the reservation.
   */
  async create(scope: RequestScope, dto: CreateReservationDto, opts: { linkPeople?: boolean } = {}) {
    const branchId = requireActiveBranch(scope);
    await assertRefs(branchId, dto);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const priced = await priceUnits(branchId, dto, cfg.horarios.checkoutHora);
    const total = totalOf(dto);
    const paidSum = r2(dto.pagos.reduce((acc, p) => acc + p.importe, 0));
    if (paidSum > 0 && total <= 0) throw new ValidationError('Indica el precio de la reserva antes de registrar un pago.');
    if (paidSum > total + EPS) throw new ConflictError(`Los pagos (S/ ${paidSum.toFixed(2)}) exceden el total de la reserva (S/ ${total.toFixed(2)}). No se permiten sobrepagos.`);
    // R1-B4 · solo lo verificado cuenta para el adelanto mínimo (los «por verificar» no).
    const porVerif = dto.pagos.map((p) => resolvePorVerificar(scope, cfg, p.medio, p.porVerificar));
    const verifiedSum = r2(dto.pagos.reduce((acc, p, i) => acc + (porVerif[i] ? 0 : p.importe), 0));
    const finalState = paymentStateOf(total, verifiedSum, cfg.adelantos.minimoPct);
    // R1-B2 · habitaciones asignadas libres + cupo para las unidades sin número (según cómo quedará).
    await availabilityService.assertReservationFits(scope, dto, holdKindOf(statusForState(finalState), finalState));
    assertContactPhone(cfg, finalState, dto.contacto.telefono);
    if (opts.linkPeople !== false) await linkPeople(dto); // tras validar: un guardado rechazado no registra clientes

    const code = dto.codigo && /R-\d+/i.test(dto.codigo) ? dto.codigo : `R-${String((await reservationsRepository.maxCodeNumber(branchId)) + 1).padStart(4, '0')}`;
    // Nace sin dinero (tentativa); cada pago entra por Caja y luego se recalcula el estado.
    const { input } = await buildInput(branchId, scope, dto, code, { paid: 0, status: 'PENDING', paymentStatus: 'SIN_PAGO', cfg, priced });
    const r = await reservationsRepository.createFull(input);
    const ref: ResvRef = { id: r.id, code: r.code, contactName: r.contactName, guestName: r.guestName };
    for (const [i, p] of dto.pagos.entries()) await registerPayment(scope, branchId, ref, p, porVerif[i]);
    await syncGuestPhone(dto.contacto.guestId, dto.contacto.telefono);

    const st = paymentStateOf(total, verifiedSum, cfg.adelantos.minimoPct);
    await reservationsRepository.patchHeader(r.id, { paymentStatus: st, status: statusForState(st) });
    const fullNew = (await reservationsRepository.findById(r.id))!;
    const isConfirmed = fullNew.status === 'CONFIRMED';
    await reservationsRepository.addDocument(r.id, isConfirmed ? 'CONFIRMACION' : 'TENTATIVA', { final: isConfirmed, snapshot: await buildDocSnapshot(branchId, fullNew) });
    void recordActivity(scope, {
      activity: 'RESERVATION_CREATE', area: 'RESERVAS', entityId: r.id, reference: `Reserva ${code}`,
      detail: `${dto.contacto.nombre ?? 'Cliente'} · ${dto.habitaciones.length} hab · ${dto.entradaAt.toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' })} · ${STATE_LABEL[st]}`,
      meta: { reservationId: r.id, code, rooms: dto.habitaciones.length, paymentStatus: st, paid: verifiedSum, porVerificar: r2(paidSum - verifiedSum), total },
    });
    void reservationWaEvents.onCreated(r.id); // FASE 2 · mensaje diferenciado (nunca lanza)
    return this.getById(scope, r.id);
  },

  async update(scope: RequestScope, id: string, dto: UpdateReservationDto) {
    const branchId = requireActiveBranch(scope);
    const existing = await this.getEntity(scope, id);
    if (existing.status !== 'PENDING' && existing.status !== 'CONFIRMED') throw new ConflictError('Solo se pueden modificar reservas pendientes o confirmadas.');
    if (existing.rooms.some((u) => u.unitStatus === 'EN_ESTADIA')) throw new ConflictError('La reserva ya tiene habitaciones ingresadas; no se puede modificar desde aquí.');
    // R2-A · el asistente reescribe todas las habitaciones: reactivaría las ya canceladas (y su dinero
    // ya gestionado). Hasta la reprogramación (R2-B) una reserva con cancelación parcial no se edita.
    if (existing.rooms.some((u) => u.unitStatus === 'CANCELADA')) throw new ConflictError('La reserva tiene habitaciones canceladas: no se puede modificar desde el asistente (reactivaría habitaciones ya canceladas y su dinero gestionado).');
    await assertRefs(branchId, dto);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    // Tipos ya guardados con la misma modalidad no se revalidan (no bloquea editar reservas antiguas).
    const keepTypeIds = existing.modalidad === dto.modalidad
      ? new Set(existing.rooms.map((u) => u.roomTypeId).filter((x): x is string => !!x))
      : new Set<string>();
    const priced = await priceUnits(branchId, dto, cfg.horarios.checkoutHora, { keepTypeIds });
    // Los pagos NO se editan aquí (se registran desde el detalle y quedan con su vínculo a caja).
    const paid = Number(existing.paid ?? 0);
    const total = totalOf(dto);
    const comprometido = r2(paid + (await paymentReconciliationRepository.porVerificarSum(id)));
    if (comprometido > total + EPS) throw new ConflictError(`El nuevo total (S/ ${total.toFixed(2)}) es menor que lo ya abonado (S/ ${comprometido.toFixed(2)}, incluye pagos por verificar). Ajusta el precio o gestiona el excedente.`);
    const st = paymentStateOf(total, paid, cfg.adelantos.minimoPct);
    await availabilityService.assertReservationFits(scope, dto, holdKindOf(statusForState(st), st), id);
    assertContactPhone(cfg, st, dto.contacto.telefono);
    await linkPeople(dto); // tras validar: un guardado rechazado no registra clientes
    const code = existing.code ?? (dto.codigo && /R-\d+/i.test(dto.codigo) ? dto.codigo : `R-${String((await reservationsRepository.maxCodeNumber(branchId)) + 1).padStart(4, '0')}`);
    const { input } = await buildInput(branchId, scope, dto, code, { paid, status: statusForState(st), paymentStatus: st, cfg, priced }, existing);
    const { reservation, ...rest } = input;
    // Conserva la aceptación ya registrada y su fecha si el asistente no la cambia.
    const headerUpdate: Prisma.ReservationUncheckedUpdateInput = { ...reservation, branchId: undefined, createdByUserId: undefined };
    await reservationsRepository.updateFull(id, headerUpdate, { reservation, ...rest });
    await syncGuestPhone(dto.contacto.guestId, dto.contacto.telefono);
    const fullUpd = (await reservationsRepository.findById(id))!;
    const isConfirmedUpd = fullUpd.status === 'CONFIRMED';
    await reservationsRepository.addDocument(id, isConfirmedUpd ? 'CONFIRMACION' : 'TENTATIVA', { final: isConfirmedUpd, snapshot: await buildDocSnapshot(branchId, fullUpd) });
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: id, reference: `Reserva ${code}`,
      detail: `Reserva modificada · ${dto.contacto.nombre ?? 'Cliente'} · ${STATE_LABEL[st]}`,
      meta: { reservationId: id, code, paymentStatus: st },
    });
    if (isConfirmedUpd && existing.status !== 'CONFIRMED' && cfg.notificaciones.confirmacion) notifyConfirmed(branchId, scope.userId, fullUpd);
    return this.getById(scope, id);
  },

  /**
   * Cancelación sin dinero (ruta heredada, usada por el conflicto de alquiler de R1-B3). R2-A: pasa por
   * la gestión unificada como «cancelación del hospedaje» para registrar el tipo y recalcular el total.
   * Con dinero recibido se exige el modal de gestión (retención / devolución).
   */
  async cancel(scope: RequestScope, id: string, dto: { rooms?: string[]; motivo?: string | null }) {
    const existing = await this.getEntity(scope, id);
    if (existing.status !== 'PENDING' && existing.status !== 'CONFIRMED') throw new ConflictError('La reserva ya no está activa.');
    if (Number(existing.paid ?? 0) > EPS) throw new ConflictError(MONEY_LOCKED);
    if ((await paymentReconciliationRepository.countPorVerificar(id)) > 0) throw new ConflictError(PENDING_VERIFY_LOCKED);
    const cfg = await reservationsConfigService.getForBranch(existing.branchId);
    const motivo = (dto.motivo ?? '').trim();
    if ((cfg.cancelacion.requiereMotivo || cfg.tentativas.requiereMotivoAlQuitar) && !motivo) throw new ValidationError('Indica el motivo de la cancelación.');
    await reservationSettlementService.settle(scope, id, {
      tipo: 'CANCELACION_HOSPEDAJE', rooms: dto.rooms, motivo: motivo.length >= 3 ? motivo : 'Sin motivo indicado', retener: 0, devolver: 0,
    });
    return this.getById(scope, id);
  },

  /**
   * R1-B2 · Asignación posterior del número de habitación a una unidad (o quitarlo). Valida tipo,
   * requisitos obligatorios, disponibilidad en la ventana y el cupo de otras reservas sin número.
   */
  async assignRoom(scope: RequestScope, id: string, unitId: string, dto: AssignRoomDto) {
    const existing = await this.getEntity(scope, id);
    if (existing.status !== 'PENDING' && existing.status !== 'CONFIRMED') throw new ConflictError('La reserva ya no está activa.');
    const unit = existing.rooms.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundError('Habitación de la reserva no encontrada');
    if (unit.unitStatus !== 'RESERVADA' && unit.unitStatus !== 'ASIGNADA') throw new ConflictError('Esa habitación de la reserva ya ingresó, finalizó o fue cancelada.');
    if ((unit.roomId ?? null) === dto.roomId) return this.getById(scope, id);
    const from = existing.expectedCheckInAt;
    const to = existing.expectedCheckOutAt ?? new Date(from.getTime() + (existing.durationMinutes || 1440) * 60000);
    let roomNumber: string | null = null;
    if (dto.roomId) {
      if (existing.rooms.some((u) => u.id !== unitId && u.roomId === dto.roomId && u.unitStatus !== 'CANCELADA')) {
        throw new ValidationError('Esa habitación ya está asignada a otra unidad de esta reserva.');
      }
      const requisitos = unit.attributes.filter((a) => a.kind === 'REQUISITO').map((a) => a.attributeName);
      roomNumber = (await availabilityService.assertUnitAssignable(scope, { id: unit.id, reservationId: id, roomTypeId: unit.roomTypeId, requisitos, from, to }, dto.roomId)).number;
    }
    await reservationsRepository.assignUnit(id, unitId, dto.roomId, roomNumber);
    void recordActivity(scope, {
      activity: 'RESERVATION_UPDATE', area: 'RESERVAS', entityId: id, reference: `Reserva ${existing.code ?? id.slice(0, 6)}`,
      detail: dto.roomId
        ? `Habitación asignada: ${unit.roomTypeName ?? 'unidad'} → Hab. ${roomNumber}${unit.roomNumber ? ` (antes Hab. ${unit.roomNumber})` : ''}`
        : `Número de habitación retirado (Hab. ${unit.roomNumber ?? '—'}); queda por asignar`,
      meta: { reservationId: id, unitId, roomId: dto.roomId, previousRoomId: unit.roomId },
    });
    return this.getById(scope, id);
  },

  async addPayment(scope: RequestScope, id: string, dto: AddPaymentDto) {
    const branchId = requireActiveBranch(scope);
    const existing = await this.getEntity(scope, id);
    if (existing.status !== 'PENDING' && existing.status !== 'CONFIRMED') throw new ConflictError('Solo se registran pagos en reservas pendientes o confirmadas.');
    const total = Number(existing.total ?? 0);
    if (total <= 0) throw new ValidationError('La reserva no tiene precio: indícalo (Modificar) antes de registrar un pago.');
    // R1-B4 · los pagos por verificar no cuentan como pagado, pero sí ocupan saldo (evita sobrepagos).
    const pend = await paymentReconciliationRepository.porVerificarSum(id);
    const balance = r2(total - Number(existing.paid ?? 0) - pend);
    if (dto.importe > balance + EPS) {
      throw new ConflictError(`El pago (S/ ${dto.importe.toFixed(2)}) excede el saldo pendiente (S/ ${balance.toFixed(2)}${pend > EPS ? `, descontando S/ ${pend.toFixed(2)} por verificar` : ''}). No se permiten sobrepagos.`);
    }
    const cfg = await reservationsConfigService.getForBranch(branchId);
    const porVerificar = resolvePorVerificar(scope, cfg, dto.medio, dto.porVerificar);
    await registerPayment(scope, branchId, { id, code: existing.code, contactName: existing.contactName, guestName: existing.guestName }, dto, porVerificar);
    await this.syncMoneyState(scope, id);
    return this.getById(scope, id);
  },

  async changeStatus(scope: RequestScope, id: string, dto: ChangeStatusDto) {
    const branchId = requireActiveBranch(scope);
    const before = await this.getEntity(scope, id);
    const cfg = await reservationsConfigService.getForBranch(branchId);
    if (before.status !== 'PENDING' && before.status !== 'CONFIRMED') throw new ConflictError('La reserva ya no está activa.');
    if (dto.estado === 'CONFIRMADA') {
      const info = advanceInfo(Number(before.total ?? 0), Number(before.paid ?? 0), cfg);
      const st = paymentStateOf(Number(before.total ?? 0), Number(before.paid ?? 0), cfg.adelantos.minimoPct);
      if (st === 'SIN_PAGO' || st === 'ABONO_INSUFICIENTE') {
        throw new ConflictError(`Para confirmar se requiere el adelanto mínimo del ${info.minimoPct}% (S/ ${info.minimo.toFixed(2)}). Faltan S/ ${info.faltaMinimo.toFixed(2)}.`);
      }
    } else if (Number(before.paid ?? 0) > EPS) {
      throw new ConflictError(MONEY_LOCKED);
    } else if ((await paymentReconciliationRepository.countPorVerificar(id)) > 0) {
      throw new ConflictError(PENDING_VERIFY_LOCKED);
    } else if ((cfg.cancelacion.requiereMotivo || cfg.tentativas.requiereMotivoAlQuitar) && !(dto.motivo ?? '').trim()) {
      throw new ValidationError('Indica el motivo.');
    }
    if (dto.estado !== 'CONFIRMADA') {
      // R2-A · sin dinero: misma gestión unificada (registra el tipo, libera y recalcula).
      const tipo = dto.estado === 'NO_SHOW' ? 'NO_SHOW' : dto.estado === 'VENCIDA' ? 'TENTATIVA_VENCIDA' : 'CANCELACION_CLIENTE';
      const motivo = (dto.motivo ?? '').trim();
      await reservationSettlementService.settle(scope, id, { tipo, motivo: motivo.length >= 3 ? motivo : 'Sin motivo indicado', retener: 0, devolver: 0 });
      return this.getById(scope, id);
    }
    const status = STATUS_FROM_ESTADO[dto.estado];
    const data: Prisma.ReservationUncheckedUpdateInput = { status };
    if (dto.estado !== 'CONFIRMADA' && dto.motivo) data.notes = dto.motivo;
    await reservationsRepository.patchHeader(id, data);
    if (dto.estado === 'CONFIRMADA') {
      const full = (await reservationsRepository.findById(id))!;
      await reservationsRepository.addDocument(id, 'CONFIRMACION', { final: true, snapshot: await buildDocSnapshot(branchId, full) });
    }
    const r = (await reservationsRepository.findById(id))!;
    void recordActivity(scope, {
      activity: dto.estado === 'CONFIRMADA' ? 'RESERVATION_UPDATE' : 'RESERVATION_CANCEL', area: 'RESERVAS', entityId: id,
      reference: `Reserva ${r.code ?? id.slice(0, 6)}`,
      detail: `Reserva → ${dto.estado}${dto.motivo ? ` · ${dto.motivo}` : ''}`,
      meta: { reservationId: id, estado: dto.estado },
    });
    if (dto.estado === 'CONFIRMADA' && before.status !== 'CONFIRMED' && cfg.notificaciones.confirmacion) notifyConfirmed(branchId, scope.userId, r);
    return this.getById(scope, id);
  },

  /**
   * ETAPA 5 · registra en la bitácora que se compartió un documento por WhatsApp/correo (enlace
   * click-to-send). Es honesto: registra la INTENCIÓN de envío (enlace abierto), no una entrega
   * confirmada por un proveedor. El envío físico lo completa el usuario desde su app.
   */
  async share(scope: RequestScope, id: string, dto: ShareReservationDto) {
    const r = await this.getEntity(scope, id);
    const canalLabel = dto.canal === 'CORREO' ? 'correo' : 'WhatsApp';
    void recordActivity(scope, {
      activity: 'RESERVATION_SHARE', area: 'RESERVAS', entityId: id, reference: `Reserva ${r.code ?? id.slice(0, 6)}`,
      detail: `Documento ${dto.docTipo} compartido por ${canalLabel} a ${dto.to} (enlace abierto)`,
      meta: { reservationId: id, canal: dto.canal, to: dto.to, docTipo: dto.docTipo },
    });
    return { ok: true };
  },

  async remove(scope: RequestScope, id: string) {
    const r = await this.getEntity(scope, id);
    // Borrar una reserva con pagos eliminaría el rastro del dinero recibido: no se permite.
    if ((await reservationsRepository.countPayments(id)) > 0) throw new ConflictError('La reserva tiene pagos registrados y no se puede eliminar. Gestiona el dinero recibido.');
    if ((await reservationSettlementRepository.countSettlements(id)) > 0) throw new ConflictError('La reserva tiene una cancelación o No show registrado y no se puede eliminar: se conserva su historial.');
    const out = await reservationsRepository.delete(id);
    void recordActivity(scope, {
      activity: 'RESERVATION_CANCEL', area: 'RESERVAS', entityId: id, reference: `Reserva ${r.code ?? id.slice(0, 6)}`,
      detail: 'Reserva eliminada', meta: { reservationId: id },
    });
    return out;
  },
};
