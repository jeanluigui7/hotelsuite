import type { RequestScope } from '../../shared/context';
import { ConflictError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import type { CreateReservationDto } from './reservations.schema';
import { reservationsConfigService, type ReservasConfigDto } from '../reservations-config/reservations-config.service';
import { HOLD_LABEL, holdRef, isProtected, loadCapRooms, loadHolds, prepSettings, shortfall, withBusy, type HoldKind, type UnitHold } from './reservation-holds';

const ACTIVE = ['PENDING', 'CONFIRMED'];
/** Estados de Room que significan "no lista para recibir huésped ahora" (requiere limpieza/inspección). */
const CLEANING_STATES = new Set(['LIMPIEZA_EN_ESPERA', 'LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO', 'LIMPIEZA_USO', 'CLEANING']);

export interface AvailabilityQuery {
  from: Date;
  to: Date;
  roomTypeId?: string;
  requisitos?: string[];
  prepMin?: number;
  vehicles?: number;
  excludeReservationId?: string;
  /** Unidad de reserva que se está asignando (no compite consigo misma). */
  excludeUnitId?: string;
}

interface RoomResult {
  id: string;
  number: string;
  floor: string | null;
  roomTypeId: string;
  roomTypeName: string | null;
  /** Atributos del tipo de la habitación (para filtrar por requisitos de cada unidad). */
  attributes: string[];
  available: boolean;
  reason?: string;
  conflictFrom?: string;
  conflictTo?: string;
  /** Hora límite de ingreso para una estadía de la misma duración antes del próximo conflicto. */
  latestCheckIn?: string;
  /** Si está en limpieza y el ingreso es inminente: hora estimada en que quedaría habilitada. */
  availableFrom?: string;
  /** Tentativas (sin abono) que coinciden con el horario: avisan pero no bloquean (Políticas de reservas). */
  tentativas?: string[];
  /** El conflicto es una reserva con abono insuficiente (protección flexible). */
  abonoInsuficiente?: boolean;
  /** Bloqueada porque es la última compatible para reservas sin número (códigos). */
  comprometidaPara?: string[];
}

interface TypeSummary {
  roomTypeId: string;
  roomTypeName: string | null;
  total: number;
  libres: number;
  /** Unidades confirmadas/con abono SIN número de este tipo que se cruzan con el horario. */
  porAsignar: number;
  porAsignarCodigos: string[];
  /** Unidades sin número que ya no tienen habitación compatible (sobreventa). */
  sinCupo: number;
}

const overlaps = (aFrom: number, aTo: number, bFrom: number, bTo: number): boolean => aFrom < bTo && aTo > bFrom;

/** Capacidad de cochera configurada por sucursal (Setting `ops.parkingCapacity`), o null = sin límite. */
async function parkingCapacity(branchId: string): Promise<number | null> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key: 'ops.parkingCapacity' } } }).catch(() => null);
  if (!s) return null;
  const n = parseInt(s.value, 10);
  return Number.isNaN(n) ? null : n;
}

const norm = (s: string): string => s.trim().toLowerCase();
const uniq = (xs: Array<string | null>): string[] => [...new Set(xs.filter((x): x is string => !!x))];

function conflictMessage(roomNumber: string, h: UnitHold, prepMin: number): string {
  const latest = new Date(h.from - prepMin * 60000).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  return `La Hab. ${roomNumber} está reservada: ${holdRef(h)} · reserva ${HOLD_LABEL[h.kind]}. La estadía no puede terminar después de las ${latest} (entrada de la reserva menos ${prepMin} min de margen de protección).`;
}

/**
 * R1-B3 · Alternativas para resolver un alquiler que choca con una reserva (modal obligatorio en el
 * check-in). Dependen del tipo de compromiso y de Políticas › Conflictos; nunca se ignora el abono.
 */
export type ConflictOption = 'OTRA_HABITACION' | 'REASIGNAR' | 'SIN_NUMERO' | 'CANCELAR' | 'GESTIONAR';
export const RESERVATION_HOLD_CONFLICT = 'RESERVATION_HOLD';

function conflictOptions(kind: HoldKind, scopeKind: 'ROOM' | 'CUPO', cfg: ReservasConfigDto): ConflictOption[] {
  const c = cfg.conflictos;
  const out: ConflictOption[] = ['OTRA_HABITACION'];
  if (kind === 'TENTATIVA') {
    if (scopeKind === 'ROOM' && c.tentativaReasignar) out.push('REASIGNAR');
    if (scopeKind === 'ROOM' && c.tentativaSinNumero) out.push('SIN_NUMERO');
    if (c.tentativaCancelar) out.push('CANCELAR');
  } else if (kind === 'ABONO_INSUFICIENTE') {
    if (scopeKind === 'ROOM' && c.abonoReasignar) out.push('REASIGNAR');
    out.push('GESTIONAR'); // cancelación y dinero recibido: desde el detalle de la reserva
  }
  return out;
}

/** Datos del conflicto para el modal del check-in (sin exponer el teléfono completo). */
async function conflictDetails(h: UnitHold, scopeKind: 'ROOM' | 'CUPO', prepMin: number, cfg: ReservasConfigDto) {
  const r = await prisma.reservation.findUnique({ where: { id: h.reservationId }, select: { contactPhone: true, phone: true, paid: true, total: true } });
  const phone = (r?.contactPhone || r?.phone || '').replace(/\D/g, '');
  return {
    type: RESERVATION_HOLD_CONFLICT,
    scope: scopeKind,
    kind: h.kind,
    kindLabel: HOLD_LABEL[h.kind],
    reservationId: h.reservationId,
    unitId: h.unitId,
    code: h.code,
    who: h.who,
    roomId: h.roomId,
    roomNumber: h.roomNumber,
    roomTypeId: h.roomTypeId,
    roomTypeName: h.roomTypeName,
    requisitos: h.requisitos,
    from: new Date(h.from).toISOString(),
    to: new Date(h.to).toISOString(),
    latestEnd: new Date(h.from - prepMin * 60000).toISOString(),
    prepMin,
    paid: Number(r?.paid ?? 0),
    total: Number(r?.total ?? 0),
    hasPhone: phone.length >= 8,
    phoneTail: phone.length >= 8 ? phone.slice(-3) : null,
    avisarWhatsapp: cfg.conflictos.avisarWhatsapp,
    options: conflictOptions(h.kind, scopeKind, cfg),
  };
}

export const availabilityService = {
  /**
   * Habitaciones candidatas (del tipo y con los requisitos de atributo) descontando: estancias
   * abiertas, unidades de reserva asignadas, bloqueos de mantenimiento, el tiempo de preparación
   * y el CUPO que necesitan las reservas confirmadas/con abono que aún no tienen número.
   */
  async check(scope: RequestScope, q: AvailabilityQuery) {
    const branchId = requireActiveBranch(scope);
    const ps = await prepSettings(branchId);
    const effPrepMin = Math.max(0, q.prepMin ?? 0, ps.prepMin);
    const prepMs = effPrepMin * 60000;
    const cleanBufMs = ps.cleaningBufferMin * 60000;
    const from = q.from.getTime();
    const to = q.to.getTime();
    const windowFrom = from - prepMs;
    const windowTo = to + prepMs;
    const durationMs = Math.max(60000, to - from);

    // Compromisos: se miran con holgura extra para que las unidades vecinas compitan bien por cupo.
    const holds = await loadHolds(branchId, windowFrom - prepMs, windowTo + prepMs, {
      excludeReservationId: q.excludeReservationId,
      excludeUnitIds: q.excludeUnitId ? [q.excludeUnitId] : [],
    });
    const capRooms = await loadCapRooms(branchId, holds, { tentativeBlocks: ps.tentativeBlocks, cleaningBufferMin: ps.cleaningBufferMin });
    const roomMeta = await prisma.room.findMany({
      where: { branchId, ...(q.roomTypeId ? { roomTypeId: q.roomTypeId } : {}) },
      select: { id: true, number: true, floor: true, roomTypeId: true, status: true, blocked: true, roomType: { select: { name: true } } },
      orderBy: { number: 'asc' },
    });
    const capById = new Map(capRooms.map((r) => [r.id, r]));

    // Filtro por requisitos (atributos del tipo).
    const requisitos = (q.requisitos ?? []).map(norm).filter(Boolean);
    const candidates = roomMeta.filter((r) => requisitos.every((req) => capById.get(r.id)?.attrs.has(req)));
    const candIds = candidates.map((r) => r.id);
    const [stays, cleaningTasks] = await Promise.all([
      prisma.stay.findMany({ where: { roomId: { in: candIds }, status: 'OPEN' }, select: { roomId: true, checkInAt: true, plannedCheckoutAt: true } }),
      prisma.housekeepingTask.findMany({ where: { roomId: { in: candIds }, status: { in: ['PENDING', 'IN_PROGRESS'] } }, select: { roomId: true } }),
    ]);
    const roomsInCleaning = new Set(cleaningTasks.map((t) => t.roomId));

    // Unidades sin número que protegen cupo, y la sobreventa ya existente (antes de esta consulta).
    const unassigned = holds.filter((h) => !h.roomId && isProtected(h.kind, ps.tentativeBlocks));
    const baseShort = shortfall(unassigned, capRooms, prepMs);

    const result: RoomResult[] = candidates.map((room) => {
      const cap = capById.get(room.id);
      const base: RoomResult = {
        id: room.id, number: room.number, floor: room.floor, roomTypeId: room.roomTypeId, roomTypeName: room.roomType?.name ?? null,
        attributes: cap ? [...cap.attrs] : [], available: true,
      };
      if (room.blocked || room.status === 'MAINTENANCE') return { ...base, available: false, reason: 'Habitación bloqueada por mantenimiento' };

      // Limpieza real: solo bloquea si el ingreso pedido es inminente (dentro del ciclo de limpieza).
      if (CLEANING_STATES.has(room.status) || roomsInCleaning.has(room.id)) {
        const readyAt = Date.now() + cleanBufMs;
        if (from <= readyAt) return { ...base, available: false, reason: 'En limpieza (se habilita al terminar)', availableFrom: new Date(readyAt).toISOString() };
      }

      for (const s of stays.filter((x) => x.roomId === room.id)) {
        if (overlaps(windowFrom, windowTo, s.checkInAt.getTime(), s.plannedCheckoutAt.getTime())) {
          return { ...base, available: false, reason: 'Ocupada (estancia en curso)', conflictFrom: s.checkInAt.toISOString(), conflictTo: s.plannedCheckoutAt.toISOString() };
        }
      }

      // Unidades de reserva asignadas a esta habitación.
      const tentativas: string[] = [];
      for (const h of holds.filter((x) => x.roomId === room.id)) {
        if (!overlaps(windowFrom, windowTo, h.from, h.to)) continue;
        if (!isProtected(h.kind, ps.tentativeBlocks)) {
          tentativas.push(h.code ?? 'Tentativa');
          continue;
        }
        const out: RoomResult = {
          ...base, available: false,
          reason: h.kind === 'ABONO_INSUFICIENTE' ? `Reservada con abono insuficiente (${h.code ?? 'otra reserva'})` : `Reservada (${h.code ?? 'otra reserva'})`,
          conflictFrom: new Date(h.from).toISOString(), conflictTo: new Date(h.to).toISOString(),
          ...(h.kind === 'ABONO_INSUFICIENTE' ? { abonoInsuficiente: true } : {}),
        };
        if (h.from > from) {
          const latest = h.from - prepMs - durationMs;
          if (latest > Date.now()) out.latestCheckIn = new Date(latest).toISOString();
        }
        return out;
      }

      // Cupo por tipo: ¿tomar esta habitación deja sin habitación a una reserva sin número?
      if (unassigned.length) {
        const after = shortfall(unassigned, withBusy(capRooms, room.id, from, to), prepMs);
        const newly = [...after].filter((id) => !baseShort.has(id));
        if (newly.length) {
          const victims = unassigned.filter((u) => newly.includes(u.unitId));
          const codes = uniq(victims.map((v) => v.code));
          return {
            ...base, available: false,
            reason: `Comprometida para reserva(s) sin número: ${codes.join(', ')}`,
            comprometidaPara: codes,
            conflictFrom: new Date(Math.min(...victims.map((v) => v.from))).toISOString(),
            conflictTo: new Date(Math.max(...victims.map((v) => v.to))).toISOString(),
          };
        }
      }
      return tentativas.length ? { ...base, tentativas } : base;
    });

    // Resumen por tipo (cupo comprometido por reservas sin número que se cruzan con el horario).
    const types = new Map<string, TypeSummary>();
    for (const r of result) {
      const t = types.get(r.roomTypeId) ?? { roomTypeId: r.roomTypeId, roomTypeName: r.roomTypeName, total: 0, libres: 0, porAsignar: 0, porAsignarCodigos: [], sinCupo: 0 };
      t.total += 1;
      if (r.available) t.libres += 1;
      types.set(r.roomTypeId, t);
    }
    for (const u of unassigned) {
      if (!u.roomTypeId || !overlaps(windowFrom, windowTo, u.from, u.to)) continue;
      const t = types.get(u.roomTypeId);
      if (!t) continue;
      t.porAsignar += 1;
      if (u.code && !t.porAsignarCodigos.includes(u.code)) t.porAsignarCodigos.push(u.code);
      if (baseShort.has(u.unitId)) t.sinCupo += 1;
    }

    const cap = await parkingCapacity(branchId);
    let used = 0;
    if ((q.vehicles ?? 0) > 0 || cap !== null) {
      const parkRes = await prisma.reservation.findMany({
        where: { branchId, parkingRequired: true, status: { in: ACTIVE }, ...(q.excludeReservationId ? { id: { not: q.excludeReservationId } } : {}) },
        select: { expectedCheckInAt: true, expectedCheckOutAt: true, durationMinutes: true, parkingVehicles: true },
      });
      for (const r of parkRes) {
        const f = r.expectedCheckInAt.getTime();
        const t = (r.expectedCheckOutAt ?? new Date(f + (r.durationMinutes || 1440) * 60000)).getTime();
        if (overlaps(windowFrom, windowTo, f, t)) used += r.parkingVehicles;
      }
    }
    const requested = q.vehicles ?? 0;
    const available = cap === null ? null : Math.max(0, cap - used);
    const parkingOk = cap === null ? true : requested <= (available ?? 0);

    return {
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      prepMin: effPrepMin,
      cleaningBufferMin: ps.cleaningBufferMin,
      rooms: result,
      availableCount: result.filter((r) => r.available).length,
      types: [...types.values()],
      parking: { capacity: cap, used, requested, available, ok: parkingOk },
      checkedAt: new Date().toISOString(),
    };
  },

  /**
   * Valida (server-side) que la reserva quepa: cada habitación ASIGNADA libre y con sus requisitos,
   * y —si la reserva protege inventario (confirmada / con abono)— que sus unidades SIN número
   * tengan cupo sin dejar sin habitación a otras reservas protegidas.
   */
  async assertReservationFits(scope: RequestScope, dto: CreateReservationDto, finalKind: HoldKind, excludeReservationId?: string): Promise<void> {
    const branchId = requireActiveBranch(scope);
    const ps = await prepSettings(branchId);
    const prepMs = ps.prepMin * 60000;
    const from = dto.entradaAt.getTime();
    const to = dto.salidaAt.getTime();

    const holds = await loadHolds(branchId, from - 2 * prepMs, to + 2 * prepMs, { excludeReservationId });
    const baseRooms = await loadCapRooms(branchId, holds, { tentativeBlocks: ps.tentativeBlocks, cleaningBufferMin: ps.cleaningBufferMin });
    const capById = new Map(baseRooms.map((r) => [r.id, r]));
    const typeNames = new Map((await prisma.roomType.findMany({ where: { branchId }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));

    // 1) Requisitos obligatorios: la habitación asignada debe cumplirlos; sin número, su tipo debe tenerlos.
    for (const h of dto.habitaciones) {
      const reqs = (h.requisitos ?? []).map(norm).filter(Boolean);
      if (!reqs.length) continue;
      if (h.roomId) {
        const room = capById.get(h.roomId);
        const miss = room ? reqs.filter((x) => !room.attrs.has(x)) : [];
        if (room && miss.length) throw new ValidationError(`La Hab. ${room.number} no cumple el requisito obligatorio: ${miss.join(', ')}.`);
      } else {
        const sameType = baseRooms.filter((r) => r.roomTypeId === h.roomTypeId);
        if (sameType.length && !sameType.some((r) => reqs.every((x) => r.attrs.has(x)))) {
          throw new ValidationError(`Ninguna habitación del tipo ${typeNames.get(h.roomTypeId) ?? 'elegido'} cumple los requisitos obligatorios (${reqs.join(', ')}).`);
        }
      }
    }

    // 2) Habitaciones asignadas libres (estancias, otras reservas, mantenimiento, cupo comprometido).
    const assigned = dto.habitaciones.filter((h) => !!h.roomId);
    if (assigned.length) {
      const res = await this.check(scope, { from: dto.entradaAt, to: dto.salidaAt, excludeReservationId });
      const byId = new Map(res.rooms.map((r) => [r.id, r]));
      for (const h of assigned) {
        const r = byId.get(h.roomId!);
        if (r && !r.available) throw new ConflictError(`La habitación ${r.number} no está disponible en ese horario: ${r.reason}`);
      }
    }

    // 3) Cupo conjunto: unidades sin número de esta reserva + las protegidas existentes.
    if (!isProtected(finalKind, ps.tentativeBlocks)) return;
    let capRooms = baseRooms;
    for (const h of assigned) capRooms = withBusy(capRooms, h.roomId!, from, to);
    const existing = holds.filter((h) => !h.roomId && isProtected(h.kind, ps.tentativeBlocks));
    const before = shortfall(existing, baseRooms, prepMs);
    const mine: UnitHold[] = dto.habitaciones
      .map((h, i) => ({ h, i }))
      .filter(({ h }) => !h.roomId)
      .map(({ h, i }) => ({
        unitId: `new-${i}`, reservationId: excludeReservationId ?? 'new', code: null, who: null, guestId: null, kind: finalKind,
        roomId: null, roomNumber: null, roomTypeId: h.roomTypeId, roomTypeName: typeNames.get(h.roomTypeId) ?? null,
        requisitos: (h.requisitos ?? []).map(norm).filter(Boolean), from, to,
      }));
    if (!mine.length && !assigned.length) return;
    const after = shortfall([...existing, ...mine], capRooms, prepMs);
    const mineShort = mine.filter((u) => after.has(u.unitId));
    if (mineShort.length) {
      const byType = new Map<string, number>();
      for (const u of mineShort) byType.set(u.roomTypeName ?? 'habitación', (byType.get(u.roomTypeName ?? 'habitación') ?? 0) + 1);
      const detail = [...byType.entries()].map(([n, c]) => `${c} × ${n}`).join(', ');
      throw new ConflictError(`No hay cupo para las habitaciones por asignar (${detail}) en ese horario: las compatibles ya están ocupadas o comprometidas con otras reservas. Cambia el horario, el tipo o asigna otra habitación.`);
    }
    const victims = existing.filter((u) => after.has(u.unitId) && !before.has(u.unitId));
    if (victims.length) {
      throw new ConflictError(`Esta reserva dejaría sin habitación a ${victims.map(holdRef).join('; ')}. Elige otra habitación o asigna primero número a esa reserva.`);
    }
  },

  /**
   * R1-B2 · Alquiler directo (check-in): la estadía completa [ahora, salida + preparación] no puede
   * invadir una reserva asignada a la habitación ni dejar sin cupo a reservas sin número.
   * Las tentativas no bloquean (Políticas); su gestión con aviso llega en R1-B3.
   */
  async assertWalkInFits(
    branchId: string,
    p: { roomId: string; roomNumber: string; from: Date; to: Date; guestId: string | null; reservationId?: string | null },
  ): Promise<void> {
    const ps = await prepSettings(branchId);
    const prepMs = ps.prepMin * 60000;
    const from = p.from.getTime();
    const to = p.to.getTime();
    const allHolds = await loadHolds(branchId, from - 2 * prepMs, to + 2 * prepMs);
    // La reserva que se cumple no compite consigo misma: se descarta SOLO la unidad que ocupa esta habitación.
    let consumed: string | null = null;
    if (p.reservationId) {
      const own = allHolds.filter((h) => h.reservationId === p.reservationId);
      const room = await prisma.room.findUnique({ where: { id: p.roomId }, select: { roomTypeId: true } });
      consumed = (own.find((h) => h.roomId === p.roomId) ?? own.find((h) => !h.roomId && h.roomTypeId === room?.roomTypeId) ?? own.find((h) => !h.roomId))?.unitId ?? null;
    }
    const holds = allHolds.filter((h) => h.unitId !== consumed);

    const cfg = await reservationsConfigService.getForBranch(branchId);
    // 1) Reservas asignadas a ESTA habitación cuya ventana se cruza con la estadía (+ preparación).
    //    Confirmada = bloqueo firme; abono insuficiente = protección flexible (modal para resolverla).
    //    La tentativa no bloquea la disponibilidad, pero si se alquila SU habitación hay que resolverla
    //    (reasignar / dejar sin número / cancelar) antes de ocupar: se evalúa al final (R1-B3).
    let tentative: UnitHold | null = null;
    for (const h of holds) {
      if (h.roomId !== p.roomId) continue;
      if (p.reservationId && h.reservationId === p.reservationId) continue;
      // Phase 2: no exemption by guest. A walk-in ("Registrar") with the reservation holder's
      // document must NOT silently consume the hold: only the reservation path (reservationId,
      // i.e. "Confirmar llegada") skips its own unit.
      if (!overlaps(from, to + prepMs, h.from, h.to)) continue;
      if (!isProtected(h.kind, ps.tentativeBlocks)) { tentative ??= h; continue; }
      const msg = conflictMessage(p.roomNumber, h, ps.prepMin);
      const details = await conflictDetails(h, 'ROOM', ps.prepMin, cfg);
      throw new ConflictError(
        h.kind === 'ABONO_INSUFICIENTE'
          ? `${msg} Para usarla, primero resuelve esa reserva: reasignarla a otra habitación o gestionar su cancelación y el dinero recibido.`
          : h.kind === 'TENTATIVA'
            ? `${msg} Resuelve la tentativa (reasignarla, dejarla sin número o cancelarla) o elige otra habitación.`
            : `${msg} Elige otra habitación o una estadía más corta.`,
        details,
      );
    }

    // 2) Cupo: ¿esta estadía deja sin habitación a una reserva confirmada/con abono sin número?
    const unassigned = holds.filter((h) => !h.roomId && isProtected(h.kind, ps.tentativeBlocks));
    if (unassigned.length) await this.assertCupo(branchId, p, holds, unassigned, ps, cfg);

    // 3) Tentativa asignada a esta habitación: modal obligatorio (no bloquea cupo, pero no se ignora).
    if (tentative) {
      throw new ConflictError(
        `La Hab. ${p.roomNumber} tiene una reserva tentativa (sin abono): ${holdRef(tentative)}. Para alquilarla, primero reasígnala, déjala sin número o cancélala; o elige otra habitación.`,
        await conflictDetails(tentative, 'ROOM', ps.prepMin, cfg),
      );
    }
  },

  /** Cupo: ¿la estadía deja sin habitación a una reserva confirmada/con abono que aún no tiene número? */
  async assertCupo(
    branchId: string,
    p: { roomId: string; roomNumber: string; from: Date; to: Date },
    holds: UnitHold[],
    unassigned: UnitHold[],
    ps: { prepMin: number; cleaningBufferMin: number; tentativeBlocks: boolean },
    cfg: ReservasConfigDto,
  ): Promise<void> {
    const prepMs = ps.prepMin * 60000;
    const from = p.from.getTime();
    const to = p.to.getTime();
    const capRooms = await loadCapRooms(branchId, holds, { tentativeBlocks: ps.tentativeBlocks, cleaningBufferMin: ps.cleaningBufferMin });
    const before = shortfall(unassigned, capRooms, prepMs);
    const after = shortfall(unassigned, withBusy(capRooms, p.roomId, from, to), prepMs);
    const victims = unassigned.filter((u) => after.has(u.unitId) && !before.has(u.unitId));
    if (!victims.length) return;
    const abono = victims.every((v) => v.kind === 'ABONO_INSUFICIENTE');
    const lead = abono ? victims[0] : victims.find((v) => v.kind !== 'ABONO_INSUFICIENTE') ?? victims[0];
    throw new ConflictError(
      `La Hab. ${p.roomNumber} es la última compatible para ${victims.map(holdRef).join('; ')}. ` +
        (abono
          ? 'Esa reserva tiene abono insuficiente: resuélvela primero (reasignarla o gestionar su cancelación y el dinero recibido) desde Reservas, o elige otra habitación.'
          : 'Elige otra habitación, una estadía que termine antes, o asigna número a esa reserva.'),
      await conflictDetails(lead, 'CUPO', ps.prepMin, cfg),
    );
  },

  /** Comprueba una habitación concreta para una unidad existente (asignación posterior). */
  async assertUnitAssignable(scope: RequestScope, unit: { id: string; reservationId: string; roomTypeId: string | null; requisitos: string[]; from: Date; to: Date }, roomId: string): Promise<{ number: string }> {
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findUnique({ where: { id: roomId }, select: { id: true, number: true, branchId: true, roomTypeId: true } });
    if (!room || room.branchId !== branchId) throw new ValidationError('Habitación no encontrada en la sucursal.');
    if (unit.roomTypeId && room.roomTypeId !== unit.roomTypeId) throw new ValidationError(`La Hab. ${room.number} no es del tipo reservado.`);
    const res = await this.check(scope, { from: unit.from, to: unit.to, excludeUnitId: unit.id });
    const r = res.rooms.find((x) => x.id === roomId);
    if (!r) throw new ValidationError('Habitación no encontrada.');
    const reqs = unit.requisitos.map(norm);
    const miss = reqs.filter((x) => !r.attributes.includes(x));
    if (miss.length) throw new ValidationError(`La Hab. ${room.number} no cumple el requisito obligatorio: ${miss.join(', ')}.`);
    if (!r.available) throw new ConflictError(`La Hab. ${room.number} no está disponible en ese horario: ${r.reason}`);
    return { number: room.number };
  },
};
