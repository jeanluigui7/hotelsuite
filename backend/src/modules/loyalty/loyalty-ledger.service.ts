import { ValidationError, NotFoundError, ConflictError } from '../../shared/errors';
import { loyaltyRepository, type Tx } from './loyalty.repository';
import { LOT_TYPES, type MovementType, type OriginType } from './loyalty.constants';
import type { LoyaltyGlobalConfig } from './loyalty-config';

/**
 * NÚCLEO DEL HISTORIAL DE PUNTOS (única fuente de verdad del programa).
 *
 * Garantías:
 * - Inmutable: un movimiento confirmado nunca se edita ni se borra. La única marca posterior es
 *   `status = REVERSED` cuando se registra su movimiento compensatorio.
 * - Sin duplicados: `dedupeKey` (índice único filtrado) impide aplicar dos veces el mismo evento; un
 *   reintento devuelve el movimiento existente (`duplicate: true`) sin tocar saldos.
 * - Concurrencia: cada movimiento bloquea la fila de la cuenta hasta el fin de su transacción.
 * - Saldos: la cuenta es caché; cada movimiento guarda saldo anterior/resultante (canjeable y categoría).
 * - Lotes: las entradas canjeables generan lotes con vencimiento; las salidas consumen primero el
 *   vencimiento más próximo (FIFO) y quedan trazadas en LoyaltyLotUsage.
 * - Regla congelada: importe elegible, multiplicador, regla aplicada y nivel del momento.
 *
 * T2: el servicio existe pero NINGÚN endpoint ni operación del PMS lo invoca (el programa no está
 * activo; la acumulación/canje reales se conectan tras la aprobación del usuario).
 */

export interface Actor {
  userId: string | null;
  userName: string | null;
  isSystem?: boolean;
}

export interface PostMovementInput {
  guestId: string;
  branchId: string | null;
  type: Exclude<MovementType, 'REVERSAL'>;
  originType: OriginType;
  originId?: string | null;
  originRef?: string | null;
  /** Clave anti-duplicados del evento (p. ej. `RENTAL:<stayId>:ACCUMULATION`). */
  dedupeKey?: string | null;
  redeemableDelta: number;
  categoryDelta: number;
  eligibleAmount?: number | null;
  multiplier?: number | null;
  ruleSnapshot?: Record<string, unknown> | null;
  expiresAt?: Date | null;
  reason?: string | null;
  masterKeyUsed?: boolean;
  actor: Actor;
}

export interface PostResult {
  movement: { id: string; code: string; redeemableAfter: number; categoryAfter: number };
  duplicate: boolean;
}

/** Reglas de signo por tipo de movimiento (las reversiones se generan solo con `reverse`). */
function assertDeltas(i: PostMovementInput): void {
  const r = i.redeemableDelta; const c = i.categoryDelta;
  if (!Number.isInteger(r) || !Number.isInteger(c)) throw new ValidationError('Los puntos deben ser números enteros.');
  if (r === 0 && c === 0) throw new ValidationError('El movimiento no tiene puntos.');
  switch (i.type) {
    case 'ACCUMULATION': case 'BONUS':
      if (r < 0 || c < 0) throw new ValidationError('Una acumulación o bonificación no puede descontar puntos.');
      break;
    case 'REDEMPTION':
      if (r >= 0 || c !== 0) throw new ValidationError('Un canje descuenta solo puntos canjeables (no los de categoría).');
      break;
    case 'EXPIRATION':
      if (r >= 0 || c !== 0) throw new ValidationError('Un vencimiento descuenta solo puntos canjeables.');
      break;
    case 'RESET':
      if (r > 0 || c > 0) throw new ValidationError('Un reinicio solo puede descontar puntos.');
      break;
    case 'ADJUSTMENT':
      break;
  }
  if ((i.type === 'ADJUSTMENT' || i.type === 'RESET') && !(i.reason ?? '').trim()) {
    throw new ValidationError('Los ajustes y reinicios exigen un motivo.');
  }
}

/** Contadores históricos de la cuenta según el tipo (y su reverso al compensar). */
function lifetimeDelta(type: MovementType, redeemableDelta: number, sign: 1 | -1) {
  const d = { lifetimeEarned: 0, lifetimeRedeemed: 0, lifetimeExpired: 0 };
  if (type === 'ACCUMULATION' || type === 'BONUS') d.lifetimeEarned = sign * redeemableDelta;
  if (type === 'REDEMPTION') d.lifetimeRedeemed = sign * -redeemableDelta;
  if (type === 'EXPIRATION') d.lifetimeExpired = sign * -redeemableDelta;
  return d;
}

/** Consume `points` de los lotes abiertos (vencimiento más próximo primero). Devuelve el detalle. */
async function consumeLots(tx: Tx, accountId: string, points: number, preferLotId?: string): Promise<{ lotId: string; points: number }[]> {
  let left = points;
  const used: { lotId: string; points: number }[] = [];
  const lots = await loyaltyRepository.openLots(tx, accountId);
  if (preferLotId) lots.sort((a, b) => (a.id === preferLotId ? -1 : b.id === preferLotId ? 1 : 0));
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(left, lot.remainingPoints ?? 0);
    if (take <= 0) continue;
    await loyaltyRepository.setLotRemaining(tx, lot.id, (lot.remainingPoints ?? 0) - take);
    used.push({ lotId: lot.id, points: take });
    left -= take;
  }
  if (left > 0) throw new ValidationError('Saldo de lotes insuficiente para el movimiento (inconsistencia de saldos).');
  return used;
}

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string }).code === 'P2002';
}

export const loyaltyLedgerService = {
  /** Registra un movimiento (todo o nada). Reintento con la misma `dedupeKey` → devuelve el existente. */
  async post(input: PostMovementInput): Promise<PostResult> {
    assertDeltas(input);
    if (input.dedupeKey) {
      const existing = await loyaltyRepository.movementByDedupe(input.dedupeKey);
      if (existing) return { movement: existing, duplicate: true };
    }
    try {
      return await loyaltyRepository.transaction(async (tx) => {
        const acc0 = await loyaltyRepository.findOrCreateAccount(tx, input.guestId);
        const acc = await loyaltyRepository.lockAccount(tx, acc0.id);
        const redeemableAfter = acc.redeemableBalance + input.redeemableDelta;
        const categoryAfter = acc.categoryPoints + input.categoryDelta;
        if (redeemableAfter < 0) throw new ValidationError(`Saldo canjeable insuficiente (disponible: ${acc.redeemableBalance}).`);
        if (categoryAfter < 0) throw new ValidationError(`Puntos de categoría insuficientes (actual: ${acc.categoryPoints}).`);

        const isLot = input.redeemableDelta > 0 && LOT_TYPES.includes(input.type);
        const code = await loyaltyRepository.nextMovementCode(tx);
        const mv = await loyaltyRepository.createMovement(tx, {
          code, accountId: acc.id, guestId: input.guestId, branchId: input.branchId,
          type: input.type, originType: input.originType, originId: input.originId ?? null, originRef: input.originRef ?? null,
          dedupeKey: input.dedupeKey ?? null,
          points: input.redeemableDelta, redeemableDelta: input.redeemableDelta, categoryDelta: input.categoryDelta,
          redeemableBefore: acc.redeemableBalance, redeemableAfter, categoryBefore: acc.categoryPoints, categoryAfter,
          eligibleAmount: input.eligibleAmount ?? null, multiplier: input.multiplier ?? null,
          ruleSnapshot: input.ruleSnapshot ? JSON.stringify(input.ruleSnapshot) : null,
          tierIdAtTime: acc.tier?.id ?? null, tierNameAtTime: acc.tier?.name ?? null,
          expiresAt: isLot ? (input.expiresAt ?? null) : null,
          remainingPoints: isLot ? input.redeemableDelta : null,
          reason: input.reason?.trim() || null,
          userId: input.actor.userId, userName: input.actor.userName, isSystem: !!input.actor.isSystem,
          masterKeyUsed: !!input.masterKeyUsed,
        });
        if (input.redeemableDelta < 0) {
          const used = await consumeLots(tx, acc.id, -input.redeemableDelta);
          await loyaltyRepository.createLotUsages(tx, used.map((u) => ({ lotId: u.lotId, consumerId: mv.id, points: u.points })));
        }
        const life = lifetimeDelta(input.type, input.redeemableDelta, 1);
        await loyaltyRepository.updateAccount(tx, acc.id, {
          redeemableBalance: redeemableAfter, categoryPoints: categoryAfter,
          lifetimeEarned: { increment: life.lifetimeEarned }, lifetimeRedeemed: { increment: life.lifetimeRedeemed }, lifetimeExpired: { increment: life.lifetimeExpired },
          ...(['ACCUMULATION', 'BONUS', 'REDEMPTION'].includes(input.type) ? { lastActivityAt: new Date() } : {}),
        });
        return { movement: mv, duplicate: false };
      });
    } catch (e) {
      // Carrera: otro proceso registró el mismo evento en paralelo → idempotente.
      if (isUniqueViolation(e) && input.dedupeKey) {
        const existing = await loyaltyRepository.movementByDedupe(input.dedupeKey);
        if (existing) return { movement: existing, duplicate: true };
      }
      throw e;
    }
  },

  /**
   * Reversión: movimiento COMPENSATORIO con los deltas opuestos. El original queda REVERSED (no se edita
   * su contenido). Una reversión no puede revertirse ni repetirse (dedupe `REVERSAL:<id>`).
   * - Original de entrada (lote): retira primero los puntos de ese mismo lote y, si ya se usaron, del resto.
   * - Original de salida (canje/vencimiento/reinicio): devuelve los puntos a los lotes que consumió.
   */
  async reverse(movementId: string, reason: string, actor: Actor, masterKeyUsed = false): Promise<PostResult> {
    if (!reason.trim()) throw new ValidationError('La reversión exige un motivo.');
    const dedupeKey = `REVERSAL:${movementId}`;
    const already = await loyaltyRepository.movementByDedupe(dedupeKey);
    if (already) return { movement: already, duplicate: true };
    try {
      return await loyaltyRepository.transaction(async (tx) => {
        const orig = await loyaltyRepository.movementById(movementId, tx);
        if (!orig) throw new NotFoundError('Movimiento no encontrado');
        if (orig.type === 'REVERSAL') throw new ValidationError('Una reversión no puede revertirse; registra un ajuste.');
        if (orig.status === 'REVERSED') throw new ConflictError('El movimiento ya fue revertido.');
        const acc = await loyaltyRepository.lockAccount(tx, orig.accountId);
        const rDelta = -orig.redeemableDelta; const cDelta = -orig.categoryDelta;
        const redeemableAfter = acc.redeemableBalance + rDelta;
        const categoryAfter = acc.categoryPoints + cDelta;
        if (redeemableAfter < 0) throw new ValidationError(`No se puede revertir: el saldo canjeable quedaría negativo (disponible: ${acc.redeemableBalance}).`);
        if (categoryAfter < 0) throw new ValidationError(`No se puede revertir: los puntos de categoría quedarían negativos (actual: ${acc.categoryPoints}).`);
        const code = await loyaltyRepository.nextMovementCode(tx);
        const mv = await loyaltyRepository.createMovement(tx, {
          code, accountId: acc.id, guestId: orig.guestId, branchId: orig.branchId,
          type: 'REVERSAL', originType: 'VOID', originId: orig.id, originRef: orig.code, dedupeKey,
          points: rDelta, redeemableDelta: rDelta, categoryDelta: cDelta,
          redeemableBefore: acc.redeemableBalance, redeemableAfter, categoryBefore: acc.categoryPoints, categoryAfter,
          eligibleAmount: orig.eligibleAmount, multiplier: orig.multiplier, ruleSnapshot: orig.ruleSnapshot,
          tierIdAtTime: acc.tier?.id ?? null, tierNameAtTime: acc.tier?.name ?? null,
          reversalOfId: orig.id, reason: reason.trim(),
          userId: actor.userId, userName: actor.userName, isSystem: !!actor.isSystem, masterKeyUsed,
        });
        if (rDelta < 0) {
          const used = await consumeLots(tx, acc.id, -rDelta, orig.id);
          await loyaltyRepository.createLotUsages(tx, used.map((u) => ({ lotId: u.lotId, consumerId: mv.id, points: u.points })));
        } else if (rDelta > 0) {
          for (const u of await loyaltyRepository.usagesOfConsumer(tx, orig.id)) await loyaltyRepository.incrementLot(tx, u.lotId, u.points);
        }
        await loyaltyRepository.setMovementStatus(tx, orig.id, 'REVERSED');
        const life = lifetimeDelta(orig.type as MovementType, orig.redeemableDelta, -1);
        await loyaltyRepository.updateAccount(tx, acc.id, {
          redeemableBalance: redeemableAfter, categoryPoints: categoryAfter,
          lifetimeEarned: { increment: life.lifetimeEarned }, lifetimeRedeemed: { increment: life.lifetimeRedeemed }, lifetimeExpired: { increment: life.lifetimeExpired },
        });
        return { movement: mv, duplicate: false };
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const existing = await loyaltyRepository.movementByDedupe(dedupeKey);
        if (existing) return { movement: existing, duplicate: true };
      }
      throw e;
    }
  },

  /** Fecha de vencimiento de un lote generado en `at` según la caducidad configurada (global). */
  expiryFor(cfg: LoyaltyGlobalConfig, at: Date): Date | null {
    const e = cfg.expiration;
    switch (e.mode) {
      case 'FROM_ACCRUAL': {
        if (!e.validityMonths) return null;
        const d = new Date(at); d.setMonth(d.getMonth() + e.validityMonths); return d;
      }
      case 'CALENDAR_YEAR_END': return new Date(at.getFullYear(), 11, 31, 23, 59, 59);
      case 'FIXED_DATE': return e.fixedDate ? new Date(e.fixedDate) : null;
      default: return null; // NONE / INACTIVITY (por inactividad se evalúa sobre la cuenta, no el lote)
    }
  },
};
