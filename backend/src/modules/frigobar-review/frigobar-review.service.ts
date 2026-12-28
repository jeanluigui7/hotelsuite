import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ValidationError, NotFoundError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { requireCleaningShiftIfCleaner } from '../../shared/cleaning-shift';
import { prisma } from '../../config/prisma';
import { productWarehouses } from '../../shared/product-kardex';
import { recordActivity } from '../activity-log/activity.emitter';

const round2 = (n: number): number => Math.round(n * 100) / 100;

export const submitReviewSchema = z.object({
  lines: z.array(z.object({ productId: z.string().min(1), foundQty: z.coerce.number().int().min(0) })).min(1),
  origin: z.enum(['RECEPCION', 'HOUSEKEEPING']).default('RECEPCION'),
  note: z.string().max(300).optional().or(z.literal('')),
});
export type SubmitReviewDto = z.infer<typeof submitReviewSchema>;

/** Transferencia interna: saca producto del frigobar de la habitación hacia un almacén. */
export const frigoTransferSchema = z.object({
  destino: z.enum(['RECEPCION', 'LIMPIEZA']),
  // Token idempotente del cliente: evita que una reimpresión genere una transferencia duplicada.
  opToken: z.string().min(6).max(100),
  lines: z.array(z.object({ productId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).min(1).max(100),
});
export type FrigoTransferDto = z.infer<typeof frigoTransferSchema>;

// Reposición parcial: se repone desde UN almacén (Recepción o Limpieza) lo que haya disponible.
// Lo que no se logra reponer queda pendiente por línea; la habitación NO se bloquea.
export const repositionSchema = z.object({
  origin: z.enum(['RECEPCION', 'LIMPIEZA']).default('RECEPCION'),
  lines: z.array(z.object({ productId: z.string().min(1), quantity: z.coerce.number().int().min(1) })).min(1).max(100),
  // Token idempotente opcional del cliente: un doble clic / reintento no repone dos veces.
  opToken: z.string().min(6).max(100).optional(),
});
export type RepositionDto = z.infer<typeof repositionSchema>;

/** Estancia + habitación (valida sucursal y frigobar activo). */
async function stayRoom(scope: RequestScope, stayId: string) {
  const branchId = requireActiveBranch(scope);
  const stay = await prisma.stay.findUnique({ where: { id: stayId } });
  if (!stay || stay.branchId !== branchId) throw new NotFoundError('Estancia no encontrada');
  const room = await prisma.room.findUnique({ where: { id: stay.roomId }, select: { id: true, number: true, roomTypeId: true, frigobarEnabled: true } });
  return { branchId, stay, room };
}

type Db = Prisma.TransactionClient;
type FrigoLocation = 'FRIGOBAR' | 'BANDEJA';

/** Producto del frigobar de una habitación: Dotación Base del tipo ∪ filas reales de RoomInventory. */
interface FrigoItemState {
  productId: string;
  name: string; // nombre vigente del producto (fallback: nombre de la dotación / fila)
  rowId: string | null; // fila RoomInventory existente (null = solo en la base, stock 0)
  rowName: string | null; // nombre con el que está guardada la fila (clave única de RoomInventory)
  baseQty: number; // 0 si el producto no está en la Dotación Base del tipo
  quantity: number; // stock ACTUAL en la habitación
  location: FrigoLocation;
}
interface FrigoRoomState {
  items: FrigoItemState[]; // con productId (base + filas)
  orphanRows: { id: string; name: string; quantity: number }[]; // filas sin productId (legado)
  hasRows: boolean; // la habitación tuvo alguna fila de frigobar (dotada al menos una vez)
}

const locOf = (size: string | null | undefined): FrigoLocation => ((size || 'FRIGOBAR').toUpperCase() === 'BANDEJA' ? 'BANDEJA' : 'FRIGOBAR');
const gapOf = (i: FrigoItemState): number => Math.max(0, i.baseQty - i.quantity);

/**
 * Estado del frigobar por habitación: fusiona la Dotación Base ACTIVA del tipo de habitación
 * (RoomTypeDotacion FRIGOBAR, por productId) con las filas reales de RoomInventory. Un producto de
 * la base sin fila aparece con stock 0 (nunca "desaparece"). El pendiente de reposición de cada
 * producto es max(0, base − actual); el consumo ya bajó RoomInventory, así que no se cuenta dos veces.
 */
async function loadFrigoState(db: Db, branchId: string, rooms: { id: string; roomTypeId: string }[]): Promise<Map<string, FrigoRoomState>> {
  const out = new Map<string, FrigoRoomState>();
  if (!rooms.length) return out;
  const typeIds = [...new Set(rooms.map((r) => r.roomTypeId))];
  const [dot, inv] = await Promise.all([
    db.roomTypeDotacion.findMany({
      where: { branchId, roomTypeId: { in: typeIds }, articleKind: 'FRIGOBAR', status: 'active', productId: { not: null } },
      select: { roomTypeId: true, productId: true, name: true, size: true, baseQty: true },
    }),
    db.roomInventory.findMany({ where: { roomId: { in: rooms.map((r) => r.id) }, articleKind: 'FRIGOBAR' }, select: { id: true, roomId: true, productId: true, name: true, quantity: true }, orderBy: { createdAt: 'asc' } }),
  ]);
  const pids = [...new Set([...dot.map((d) => d.productId), ...inv.map((i) => i.productId)].filter((x): x is string => !!x))];
  const prods = pids.length ? await db.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true } }) : [];
  const pname = new Map(prods.map((p) => [p.id, p.name]));
  for (const room of rooms) {
    const items = new Map<string, FrigoItemState>();
    for (const d of dot) {
      if (d.roomTypeId !== room.roomTypeId || !d.productId) continue;
      const ex = items.get(d.productId);
      if (ex) { ex.baseQty += d.baseQty; continue; }
      items.set(d.productId, { productId: d.productId, name: pname.get(d.productId) ?? d.name, rowId: null, rowName: null, baseQty: d.baseQty, quantity: 0, location: locOf(d.size) });
    }
    const rows = inv.filter((i) => i.roomId === room.id);
    const orphanRows: FrigoRoomState['orphanRows'] = [];
    for (const r of rows) {
      if (!r.productId) { orphanRows.push({ id: r.id, name: r.name, quantity: r.quantity }); continue; }
      const ex = items.get(r.productId);
      if (ex) {
        ex.quantity += r.quantity;
        if (!ex.rowId) { ex.rowId = r.id; ex.rowName = r.name; }
      } else {
        items.set(r.productId, { productId: r.productId, name: pname.get(r.productId) ?? r.name, rowId: r.id, rowName: r.name, baseQty: 0, quantity: r.quantity, location: 'FRIGOBAR' });
      }
    }
    out.set(room.id, { items: [...items.values()], orphanRows, hasRows: rows.length > 0 });
  }
  return out;
}

export const frigobarReviewService = {
  /** Datos para el modal de revisión: dotación actual del frigobar (RoomInventory FRIGOBAR) + precios. */
  async start(scope: RequestScope, stayId: string) {
    const { branchId, room } = await stayRoom(scope, stayId);
    if (!room?.frigobarEnabled) throw new ValidationError('Esta habitación no tiene frigobar activo.');
    // Base del tipo ∪ filas reales: un producto de la base con stock 0 sigue apareciendo (esperado 0,
    // por lo que no puede generar consumo). Ubicación (FRIGOBAR|BANDEJA) = campo `size` de la base.
    const state = (await loadFrigoState(prisma, branchId, [room])).get(room.id);
    const items = state?.items ?? [];
    const pids = items.map((i) => i.productId);
    const prods = pids.length ? await prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true, salePrice: true, imageUrl: true, sku: true } }) : [];
    const pmap = new Map(prods.map((p) => [p.id, p]));
    const lines = items.map((i) => ({
      productId: i.productId,
      name: i.name,
      code: pmap.get(i.productId)?.sku ?? '',
      imageUrl: pmap.get(i.productId)?.imageUrl ?? null,
      location: i.location,
      expectedQty: i.quantity,
      baseQty: i.baseQty,
      unitPrice: Number(pmap.get(i.productId)?.salePrice ?? 0),
    }));
    // Orden por CÓDIGO (no alfabético) dentro de cada sección; el frontend agrupa BANDEJA/FRIGOBAR preservando este orden.
    lines.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' }));
    return { room: { id: room.id, number: room.number }, lines };
  },

  /** Stock ACTUAL del frigobar de una habitación (solo lectura; para la card de la habitación, todos los usuarios). */
  async roomStock(scope: RequestScope, roomId: string) {
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findFirst({ where: { id: roomId, branchId }, select: { id: true, number: true, roomTypeId: true, frigobarEnabled: true } });
    if (!room) throw new ValidationError('Habitación no encontrada');
    // Base del tipo ∪ filas reales: los productos de la Dotación Base se muestran aunque estén en 0.
    const state = (await loadFrigoState(prisma, branchId, [room])).get(room.id) ?? { items: [], orphanRows: [], hasRows: false };
    const pids = state.items.map((i) => i.productId);
    const [prods, occupied, whRecepcion, whsProducts] = await Promise.all([
      pids.length ? prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true, salePrice: true, imageUrl: true, sku: true, receptionEnabled: true, frigobarEnabled: true } }) : Promise.resolve([]),
      prisma.stay.findFirst({ where: { branchId, roomId: room.id, status: 'OPEN' }, select: { id: true } }),
      prisma.warehouse.findFirst({ where: { branchId, type: 'RECEPTION' }, select: { id: true, name: true } }),
      productWarehouses(branchId),
    ]);
    const pmap = new Map(prods.map((p) => [p.id, p]));
    // Pendiente solo si la habitación ya fue dotada alguna vez (si nunca lo fue, corresponde «Primera Dotación»).
    const countsPending = room.frigobarEnabled && state.hasRows;
    const items = [
      ...state.items.map((i) => ({
        productId: i.productId as string | null,
        name: i.name,
        code: pmap.get(i.productId)?.sku ?? '',
        imageUrl: pmap.get(i.productId)?.imageUrl ?? null,
        location: i.location as string,
        quantity: i.quantity,
        baseQty: i.baseQty,
        pendingQty: countsPending ? gapOf(i) : 0,
        unitPrice: Number(pmap.get(i.productId)?.salePrice ?? 0),
        // Elegibilidad del producto para cada almacén destino (para la transferencia interna).
        receptionEnabled: !!pmap.get(i.productId)?.receptionEnabled,
        frigobarEnabled: !!pmap.get(i.productId)?.frigobarEnabled,
      })),
      // Filas legadas sin producto vinculado: se muestran tal cual (no transferibles ni reponibles).
      ...state.orphanRows.map((r) => ({
        productId: null as string | null, name: r.name, code: '', imageUrl: null, location: 'FRIGOBAR', quantity: r.quantity,
        baseQty: 0, pendingQty: 0, unitPrice: 0, receptionEnabled: false, frigobarEnabled: false,
      })),
    ];
    items.sort((a, b) => (a.location === b.location ? a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' }) : a.location === 'BANDEJA' ? -1 : 1));
    const totalUnits = items.reduce((s, i) => s + i.quantity, 0);
    const pendingUnits = items.reduce((s, i) => s + i.pendingQty, 0);
    return {
      room: { id: room.id, number: room.number, frigobarEnabled: room.frigobarEnabled },
      items,
      totalUnits,
      pendingUnits, // faltante total vs Dotación Base (para habilitar «Reponer»)
      occupied: !!occupied, // habitación ocupada → no se permite transferir hacia afuera
      warehouses: {
        recepcion: whRecepcion ? { id: whRecepcion.id, name: whRecepcion.name } : null,
        limpieza: whsProducts.limpieza ? { id: whsProducts.limpieza.id, name: whsProducts.limpieza.name } : null,
      },
    };
  },

  /**
   * TRANSFERENCIA INTERNA: saca producto del frigobar de una habitación y lo acredita a un
   * almacén (Productos Recepción o Productos Limpieza). NO es consumo ni venta: baja el
   * RoomInventory FRIGOBAR, sube el Stock del almacén y deja kardex + log de habitación.
   * El faltante de reposición queda implícito (Dotación Base − stock actual) y lo restaura
   * cualquier reposición. Idempotente por `opToken` (una reimpresión no duplica).
   */
  async transferOut(scope: RequestScope, roomId: string, dto: FrigoTransferDto) {
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findFirst({ where: { id: roomId, branchId }, select: { id: true, number: true, frigobarEnabled: true } });
    if (!room) throw new ValidationError('Habitación no encontrada');
    if (!room.frigobarEnabled) throw new ValidationError('La habitación no tiene frigobar habilitado.');
    // No transferir desde una habitación ocupada (hay huésped con el frigobar en uso).
    const occupied = await prisma.stay.findFirst({ where: { branchId, roomId, status: 'OPEN' }, select: { id: true } });
    if (occupied) throw new ValidationError('No se puede transferir desde el frigobar de una habitación ocupada.');
    // Almacén destino.
    const wh = await this.originWarehouse(branchId, dto.destino);
    if (!wh) throw new ValidationError(`No existe el almacén de destino (${dto.destino === 'RECEPCION' ? 'Productos Recepción' : 'Productos Limpieza'}).`);
    // Idempotencia: si ya se registró esta operación (mismo opToken), no la repite.
    const already = await prisma.roomInventoryMovement.findFirst({ where: { branchId, roomId, note: dto.opToken } , select: { id: true } });
    if (already) return { ok: true, duplicated: true, moved: 0, lines: [] as { name: string; qty: number }[], warehouse: wh.name };
    const pids = dto.lines.map((l) => l.productId);
    const prods = await prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true, receptionEnabled: true, frigobarEnabled: true } });
    const pmap = new Map(prods.map((p) => [p.id, p]));
    const moved: { name: string; qty: number }[] = [];
    await prisma.$transaction(async (tx) => {
      for (const l of dto.lines) {
        const p = pmap.get(l.productId);
        if (!p) throw new ValidationError('Producto no encontrado.');
        // Validar que el producto esté habilitado para el almacén de destino.
        if (dto.destino === 'RECEPCION' && !p.receptionEnabled) throw new ValidationError(`"${p.name}" no está habilitado para el almacén de Recepción.`);
        if (dto.destino === 'LIMPIEZA' && !p.frigobarEnabled) throw new ValidationError(`"${p.name}" no está habilitado para el almacén de Limpieza.`);
        // Origen: frigobar de la habitación. Se ubica la fila por producto (y, como respaldo, por la
        // clave única por NOMBRE) para no fallar si el producto fue renombrado tras la dotación.
        const ex = (await tx.roomInventory.findFirst({ where: { roomId, articleKind: 'FRIGOBAR', productId: l.productId }, orderBy: { quantity: 'desc' } }))
          ?? (await tx.roomInventory.findUnique({ where: { roomId_articleKind_name: { roomId, articleKind: 'FRIGOBAR', name: p.name } } }));
        const cur = ex?.quantity ?? 0;
        if (!ex || cur < l.quantity) throw new ValidationError(`Stock insuficiente de "${p.name}" en el frigobar (disponible ${cur}).`);
        // La fila NUNCA se elimina (aunque quede en 0): el producto sigue siendo parte del frigobar
        // y su faltante (Dotación Base − stock actual) queda pendiente de reposición.
        const upd = await tx.roomInventory.updateMany({ where: { id: ex.id, quantity: { gte: l.quantity } }, data: { quantity: { decrement: l.quantity } } });
        if (upd.count === 0) throw new ValidationError(`Stock insuficiente de "${p.name}" en el frigobar (disponible ${cur}).`);
        // Destino: sube el stock del almacén + kardex de productos (ingreso por transferencia).
        await tx.stock.upsert({
          where: { productId_warehouseId: { productId: l.productId, warehouseId: wh.id } },
          update: { quantity: { increment: l.quantity } },
          create: { productId: l.productId, warehouseId: wh.id, quantity: l.quantity },
        });
        await tx.inventoryMovement.create({ data: { branchId, productId: l.productId, warehouseId: wh.id, type: 'IN', adjustType: 'TRANSFER', quantity: l.quantity, roomId, reference: `Transferencia interna Frigobar Hab. ${room.number} → ${wh.name}`, createdByUserId: scope.userId } });
        // Log de la habitación (saldo corrido se calcula al listar el historial). note = opToken (idempotencia).
        await tx.roomInventoryMovement.create({ data: { branchId, roomId, type: 'TRANSFER', articleKind: 'FRIGOBAR', name: ex.name, quantity: -l.quantity, fromLocation: `Habitación ${room.number}`, toLocation: wh.name, reference: 'Transferencia interna', note: dto.opToken, createdByUserId: scope.userId } });
        moved.push({ name: p.name, qty: l.quantity });
      }
    });
    await prisma.printJob.create({ data: { branchId, type: 'TRANSFERENCIA', title: `Transferencia interna frigobar Hab. ${room.number} → ${wh.name}`, payload: JSON.stringify({ room: room.number, destino: wh.name, items: moved }), status: 'PENDING' } });
    void recordActivity(scope, {
      activity: 'FRIGOBAR', area: 'INVENTARIO', roomId, reference: `Hab. ${room.number} → ${wh.name}`,
      detail: `Transferencia interna de frigobar · ${moved.map((m) => `${m.qty} ${m.name}`).join(', ')}`,
      meta: { frigobarTransfer: true, destino: dto.destino, warehouse: wh.name, items: moved },
    });
    return { ok: true, duplicated: false, moved: moved.reduce((s, m) => s + m.qty, 0), lines: moved, warehouse: wh.name };
  },

  /** Historial de movimientos del frigobar de una habitación (con saldo corrido por producto). */
  async roomHistory(scope: RequestScope, roomId: string) {
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findFirst({ where: { id: roomId, branchId }, select: { id: true, number: true } });
    if (!room) throw new ValidationError('Habitación no encontrada');
    const movs = await prisma.roomInventoryMovement.findMany({
      where: { branchId, roomId, articleKind: 'FRIGOBAR' },
      orderBy: { createdAt: 'asc' },
      take: 1000,
    });
    const uids = [...new Set(movs.map((m) => m.createdByUserId).filter((x): x is string => !!x))];
    const users = uids.length ? await prisma.user.findMany({ where: { id: { in: uids } }, select: { id: true, name: true } }) : [];
    const um = new Map(users.map((u) => [u.id, u.name]));
    // Saldo corrido por nombre de producto (ascendente), luego se devuelve descendente.
    const running = new Map<string, number>();
    const TYPE_LABEL: Record<string, string> = { ROOM_LOAD: 'Dotación', REPOSICION: 'Reposición', CONSUMO: 'Consumo', TRANSFER: 'Transferencia', ADJUST_POS: 'Ajuste +', ADJUST_NEG: 'Ajuste −' };
    const rows = movs.map((m) => {
      const before = running.get(m.name) ?? 0;
      const after = before + m.quantity;
      running.set(m.name, after);
      return {
        id: m.id,
        createdAt: m.createdAt,
        user: m.createdByUserId ? um.get(m.createdByUserId) ?? '—' : '—',
        product: m.name,
        quantity: m.quantity,
        from: m.fromLocation ?? '—',
        to: m.toLocation ?? '—',
        type: m.type,
        typeLabel: TYPE_LABEL[m.type] ?? m.type,
        stockBefore: before,
        stockAfter: after,
      };
    });
    rows.reverse(); // más reciente primero
    return { room: { id: room.id, number: room.number }, movements: rows };
  },

  /** Registra la revisión: lo faltante (dotación − contado) = consumido → descuenta el frigobar de la
   *  habitación y crea el cargo (venta OPEN ligada a la estancia). Deja reposición pendiente. */
  async submit(scope: RequestScope, stayId: string, dto: SubmitReviewDto) {
    const { branchId, room } = await stayRoom(scope, stayId);
    if (!room?.frigobarEnabled) throw new ValidationError('Esta habitación no tiene frigobar activo.');
    // Mismo universo que el modal: Dotación Base del tipo ∪ filas reales. Un producto de la base sin
    // fila (stock 0) tiene esperado 0 → nunca genera consumo falso.
    const state = (await loadFrigoState(prisma, branchId, [room])).get(room.id);
    const invByProd = new Map((state?.items ?? []).map((i) => [i.productId, i]));
    const pids = [...invByProd.keys()];
    const prods = pids.length ? await prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, name: true, salePrice: true } }) : [];
    const pmap = new Map(prods.map((p) => [p.id, p]));

    const lines = dto.lines
      .filter((l) => invByProd.has(l.productId))
      .map((l) => {
        const row = invByProd.get(l.productId)!;
        const expected = row.quantity;
        const found = Math.max(0, Math.min(l.foundQty, expected));
        const consumed = expected - found;
        const unitPrice = Number(pmap.get(l.productId)?.salePrice ?? 0);
        return { productId: l.productId, name: row.name, rowId: row.rowId, rowName: row.rowName, expected, found, consumed, unitPrice, amount: round2(consumed * unitPrice) };
      });
    const consumedLines = lines.filter((l) => l.consumed > 0);
    const consumedTotal = round2(consumedLines.reduce((a, l) => a + l.amount, 0));
    const now = new Date();

    const reviewId = await prisma.$transaction(async (tx) => {
      let saleId: string | null = null;
      if (consumedTotal > 0) {
        // Cargo del consumo: venta OPEN ligada a la estancia (aparece en el folio y la paga /stays/:id/pay).
        const sale = await tx.sale.create({
          data: {
            branchId, stayId, status: 'OPEN', total: consumedTotal, createdByUserId: scope.userId,
            items: { create: consumedLines.map((l) => ({ productId: l.productId, description: `Frigobar: ${l.name}`, quantity: l.consumed, unitPrice: l.unitPrice, subtotal: l.amount })) },
          },
        });
        saleId = sale.id;
        // Descuenta el frigobar de la habitación (lo consumido sale).
        for (const l of consumedLines) {
          // consumed > 0 implica stock > 0, es decir, la fila existe (rowId). La fila queda en 0, no se borra.
          const ex = l.rowId ? await tx.roomInventory.findUnique({ where: { id: l.rowId } }) : null;
          const left = Math.max(0, (ex?.quantity ?? 0) - l.consumed);
          if (ex) await tx.roomInventory.update({ where: { id: ex.id }, data: { quantity: left } });
          await tx.roomInventoryMovement.create({ data: { branchId, roomId: room.id, type: 'CONSUMO', articleKind: 'FRIGOBAR', name: l.rowName ?? l.name, quantity: -l.consumed, fromLocation: `Habitación ${room.number}`, toLocation: 'Consumo huésped', reference: 'Consumo de frigobar', createdByUserId: scope.userId } });
        }
      }
      const review = await tx.frigobarReview.create({
        data: {
          branchId, stayId, roomId: room.id, status: consumedTotal > 0 ? 'CHARGED' : 'REVIEWED', origin: dto.origin,
          reviewedByUserId: scope.userId, reviewedAt: now, saleId, consumedTotal, repositionPending: consumedTotal > 0,
          lines: { create: lines.map((l) => ({ productId: l.productId, name: l.name, expectedQty: l.expected, foundQty: l.found, consumedQty: l.consumed, unitPrice: l.unitPrice, amount: l.amount })) },
        },
      });
      return review.id;
    });

    void recordActivity(scope, {
      activity: 'FRIGOBAR', area: 'VENTAS', roomId: room.id, entityId: stayId,
      reference: `Hab. ${room.number}`,
      detail: consumedTotal > 0 ? `Frigobar revisado · consumo S/ ${consumedTotal.toFixed(2)} (${consumedLines.length} ítem(s))` : 'Frigobar revisado · sin consumo',
      meta: { stayId, consumedTotal, items: consumedLines.map((l) => ({ name: l.name, qty: l.consumed })) },
    });
    return { reviewId, consumedTotal };
  },

  /** Resuelve el almacén origen: RECEPCION = almacén de Recepción (tipo RECEPTION, el de
   *  /operations/inventario-recepcion); LIMPIEZA = Productos Limpieza. */
  async originWarehouse(branchId: string, origin: 'RECEPCION' | 'LIMPIEZA') {
    if (origin === 'LIMPIEZA') return (await productWarehouses(branchId)).limpieza;
    return prisma.warehouse.findFirst({ where: { branchId, type: 'RECEPTION' }, select: { id: true, name: true } });
  },

  /**
   * Trazabilidad del CONSUMO cobrado: revisiones con líneas consumidas aún no repuestas (más antigua
   * primero) + lo no repuesto agregado por producto. Solo auditoría: el pendiente operativo de
   * reposición (cards, Housekeeping, folio) es Dotación Base − stock actual (`pendingRepositionByRoom`).
   */
  async roomPendingReviews(branchId: string, roomId: string) {
    const reviews = await prisma.frigobarReview.findMany({
      where: { branchId, roomId, repositionPending: true },
      include: { lines: true },
      orderBy: { createdAt: 'asc' },
    });
    const agg = new Map<string, { productId: string | null; name: string; pendingQty: number }>();
    for (const rv of reviews) {
      for (const l of rv.lines) {
        const pend = Math.max(0, l.consumedQty - l.repositionedQty);
        if (pend <= 0) continue;
        const key = l.productId ?? `name:${l.name}`;
        const cur = agg.get(key);
        if (cur) cur.pendingQty += pend;
        else agg.set(key, { productId: l.productId, name: l.name, pendingQty: pend });
      }
    }
    return { reviews, pending: [...agg.values()].filter((p) => p.pendingQty > 0) };
  },

  /**
   * Datos para el modal de reposición POR HABITACIÓN: por cada producto de la Dotación Base, el
   * faltante = max(0, base − stock actual) (cubre consumo, transferencias internas y cualquier otra
   * salida, sin doble conteo) + disponibilidad en AMBOS almacenes (Recepción/Limpieza) para los badges.
   * No requiere revisión ni estancia (la habitación puede estar libre).
   */
  async roomRepositionStart(scope: RequestScope, roomId: string) {
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findFirst({ where: { id: roomId, branchId }, select: { id: true, number: true, roomTypeId: true, frigobarEnabled: true } });
    if (!room) throw new NotFoundError('Habitación no encontrada');
    if (!room.frigobarEnabled) throw new ValidationError('La habitación no tiene frigobar habilitado.');
    const [recepcion, { limpieza }, stateMap, oldest] = await Promise.all([
      prisma.warehouse.findFirst({ where: { branchId, type: 'RECEPTION' }, select: { id: true, name: true } }),
      productWarehouses(branchId),
      loadFrigoState(prisma, branchId, [room]),
      prisma.frigobarReview.findFirst({ where: { branchId, roomId: room.id, repositionPending: true }, orderBy: { createdAt: 'asc' }, select: { id: true } }),
    ]);
    const state = stateMap.get(room.id);
    const pendingItems = state?.hasRows ? state.items.filter((i) => gapOf(i) > 0) : [];
    const pids = pendingItems.map((i) => i.productId);
    const whIds = [recepcion?.id, limpieza?.id].filter((x): x is string => !!x);
    const [prods, stocks] = await Promise.all([
      pids.length ? prisma.product.findMany({ where: { id: { in: pids }, branchId }, select: { id: true, imageUrl: true, sku: true } }) : Promise.resolve([]),
      pids.length && whIds.length
        ? prisma.stock.findMany({ where: { productId: { in: pids }, warehouseId: { in: whIds } }, select: { productId: true, warehouseId: true, quantity: true } })
        : Promise.resolve([]),
    ]);
    const pmap = new Map(prods.map((p) => [p.id, p]));
    const availOf = (pid: string, whId?: string | null) => (whId ? Math.max(0, stocks.find((s) => s.productId === pid && s.warehouseId === whId)?.quantity ?? 0) : 0);
    const lines = pendingItems
      .map((i) => ({
        productId: i.productId,
        name: i.name,
        code: pmap.get(i.productId)?.sku ?? '',
        imageUrl: pmap.get(i.productId)?.imageUrl ?? null,
        location: i.location,
        baseQty: i.baseQty,
        currentQty: i.quantity,
        pendingQty: gapOf(i),
        availRecepcion: availOf(i.productId, recepcion?.id),
        availLimpieza: availOf(i.productId, limpieza?.id),
      }))
      .sort((a, b) => (a.location === b.location ? a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' }) : a.location === 'BANDEJA' ? -1 : 1));
    return {
      reviewId: oldest?.id ?? null,
      room: { id: room.id, number: room.number },
      warehouses: { recepcion: recepcion ? { id: recepcion.id, name: recepcion.name } : null, limpieza: limpieza ? { id: limpieza.id, name: limpieza.name } : null },
      lines,
    };
  },

  /** Compatibilidad: modal de reposición abierto desde una revisión → mismo cálculo por habitación. */
  async repositionStart(scope: RequestScope, reviewId: string) {
    const branchId = requireActiveBranch(scope);
    const review = await prisma.frigobarReview.findUnique({ where: { id: reviewId }, select: { id: true, branchId: true, roomId: true } });
    if (!review || review.branchId !== branchId) throw new NotFoundError('Revisión no encontrada');
    const data = await this.roomRepositionStart(scope, review.roomId);
    return { ...data, reviewId: review.id };
  },

  /**
   * Reposición PARCIAL del frigobar de una habitación desde un almacén (Recepción o Limpieza).
   * Por producto repone hasta min(pedido, base − actual, stock disponible del almacén); lo que falte
   * queda pendiente (NO bloquea la habitación). Registra: Stock −, RoomInventory +, movimiento de
   * habitación REPOSICION y AJUSTE «Transferencia interna» (InventoryMovement TRANSFER negativo con
   * roomId; no es venta ni toca caja). Para mantener coherente la trazabilidad del consumo cobrado,
   * lo repuesto también avanza `repositionedQty` de las líneas de revisión abiertas (más antigua
   * primero) y apaga `repositionPending` cuando la revisión queda cubierta.
   * Idempotente por `opToken` (si se envía).
   */
  async repositionRoom(scope: RequestScope, roomId: string, dto: RepositionDto) {
    await requireCleaningShiftIfCleaner(scope);
    const branchId = requireActiveBranch(scope);
    const room = await prisma.room.findFirst({ where: { id: roomId, branchId }, select: { id: true, number: true, roomTypeId: true, frigobarEnabled: true } });
    if (!room) throw new NotFoundError('Habitación no encontrada');
    if (!room.frigobarEnabled) throw new ValidationError('La habitación no tiene frigobar habilitado.');
    const wh = await this.originWarehouse(branchId, dto.origin);
    if (!wh) throw new ValidationError(`No existe el almacén ${dto.origin === 'LIMPIEZA' ? 'Productos Limpieza' : 'Productos Recepción'} para reponer.`);
    const originLabel = dto.origin === 'LIMPIEZA' ? 'Productos Limpieza' : 'Productos Recepción';
    const pendingOf = (st: FrigoRoomState | undefined) =>
      (st?.hasRows ? st.items : []).filter((i) => gapOf(i) > 0).map((i) => ({ name: i.name, qty: gapOf(i) }));

    // Idempotencia: misma operación (opToken) ya registrada → no repone de nuevo.
    if (dto.opToken) {
      const already = await prisma.roomInventoryMovement.findFirst({ where: { branchId, roomId: room.id, type: 'REPOSICION', note: dto.opToken }, select: { id: true } });
      if (already) {
        const pendiente = pendingOf((await loadFrigoState(prisma, branchId, [room])).get(room.id));
        return { ok: true, duplicated: true, repuesto: [] as { name: string; qty: number }[], pendiente, repositionPending: pendiente.length > 0 };
      }
    }
    const pre = (await loadFrigoState(prisma, branchId, [room])).get(room.id);
    if (!pendingOf(pre).length) throw new ValidationError('El frigobar de esta habitación no tiene reposición pendiente.');

    const now = new Date();
    const done: { name: string; qty: number }[] = [];
    let entityStayId = '';
    let after: FrigoRoomState | undefined;
    await prisma.$transaction(async (tx) => {
      // Estado fresco dentro de la transacción: el tope (base − actual) se calcula sobre datos vigentes.
      const state = (await loadFrigoState(tx, branchId, [room])).get(room.id);
      const byProd = new Map((state?.items ?? []).map((i) => [i.productId, i]));
      const openReviews = await tx.frigobarReview.findMany({ where: { branchId, roomId: room.id, repositionPending: true }, include: { lines: true }, orderBy: { createdAt: 'asc' } });
      entityStayId = openReviews[0]?.stayId ?? '';
      const touched = new Set<string>();
      for (const req of dto.lines) {
        const it = byProd.get(req.productId);
        if (!it) continue;
        const gap = gapOf(it);
        if (gap <= 0) continue;
        const st = await tx.stock.findFirst({ where: { productId: req.productId, warehouseId: wh.id } });
        const avail = Math.max(0, st?.quantity ?? 0);
        const qty = Math.min(Math.max(0, Math.floor(req.quantity)), gap, avail);
        if (!st || qty <= 0) continue;
        // Descuenta el almacén origen (guardado contra carreras: nunca deja stock negativo).
        const dec = await tx.stock.updateMany({ where: { id: st.id, quantity: { gte: qty } }, data: { quantity: { decrement: qty } } });
        if (dec.count === 0) throw new ValidationError(`Stock insuficiente de "${it.name}" en ${originLabel}.`);
        // Frigobar de la habitación: sube la fila existente (aunque esté en 0) o la crea.
        let rowName = it.rowName ?? it.name;
        if (it.rowId) {
          await tx.roomInventory.update({ where: { id: it.rowId }, data: { quantity: { increment: qty }, productId: req.productId } });
        } else {
          const key = { roomId_articleKind_name: { roomId: room.id, articleKind: 'FRIGOBAR', name: it.name } };
          const row = await tx.roomInventory.upsert({ where: key, update: { quantity: { increment: qty }, productId: req.productId }, create: { branchId, roomId: room.id, articleKind: 'FRIGOBAR', name: it.name, productId: req.productId, quantity: qty } });
          it.rowId = row.id; it.rowName = row.name; rowName = row.name;
        }
        it.quantity += qty;
        await tx.roomInventoryMovement.create({ data: { branchId, roomId: room.id, type: 'REPOSICION', articleKind: 'FRIGOBAR', name: rowName, quantity: qty, fromLocation: originLabel, toLocation: `Habitación ${room.number}`, reference: 'Reposición de frigobar', note: dto.opToken ?? null, createdByUserId: scope.userId } });
        // AJUSTE «Transferencia interna»: baja el stock del almacén origen sin cruzarse con ventas ni caja.
        await tx.inventoryMovement.create({ data: { branchId, productId: req.productId, warehouseId: wh.id, type: 'TRANSFER', adjustType: 'TRANSFER', quantity: -qty, reference: `Reposición frigobar Hab. ${room.number}`, roomId: room.id, createdByUserId: scope.userId } });
        // Trazabilidad del consumo cobrado: drena las líneas de revisión abiertas (más antigua primero).
        let left = qty;
        for (const rv of openReviews) {
          for (const l of rv.lines) {
            if (left <= 0) break;
            if (l.productId !== req.productId) continue;
            const linePending = l.consumedQty - l.repositionedQty;
            if (linePending <= 0) continue;
            const a = Math.min(left, linePending);
            await tx.frigobarReviewLine.update({ where: { id: l.id }, data: { repositionedQty: l.repositionedQty + a } });
            l.repositionedQty += a;
            left -= a;
            touched.add(rv.id);
          }
          if (left <= 0) break;
        }
        const ex = done.find((d) => d.name === it.name);
        if (ex) ex.qty += qty; else done.push({ name: it.name, qty });
      }
      // Recalcula el flag de cada revisión tocada (sin reiniciar nada: solo refleja lo que quedó).
      for (const rv of openReviews) {
        if (!touched.has(rv.id)) continue;
        const stillPending = rv.lines.some((l) => l.consumedQty - l.repositionedQty > 0);
        await tx.frigobarReview.update({ where: { id: rv.id }, data: { repositionPending: stillPending, repositionDoneAt: stillPending ? null : (rv.repositionDoneAt ?? now) } });
      }
      after = state;
    });

    // Pendiente restante de la habitación (base − actual) tras la reposición.
    const pendingLeft = pendingOf(after);
    if (done.length) {
      // Ticket de reposición para la cola de impresión (QZ / navegador).
      await prisma.printJob.create({
        data: { branchId, type: 'REPOSICION', title: `Reposición frigobar Hab. ${room.number} (${done.length} ítems)`, payload: JSON.stringify({ room: room.number, origin: originLabel, items: done }), status: 'PENDING' },
      });
      void recordActivity(scope, {
        activity: 'FRIGOBAR', area: 'INVENTARIO', roomId: room.id, entityId: entityStayId, reference: `Hab. ${room.number}`,
        detail: `Frigobar repuesto desde ${originLabel} · ${done.length} ítem(s)${pendingLeft.length ? ` · ${pendingLeft.length} pendiente(s)` : ''}`,
        meta: { reposition: true, origin: dto.origin, done, pendingLeft },
      });
    }
    return { ok: true, duplicated: false, repuesto: done, pendiente: pendingLeft, repositionPending: pendingLeft.length > 0 };
  },

  /** Compatibilidad: reposición enviada desde una revisión → misma lógica por habitación. */
  async reposition(scope: RequestScope, reviewId: string, dto: RepositionDto) {
    const branchId = requireActiveBranch(scope);
    const entry = await prisma.frigobarReview.findUnique({ where: { id: reviewId }, select: { id: true, branchId: true, roomId: true } });
    if (!entry || entry.branchId !== branchId) throw new NotFoundError('Revisión no encontrada');
    return this.repositionRoom(scope, entry.roomId, dto);
  },

  /**
   * Reposiciones de frigobar pendientes por habitación (card «FRIGOBAR INCOMPLETO» del rack, bloque
   * «Reponer» de Housekeeping). Pendiente = por producto de la Dotación Base, max(0, base − actual),
   * para toda habitación con frigobar activo que ya fue dotada. Cubre consumo y transferencias sin
   * doble conteo. `reviewId` = revisión con reposición pendiente más antigua (o null si el faltante no
   * proviene de un consumo, p. ej. una transferencia interna); el modal puede abrirse por habitación.
   */
  async pendingRepositionByRoom(branchId: string, roomIds: string[]) {
    const map = new Map<string, { roomId: string; reviewId: string | null; stayId: string | null; pending: { productId: string; name: string; qty: number }[] }>();
    if (!roomIds.length) return map;
    const rooms = await prisma.room.findMany({ where: { branchId, id: { in: roomIds }, frigobarEnabled: true }, select: { id: true, roomTypeId: true } });
    if (!rooms.length) return map;
    const [states, reviews] = await Promise.all([
      loadFrigoState(prisma, branchId, rooms),
      prisma.frigobarReview.findMany({
        where: { branchId, roomId: { in: rooms.map((r) => r.id) }, repositionPending: true },
        select: { id: true, roomId: true, stayId: true },
        orderBy: { createdAt: 'asc' }, // más antigua primero: fija el reviewId de entrada
      }),
    ]);
    const oldestByRoom = new Map<string, { id: string; stayId: string }>();
    for (const rv of reviews) if (!oldestByRoom.has(rv.roomId)) oldestByRoom.set(rv.roomId, { id: rv.id, stayId: rv.stayId });
    for (const room of rooms) {
      const st = states.get(room.id);
      if (!st?.hasRows) continue; // nunca dotada → corresponde «Primera Dotación», no reposición
      const pending = st.items
        .filter((i) => gapOf(i) > 0)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map((i) => ({ productId: i.productId, name: i.name, qty: gapOf(i) }));
      if (!pending.length) continue;
      const rv = oldestByRoom.get(room.id);
      map.set(room.id, { roomId: room.id, reviewId: rv?.id ?? null, stayId: rv?.stayId ?? null, pending });
    }
    return map;
  },

  /** Estado del frigobar para el folio (SIN_REVISAR / REVISADO / CONSUMO_REGISTRADO / PAGADO). */
  async stateForStay(branchId: string, stayId: string, roomFrigobarEnabled: boolean) {
    if (!roomFrigobarEnabled) return { enabled: false, status: 'NO_APLICA' as const };
    const stay = await prisma.stay.findUnique({ where: { id: stayId }, select: { roomId: true } });
    // Faltante de reposición de la HABITACIÓN (no de la estancia): Dotación Base − stock actual, por
    // producto. Persiste entre inspecciones/alquileres y cubre consumo y transferencias sin doble conteo.
    // `repositionReviewId` = revisión pendiente más antigua (si la hay); `repositionRoomId` permite
    // abrir la reposición por habitación aunque el faltante no venga de un consumo.
    const roomPending = stay?.roomId ? (await this.pendingRepositionByRoom(branchId, [stay.roomId])).get(stay.roomId) : undefined;
    const repositionPendingLines = (roomPending?.pending ?? []).map((p) => ({ name: p.name, qty: p.qty }));
    const repositionPending = repositionPendingLines.length > 0;
    const repositionReviewId = roomPending?.reviewId ?? null;
    const repoBase = { repositionPending, repositionPendingLines, repositionReviewId, repositionRoomId: stay?.roomId ?? null };

    const review = await prisma.frigobarReview.findFirst({ where: { branchId, stayId }, include: { lines: true }, orderBy: { createdAt: 'desc' } });
    if (!review) return { enabled: true, status: 'SIN_REVISAR' as const, ...repoBase };
    const reviewer = review.reviewedByUserId ? (await prisma.user.findUnique({ where: { id: review.reviewedByUserId }, select: { name: true } }))?.name ?? null : null;
    const base = { enabled: true, reviewId: review.id, reviewedBy: reviewer, reviewedAt: review.reviewedAt, ...repoBase };
    if (review.status !== 'CHARGED') return { ...base, status: 'REVISADO' as const };
    const consumido = Number(review.consumedTotal);
    let pagado = 0;
    if (review.saleId) {
      const pays = await prisma.payment.findMany({ where: { saleId: review.saleId }, select: { amount: true } });
      pagado = round2(pays.reduce((a, p) => a + Number(p.amount), 0));
    }
    const pendiente = round2(Math.max(0, consumido - pagado));
    const lines = review.lines.filter((l) => l.consumedQty > 0).map((l) => ({ name: l.name, quantity: l.consumedQty, amount: Number(l.amount) }));
    return { ...base, status: pendiente <= 0.001 ? ('PAGADO' as const) : ('CONSUMO_REGISTRADO' as const), lines, consumido, pagado, pendiente };
  },
};
