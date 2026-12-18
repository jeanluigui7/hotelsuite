import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { ForbiddenError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { operationsConfigService } from '../operations-config/operations-config.service';
import { waEvents } from '../whatsapp/events/wa-events.service';

/** Lado administrador del inventario de ropa: transferir ropa a un piso (suministrar) y
 *  atender las solicitudes de ropa que envía limpieza (LinenMovement type REQUEST). */

export const transferSchema = z.object({
  linenItemId: z.string().min(1),
  toFloor: z.string().min(1),
  quantity: z.coerce.number().int().min(1),
});
export type TransferDto = z.infer<typeof transferSchema>;

/** Almacén central de ropa (origen de los suministros del administrador). */
export const LINEN_CENTRAL = 'ALMACEN';

/**
 * Suministra ropa del almacén central a un piso: valida y descuenta el remanente del
 * almacén central, e incrementa el remanente (rem) y el acumulado suministrado (sum)
 * del piso destino. Registra los dos movimientos (salida del central + entrada al piso).
 */
type LinenTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Núcleo del suministro (dentro de una transacción dada). Permite agrupar varias
 *  filas de una transferencia masiva en una sola transacción atómica. */
async function supplyToFloorTx(tx: LinenTx, branchId: string, linenItemId: string, floor: string, quantity: number, userId: string, type: string, reference: string) {
  if (floor === LINEN_CENTRAL) throw new ValidationError('El destino no puede ser el almacén central');
  const central = await tx.linenStock.findUnique({ where: { linenItemId_floor: { linenItemId, floor: LINEN_CENTRAL } } });
  if (!central || central.rem < quantity) {
    throw new ValidationError(`Stock insuficiente en el almacén central de ropa (disponible ${central?.rem ?? 0}, solicitado ${quantity}).`);
  }
  await tx.linenStock.update({ where: { linenItemId_floor: { linenItemId, floor: LINEN_CENTRAL } }, data: { rem: { decrement: quantity } } });
  // Suministrar durante el turno actual: SOLO incrementa SUM del piso. REM (remanente
  // del turno anterior) NO se toca aquí; solo cambia al cierre de turno (closeShift).
  // El total disponible del piso es REM + SUM.
  await tx.linenStock.upsert({
    where: { linenItemId_floor: { linenItemId, floor } },
    update: { sum: { increment: quantity } },
    create: { branchId, linenItemId, floor, rem: 0, sum: quantity },
  });
  await tx.linenMovement.create({
    data: { branchId, linenItemId, type: 'OUT', quantity: -quantity, floor: LINEN_CENTRAL, areaFrom: 'Almacén de Ropa', areaTo: floor, reference, createdByUserId: userId },
  });
  await tx.linenMovement.create({
    data: { branchId, linenItemId, type, quantity, floor, areaFrom: 'Almacén de Ropa', areaTo: floor, reference, createdByUserId: userId },
  });
}

/**
 * Consume ropa del disponible de un piso (REM + SUM). Descuenta primero de REM (remanente)
 * y solo cuando el REM se agota, del SUM (lo suministrado en el turno). Usado por lavandería
 * (manchada) y por la entrega de suministros a habitación.
 * Devuelve el detalle descontado. Lanza si el disponible es insuficiente.
 */
export async function consumeFloorTx(tx: LinenTx, linenItemId: string, floor: string, quantity: number) {
  const stock = await tx.linenStock.findUnique({ where: { linenItemId_floor: { linenItemId, floor } } });
  const avail = (stock?.rem ?? 0) + (stock?.sum ?? 0);
  if (!stock || avail < quantity) throw new ValidationError(`Cantidad insuficiente en el piso (disponible ${avail}, solicitado ${quantity}).`);
  const fromRem = Math.min(stock.rem, quantity);
  const fromSum = quantity - fromRem;
  await tx.linenStock.update({
    where: { linenItemId_floor: { linenItemId, floor } },
    data: { rem: { decrement: fromRem }, sum: { decrement: fromSum } },
  });
  return { fromSum, fromRem };
}

/**
 * Descuenta de UNA columna específica del piso (REM o SUM), respetando la procedencia
 * exacta que eligió el usuario (chip REM vs SUM). Valida contra esa columna, no contra el
 * total. Mismo criterio que la baja masiva. Si no se indica `source`, usar consumeFloorTx.
 */
export async function consumeFloorSourceTx(tx: LinenTx, linenItemId: string, floor: string, quantity: number, source: 'REM' | 'SUM') {
  const stock = await tx.linenStock.findUnique({ where: { linenItemId_floor: { linenItemId, floor } } });
  const pool = source === 'SUM' ? stock?.sum ?? 0 : stock?.rem ?? 0;
  if (!stock || pool < quantity) throw new ValidationError(`Cantidad insuficiente en ${source} del piso ${floor} (disponible ${pool}, solicitado ${quantity}).`);
  await tx.linenStock.update({
    where: { linenItemId_floor: { linenItemId, floor } },
    data: source === 'SUM' ? { sum: { decrement: quantity } } : { rem: { decrement: quantity } },
  });
}

async function supplyToFloor(branchId: string, linenItemId: string, floor: string, quantity: number, userId: string, type: string, reference: string) {
  await prisma.$transaction((tx) => supplyToFloorTx(tx, branchId, linenItemId, floor, quantity, userId, type, reference));
}

/**
 * Calcula el Stock Base de un ítem = Disponible (REM del almacén central) + Transferido
 * (REM+SUM en los pisos + lo que está en lavandería). Mismo criterio que warehouse().
 * Se usa para registrar el stock antes/después en el historial de bajas.
 */
async function computeBaseTx(tx: LinenTx, branchId: string, linenItemId: string) {
  const stocks = await tx.linenStock.findMany({ where: { branchId, linenItemId } });
  let central = 0;
  let atFloors = 0;
  for (const s of stocks) {
    if (s.floor === LINEN_CENTRAL) central += s.rem;
    else atFloors += s.rem + s.sum;
  }
  const [lavAgg, rooms, locs] = await Promise.all([
    tx.linenMovement.aggregate({ where: { branchId, linenItemId, type: 'LAUNDRY' }, _sum: { quantity: true } }),
    tx.roomInventory.aggregate({ where: { branchId, linenItemId, articleKind: 'LINEN_REUSABLE' }, _sum: { quantity: true } }),
    tx.linenLocationStock.aggregate({ where: { branchId, linenItemId, location: { in: ['DIRTY', 'LAUNDRY'] } }, _sum: { quantity: true } }),
  ]);
  // Base = Disponible + Transferidas + En uso (habitaciones) + Lavandería (sucia + enviada).
  const lavanderia = Math.max(0, -(lavAgg._sum.quantity ?? 0)) + (locs._sum.quantity ?? 0);
  const enUso = rooms._sum.quantity ?? 0;
  return central + atFloors + enUso + lavanderia;
}

/**
 * Cierre de turno de ropa a nivel SUCURSAL: en cada piso, NUEVO REM = REM + SUM y SUM = 0.
 * Idempotente (si no hay SUM pendiente no hace nada). Lo invoca el cierre manual y también
 * el corte de turno automático de LIMPIEZA (scheduler / recordCut).
 */
export async function closeLinenShiftForBranch(branchId: string) {
  const rows = await prisma.linenStock.findMany({ where: { branchId, floor: { not: LINEN_CENTRAL }, sum: { gt: 0 } } });
  if (!rows.length) return { floors: 0, moved: 0 };
  await prisma.$transaction(rows.map((s) => prisma.linenStock.update({ where: { id: s.id }, data: { rem: s.rem + s.sum, sum: 0 } })));
  return { floors: new Set(rows.map((r) => r.floor)).size, moved: rows.reduce((a, r) => a + r.sum, 0) };
}

/** Transferencia masiva: varias filas (ítem × piso × cantidad) en una sola operación atómica. */
export const transferBulkSchema = z.object({
  rows: z.array(z.object({
    linenItemId: z.string().min(1),
    toFloor: z.string().min(1),
    quantity: z.coerce.number().int().min(1),
  })).min(1).max(500),
});
export type TransferBulkDto = z.infer<typeof transferBulkSchema>;

/**
 * Transferencia de ropa ENTRE PISOS (piso origen → piso destino), varias filas en una
 * operación atómica. La ejecuta el propio personal de limpieza (operations:edit) sin
 * aprobación del administrador: de madrugada, cuando se agota la ropa de un piso, pueden
 * mover la de otro para seguir limpiando/liberando. Queda en el kardex de ropa.
 */
export const transferBetweenFloorsSchema = z
  .object({
    fromFloor: z.string().min(1),
    toFloor: z.string().min(1),
    rows: z
      .array(z.object({ linenItemId: z.string().min(1), quantity: z.coerce.number().int().min(1), source: z.enum(['REM', 'SUM']).optional() }))
      .min(1)
      .max(500),
  })
  .refine((v) => v.fromFloor !== v.toFloor, { message: 'El piso de origen y el de destino no pueden ser el mismo.', path: ['toFloor'] });
export type TransferBetweenFloorsDto = z.infer<typeof transferBetweenFloorsSchema>;

/** Repone el almacén central de ropa (compra/ingreso del administrador). */
export const replenishSchema = z.object({
  linenItemId: z.string().min(1),
  quantity: z.coerce.number().int().min(1),
});
export type ReplenishDto = z.infer<typeof replenishSchema>;

/** Recepción provisional de ropa limpia: cierra el ciclo bajando Lavandería y subiendo
 *  Disponible (sin alterar el Base). Parcial permitido; no se puede recibir más de lo pendiente. */
export const receiveCleanSchema = z.object({
  linenItemId: z.string().min(1),
  quantity: z.coerce.number().int().min(1),
});
export type ReceiveCleanDto = z.infer<typeof receiveCleanSchema>;

/** Seteo de inventario (nuevo trazado): consolida todo a Disponible (= Base) y pone el resto
 *  de columnas en 0. No cambia el Base ni borra el histórico de movimientos (Kardex). */
export const seteoSchema = z.object({
  linenItemIds: z.array(z.string().min(1)).min(1).max(500),
});
export type SeteoDto = z.infer<typeof seteoSchema>;

/**
 * Baja masiva de ropa desde el REM de uno o varios pisos. Un solo motivo por operación,
 * varias referencias/cantidades. RETORNO devuelve al almacén central; DANADO/ROBADO
 * dan salida definitiva (reducen el Stock Base).
 */
export const writeoffSchema = z.object({
  motivo: z.enum(['RETORNO', 'DANADO', 'ROBADO']),
  notes: z.string().max(2000).optional().or(z.literal('')),
  rows: z.array(z.object({
    linenItemId: z.string().min(1),
    floor: z.string().min(1),
    // Columna de origen: REM (remanente) o SUM (suministrado en el turno).
    source: z.enum(['REM', 'SUM']).optional().default('REM'),
    quantity: z.coerce.number().int().min(1),
  })).min(1).max(500),
});
export type WriteoffDto = z.infer<typeof writeoffSchema>;

const itemFields = {
  // El tipo ya no se pide en el formulario: se autocompleta con el nombre de la Categoría.
  type: z.string().max(120).optional().or(z.literal('')),
  name: z.string().min(1).max(120),
  color: z.string().max(60).optional().or(z.literal('')),
  size: z.string().max(60).optional().or(z.literal('')),
  notes: z.string().max(2000).optional().or(z.literal('')),
  reusable: z.coerce.boolean().optional(),
  code: z.string().max(60).optional().or(z.literal('')),
  barcode: z.string().max(120).optional().or(z.literal('')),
  imageUrl: z.string().optional().or(z.literal('')),
  brand: z.string().max(120).optional().or(z.literal('')),
  categoryId: z.string().min(1).optional().nullable(),
  unit: z.string().max(20).optional(),
  igvType: z.string().max(20).optional(),
  igvPercent: z.coerce.number().min(0).max(100).optional(),
  taxable: z.coerce.boolean().optional(),
  salePrice: z.coerce.number().min(0).optional(),
  cost: z.coerce.number().min(0).optional(),
  reorderPoint: z.coerce.number().int().min(0).optional(),
  receptionReorderPoint: z.coerce.number().int().min(0).optional(),
};
// Al crear ropa, Categoría y Tamaño son obligatorios (el tipo de prenda lo define la categoría).
export const createItemSchema = z.object({ ...itemFields, categoryId: z.string().min(1), size: z.string().min(1).max(60), quantity: z.coerce.number().int().min(0).optional() });
export const updateItemSchema = z.object({ ...itemFields, name: itemFields.name.optional(), status: z.enum(['active', 'inactive']).optional() });

export const linenAdminService = {
  /** Solicitudes de ropa pendientes (enviadas por limpieza). */
  async requests(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const movs = await prisma.linenMovement.findMany({ where: { branchId, type: 'REQUEST' }, orderBy: { createdAt: 'desc' } });
    const ids = [...new Set(movs.map((m) => m.linenItemId))];
    const items = await prisma.linenItem.findMany({ where: { id: { in: ids } }, select: { id: true, type: true, name: true } });
    const imap = new Map(items.map((i) => [i.id, i]));
    return movs.map((m) => ({
      id: m.id,
      linenItemId: m.linenItemId,
      type: imap.get(m.linenItemId)?.type ?? '',
      name: imap.get(m.linenItemId)?.name ?? '—',
      floor: m.floor,
      quantity: m.quantity,
      createdAt: m.createdAt,
    }));
  },

  /** Atiende (envía) una solicitud: suministra al piso y elimina la solicitud pendiente. */
  async fulfill(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const mov = await prisma.linenMovement.findUnique({ where: { id } });
    if (!mov || mov.branchId !== branchId || mov.type !== 'REQUEST') throw new ValidationError('Solicitud no encontrada');
    await supplyToFloor(branchId, mov.linenItemId, mov.floor ?? 'SIN PISO', mov.quantity, scope.userId, 'SUPPLY', 'Atención de solicitud');
    await prisma.linenMovement.delete({ where: { id } });
    return { ok: true };
  },

  /** Rechaza una solicitud de ropa pendiente (cleaning, por falta de tiempo/stock). Solo la cancela. */
  async reject(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const mov = await prisma.linenMovement.findUnique({ where: { id } });
    if (!mov || mov.branchId !== branchId || mov.type !== 'REQUEST') throw new ValidationError('Solicitud no encontrada');
    await prisma.linenMovement.delete({ where: { id } });
    return { ok: true };
  },

  /** Transfiere ropa a un piso (suministrado). */
  async transfer(scope: RequestScope, dto: TransferDto) {
    const branchId = requireActiveBranch(scope);
    const item = await prisma.linenItem.findUnique({ where: { id: dto.linenItemId } });
    if (!item || item.branchId !== branchId) throw new ValidationError('Ropa no encontrada');
    await supplyToFloor(branchId, dto.linenItemId, dto.toFloor, dto.quantity, scope.userId, 'TRANSFER', 'Transferencia de ropa');
    return { ok: true };
  },

  /**
   * Transferencia masiva: envía distintos ítems y cantidades a distintos pisos en una
   * sola operación atómica. Filas con cantidad 0 deben venir filtradas desde el cliente.
   */
  async transferBulk(scope: RequestScope, dto: TransferBulkDto) {
    const branchId = requireActiveBranch(scope);
    const itemIds = [...new Set(dto.rows.map((r) => r.linenItemId))];
    const items = await prisma.linenItem.findMany({ where: { id: { in: itemIds }, branchId }, select: { id: true } });
    if (items.length !== itemIds.length) throw new ValidationError('Ropa no encontrada');
    let sent = 0;
    await prisma.$transaction(async (tx) => {
      for (const r of dto.rows) {
        await supplyToFloorTx(tx, branchId, r.linenItemId, r.toFloor, r.quantity, scope.userId, 'TRANSFER', 'Transferencia de ropa');
        sent += r.quantity;
      }
    });
    return { ok: true, rows: dto.rows.length, sent };
  },

  /**
   * Transfiere ropa entre dos pisos (origen → destino). Descuenta del disponible del piso
   * de origen (REM antes que SUM, vía consumeFloorTx) y lo acredita al SUM del piso destino
   * (como un suministro del turno). El total de la sucursal no cambia; solo se mueve de piso.
   * Pensada para que limpieza resuelva faltantes sin esperar al administrador.
   */
  async transferBetweenFloors(scope: RequestScope, dto: TransferBetweenFloorsDto) {
    const branchId = requireActiveBranch(scope);
    if (dto.fromFloor === LINEN_CENTRAL || dto.toFloor === LINEN_CENTRAL) {
      throw new ValidationError('El almacén central no participa en una transferencia entre pisos. Usa Suministrar / Dar de Baja (Retorno).');
    }
    const itemIds = [...new Set(dto.rows.map((r) => r.linenItemId))];
    const items = await prisma.linenItem.findMany({ where: { id: { in: itemIds }, branchId }, select: { id: true } });
    if (items.length !== itemIds.length) throw new ValidationError('Ropa no encontrada');
    const ref = `Transferencia ${dto.fromFloor} → ${dto.toFloor}`;
    let moved = 0;
    await prisma.$transaction(async (tx) => {
      for (const r of dto.rows) {
        // Origen: valida y descuenta del disponible del piso. Con `source` respeta la
        // procedencia exacta (chip REM o SUM); sin él, usa la regla REM-primero.
        if (r.source) await consumeFloorSourceTx(tx, r.linenItemId, dto.fromFloor, r.quantity, r.source);
        else await consumeFloorTx(tx, r.linenItemId, dto.fromFloor, r.quantity);
        // Destino: acredita al SUM del piso (como un suministro del turno). Total disponible = REM + SUM.
        await tx.linenStock.upsert({
          where: { linenItemId_floor: { linenItemId: r.linenItemId, floor: dto.toFloor } },
          update: { sum: { increment: r.quantity } },
          create: { branchId, linenItemId: r.linenItemId, floor: dto.toFloor, rem: 0, sum: r.quantity },
        });
        // Kardex: salida del piso origen + entrada al piso destino.
        await tx.linenMovement.create({ data: { branchId, linenItemId: r.linenItemId, type: 'TRANSFER', quantity: -r.quantity, floor: dto.fromFloor, areaFrom: dto.fromFloor, areaTo: dto.toFloor, reference: ref, createdByUserId: scope.userId } });
        await tx.linenMovement.create({ data: { branchId, linenItemId: r.linenItemId, type: 'TRANSFER', quantity: r.quantity, floor: dto.toFloor, areaFrom: dto.fromFloor, areaTo: dto.toFloor, reference: ref, createdByUserId: scope.userId } });
        moved += r.quantity;
      }
    });
    return { ok: true, rows: dto.rows.length, moved };
  },

  /**
   * Cierre/cambio de turno de ropa: consolida en cada piso el suministrado del turno
   * dentro del remanente (NUEVO REM = REM + SUM, NUEVO SUM = 0). El total disponible por
   * piso no cambia; solo pasa a contarse como remanente del siguiente turno.
   */
  async closeShift(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    return { ok: true, ...(await closeLinenShiftForBranch(branchId)) };
  },

  /**
   * Baja masiva de ropa desde el REM de los pisos (corrección de diferencias).
   * - RETORNO: descuenta del REM del piso y lo devuelve al REM del almacén central
   *   (baja el Transferido, sube el Disponible; el Stock Base NO cambia).
   * - DANADO/ROBADO: descuenta del REM del piso y sale definitivamente (baja el Stock Base).
   * Registra cada línea en el historial de bajas (stock antes/después) y en LinenMovement.
   */
  async writeoff(scope: RequestScope, dto: WriteoffDto) {
    const branchId = requireActiveBranch(scope);

    // Permiso "Dar de Baja Inventario de Limpieza" (Configuración Operativa): con el permiso
    // INACTIVO, el rol operativo (limpieza/recepción) NO puede ejecutar NINGÚN "Dar de Baja"
    // (ni RETORNO ni dañado/robado); solo administración. Limpieza únicamente envía a lavandería.
    const isAdmin = scope.isSuperAdmin || scope.permissions.includes('settings:edit');
    if (!isAdmin) {
      const cfg = await operationsConfigService.get(scope);
      if (!cfg.cleaning.linenWriteoff) {
        throw new ForbiddenError(
          'Dar de baja el inventario de limpieza requiere autorización de administración. El personal de limpieza solo puede reportar/enviar a lavandería la ropa dañada o deteriorada.',
        );
      }
    }

    const notes = dto.notes && dto.notes.trim() ? dto.notes.trim() : null;
    const movType = dto.motivo === 'RETORNO' ? 'RETURN' : dto.motivo === 'DANADO' ? 'DAMAGE' : 'THEFT';
    const done = await prisma.$transaction(async (tx) => {
      const records: { id: string }[] = [];
      for (const row of dto.rows) {
        const source = row.source ?? 'REM';
        const stock = await tx.linenStock.findUnique({ where: { linenItemId_floor: { linenItemId: row.linenItemId, floor: row.floor } } });
        // Descontar de la columna de origen elegida: REM (remanente) o SUM (suministrado en el turno).
        const pool = source === 'SUM' ? stock?.sum ?? 0 : stock?.rem ?? 0;
        if (row.quantity > pool) {
          const item = await tx.linenItem.findUnique({ where: { id: row.linenItemId }, select: { name: true } });
          throw new ValidationError(`No se puede dar de baja ${row.quantity} de "${item?.name ?? 'ítem'}"; el ${source} del piso ${row.floor} es ${pool}.`);
        }
        const baseBefore = await computeBaseTx(tx, branchId, row.linenItemId);
        const poolAfter = pool - row.quantity;
        // Descontar de la columna de origen (rem o sum) del piso.
        await tx.linenStock.update({
          where: { linenItemId_floor: { linenItemId: row.linenItemId, floor: row.floor } },
          data: source === 'SUM' ? { sum: poolAfter } : { rem: poolAfter },
        });
        let baseAfter = baseBefore;
        if (dto.motivo === 'RETORNO') {
          // Devolver al almacén central (sube el Disponible; el Base se mantiene).
          await tx.linenStock.upsert({
            where: { linenItemId_floor: { linenItemId: row.linenItemId, floor: LINEN_CENTRAL } },
            update: { rem: { increment: row.quantity } },
            create: { branchId, linenItemId: row.linenItemId, floor: LINEN_CENTRAL, rem: row.quantity, sum: 0 },
          });
        } else {
          // Salida definitiva: baja el Stock Base.
          baseAfter = baseBefore - row.quantity;
        }
        const wo = await tx.linenWriteoff.create({
          data: {
            branchId, linenItemId: row.linenItemId, floor: row.floor, source, motivo: dto.motivo, quantity: row.quantity,
            remBefore: pool, remAfter: poolAfter, baseBefore, baseAfter, notes, createdByUserId: scope.userId,
          },
          select: { id: true },
        });
        await tx.linenMovement.create({
          data: {
            branchId, linenItemId: row.linenItemId, type: movType, quantity: -row.quantity, floor: row.floor,
            areaFrom: `${row.floor} (${source})`, areaTo: dto.motivo === 'RETORNO' ? LINEN_CENTRAL : dto.motivo,
            reference: `Baja ${dto.motivo} (${source})${notes ? ' · ' + notes : ''}`, createdByUserId: scope.userId,
          },
        });
        records.push(wo);
      }
      return records;
    });
    // Baja definitiva de ropa (dañada/robada). El RETORNO al almacén central no es una baja.
    if (dto.motivo !== 'RETORNO' && done.length) {
      const names = new Map(
        (await prisma.linenItem.findMany({ where: { id: { in: dto.rows.map((r) => r.linenItemId) } }, select: { id: true, name: true } })).map((x) => [x.id, x.name] as const),
      );
      waEvents.notify('PRODUCT_WRITEOFF', {
        branchId,
        sourceRef: `linen-writeoff:${done[0].id}`,
        userId: scope.userId,
        vars: {
          area: 'Limpieza (ropa)',
          reason: dto.motivo === 'DANADO' ? 'Dañado' : dto.motivo === 'ROBADO' ? 'Robado' : dto.motivo,
          items_list: dto.rows.map((r) => `• ${r.quantity}× ${names.get(r.linenItemId) ?? 'prenda'} (piso ${r.floor})`).join('\n'),
          notes: notes ? `📝 ${notes}` : '',
        },
      });
    }
    return { ok: true, count: done.length, motivo: dto.motivo };
  },

  /** Historial de bajas de ropa (más reciente primero). */
  async writeoffHistory(scope: RequestScope, limit = 200) {
    const branchId = requireActiveBranch(scope);
    const rows = await prisma.linenWriteoff.findMany({ where: { branchId }, orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(limit, 1), 1000) });
    const itemIds = [...new Set(rows.map((r) => r.linenItemId))];
    const userIds = [...new Set(rows.map((r) => r.createdByUserId).filter((x): x is string => !!x))];
    const [items, users] = await Promise.all([
      prisma.linenItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, name: true, type: true } }),
      prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }),
    ]);
    const imap = new Map(items.map((i) => [i.id, i]));
    const umap = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      floor: r.floor,
      source: r.source,
      article: imap.get(r.linenItemId)?.name ?? '—',
      type: imap.get(r.linenItemId)?.type ?? '',
      motivo: r.motivo,
      quantity: r.quantity,
      remBefore: r.remBefore,
      remAfter: r.remAfter,
      baseBefore: r.baseBefore,
      baseAfter: r.baseAfter,
      notes: r.notes,
      user: umap.get(r.createdByUserId ?? '')?.name ?? umap.get(r.createdByUserId ?? '')?.email ?? '—',
    }));
  },

  /**
   * Almacén general de ropa: por ítem, stock base (dotación), disponible (central),
   * transferido, en uso y en lavandería (todo con data real de stock/movimientos).
   * En proceso / recibidas / perdidos quedan para la fase de ciclo (Fase 2).
   */
  async warehouse(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const items = await prisma.linenItem.findMany({ where: { branchId, status: 'active' }, orderBy: [{ type: 'asc' }, { name: 'asc' }] });
    const ids = items.map((i) => i.id);
    const [stocks, movs, rooms, locs] = await Promise.all([
      prisma.linenStock.findMany({ where: { branchId, linenItemId: { in: ids } } }),
      // LAUNDRY con signo (envíos −, recepciones +) → lavandería System A; THEFT → perdidos.
      prisma.linenMovement.groupBy({ by: ['linenItemId', 'type'], where: { branchId, linenItemId: { in: ids }, type: { in: ['LAUNDRY', 'THEFT'] } }, _sum: { quantity: true } }),
      // EN USO = ropa física dentro de las habitaciones (RoomInventory).
      prisma.roomInventory.groupBy({ by: ['linenItemId'], where: { branchId, articleKind: 'LINEN_REUSABLE', linenItemId: { in: ids } }, _sum: { quantity: true } }),
      // Lavandería System B = ciclo por ubicaciones (sucia pendiente + en lavandería).
      prisma.linenLocationStock.groupBy({ by: ['linenItemId'], where: { branchId, location: { in: ['DIRTY', 'LAUNDRY'] }, linenItemId: { in: ids } }, _sum: { quantity: true } }),
    ]);
    // DISPONIBLE = REM del almacén central; TRANSFERIDAS = REM + SUM de los subalmacenes de piso.
    const st = new Map<string, { central: number; atFloors: number }>();
    for (const s of stocks) {
      const e = st.get(s.linenItemId) ?? { central: 0, atFloors: 0 };
      if (s.floor === LINEN_CENTRAL) e.central += s.rem;
      else e.atFloors += s.rem + s.sum;
      st.set(s.linenItemId, e);
    }
    // Lavandería y Perdidos = neto con signo (robo −, compensación de seteo +): así el Seteo
    // puede reiniciarlos a 0 sin borrar el histórico de movimientos.
    const lavMov = new Map<string, number>();
    const theft = new Map<string, number>();
    for (const m of movs) {
      const q = m._sum.quantity ?? 0;
      if (m.type === 'LAUNDRY') lavMov.set(m.linenItemId, (lavMov.get(m.linenItemId) ?? 0) + q);
      else theft.set(m.linenItemId, (theft.get(m.linenItemId) ?? 0) + q);
    }
    const roomQ = new Map(rooms.filter((r) => r.linenItemId).map((r) => [r.linenItemId as string, r._sum.quantity ?? 0]));
    const locQ = new Map(locs.filter((r) => r.linenItemId).map((r) => [r.linenItemId as string, r._sum.quantity ?? 0]));
    const cats = await prisma.inventoryCategory.findMany({ where: { branchId }, select: { id: true, name: true } });
    const catName = new Map(cats.map((c) => [c.id, c.name]));
    const PREFIX: Record<string, string> = { TOALLA: 'TOA', SABANA: 'SAB', EDREDON: 'EDR', AMENITY: 'AME' };
    const seq: Record<string, number> = {};
    return items.map((it) => {
      const s = st.get(it.id) ?? { central: 0, atFloors: 0 };
      // Cada unidad en UN solo cajón: Base = Disponible + Transferidas + En uso + Lavandería.
      const disponible = s.central;                                           // almacén central
      const transferido = s.atFloors;                                         // SOLO almacenes de piso
      const enUso = roomQ.get(it.id) ?? 0;                                    // dentro de las habitaciones
      const lavanderia = Math.max(0, -(lavMov.get(it.id) ?? 0)) + (locQ.get(it.id) ?? 0); // sucia + enviada
      const perdidos = Math.max(0, -(theft.get(it.id) ?? 0));                 // robos vigentes (NO suma al base)
      const base = disponible + transferido + enUso + lavanderia;
      const n = (seq[it.type] = (seq[it.type] ?? 0) + 1);
      return {
        linenItemId: it.id,
        code: it.code || `${PREFIX[it.type] ?? 'ART'}-${String(n).padStart(3, '0')}`,
        name: it.name,
        type: it.type,
        color: it.color,
        size: it.size,
        notes: it.notes,
        base,
        disponible,
        transferido,
        enUso,
        lavanderia,
        enProceso: 0,
        recibidas: null as number | null,
        perdidos,
        min: it.reorderPoint,
        belowStock: disponible <= it.reorderPoint,
        // Campos para el modal de edición (tipo producto).
        barcode: it.barcode,
        imageUrl: it.imageUrl,
        brand: it.brand,
        reusable: it.reusable,
        categoryId: it.categoryId,
        categoryName: it.categoryId ? catName.get(it.categoryId) ?? null : null,
        unit: it.unit,
        igvType: it.igvType,
        igvPercent: Number(it.igvPercent),
        taxable: it.taxable,
        salePrice: Number(it.salePrice),
        cost: Number(it.cost),
        reorderPoint: it.reorderPoint,
        receptionReorderPoint: it.receptionReorderPoint,
        status: it.status,
      };
    });
  },

  /** Prendas con ropa pendiente en lavandería (manchada/recojo), para recibirlas al central. */
  async laundryPending(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const agg = await prisma.linenMovement.groupBy({ by: ['linenItemId'], where: { branchId, type: 'LAUNDRY' }, _sum: { quantity: true } });
    const pend = agg
      .map((a) => ({ linenItemId: a.linenItemId, pending: Math.max(0, -(a._sum.quantity ?? 0)) }))
      .filter((x) => x.pending > 0);
    const ids = pend.map((p) => p.linenItemId);
    if (!ids.length) return [];
    const items = await prisma.linenItem.findMany({ where: { id: { in: ids }, branchId, status: 'active' }, select: { id: true, name: true, type: true } });
    const im = new Map(items.map((i) => [i.id, i]));
    return pend
      .filter((p) => im.has(p.linenItemId))
      .map((p) => ({ linenItemId: p.linenItemId, name: im.get(p.linenItemId)?.name ?? '—', type: im.get(p.linenItemId)?.type ?? '', pending: p.pending }))
      .sort((a, b) => (a.type || '').localeCompare(b.type || '', 'es') || a.name.localeCompare(b.name, 'es'));
  },

  /** Recibe ropa limpia al almacén central: Lavandería → Disponible (Base intacto). */
  async receiveClean(scope: RequestScope, dto: ReceiveCleanDto) {
    const branchId = requireActiveBranch(scope);
    const item = await prisma.linenItem.findFirst({ where: { id: dto.linenItemId, branchId }, select: { id: true, name: true } });
    if (!item) throw new ValidationError('Ropa no encontrada');
    const agg = await prisma.linenMovement.aggregate({ where: { branchId, linenItemId: dto.linenItemId, type: 'LAUNDRY' }, _sum: { quantity: true } });
    const pending = Math.max(0, -(agg._sum.quantity ?? 0));
    if (pending <= 0) throw new ValidationError(`"${item.name}" no tiene ropa pendiente en lavandería.`);
    if (dto.quantity > pending) throw new ValidationError(`Solo hay ${pending} unidad(es) de "${item.name}" pendiente(s) en lavandería; no se puede recibir ${dto.quantity}.`);
    await prisma.$transaction(async (tx) => {
      // Sube el Disponible del central.
      await tx.linenStock.upsert({
        where: { linenItemId_floor: { linenItemId: dto.linenItemId, floor: LINEN_CENTRAL } },
        update: { rem: { increment: dto.quantity } },
        create: { branchId, linenItemId: dto.linenItemId, floor: LINEN_CENTRAL, rem: dto.quantity, sum: 0 },
      });
      // Baja la Lavandería (LAUNDRY con signo +): neto = envíos − recepciones.
      await tx.linenMovement.create({ data: { branchId, linenItemId: dto.linenItemId, type: 'LAUNDRY', quantity: dto.quantity, floor: LINEN_CENTRAL, areaFrom: 'Lavandería', areaTo: 'Almacén de Ropa', reference: 'Recepción de ropa limpia', createdByUserId: scope.userId } });
    });
    return { ok: true, received: dto.quantity };
  },

  /**
   * Seteo de inventario de una o varias prendas = empezar un nuevo trazado:
   * - Disponible (central) = Base (todo se consolida como disponible en el almacén).
   * - Transferidas (pisos), En uso (habitaciones) y Lavandería (ubicaciones) → 0.
   * - Lavandería y Perdidos (netos de movimientos) se neutralizan con un movimiento
   *   compensatorio (NO se borran los movimientos históricos; el Kardex queda intacto).
   * El Stock Base NO cambia: lo que estaba repartido pasa a estar disponible.
   */
  async setear(scope: RequestScope, dto: SeteoDto) {
    const branchId = requireActiveBranch(scope);
    const items = await prisma.linenItem.findMany({ where: { id: { in: dto.linenItemIds }, branchId }, select: { id: true, name: true } });
    let count = 0;
    for (const it of items) {
      const linenItemId = it.id;
      await prisma.$transaction(async (tx) => {
        // 1) Base actual (lo que hay repartido en todos los cajones).
        const base = await computeBaseTx(tx, branchId, linenItemId);
        // 2) Netos actuales de Lavandería y Perdidos (para compensarlos a 0).
        const [lavAgg, theftAgg] = await Promise.all([
          tx.linenMovement.aggregate({ where: { branchId, linenItemId, type: 'LAUNDRY' }, _sum: { quantity: true } }),
          tx.linenMovement.aggregate({ where: { branchId, linenItemId, type: 'THEFT' }, _sum: { quantity: true } }),
        ]);
        const pendingLav = Math.max(0, -(lavAgg._sum.quantity ?? 0));
        const pendingTheft = Math.max(0, -(theftAgg._sum.quantity ?? 0));
        // 3) Pone a 0 las tablas de estado: pisos, habitaciones y ubicaciones de lavandería.
        await tx.linenStock.updateMany({ where: { branchId, linenItemId, floor: { not: LINEN_CENTRAL } }, data: { rem: 0, sum: 0 } });
        await tx.roomInventory.deleteMany({ where: { branchId, linenItemId, articleKind: 'LINEN_REUSABLE' } });
        await tx.linenLocationStock.updateMany({ where: { branchId, linenItemId }, data: { quantity: 0 } });
        // 4) Disponible del central = Base.
        await tx.linenStock.upsert({
          where: { linenItemId_floor: { linenItemId, floor: LINEN_CENTRAL } },
          update: { rem: base, sum: 0 },
          create: { branchId, linenItemId, floor: LINEN_CENTRAL, rem: base, sum: 0 },
        });
        // 5) Neutraliza los netos (sin borrar histórico): compensación positiva → neto 0.
        if (pendingLav > 0) await tx.linenMovement.create({ data: { branchId, linenItemId, type: 'LAUNDRY', quantity: pendingLav, floor: LINEN_CENTRAL, reference: 'Seteo de inventario (nuevo trazado)', createdByUserId: scope.userId } });
        if (pendingTheft > 0) await tx.linenMovement.create({ data: { branchId, linenItemId, type: 'THEFT', quantity: pendingTheft, floor: LINEN_CENTRAL, reference: 'Seteo de inventario (nuevo trazado)', createdByUserId: scope.userId } });
        // 6) Marca de auditoría del seteo.
        await tx.linenMovement.create({ data: { branchId, linenItemId, type: 'ADJUST', quantity: 0, floor: LINEN_CENTRAL, areaTo: 'Almacén de Ropa', reference: `Seteo de inventario: Disponible=${base}, demás columnas a 0`, createdByUserId: scope.userId } });
        count += 1;
      });
    }
    return { ok: true, count };
  },

  /** Detalle de PERDIDOS (ropa robada): histórico de movimientos THEFT con habitación/usuario. */
  async losses(scope: RequestScope, linenItemId?: string) {
    const branchId = requireActiveBranch(scope);
    const movs = await prisma.linenMovement.findMany({
      // Solo robos reales (cantidad negativa); las compensaciones de Seteo son positivas.
      where: { branchId, type: 'THEFT', quantity: { lt: 0 }, ...(linenItemId ? { linenItemId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const ids = [...new Set(movs.map((m) => m.linenItemId))];
    const roomIds = [...new Set(movs.map((m) => m.roomId).filter((x): x is string => !!x))];
    const userIds = [...new Set(movs.map((m) => m.createdByUserId).filter((x): x is string => !!x))];
    const [items, rooms, users] = await Promise.all([
      prisma.linenItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, type: true } }),
      roomIds.length ? prisma.room.findMany({ where: { id: { in: roomIds } }, select: { id: true, number: true } }) : Promise.resolve([]),
      userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    ]);
    const im = new Map(items.map((i) => [i.id, i]));
    const rm = new Map(rooms.map((r) => [r.id, r.number]));
    const um = new Map(users.map((u) => [u.id, u.name]));
    return movs.map((m) => ({
      id: m.id,
      createdAt: m.createdAt,
      linenItemId: m.linenItemId,
      article: im.get(m.linenItemId)?.name ?? '—',
      type: im.get(m.linenItemId)?.type ?? '',
      quantity: Math.abs(m.quantity),
      room: m.roomId ? rm.get(m.roomId) ?? '—' : '—',
      user: m.createdByUserId ? um.get(m.createdByUserId) ?? '—' : '—',
      reference: m.reference ?? '',
    }));
  },

  /** Stock disponible en el almacén central de ropa (por ítem). */
  async central(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [items, stocks] = await Promise.all([
      prisma.linenItem.findMany({ where: { branchId, status: 'active' }, orderBy: [{ type: 'asc' }, { name: 'asc' }] }),
      prisma.linenStock.findMany({ where: { branchId, floor: LINEN_CENTRAL } }),
    ]);
    const smap = new Map(stocks.map((s) => [s.linenItemId, s.rem]));
    return items.map((it) => ({ linenItemId: it.id, type: it.type, name: it.name, rem: smap.get(it.id) ?? 0 }));
  },

  /** Crea un artículo de ropa (opcionalmente con stock inicial en el central). */
  async createItem(scope: RequestScope, dto: z.infer<typeof createItemSchema>) {
    const branchId = requireActiveBranch(scope);
    // La categoría (tipo Ropa) define el tipo de prenda → autocompleta LinenItem.type.
    const category = await prisma.inventoryCategory.findUnique({ where: { id: dto.categoryId }, select: { name: true, type: true, branchId: true } });
    if (!category || category.branchId !== branchId) throw new ValidationError('Categoría no encontrada');
    if (category.type !== 'CLOTHING') throw new ValidationError('La categoría debe ser de tipo Ropa');
    const item = await prisma.linenItem.create({
      data: {
        branchId,
        type: dto.type?.trim() || category.name,
        name: dto.name.trim(),
        color: dto.color || null,
        size: dto.size?.trim() || null,
        notes: dto.notes?.trim() || null,
        reusable: true, // toda prenda de ropa es reutilizable por definición
        status: 'active',
        code: dto.code || null,
        barcode: dto.barcode || null,
        imageUrl: dto.imageUrl || null,
        brand: dto.brand || null,
        categoryId: dto.categoryId,
        unit: dto.unit ?? 'NIU',
        igvType: dto.igvType ?? 'GRAVADO',
        igvPercent: dto.igvPercent ?? 18,
        taxable: dto.taxable ?? true,
        salePrice: dto.salePrice ?? 0,
        cost: dto.cost ?? 0,
        reorderPoint: dto.reorderPoint ?? 0,
        receptionReorderPoint: dto.receptionReorderPoint ?? 0,
      },
    });
    if (dto.quantity && dto.quantity > 0) {
      await prisma.linenStock.upsert({
        where: { linenItemId_floor: { linenItemId: item.id, floor: LINEN_CENTRAL } },
        update: { rem: { increment: dto.quantity }, sum: { increment: dto.quantity } },
        create: { branchId, linenItemId: item.id, floor: LINEN_CENTRAL, rem: dto.quantity, sum: dto.quantity },
      });
    }
    return item;
  },

  /** Edita un artículo de ropa (todos los campos tipo producto). */
  async updateItem(scope: RequestScope, id: string, dto: z.infer<typeof updateItemSchema>) {
    const branchId = requireActiveBranch(scope);
    const item = await prisma.linenItem.findUnique({ where: { id } });
    if (!item || item.branchId !== branchId) throw new ValidationError('Ropa no encontrada');
    // Si cambia la categoría, se re-deriva el tipo de prenda (LinenItem.type = nombre de la categoría).
    let derivedType: string | undefined;
    if (dto.categoryId) {
      const category = await prisma.inventoryCategory.findUnique({ where: { id: dto.categoryId }, select: { name: true, type: true, branchId: true } });
      if (!category || category.branchId !== branchId) throw new ValidationError('Categoría no encontrada');
      if (category.type !== 'CLOTHING') throw new ValidationError('La categoría debe ser de tipo Ropa');
      derivedType = category.name;
    }
    return prisma.linenItem.update({
      where: { id },
      data: {
        ...(derivedType ? { type: derivedType } : dto.type ? { type: dto.type } : {}),
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.color !== undefined ? { color: dto.color || null } : {}),
        ...(dto.size !== undefined ? { size: dto.size || null } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes || null } : {}),
        reusable: true, // la ropa siempre es reutilizable
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.code !== undefined ? { code: dto.code || null } : {}),
        ...(dto.barcode !== undefined ? { barcode: dto.barcode || null } : {}),
        ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl || null } : {}),
        ...(dto.brand !== undefined ? { brand: dto.brand || null } : {}),
        ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId ?? null } : {}),
        ...(dto.unit !== undefined ? { unit: dto.unit } : {}),
        ...(dto.igvType !== undefined ? { igvType: dto.igvType } : {}),
        ...(dto.igvPercent !== undefined ? { igvPercent: dto.igvPercent } : {}),
        ...(dto.taxable !== undefined ? { taxable: dto.taxable } : {}),
        ...(dto.salePrice !== undefined ? { salePrice: dto.salePrice } : {}),
        ...(dto.cost !== undefined ? { cost: dto.cost } : {}),
        ...(dto.reorderPoint !== undefined ? { reorderPoint: dto.reorderPoint } : {}),
        ...(dto.receptionReorderPoint !== undefined ? { receptionReorderPoint: dto.receptionReorderPoint } : {}),
      },
    });
  },

  /** Desactiva (soft-delete) un artículo de ropa. */
  async deactivateItem(scope: RequestScope, id: string) {
    const branchId = requireActiveBranch(scope);
    const item = await prisma.linenItem.findUnique({ where: { id } });
    if (!item || item.branchId !== branchId) throw new ValidationError('Ropa no encontrada');
    await prisma.linenItem.update({ where: { id }, data: { status: 'inactive' } });
    return { success: true };
  },

  /** Repone el almacén central de ropa (ingreso/compra del administrador). */
  async replenish(scope: RequestScope, dto: ReplenishDto) {
    const branchId = requireActiveBranch(scope);
    const item = await prisma.linenItem.findUnique({ where: { id: dto.linenItemId } });
    if (!item || item.branchId !== branchId) throw new ValidationError('Ropa no encontrada');
    await prisma.$transaction(async (tx) => {
      await tx.linenStock.upsert({
        where: { linenItemId_floor: { linenItemId: dto.linenItemId, floor: LINEN_CENTRAL } },
        update: { rem: { increment: dto.quantity }, sum: { increment: dto.quantity } },
        create: { branchId, linenItemId: dto.linenItemId, floor: LINEN_CENTRAL, rem: dto.quantity, sum: dto.quantity },
      });
      await tx.linenMovement.create({
        data: { branchId, linenItemId: dto.linenItemId, type: 'IN', quantity: dto.quantity, floor: LINEN_CENTRAL, areaTo: 'Almacén de Ropa', reference: 'Ingreso/compra de ropa', createdByUserId: scope.userId },
      });
    });
    return { ok: true };
  },
};
