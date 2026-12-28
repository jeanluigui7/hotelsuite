import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { applyStockTx, createMovementTx } from '../movements/movements.repository';

const include = {
  items: true,
  payments: true,
} satisfies Prisma.SaleInclude;

export type SaleWithRelations = Prisma.SaleGetPayload<{ include: typeof include }>;

export interface SaleLineInput {
  productId: string | null;
  itemId: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  unitCost: number | null;
  subtotal: number;
  conceptKind?: string | null; // SERVICE | PENALTY (clasificación determinista de la línea)
  courtesy?: boolean;
  modality?: string; // VENTA | CORTESIA | INCLUIDO (modalidad explícita)
  stayBenefitId?: string | null; // beneficio consumido (modality=INCLUIDO)
}

export interface SalePaymentInput {
  method: string;
  amount: number;
  reference: string | null;
  // Snapshot de comisión POS congelado al cobrar (opcional; solo si el medio tiene comisión).
  commissionPct?: number | null;
  commissionAmount?: number | null;
  grossCharged?: number | null;
}

export const salesRepository = {
  list(args: {
    where: Prisma.SaleWhereInput;
    skip: number;
    take: number;
    orderBy: Prisma.SaleOrderByWithRelationInput;
  }) {
    return prisma.sale.findMany({ ...args, include });
  },
  count(where: Prisma.SaleWhereInput) {
    return prisma.sale.count({ where });
  },
  findById(id: string) {
    return prisma.sale.findUnique({ where: { id }, include });
  },

  /** Creates a sale, its items and payments, and decrements stock atomically. */
  create(data: {
    branchId: string;
    stayId: string | null;
    guestId: string | null;
    customerName: string | null;
    cashSessionId: string | null;
    total: number;
    status: string;
    opToken?: string | null;
    createdByUserId: string;
    items: SaleLineInput[];
    payments: SalePaymentInput[];
    stockDecrements: { productId: string; warehouseId: string; quantity: number; unitCost: number | null }[];
  }) {
    return prisma.$transaction(async (tx) => {
      // La venta se crea PRIMERO para enlazar sus movimientos de Kardex (saleId) → así al anular se
      // puede restituir el stock de forma precisa (eliminar la salida o compensar con un ajuste).
      const sale = await tx.sale.create({
        data: {
          branchId: data.branchId,
          stayId: data.stayId,
          guestId: data.guestId,
          customerName: data.customerName,
          cashSessionId: data.cashSessionId,
          total: data.total,
          status: data.status,
          opToken: data.opToken ?? null,
          createdByUserId: data.createdByUserId,
          items: { create: data.items },
          payments: {
            create: data.payments.map((p) => ({
              branchId: data.branchId,
              cashSessionId: data.cashSessionId,
              method: p.method,
              amount: p.amount,
              reference: p.reference,
              commissionPct: p.commissionPct ?? null,
              commissionAmount: p.commissionAmount ?? null,
              grossCharged: p.grossCharged ?? null,
              createdByUserId: data.createdByUserId,
            })),
          },
        },
        include,
      });

      // Guarded stock decrements + Kardex SALE movements (fail if insufficient), enlazados a la venta.
      for (const dec of data.stockDecrements) {
        await applyStockTx(tx, dec.productId, dec.warehouseId, -dec.quantity);
        await createMovementTx(tx, {
          branchId: data.branchId,
          productId: dec.productId,
          warehouseId: dec.warehouseId,
          type: 'SALE',
          quantity: -dec.quantity,
          unitCost: dec.unitCost,
          reference: 'Venta',
          cashSessionId: data.cashSessionId,
          saleId: sale.id,
          createdByUserId: data.createdByUserId,
        });
      }
      return sale;
    });
  },

  cancel(id: string) {
    return prisma.sale.update({ where: { id }, data: { status: 'CANCELLED' }, include });
  },

  /** OPEN sales of an external customer (linked to the guest, without a stay) in a branch, oldest first. */
  listGuestOpenSales(branchId: string, guestId: string) {
    return prisma.sale.findMany({
      where: { branchId, guestId, stayId: null, status: 'OPEN' },
      include,
      orderBy: { createdAt: 'asc' },
    });
  },

  /**
   * Applies the allocated payments to existing sales atomically: creates one Payment per portion
   * (sale × method) in the given cash session, marks the sale PAID when covered and attributes a
   * sale born without a session to the session where it is collected.
   */
  settleSales(data: {
    branchId: string;
    cashSessionId: string;
    createdByUserId: string;
    allocations: { saleId: string; payments: SalePaymentInput[]; markPaid: boolean; setSession: boolean }[];
  }) {
    return prisma.$transaction(async (tx) => {
      for (const a of data.allocations) {
        for (const p of a.payments) {
          await tx.payment.create({
            data: {
              branchId: data.branchId,
              saleId: a.saleId,
              cashSessionId: data.cashSessionId,
              method: p.method,
              amount: p.amount,
              reference: p.reference,
              commissionPct: p.commissionPct ?? null,
              commissionAmount: p.commissionAmount ?? null,
              grossCharged: p.grossCharged ?? null,
              createdByUserId: data.createdByUserId,
            },
          });
        }
        const upd: { status?: string; cashSessionId?: string } = {};
        if (a.markPaid) upd.status = 'PAID';
        if (a.setSession) upd.cashSessionId = data.cashSessionId;
        if (Object.keys(upd).length) await tx.sale.update({ where: { id: a.saleId }, data: upd });
      }
    });
  },

  /** Corrige el método de pago de todos los pagos de una venta. */
  async setPaymentsMethod(id: string, method: string) {
    await prisma.payment.updateMany({ where: { saleId: id }, data: { method } });
    return prisma.sale.findUnique({ where: { id }, include });
  },

  /** Reemplaza el desglose de pagos de una venta (borra los actuales y crea los nuevos). */
  async replacePayments(
    id: string,
    branchId: string,
    cashSessionId: string | null,
    createdByUserId: string,
    payments: SalePaymentInput[],
  ) {
    await prisma.$transaction(async (tx) => {
      await tx.payment.deleteMany({ where: { saleId: id } });
      await tx.payment.createMany({
        data: payments.map((p) => ({
          saleId: id, branchId, cashSessionId, method: p.method, amount: p.amount, reference: p.reference,
          commissionPct: p.commissionPct ?? null, commissionAmount: p.commissionAmount ?? null, grossCharged: p.grossCharged ?? null,
          createdByUserId,
        })),
      });
    });
    return prisma.sale.findUnique({ where: { id }, include });
  },
};
