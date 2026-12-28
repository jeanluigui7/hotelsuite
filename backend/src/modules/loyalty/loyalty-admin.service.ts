import type { Prisma } from '@prisma/client';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { pageMeta } from '../../shared/pagination';
import type { RequestScope } from '../../shared/context';
import { hashPassword, verifyPassword } from '../../shared/password';
import { recordActivity } from '../activity-log/activity.emitter';
import { loyaltyAdminRepository } from './loyalty-admin.repository';
import type {
  AdjustmentPreviewInput, BranchConfigInput, ExpirationInput, GeneralInput, HistoryQuery, MasterKeySetInput, RedemptionInput, ResetPreviewInput,
} from './loyalty-admin.schema';
import { DEFAULT_BRANCH_CONFIG, loyaltyBranchSchema, mergeSections, type LoyaltyGlobalConfig } from './loyalty-config';
import { loyaltyLevelsRepository } from './loyalty-levels.repository';
import { loyaltyService } from './loyalty.service';

/**
 * CONFIGURACIÓN Y ADMINISTRACIÓN AVANZADA (T7).
 *
 * - Guardar configuración NO conecta nada con la operación (check-in, Caja, Folio): las reglas quedan preparadas.
 * - Cada cambio queda en la bitácora con usuario, fecha y valores anteriores/nuevos (historial de cambios).
 * - Clave maestra: independiente de la contraseña de acceso, solo Super Admin, guardada como hash, uso auditado
 *   y bloqueo temporal tras intentos fallidos.
 * - Inicio formal, suspensión, reinicios y ajustes: en esta fase SOLO vista previa (no hay endpoints que ejecuten).
 */

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

interface MasterKeyRecord {
  hash: string; updatedAt: string; updatedByUserId: string | null; updatedByName: string | null;
  failedAttempts: number; lockedUntil: string | null;
}

// ── Etiquetas legibles para el historial de cambios ──
const FIELD_LABEL: Record<string, string> = {
  'general.startAt': 'Fecha y hora de inicio', 'general.accrualEnabled': 'Acumulación', 'general.redemptionEnabled': 'Canje',
  'general.levelsEnabled': 'Niveles', 'general.tierDiscountsEnabled': 'Descuentos por nivel', 'general.showBadges': 'Insignias de nivel',
  'redemption.pointsPerSol': 'Puntos equivalentes a S/ 1', 'redemption.minPoints': 'Mínimo de puntos para canjear',
  'redemption.maxPointsPerOperation': 'Máximo de puntos por operación', 'redemption.maxPercentOfAmount': '% máximo del importe',
  'redemption.combinableWithDiscounts': 'Canje combinable con descuentos', 'redemption.combinableWithPromotions': 'Canje combinable con promociones',
  'expiration.mode': 'Tipo de caducidad', 'expiration.validityMonths': 'Vigencia (meses)', 'expiration.inactivityMonths': 'Inactividad (meses)',
  'expiration.fixedDate': 'Fecha de vencimiento', 'expiration.warnDaysBefore': 'Aviso previo (días)',
  'accrual.pointsPerSol': 'Puntos por cada S/ 1 elegible', 'accrual.applyTierMultiplier': 'Aplicar multiplicador del nivel',
  'accrual.rounding': 'Redondeo', 'accrual.maxPointsPerOperation': 'Tope de puntos por operación', 'accrual.maxPointsPerDay': 'Tope de puntos por día',
  'accrual.baseAmount': 'Base de cálculo', 'accrual.excludeDiscountedAmount': 'Excluir importe con descuento',
  'accrual.excludePromotionAmount': 'Excluir importe con promoción', 'accrual.excludeRedeemedAmount': 'Excluir importe pagado con puntos',
  'accrual.participatingRateIds': 'Tarifas participantes', 'accrual.participatingProductIds': 'Productos participantes',
  'accrual.participatingServiceIds': 'Servicios participantes',
  'accrual.operations.RENTAL': 'Acumula en alquiler', 'accrual.operations.RENEWAL': 'Acumula en renovación',
  'accrual.operations.RESERVATION': 'Acumula en reserva', 'accrual.operations.PRODUCT_SALE': 'Acumula en venta de productos',
  'accrual.operations.SERVICE': 'Acumula en servicios',
  'redemption.excludedRateIds': 'Tarifas sin canje', 'redemption.excludedProductIds': 'Productos sin canje', 'redemption.excludedServiceIds': 'Servicios sin canje',
  'levels.upgrade': 'Ascenso de nivel', 'levels.downgrade': 'Descenso de nivel', 'levels.retentionMonths': 'Permanencia (meses)',
  'levels.reevaluation': 'Reevaluación',
  'benefits.rewardsAvailable': 'Recompensas disponibles en la sucursal', 'benefits.promotionsAvailable': 'Promociones disponibles en la sucursal',
};
const VALUE_LABEL: Record<string, string> = {
  NONE: 'Sin vencimiento', FROM_ACCRUAL: 'Desde la acumulación', INACTIVITY: 'Por inactividad', FIXED_DATE: 'En una fecha determinada',
  CALENDAR_YEAR_END: 'Al finalizar el año', FLOOR: 'Hacia abajo', ROUND: 'Al más cercano', CEIL: 'Hacia arriba',
  NET_PAID: 'Importe pagado neto', LIST_PRICE: 'Precio de lista', IMMEDIATE: 'Inmediato', ON_REEVALUATION: 'En la reevaluación',
  NEVER: 'Nunca', QUARTERLY: 'Trimestral', SEMIANNUAL: 'Semestral', ANNUAL: 'Anual',
};
const SECTION_LABEL: Record<string, string> = { general: 'General', redemption: 'Canje', expiration: 'Caducidad', branch: 'Acumulación y restricciones' };

function fmt(v: unknown, key = ''): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  // Listas de participantes: vacía = todos. Listas de exclusión: vacía = ninguno.
  if (Array.isArray(v)) return v.length ? `${v.length} elegido(s)` : key.includes('.excluded') ? 'Ninguno' : 'Todos';
  if (typeof v === 'string') return VALUE_LABEL[v] ?? v;
  return String(v);
}
function flatten(obj: unknown, prefix: string, out: Record<string, unknown>): Record<string, unknown> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else out[prefix] = obj;
  return out;
}
/** Cambios campo a campo (valores anteriores y nuevos, legibles). */
function diff(before: unknown, after: unknown, prefix: string) {
  const a = flatten(before, prefix, {});
  const b = flatten(after, prefix, {});
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null))
    .map((k) => ({ campo: FIELD_LABEL[k] ?? k, clave: k, antes: fmt(a[k], k), despues: fmt(b[k], k) }));
}

function canSee(scope: RequestScope, branchId: string): boolean {
  return scope.isSuperAdmin || scope.branchIds.includes(branchId);
}
function parseKey(raw: string | null): MasterKeyRecord | null {
  if (!raw) return null;
  try { const v = JSON.parse(raw) as MasterKeyRecord; return v.hash ? v : null; } catch { return null; }
}
function requireSuperAdmin(scope: RequestScope): void {
  if (!scope.isSuperAdmin) throw new ForbiddenError('Solo el Super Admin puede usar la clave maestra');
}

export const loyaltyAdminService = {
  async branchConfig(branchId: string) {
    return loyaltyService.branchConfig(branchId);
  },

  async masterKeyStatus() {
    const k = parseKey(await loyaltyAdminRepository.readMasterKey());
    const locked = !!k?.lockedUntil && new Date(k.lockedUntil) > new Date();
    return {
      configured: !!k, updatedAt: k?.updatedAt ?? null, updatedByName: k?.updatedByName ?? null,
      locked, lockedUntil: locked ? k?.lockedUntil ?? null : null, failedAttempts: locked ? 0 : (k?.failedAttempts ?? 0),
    };
  },

  /** Lista de verificación para el inicio formal (en esta fase el inicio permanece deshabilitado). */
  async readiness(global: LoyaltyGlobalConfig) {
    const [settings, levels, key] = await Promise.all([
      loyaltyAdminRepository.branchSettings(), loyaltyAdminRepository.activeGlobalLevels(), this.masterKeyStatus(),
    ]);
    const accrualBranches = settings
      .map((s) => mergeSections(s.value, DEFAULT_BRANCH_CONFIG, loyaltyBranchSchema))
      .filter((c) => c.accrual.pointsPerSol !== null && Object.values(c.accrual.operations).some(Boolean)).length;
    const items = [
      { key: 'equivalence', label: 'Equivalencia de canje definida (puntos por S/ 1)', ok: global.redemption.pointsPerSol !== null },
      { key: 'accrual', label: `Acumulación configurada en al menos una sucursal${accrualBranches ? ` (${accrualBranches})` : ''}`, ok: accrualBranches > 0 },
      { key: 'levels', label: global.general.levelsEnabled ? `Niveles del Club activos (${levels})` : 'Niveles desactivados (no se requieren)', ok: !global.general.levelsEnabled || levels > 0 },
      { key: 'expiration', label: `Caducidad elegida: ${fmt(global.expiration.mode).toLowerCase()}`, ok: true },
      { key: 'masterKey', label: 'Clave maestra configurada', ok: key.configured },
      { key: 'integration', label: 'Conexión con check-in, renovaciones, Caja y Folio aprobada', ok: false },
    ];
    return {
      items, ready: items.every((i) => i.ok), canStart: false,
      blockedReason: 'El inicio formal y la suspensión se habilitan cuando se apruebe la conexión con la operación. En esta fase no se generan ni descuentan puntos.',
    };
  },

  async getConfig(scope: RequestScope, configBranchId?: string) {
    const branchId = configBranchId || scope.activeBranchId;
    if (branchId && !canSee(scope, branchId)) throw new ForbiddenError('No tienes acceso a esa sucursal');
    const global = await loyaltyService.globalConfig();
    const [branch, readiness, masterKey] = await Promise.all([
      branchId ? this.branchConfig(branchId) : Promise.resolve(DEFAULT_BRANCH_CONFIG), this.readiness(global), this.masterKeyStatus(),
    ]);
    return { global, branchId: branchId ?? null, branch, readiness, masterKey };
  },

  /** Guarda una sección global y registra el cambio (sin tocar programStatus ni otras secciones). */
  async updateGlobalSection<K extends 'general' | 'redemption' | 'expiration'>(scope: RequestScope, section: K, value: Partial<LoyaltyGlobalConfig[K]>) {
    const cfg = await loyaltyService.globalConfig();
    const before = cfg[section];
    const after = { ...before, ...value } as LoyaltyGlobalConfig[K];
    const cambios = diff(before, after, section);
    if (!cambios.length) return after;
    await loyaltyLevelsRepository.writeGlobalConfig(JSON.stringify({ ...cfg, [section]: after }));
    void recordActivity(scope, {
      activity: 'LOYALTY_CONFIG_UPDATE', area: 'FIDELIZACION', branchId: null, reference: `Configuración › ${SECTION_LABEL[section]}`,
      detail: `Configuración de fidelización (${SECTION_LABEL[section]}): ${cambios.map((c) => c.campo).join(', ')}`,
      meta: { seccion: section, cambios, anterior: before, nuevo: after },
    });
    return after;
  },
  updateGeneral(scope: RequestScope, v: GeneralInput) {
    // Se guarda en UTC (el esquema guardado no admite desfase horario; un valor inválido haría caer toda la config a defaults).
    return this.updateGlobalSection(scope, 'general', { ...v, startAt: v.startAt ? new Date(v.startAt).toISOString() : null });
  },
  updateRedemption(scope: RequestScope, v: RedemptionInput) { return this.updateGlobalSection(scope, 'redemption', v); },
  updateExpiration(scope: RequestScope, v: ExpirationInput) {
    // Solo se conserva el dato que corresponde al tipo elegido (evita valores «fantasma»).
    const clean = {
      ...v,
      validityMonths: v.mode === 'FROM_ACCRUAL' ? v.validityMonths : null,
      inactivityMonths: v.mode === 'INACTIVITY' ? v.inactivityMonths : null,
      fixedDate: v.mode === 'FIXED_DATE' ? v.fixedDate : null,
    };
    return this.updateGlobalSection(scope, 'expiration', clean);
  },

  /** Configuración de una sucursal: valida que tarifas/productos/servicios sean de ESA sucursal. */
  async updateBranch(scope: RequestScope, branchId: string, input: BranchConfigInput) {
    if (!canSee(scope, branchId)) throw new ForbiddenError('No tienes acceso a esa sucursal');
    const uniq = (a: string[]) => [...new Set(a)];
    const a = input.accrual;
    const r = input.redemption;
    const next: BranchConfigInput = {
      accrual: { ...a, participatingRateIds: uniq(a.participatingRateIds), participatingProductIds: uniq(a.participatingProductIds), participatingServiceIds: uniq(a.participatingServiceIds) },
      redemption: { excludedRateIds: uniq(r.excludedRateIds), excludedProductIds: uniq(r.excludedProductIds), excludedServiceIds: uniq(r.excludedServiceIds) },
      benefits: input.benefits,
    };
    const checks: ['rate' | 'product' | 'service', string[], string][] = [
      ['rate', next.accrual.participatingRateIds, 'Alguna tarifa participante no pertenece a la sucursal'],
      ['product', next.accrual.participatingProductIds, 'Algún producto participante no pertenece a la sucursal'],
      ['service', next.accrual.participatingServiceIds, 'Algún servicio participante no pertenece a la sucursal'],
      ['rate', next.redemption.excludedRateIds, 'Alguna tarifa sin canje no pertenece a la sucursal'],
      ['product', next.redemption.excludedProductIds, 'Algún producto sin canje no pertenece a la sucursal'],
      ['service', next.redemption.excludedServiceIds, 'Algún servicio sin canje no pertenece a la sucursal'],
    ];
    for (const [kind, ids, msg] of checks) {
      if (ids.length && (await loyaltyAdminRepository.countInBranch(kind, ids, branchId)) !== ids.length) throw new ValidationError(msg);
    }
    const before = await this.branchConfig(branchId);
    const cambios = diff(before, next, '');
    if (!cambios.length) return next;
    await loyaltyAdminRepository.writeBranchConfig(branchId, JSON.stringify(next));
    const branchName = (await loyaltyAdminRepository.branches()).find((b) => b.id === branchId)?.name ?? 'Sucursal';
    void recordActivity(scope, {
      activity: 'LOYALTY_CONFIG_UPDATE', area: 'FIDELIZACION', branchId, reference: `Configuración › ${branchName}`,
      detail: `Configuración de fidelización de ${branchName}: ${cambios.map((c) => c.campo).join(', ')}`,
      meta: { seccion: 'branch', sucursal: branchName, cambios, anterior: before, nuevo: next },
    });
    return next;
  },

  // ── Clave maestra ──
  /** Configura o cambia la clave. Re-autentica con la contraseña de acceso (permite recuperarla si se olvida). */
  async setMasterKey(scope: RequestScope, input: MasterKeySetInput) {
    requireSuperAdmin(scope);
    const user = await loyaltyAdminRepository.userAuth(scope.userId);
    if (!user || !(await verifyPassword(input.accountPassword, user.passwordHash))) throw new ValidationError('Tu contraseña de acceso no es correcta');
    if (await verifyPassword(input.newKey, user.passwordHash)) throw new ValidationError('La clave maestra debe ser distinta de tu contraseña de acceso');
    const existed = !!parseKey(await loyaltyAdminRepository.readMasterKey());
    const record: MasterKeyRecord = {
      hash: await hashPassword(input.newKey), updatedAt: new Date().toISOString(), updatedByUserId: user.id, updatedByName: user.name,
      failedAttempts: 0, lockedUntil: null,
    };
    await loyaltyAdminRepository.writeMasterKey(JSON.stringify(record));
    void recordActivity(scope, {
      activity: 'LOYALTY_MASTER_KEY_SET', area: 'FIDELIZACION', branchId: null, reference: 'Clave maestra',
      detail: existed ? 'Clave maestra de fidelización cambiada' : 'Clave maestra de fidelización configurada', meta: { accion: existed ? 'cambio' : 'alta' },
    });
    return this.masterKeyStatus();
  },

  /**
   * Valida la clave maestra (uso auditado). Bloquea 15 min tras 5 intentos fallidos.
   * Nunca responde 401 (el cliente lo interpretaría como sesión vencida).
   */
  async verifyMasterKey(scope: RequestScope, key: string, purpose: string) {
    requireSuperAdmin(scope);
    const k = parseKey(await loyaltyAdminRepository.readMasterKey());
    if (!k) throw new ValidationError('Aún no se configuró la clave maestra');
    if (k.lockedUntil && new Date(k.lockedUntil) > new Date()) {
      throw new AppError('MASTER_KEY_LOCKED', `Clave maestra bloqueada por intentos fallidos hasta las ${new Date(k.lockedUntil).toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit' })}`, 429);
    }
    const valid = await verifyPassword(key, k.hash);
    if (!valid) {
      const failed = (k.failedAttempts ?? 0) + 1;
      const lock = failed >= MAX_FAILS;
      await loyaltyAdminRepository.writeMasterKey(JSON.stringify({
        ...k, failedAttempts: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null,
      }));
      void recordActivity(scope, {
        activity: 'LOYALTY_MASTER_KEY_FAIL', area: 'FIDELIZACION', branchId: null, reference: 'Clave maestra',
        detail: lock ? `Clave maestra incorrecta (${purpose}): bloqueada ${LOCK_MINUTES} min` : `Clave maestra incorrecta (${purpose})`,
        meta: { proposito: purpose, intento: failed, bloqueada: lock },
      });
      throw lock
        ? new AppError('MASTER_KEY_LOCKED', `Clave maestra incorrecta. Se bloqueó por ${LOCK_MINUTES} minutos`, 429)
        : new ValidationError(`Clave maestra incorrecta. Intentos restantes: ${MAX_FAILS - failed}`);
    }
    if (k.failedAttempts) await loyaltyAdminRepository.writeMasterKey(JSON.stringify({ ...k, failedAttempts: 0, lockedUntil: null }));
    void recordActivity(scope, {
      activity: 'LOYALTY_MASTER_KEY_USE', area: 'FIDELIZACION', branchId: null, reference: 'Clave maestra',
      detail: `Clave maestra validada (${purpose})`, meta: { proposito: purpose },
    });
    return { valid: true };
  },

  // ── Vistas previas (solo lectura; ejecución deshabilitada en esta fase) ──
  async resetPreview(input: ResetPreviewInput) {
    let where: Prisma.LoyaltyAccountWhereInput = {};
    let scopeLabel = 'Todos los clientes del programa';
    if (input.scope === 'GUEST') {
      const g = await loyaltyAdminRepository.guestWithAccount(input.guestId as string);
      if (!g) throw new NotFoundError('Cliente no encontrado');
      where = { guestId: g.id };
      scopeLabel = `Cliente: ${[g.firstName, g.lastName].filter(Boolean).join(' ')} (${g.documentType} ${g.documentNumber})`;
    }
    if (input.scope === 'TIER') {
      const t = await loyaltyAdminRepository.tier(input.tierId as string);
      if (!t) throw new NotFoundError('Nivel no encontrado');
      where = { tierId: t.id };
      scopeLabel = `Nivel: ${t.name}`;
    }
    const resetsRedeemable = input.target !== 'CATEGORY';
    const resetsCategory = input.target !== 'REDEEMABLE';
    const withPoints: Prisma.LoyaltyAccountWhereInput = {
      AND: [where, { OR: [...(resetsRedeemable ? [{ redeemableBalance: { not: 0 } }] : []), ...(resetsCategory ? [{ categoryPoints: { not: 0 } }] : [])] }],
    };
    const [all, affected, groups, top] = await Promise.all([
      loyaltyAdminRepository.accountsAggregate(where), loyaltyAdminRepository.accountsAggregate(withPoints),
      loyaltyAdminRepository.accountsByTier(where),
      loyaltyAdminRepository.topAccounts(withPoints, resetsRedeemable ? { redeemableBalance: 'desc' } : { categoryPoints: 'desc' }, 10),
    ]);
    const tiers = await loyaltyAdminRepository.tierNames(groups.map((g) => g.tierId).filter((x): x is string => !!x));
    const redeemable = all._sum.redeemableBalance ?? 0;
    const category = all._sum.categoryPoints ?? 0;
    return {
      scopeLabel,
      targetLabel: { REDEEMABLE: 'Puntos canjeables', CATEGORY: 'Puntos de categoría', BOTH: 'Puntos canjeables y de categoría' }[input.target],
      accounts: all._count._all, affectedAccounts: affected._count._all,
      pointsToReset: { redeemable: resetsRedeemable ? redeemable : 0, category: resetsCategory ? category : 0 },
      byTier: groups.map((g) => ({
        tierName: g.tierId ? (tiers.find((t) => t.id === g.tierId)?.name ?? '(nivel eliminado)') : 'Sin nivel',
        accounts: g._count._all, redeemable: g._sum.redeemableBalance ?? 0, category: g._sum.categoryPoints ?? 0,
      })),
      sample: top.map((a) => ({
        guestId: a.guest.id, name: [a.guest.firstName, a.guest.lastName].filter(Boolean).join(' '), document: `${a.guest.documentType} ${a.guest.documentNumber}`,
        tierName: a.tier?.name ?? null, redeemable: a.redeemableBalance, category: a.categoryPoints,
      })),
      wouldCreate: `${affected._count._all} movimiento(s) de reinicio auditables (uno por cliente con puntos)`,
      keeps: ['Historial de movimientos', 'Clientes', 'Estadías', 'Gastos acumulados'],
      executable: false,
    };
  },

  async adjustmentPreview(input: AdjustmentPreviewInput) {
    const g = await loyaltyAdminRepository.guestWithAccount(input.guestId);
    if (!g) throw new NotFoundError('Cliente no encontrado');
    const cur = { redeemable: g.loyaltyAccount?.redeemableBalance ?? 0, category: g.loyaltyAccount?.categoryPoints ?? 0 };
    const next = { ...cur };
    if (input.target === 'REDEEMABLE') next.redeemable += input.points; else next.category += input.points;
    const negative = next.redeemable < 0 || next.category < 0;
    return {
      guest: { id: g.id, name: [g.firstName, g.lastName].filter(Boolean).join(' '), document: `${g.documentType} ${g.documentNumber}`, tierName: g.loyaltyAccount?.tier?.name ?? null },
      target: input.target, points: input.points, current: cur, next,
      valid: !negative, message: negative ? 'El ajuste dejaría el saldo en negativo: no se permitiría' : null,
      movement: 'Movimiento «Ajuste» con origen «Ajuste administrativo», motivo obligatorio y clave maestra',
      executable: false,
    };
  },

  async history(q: HistoryQuery) {
    const [rows, total] = await loyaltyAdminRepository.history((q.page - 1) * q.pageSize, q.pageSize);
    const users = await loyaltyAdminRepository.userNames([...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))]);
    const items = rows.map((r) => {
      let meta: { cambios?: { campo: string; antes: string; despues: string }[]; anterior?: unknown; nuevo?: unknown } = {};
      try { meta = r.metaJson ? JSON.parse(r.metaJson) as typeof meta : {}; } catch { meta = {}; }
      // Reglas de nivel (T3) guardaron anterior/nuevo sin lista de cambios: se calcula aquí.
      if (!meta.cambios && r.activity === 'LOYALTY_LEVEL_RULES' && meta.anterior && meta.nuevo) meta.cambios = diff(meta.anterior, meta.nuevo, 'levels');
      return {
        id: r.id, createdAt: r.createdAt, activity: r.activity, reference: r.reference, detail: r.detail,
        userName: users.find((u) => u.id === r.userId)?.name ?? 'Sistema', changes: Array.isArray(meta.cambios) ? meta.cambios : [],
      };
    });
    return { items, meta: pageMeta(q, total) };
  },
};
