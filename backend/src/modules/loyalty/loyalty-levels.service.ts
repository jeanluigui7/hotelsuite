import { randomUUID } from 'crypto';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import type { RequestScope } from '../../shared/context';
import { recordActivity } from '../activity-log/activity.emitter';
import { loyaltyLevelsRepository, type LevelRecord } from './loyalty-levels.repository';
import type { LevelBenefit, LevelInput, LevelRules } from './loyalty-levels.schema';
import { loyaltyService } from './loyalty.service';

/**
 * NIVELES DE FIDELIZACIÓN (T3) — globales para todo el Club RIZZOS (ClientTier con branchId NULL).
 *
 * - Se evalúan por PUNTOS DE CATEGORÍA (canjear no hace perder el nivel).
 * - Entre niveles ACTIVOS: jerarquía única, rangos ascendentes sin superposición y un único rango
 *   abierto («a más»), que debe ser el de mayor jerarquía. Los huecos de puntos se avisan (no bloquean).
 * - Definir un nivel NO asigna clientes ni aplica descuentos: la asignación y el descuento por nivel se
 *   conectan cuando el programa se active (Configuración + aprobación del usuario).
 * - Los tiers POR SUCURSAL (descuento en check-in) siguen en client-tiers, sin cambios.
 */

/** Niveles del sistema antiguo: SOLO referencia (se precargan inactivos, sin asignar clientes). */
export const REFERENCE_LEVELS = [
  { name: 'Bronce', sortOrder: 1, minPoints: 0, maxPoints: 1999, discountPercent: 0, pointsMultiplier: 1, color: '#b45309', icon: 'pi-shield' },
  { name: 'Plata', sortOrder: 2, minPoints: 2000, maxPoints: 4999, discountPercent: 5, pointsMultiplier: 1.25, color: '#94a3b8', icon: 'pi-star' },
  { name: 'Oro', sortOrder: 3, minPoints: 5000, maxPoints: 9999, discountPercent: 10, pointsMultiplier: 1.5, color: '#eab308', icon: 'pi-crown' },
  { name: 'Platino', sortOrder: 4, minPoints: 10000, maxPoints: null, discountPercent: 15, pointsMultiplier: 2, color: '#8b5cf6', icon: 'pi-trophy' },
] as const;

interface RangeLevel { id?: string; name: string; sortOrder: number; minPoints: number; maxPoints: number | null }

function parseBenefits(raw: string | null): LevelBenefit[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as LevelBenefit[]).filter((b) => b && typeof b.title === 'string') : [];
  } catch {
    return [];
  }
}

function serialize(t: LevelRecord) {
  return {
    id: t.id, name: t.name, sortOrder: t.sortOrder, description: t.description, color: t.color, icon: t.icon,
    minPoints: t.minPoints ?? 0, maxPoints: t.maxPoints,
    discountPercent: Number(t.discountPercent), pointsMultiplier: Number(t.pointsMultiplier),
    benefits: parseBenefits(t.benefitsJson), status: t.status,
    clients: t._count.loyaltyAccounts, createdAt: t.createdAt, updatedAt: t.updatedAt,
  };
}
export type LevelDto = ReturnType<typeof serialize>;

const fmt = (n: number) => n.toLocaleString('es-PE');
const rangeLabel = (l: RangeLevel) => (l.maxPoints === null ? `${fmt(l.minPoints)} a más` : `${fmt(l.minPoints)} – ${fmt(l.maxPoints)}`);

/**
 * Valida el conjunto de niveles ACTIVOS (ordenados por jerarquía). Lanza ante incompatibilidades y
 * devuelve avisos no bloqueantes (huecos de puntos, nivel inicial que no parte de 0, techo cerrado).
 */
export function checkRanges(active: RangeLevel[]): string[] {
  const list = [...active].sort((a, b) => a.sortOrder - b.sortOrder);
  const warnings: string[] = [];
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i]; const b = list[i + 1];
    if (a.maxPoints === null) {
      throw new ValidationError(`«${a.name}» tiene rango abierto (${rangeLabel(a)}) pero no es el nivel de mayor jerarquía: «${b.name}» está por encima.`);
    }
    if (b.minPoints <= a.maxPoints) {
      throw new ValidationError(`Los rangos se superponen o no ascienden con la jerarquía: «${a.name}» (${rangeLabel(a)}) y «${b.name}» (${rangeLabel(b)}).`);
    }
    if (b.minPoints > a.maxPoints + 1) {
      warnings.push(`Hueco sin nivel entre «${a.name}» (hasta ${fmt(a.maxPoints)}) y «${b.name}» (desde ${fmt(b.minPoints)}).`);
    }
  }
  if (list.length) {
    if (list[0].minPoints > 0) warnings.push(`Los clientes con menos de ${fmt(list[0].minPoints)} puntos de categoría no tendrán nivel (el nivel inicial «${list[0].name}» no parte de 0).`);
    const top = list[list.length - 1];
    if (top.maxPoints !== null) warnings.push(`El nivel más alto «${top.name}» tiene tope (${fmt(top.maxPoints)}); quien lo supere quedaría sin nivel. Usa un rango abierto.`);
  }
  return warnings;
}

function toData(i: LevelInput) {
  return {
    name: i.name, sortOrder: i.sortOrder, description: i.description?.trim() || null,
    color: i.color ?? null, icon: i.icon ?? null, minPoints: i.minPoints, maxPoints: i.maxPoints,
    discountPercent: i.discountPercent, pointsMultiplier: Math.round(i.pointsMultiplier * 100) / 100,
    benefitsJson: JSON.stringify(i.benefits.map((b) => ({ id: b.id || randomUUID(), title: b.title, description: b.description ?? '' }))),
    status: i.status,
  };
}

function snapshot(l: LevelDto | ReturnType<typeof toData>) {
  const benefits = 'benefits' in l ? l.benefits.length : parseBenefits(l.benefitsJson).length;
  return {
    nombre: l.name, jerarquia: l.sortOrder, rango: rangeLabel({ name: l.name, sortOrder: l.sortOrder, minPoints: l.minPoints ?? 0, maxPoints: l.maxPoints }),
    descuento: Number(l.discountPercent), multiplicador: Number(l.pointsMultiplier), beneficios: benefits, estado: l.status,
  };
}

export const loyaltyLevelsService = {
  async list() {
    const [rows, cfg, guestsTotal, withLevel] = await Promise.all([
      loyaltyLevelsRepository.list(), loyaltyService.globalConfig(),
      loyaltyLevelsRepository.guestsTotal(), loyaltyLevelsRepository.accountsWithGlobalLevel(),
    ]);
    const items = rows.map(serialize);
    const active = items.filter((l) => l.status === 'active');
    let warnings: string[] = [];
    try {
      warnings = checkRanges(active);
    } catch (e) {
      // Datos previos inconsistentes (no deberían existir): se informan como aviso en vez de romper el listado.
      warnings = [(e as Error).message];
    }
    return {
      items, warnings, rules: cfg.levels,
      levelsEnabled: cfg.general.levelsEnabled, tierDiscountsEnabled: cfg.general.tierDiscountsEnabled,
      programStatus: cfg.general.programStatus,
      stats: {
        total: items.length, active: active.length, clientsWithLevel: withLevel,
        clientsWithoutLevel: Math.max(0, guestsTotal - withLevel), guestsTotal,
      },
      reference: REFERENCE_LEVELS,
    };
  },

  /** Lista liviana para filtros/selectores (Clientes). */
  async options() {
    return loyaltyLevelsRepository.options();
  },

  async getById(id: string) {
    const t = await loyaltyLevelsRepository.byId(id);
    if (!t) throw new NotFoundError('Nivel no encontrado');
    return serialize(t);
  },

  async assertUnique(i: LevelInput, exceptId?: string) {
    if (await loyaltyLevelsRepository.nameTaken(i.name, exceptId)) throw new ConflictError(`Ya existe un nivel llamado «${i.name}».`);
    const o = await loyaltyLevelsRepository.orderTaken(i.sortOrder, exceptId);
    if (o) throw new ConflictError(`La jerarquía ${i.sortOrder} ya la usa «${o.name}». Cada nivel necesita una jerarquía distinta.`);
  },

  /** Comprueba el conjunto de activos resultante de aplicar `next` (alta/edición/activación). */
  async assertRangesWith(next: RangeLevel & { status: string }, exceptId?: string) {
    const current = (await loyaltyLevelsRepository.list()).map(serialize).filter((l) => l.status === 'active' && l.id !== exceptId);
    const set: RangeLevel[] = current.map((l) => ({ id: l.id, name: l.name, sortOrder: l.sortOrder, minPoints: l.minPoints, maxPoints: l.maxPoints }));
    if (next.status === 'active') set.push(next);
    return checkRanges(set);
  },

  async create(scope: RequestScope, input: LevelInput) {
    await this.assertUnique(input);
    const warnings = await this.assertRangesWith({ ...input }, undefined);
    const data = toData(input);
    const created = serialize(await loyaltyLevelsRepository.create(data));
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_CREATE', area: 'FIDELIZACION', entityId: created.id, reference: `Nivel ${created.name}`,
      detail: `Nivel de fidelización creado: ${created.name} (${rangeLabel(created)})`, meta: { nuevo: snapshot(created) },
    });
    return { level: created, warnings };
  },

  async update(scope: RequestScope, id: string, input: LevelInput) {
    const before = await this.getById(id);
    if (before.clients > 0 && input.status === 'inactive' && before.status === 'active') {
      throw new ConflictError(`«${before.name}» tiene ${before.clients} cliente(s) asignado(s); no puede desactivarse.`);
    }
    await this.assertUnique(input, id);
    const warnings = await this.assertRangesWith({ ...input, id }, id);
    const updated = serialize(await loyaltyLevelsRepository.update(id, toData(input)));
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_UPDATE', area: 'FIDELIZACION', entityId: id, reference: `Nivel ${updated.name}`,
      detail: `Nivel de fidelización modificado: ${updated.name}`, meta: { anterior: snapshot(before), nuevo: snapshot(updated) },
    });
    return { level: updated, warnings };
  },

  async setStatus(scope: RequestScope, id: string, status: 'active' | 'inactive') {
    const before = await this.getById(id);
    if (before.status === status) return { level: before, warnings: [] as string[] };
    if (status === 'inactive' && before.clients > 0) {
      throw new ConflictError(`«${before.name}» tiene ${before.clients} cliente(s) asignado(s); no puede desactivarse.`);
    }
    const warnings = await this.assertRangesWith({ ...before, status }, id);
    const updated = serialize(await loyaltyLevelsRepository.update(id, { status }));
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_STATUS', area: 'FIDELIZACION', entityId: id, reference: `Nivel ${updated.name}`,
      detail: `Nivel de fidelización ${status === 'active' ? 'activado' : 'desactivado'}: ${updated.name}`,
      meta: { anterior: before.status, nuevo: status },
    });
    return { level: updated, warnings };
  },

  async remove(scope: RequestScope, id: string) {
    const t = await loyaltyLevelsRepository.byId(id);
    if (!t) throw new NotFoundError('Nivel no encontrado');
    const { loyaltyAccounts, stays, customRates } = t._count;
    if (loyaltyAccounts + stays + customRates > 0) {
      throw new ConflictError(`«${t.name}» está en uso (${loyaltyAccounts} cliente(s), ${stays} estadía(s), ${customRates} tarifa(s)). Desactívalo en lugar de eliminarlo.`);
    }
    await loyaltyLevelsRepository.remove(id);
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_DELETE', area: 'FIDELIZACION', entityId: id, reference: `Nivel ${t.name}`,
      detail: `Nivel de fidelización eliminado: ${t.name}`, meta: { anterior: snapshot(serialize(t)) },
    });
  },

  /** Precarga los 4 niveles del sistema antiguo como BORRADORES INACTIVOS (solo si no hay niveles). */
  async loadReference(scope: RequestScope) {
    if ((await loyaltyLevelsRepository.count()) > 0) {
      throw new ConflictError('Ya existen niveles configurados; la referencia solo se precarga cuando no hay ninguno.');
    }
    await loyaltyLevelsRepository.createMany(REFERENCE_LEVELS.map((r) => ({
      name: r.name, sortOrder: r.sortOrder, minPoints: r.minPoints, maxPoints: r.maxPoints,
      discountPercent: r.discountPercent, pointsMultiplier: r.pointsMultiplier, color: r.color, icon: r.icon,
      description: 'Referencia del sistema anterior. Revisa y activa cuando el programa se apruebe.',
      benefitsJson: '[]', status: 'inactive',
    })));
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_REFERENCE', area: 'FIDELIZACION', reference: 'Niveles de referencia',
      detail: 'Se precargaron los niveles de referencia del sistema anterior (Bronce, Plata, Oro, Platino) como inactivos',
    });
    return this.list();
  },

  /** Guarda SOLO la sección `levels` de la configuración global, con bitácora de valores anteriores/nuevos. */
  async updateRules(scope: RequestScope, rules: LevelRules) {
    const cfg = await loyaltyService.globalConfig();
    const before = cfg.levels;
    const next = { ...cfg, levels: rules };
    await loyaltyLevelsRepository.writeGlobalConfig(JSON.stringify(next));
    void recordActivity(scope, {
      activity: 'LOYALTY_LEVEL_RULES', area: 'FIDELIZACION', reference: 'Reglas de nivel',
      detail: 'Reglas de ascenso, descenso, permanencia y reevaluación de niveles modificadas',
      meta: { anterior: before, nuevo: rules },
    });
    return rules;
  },
};
