import { reservationNoticesService } from '../reservations/reservation-notices.service';
import { Prisma } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { pageMeta, toPrismaPaging, type PaginationParams } from '../../shared/pagination';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { roomsRepository, type RoomForMap } from './rooms.repository';
import { roomTypesRepository } from '../room-types/room-types.repository';
import { subWarehousesService } from '../subwarehouses/subwarehouses.service';
import { frigobarReviewService } from '../frigobar-review/frigobar-review.service';
import type { ChangeRoomStatusDto, CreateRoomDto, RoomAttributesDto, UpdateRoomDto } from './rooms.schema';
import { effectiveOf, loadRoomAttrDetails, type RoomAttrDetail } from '../room-attributes/room-effective-attributes';
import { waEvents } from '../whatsapp/events/wa-events.service';

async function assertRoomTypeInBranch(roomTypeId: string, branchId: string): Promise<void> {
  const rt = await roomTypesRepository.findById(roomTypeId);
  if (!rt || rt.branchId !== branchId) {
    throw new ValidationError('El tipo de habitación no pertenece a la sucursal');
  }
}

function serializeMap(room: RoomForMap, attrs: RoomAttrDetail | undefined) {
  const stay = room.stays[0];
  return {
    id: room.id,
    number: room.number,
    floor: room.floor,
    tower: room.tower,
    status: room.status,
    blocked: room.blocked,
    roomType: { id: room.roomType.id, name: room.roomType.name },
    // Atributos EFECTIVOS (tipo − desactivados + propios); source distingue heredado/propio.
    attributes: effectiveOf(attrs).map((a) => ({ name: a.name, icon: a.icon, source: a.source })),
    notes: room.notes,
    imageUrl: room.imageUrl,
    frigobarEnabled: room.frigobarEnabled,
    activeStay: stay
      ? {
          id: stay.id,
          guestName: `${stay.guest.firstName} ${stay.guest.lastName ?? ''}`.trim(),
          documentType: stay.guest.documentType,
          documentNumber: stay.guest.documentNumber,
          nationality: stay.guest.nationality,
          phone: stay.guest.phone,
          guestCount: 1 + (stay._count?.additionalGuests ?? 0),
          checkInAt: stay.checkInAt,
          plannedCheckoutAt: stay.plannedCheckoutAt,
          durationMinutes: stay.durationMinutes,
          priceAgreed: stay.priceAgreed,
          balanceDue: stay.balanceDue,
          vehiclePlate: stay.vehiclePlate,
          renewed: !!stay.renewedAt,
          renewalCount: stay.renewalCount,
          cleaningRequested: stay.cleaningRequested,
          renewalCleaningStatus: stay.renewalCleaningStatus,
          renewalCleaningStep: stay.renewalCleaningStep,
        }
      : null,
  };
}

export const roomsService = {
  async list(scope: RequestScope, params: PaginationParams) {
    const branchId = requireActiveBranch(scope);
    const where: Prisma.RoomWhereInput = { branchId };
    if (params.search) where.number = { contains: params.search };
    const { skip, take } = toPrismaPaging(params);
    const [items, total] = await Promise.all([
      roomsRepository.list({ where, skip, take, orderBy: [{ floor: 'asc' }, { number: 'asc' }] }),
      roomsRepository.count(where),
    ]);
    return { items, meta: pageMeta(params, total) };
  },

  async map(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const rooms = await roomsRepository.map(branchId);
    // Total de pasos de la limpieza de renovación (= ítems del checklist activos).
    const cleaningTotal = Math.max(1, await prisma.checklistItem.count({ where: { branchId, status: 'active' } }));
    // Pendiente por estancia = recargos (balanceDue) + ventas OPEN no pagadas.
    const stayIds = rooms.map((r) => r.stays[0]?.id).filter((id): id is string => !!id);
    const sales = stayIds.length
      ? await prisma.sale.findMany({ where: { stayId: { in: stayIds }, status: { not: 'CANCELLED' } }, include: { payments: true, items: true } })
      : [];
    const salesPending = new Map<string, number>();
    const consumos = new Map<string, number>();
    // El cargo base de la habitación ("Tarifa: …") ya se muestra como priceAgreed;
    // se excluye de "consumos" para no duplicarlo en el total del card.
    const isBaseRoom = (desc: string) => /^tarifa[:\s]/i.test(desc);
    for (const s of sales) {
      if (!s.stayId) continue;
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      const owed = Number(s.total) - paid;
      if (owed > 0) salesPending.set(s.stayId, (salesPending.get(s.stayId) ?? 0) + owed);
      const extras = s.items.filter((it) => !isBaseRoom(it.description)).reduce((a, it) => a + Number(it.subtotal), 0);
      consumos.set(s.stayId, (consumos.get(s.stayId) ?? 0) + extras);
    }
    // Reposición de frigobar pendiente por falta de stock (se muestra en la card aunque esté Disponible).
    const frigoPending = await frigobarReviewService.pendingRepositionByRoom(branchId, rooms.map((r) => r.id));
    // Fallas abiertas por habitación (para el banner de la card: cantidad, gravedad top y etiqueta).
    const roomIds = rooms.map((r) => r.id);
    // R3 · reserva próxima o retrasada asignada a cada habitación (tolerancia de llegada).
    const arrivals = await reservationNoticesService.arrivalsForRooms(branchId, roomIds);
    const attrDetails = await loadRoomAttrDetails(rooms);
    const openFaults = roomIds.length
      ? await prisma.maintenance.findMany({
          where: { branchId, roomId: { in: roomIds }, status: { in: ['OPEN', 'IN_PROGRESS'] } },
          select: { roomId: true, severity: true, faultLabel: true, title: true },
        })
      : [];
    const sevRank = (s: string): number => (s === 'CRITICA' ? 3 : s === 'INTERMEDIA' ? 2 : 1);
    type FaultSummary = { open: number; critical: number; intermedia: number; leve: number; topSeverity: string | null; label: string | null; topRank: number };
    const faultsByRoom = new Map<string, FaultSummary>();
    for (const f of openFaults) {
      if (!f.roomId) continue;
      let g = faultsByRoom.get(f.roomId);
      if (!g) { g = { open: 0, critical: 0, intermedia: 0, leve: 0, topSeverity: null, label: null, topRank: 0 }; faultsByRoom.set(f.roomId, g); }
      g.open += 1;
      if (f.severity === 'CRITICA') g.critical += 1;
      else if (f.severity === 'INTERMEDIA') g.intermedia += 1;
      else g.leve += 1;
      const rank = sevRank(f.severity);
      if (rank >= g.topRank) { g.topRank = rank; g.topSeverity = f.severity; g.label = f.faultLabel ?? f.title ?? null; }
    }
    // Resumen de SERVICIOS INCLUIDOS para la card: beneficio del período vigente (o el próximo
    // programado), con progreso entregado/incluido. No muestra vencidos como disponibles.
    const benefitRows = stayIds.length
      ? await prisma.stayBenefit.findMany({ where: { branchId, stayId: { in: stayIds }, status: 'ACTIVE' }, orderBy: { periodStart: 'asc' } })
      : [];
    const benefitByStay = new Map<string, typeof benefitRows>();
    for (const b of benefitRows) { const a = benefitByStay.get(b.stayId) ?? []; a.push(b); benefitByStay.set(b.stayId, a); }
    const nowMs = Date.now();
    const cardBenefit = (rows: typeof benefitRows | undefined) => {
      if (!rows || !rows.length) return null;
      const live = rows.filter((b) => nowMs <= b.periodEnd.getTime()); // excluye vencidos
      if (!live.length) return null;
      const vigentes = live.filter((b) => nowMs >= b.periodStart.getTime());
      const feat = vigentes[0] ?? live[0]; // vigente; si no, el próximo programado
      const available = Math.max(0, feat.includedQty - feat.pendingQty - feat.deliveredQty);
      return {
        serviceName: feat.serviceName,
        date: feat.periodStart,
        scheduleFrom: feat.scheduleFrom,
        scheduleTo: feat.scheduleTo,
        includedQty: feat.includedQty,
        deliveredQty: feat.deliveredQty,
        pendingQty: feat.pendingQty,
        availableQty: available,
        scheduled: nowMs < feat.periodStart.getTime(),
        multiple: new Set(live.map((b) => b.conceptId)).size > 1,
      };
    };
    return rooms.map((r) => {
      const m = { ...serializeMap(r, attrDetails.get(r.id)), reservaProxima: arrivals.get(r.id) ?? null };
      const fp = frigoPending.get(r.id);
      const frigobarReposition = fp ? { reviewId: fp.reviewId, stayId: fp.stayId, pending: fp.pending, count: fp.pending.reduce((a, l) => a + l.qty, 0) } : null;
      const g = faultsByRoom.get(r.id);
      const faults = g
        ? { open: g.open, critical: g.critical, intermedia: g.intermedia, leve: g.leve, topSeverity: g.topSeverity, label: g.label }
        : null;
      if (m.activeStay) {
        const bd = m.activeStay.balanceDue ? Number(m.activeStay.balanceDue) : 0;
        const sp = salesPending.get(m.activeStay.id) ?? 0;
        const cons = Math.round((consumos.get(m.activeStay.id) ?? 0) * 100) / 100;
        return { ...m, frigobarReposition, faults, activeStay: { ...m.activeStay, pending: Math.round((bd + sp) * 100) / 100, consumosTotal: cons, renewalCleaningTotal: cleaningTotal, benefit: cardBenefit(benefitByStay.get(m.activeStay.id)) } };
      }
      return { ...m, frigobarReposition, faults };
    });
  },

  async getEntity(scope: RequestScope, id: string) {
    const room = await roomsRepository.findById(id);
    if (!room || room.branchId !== requireActiveBranch(scope)) {
      throw new NotFoundError('Habitación no encontrada');
    }
    return room;
  },

  async create(scope: RequestScope, dto: CreateRoomDto) {
    const branchId = requireActiveBranch(scope);
    await assertRoomTypeInBranch(dto.roomTypeId, branchId);
    try {
      const room = await roomsRepository.create({
        branchId,
        roomTypeId: dto.roomTypeId,
        number: dto.number,
        floor: dto.floor || null,
        tower: dto.tower || null,
        notes: dto.notes || null,
        imageUrl: dto.imageUrl || null,
        frigobarEnabled: dto.frigobarEnabled ?? false,
      });
      if (dto.subWarehouseId !== undefined) await subWarehousesService.assignRoom(scope, room.id, dto.subWarehouseId);
      return room;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError('Ya existe una habitación con ese número en la sucursal');
      }
      throw err;
    }
  },

  async update(scope: RequestScope, id: string, dto: UpdateRoomDto) {
    const branchId = requireActiveBranch(scope);
    await this.getEntity(scope, id);
    if (dto.roomTypeId) await assertRoomTypeInBranch(dto.roomTypeId, branchId);
    try {
      const room = await roomsRepository.update(id, {
        number: dto.number,
        floor: dto.floor === '' ? null : dto.floor,
        ...(dto.tower !== undefined ? { tower: dto.tower === '' ? null : dto.tower } : {}),
        notes: dto.notes === '' ? null : dto.notes,
        ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl === '' ? null : dto.imageUrl } : {}),
        ...(dto.frigobarEnabled !== undefined ? { frigobarEnabled: dto.frigobarEnabled } : {}),
        ...(dto.roomTypeId ? { roomType: { connect: { id: dto.roomTypeId } } } : {}),
      });
      if (dto.subWarehouseId !== undefined) await subWarehousesService.assignRoom(scope, id, dto.subWarehouseId);
      if (dto.attributes) await this.saveAttributes(branchId, room.id, room.roomTypeId, dto.attributes);
      return room;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError('Ya existe una habitación con ese número en la sucursal');
      }
      throw err;
    }
  },

  /** Ajustes de atributos de la habitación (heredados del tipo + propios) para la edición. */
  async attributes(scope: RequestScope, id: string) {
    const room = await this.getEntity(scope, id);
    const [detail, ov] = await Promise.all([
      loadRoomAttrDetails([{ id: room.id, roomTypeId: room.roomTypeId }]),
      roomsRepository.overrides(room.id),
    ]);
    const d = detail.get(room.id);
    return {
      roomTypeId: room.roomTypeId,
      inherited: d?.inherited ?? [],
      own: d?.own ?? [],
      effective: effectiveOf(d),
      add: ov.filter((o) => o.mode === 'ADD').map((o) => o.attributeId),
      remove: ov.filter((o) => o.mode === 'REMOVE').map((o) => o.attributeId),
    };
  },

  /**
   * Guarda los ajustes de UNA habitación: solo atributos del catálogo de la sucursal; REMOVE solo
   * sobre heredados del tipo y ADD solo sobre los que el tipo no tiene (sin duplicar).
   */
  async saveAttributes(branchId: string, roomId: string, roomTypeId: string, dto: RoomAttributesDto) {
    const ids = [...new Set([...dto.add, ...dto.remove])];
    const valid = new Set((await roomsRepository.attributesInBranch(branchId, ids)).map((a) => a.id));
    const bad = ids.filter((x) => !valid.has(x));
    if (bad.length) throw new ValidationError('Hay atributos que no existen en el menú Atributos de esta sucursal.');
    const inType = new Set((await roomsRepository.typeAttributeIds(roomTypeId)).map((a) => a.attributeId));
    const remove = [...new Set(dto.remove)].filter((x) => inType.has(x));
    const removeSet = new Set(remove);
    const add = [...new Set(dto.add)].filter((x) => !inType.has(x) && !removeSet.has(x));
    await roomsRepository.replaceOverrides(roomId, [
      ...add.map((attributeId) => ({ attributeId, mode: 'ADD' as const })),
      ...remove.map((attributeId) => ({ attributeId, mode: 'REMOVE' as const })),
    ]);
  },

  async changeStatus(scope: RequestScope, id: string, dto: ChangeRoomStatusDto) {
    const room = await this.getEntity(scope, id);
    if (room.status === 'OCCUPIED') {
      throw new ValidationError('No se puede cambiar manualmente el estado de una habitación ocupada; realice el check-out');
    }
    const updated = await roomsRepository.updateStatus(id, dto.status);
    if (dto.status === 'MAINTENANCE' && room.status !== 'MAINTENANCE') {
      waEvents.roomMaintenance({ branchId: room.branchId, roomNumber: room.number, reason: 'Cambio manual de estado a mantenimiento', ref: `${id}:${Date.now()}`, userId: scope.userId });
    }
    return updated;
  },

  async remove(scope: RequestScope, id: string) {
    await this.getEntity(scope, id);
    const stays = await roomsRepository.countStays(id);
    if (stays > 0) {
      throw new ValidationError('No se puede eliminar una habitación con estancias registradas');
    }
    return roomsRepository.delete(id);
  },
};
