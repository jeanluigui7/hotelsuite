import { Prisma } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import {
  buildOrderBy,
  pageMeta,
  toPrismaPaging,
  type PaginationParams,
} from '../../shared/pagination';
import { requireActiveBranch } from '../../shared/scope';
import { prisma } from '../../config/prisma';
import { cashRepository } from '../cash/cash.repository';
import { recordActivity } from '../activity-log/activity.emitter';
import { productsRepository } from '../products/products.repository';
import { changeCreditsService } from '../change-credits/change-credits.service';
import { applyStockTx, createMovementTx } from '../movements/movements.repository';
import { operationsConfigService, commissionSnapshot } from '../operations-config/operations-config.service';
import {
  salesRepository,
  type SaleLineInput,
  type SalePaymentInput,
  type SaleWithRelations,
} from './sales.repository';
import { guestsRepository } from '../guests/guests.repository';
import { refreshSaleReservationMoney } from '../reservations/reservation-money';
import type { CreateSaleDto, PayGuestDebtsDto } from './sales.schema';

const SORTABLE = ['createdAt', 'total', 'status'] as const;

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function serialize(sale: SaleWithRelations) {
  const paid = sale.payments.reduce((acc, p) => acc + Number(p.amount), 0);
  return {
    id: sale.id,
    stayId: sale.stayId,
    guestId: sale.guestId,
    customerName: sale.customerName,
    total: sale.total,
    paid: round(paid),
    status: sale.status,
    cashSessionId: sale.cashSessionId,
    createdAt: sale.createdAt,
    items: sale.items.map((i) => ({
      id: i.id,
      productId: i.productId,
      description: i.description,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      subtotal: i.subtotal,
    })),
    payments: sale.payments.map((p) => ({
      id: p.id,
      method: p.method,
      amount: p.amount,
      reference: p.reference,
    })),
  };
}

/** Is the document valid to register a customer? (DNI 8 digits; CE/passport 4-20 alphanumeric). */
function validCustomerDoc(type: string, num: string): boolean {
  if (type === 'DNI') return /^\d{8}$/.test(num);
  return /^[A-Za-z0-9-]{4,20}$/.test(num);
}

/**
 * Finds the Guest by document (type + number) or registers it with the provided name (RENIEC data or
 * typed by hand). Returns its id. A concurrent registration of the same document is reused (P2002).
 */
async function resolveCustomerGuest(dto: CreateSaleDto): Promise<string> {
  const type = dto.customerDocType ?? 'DNI';
  const num = (dto.customerDocNumber ?? '').trim().toUpperCase();
  if (!validCustomerDoc(type, num)) {
    throw new ValidationError(type === 'DNI' ? 'El DNI debe tener 8 dígitos.' : 'Número de documento inválido.');
  }
  const found = await guestsRepository.findByDocument(type, num);
  if (found) return found.id;
  // Name for the new record: explicit first/last name, or the free-text name without the "(DNI …)" suffix.
  const firstName = (dto.customerFirstName || (dto.customerName ?? '').replace(/\s*\([^)]*\)\s*$/, '')).trim();
  if (!firstName) throw new ValidationError('Ingresa el nombre del cliente para registrarlo.');
  try {
    const created = await guestsRepository.create({
      documentType: type,
      documentNumber: num,
      firstName,
      lastName: dto.customerFirstName ? dto.customerLastName?.trim() || null : null,
      status: 'active',
    });
    return created.id;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const again = await guestsRepository.findByDocument(type, num);
      if (again) return again.id;
    }
    throw e;
  }
}

function guestFullName(g: { firstName: string; lastName: string | null }): string {
  return `${g.firstName} ${g.lastName ?? ''}`.trim();
}

/** Pending balance of a sale (total − payments), never negative. */
function saleBalance(sale: SaleWithRelations): number {
  const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);
  return round(Math.max(0, Number(sale.total) - paid));
}

export interface GuestDebtsResult {
  guest: { id: string; documentType: string; documentNumber: string; fullName: string; blacklisted: boolean };
  items: { id: string; createdAt: Date; total: number; paid: number; balance: number; summary: string }[];
  total: number;
}
export type GuestDebtsPaid = GuestDebtsResult & { collected: number };

// Idempotency/concurrency guard of the guest debt payment (Payment has no opToken column): results by
// token are kept for a short time in memory and only one payment per guest is processed at a time.
// The backend runs as a single process, so this covers double-click and client retries.
const GUEST_PAY_TOKEN_TTL_MS = 10 * 60 * 1000;
const guestPayResults = new Map<string, { at: number; result: GuestDebtsPaid }>();
const guestPayInFlight = new Set<string>();

function pruneGuestPayResults(now: number): void {
  for (const [k, v] of guestPayResults) if (now - v.at > GUEST_PAY_TOKEN_TTL_MS) guestPayResults.delete(k);
}

export const salesService = {
  /** Pending debts of an external customer in the active branch (OPEN sales linked to the guest, no stay). */
  async guestDebts(scope: RequestScope, guestId: string): Promise<GuestDebtsResult> {
    const branchId = requireActiveBranch(scope);
    const guest = await guestsRepository.findById(guestId);
    if (!guest) throw new NotFoundError('Cliente no encontrado');
    const sales = await salesRepository.listGuestOpenSales(branchId, guestId);
    const items = sales
      .map((s) => {
        const balance = saleBalance(s);
        const paid = round(Number(s.total) - balance);
        return {
          id: s.id,
          createdAt: s.createdAt,
          total: round(Number(s.total)),
          paid,
          balance,
          summary: s.items.map((i) => `${i.description}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(', '),
        };
      })
      .filter((s) => s.balance > 0.001);
    return {
      guest: {
        id: guest.id,
        documentType: guest.documentType,
        documentNumber: guest.documentNumber,
        fullName: guestFullName(guest),
        blacklisted: guest.blacklisted,
      },
      items,
      total: round(items.reduce((a, i) => a + i.balance, 0)),
    };
  },

  /**
   * Collects an external customer's debt: the amount is applied to their OPEN sales (oldest first),
   * one Payment per portion (sale × method) in the CURRENT open cash session, marking each sale PAID
   * when covered. Mirrors the stay debt payment (POST /stays/:id/pay). Overpayment is rejected.
   */
  async payGuestDebts(scope: RequestScope, dto: PayGuestDebtsDto): Promise<GuestDebtsPaid> {
    const branchId = requireActiveBranch(scope);
    const now = Date.now();
    pruneGuestPayResults(now);
    const tokenKey = dto.opToken ? `${branchId}:${dto.opToken}` : null;
    if (tokenKey) {
      const prev = guestPayResults.get(tokenKey);
      if (prev) return prev.result;
    }
    const lockKey = `${branchId}:${dto.guestId}`;
    if (guestPayInFlight.has(lockKey)) throw new ConflictError('Ya se está registrando un cobro para este cliente. Espera un momento.');
    guestPayInFlight.add(lockKey);
    try {
      const guest = await guestsRepository.findById(dto.guestId);
      if (!guest) throw new NotFoundError('Cliente no encontrado');

      const entries = dto.payments
        .map((p) => ({ method: p.method, amount: round(p.amount), reference: p.reference?.trim() || null }))
        .filter((p) => p.amount > 0);
      const amount = round(entries.reduce((a, e) => a + e.amount, 0));
      if (!entries.length || amount <= 0) throw new ValidationError('El monto debe ser mayor a 0.');

      const session = await cashRepository.findOpen(branchId);
      if (!session) throw new ConflictError('Debes abrir caja para registrar el cobro de la deuda.');

      const openSales = await salesRepository.listGuestOpenSales(branchId, dto.guestId);
      const pending = round(openSales.reduce((a, s) => a + saleBalance(s), 0));
      if (pending <= 0) throw new ValidationError('Este cliente no tiene deudas pendientes.');
      if (amount > pending + 0.001) {
        throw new ValidationError(`El cobro (S/ ${amount.toFixed(2)}) excede la deuda pendiente (S/ ${pending.toFixed(2)}).`);
      }

      // POS commission is not business income: the NET payment is recorded with the commission
      // snapshot in force when collecting (historical audit independent of future rates).
      const cfg = await operationsConfigService.get(scope);
      // Money "buckets" per method drained over the sales (oldest first), keeping the mixed-payment breakdown.
      const buckets = entries.map((e) => ({ ...e, left: e.amount }));
      let bi = 0;
      const allocations: { saleId: string; payments: SalePaymentInput[]; markPaid: boolean; setSession: boolean }[] = [];
      for (const s of openSales) {
        let saldo = saleBalance(s);
        if (saldo <= 0) continue;
        const portions: SalePaymentInput[] = [];
        let allocated = 0;
        while (saldo > 0.001 && bi < buckets.length) {
          const b = buckets[bi];
          if (b.left <= 0.001) { bi++; continue; }
          const pay = round(Math.min(saldo, b.left));
          const snap = commissionSnapshot(cfg, b.method, pay);
          portions.push({ method: b.method, amount: pay, reference: b.reference, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged });
          b.left = round(b.left - pay);
          saldo = round(saldo - pay);
          allocated = round(allocated + pay);
        }
        if (!portions.length) break;
        allocations.push({ saleId: s.id, payments: portions, markPaid: saldo <= 0.001, setSession: !s.cashSessionId && allocated > 0 });
      }

      await salesRepository.settleSales({ branchId, cashSessionId: session.id, createdByUserId: scope.userId, allocations });

      const name = guestFullName(guest);
      const methodsLabel = entries.map((e) => e.method).join(' + ');
      void recordActivity(scope, {
        activity: 'DEBT_PAYMENT', area: 'VENTAS', roomId: null, entityId: guest.id,
        reference: `Cliente ${name}`,
        detail: `${name} (${guest.documentType} ${guest.documentNumber}) · S/ ${amount.toFixed(2)} cobrados · ${methodsLabel}`,
        meta: { amount, methods: methodsLabel, payments: entries, guestId: guest.id, saleIds: allocations.map((a) => a.saleId) },
      });

      const result = { ...(await salesService.guestDebts(scope, dto.guestId)), collected: amount };
      if (tokenKey) guestPayResults.set(tokenKey, { at: Date.now(), result });
      return result;
    } finally {
      guestPayInFlight.delete(lockKey);
    }
  },

  async create(scope: RequestScope, dto: CreateSaleDto) {
    const branchId = requireActiveBranch(scope);

    // Idempotencia: si ya se procesó una venta con este token, se devuelve esa (anti doble-clic/reintento).
    if (dto.opToken) {
      const dup = await prisma.sale.findFirst({ where: { branchId, opToken: dto.opToken }, include: { items: true, payments: true } });
      if (dup) return serialize(dup);
    }

    // Toda venta (con o sin pago, incluido el cargo a crédito) requiere un turno de caja abierto.
    // Sin caja, recepción solo puede verificar/visualizar; para operar con dinero debe abrir caja.
    const session = await cashRepository.findOpen(branchId);
    if (!session) throw new ConflictError('Debes abrir caja para registrar ventas o cargos. Sin caja abierta solo puedes verificar y visualizar.');

    if (dto.stayId) {
      const stay = await prisma.stay.findUnique({ where: { id: dto.stayId } });
      if (!stay || stay.branchId !== branchId) throw new ValidationError('Estancia inválida');
    }
    // Customer of the sale: an existing guest (guestId) or one identified by document, found or
    // registered in the global Guest registry (never duplicated: type + number is unique).
    let guestId: string | null = dto.guestId ?? null;
    if (guestId) {
      const guest = await guestsRepository.findById(guestId);
      if (!guest) throw new ValidationError('Cliente inválido');
    } else if (dto.customerDocNumber) {
      guestId = await resolveCustomerGuest(dto);
    }

    // Almacén de origen del stock: por defecto el general (PRODUCTS); si la venta es
    // de recepción/frigobar, descuenta del almacén de esa área (se crea si no existe).
    let wh = await productsRepository.defaultWarehouse(branchId);
    if (dto.sourceArea === 'RECEPTION' || dto.sourceArea === 'FRIGOBAR') {
      const areaName = dto.sourceArea === 'RECEPTION' ? 'Recepción' : 'Almacén Frigobar';
      let areaWh = await prisma.warehouse.findFirst({ where: { branchId, type: dto.sourceArea } });
      if (!areaWh) areaWh = await prisma.warehouse.create({ data: { branchId, name: areaName, type: dto.sourceArea } });
      wh = areaWh;
    }

    const lines: SaleLineInput[] = [];
    const stockDecrements: { productId: string; warehouseId: string; quantity: number; unitCost: number | null }[] = [];

    for (const item of dto.items) {
      if (item.productId) {
        const product = await prisma.product.findUnique({ where: { id: item.productId } });
        if (!product || product.branchId !== branchId) {
          throw new ValidationError('Producto inválido en la venta');
        }
        const unitPrice = item.unitPrice ?? Number(product.salePrice);
        const unitCost = product.cost != null ? Number(product.cost) : null;
        const subtotal = round(unitPrice * item.quantity);
        lines.push({
          productId: product.id,
          itemId: null,
          description: item.description || product.name,
          quantity: item.quantity,
          unitPrice,
          unitCost,
          subtotal,
          conceptKind: item.conceptKind ?? null,
          courtesy: item.courtesy ?? false,
          modality: item.modality ?? (item.courtesy ? 'CORTESIA' : 'VENTA'),
          stayBenefitId: item.stayBenefitId ?? null,
        });
        stockDecrements.push({ productId: product.id, warehouseId: wh.id, quantity: item.quantity, unitCost });
      } else {
        const unitPrice = item.unitPrice ?? 0;
        lines.push({
          productId: null,
          itemId: null,
          description: item.description as string,
          quantity: item.quantity,
          unitPrice,
          unitCost: null,
          subtotal: round(unitPrice * item.quantity),
          conceptKind: item.conceptKind ?? null,
          courtesy: item.courtesy ?? false,
          modality: item.modality ?? (item.courtesy ? 'CORTESIA' : 'VENTA'),
          stayBenefitId: item.stayBenefitId ?? null,
        });
      }
    }

    const goodsTotal = round(lines.reduce((acc, l) => acc + l.subtotal, 0));

    // La comisión POS (5% de tarjeta) NO es ingreso del negocio: la retiene el proveedor. El sistema
    // registra el pago NETO, pero congela en cada pago un SNAPSHOT de la comisión vigente al cobrar
    // (%, monto y total cobrado en POS) para auditoría/conciliación histórica que no dependa de la
    // tasa futura de Configuración Operativa.
    const opsCfg = await operationsConfigService.get(scope);
    const payments: SalePaymentInput[] = dto.payments.map((p) => {
      const amount = round(p.amount);
      const snap = commissionSnapshot(opsCfg, p.method, amount);
      return { method: p.method, amount, reference: p.reference || null, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged };
    });

    const total = round(goodsTotal);
    const paid = round(payments.reduce((acc, p) => acc + p.amount, 0));
    if (paid > total) throw new ValidationError('El pago excede el total de la venta');
    const status = total > 0 && paid >= total ? 'PAID' : 'OPEN';
    // Credit to an external customer (no stay) must be traceable to an identified customer: anonymous
    // credit would be an unrecoverable receivable. Scoped to the reception board (sourceArea RECEPTION) so the
    // existing Finanzas › Pagos flow keeps its current behaviour.
    if (dto.sourceArea === 'RECEPTION' && !dto.stayId && !guestId && paid < total - 0.001) {
      throw new ValidationError('Para dejar un adeudo a un cliente externo identifica al cliente con su documento.');
    }

    // Pago con VUELTO (saldo de vuelto de la estancia): no ingresa efectivo nuevo. Se valida contra el
    // saldo pendiente ANTES de crear la venta, y se consume DESPUÉS (marca CONSUMIDO al llegar a 0).
    const vueltoUsed = round(payments.filter((p) => p.method === 'VUELTO').reduce((a, p) => a + p.amount, 0));
    if (vueltoUsed > 0) {
      if (!dto.stayId) throw new ValidationError('El pago con Vuelto requiere una estancia.');
      const remaining = await changeCreditsService.remainingForStay(branchId, dto.stayId);
      if (vueltoUsed > remaining + 0.001) throw new ValidationError(`El vuelto disponible (S/ ${remaining.toFixed(2)}) no cubre el monto (S/ ${vueltoUsed.toFixed(2)}).`);
    }

    try {
      const sale = await salesRepository.create({
        branchId,
        stayId: dto.stayId ?? null,
        guestId,
        customerName: dto.customerName || null,
        cashSessionId: session?.id ?? null,
        total,
        status,
        opToken: dto.opToken ?? null,
        createdByUserId: scope.userId,
        items: lines,
        payments,
        stockDecrements,
      });
      if (vueltoUsed > 0 && dto.stayId) await changeCreditsService.consumeForStay(branchId, dto.stayId, vueltoUsed);
      void (async () => {
        let ref = dto.customerName ? `Cliente ${dto.customerName}` : `Venta #${sale.id.slice(0, 8)}`;
        let roomId: string | null = null;
        if (dto.stayId) {
          const st = await prisma.stay.findUnique({ where: { id: dto.stayId }, select: { roomId: true, room: { select: { number: true } } } }).catch(() => null);
          if (st?.room?.number) { ref = `Hab. ${st.room.number}`; roomId = st.roomId; }
        }
        const itemsDesc = sale.items.map((i) => `${i.description}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(' + ');
        const methods = payments.map((p) => p.method).join(' + ');
        const isFrigobar = dto.sourceArea === 'FRIGOBAR';
        // El cobro de servicios/penalidades registra su propia bitácora por modalidad (entrega incluida,
        // cortesía, venta de servicio, penalidad) → no duplicar con un genérico "Registró una venta".
        if (dto.suppressActivity) return;
        await recordActivity(scope, {
          activity: isFrigobar ? 'FRIGOBAR' : 'SALE', area: isFrigobar ? 'FRIGOBAR' : 'VENTAS', roomId, entityId: sale.id, reference: ref,
          detail: isFrigobar
            ? `Consumo registrado · ${itemsDesc} · S/ ${Number(sale.total).toFixed(2)}${methods ? ` · ${methods}` : ' · a cuenta'}`
            : `${sale.items.length} ítem(es) · ${itemsDesc} · Total S/ ${Number(sale.total).toFixed(2)}${methods ? ` · ${methods}` : ' · a cuenta'}`,
          meta: { saleId: sale.id, total: Number(sale.total), items: sale.items.map((i) => ({ desc: i.description, qty: i.quantity, subtotal: Number(i.subtotal) })), methods: methods || null, customer: dto.customerName ?? null, guestId, stayId: dto.stayId ?? null, sourceArea: dto.sourceArea ?? null },
        });
      })();
      return serialize(sale);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('STOCK_INSUFFICIENT')) {
        throw new ValidationError('Stock insuficiente para uno de los productos');
      }
      // Carrera con el mismo opToken: otra solicitud ya creó la venta → devolver esa (idempotente).
      if (dto.opToken && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const dup = await prisma.sale.findFirst({ where: { branchId, opToken: dto.opToken }, include: { items: true, payments: true } });
        if (dup) return serialize(dup);
      }
      throw err;
    }
  },

  async getById(scope: RequestScope, id: string) {
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Venta no encontrada');
    return serialize(sale);
  },

  async list(
    scope: RequestScope,
    params: PaginationParams,
    filters: { status?: string; cashSessionId?: string; stayId?: string },
  ) {
    const branchId = requireActiveBranch(scope);
    const where: Prisma.SaleWhereInput = { branchId };
    if (filters.status) where.status = filters.status;
    if (filters.cashSessionId) where.cashSessionId = filters.cashSessionId;
    if (filters.stayId) where.stayId = filters.stayId;
    const { skip, take } = toPrismaPaging(params);
    const [rows, total] = await Promise.all([
      salesRepository.list({ where, skip, take, orderBy: buildOrderBy(params, SORTABLE, 'createdAt') }),
      salesRepository.count(where),
    ]);
    return { items: rows.map(serialize), meta: pageMeta(params, total) };
  },

  async cancel(scope: RequestScope, id: string, reason?: string) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('La venta ya está anulada');

    // Restitución de stock: los movimientos SALE enlazados a la venta devuelven su cantidad al almacén.
    // - Si la venta pertenece al TURNO ACTUAL (caja abierta) → se ELIMINA la salida (como si no hubiera
    //   ocurrido): la salida desaparece del Kardex y el stock vuelve.
    // - Si es de un turno YA CERRADO → no se toca la historia: se registra un AJUSTE POSITIVO trazable.
    const saleMovs = await prisma.inventoryMovement.findMany({ where: { saleId: id, type: 'SALE' } });
    const openSession = await cashRepository.findOpen(branchId);
    const isCurrentTurn = !!sale.cashSessionId && !!openSession && openSession.id === sale.cashSessionId;

    await prisma.$transaction(async (tx) => {
      await tx.sale.update({ where: { id }, data: { status: 'CANCELLED' } });
      for (const mv of saleMovs) {
        const qty = Math.abs(mv.quantity); // cantidad vendida (el movimiento SALE es negativo)
        if (qty <= 0) continue;
        await applyStockTx(tx, mv.productId, mv.warehouseId, qty); // devuelve el stock
        if (isCurrentTurn) {
          await tx.inventoryMovement.delete({ where: { id: mv.id } });
        } else {
          await createMovementTx(tx, {
            branchId, productId: mv.productId, warehouseId: mv.warehouseId, type: 'ADJUST', quantity: qty,
            unitCost: mv.unitCost != null ? Number(mv.unitCost) : null, reference: 'Anulación de venta',
            adjustType: 'ANULACION_VENTA', cashSessionId: openSession?.id ?? null, refMovementId: mv.id,
            saleId: id, createdByUserId: scope.userId,
          });
        }
      }
      // Libera el cupo de los beneficios incluidos consumidos por esta venta y cancela sus pedidos.
      for (const it of sale.items) {
        if (it.modality === 'INCLUIDO' && it.stayBenefitId && !it.voided) {
          await tx.stayBenefit.updateMany({ where: { id: it.stayBenefitId }, data: { deliveredQty: { decrement: it.quantity } } });
        }
      }
      await tx.serviceOrder.updateMany({ where: { saleId: id, operationalStatus: { not: 'CANCELLED' } }, data: { operationalStatus: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason?.trim() || 'Anulación de venta' } });
      // §10 Anulación de renovación: cancela los beneficios FUTUROS no usados que originó esta venta y
      // PRESERVA los ya entregados (en parciales, baja la cantidad incluida a lo entregado → 0 disponible).
      const renewBens = await tx.stayBenefit.findMany({ where: { saleId: id, status: 'ACTIVE' } });
      for (const b of renewBens) {
        if (b.deliveredQty <= 0) await tx.stayBenefit.updateMany({ where: { id: b.id, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
        else if (b.includedQty > b.deliveredQty) await tx.stayBenefit.update({ where: { id: b.id }, data: { includedQty: b.deliveredQty } });
      }
    });

    const result = serialize((await salesRepository.findById(id))!);
    // Huella de auditoría: anular una venta ya cerrada marca su caja como AJUSTADA.
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'VOID', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ total: Number(sale.total), status: sale.status }),
        afterJson: JSON.stringify({ status: 'CANCELLED', stockRestored: saleMovs.length > 0, mode: isCurrentTurn ? 'REMOVED' : 'ADJUSTED' }),
        reason: reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    void recordActivity(scope, {
      activity: 'SALE_VOID', area: 'VENTAS', entityId: id, reference: `Venta #${id.slice(0, 8)}`,
      detail: `Venta anulada · S/ ${Number(sale.total).toFixed(2)}${reason?.trim() ? ` · Motivo: ${reason.trim()}` : ''}`,
      meta: { saleId: id, amount: Number(sale.total), reason: reason?.trim() || null, methods: sale.payments.map((p) => p.method).join(' + ') || null, mode: isCurrentTurn ? 'REMOVED' : 'ADJUSTED' },
    });
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return result;
  },

  /**
   * Anula los CARGOS de una venta CONSERVANDO los pagos como ingreso (para el neteo de devolución al
   * anular check-in/renovación). Opcionalmente agrega una línea de PENALIDAD cubierta por lo pagado.
   * Devuelve lo pagado (base para la devolución = pagado − penalidad). Repone stock de productos.
   */
  async voidAllLines(scope: RequestScope, id: string, opts: { reason?: string; penalty?: { amount: number; description: string } }) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('La venta ya está anulada');
    const paid = round(sale.payments.reduce((a, p) => a + Number(p.amount), 0));
    const saleMovs = await prisma.inventoryMovement.findMany({ where: { saleId: id, type: 'SALE' } });
    const openSession = await cashRepository.findOpen(branchId);
    const isCurrentTurn = !!sale.cashSessionId && !!openSession && openSession.id === sale.cashSessionId;
    const penaltyAmt = opts.penalty && opts.penalty.amount > 0 ? round(opts.penalty.amount) : 0;
    await prisma.$transaction(async (tx) => {
      for (const it of sale.items) {
        if (it.voided) continue;
        await tx.saleItem.update({ where: { id: it.id }, data: { voided: true, voidedAt: new Date(), voidedByUserId: scope.userId, voidReason: opts.reason?.trim() || 'Anulación' } });
        if (it.modality === 'INCLUIDO' && it.stayBenefitId) await tx.stayBenefit.updateMany({ where: { id: it.stayBenefitId }, data: { deliveredQty: { decrement: it.quantity } } });
      }
      for (const mv of saleMovs) {
        const qty = Math.abs(mv.quantity); if (qty <= 0) continue;
        await applyStockTx(tx, mv.productId, mv.warehouseId, qty);
        if (isCurrentTurn) await tx.inventoryMovement.delete({ where: { id: mv.id } });
        else await createMovementTx(tx, { branchId, productId: mv.productId, warehouseId: mv.warehouseId, type: 'ADJUST', quantity: qty, unitCost: mv.unitCost != null ? Number(mv.unitCost) : null, reference: 'Anulación de operación', adjustType: 'ANULACION_VENTA', cashSessionId: openSession?.id ?? null, refMovementId: mv.id, saleId: id, createdByUserId: scope.userId });
      }
      if (penaltyAmt > 0) {
        await tx.saleItem.create({ data: { saleId: id, description: opts.penalty!.description, quantity: 1, unitPrice: penaltyAmt, subtotal: penaltyAmt, conceptKind: 'PENALTY', modality: 'VENTA' } });
      }
      // El cargo queda en la penalidad (o 0). Si hubo pago, el ingreso se conserva (status PAID) y el
      // sobrante se devolverá; si no hubo pago y hay penalidad, queda como deuda (OPEN).
      await tx.sale.update({ where: { id }, data: { total: penaltyAmt, status: penaltyAmt > 0 && paid >= penaltyAmt ? 'PAID' : penaltyAmt > 0 ? 'OPEN' : paid > 0 ? 'PAID' : 'OPEN' } });
      await tx.serviceOrder.updateMany({ where: { saleId: id, operationalStatus: { not: 'CANCELLED' } }, data: { operationalStatus: 'CANCELLED', cancelledAt: new Date(), cancelReason: opts.reason?.trim() || 'Anulación' } });
    });
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'VOID', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ total: Number(sale.total), status: sale.status, paid }),
        afterJson: JSON.stringify({ chargesVoided: true, penalty: penaltyAmt, paidKept: paid, reason: opts.reason?.trim() || null }),
        reason: opts.reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return { paid, penalty: penaltyAmt };
  },

  /** Corrige el método de pago de una venta (desde el detalle de caja). */
  async correct(scope: RequestScope, id: string, dto: { method: string; reason?: string }) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('No se puede corregir una venta anulada');
    const beforeMethods = [...new Set((sale.payments ?? []).map((p) => p.method))];
    const result = serialize((await salesRepository.setPaymentsMethod(id, dto.method))!);
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'CORRECTION', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ methods: beforeMethods }), afterJson: JSON.stringify({ method: dto.method }),
        reason: dto.reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    void recordActivity(scope, {
      activity: 'SALE_CORRECTION', area: 'VENTAS', entityId: id, reference: `Venta #${id.slice(0, 8)}`,
      detail: `Corrección de venta · Método ${beforeMethods.join(' + ') || '—'} → ${dto.method}${dto.reason?.trim() ? ` · ${dto.reason.trim()}` : ''}`,
      meta: { saleId: id, before: beforeMethods, afterMethod: dto.method, reason: dto.reason?.trim() || null },
    });
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return result;
  },

  /**
   * Corrige el DESGLOSE de pagos de una venta (método+monto por línea) SIN cambiar el total cobrado.
   * Caso típico: la recepción registró un pago mixto como un solo medio (p. ej. Yape 31 cuando fue
   * Yape 25 + Efectivo 6) → se re-reparte para que cada medio cuadre. Recalcula el snapshot de comisión.
   */
  async correctPayments(scope: RequestScope, id: string, dto: { payments: { method: string; amount: number; reference?: string }[]; reason?: string }) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('No se puede corregir una venta anulada');
    // El Vuelto afecta el saldo de cambio de la estancia; para no descuadrarlo, no se corrige por aquí.
    if (sale.payments.some((p) => p.method === 'VUELTO') || dto.payments.some((p) => p.method === 'VUELTO')) {
      throw new ConflictError('No se puede corregir el desglose de ventas con Vuelto. Anula y vuelve a registrar.');
    }
    const currentPaid = round(sale.payments.reduce((a, p) => a + Number(p.amount), 0));
    const newSum = round(dto.payments.reduce((a, p) => a + p.amount, 0));
    if (Math.abs(newSum - currentPaid) > 0.01) {
      throw new ValidationError(`El desglose (S/ ${newSum.toFixed(2)}) debe sumar exactamente lo cobrado en la venta (S/ ${currentPaid.toFixed(2)}).`);
    }
    const opsCfg = await operationsConfigService.get(scope);
    const payments: SalePaymentInput[] = dto.payments.map((p) => {
      const amount = round(p.amount);
      const snap = commissionSnapshot(opsCfg, p.method, amount);
      return { method: p.method, amount, reference: p.reference?.trim() || null, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged };
    });
    const beforeMethods = sale.payments.map((p) => `${p.method}:${Number(p.amount).toFixed(2)}`);
    const result = serialize((await salesRepository.replacePayments(id, branchId, sale.cashSessionId, scope.userId, payments))!);
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'CORRECTION', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ payments: beforeMethods }),
        afterJson: JSON.stringify({ payments: payments.map((p) => `${p.method}:${p.amount.toFixed(2)}`) }),
        reason: dto.reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    void recordActivity(scope, {
      activity: 'SALE_CORRECTION', area: 'VENTAS', entityId: id, reference: `Venta #${id.slice(0, 8)}`,
      detail: `Corrección de venta · Desglose ${beforeMethods.join(', ')} → ${payments.map((p) => `${p.method}:${p.amount.toFixed(2)}`).join(', ')}${dto.reason?.trim() ? ` · ${dto.reason.trim()}` : ''}`,
      meta: { saleId: id, before: beforeMethods, after: payments.map((p) => `${p.method}:${p.amount.toFixed(2)}`), reason: dto.reason?.trim() || null },
    });
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return result;
  },

  /**
   * Corrección POR LÍNEA: cambia el PRODUCTO de una línea (a otro del mismo o DISTINTO precio), el
   * desglose de pagos y la habitación/origen; no cambia cantidad. Al cambiar de producto ajusta el
   * stock con un AJUSTE trazable (devuelve el anterior, descuenta el nuevo; no toca la salida SALE
   * original) y, si el precio difiere, recalcula el importe de la línea y el total de la venta: el
   * desglose de pagos debe sumar el nuevo total. Deja huella CORRECTION y reabre la auditoría.
   */
  async correctSaleLines(scope: RequestScope, id: string, dto: { items: { id: string; productId?: string | null }[]; payments: { method: string; amount: number; reference?: string }[]; stayId?: string | null; reason?: string }) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('No se puede corregir una venta anulada');
    if (sale.payments.some((p) => p.method === 'VUELTO') || dto.payments.some((p) => p.method === 'VUELTO')) {
      throw new ConflictError('No se puede corregir por línea una venta con Vuelto. Anula y vuelve a registrar.');
    }
    const byId = new Map(sale.items.map((it) => [it.id, it]));
    if (dto.items.some((di) => !byId.has(di.id))) throw new ValidationError('Alguna línea no pertenece a la venta.');

    // CAMBIO DE PRODUCTO: puede ser a un producto de DISTINTO precio. El importe de la línea y el
    // total de la venta se recalculan; el desglose de pagos debe sumar el nuevo total.
    const swaps: { item: (typeof sale.items)[number]; newProdId: string; newName: string; newPrice: number; newCost: number | null }[] = [];
    for (const di of dto.items) {
      const it = byId.get(di.id)!;
      if (di.productId && di.productId !== it.productId) {
        if (it.voided) throw new ConflictError('No se puede cambiar el producto de una línea anulada.');
        const np = await prisma.product.findUnique({ where: { id: di.productId } });
        if (!np || np.branchId !== branchId) throw new ValidationError('Producto de reemplazo inválido.');
        swaps.push({ item: it, newProdId: np.id, newName: np.name, newPrice: round(Number(np.salePrice)), newCost: np.cost != null ? Number(np.cost) : null });
      }
    }
    // Diferencia de importe por los cambios de producto: (nuevo precio − precio anterior) × cantidad.
    const swapDelta = round(swaps.reduce((a, s) => a + (s.newPrice - round(Number(s.item.unitPrice))) * s.item.quantity, 0));

    // El desglose debe sumar el NUEVO total = lo cobrado + la diferencia por los cambios de producto.
    const currentPaid = round(sale.payments.reduce((a, p) => a + Number(p.amount), 0));
    const targetTotal = round(currentPaid + swapDelta);
    const paySum = round(dto.payments.reduce((a, p) => a + p.amount, 0));
    if (Math.abs(paySum - targetTotal) > 0.01) {
      const base = swapDelta !== 0
        ? `el nuevo total (S/ ${targetTotal.toFixed(2)}) tras el cambio de producto`
        : `lo cobrado en la venta (S/ ${targetTotal.toFixed(2)})`;
      throw new ValidationError(`El desglose (S/ ${paySum.toFixed(2)}) debe sumar ${base}.`);
    }
    // Habitación / origen: re-vincular la venta a otra estancia (habitación correcta).
    if (dto.stayId) {
      const stay = await prisma.stay.findUnique({ where: { id: dto.stayId } });
      if (!stay || stay.branchId !== branchId) throw new ValidationError('Estancia (habitación) inválida.');
    }
    // Almacén de cada línea (del movimiento SALE enlazado; si no existe, el almacén por defecto).
    const saleMovs = await prisma.inventoryMovement.findMany({ where: { saleId: id, type: 'SALE' } });
    const whByProduct = new Map(saleMovs.map((m) => [m.productId, m.warehouseId]));
    const defaultWh = await productsRepository.defaultWarehouse(branchId);
    const opsCfg = await operationsConfigService.get(scope);
    const payments: SalePaymentInput[] = dto.payments.map((p) => {
      const amount = round(p.amount);
      const snap = commissionSnapshot(opsCfg, p.method, amount);
      return { method: p.method, amount, reference: p.reference?.trim() || null, commissionPct: snap.commissionPct, commissionAmount: snap.commissionAmount, grossCharged: snap.grossCharged };
    });

    try {
      await prisma.$transaction(async (tx) => {
        for (const sw of swaps) {
          const wh = (sw.item.productId ? whByProduct.get(sw.item.productId) : null) ?? defaultWh.id;
          const qty = sw.item.quantity;
          // +stock al producto original vendido, −stock al producto realmente entregado (ambos AJUSTES).
          if (sw.item.productId) {
            await applyStockTx(tx, sw.item.productId, wh, qty);
            await createMovementTx(tx, { branchId, productId: sw.item.productId, warehouseId: wh, type: 'ADJUST', quantity: qty, reference: `Cambio de producto (devuelve ${sw.item.description})`, adjustType: 'CORRECCION_PRODUCTO', cashSessionId: sale.cashSessionId, saleId: id, createdByUserId: scope.userId });
          }
          await applyStockTx(tx, sw.newProdId, wh, -qty);
          await createMovementTx(tx, { branchId, productId: sw.newProdId, warehouseId: wh, type: 'ADJUST', quantity: -qty, reference: `Cambio de producto (entrega ${sw.newName})`, adjustType: 'CORRECCION_PRODUCTO', cashSessionId: sale.cashSessionId, saleId: id, createdByUserId: scope.userId });
          // El importe de la línea sigue el precio del nuevo producto (puede diferir del anterior).
          await tx.saleItem.update({ where: { id: sw.item.id }, data: { productId: sw.newProdId, description: sw.newName, unitPrice: sw.newPrice, subtotal: round(sw.newPrice * qty), unitCost: sw.newCost } });
        }
        // El total de la venta se ajusta por la diferencia de precio de los cambios de producto.
        if (swapDelta !== 0) await tx.sale.update({ where: { id }, data: { total: round(Number(sale.total) + swapDelta) } });
        if (dto.stayId) await tx.sale.update({ where: { id }, data: { stayId: dto.stayId } });
        await tx.payment.deleteMany({ where: { saleId: id } });
        await tx.payment.createMany({ data: payments.map((p) => ({ saleId: id, branchId, cashSessionId: sale.cashSessionId, method: p.method, amount: p.amount, reference: p.reference, commissionPct: p.commissionPct ?? null, commissionAmount: p.commissionAmount ?? null, grossCharged: p.grossCharged ?? null, createdByUserId: scope.userId })) });
      });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('STOCK_INSUFFICIENT')) throw new ValidationError('Stock insuficiente del producto de reemplazo.');
      throw err;
    }

    const result = serialize((await salesRepository.findById(id))!);
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'CORRECTION', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ items: sale.items.map((it) => it.description), payments: sale.payments.map((p) => `${p.method}:${Number(p.amount).toFixed(2)}${p.reference ? '/' + p.reference : ''}`), stayId: sale.stayId }),
        afterJson: JSON.stringify({ swaps: swaps.map((s) => `${s.item.description} (S/${Number(s.item.unitPrice).toFixed(2)}) → ${s.newName} (S/${s.newPrice.toFixed(2)})`), payments: payments.map((p) => `${p.method}:${p.amount.toFixed(2)}${p.reference ? '/' + p.reference : ''}`), stayId: dto.stayId ?? sale.stayId, impacto: { inventario: swaps.length ? 'ajuste ±cantidad por cambio de producto' : 'n/a', caja: swapDelta !== 0 ? `total ${swapDelta > 0 ? '+' : ''}${swapDelta.toFixed(2)} (nuevo S/ ${round(Number(sale.total) + swapDelta).toFixed(2)})` : 'sin cambio de importe' } }),
        reason: dto.reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    void recordActivity(scope, {
      activity: 'SALE_CORRECTION', area: 'VENTAS', entityId: id, reference: `Venta #${id.slice(0, 8)}`,
      detail: `Corrección de venta · ${swaps.map((s) => `${s.item.description} → ${s.newName}`).join(', ') || 'ajuste'}${swapDelta !== 0 ? ` · Total ${swapDelta > 0 ? '+' : ''}${swapDelta.toFixed(2)}` : ''}${dto.reason?.trim() ? ` · ${dto.reason.trim()}` : ''}`,
      meta: { saleId: id, swaps: swaps.map((s) => `${s.item.description} → ${s.newName}`), swapDelta, stayId: dto.stayId ?? sale.stayId, reason: dto.reason?.trim() || null },
    });
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return result;
  },

  /**
   * Anula UNA línea de la venta (Fase D). Corrección administrativa: la línea se EXCLUYE de los totales
   * válidos pero se conserva como ANULADA para auditoría; NO toca las demás líneas ni los pagos (el
   * tratamiento del dinero efectivamente devuelto se define en un flujo aparte). Si es producto, devuelve
   * stock con un AJUSTE trazable. Si era la última línea vigente, equivale a anular toda la venta.
   */
  async voidLine(scope: RequestScope, id: string, dto: { itemId: string; reason?: string }) {
    const branchId = requireActiveBranch(scope);
    const sale = await salesRepository.findById(id);
    if (!sale || sale.branchId !== branchId) throw new NotFoundError('Venta no encontrada');
    if (sale.status === 'CANCELLED') throw new ConflictError('La venta ya está anulada');
    const item = sale.items.find((it) => it.id === dto.itemId);
    if (!item) throw new ValidationError('La línea no pertenece a esta venta');
    if (item.voided) throw new ConflictError('La línea ya está anulada');
    const activeItems = sale.items.filter((it) => !it.voided);
    // Última línea vigente → anular toda la venta (usa el flujo de anulación completa).
    if (activeItems.length <= 1) return this.cancel(scope, id, dto.reason);

    const qty = item.quantity;
    const newTotal = round(activeItems.filter((it) => it.id !== item.id).reduce((a, it) => a + Number(it.subtotal), 0));
    // Almacén del producto (del movimiento SALE enlazado; si no existe, el almacén por defecto).
    let stockRestored = false;
    let wh: string | null = null;
    if (item.productId) {
      const saleMovs = await prisma.inventoryMovement.findMany({ where: { saleId: id, type: 'SALE', productId: item.productId } });
      wh = saleMovs[0]?.warehouseId ?? (await productsRepository.defaultWarehouse(branchId)).id;
    }
    await prisma.$transaction(async (tx) => {
      await tx.saleItem.update({ where: { id: item.id }, data: { voided: true, voidedAt: new Date(), voidedByUserId: scope.userId, voidReason: dto.reason?.trim() || null } });
      // Línea incluida en tarifa anulada → libera el cupo del beneficio y cancela su pedido.
      if (item.modality === 'INCLUIDO' && item.stayBenefitId) {
        await tx.stayBenefit.updateMany({ where: { id: item.stayBenefitId }, data: { deliveredQty: { decrement: item.quantity } } });
        await tx.serviceOrder.updateMany({ where: { saleItemId: item.id, operationalStatus: { not: 'CANCELLED' } }, data: { operationalStatus: 'CANCELLED', cancelledAt: new Date(), cancelReason: dto.reason?.trim() || 'Anulación de línea' } });
      }
      if (item.productId && wh) {
        await applyStockTx(tx, item.productId, wh, qty); // devuelve el stock de la línea anulada
        await createMovementTx(tx, {
          branchId, productId: item.productId, warehouseId: wh, type: 'ADJUST', quantity: qty,
          reference: 'Anulación de línea', adjustType: 'ANULACION_LINEA', cashSessionId: sale.cashSessionId,
          saleId: id, createdByUserId: scope.userId,
        });
        stockRestored = true;
      }
      // El total válido excluye la línea anulada. Los PAGOS no se tocan (tratamiento de dinero aparte).
      await tx.sale.update({ where: { id }, data: { total: newTotal } });
    });

    const result = serialize((await salesRepository.findById(id))!);
    if (sale.cashSessionId) {
      await cashRepository.createIntervention({
        branchId, cashSessionId: sale.cashSessionId, type: 'VOID', targetKind: 'SALE', targetId: id,
        beforeJson: JSON.stringify({ line: { id: item.id, desc: item.description, qty, price: Number(item.unitPrice), subtotal: Number(item.subtotal) }, total: Number(sale.total) }),
        afterJson: JSON.stringify({ lineVoided: item.id, total: newTotal, impacto: { inventario: stockRestored ? `+${qty}` : 'n/a', caja: 'sin devolución (tratamiento de dinero aparte)', conciliacion: 'la línea deja de contar en los totales' } }),
        reason: dto.reason?.trim() || null, createdByUserId: scope.userId,
      });
      await cashRepository.markAdjusted(sale.cashSessionId);
    }
    void recordActivity(scope, {
      activity: 'SALE_VOID', area: 'VENTAS', entityId: id, reference: `Venta #${id.slice(0, 8)}`,
      detail: `Línea anulada · ${item.description} · S/ ${Number(item.subtotal).toFixed(2)}${dto.reason?.trim() ? ` · Motivo: ${dto.reason.trim()}` : ''}`,
      meta: { saleId: id, line: item.description, amount: Number(item.subtotal), newTotal, reason: dto.reason?.trim() || null },
    });
    await refreshSaleReservationMoney(id); // FASE 2 · cobrado en estadía de la reserva (si aplica)
    return result;
  },
};
