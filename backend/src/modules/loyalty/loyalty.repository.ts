import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { LOYALTY_BRANCH_KEY, LOYALTY_CONFIG_KEY } from './loyalty.constants';

export type Tx = Prisma.TransactionClient;

/** Único punto de acceso a Prisma del módulo de fidelización. */
export const loyaltyRepository = {
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return (prisma as PrismaClient).$transaction(fn, { timeout: 20_000 });
  },

  // ── Configuración (Setting) ──
  async readGlobalConfig(): Promise<string | null> {
    const s = await prisma.setting.findFirst({ where: { branchId: null, key: LOYALTY_CONFIG_KEY } });
    return s?.value ?? null;
  },
  async readBranchConfig(branchId: string): Promise<string | null> {
    const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key: LOYALTY_BRANCH_KEY } } });
    return s?.value ?? null;
  },

  // ── Cuentas ──
  accountByGuest(guestId: string) {
    return prisma.loyaltyAccount.findUnique({ where: { guestId }, include: { tier: { select: { id: true, name: true, color: true, icon: true } } } });
  },
  /** Cuentas de un conjunto de clientes (en tandas: SQL Server admite ≤ 2100 parámetros). */
  async accountsByGuests(guestIds: string[]) {
    const out: { guestId: string; redeemableBalance: number; categoryPoints: number; tierId: string | null; tier: { name: string; color: string | null } | null }[] = [];
    for (let i = 0; i < guestIds.length; i += 1000) {
      const rows = await prisma.loyaltyAccount.findMany({
        where: { guestId: { in: guestIds.slice(i, i + 1000) } },
        select: { guestId: true, redeemableBalance: true, categoryPoints: true, tierId: true, tier: { select: { name: true, color: true } } },
      });
      out.push(...rows);
    }
    return out;
  },
  totals() {
    return prisma.loyaltyAccount.aggregate({
      _sum: { lifetimeEarned: true, redeemableBalance: true, lifetimeRedeemed: true, lifetimeExpired: true },
    });
  },
  async findOrCreateAccount(tx: Tx, guestId: string) {
    const found = await tx.loyaltyAccount.findUnique({ where: { guestId } });
    if (found) return found;
    return tx.loyaltyAccount.create({ data: { guestId } });
  },
  /** Bloqueo de fila de la cuenta hasta el fin de la transacción: serializa los movimientos concurrentes. */
  async lockAccount(tx: Tx, accountId: string) {
    await tx.loyaltyAccount.update({ where: { id: accountId }, data: { version: { increment: 1 } } });
    return tx.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId }, include: { tier: { select: { id: true, name: true } } } });
  },
  updateAccount(tx: Tx, accountId: string, data: Prisma.LoyaltyAccountUpdateInput) {
    return tx.loyaltyAccount.update({ where: { id: accountId }, data });
  },

  // ── Correlativo ──
  async nextMovementCode(tx: Tx): Promise<string> {
    const c = await tx.loyaltyCounter.upsert({ where: { key: 'movement' }, create: { key: 'movement', value: 1 }, update: { value: { increment: 1 } } });
    return `PM-${String(c.value).padStart(8, '0')}`;
  },

  // ── Movimientos ──
  movementByDedupe(dedupeKey: string, tx?: Tx) {
    return (tx ?? prisma).loyaltyMovement.findFirst({ where: { dedupeKey } });
  },
  createMovement(tx: Tx, data: Prisma.LoyaltyMovementUncheckedCreateInput) {
    return tx.loyaltyMovement.create({ data });
  },
  movementById(id: string, tx?: Tx) {
    return (tx ?? prisma).loyaltyMovement.findUnique({ where: { id } });
  },
  setMovementStatus(tx: Tx, id: string, status: string) {
    return tx.loyaltyMovement.update({ where: { id }, data: { status } });
  },
  /** Lotes con saldo, ordenados por vencimiento más próximo (sin vencimiento al final) y antigüedad. */
  async openLots(tx: Tx, accountId: string) {
    const lots = await tx.loyaltyMovement.findMany({
      where: { accountId, remainingPoints: { gt: 0 } },
      select: { id: true, remainingPoints: true, expiresAt: true, createdAt: true },
    });
    return lots.sort((a, b) => {
      const ea = a.expiresAt ? a.expiresAt.getTime() : Number.MAX_SAFE_INTEGER;
      const eb = b.expiresAt ? b.expiresAt.getTime() : Number.MAX_SAFE_INTEGER;
      return ea - eb || a.createdAt.getTime() - b.createdAt.getTime();
    });
  },
  setLotRemaining(tx: Tx, lotId: string, remainingPoints: number) {
    return tx.loyaltyMovement.update({ where: { id: lotId }, data: { remainingPoints } });
  },
  createLotUsages(tx: Tx, rows: { lotId: string; consumerId: string; points: number }[]) {
    return rows.length ? tx.loyaltyLotUsage.createMany({ data: rows }) : Promise.resolve({ count: 0 });
  },
  usagesOfConsumer(tx: Tx, consumerId: string) {
    return tx.loyaltyLotUsage.findMany({ where: { consumerId } });
  },
  async incrementLot(tx: Tx, lotId: string, points: number) {
    await tx.loyaltyMovement.update({ where: { id: lotId }, data: { remainingPoints: { increment: points } } });
  },

  // ── Lectura (listado y detalle: la MISMA fuente para la ficha del cliente y el submenú) ──
  listMovements(where: Prisma.LoyaltyMovementWhereInput, skip: number, take: number, orderBy: Prisma.LoyaltyMovementOrderByWithRelationInput) {
    return Promise.all([
      prisma.loyaltyMovement.findMany({
        where, skip, take, orderBy,
        include: { account: { select: { guest: { select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true } } } } },
      }),
      prisma.loyaltyMovement.count({ where }),
    ]);
  },
  movementsSummary(where: Prisma.LoyaltyMovementWhereInput) {
    return Promise.all([
      prisma.loyaltyMovement.count({ where }),
      prisma.loyaltyMovement.aggregate({ where: { AND: [where, { points: { gt: 0 } }] }, _sum: { points: true } }),
      prisma.loyaltyMovement.aggregate({ where: { AND: [where, { points: { lt: 0 } }] }, _sum: { points: true } }),
      prisma.loyaltyMovement.count({ where: { AND: [where, { status: 'REVERSED' }] } }),
      prisma.loyaltyMovement.groupBy({ by: ['type'], where, _count: { _all: true }, _sum: { points: true } }),
    ]);
  },
  /** Responsables distintos (usuarios con nombre congelado), sucursales de origen y si hay movimientos del sistema. */
  async movementResponsibles(): Promise<[{ userId: string; userName: string | null }[], string[], boolean]> {
    const [users, branches, sys] = await Promise.all([
      prisma.loyaltyMovement.findMany({ where: { userId: { not: null } }, distinct: ['userId'], select: { userId: true, userName: true }, orderBy: { userName: 'asc' } }),
      prisma.loyaltyMovement.findMany({ where: { branchId: { not: null } }, distinct: ['branchId'], select: { branchId: true } }),
      prisma.loyaltyMovement.count({ where: { isSystem: true } }),
    ]);
    return [
      users.filter((u): u is { userId: string; userName: string | null } => !!u.userId),
      branches.map((b) => b.branchId).filter((x): x is string => !!x),
      sys > 0,
    ];
  },
  movementDetail(id: string) {
    return prisma.loyaltyMovement.findUnique({
      where: { id },
      include: {
        account: { select: { guest: { select: { id: true, firstName: true, lastName: true, documentType: true, documentNumber: true } } } },
        reversalOf: { select: { id: true, code: true, type: true, points: true, createdAt: true } },
        reversals: { select: { id: true, code: true, type: true, points: true, createdAt: true } },
        lotUsages: { select: { points: true, createdAt: true, consumer: { select: { id: true, code: true, type: true } } } },
        consumptions: { select: { points: true, lot: { select: { id: true, code: true, type: true, createdAt: true, expiresAt: true } } } },
      },
    });
  },
  branchNames(ids: string[]) {
    return ids.length ? prisma.branch.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : Promise.resolve([]);
  },
};
