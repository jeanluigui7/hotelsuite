import type { Prisma } from '@prisma/client';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors';
import { pageMeta } from '../../shared/pagination';
import { prisma } from '../../config/prisma';
import { requireActiveBranch } from '../../shared/scope';
import type { RequestScope } from '../../shared/context';
import { guestsRepository } from './guests.repository';
import type { CreateGuestDto, UpdateGuestDto, BlacklistGuestDto } from './guests.schema';
import { reniecService } from '../reniec/reniec.service';
import { loyaltyService } from '../loyalty/loyalty.service';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Fila de cliente enriquecida con estadísticas reales.
 * - `reservas`: cantidad de ESTADÍAS no anuladas (nombre de campo histórico; la UI lo rotula «Estadías»).
 * - `gastoTotal`: suma del precio pactado de esas estadías (hospedaje; no incluye productos/servicios).
 * - `points`: saldo REAL de fidelización. Antes era una estimación (1 punto por sol de gasto, calculada al
 *   vuelo, nunca almacenada); por decisión del usuario se reemplaza por el saldo del historial de
 *   movimientos, que empieza en 0 (sin acumulación retroactiva). El historial se conecta en la T2.
 * - `tierId/tierName/tierColor`: nivel de fidelización actual (sin asignar hasta activar el programa).
 */
export interface GuestRow {
  id: string; documentType: string; documentNumber: string; firstName: string; lastName: string | null;
  phone: string | null; email: string | null; nationality: string | null; notes: string | null; status: string;
  reservas: number; gastoTotal: number; promedio: number; points: number; lastStay: Date | null;
  tierId: string | null; tierName: string | null; tierColor: string | null;
  blacklisted: boolean; blacklistReason: string | null; blacklistMode: string; blacklistedAt: Date | null; blacklistedBy: string | null;
}

interface ListGuestParams {
  search?: string; sortBy?: string; sortDir?: 'asc' | 'desc'; page?: number; pageSize?: number; blacklisted?: boolean;
  status?: 'active' | 'inactive' | 'blacklisted'; tierId?: string; hasPoints?: 'yes' | 'no';
}

/** Agregados de estancias por cliente (reservas, gasto = suma de precios pactados, última estancia). */
const STAY_AGG_CHUNK = 1000;

async function stayAggregates(guestIds: string[]): Promise<Map<string, { reservas: number; gasto: number; lastStay: Date | null }>> {
  const map = new Map<string, { reservas: number; gasto: number; lastStay: Date | null }>();
  if (!guestIds.length) return map;
  // SQL Server admite como máximo 2100 parámetros por consulta: con más clientes, el IN único fallaba
  // (500 en Clientes). Se consulta en tandas; cada cliente cae en una sola tanda, sin doble conteo.
  for (let i = 0; i < guestIds.length; i += STAY_AGG_CHUNK) {
    const grouped = await prisma.stay.groupBy({
      by: ['guestId'],
      where: { status: { not: 'CANCELLED' }, guestId: { in: guestIds.slice(i, i + STAY_AGG_CHUNK) } },
      _count: { _all: true },
      _sum: { priceAgreed: true },
      _max: { checkInAt: true },
    });
    for (const g of grouped) {
      map.set(g.guestId, { reservas: g._count._all, gasto: Number(g._sum.priceAgreed ?? 0), lastStay: g._max.checkInAt ?? null });
    }
  }
  return map;
}

/** Guests are global (no branch scope). */
/** Resultado de buscar a una persona/empresa por documento (PMS primero, luego RENIEC/SUNAT). */
export interface DocumentLookupResult {
  source: 'PMS' | 'RENIEC' | 'SUNAT' | null;
  guestId: string | null;
  documentType: string;
  documentNumber: string;
  firstName: string;
  lastName: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  blacklisted: boolean;
  /** Aviso no bloqueante (p. ej. el plan no incluye RUC): la UI deja escribir el nombre a mano. */
  warning: string | null;
}

export const guestsService = {
  /**
   * Busca por tipo + número: 1) clientes del PMS; 2) si no existe, RENIEC (DNI) o SUNAT (RUC) con la
   * integración existente. Nunca crea registros: la vinculación ocurre al guardar (sin duplicados).
   */
  async documentLookup(documentType: string, documentNumber: string): Promise<DocumentLookupResult> {
    const type = documentType.trim().toUpperCase();
    const number = documentNumber.trim();
    const empty = { guestId: null, documentType: type, documentNumber: number, firstName: '', lastName: '', fullName: '', phone: null, email: null, blacklisted: false };
    const g = await guestsRepository.findByDocument(type, number);
    if (g) {
      return {
        source: 'PMS', guestId: g.id, documentType: g.documentType, documentNumber: g.documentNumber,
        firstName: g.firstName, lastName: g.lastName ?? '', fullName: `${g.firstName} ${g.lastName ?? ''}`.trim(),
        phone: g.phone, email: g.email, blacklisted: g.blacklisted, warning: null,
      };
    }
    if (type !== 'DNI' && type !== 'RUC') return { ...empty, source: null, warning: null };
    try {
      const d = type === 'DNI' ? await reniecService.lookupDni(number) : await reniecService.lookupRuc(number);
      return { ...empty, source: type === 'DNI' ? 'RENIEC' : 'SUNAT', documentNumber: d.documentNumber, firstName: d.firstName, lastName: d.lastName, fullName: d.fullName, warning: null };
    } catch (e) {
      // No encontrado / sin plan / sin conexión: aviso claro y captura manual (no bloquea la reserva).
      if (e instanceof AppError) return { ...empty, source: null, warning: e.message };
      throw e;
    }
  },

  /** Construye las filas enriquecidas (todas las coincidencias) ordenadas según el criterio pedido. */
  async enrichedRows(params: ListGuestParams): Promise<GuestRow[]> {
    const where: Prisma.GuestWhereInput = {};
    if (params.search) {
      const q = params.search;
      where.OR = [
        { firstName: { contains: q } }, { lastName: { contains: q } },
        { documentNumber: { contains: q } }, { phone: { contains: q } }, { nationality: { contains: q } },
      ];
    }
    if (params.blacklisted !== undefined) where.blacklisted = params.blacklisted;
    // Estado: «Bloqueado» (lista negra) prevalece sobre activo/inactivo, igual que en la columna Estado.
    if (params.status === 'blacklisted') where.blacklisted = true;
    else if (params.status) { where.status = params.status; where.blacklisted = false; }

    const guests = await prisma.guest.findMany({ where, take: 10000 });
    const agg = await stayAggregates(guests.map((g) => g.id));
    // Saldo y nivel REALES desde la cuenta de fidelización (caché del historial de movimientos).
    const accounts = await loyaltyService.accountsMap(guests.map((g) => g.id));
    // Nombres de quien realizó el bloqueo (solo para los que están en lista negra).
    const blockerIds = [...new Set(guests.filter((g) => g.blacklisted && g.blacklistedByUserId).map((g) => g.blacklistedByUserId as string))];
    const blockers = blockerIds.length ? await prisma.user.findMany({ where: { id: { in: blockerIds } }, select: { id: true, name: true, email: true } }) : [];
    const blockerMap = new Map(blockers.map((u) => [u.id, u.name || u.email]));

    const rows: GuestRow[] = guests.map((g) => {
      const a = agg.get(g.id) ?? { reservas: 0, gasto: 0, lastStay: null };
      const acc = accounts.get(g.id);
      return {
        id: g.id, documentType: g.documentType, documentNumber: g.documentNumber,
        firstName: g.firstName, lastName: g.lastName, phone: g.phone, email: g.email,
        nationality: g.nationality, notes: g.notes, status: g.status,
        reservas: a.reservas, gastoTotal: round2(a.gasto), promedio: a.reservas ? round2(a.gasto / a.reservas) : 0,
        // Saldo canjeable real (sin cuenta = 0). Ya no se estima a partir del gasto.
        points: acc?.redeemableBalance ?? 0, lastStay: a.lastStay,
        tierId: acc?.tierId ?? null, tierName: acc?.tier?.name ?? null, tierColor: acc?.tier?.color ?? null,
        blacklisted: g.blacklisted, blacklistReason: g.blacklistReason, blacklistMode: g.blacklistMode, blacklistedAt: g.blacklistedAt,
        blacklistedBy: g.blacklistedByUserId ? (blockerMap.get(g.blacklistedByUserId) ?? null) : null,
      };
    });

    const dir = params.sortDir === 'asc' ? 1 : -1;
    const cmp = (a: GuestRow, b: GuestRow): number => {
      switch (params.sortBy) {
        case 'lastStay': return ((a.lastStay?.getTime() ?? 0) - (b.lastStay?.getTime() ?? 0)) * dir;
        case 'reservations': case 'reservas': return (a.reservas - b.reservas) * dir;
        case 'spend': case 'gastoTotal': return (a.gastoTotal - b.gastoTotal) * dir;
        case 'points': return (a.points - b.points) * dir;
        case 'document': case 'documentNumber': return a.documentNumber.localeCompare(b.documentNumber) * dir;
        default: return `${a.firstName} ${a.lastName ?? ''}`.localeCompare(`${b.firstName} ${b.lastName ?? ''}`) * dir;
      }
    };
    // Filtros de fidelización sobre el saldo/nivel real de cada cliente.
    const filtered = rows.filter((r) =>
      (!params.tierId || r.tierId === params.tierId)
      && (params.hasPoints !== 'yes' || r.points > 0)
      && (params.hasPoints !== 'no' || r.points <= 0));
    return filtered.sort(cmp);
  },

  async list(params: ListGuestParams) {
    const rows = await this.enrichedRows(params);
    const total = rows.length;
    const pageSize = params.pageSize ?? 20;
    const page = params.page ?? 1;
    const skip = (page - 1) * pageSize;
    return { items: rows.slice(skip, skip + pageSize), meta: pageMeta({ page, pageSize } as Parameters<typeof pageMeta>[0], total) };
  },

  /**
   * Cards del módulo Clientes con datos reales. Total de clientes e ingresos totales son globales
   * sensibles: solo para administración (settings:view). Recepción recibe null en esos dos campos.
   */
  async stats(scope: RequestScope) {
    const admin = scope.isSuperAdmin || scope.permissions.includes('settings:view');
    const startMonth = new Date();
    startMonth.setDate(1); startMonth.setHours(0, 0, 0, 0);
    const [s, pts, loyaltyCfg] = await Promise.all([
      guestsRepository.statsAggregates(startMonth), loyaltyService.totals(), loyaltyService.globalConfig(),
    ]);
    const ingresosTotales = round2(s.ingresos);
    return {
      totalClientes: admin ? s.totalClientes : null,
      clientesConEstadias: admin ? s.conEstadias : null,
      activosMes: admin ? s.activosMes : null,
      // Puntos REALES de las cuentas de fidelización (caché del historial). Antes «Puntos distribuidos»
      // era floor(ingresos): una estimación sin respaldo. Distribuidos = histórico generado;
      // disponibles = saldo canjeable vigente (son cifras distintas).
      puntosDistribuidos: pts.distributed,
      puntosDisponibles: pts.available,
      puntosCanjeados: pts.redeemed,
      puntosVencidos: pts.expired,
      programStatus: loyaltyCfg.general.programStatus,
      ingresosTotales: admin ? ingresosTotales : null,
      // Promedio por cliente CON estadías (antes dividía entre todos los registrados, incluidos los que
      // nunca se hospedaron, y subestimaba el gasto promedio).
      promedioPorCliente: s.conEstadias ? round2(ingresosTotales / s.conEstadias) : 0,
    };
  },

  /** Clientes en Lista Negra (con motivo, fecha y quién bloqueó). */
  async blacklist() {
    const rows = await this.enrichedRows({ blacklisted: true, sortBy: 'lastStay', sortDir: 'desc' });
    return rows.map((r) => ({
      id: r.id, documentNumber: r.documentNumber, firstName: r.firstName, lastName: r.lastName,
      reason: r.blacklistReason, mode: r.blacklistMode, at: r.blacklistedAt, by: r.blacklistedBy,
    }));
  },

  /** Agrega un cliente a la Lista Negra (recepción + admin). Motivo obligatorio; modo AVISO/BLOQUEO. */
  async addToBlacklist(scope: RequestScope, id: string, dto: BlacklistGuestDto) {
    await this.getById(id);
    return guestsRepository.update(id, {
      blacklisted: true, blacklistReason: dto.reason, blacklistMode: dto.mode, blacklistedAt: new Date(), blacklistedByUserId: scope.userId,
    });
  },

  /** Cambia SOLO el modo (AVISO/BLOQUEO) de un cliente ya en lista negra (administración). */
  async setBlacklistMode(id: string, mode: 'AVISO' | 'BLOQUEO') {
    const guest = await this.getById(id);
    if (!guest.blacklisted) throw new NotFoundError('El cliente no está en lista negra.');
    return guestsRepository.update(id, { blacklistMode: mode });
  },

  /** Quita a un cliente de la Lista Negra (SOLO administración). */
  async removeFromBlacklist(id: string) {
    await this.getById(id);
    return guestsRepository.update(id, {
      blacklisted: false, blacklistReason: null, blacklistedAt: null, blacklistedByUserId: null,
    });
  },

  async getById(id: string) {
    const guest = await guestsRepository.findById(id);
    if (!guest) throw new NotFoundError('Cliente no encontrado');
    return guest;
  },

  /**
   * Ficha del cliente (modal de detalle): datos, resumen de estadías (mismas cifras que el listado:
   * estadías como titular, no anuladas) y el historial de estadías (titular o acompañante).
   * La fidelización (nivel, saldos, equivalencia) sale de la cuenta del cliente; el historial de puntos
   * se consulta aparte en GET /guests/:id/loyalty-movements (misma fuente que el submenú Movimientos).
   */
  async profile(id: string) {
    const guest = await this.getById(id);
    const [agg, stays] = await Promise.all([stayAggregates([id]), guestsRepository.staysOfGuest(id, 100)]);
    const a = agg.get(id) ?? { reservas: 0, gasto: 0, lastStay: null };
    const blockedBy = guest.blacklistedByUserId
      ? await prisma.user.findUnique({ where: { id: guest.blacklistedByUserId }, select: { name: true, email: true } })
      : null;
    return {
      guest: {
        id: guest.id, documentType: guest.documentType, documentNumber: guest.documentNumber,
        firstName: guest.firstName, lastName: guest.lastName, phone: guest.phone, email: guest.email,
        nationality: guest.nationality, notes: guest.notes, status: guest.status, createdAt: guest.createdAt,
        blacklisted: guest.blacklisted, blacklistReason: guest.blacklistReason, blacklistMode: guest.blacklistMode,
        blacklistedAt: guest.blacklistedAt, blacklistedBy: blockedBy ? (blockedBy.name || blockedBy.email) : null,
      },
      summary: {
        estadias: a.reservas,
        gastoTotal: round2(a.gasto),
        promedio: a.reservas ? round2(a.gasto / a.reservas) : 0,
        lastStay: a.lastStay,
      },
      stays: stays.map((s) => ({
        id: s.id, role: s.guestId === id ? 'TITULAR' : 'ACOMPANANTE', status: s.status,
        checkInAt: s.checkInAt, checkOutAt: s.checkOutAt, plannedCheckoutAt: s.plannedCheckoutAt,
        durationMinutes: s.durationMinutes, priceAgreed: round2(Number(s.priceAgreed)), folioCode: s.folioCode,
        renewals: s.renewalCount, branch: s.branch?.name ?? null, room: s.room?.number ?? null, rate: s.rate?.label ?? null,
      })),
      loyalty: await loyaltyService.guestSummary(id),
    };
  },

  /**
   * Busca un huésped por documento y devuelve sus deudas pendientes en la sucursal
   * activa (ventas/servicios sin pagar + estancias con saldo). Para el check-in.
   */
  async lookup(scope: RequestScope, documentNumber: string) {
    const branchId = requireActiveBranch(scope);
    const guest = await prisma.guest.findFirst({ where: { documentNumber } });
    if (!guest) return { guest: null, debts: { items: [], total: 0 } };

    const stays = await prisma.stay.findMany({ where: { branchId, guestId: guest.id } });
    const stayIds = stays.map((s) => s.id);
    const sales = await prisma.sale.findMany({
      where: { branchId, status: 'OPEN', OR: [{ guestId: guest.id }, { stayId: { in: stayIds } }] },
      include: { items: { select: { description: true } }, payments: { select: { amount: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const items: { type: string; label: string; amount: number; date: Date }[] = [];
    for (const s of sales) {
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      const due = round2(Number(s.total) - paid);
      if (due > 0.001) {
        const desc = s.items.map((i) => i.description).filter((d): d is string => !!d).slice(0, 2).join(', ');
        items.push({ type: 'service', label: `Adeudo de servicio/productos: ${desc || 'venta'}`, amount: due, date: s.createdAt });
      }
    }
    for (const st of stays) {
      const bal = st.balanceDue ? Number(st.balanceDue) : 0;
      if (bal > 0.001) items.push({ type: 'room', label: `Debe la habitación del día ${st.checkInAt.toLocaleDateString('es-PE')}`, amount: round2(bal), date: st.checkInAt });
    }
    const total = round2(items.reduce((a, i) => a + i.amount, 0));
    return {
      guest: {
        id: guest.id, documentType: guest.documentType, documentNumber: guest.documentNumber,
        firstName: guest.firstName, lastName: guest.lastName, phone: guest.phone,
        blacklisted: guest.blacklisted, blacklistReason: guest.blacklistReason, blacklistMode: guest.blacklistMode,
      },
      debts: { items, total },
    };
  },

  async create(dto: CreateGuestDto) {
    const existing = await guestsRepository.findByDocument(dto.documentType, dto.documentNumber);
    if (existing) throw new ConflictError('Ya existe un cliente con ese documento');
    return guestsRepository.create({
      documentType: dto.documentType,
      documentNumber: dto.documentNumber,
      firstName: dto.firstName,
      lastName: dto.lastName || null,
      phone: dto.phone || null,
      email: dto.email || null,
      nationality: dto.nationality?.trim() || null,
      notes: dto.notes || null,
      status: dto.status,
    });
  },

  async update(id: string, dto: UpdateGuestDto) {
    const existing = await this.getById(id);
    if (
      dto.documentType &&
      dto.documentNumber &&
      (dto.documentType !== existing.documentType || dto.documentNumber !== existing.documentNumber)
    ) {
      const dup = await guestsRepository.findByDocument(dto.documentType, dto.documentNumber);
      if (dup && dup.id !== id) throw new ConflictError('Ya existe un cliente con ese documento');
    }
    return guestsRepository.update(id, {
      documentType: dto.documentType,
      documentNumber: dto.documentNumber,
      firstName: dto.firstName,
      lastName: dto.lastName === '' ? null : dto.lastName,
      phone: dto.phone === '' ? null : dto.phone,
      email: dto.email === '' ? null : dto.email,
      nationality: dto.nationality === '' ? null : dto.nationality?.trim(),
      notes: dto.notes === '' ? null : dto.notes,
      status: dto.status,
    });
  },

  async remove(id: string) {
    await this.getById(id);
    return guestsRepository.delete(id);
  },
};
