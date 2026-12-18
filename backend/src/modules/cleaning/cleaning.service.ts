import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { requireOpenCleaningShift } from '../../shared/cleaning-shift';
import { prisma } from '../../config/prisma';
import { waEvents } from '../whatsapp/events/wa-events.service';
import { shiftLogsService } from '../shift-logs/shift-logs.service';
import { consumeFloorTx, closeLinenShiftForBranch } from '../linen-admin/linen-admin.service';
import { resolveRoomFloor } from '../room-inventory/room-inventory.service';
import { frigobarReviewService } from '../frigobar-review/frigobar-review.service';
import { recomputeRoomBlock, resolveFaultSnapshot } from '../maintenance/fault-block';
import { recordActivity } from '../activity-log/activity.emitter';
import { normKey, validateReconciliation, type LineResolution } from './cleaning.reconcile';

/** Flujo de limpieza RIZZOS: iniciar limpieza (recoger ropa con estado OK/ROBADA/DETERIORADA)
 *  → habitación EN CURSO → finalizar limpieza → Disponible. */

// MAINTENANCE entra aquí porque el admin manda a limpieza las habitaciones "muy sucias"
// (ver manual): el personal de limpieza las atiende y, al finalizar, vuelven a Disponible.
const CLEANABLE = ['CLEANING', 'LIMPIEZA_EN_ESPERA', 'LIMPIEZA_EN_CURSO', 'LIMPIEZA_SOLICITADA', 'REQUIERE_REPASO', 'MAINTENANCE'];

export const startSchema = z.object({
  inspections: z
    .array(
      z.object({
        // Ropa: linenItemId. Amenity: productId (se guarda en note para reponer luego).
        linenItemId: z.string().min(1).optional(),
        productId: z.string().min(1).optional(),
        description: z.string().min(1).max(200),
        state: z.enum(['OK', 'ROBADA', 'DETERIORADA']).default('OK'),
        pickup: z.boolean().default(false),
        origin: z.enum(['BASE', 'ADICIONAL']).default('BASE'),
      }),
    )
    .default([]),
});
export type StartDto = z.infer<typeof startSchema>;

export const requestLinenSchema = z.object({
  items: z.array(z.object({ linenItemId: z.string().min(1), floor: z.string().min(1), quantity: z.coerce.number().int().min(1) })).min(1),
});
export const laundrySchema = z.object({
  linenItemId: z.string().min(1),
  floor: z.string().min(1),
  quantity: z.coerce.number().int().min(1),
  reason: z.string().max(200).optional(),
});
export type RequestLinenDto = z.infer<typeof requestLinenSchema>;
export type LaundryDto = z.infer<typeof laundrySchema>;

export const revisionSchema = z.object({
  roomId: z.string().min(1),
  status: z.enum(['OK', 'ISSUE']).default('OK'),
  tipoFalla: z.string().max(300).optional(),
  acciones: z.array(z.string().max(120)).default([]),
  observaciones: z.string().max(1000).optional().or(z.literal('')),
  photo: z.string().optional(), // data URL (base64) capturada en el navegador
});
export type RevisionDto = z.infer<typeof revisionSchema>;

export const finishSchema = z.object({
  problems: z.array(z.object({
    // Snapshot del catálogo de fallas (unificado con "Reportar falla" de Recepción).
    faultTypeId: z.string().min(1).optional().nullable(),
    category: z.string().max(60),
    categoryLabel: z.string().max(120).optional().or(z.literal('')),
    falla: z.string().max(160).optional().or(z.literal('')),
    severity: z.enum(['LEVE', 'INTERMEDIA', 'CRITICA']).optional(),
    observacion: z.string().max(500).optional().or(z.literal('')),
    photo: z.string().optional().nullable(),
  })).default([]),
  observacionesGenerales: z.string().max(1000).optional().or(z.literal('')),
  // Reposición: por cada prenda/amenity recogido, la variante elegida del subalmacén /
  // AMENITIES - LIMPIEZA respectivamente.
  reposicion: z
    .object({
      // Conciliación por línea de dotación (categoría + tamaño): reposición física desde el
      // subalmacén (fisico), regularización de prenda presente (regulariza), exceso a lavandería
      // (lavanderia) y corrección de registro fantasma (registro).
      lines: z.array(z.object({
        category: z.string().min(1),
        size: z.string().optional().nullable(),
        fisico: z.array(z.object({ chosenLinenItemId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).default([]),
        regulariza: z.array(z.object({ linenItemId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).default([]),
        lavanderia: z.array(z.object({ linenItemId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).default([]),
        registro: z.array(z.object({ linenItemId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).default([]),
      })).default([]),
      amenities: z.array(z.object({
        recogidoProductId: z.string().min(1),
        chosenProductId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
      })).default([]),
    })
    .optional(),
});
export type FinishDto = z.infer<typeof finishSchema>;

export const cleaningService = {
  /** Ítems de ropa de la sucursal (para el modal de recoger ropa). */
  async linenItems(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const items = await prisma.linenItem.findMany({ where: { branchId, status: 'active' }, orderBy: [{ type: 'asc' }, { name: 'asc' }] });
    return items.map((i) => ({ id: i.id, type: i.type, name: i.name, color: i.color, reusable: i.reusable }));
  },

  /** Habitaciones que requieren limpieza/repaso, con su tarea en curso si existe. */
  async roomsToClean(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    // Renovación: habitaciones con estancia activa y limpieza de renovación solicitada/en curso
    // (el huésped sigue dentro, la habitación puede seguir OCUPADA). Deben aparecer en el módulo
    // aunque su estado no esté en CLEANABLE (p. ej. renovación pedida desde el diálogo de Renovar).
    const renewalStays = await prisma.stay.findMany({ where: { branchId, status: 'OPEN', renewalCleaningStatus: { in: ['SOLICITADA', 'EN_CURSO'] } }, select: { roomId: true } });
    const renewalRoomIds = renewalStays.map((s) => s.roomId);
    const renewalRooms = new Set(renewalRoomIds);
    const rooms = await prisma.room.findMany({
      where: { branchId, OR: [{ status: { in: [...CLEANABLE, 'REVISION'] } }, { id: { in: renewalRoomIds } }] },
      include: { roomType: { select: { name: true } } },
      orderBy: [{ floor: 'asc' }, { number: 'asc' }],
    });
    const tasks = await prisma.housekeepingTask.findMany({ where: { branchId, status: 'IN_PROGRESS' } });
    const taskByRoom = new Map(tasks.map((t) => [t.roomId, t.id]));
    const startedByRoom = new Map(tasks.map((t) => [t.roomId, t.createdAt]));
    // Revisión periódica en curso: revisiones PENDING (su createdAt = inicio del cronómetro).
    const pendingRevs = await prisma.revision.findMany({ where: { branchId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    const revStartByRoom = new Map<string, Date>();
    for (const rv of pendingRevs) if (!revStartByRoom.has(rv.roomId)) revStartByRoom.set(rv.roomId, rv.createdAt);
    // Estancia activa por habitación (para que Housekeeping abra la inspección de frigobar del folio).
    const openStays = await prisma.stay.findMany({ where: { branchId, status: 'OPEN', roomId: { in: rooms.map((r) => r.id) } }, select: { id: true, roomId: true } });
    const stayByRoom = new Map(openStays.map((s) => [s.roomId, s.id]));
    // Reposición de frigobar pendiente por falta de stock (para el bloque «Reponer» en Housekeeping).
    const frigoPending = await frigobarReviewService.pendingRepositionByRoom(branchId, rooms.map((r) => r.id));
    return rooms.map((r) => ({
      id: r.id,
      number: r.number,
      floor: r.floor,
      status: r.status,
      typeName: r.roomType.name,
      repaso: r.status === 'REQUIERE_REPASO',
      mantenimiento: r.status === 'MAINTENANCE',
      enCurso: r.status === 'LIMPIEZA_EN_CURSO' || taskByRoom.has(r.id),
      revision: r.status === 'REVISION',
      renewal: renewalRooms.has(r.id),
      taskId: taskByRoom.get(r.id) ?? null,
      startedAt: startedByRoom.get(r.id) ?? revStartByRoom.get(r.id) ?? null,
      frigobarEnabled: r.frigobarEnabled,
      stayId: stayByRoom.get(r.id) ?? null,
      frigobarReposition: (() => {
        const fp = frigoPending.get(r.id);
        return fp ? { reviewId: fp.reviewId, pending: fp.pending, count: fp.pending.reduce((a, l) => a + l.qty, 0) } : null;
      })(),
    }));
  },

  /** Inicia la limpieza: crea la tarea con la inspección de ropa y deja la habitación EN CURSO. */
  /**
   * RECHAZAR una limpieza SOLICITADA de renovación (el huésped renovó pero no quiso la limpieza).
   * Solo antes de iniciarla. NO anula la estadía ni la renovación: solo limpia la solicitud de limpieza
   * (renewalCleaningStatus → NONE, cleaningRequested → false). La habitación sigue OCUPADA.
   */
  async rejectRenewalCleaning(scope: RequestScope, roomId: string) {
    const branchId = requireActiveBranch(scope);
    const stay = await prisma.stay.findFirst({ where: { branchId, roomId, status: 'OPEN', renewalCleaningStatus: 'SOLICITADA' } });
    if (!stay) throw new ValidationError('No hay una limpieza solicitada para rechazar (solo antes de iniciarla).');
    await prisma.stay.update({ where: { id: stay.id }, data: { renewalCleaningStatus: 'NONE', renewalCleaningStep: 0, cleaningRequested: false } });
    // El huésped sigue dentro: la habitación vuelve a OCUPADA (no debe quedar como "pendiente de limpieza").
    await prisma.room.updateMany({ where: { id: roomId, status: { in: ['LIMPIEZA_SOLICITADA', 'LIMPIEZA_EN_CURSO'] } }, data: { status: 'OCCUPIED' } });
    return { success: true };
  },

  async start(scope: RequestScope, roomId: string, dto: StartDto) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findUnique({ where: { id: roomId } });
    if (!room || room.branchId !== branchId) throw new ValidationError('Habitación no encontrada');

    // Si hay una estancia ABIERTA en la habitación, el huésped sigue dentro: el check-out cierra la
    // estancia de inmediato (status=CLOSED), así que "estancia OPEN" ⇒ limpieza de RENOVACIÓN y la
    // habitación NO debe liberarse. Solo sin estancia abierta se trata como CHECK OUT.
    const renewalStay = await prisma.stay.findFirst({ where: { branchId, roomId, status: 'OPEN' } });
    const type = renewalStay ? 'RENOVACION' : 'CHECKOUT';

    // La habitación debe estar pendiente de limpieza, O tener una limpieza de renovación pedida
    // (el huésped sigue dentro, la habitación puede seguir OCUPADA).
    if (!CLEANABLE.includes(room.status) && !renewalStay) throw new ValidationError('La habitación no está pendiente de limpieza');

    const task = await prisma.housekeepingTask.create({
      data: {
        branchId,
        roomId,
        assignedToUserId: scope.userId,
        status: 'IN_PROGRESS',
        result: 'PENDING',
        type,
        linenInspections: {
          // Ropa: linenItemId. Amenity: linenItemId=null y el productId guardado en `note`
          // (para ofrecer variantes de AMENITIES - LIMPIEZA en la reposición). NO se descuenta
          // stock aquí; el consumo/reposición ocurre al finalizar (como la ropa).
          create: dto.inspections.map((i) => ({
            description: i.description,
            linenItemId: i.linenItemId ?? null,
            note: i.productId ?? null,
            state: i.state,
            pickup: i.pickup,
            // Los ADICIONALES solo pueden retirarse (el frontend fuerza pickup=true); se conserva el
            // origen para que reposición no los reponga y el historial no los cuente como base.
            origin: i.origin,
          })),
        },
      },
    });
    await prisma.room.update({ where: { id: roomId }, data: { status: 'LIMPIEZA_EN_CURSO' } });
    // Renovación: refleja "en curso" en la estancia (para el folio).
    if (renewalStay) await prisma.stay.update({ where: { id: renewalStay.id }, data: { renewalCleaningStatus: 'EN_CURSO' } });
    void recordActivity(scope, {
      activity: 'CLEANING_START', area: 'LIMPIEZA', roomId, entityId: task.id,
      reference: `Hab. ${room.number}`,
      detail: `Inicio de limpieza (${type === 'RENOVACION' ? 'renovación' : 'check-out'}) · Hab. ${room.number}`,
      meta: { room: room.number, type },
    });
    return { taskId: task.id };
  },

  /** Finaliza la limpieza: cierra la tarea y deja la habitación Disponible. */
  async finish(scope: RequestScope, roomId: string, dto?: FinishDto) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findUnique({ where: { id: roomId } });
    if (!room || room.branchId !== branchId) throw new ValidationError('Habitación no encontrada');
    const task = await prisma.housekeepingTask.findFirst({ where: { branchId, roomId, status: 'IN_PROGRESS' }, include: { linenInspections: true } });

    // Sin tarea en curso ⇒ ya fue finalizada (idempotente): no re-aplica inventario ni libera de nuevo.
    if (!task) return { ok: true, alreadyDone: true };
    const taskId = task.id;
    const ref = `task:${taskId}`;

    // ── CONCILIACIÓN DE DOTACIÓN BASE (se calcula y VALIDA antes de reclamar la tarea) ──
    // Catálogo de ropa referenciado (inventario + inspecciones + payload) para mapear categoría/tamaño.
    const invRows = await prisma.roomInventory.findMany({ where: { roomId, articleKind: 'LINEN_REUSABLE' } });
    const dot = await prisma.roomTypeDotacion.findMany({ where: { branchId, roomTypeId: room.roomTypeId, articleKind: 'LINEN_REUSABLE', status: 'active' } });
    const repoLines = dto?.reposicion?.lines ?? [];
    const payloadIds = repoLines.flatMap((l) => [
      ...l.fisico.map((x) => x.chosenLinenItemId),
      ...l.regulariza.map((x) => x.linenItemId),
      ...l.lavanderia.map((x) => x.linenItemId),
      ...l.registro.map((x) => x.linenItemId),
    ]);
    const linenIds = [...new Set([
      ...invRows.map((i) => i.linenItemId).filter((x): x is string => !!x),
      ...task.linenInspections.map((i) => i.linenItemId).filter((x): x is string => !!x),
      ...payloadIds,
    ])];
    const linen = await prisma.linenItem.findMany({ where: { id: { in: linenIds }, branchId }, select: { id: true, name: true, type: true, size: true } });
    const lmBy = new Map(linen.map((l) => [l.id, l]));
    const keyOfInv = (linenItemId: string | null, name: string): string => {
      const li = linenItemId ? lmBy.get(linenItemId) : undefined;
      return normKey(li?.type ?? name, li?.size ?? '');
    };

    // Plan de RECOJO (por nombre, topado por lo físico presente) a partir de las inspecciones pickup.
    const pickedLinen = task.linenInspections.filter((i) => i.linenItemId && i.pickup);
    const origByName = new Map<string, number>();
    const nameKey = new Map<string, string>();
    for (const i of invRows) {
      origByName.set(i.name, (origByName.get(i.name) ?? 0) + i.quantity);
      nameKey.set(i.name, keyOfInv(i.linenItemId, i.name));
    }
    const removedByName = new Map<string, number>();
    const toLaundry = new Map<string, number>();
    const toTheft = new Map<string, number>();
    const remainByName = new Map(origByName);
    for (const insp of pickedLinen) {
      const lid = insp.linenItemId as string;
      const name = lmBy.get(lid)?.name ?? insp.description;
      const rem = remainByName.get(name) ?? 0;
      if (rem <= 0) continue;
      remainByName.set(name, rem - 1);
      removedByName.set(name, (removedByName.get(name) ?? 0) + 1);
      if (insp.state === 'ROBADA') toTheft.set(lid, (toTheft.get(lid) ?? 0) + 1);
      else toLaundry.set(lid, (toLaundry.get(lid) ?? 0) + 1);
    }

    // presentAfterPickup y required por (categoría|tamaño).
    const presentByKey = new Map<string, number>();
    for (const [name, remaining] of remainByName) {
      const k = nameKey.get(name) ?? normKey(name, '');
      presentByKey.set(k, (presentByKey.get(k) ?? 0) + Math.max(0, remaining));
    }
    const requiredByKey = new Map<string, number>();
    for (const d of dot) { const k = normKey(d.name, d.size ?? ''); requiredByKey.set(k, (requiredByKey.get(k) ?? 0) + d.baseQty); }

    // Resolución declarada por el usuario (agregada por clave).
    const resByKey = new Map<string, { fisico: number; regulariza: number; lavanderia: number; registro: number }>();
    for (const l of repoLines) {
      const k = normKey(l.category, l.size ?? '');
      const r = resByKey.get(k) ?? { fisico: 0, regulariza: 0, lavanderia: 0, registro: 0 };
      r.fisico += l.fisico.reduce((a, x) => a + x.quantity, 0);
      r.regulariza += l.regulariza.reduce((a, x) => a + x.quantity, 0);
      r.lavanderia += l.lavanderia.reduce((a, x) => a + x.quantity, 0);
      r.registro += l.registro.reduce((a, x) => a + x.quantity, 0);
      resByKey.set(k, r);
    }

    // Valida que CADA línea de dotación quede EXACTAMENTE en su base; si no, bloquea la finalización.
    const recoLines: LineResolution[] = [];
    for (const [k, required] of requiredByKey) {
      const r = resByKey.get(k) ?? { fisico: 0, regulariza: 0, lavanderia: 0, registro: 0 };
      const [category, size] = k.split('|');
      recoLines.push({ category, size, required, presentAfterPickup: presentByKey.get(k) ?? 0, ...r });
    }
    const reco = validateReconciliation(recoLines);
    if (!reco.ok) throw new ValidationError('No se puede finalizar: la dotación base quedaría incompleta o inconsistente. ' + reco.errors.join(' '));

    // Subalmacén del piso: solo si hay reposición física.
    const anyFisico = recoLines.some((l) => l.fisico > 0);
    let floor: string | null = null;
    if (anyFisico) {
      floor = await resolveRoomFloor(branchId, roomId, room.tower, room.floor);
      if (!floor) throw new ValidationError('La habitación no tiene un subalmacén asignado para reponer.');
    }

    // Amenities: lookup previo (se aplica dentro de la transacción, ligado a la tarea).
    const repoAmen = dto?.reposicion?.amenities ?? [];
    let amenLimp: { id: string } | null = null;
    const pm = new Map<string, string>();
    if (repoAmen.length) {
      amenLimp = await prisma.warehouse.findFirst({ where: { branchId, type: 'AMENITIES', name: 'AMENITIES - LIMPIEZA' }, select: { id: true } });
      if (!amenLimp) throw new ValidationError('No existe el almacén AMENITIES - LIMPIEZA.');
      const pids = [...new Set(repoAmen.flatMap((r) => [r.recogidoProductId, r.chosenProductId]))];
      const prods = await prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true } });
      for (const p of prods) pm.set(p.id, p.name);
    }

    // ── Aplicación ATÓMICA: reclama la tarea DENTRO de la transacción (anti doble-submit). Si algo
    //    falla, el rollback revierte también el claim y la tarea sigue IN_PROGRESS (reintentable). ──
    let alreadyDone = false;
    await prisma.$transaction(async (tx) => {
      const claim = await tx.housekeepingTask.updateMany({ where: { id: taskId, status: 'IN_PROGRESS' }, data: { status: 'DONE', result: 'APPROVED', completedAt: new Date() } });
      if (claim.count === 0) { alreadyDone = true; return; }
      // 1) RECOJO físico (En uso → lavandería/perdidos), por nombre, topado por lo físico presente.
      //    Solo si el tipo de habitación tiene dotación de ropa configurada (feature de ropa activa);
      //    sin dotación no se toca el inventario de ropa (no se vacía por recojo sin reposición posible).
      if (requiredByKey.size > 0) {
        for (const [name, removed] of removedByName) {
          if (removed <= 0) continue;
          const keyR = { roomId_articleKind_name: { roomId, articleKind: 'LINEN_REUSABLE', name } };
          const left = (origByName.get(name) ?? 0) - removed;
          if (left <= 0) await tx.roomInventory.deleteMany({ where: { roomId, articleKind: 'LINEN_REUSABLE', name } });
          else await tx.roomInventory.update({ where: keyR, data: { quantity: left } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'RECOJO', articleKind: 'LINEN_REUSABLE', name, quantity: -removed, fromLocation: `Habitación ${room.number}`, toLocation: 'Recogido (lavandería)', reference: 'Recojo de limpieza', note: ref, createdByUserId: scope.userId } });
        }
        for (const [lid, qty] of toLaundry) if (qty > 0) await tx.linenMovement.create({ data: { branchId, linenItemId: lid, type: 'LAUNDRY', quantity: -qty, roomId, areaFrom: `Hab. ${room.number}`, areaTo: 'Lavandería', reference: 'Recojo de limpieza', createdByUserId: scope.userId } });
        for (const [lid, qty] of toTheft) if (qty > 0) await tx.linenMovement.create({ data: { branchId, linenItemId: lid, type: 'THEFT', quantity: -qty, roomId, areaFrom: `Hab. ${room.number}`, areaTo: 'Perdidos (robo)', reference: 'Robo reportado en recojo', createdByUserId: scope.userId } });
      }

      // 2) Conciliación por línea de dotación: reposición física / regularización / exceso.
      for (const l of repoLines) {
        // a) Reposición FÍSICA (sale del subalmacén del piso).
        for (const f of l.fisico) {
          const chosenName = lmBy.get(f.chosenLinenItemId)?.name ?? 'prenda';
          await consumeFloorTx(tx, f.chosenLinenItemId, floor as string, f.quantity);
          const keyC = { roomId_articleKind_name: { roomId, articleKind: 'LINEN_REUSABLE', name: chosenName } };
          const exC = await tx.roomInventory.findUnique({ where: keyC });
          await tx.roomInventory.upsert({ where: keyC, update: { quantity: (exC?.quantity ?? 0) + f.quantity, linenItemId: f.chosenLinenItemId }, create: { branchId, roomId, articleKind: 'LINEN_REUSABLE', name: chosenName, linenItemId: f.chosenLinenItemId, quantity: f.quantity } });
          await tx.linenMovement.create({ data: { branchId, linenItemId: f.chosenLinenItemId, type: 'SUPPLY', quantity: -f.quantity, floor: floor as string, areaFrom: floor as string, areaTo: `Hab. ${room.number}`, reference: 'Reposición de limpieza', createdByUserId: scope.userId } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'REPOSICION', articleKind: 'LINEN_REUSABLE', name: chosenName, quantity: f.quantity, fromLocation: floor as string, toLocation: `Habitación ${room.number}`, reference: 'Reposición de limpieza', note: ref, createdByUserId: scope.userId } });
        }
        // b) REGULARIZACIÓN (+): prenda ya presente; corrige el registro. Base-neutral (retorno contable
        //    de lavandería), NO toca el piso → no es una reposición física ficticia.
        for (const rr of l.regulariza) {
          const nm = lmBy.get(rr.linenItemId)?.name ?? 'prenda';
          const keyC = { roomId_articleKind_name: { roomId, articleKind: 'LINEN_REUSABLE', name: nm } };
          const exC = await tx.roomInventory.findUnique({ where: keyC });
          await tx.roomInventory.upsert({ where: keyC, update: { quantity: (exC?.quantity ?? 0) + rr.quantity, linenItemId: rr.linenItemId }, create: { branchId, roomId, articleKind: 'LINEN_REUSABLE', name: nm, linenItemId: rr.linenItemId, quantity: rr.quantity } });
          await tx.linenMovement.create({ data: { branchId, linenItemId: rr.linenItemId, type: 'LAUNDRY', quantity: rr.quantity, roomId, areaFrom: 'Regularización', areaTo: `Hab. ${room.number}`, reference: 'Regularización de registro', createdByUserId: scope.userId } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'REGULARIZACION', articleKind: 'LINEN_REUSABLE', name: nm, quantity: rr.quantity, fromLocation: 'Regularización de registro', toLocation: `Habitación ${room.number}`, reference: 'Regularización (prenda presente, sin movimiento físico)', note: ref, createdByUserId: scope.userId } });
        }
        // c) EXCESO físico → lavandería (retiro real).
        for (const rl of l.lavanderia) {
          const nm = lmBy.get(rl.linenItemId)?.name ?? 'prenda';
          const keyR = { roomId_articleKind_name: { roomId, articleKind: 'LINEN_REUSABLE', name: nm } };
          const exR = await tx.roomInventory.findUnique({ where: keyR });
          const left = (exR?.quantity ?? 0) - rl.quantity;
          if (left <= 0) await tx.roomInventory.deleteMany({ where: { roomId, articleKind: 'LINEN_REUSABLE', name: nm } });
          else await tx.roomInventory.update({ where: keyR, data: { quantity: left } });
          await tx.linenMovement.create({ data: { branchId, linenItemId: rl.linenItemId, type: 'LAUNDRY', quantity: -rl.quantity, roomId, areaFrom: `Hab. ${room.number}`, areaTo: 'Lavandería', reference: 'Exceso retirado en limpieza', createdByUserId: scope.userId } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'RECOJO', articleKind: 'LINEN_REUSABLE', name: nm, quantity: -rl.quantity, fromLocation: `Habitación ${room.number}`, toLocation: 'Recogido (lavandería)', reference: 'Exceso retirado en limpieza', note: ref, createdByUserId: scope.userId } });
        }
        // d) EXCESO fantasma → corrige registro, sin movimiento físico (no descuenta de ningún almacén).
        for (const rg of l.registro) {
          const nm = lmBy.get(rg.linenItemId)?.name ?? 'prenda';
          const keyR = { roomId_articleKind_name: { roomId, articleKind: 'LINEN_REUSABLE', name: nm } };
          const exR = await tx.roomInventory.findUnique({ where: keyR });
          const left = (exR?.quantity ?? 0) - rg.quantity;
          if (left <= 0) await tx.roomInventory.deleteMany({ where: { roomId, articleKind: 'LINEN_REUSABLE', name: nm } });
          else await tx.roomInventory.update({ where: keyR, data: { quantity: left } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'REGULARIZACION', articleKind: 'LINEN_REUSABLE', name: nm, quantity: -rg.quantity, fromLocation: `Habitación ${room.number}`, toLocation: 'Corrección de registro', reference: 'Regularización (exceso fantasma, sin movimiento físico)', note: ref, createdByUserId: scope.userId } });
        }
      }

      // 3) Amenities (comportamiento vigente, ligado a la tarea por `ref`).
      if (repoAmen.length && amenLimp) {
        const removeByName = new Map<string, number>();
        const addByProd = new Map<string, number>();
        for (const r of repoAmen) {
          const recName = pm.get(r.recogidoProductId) ?? 'amenity';
          removeByName.set(recName, (removeByName.get(recName) ?? 0) + r.quantity);
          addByProd.set(r.chosenProductId, (addByProd.get(r.chosenProductId) ?? 0) + r.quantity);
        }
        for (const [chosenId, qty] of addByProd) {
          const st = await tx.stock.findFirst({ where: { productId: chosenId, warehouseId: amenLimp.id } });
          if (!st || st.quantity < qty) throw new ValidationError(`Amenity "${pm.get(chosenId) ?? ''}" insuficiente en AMENITIES - LIMPIEZA (disp. ${st?.quantity ?? 0}).`);
          await tx.stock.update({ where: { id: st.id }, data: { quantity: { decrement: qty } } });
        }
        for (const [name, qty] of removeByName) {
          const keyR = { roomId_articleKind_name: { roomId, articleKind: 'AMENITY', name } };
          const exR = await tx.roomInventory.findUnique({ where: keyR });
          if (exR) {
            const q = Math.max(0, exR.quantity - qty);
            if (q === 0) await tx.roomInventory.deleteMany({ where: { roomId, articleKind: 'AMENITY', name } });
            else await tx.roomInventory.update({ where: keyR, data: { quantity: q } });
          }
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'RECOJO', articleKind: 'AMENITY', name, quantity: -qty, fromLocation: `Habitación ${room.number}`, toLocation: 'Recogido', reference: 'Recojo de limpieza (amenity)', note: ref, createdByUserId: scope.userId } });
        }
        for (const [chosenId, qty] of addByProd) {
          const chosenName = pm.get(chosenId) ?? 'amenity';
          const keyC = { roomId_articleKind_name: { roomId, articleKind: 'AMENITY', name: chosenName } };
          const exC = await tx.roomInventory.findUnique({ where: keyC });
          await tx.roomInventory.upsert({ where: keyC, update: { quantity: (exC?.quantity ?? 0) + qty, productId: chosenId }, create: { branchId, roomId, articleKind: 'AMENITY', name: chosenName, productId: chosenId, quantity: qty } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'REPOSICION', articleKind: 'AMENITY', name: chosenName, quantity: qty, fromLocation: 'AMENITIES - LIMPIEZA', toLocation: `Habitación ${room.number}`, reference: 'Reposición de limpieza (amenity)', note: ref, createdByUserId: scope.userId } });
        }
      }
    });
    // Doble-submit: la tarea ya estaba finalizada → no re-aplica inventario ni libera de nuevo.
    if (alreadyDone) return { ok: true, alreadyDone: true };
    void recordActivity(scope, {
      activity: 'CLEANING_FINISH', area: 'LIMPIEZA', roomId, entityId: taskId,
      reference: `Hab. ${room.number}`,
      detail: `Fin de limpieza (${task.type === 'RENOVACION' ? 'renovación' : 'check-out'}) · Hab. ${room.number}`,
      meta: { room: room.number, type: task.type },
    });

    // La tarea ya quedó DONE/APPROVED en el claim atómico (anti doble-submit).
    const problems = dto?.problems ?? [];
    if (problems.length) {
      // "No, hay problemas": UNIFICADO con "Reportar falla" de Recepción. Un Maintenance por
      // problema, con gravedad del catálogo. Solo las CRÍTICAS bloquean la habitación; las
      // leves/intermedias se registran pero dejan seguir el flujo normal (checkout/renovación).
      let hasCritical = false;
      let firstCriticalId: string | null = null;
      let idx = 0;
      for (const p of problems) {
        const snap = await resolveFaultSnapshot({
          faultTypeId: p.faultTypeId,
          category: p.category,
          categoryLabel: p.categoryLabel || p.category,
          faultLabel: p.falla || null,
          severity: p.severity,
        });
        if (snap.severity === 'CRITICA') hasCritical = true;
        const parts = [p.observacion || ''];
        if (idx === 0 && dto?.observacionesGenerales) parts.push(`Generales: ${dto.observacionesGenerales}`);
        const desc = parts.filter(Boolean).join(' · ') || null;
        const fault = await prisma.maintenance.create({
          data: {
            branchId, roomId, status: 'OPEN', createdByUserId: scope.userId,
            title: `${snap.faultLabel ?? 'Falla'} · Hab. ${room.number}`.slice(0, 150),
            description: desc,
            faultTypeId: snap.faultTypeId, category: snap.category, categoryLabel: snap.categoryLabel,
            faultLabel: snap.faultLabel, severity: snap.severity, photo: p.photo || null,
          },
        });
        waEvents.faultReported(fault, room.number, scope.userId);
        if (snap.severity === 'CRITICA' && !firstCriticalId) firstCriticalId = fault.id;
        idx += 1;
      }
      if (hasCritical) {
        // Crítica: se corta el ciclo y la habitación queda bloqueada en MANTENIMIENTO.
        await prisma.room.update({ where: { id: roomId }, data: { status: 'MAINTENANCE', blocked: true } });
        if (!room.blocked && firstCriticalId) {
          waEvents.roomMaintenance({ branchId, roomNumber: room.number, reason: 'Falla crítica reportada al finalizar la limpieza', ref: firstCriticalId, userId: scope.userId });
        }
        return { ok: true, maintenance: true };
      }
      // Sin crítica: recalcula el bloqueo (respeta críticas previas) y sigue el flujo normal.
      await recomputeRoomBlock(roomId, { userId: scope.userId });
    }
    // Renovación (el huésped sigue dentro): la habitación NO se libera, vuelve a OCUPADA
    // y se registra el progreso de la limpieza de renovación.
    if (task?.type === 'RENOVACION') {
      const activeStay = await prisma.stay.findFirst({ where: { branchId, roomId, status: 'OPEN' } });
      await prisma.room.update({ where: { id: roomId }, data: { status: 'OCCUPIED' } });
      if (activeStay) {
        await prisma.stay.update({ where: { id: activeStay.id }, data: { renewalCleaningStatus: 'NONE', renewalCleaningStep: 0, renewalCleaningDone: { increment: 1 }, cleaningRequested: false } });
      }
      return { ok: true, maintenance: false, renewal: true };
    }
    // Red de seguridad: si todavía hay una estancia ABIERTA en la habitación, el huésped NO hizo
    // check-out. No se libera (evita dejar la estancia huérfana y que se re-alquile ocupada): se
    // devuelve a OCUPADA y se cierra el ciclo de limpieza de renovación.
    const openStay = await prisma.stay.findFirst({ where: { branchId, roomId, status: 'OPEN' } });
    if (openStay) {
      await prisma.room.update({ where: { id: roomId }, data: { status: 'OCCUPIED' } });
      await prisma.stay.update({ where: { id: openStay.id }, data: { renewalCleaningStatus: 'NONE', renewalCleaningStep: 0, renewalCleaningDone: { increment: 1 }, cleaningRequested: false } });
      return { ok: true, maintenance: false, renewal: true };
    }
    // Check out → habitación disponible.
    await prisma.room.update({ where: { id: roomId }, data: { status: 'FREE' } });
    return { ok: true, maintenance: false };
  },

  // ── Turno de limpieza ──
  async shift(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shift = await prisma.cleaningShift.findFirst({ where: { branchId, userId: scope.userId, status: 'OPEN' }, orderBy: { openedAt: 'desc' } });
    // Solo cuentan las limpiezas en curso del propio usuario (no las de otros ni atascadas).
    const inProgress = await prisma.housekeepingTask.count({ where: { branchId, status: 'IN_PROGRESS', assignedToUserId: scope.userId } });
    return { shift, inProgress, canClose: inProgress === 0 };
  },

  async openShift(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const existing = await prisma.cleaningShift.findFirst({ where: { branchId, userId: scope.userId, status: 'OPEN' } });
    if (existing) return existing;
    // El turno se determina por la configuración de Horarios (Limpieza); si no hay
    // horario activo a esta hora, se usa el corte histórico (antes de las 15:00 = Mañana).
    const configured = await shiftLogsService.currentShift(branchId, 'LIMPIEZA');
    const shiftType = configured ?? (new Date().getHours() < 15 ? 'MANANA' : 'TARDE');
    return prisma.cleaningShift.create({ data: { branchId, userId: scope.userId, shiftType, status: 'OPEN' } });
  },

  async markLaundrySent(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shift = await prisma.cleaningShift.findFirst({ where: { branchId, userId: scope.userId, status: 'OPEN' } });
    if (!shift) throw new ValidationError('No hay turno abierto');
    return prisma.cleaningShift.update({ where: { id: shift.id }, data: { laundrySent: true } });
  },

  async closeShift(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shift = await prisma.cleaningShift.findFirst({ where: { branchId, userId: scope.userId, status: 'OPEN' } });
    if (!shift) throw new ValidationError('No hay turno abierto');
    const inProgress = await prisma.housekeepingTask.count({ where: { branchId, status: 'IN_PROGRESS', assignedToUserId: scope.userId } });
    if (inProgress > 0) throw new ValidationError('No puedes finalizar el turno con limpiezas en curso');
    if (!shift.laundrySent) throw new ValidationError('Debes enviar la ropa a lavandería antes de finalizar el turno');
    const closed = await prisma.cleaningShift.update({ where: { id: shift.id }, data: { status: 'CLOSED', closedAt: new Date() } });
    // Consolida la ropa del turno: lo SUMINISTRADO restante pasa a REMANENTE (NUEVO REM = REM + SUM).
    // Se llama DIRECTO (no solo dentro de recordCut) porque el guard de idempotencia de recordCut
    // puede saltarse el traspaso si ya existía un corte del día; es idempotente (SUM=0 → no-op).
    await closeLinenShiftForBranch(branchId).catch(() => undefined);
    // Graba el corte de turno (snapshot de inventario/actividad) en el historial.
    await shiftLogsService.recordCut({ branchId, role: 'LIMPIEZA', shift: shift.shiftType, auto: false, userId: scope.userId }).catch(() => undefined);
    return closed;
  },

  /** Reporte del turno/día: ropa por pisos, limpiezas y mantenimientos, ropa a lavandería. */
  async turnoReport(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const inv = await this.linenInventory(scope);
    const [cleaningsDone, maintenances, laundry] = await Promise.all([
      prisma.housekeepingTask.count({ where: { branchId, status: { in: ['DONE', 'INSPECTED'] }, completedAt: { gte: start } } }),
      prisma.maintenance.count({ where: { branchId, createdAt: { gte: start } } }),
      prisma.linenMovement.aggregate({ where: { branchId, type: 'LAUNDRY', createdAt: { gte: start } }, _sum: { quantity: true } }),
    ]);
    const totalRem = inv.floors.reduce((a, f) => a + f.rows.reduce((b, r) => b + r.rem, 0), 0);
    const totalSum = inv.floors.reduce((a, f) => a + f.rows.reduce((b, r) => b + r.sum, 0), 0);
    return {
      floors: inv.floors,
      totals: { rem: totalRem, sum: totalSum },
      cleaningsDone,
      maintenances,
      laundryItems: Math.abs(laundry._sum.quantity ?? 0),
    };
  },

  /** Conciliación de dotación BASE para el modal de finalización: por cada línea de dotación
   *  (categoría + tamaño) devuelve lo requerido, lo presente tras el recojo, el faltante/exceso,
   *  las prendas presentes (para regularizar/retirar) y las variantes del subalmacén (para reponer). */
  async reposicion(scope: RequestScope, roomId: string) {
    const branchId = requireActiveBranch(scope);
    const task = await prisma.housekeepingTask.findFirst({
      where: { branchId, roomId, status: 'IN_PROGRESS' },
      include: { linenInspections: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!task) return { lines: [], amenities: [], adicionalesRetirados: [], subalmacen: null };
    const room = await prisma.room.findUnique({ where: { id: roomId }, select: { tower: true, floor: true, roomTypeId: true } });
    // Subalmacén asignado a la habitación (por cobertura configurada, no por número).
    const floor = room ? await resolveRoomFloor(branchId, roomId, room.tower, room.floor) : null;
    const [linen, floorStock, inv, dot] = await Promise.all([
      prisma.linenItem.findMany({ where: { branchId, status: 'active' }, select: { id: true, name: true, type: true, color: true, size: true } }),
      floor ? prisma.linenStock.findMany({ where: { branchId, floor } }) : Promise.resolve([]),
      prisma.roomInventory.findMany({ where: { roomId, articleKind: 'LINEN_REUSABLE' } }),
      room?.roomTypeId ? prisma.roomTypeDotacion.findMany({ where: { branchId, roomTypeId: room.roomTypeId, articleKind: 'LINEN_REUSABLE', status: 'active' } }) : Promise.resolve([]),
    ]);
    const lmap = new Map(linen.map((l) => [l.id, l]));
    const avail = new Map(floorStock.map((s) => [s.linenItemId, s.rem + s.sum]));

    // presentAfterPickup: inventario actual por nombre menos lo recogido (topado por lo físico).
    const origByName = new Map<string, number>();
    const nameInfo = new Map<string, { linenItemId: string | null; type: string | null; size: string | null }>();
    for (const i of inv) {
      origByName.set(i.name, (origByName.get(i.name) ?? 0) + i.quantity);
      const li = i.linenItemId ? lmap.get(i.linenItemId) : undefined;
      nameInfo.set(i.name, { linenItemId: i.linenItemId, type: li?.type ?? i.name, size: li?.size ?? null });
    }
    const remainByName = new Map(origByName);
    for (const insp of task.linenInspections.filter((i) => i.linenItemId && i.pickup)) {
      const name = lmap.get(insp.linenItemId as string)?.name;
      if (!name) continue;
      const rem = remainByName.get(name) ?? 0;
      if (rem > 0) remainByName.set(name, rem - 1);
    }
    const presentByKey = new Map<string, number>();
    const itemsByKey = new Map<string, { linenItemId: string | null; name: string; quantity: number }[]>();
    for (const [name, remaining] of remainByName) {
      if (remaining <= 0) continue;
      const info = nameInfo.get(name)!;
      const k = normKey(info.type, info.size);
      presentByKey.set(k, (presentByKey.get(k) ?? 0) + remaining);
      const arr = itemsByKey.get(k) ?? [];
      arr.push({ linenItemId: info.linenItemId, name, quantity: remaining });
      itemsByKey.set(k, arr);
    }

    // Una línea POR CADA línea de dotación BASE (categoría + tamaño). El modal obliga a dejar
    // cada una EXACTAMENTE en su dotación (reponer faltante / retirar exceso) antes de finalizar.
    const requiredByKey = new Map<string, { required: number; category: string; size: string | null }>();
    for (const d of dot) {
      const k = normKey(d.name, d.size);
      const cur = requiredByKey.get(k);
      requiredByKey.set(k, { required: (cur?.required ?? 0) + d.baseQty, category: d.name, size: d.size ?? null });
    }
    const lines = [...requiredByKey.entries()].map(([k, meta]) => {
      const present = presentByKey.get(k) ?? 0;
      const sameCat = linen.filter((l) => normKey(l.type, l.size) === k);
      const variants = sameCat
        .filter((l) => (avail.get(l.id) ?? 0) > 0)
        .map((l) => ({ linenItemId: l.id, name: l.name, size: l.size, color: l.color, available: avail.get(l.id) ?? 0 }))
        .sort((a, b) => a.name.localeCompare(b.name));
      // Catálogo completo de la categoría (con o sin stock) para el selector de REGULARIZACIÓN
      // (la prenda ya está físicamente; no sale del subalmacén).
      const catalog = sameCat.map((l) => ({ linenItemId: l.id, name: l.name })).sort((a, b) => a.name.localeCompare(b.name));
      return {
        key: k, category: meta.category, size: meta.size, required: meta.required,
        presentAfterPickup: present,
        shortfall: Math.max(0, meta.required - present), excess: Math.max(0, present - meta.required),
        currentItems: itemsByKey.get(k) ?? [], variants, catalog,
      };
    }).sort((a, b) => a.category.localeCompare(b.category));

    // ── Amenities: UNA FILA POR UNIDAD RETIRADA (pickup=true), conservando la IDENTIDAD de cada
    // amenity BASE. NO se agrupa por categoría ni se colapsa a una variante: dos amenities distintos
    // (aunque compartan categoría) producen DOS filas distintas. Sin CAMBIAR: se repone el mismo producto.
    const amenInsp = task.linenInspections.filter((i) => !i.linenItemId && i.note && i.pickup); // note = productId
    let amenities: Record<string, unknown>[] = [];
    if (amenInsp.length) {
      const amenLimp = await prisma.warehouse.findFirst({ where: { branchId, type: 'AMENITIES', name: 'AMENITIES - LIMPIEZA' } });
      const [prodsAll, amenStock] = await Promise.all([
        prisma.product.findMany({ where: { branchId }, select: { id: true, name: true, categoryId: true, category: { select: { name: true } } } }),
        amenLimp ? prisma.stock.findMany({ where: { warehouseId: amenLimp.id, quantity: { gt: 0 } } }) : Promise.resolve([]),
      ]);
      const pmap = new Map(prodsAll.map((p) => [p.id, p]));
      const stockAvail = new Map(amenStock.map((s) => [s.productId, s.quantity]));
      amenities = amenInsp.map((i) => {
        const pid = i.note as string;
        const p = pmap.get(pid);
        return {
          recogidoProductId: pid,
          recogidoName: p?.name ?? i.description,
          category: p?.category?.name ?? 'Amenities',
          quantity: 1, // 1 unidad = 1 fila
          variants: [], // amenities no se cambian: se repone exactamente el mismo producto BASE
          name: p?.name ?? i.description, code: pid.slice(-7).toUpperCase(), type: 'AMENITY',
          cant: 1, mantiene: false, available: stockAvail.get(pid) ?? 0,
          motivo: 'Reponer desde AMENITIES - LIMPIEZA',
        };
      });
    }
    // ADICIONALES retirados: se muestran como información (se retiran, NO se reponen). El inventario
    // los quita en finish() a partir de las inspecciones pickup; aquí no generan fila de reposición.
    const adicionalesRetirados = task.linenInspections
      .filter((i) => i.linenItemId && i.pickup && i.origin === 'ADICIONAL' && lmap.get(i.linenItemId)?.type !== 'AMENITY')
      .map((i) => {
        const li = lmap.get(i.linenItemId as string);
        return { recogidoLinenItemId: i.linenItemId, name: li?.name ?? i.description, category: li?.type ?? null, size: li?.size ?? null };
      });
    return { lines, amenities, adicionalesRetirados, subalmacen: floor };
  },

  /** Inicia una revisión periódica: pone la habitación EN REVISIÓN y arranca el cronómetro. */
  async startRevision(scope: RequestScope, roomId: string) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findUnique({ where: { id: roomId } });
    if (!room || room.branchId !== branchId) throw new ValidationError('Habitación no encontrada');
    if (room.status === 'OCCUPIED') throw new ValidationError('No se puede revisar una habitación ocupada');
    // Marca de inicio: una revisión PENDING (su createdAt es el inicio del cronómetro).
    const existing = await prisma.revision.findFirst({ where: { branchId, roomId, status: 'PENDING' } });
    if (!existing) await prisma.revision.create({ data: { branchId, roomId, status: 'PENDING', createdByUserId: scope.userId } });
    await prisma.room.update({ where: { id: roomId }, data: { status: 'REVISION' } });
    return { ok: true };
  },

  /** Revisión periódica de una habitación (acciones, tipo de falla, observaciones, foto). */
  async revisionPeriodica(scope: RequestScope, dto: RevisionDto) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findUnique({ where: { id: dto.roomId } });
    if (!room || room.branchId !== branchId) throw new ValidationError('Habitación no encontrada');
    // notes es NVARCHAR(1000): no guardamos la foto base64 (desborda) — solo una marca; observaciones acotadas.
    const detail = JSON.stringify({
      tipoFalla: (dto.tipoFalla || '').slice(0, 300) || null,
      acciones: dto.acciones,
      observaciones: (dto.observaciones || '').slice(0, 300) || null,
      hasPhoto: !!dto.photo,
    });
    // Si había una revisión en curso (PENDING, iniciada con play), se finaliza esa; si no, se crea.
    // La foto (data URL base64) se guarda en su propia columna NVARCHAR(MAX); solo si llega una.
    const photo = dto.photo && dto.photo.startsWith('data:image') ? dto.photo : undefined;
    const pending = await prisma.revision.findFirst({ where: { branchId, roomId: dto.roomId, status: 'PENDING' } });
    const rev = pending
      ? await prisma.revision.update({ where: { id: pending.id }, data: { status: dto.status, notes: detail, createdByUserId: scope.userId, ...(photo ? { photo } : {}) } })
      : await prisma.revision.create({ data: { branchId, roomId: dto.roomId, status: dto.status, notes: detail, createdByUserId: scope.userId, photo } });
    // "Todo OK" certifica la habitación → Disponible (salvo que esté ocupada).
    // Con observación → queda en MAINTENANCE para que se resuelva la falla.
    if (room.status !== 'OCCUPIED') {
      await prisma.room.update({ where: { id: dto.roomId }, data: { status: dto.status === 'OK' ? 'FREE' : 'MAINTENANCE' } });
    }
    return { id: rev.id };
  },

  /** Historial de revisiones de una habitación (detalle enriquecido para el modal de historial). */
  async revisions(scope: RequestScope, roomId?: string) {
    const branchId = requireActiveBranch(scope);
    const rows = await prisma.revision.findMany({ where: { branchId, ...(roomId ? { roomId } : {}) }, orderBy: { createdAt: 'desc' }, take: 100 });
    const roomIds = [...new Set(rows.map((r) => r.roomId))];
    const [rooms, users] = await Promise.all([
      prisma.room.findMany({ where: { id: { in: roomIds } }, select: { id: true, number: true } }),
      prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdByUserId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }),
    ]);
    const rmap = new Map(rooms.map((r) => [r.id, r.number]));
    const umap = new Map(users.map((u) => [u.id, u.name]));
    // Categorías consideradas críticas (resaltan con badge "Crítico").
    const CRITICAL_CATS = ['ELECTRICIDAD', 'BAÑO', 'BANO', 'PLOMERÍA', 'PLOMERIA', 'ARTEFACTOS', 'PUERTA'];
    const turnoOf = (d: Date): string => { const h = d.getHours(); return h >= 7 && h < 15 ? 'M' : h >= 15 && h < 23 ? 'T' : 'N'; };
    return rows.map((r) => {
      let detail: { tipoFalla?: string | null; acciones?: string[]; observaciones?: string | null; hasPhoto?: boolean } = {};
      try { detail = r.notes ? JSON.parse(r.notes) : {}; } catch { detail = { observaciones: r.notes }; }
      // Fallas: "CATEGORÍA: descripción · CATEGORÍA2: descripción2"
      const fallas = (detail.tipoFalla || '')
        .split('·')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const i = part.indexOf(':');
          const category = (i >= 0 ? part.slice(0, i) : 'GENERAL').trim();
          const description = (i >= 0 ? part.slice(i + 1) : part).trim();
          const critical = CRITICAL_CATS.some((c) => category.toUpperCase().includes(c));
          return { category, description, critical };
        });
      const acciones = detail.acciones ?? [];
      const finished = r.status !== 'PENDING';
      const minutes = finished ? Math.max(0, Math.round((r.updatedAt.getTime() - r.createdAt.getTime()) / 60_000)) : Math.round((Date.now() - r.createdAt.getTime()) / 60_000);
      return {
        id: r.id,
        room: rmap.get(r.roomId) ?? '—',
        status: r.status,
        estado: r.status === 'OK' ? 'Bueno' : r.status === 'ISSUE' ? 'Intermedio' : 'En curso',
        tipo: acciones.length ? 'Periódico' : 'Preventivo',
        turno: turnoOf(r.createdAt),
        collaborator: r.createdByUserId ? (umap.get(r.createdByUserId) ?? '—') : '—',
        minutes,
        createdAt: r.createdAt,
        finishedAt: finished ? r.updatedAt : null,
        tipoFalla: detail.tipoFalla ?? null,
        acciones,
        observaciones: detail.observaciones ?? null,
        hasPhoto: !!detail.hasPhoto || !!r.photo,
        photo: r.photo ?? null,
        fallas,
      };
    });
  },

  /** Tabla "Revisiones de Mantenimiento": una fila por habitación con su última revisión. */
  async maintenanceRevisions(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [rooms, revisions] = await Promise.all([
      prisma.room.findMany({ where: { branchId }, include: { roomType: { select: { name: true } } }, orderBy: [{ floor: 'asc' }, { number: 'asc' }] }),
      prisma.revision.findMany({ where: { branchId }, orderBy: { createdAt: 'desc' } }),
    ]);
    const userIds = [...new Set(revisions.map((r) => r.createdByUserId).filter((x): x is string => !!x))];
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
    const umap = new Map(users.map((u) => [u.id, u.name]));
    // Última revisión por habitación.
    const lastByRoom = new Map<string, (typeof revisions)[number]>();
    for (const r of revisions) if (!lastByRoom.has(r.roomId)) lastByRoom.set(r.roomId, r);

    const turno = (d: Date): string => {
      const h = d.getHours();
      if (h >= 7 && h < 15) return 'M';
      if (h >= 15 && h < 23) return 'T';
      return 'N';
    };

    return rooms.map((room) => {
      const rev = lastByRoom.get(room.id);
      let obs: string | null = null;
      if (rev?.notes) {
        try { obs = (JSON.parse(rev.notes) as { observaciones?: string | null }).observaciones ?? null; } catch { obs = rev.notes; }
      }
      const date = rev?.createdAt ?? null;
      return {
        roomId: room.id,
        number: room.number,
        floor: room.floor,
        typeName: room.roomType.name,
        occupied: room.status === 'OCCUPIED',
        date,
        turno: date ? turno(date) : '-',
        collaborator: rev?.createdByUserId ? (umap.get(rev.createdByUserId) ?? '-') : '-',
        minutes: date ? Math.floor((Date.now() - date.getTime()) / 60_000) : null,
        tipo: rev ? (rev.status === 'ISSUE' ? 'Acción Periódica' : 'Preventivo') : 'Preventivo',
        observacion: obs,
        status: rev?.status ?? 'PENDING',
      };
    });
  },

  /** Movimientos de inventario de ropa (Reposición/Entrada/Salida) para la tabla de Limpieza. */
  async linenMovements(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const moves = await prisma.linenMovement.findMany({
      where: { branchId },
      include: { linenItem: { select: { name: true, type: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const roomIds = [...new Set(moves.map((m) => m.roomId).filter((x): x is string => !!x))];
    const userIds = [...new Set(moves.map((m) => m.createdByUserId).filter((x): x is string => !!x))];
    const [rooms, users] = await Promise.all([
      prisma.room.findMany({ where: { id: { in: roomIds } }, select: { id: true, number: true } }),
      prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    ]);
    const rmap = new Map(rooms.map((r) => [r.id, r.number]));
    const umap = new Map(users.map((u) => [u.id, u.name]));

    // Etiqueta y áreas por tipo (cuando no vienen en el registro).
    const meta = (m: (typeof moves)[number]): { label: string; tone: string; from: string; to: string } => {
      const piso = m.floor ? `Limpieza P${m.floor}` : 'Limpieza';
      switch (m.type) {
        case 'TRANSFER':
          return { label: 'Entrada', tone: 'in', from: m.areaFrom ?? 'Almacén de Ropa', to: m.areaTo ?? piso };
        case 'SUPPLY':
          return { label: 'Reposición', tone: 'repo', from: m.areaFrom ?? piso, to: m.areaTo ?? 'Habitaciones' };
        case 'LAUNDRY':
          return { label: 'Salida', tone: 'out', from: m.areaFrom ?? 'Limpieza', to: m.areaTo ?? 'Lavandería' };
        case 'PICKUP':
          return { label: 'Entrada', tone: 'in', from: m.areaFrom ?? 'Habitaciones', to: m.areaTo ?? piso };
        case 'REQUEST':
          return { label: 'Solicitud', tone: 'req', from: piso, to: m.areaTo ?? 'Almacén de Ropa' };
        default:
          return { label: 'Ajuste', tone: 'adj', from: m.areaFrom ?? piso, to: m.areaTo ?? piso };
      }
    };

    return moves.map((m) => {
      const x = meta(m);
      return {
        id: m.id,
        article: m.linenItem.name,
        articleType: m.linenItem.type,
        type: m.type,
        label: x.label,
        tone: x.tone,
        quantity: m.quantity,
        room: m.roomId ? (rmap.get(m.roomId) ?? '—') : '—',
        floor: m.floor,
        areaFrom: x.from,
        areaTo: x.to,
        reference: m.reference,
        createdAt: m.createdAt,
        user: m.createdByUserId ? (umap.get(m.createdByUserId) ?? '—') : '—',
      };
    });
  },

  /**
   * Historial de Limpieza agrupado por turno (Mañana/Tarde/Noche).
   * Una fila por tarea de limpieza finalizada (Check Out / Pernocta) y por suministro
   * entregado (Suministro). Incluye recogidos/dejados/repuestos de ropa y adicionales.
   */
  async history(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [tasks, rooms, supplies] = await Promise.all([
      prisma.housekeepingTask.findMany({
        where: { branchId, status: { in: ['DONE', 'INSPECTED'] }, completedAt: { not: null } },
        include: { linenInspections: true },
        orderBy: { completedAt: 'desc' },
        take: 500,
      }),
      prisma.room.findMany({ where: { branchId }, select: { id: true, number: true, floor: true } }),
      prisma.roomSupply.findMany({ where: { branchId, status: 'DELIVERED' }, orderBy: { deliveredAt: 'desc' }, take: 500 }),
    ]);
    const rmap = new Map(rooms.map((r) => [r.id, r]));
    // REPUESTOS reales: la variante efectivamente repuesta (la elegida con CAMBIAR), tomada de los
    // movimientos REPOSICION de la habitación en la ventana de la limpieza. NO se copia la lista de
    // recogidos. Se asocia por habitación + hora de finalización (finish() crea el movimiento junto
    // con completedAt). Para limpiezas antiguas sin movimientos en la ventana, el historial usa el
    // fallback (recogidos BASE) para no vaciar el historial existente.
    const completedTasks = tasks.filter((t) => t.completedAt);
    const minCompleted = completedTasks.length ? new Date(Math.min(...completedTasks.map((t) => t.completedAt!.getTime())) - 60 * 1000) : null;
    const repoMovs = minCompleted
      ? await prisma.roomInventoryMovement.findMany({ where: { branchId, type: 'REPOSICION', articleKind: 'LINEN_REUSABLE', createdAt: { gte: minCompleted } }, select: { roomId: true, name: true, quantity: true, createdAt: true, note: true } })
      : [];
    // REPUESTOS por tarea: enlace EXACTO por `note = task:<id>` (los movimientos nuevos lo llevan).
    // Para limpiezas antiguas sin enlace se usa la ventana de tiempo SOLO sobre movimientos sin note,
    // evitando la atribución cruzada entre limpiezas cercanas de la misma habitación.
    const repoForTask = (t: (typeof tasks)[number]): { name: string; units: number }[] | null => {
      if (!t.completedAt) return null;
      const refTask = `task:${t.id}`;
      let ms = repoMovs.filter((m) => m.note === refTask);
      if (!ms.length) {
        const lo = t.completedAt.getTime() - 60 * 1000;
        const hi = t.completedAt.getTime() + 5 * 60 * 1000;
        ms = repoMovs.filter((m) => !m.note && m.roomId === t.roomId && m.createdAt.getTime() >= lo && m.createdAt.getTime() <= hi);
      }
      if (!ms.length) return null;
      const agg = new Map<string, number>();
      for (const m of ms) agg.set(m.name, (agg.get(m.name) ?? 0) + m.quantity);
      return [...agg].map(([name, units]) => ({ name, units }));
    };
    const userIds = [...new Set([...tasks.map((t) => t.assignedToUserId), ...supplies.map((s) => s.createdByUserId), ...supplies.map((s) => s.deliveredByUserId)].filter((x): x is string => !!x))];
    // Prendas realmente entregadas por variante (deliveredJson) o, si no existe, el concepto+cantidad.
    const deliveredItems = (s: (typeof supplies)[number]): { name: string; units: number }[] => {
      if (s.deliveredJson) { try { const arr = JSON.parse(s.deliveredJson) as { name: string; qty: number }[]; if (Array.isArray(arr) && arr.length) return arr.map((x) => ({ name: x.name, units: x.qty })); } catch { /* usar fallback */ } }
      return [{ name: s.description, units: s.quantity }];
    };
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
    const umap = new Map(users.map((u) => [u.id, u.name]));

    const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const dateLabel = (d: Date) => `${DAYS[d.getDay()]}, ${d.getDate()} de ${MONTHS[d.getMonth()]} de ${d.getFullYear()}`;
    const dateKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const turnoOf = (d: Date): { key: string; label: string; hours: string; order: number } => {
      const h = d.getHours();
      if (h >= 7 && h < 15) return { key: 'M', label: 'Mañana', hours: '07:00 - 15:00', order: 0 };
      if (h >= 15 && h < 23) return { key: 'T', label: 'Tarde', hours: '15:00 - 23:00', order: 1 };
      return { key: 'N', label: 'Noche', hours: '23:00 - 07:00', order: 2 };
    };
    // El turno NOCHE (23:00–07:00) cruza medianoche: una limpieza de 00:00–06:59 pertenece al DÍA
    // ANTERIOR (el turno que empezó a las 23:00). Devuelve la fecha de negocio para agrupar/etiquetar.
    const anchorOf = (d: Date): Date => {
      if (d.getHours() < 7) { const a = new Date(d); a.setDate(a.getDate() - 1); return a; }
      return d;
    };
    const groupCount = (arr: { description: string }[]) => {
      const m = new Map<string, number>();
      for (const i of arr) m.set(i.description, (m.get(i.description) ?? 0) + 1);
      return [...m].map(([name, units]) => ({ name, units }));
    };
    const LIMIT_MIN = 30; // límite de duración antes de marcar "Excedido"

    type Row = ReturnType<typeof rowFrom> | ReturnType<typeof supplyRow>;
    const matchedSupplyIds = new Set<string>();

    function rowFrom(t: (typeof tasks)[number]) {
      const r = rmap.get(t.roomId)!;
      const recogidasInsp = t.linenInspections.filter((i) => i.pickup);
      const dejadasInsp = t.linenInspections.filter((i) => !i.pickup);
      // RECOGIDOS conservando el origen: BASE vs ADICIONAL (no se funden aunque compartan nombre).
      const recogidos = groupCount(recogidasInsp);
      const recogidosBase = groupCount(recogidasInsp.filter((i) => i.origin !== 'ADICIONAL'));
      const recogidosAdicional = groupCount(recogidasInsp.filter((i) => i.origin === 'ADICIONAL'));
      // REPUESTOS: variantes realmente repuestas (movimientos de la tarea). Para limpiezas antiguas
      // sin enlace a la tarea, se conserva el comportamiento previo (una limpia por cada recogido BASE).
      const repuestos = repoForTask(t) ?? recogidosBase;
      const winStart = t.createdAt.getTime() - 60 * 60 * 1000;
      const winEnd = (t.completedAt?.getTime() ?? Date.now()) + 60 * 60 * 1000;
      const adic = supplies.filter((s) => s.roomId === t.roomId && s.deliveredAt && s.deliveredAt.getTime() >= winStart && s.deliveredAt.getTime() <= winEnd);
      adic.forEach((s) => matchedSupplyIds.add(s.id));
      // El TIPO refleja la INTERVENCIÓN de limpieza (fijada al iniciar), NO la tarifa/modalidad.
      // CHECK OUT: limpieza tras la salida → la habitación quedó Disponible (estadía corta o pernocta).
      // RENOVACIÓN: limpieza durante la estadía (el huésped siguió dentro) → la habitación siguió Ocupada.
      const tipo = t.type === 'RENOVACION' ? 'RENOVACION' : 'CHECKOUT';
      const estadoFinal = tipo === 'CHECKOUT' ? 'Disponible' : 'Ocupada';
      const durationMinutes = t.completedAt ? Math.max(0, Math.round((t.completedAt.getTime() - t.createdAt.getTime()) / 60000)) : 0;
      return {
        id: t.id, kind: 'TASK', dateTime: t.createdAt, fin: t.completedAt, roomNumber: r.number, floor: r.floor, tipo, estadoFinal,
        estado: 'Finalizado', durationMinutes, excedido: durationMinutes > LIMIT_MIN,
        recogidos, recogidosBase, recogidosAdicional, dejados: groupCount(dejadasInsp), repuestos,
        adicionales: adic.flatMap((a) => deliveredItems(a).map((d) => ({ name: d.name, units: d.units, cortesia: a.courtesy }))),
        extra: adic.reduce((n, a) => n + a.quantity, 0),
        user: t.assignedToUserId ? (umap.get(t.assignedToUserId) ?? '—') : '—',
      };
    }
    function supplyRow(s: (typeof supplies)[number]) {
      const r = rmap.get(s.roomId);
      return {
        id: s.id, kind: 'SUPPLY', dateTime: s.deliveredAt ?? s.createdAt, fin: s.deliveredAt ?? s.createdAt,
        roomNumber: r?.number ?? '—', floor: r?.floor ?? null, tipo: 'ADICIONAL', estadoFinal: 'Ocupada',
        estado: 'Finalizado', durationMinutes: 0, excedido: false,
        recogidos: [] as { name: string; units: number }[], recogidosBase: [] as { name: string; units: number }[], recogidosAdicional: [] as { name: string; units: number }[], dejados: [] as { name: string; units: number }[], repuestos: [] as { name: string; units: number }[],
        adicionales: deliveredItems(s).map((d) => ({ name: d.name, units: d.units, cortesia: s.courtesy })),
        extra: s.quantity,
        user: s.deliveredByUserId ? (umap.get(s.deliveredByUserId) ?? '—') : (s.createdByUserId ? (umap.get(s.createdByUserId) ?? '—') : '—'),
      };
    }

    const rows: Row[] = tasks.filter((t) => rmap.has(t.roomId)).map(rowFrom);
    // Suministros entregados que no quedaron como adicionales de una tarea → fila SUMINISTRO propia.
    for (const s of supplies) if (!matchedSupplyIds.has(s.id)) rows.push(supplyRow(s));

    // Agrupar por turno (fecha + Mañana/Tarde/Noche)
    const shiftMap = new Map<string, { dateISO: string; dateLabel: string; turnoKey: string; turnoLabel: string; hours: string; sortAt: number; rows: Row[] }>();
    for (const row of rows) {
      const d = row.dateTime;
      const t = turnoOf(d);
      const a = anchorOf(d); // fecha de negocio (día anterior si es NOCHE de madrugada)
      const key = `${dateKey(a)}|${t.key}`;
      if (!shiftMap.has(key)) {
        shiftMap.set(key, { dateISO: a.toISOString(), dateLabel: dateLabel(a), turnoKey: t.key, turnoLabel: t.label, hours: t.hours, sortAt: new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime() + t.order, rows: [] });
      }
      shiftMap.get(key)!.rows.push(row);
    }
    const shifts = [...shiftMap.values()]
      .sort((a, b) => b.sortAt - a.sortAt)
      .map((s) => ({ ...s, count: s.rows.length, rows: s.rows.sort((a, b) => b.dateTime.getTime() - a.dateTime.getTime()) }));
    return shifts;
  },

  /**
   * Reporte por Turno (uno por turno de limpieza, navegable). Cuenta limpiezas y
   * mantenimientos del turno y agrega la ropa recolectada (Toallas/Sábanas/Edredones)
   * en BASE/EXTRAS + ROBADAS/MANCHADAS, con detalle por artículo.
   */
  async shiftReport(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shifts = await prisma.cleaningShift.findMany({ where: { branchId }, orderBy: { openedAt: 'desc' }, take: 60 });
    if (!shifts.length) return [];
    const userIds = [...new Set(shifts.map((s) => s.userId))];
    const [users, linenItems] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      prisma.linenItem.findMany({ where: { branchId }, select: { id: true, type: true, name: true } }),
    ]);
    const umap = new Map(users.map((u) => [u.id, u.name]));
    const itemById = new Map(linenItems.map((i) => [i.id, i]));
    const dateLabel = (d: Date) => `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}/${d.getFullYear()}`;
    const CATS = [{ key: 'TOALLA', label: 'Toallas' }, { key: 'SABANA', label: 'Sábanas' }, { key: 'EDREDON', label: 'Edredones' }, { key: 'FUNDA', label: 'Fundas' }];
    const catOf = (type: string, name: string): string => {
      if (CATS.some((c) => c.key === type)) return type;
      const n = `${type} ${name}`.toUpperCase();
      if (n.includes('TOALLA')) return 'TOALLA';
      if (n.includes('SABANA') || n.includes('SÁBANA')) return 'SABANA';
      if (n.includes('EDRED')) return 'EDREDON';
      if (n.includes('FUNDA')) return 'FUNDA';
      return 'TOALLA';
    };

    const reports = [];
    for (const shift of shifts) {
      const start = shift.openedAt;
      const end = shift.closedAt ?? new Date();
      const [tasks, maintenances, supplies] = await Promise.all([
        prisma.housekeepingTask.findMany({ where: { branchId, status: { in: ['DONE', 'INSPECTED'] }, completedAt: { gte: start, lte: end } }, include: { linenInspections: true } }),
        prisma.maintenance.count({ where: { branchId, createdAt: { gte: start, lte: end } } }),
        prisma.roomSupply.findMany({ where: { branchId, status: 'DELIVERED', deliveredAt: { gte: start, lte: end } } }),
      ]);

      // Acumulador por artículo: estandar(OK), manchada(DETERIORADA), robperd(ROBADA), extras(suministros).
      const art = new Map<string, { name: string; cat: string; estandar: number; manchada: number; robperd: number; extras: number }>();
      const ensure = (key: string, name: string, cat: string) => {
        if (!art.has(key)) art.set(key, { name, cat, estandar: 0, manchada: 0, robperd: 0, extras: 0 });
        return art.get(key)!;
      };
      for (const t of tasks) {
        for (const insp of t.linenInspections) {
          if (!insp.pickup) continue;
          const li = insp.linenItemId ? itemById.get(insp.linenItemId) : undefined;
          const name = (li?.name ?? insp.description ?? 'Otro').toUpperCase();
          const cat = catOf(li?.type ?? '', name);
          const a = ensure(name, name, cat);
          if (insp.state === 'DETERIORADA') a.manchada += 1;
          else if (insp.state === 'ROBADA') a.robperd += 1;
          else a.estandar += 1;
        }
      }
      for (const s of supplies) {
        const li = linenItems.find((i) => s.description.toUpperCase().includes(i.name.toUpperCase()) || i.name.toUpperCase().includes(s.description.toUpperCase()));
        const name = (li?.name ?? s.description).toUpperCase();
        const cat = catOf(li?.type ?? '', name);
        ensure(name, name, cat).extras += s.quantity;
      }

      const byArticle = [...art.values()]
        .map((a) => ({ name: a.name, cat: a.cat, estandar: a.estandar, manchada: a.manchada, extras: a.extras, robperd: a.robperd, total: a.estandar + a.extras + a.manchada - a.robperd }))
        .filter((a) => a.estandar || a.manchada || a.extras || a.robperd)
        .sort((x, y) => x.name.localeCompare(y.name));

      const categories = CATS.map((c) => {
        const items = byArticle.filter((a) => a.cat === c.key);
        const base = items.reduce((n, a) => n + a.estandar, 0);
        const extras = items.reduce((n, a) => n + a.extras, 0);
        const manchada = items.reduce((n, a) => n + a.manchada, 0);
        const robada = items.reduce((n, a) => n + a.robperd, 0);
        return { key: c.key, label: c.label, base, extras, manchada, robada, total: base + extras };
      });
      const robadas = byArticle.reduce((n, a) => n + a.robperd, 0);
      const manchadas = byArticle.reduce((n, a) => n + a.manchada, 0);
      // Lote a lavandería: base + extras + manchada de Toallas/Sábanas/Edredones (las robadas no se envían).
      const laundryTotal = categories.filter((c) => c.key !== 'FUNDA').reduce((n, c) => n + c.base + c.extras + c.manchada, 0);

      reports.push({
        id: shift.id,
        shiftType: shift.shiftType,
        turnoLabel: shift.shiftType === 'MANANA' ? 'Turno Mañana' : 'Turno Tarde',
        dateISO: shift.openedAt.toISOString(),
        dateLabel: dateLabel(shift.openedAt),
        userName: umap.get(shift.userId) ?? '—',
        openedAt: shift.openedAt,
        closedAt: shift.closedAt,
        status: shift.status,
        laundrySent: shift.laundrySent,
        activities: { cleanings: tasks.length, maintenances },
        ropa: { categories, robadas, manchadas, byArticle },
        laundryTotal,
      });
    }
    return reports;
  },

  /** Inventario de ropa por pisos: REM (remanente) y SUM (suministrado) por tipo/ítem. */
  async linenInventory(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [items, stocks, area] = await Promise.all([
      prisma.linenItem.findMany({ where: { branchId, status: 'active' }, orderBy: [{ type: 'asc' }, { name: 'asc' }] }),
      prisma.linenStock.findMany({ where: { branchId, floor: { not: 'ALMACEN' } } }),
      // Los "pisos/torres" derivan de los subalmacenes configurados del almacén ROPA - LIMPIEZA.
      prisma.area.findFirst({ where: { branchId, type: 'ROPA', managesSubwarehouses: true }, include: { subWarehouses: { where: { status: 'active' }, select: { name: true } } } }),
    ]);
    const subNames = area?.subWarehouses.map((s) => s.name) ?? [];
    // Subalmacenes configurados (aunque estén vacíos) + cualquier ubicación con stock (legado).
    const floors = [...new Set([...subNames, ...stocks.map((s) => s.floor)])].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    const key = (li: string, f: string) => `${li}|${f}`;
    const stockMap = new Map(stocks.map((s) => [key(s.linenItemId, s.floor), s]));
    return {
      floors: floors.map((floor) => ({
        floor,
        rows: items.map((it) => {
          const s = stockMap.get(key(it.id, floor));
          return { linenItemId: it.id, type: it.type, name: it.name, color: it.color, rem: s?.rem ?? 0, sum: s?.sum ?? 0 };
        }),
      })),
    };
  },

  /**
   * Amenities de limpieza (solo lectura): stock del almacén AMENITIES - LIMPIEZA (el que se
   * abastece desde el ALMACEN AMENITIES general). NO muestra el almacén general: aquí solo
   * se ven las cantidades suministradas en físico al personal de limpieza.
   */
  async amenitiesInventory(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const wh = await prisma.warehouse.findFirst({ where: { branchId, type: 'AMENITIES', name: 'AMENITIES - LIMPIEZA' } });
    if (!wh) return { warehouse: null, items: [] };
    const stocks = await prisma.stock.findMany({ where: { warehouseId: wh.id }, orderBy: { updatedAt: 'desc' } });
    const products = await prisma.product.findMany({ where: { id: { in: stocks.map((s) => s.productId) } }, select: { id: true, name: true, sku: true } });
    const pmap = new Map(products.map((p) => [p.id, p]));
    const items = stocks
      .map((s) => ({ productId: s.productId, name: pmap.get(s.productId)?.name ?? '—', code: pmap.get(s.productId)?.sku ?? null, quantity: s.quantity }))
      .filter((i) => i.name !== '—')
      .sort((a, b) => a.name.localeCompare(b.name));
    return { warehouse: wh.name, items };
  },

  /** Solicita ropa al almacén/administrador (queda como movimiento REQUEST pendiente). */
  async requestLinen(scope: RequestScope, dto: RequestLinenDto) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    for (const i of dto.items) {
      await prisma.linenMovement.create({
        data: { branchId, linenItemId: i.linenItemId, type: 'REQUEST', quantity: i.quantity, floor: i.floor, reference: 'Solicitud de limpieza', createdByUserId: scope.userId },
      });
    }
    // Aviso al administrador por WhatsApp (best-effort; requiere notify.adminPhone configurado).
    const names = new Map(
      (await prisma.linenItem.findMany({ where: { id: { in: dto.items.map((i) => i.linenItemId) } }, select: { id: true, name: true } }))
        .map((x) => [x.id, x.name] as const),
    );
    const list = dto.items.map((i) => `• ${i.quantity}× ${names.get(i.linenItemId) ?? 'ítem'} (piso ${i.floor})`).join('\n');
    waEvents.notify('PRODUCT_REQUEST', {
      branchId,
      sourceRef: `linen:${scope.userId}:${Date.now()}`,
      userId: scope.userId,
      vars: { source: 'Limpieza (ropa)', items_list: list, notes: '' },
    });
    return { requested: dto.items.length };
  },

  /** Envía prenda manchada/deteriorada a lavandería (descuenta del remanente). */
  async sendToLaundry(scope: RequestScope, dto: LaundryDto) {
    await requireOpenCleaningShift(scope);
    const branchId = requireActiveBranch(scope);
    const stock = await prisma.linenStock.findUnique({ where: { linenItemId_floor: { linenItemId: dto.linenItemId, floor: dto.floor } } });
    if (!stock || stock.branchId !== branchId) throw new ValidationError('No hay stock de esa prenda en el piso');
    // Consume del disponible (REM + SUM), descontando primero de SUM (turno actual).
    await prisma.$transaction(async (tx) => {
      await consumeFloorTx(tx, dto.linenItemId, dto.floor, dto.quantity);
      await tx.linenMovement.create({ data: { branchId, linenItemId: dto.linenItemId, type: 'LAUNDRY', quantity: -dto.quantity, floor: dto.floor, reference: dto.reason || 'Manchada/Deteriorada', createdByUserId: scope.userId } });
    });
    return { ok: true };
  },
};
