import { prisma } from '../../config/prisma';
import { reservationsConfigService } from '../reservations-config/reservations-config.service';

/**
 * R1-B2 · Compromisos de reservas sobre el inventario de habitaciones.
 *
 * Cada unidad activa de una reserva (ReservationRoom RESERVADA/ASIGNADA) es un "hold":
 * - con número asignado ocupa esa habitación en su ventana;
 * - sin número ocupa CUPO de su tipo (y de sus requisitos obligatorios): alguna habitación
 *   compatible debe quedar libre para ella.
 * Clases (Políticas de reservas):
 * - CONFIRMADA: abono ≥ mínimo → protección firme.
 * - ABONO_INSUFICIENTE: abonó algo pero menos del mínimo → protección flexible (no se libera sin
 *   resolver la reserva: mantener, reasignar o gestionar su cancelación y el dinero).
 * - TENTATIVA: sin abono → solo aviso, salvo que Políticas diga que bloquea disponibilidad.
 */
export type HoldKind = 'CONFIRMADA' | 'ABONO_INSUFICIENTE' | 'TENTATIVA';

export interface UnitHold {
  unitId: string;
  reservationId: string;
  code: string | null;
  who: string | null;
  guestId: string | null;
  kind: HoldKind;
  roomId: string | null;
  roomNumber: string | null;
  roomTypeId: string | null;
  roomTypeName: string | null;
  /** Atributos obligatorios (en minúsculas). */
  requisitos: string[];
  from: number;
  to: number;
}

export interface CapRoom {
  id: string;
  number: string;
  roomTypeId: string;
  attrs: Set<string>;
  /** Intervalos [desde, hasta) en que la habitación no puede tomar otra ocupación. */
  busy: Array<[number, number]>;
}

const ACTIVE = ['PENDING', 'CONFIRMED'];
const OPEN_UNIT = ['RESERVADA', 'ASIGNADA'];
const CLEANING_STATES = new Set(['LIMPIEZA_EN_ESPERA', 'LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO', 'LIMPIEZA_USO', 'CLEANING']);
const FOREVER = 8.64e15;

export function holdKindOf(status: string, paymentStatus: string): HoldKind {
  if (status === 'CONFIRMED') return 'CONFIRMADA';
  if (paymentStatus === 'SIN_PAGO') return 'TENTATIVA';
  return 'ABONO_INSUFICIENTE';
}

export const HOLD_LABEL: Record<HoldKind, string> = {
  CONFIRMADA: 'confirmada',
  ABONO_INSUFICIENTE: 'con abono insuficiente',
  TENTATIVA: 'tentativa',
};

/** ¿La clase de reserva protege inventario? Tentativas solo si Políticas lo indica. */
export const isProtected = (k: HoldKind, tentativeBlocks: boolean): boolean => k !== 'TENTATIVA' || tentativeBlocks;

const norm = (s: string): string => s.trim().toLowerCase();
const overlaps = (aFrom: number, aTo: number, bFrom: number, bTo: number): boolean => aFrom < bTo && aTo > bFrom;

async function settingInt(branchId: string, key: string, def: number): Promise<number> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } }).catch(() => null);
  const n = s ? parseInt(s.value, 10) : NaN;
  return Number.isNaN(n) ? def : Math.max(0, n);
}

/**
 * Parámetros de holgura de la sucursal. El tiempo de preparación efectivo entre una ocupación y
 * la siguiente es el MAYOR de: Políticas (preparación + margen entre reservas), el ciclo de
 * limpieza (`ops.cleaningBufferMin`) y el margen de bloqueo de reservas (`ops.reservaMarginMin`).
 */
export async function prepSettings(branchId: string): Promise<{ prepMin: number; cleaningBufferMin: number; tentativeBlocks: boolean }> {
  const [cfg, cleaningBufferMin, marginMin] = await Promise.all([
    reservationsConfigService.getForBranch(branchId),
    settingInt(branchId, 'ops.cleaningBufferMin', 30),
    settingInt(branchId, 'ops.reservaMarginMin', 60),
  ]);
  const policyMin = (cfg.horarios.preparacionMin ?? 0) + (cfg.horarios.margenMin ?? 0);
  return { prepMin: Math.max(policyMin, cleaningBufferMin, marginMin), cleaningBufferMin, tentativeBlocks: cfg.tentativas.bloqueaDisponibilidad };
}

/** Unidades de reserva activas cuya ventana se cruza con [from, to). */
export async function loadHolds(
  branchId: string,
  from: number,
  to: number,
  opts: { excludeReservationId?: string; excludeUnitIds?: string[] } = {},
): Promise<UnitHold[]> {
  const rows = await prisma.reservationRoom.findMany({
    where: {
      unitStatus: { in: OPEN_UNIT },
      ...(opts.excludeUnitIds?.length ? { id: { notIn: opts.excludeUnitIds } } : {}),
      reservation: {
        branchId,
        status: { in: ACTIVE },
        expectedCheckInAt: { lt: new Date(to) },
        ...(opts.excludeReservationId ? { id: { not: opts.excludeReservationId } } : {}),
      },
    },
    select: {
      id: true,
      roomId: true,
      roomNumber: true,
      roomTypeId: true,
      roomTypeName: true,
      attributes: { where: { kind: 'REQUISITO' }, select: { attributeName: true } },
      reservation: {
        select: {
          id: true, code: true, status: true, paymentStatus: true, guestId: true, guestName: true, contactName: true,
          expectedCheckInAt: true, expectedCheckOutAt: true, durationMinutes: true,
        },
      },
    },
  });
  const out: UnitHold[] = [];
  for (const u of rows) {
    const r = u.reservation;
    const f = r.expectedCheckInAt.getTime();
    const t = (r.expectedCheckOutAt ?? new Date(f + (r.durationMinutes || 1440) * 60000)).getTime();
    if (!overlaps(from, to, f, t)) continue;
    out.push({
      unitId: u.id,
      reservationId: r.id,
      code: r.code,
      who: r.contactName ?? r.guestName ?? null,
      guestId: r.guestId,
      kind: holdKindOf(r.status, r.paymentStatus),
      roomId: u.roomId,
      roomNumber: u.roomNumber,
      roomTypeId: u.roomTypeId,
      roomTypeName: u.roomTypeName,
      requisitos: u.attributes.map((a) => norm(a.attributeName)),
      from: f,
      to: t,
    });
  }
  return out;
}

/**
 * Habitaciones de la sucursal como recursos con sus intervalos ocupados: estancias abiertas,
 * bloqueo/mantenimiento, limpieza inminente y unidades ASIGNADAS que protegen inventario.
 */
export async function loadCapRooms(
  branchId: string,
  holds: UnitHold[],
  opts: { tentativeBlocks: boolean; cleaningBufferMin: number; roomTypeId?: string },
): Promise<CapRoom[]> {
  const rooms = await prisma.room.findMany({
    where: { branchId, ...(opts.roomTypeId ? { roomTypeId: opts.roomTypeId } : {}) },
    select: { id: true, number: true, roomTypeId: true, status: true, blocked: true },
    orderBy: { number: 'asc' },
  });
  if (!rooms.length) return [];
  const ids = rooms.map((r) => r.id);
  const typeIds = [...new Set(rooms.map((r) => r.roomTypeId))];
  const [attrs, stays, tasks] = await Promise.all([
    prisma.roomTypeAttribute.findMany({ where: { roomTypeId: { in: typeIds } }, select: { roomTypeId: true, attribute: { select: { name: true } } } }),
    prisma.stay.findMany({ where: { roomId: { in: ids }, status: 'OPEN' }, select: { roomId: true, checkInAt: true, plannedCheckoutAt: true } }),
    prisma.housekeepingTask.findMany({ where: { roomId: { in: ids }, status: { in: ['PENDING', 'IN_PROGRESS'] } }, select: { roomId: true } }),
  ]);
  const attrsByType = new Map<string, Set<string>>();
  for (const a of attrs) {
    const set = attrsByType.get(a.roomTypeId) ?? new Set<string>();
    set.add(norm(a.attribute.name));
    attrsByType.set(a.roomTypeId, set);
  }
  const cleaning = new Set(tasks.map((t) => t.roomId));
  const now = Date.now();
  return rooms.map((room) => {
    const busy: Array<[number, number]> = [];
    if (room.blocked || room.status === 'MAINTENANCE') busy.push([-FOREVER, FOREVER]);
    if (CLEANING_STATES.has(room.status) || cleaning.has(room.id)) busy.push([now, now + opts.cleaningBufferMin * 60000]);
    for (const s of stays) if (s.roomId === room.id) busy.push([s.checkInAt.getTime(), s.plannedCheckoutAt.getTime()]);
    for (const h of holds) if (h.roomId === room.id && isProtected(h.kind, opts.tentativeBlocks)) busy.push([h.from, h.to]);
    return { id: room.id, number: room.number, roomTypeId: room.roomTypeId, attrs: attrsByType.get(room.roomTypeId) ?? new Set<string>(), busy };
  });
}

/** ¿La habitación cumple tipo y requisitos de la unidad y está libre en su ventana (+ preparación)? */
export function unitFits(u: Pick<UnitHold, 'roomTypeId' | 'requisitos' | 'from' | 'to'>, r: CapRoom, prepMs: number): boolean {
  if (u.roomTypeId && r.roomTypeId !== u.roomTypeId) return false;
  if (!u.requisitos.every((q) => r.attrs.has(q))) return false;
  const f = u.from - prepMs;
  const t = u.to + prepMs;
  return !r.busy.some(([a, b]) => overlaps(f, t, a, b));
}

/**
 * Unidades SIN número que no podrían recibir habitación (cupo insuficiente). En cada instante en
 * que empieza una unidad se arma el emparejamiento máximo unidades↔habitaciones compatibles
 * (dos unidades compiten si sus ventanas, con la preparación entre ambas, se cruzan).
 */
export function shortfall(units: UnitHold[], rooms: CapRoom[], prepMs: number): Set<string> {
  const short = new Set<string>();
  if (!units.length) return short;
  const elig = new Map<string, string[]>(units.map((u) => [u.unitId, rooms.filter((r) => unitFits(u, r, prepMs)).map((r) => r.id)]));
  for (const pivot of units) {
    const t = pivot.from;
    const active = units.filter((u) => u.from <= t && u.to + prepMs > t);
    const owner = new Map<string, string>(); // roomId → unitId
    const tryAssign = (unitId: string, seen: Set<string>): boolean => {
      for (const roomId of elig.get(unitId) ?? []) {
        if (seen.has(roomId)) continue;
        seen.add(roomId);
        const cur = owner.get(roomId);
        if (!cur || tryAssign(cur, seen)) {
          owner.set(roomId, unitId);
          return true;
        }
      }
      return false;
    };
    for (const u of active) if (!tryAssign(u.unitId, new Set())) short.add(u.unitId);
  }
  return short;
}

/** Copia de las habitaciones con un intervalo ocupado adicional en `roomId`. */
export function withBusy(rooms: CapRoom[], roomId: string, from: number, to: number): CapRoom[] {
  return rooms.map((r) => (r.id === roomId ? { ...r, busy: [...r.busy, [from, to] as [number, number]] } : r));
}

/** Etiqueta legible de una unidad comprometida: «R-0012 (Doble, entrada 22/12 14:00)». */
export function holdRef(h: UnitHold): string {
  const d = new Date(h.from);
  const when = d.toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${h.code ?? 'reserva'} (${h.roomTypeName ?? 'habitación'}${h.roomNumber ? ` ${h.roomNumber}` : ', por asignar'}, entrada ${when})`;
}
