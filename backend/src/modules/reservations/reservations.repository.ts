import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

const fullInclude = {
  rooms: {
    orderBy: { sortOrder: 'asc' as const },
    include: { attributes: true, guests: true },
  },
  payments: { orderBy: { paidAt: 'asc' as const } },
  scheduledPayments: true,
  documents: { orderBy: { issuedAt: 'asc' as const } },
} satisfies Prisma.ReservationInclude;

const listInclude = {
  rooms: { orderBy: { sortOrder: 'asc' as const }, select: { roomId: true, roomNumber: true, roomTypeName: true, unitStatus: true } },
} satisfies Prisma.ReservationInclude;

export type ReservationFull = Prisma.ReservationGetPayload<{ include: typeof fullInclude }>;
export type ReservationListRow = Prisma.ReservationGetPayload<{ include: typeof listInclude }>;

/** Datos ya preparados por el service para persistir una reserva rica. */
export interface RichReservationInput {
  reservation: Prisma.ReservationUncheckedCreateInput;
  rooms: {
    room: Omit<Prisma.ReservationRoomUncheckedCreateInput, 'reservationId'>;
    attributes: Omit<Prisma.ReservationRoomAttributeUncheckedCreateInput, 'reservationRoomId'>[];
    guests: Omit<Prisma.ReservationGuestUncheckedCreateInput, 'reservationRoomId'>[];
  }[];
  payments: Omit<Prisma.ReservationPaymentUncheckedCreateInput, 'reservationId'>[];
  scheduled: Omit<Prisma.ReservationScheduledPaymentUncheckedCreateInput, 'reservationId'>[];
}

type Tx = Prisma.TransactionClient;

/** Borra los hijos de la reserva. Los PAGOS solo se borran si se pide (nunca al editar: son dinero real). */
async function deleteChildren(tx: Tx, reservationId: string, opts: { payments: boolean } = { payments: true }): Promise<void> {
  const rooms = await tx.reservationRoom.findMany({ where: { reservationId }, select: { id: true } });
  const roomIds = rooms.map((r) => r.id);
  if (roomIds.length) {
    await tx.reservationRoomAttribute.deleteMany({ where: { reservationRoomId: { in: roomIds } } });
    await tx.reservationGuest.deleteMany({ where: { reservationRoomId: { in: roomIds } } });
    await tx.reservationRoom.deleteMany({ where: { reservationId } });
  }
  if (opts.payments) await tx.reservationPayment.deleteMany({ where: { reservationId } });
  await tx.reservationScheduledPayment.deleteMany({ where: { reservationId } });
}

async function writeChildren(tx: Tx, reservationId: string, input: RichReservationInput): Promise<void> {
  for (const r of input.rooms) {
    const rr = await tx.reservationRoom.create({ data: { ...r.room, reservationId } });
    if (r.attributes.length) await tx.reservationRoomAttribute.createMany({ data: r.attributes.map((a) => ({ ...a, reservationRoomId: rr.id })) });
    if (r.guests.length) await tx.reservationGuest.createMany({ data: r.guests.map((g) => ({ ...g, reservationRoomId: rr.id })) });
  }
  if (input.payments.length) await tx.reservationPayment.createMany({ data: input.payments.map((p) => ({ ...p, reservationId })) });
  if (input.scheduled.length) await tx.reservationScheduledPayment.createMany({ data: input.scheduled.map((s) => ({ ...s, reservationId })) });
}

export const reservationsRepository = {
  list(args: { where: Prisma.ReservationWhereInput; skip: number; take: number; orderBy: Prisma.ReservationOrderByWithRelationInput }) {
    return prisma.reservation.findMany({ ...args, include: listInclude });
  },
  count(where: Prisma.ReservationWhereInput) {
    return prisma.reservation.count({ where });
  },
  findById(id: string) {
    return prisma.reservation.findUnique({ where: { id }, include: fullInclude });
  },
  /** Mayor número de código R-#### usado en la sucursal (para el correlativo). */
  async maxCodeNumber(branchId: string): Promise<number> {
    const rows = await prisma.reservation.findMany({ where: { branchId, code: { not: null } }, select: { code: true } });
    let max = 0;
    for (const r of rows) {
      const n = parseInt((r.code ?? '').replace(/\D/g, ''), 10);
      if (!Number.isNaN(n) && n > max) max = n;
    }
    return max;
  },

  async createFull(input: RichReservationInput): Promise<ReservationFull> {
    const id = await prisma.$transaction(async (tx) => {
      const r = await tx.reservation.create({ data: input.reservation });
      await writeChildren(tx, r.id, input);
      return r.id;
    });
    return (await this.findById(id))!;
  },

  /** Reescribe cabecera, habitaciones y pagos programados. Los pagos recibidos se CONSERVAN intactos
   *  (con su vínculo a caja, conciliación y anticipo): editar una reserva no toca el dinero. */
  async updateFull(id: string, reservationData: Prisma.ReservationUncheckedUpdateInput, input: RichReservationInput): Promise<ReservationFull> {
    await prisma.$transaction(async (tx) => {
      await deleteChildren(tx, id, { payments: false });
      await tx.reservation.update({ where: { id }, data: reservationData });
      await writeChildren(tx, id, { ...input, payments: [] });
    });
    return (await this.findById(id))!;
  },

  /** R1-B2 · asigna (o quita) el número de una unidad y sincroniza la habitación de cabecera (legado). */
  async assignUnit(reservationId: string, unitId: string, roomId: string | null, roomNumber: string | null): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.reservationRoom.update({ where: { id: unitId }, data: { roomId, roomNumber, unitStatus: roomId ? 'ASIGNADA' : 'RESERVADA' } });
      const first = await tx.reservationRoom.findFirst({ where: { reservationId, unitStatus: { not: 'CANCELADA' }, roomId: { not: null } }, orderBy: { sortOrder: 'asc' }, select: { roomId: true } });
      await tx.reservation.update({ where: { id: reservationId }, data: { roomId: first?.roomId ?? null } });
    });
  },

  /** Actualiza solo campos de cabecera (confirmar / cancelar / no-show). */
  async patchHeader(id: string, data: Prisma.ReservationUncheckedUpdateInput): Promise<ReservationFull> {
    await prisma.reservation.update({ where: { id }, data });
    return (await this.findById(id))!;
  },

  /** Agrega un pago y recalcula pagado/saldo (transaccional). El estado de pago y de la reserva lo
   *  fija el service según las Políticas (adelanto mínimo). Devuelve total y pagado resultantes. */
  async addPayment(reservationId: string, payment: Omit<Prisma.ReservationPaymentUncheckedCreateInput, 'reservationId'>): Promise<{ total: number; paid: number }> {
    return prisma.$transaction(async (tx) => {
      await tx.reservationPayment.create({ data: { ...payment, reservationId } });
      // R1-B4 · solo lo VERIFICADO suma al pagado (POR_VERIFICAR y ANULADO no cuentan).
      const agg = await tx.reservationPayment.aggregate({ where: { reservationId, verification: 'VERIFICADO' }, _sum: { amount: true } });
      const paid = Number(agg._sum.amount ?? 0);
      const r = await tx.reservation.findUnique({ where: { id: reservationId }, select: { total: true } });
      const total = Number(r?.total ?? 0);
      await tx.reservation.update({ where: { id: reservationId }, data: { paid, balance: total - paid } });
      return { total, paid };
    });
  },

  /**
   * Prepago de la reserva YA acreditado a estancias (pagos método RESERVA de ventas no anuladas de
   * estancias de esta reserva). Disponible para un nuevo check-in = pagado − acreditado.
   */
  async appliedPrepaid(reservationId: string): Promise<number> {
    const stays = await prisma.stay.findMany({ where: { reservationId }, select: { id: true } });
    if (!stays.length) return 0;
    const agg = await prisma.payment.aggregate({
      where: { method: 'RESERVA', sale: { status: { not: 'CANCELLED' }, stayId: { in: stays.map((s) => s.id) } } },
      _sum: { amount: true },
    });
    return Number(agg._sum.amount ?? 0);
  },

  countPayments(reservationId: string): Promise<number> {
    return prisma.reservationPayment.count({ where: { reservationId } });
  },

  /** Emite un documento (nueva versión) y marca los anteriores como no vigentes.
   *  `final` = documento definitivo (al confirmar); `snapshot` = contenido congelado en JSON. */
  async addDocument(
    reservationId: string,
    type: 'TENTATIVA' | 'CONFIRMACION',
    opts?: { final?: boolean; snapshot?: string | null },
  ): Promise<void> {
    const docs = await prisma.reservationDocument.findMany({ where: { reservationId }, select: { version: true } });
    const version = docs.reduce((m, d) => Math.max(m, d.version), 0) + 1;
    await prisma.reservationDocument.updateMany({ where: { reservationId }, data: { current: false } });
    await prisma.reservationDocument.create({ data: { reservationId, type, version, current: true, final: opts?.final ?? false, snapshot: opts?.snapshot ?? null } });
  },

  getDocument(id: string) {
    return prisma.reservationDocument.findUnique({ where: { id } });
  },

  /**
   * Check-in consume la reserva: marca una unidad de esa habitación como EN_ESTADIA y,
   * si todas las unidades activas ya ingresaron, pasa la reserva a IN_STAY.
   */
  async markRoomInStay(reservationId: string, roomId: string): Promise<void> {
    const unit = await prisma.reservationRoom.findFirst({ where: { reservationId, roomId, unitStatus: { in: ['RESERVADA', 'ASIGNADA'] } } });
    if (unit) {
      await prisma.reservationRoom.update({ where: { id: unit.id }, data: { unitStatus: 'EN_ESTADIA', roomId } });
    } else {
      // La habitación asignada no coincide con ninguna unidad por asignar: toma la primera libre.
      const free = await prisma.reservationRoom.findFirst({ where: { reservationId, unitStatus: { in: ['RESERVADA', 'ASIGNADA'] } } });
      if (free) await prisma.reservationRoom.update({ where: { id: free.id }, data: { unitStatus: 'EN_ESTADIA', roomId } });
    }
    const units = await prisma.reservationRoom.findMany({ where: { reservationId }, select: { unitStatus: true } });
    const active = units.filter((u) => u.unitStatus !== 'CANCELADA');
    const allIn = active.length > 0 && active.every((u) => u.unitStatus === 'EN_ESTADIA');
    await prisma.reservation.update({ where: { id: reservationId }, data: { status: allIn ? 'IN_STAY' : 'CONFIRMED' } });
  },

  /** Marca habitaciones como canceladas; devuelve cuántas unidades quedan activas. */
  async cancelUnits(reservationId: string, roomIds: string[]): Promise<number> {
    if (roomIds.length) await prisma.reservationRoom.updateMany({ where: { id: { in: roomIds }, reservationId }, data: { unitStatus: 'CANCELADA' } });
    return prisma.reservationRoom.count({ where: { reservationId, unitStatus: { not: 'CANCELADA' } } });
  },

  async delete(id: string) {
    return prisma.$transaction(async (tx) => {
      await deleteChildren(tx, id);
      return tx.reservation.delete({ where: { id } });
    });
  },
};
