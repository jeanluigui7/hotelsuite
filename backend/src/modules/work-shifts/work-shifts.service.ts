import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ConflictError } from '../../shared/errors';
import { prisma } from '../../config/prisma';
import { cashRepository } from '../cash/cash.repository';
import { recordActivity } from '../activity-log/activity.emitter';

/**
 * Turno de trabajo PERSONAL (jornada de recepción). Entidad distinta de la caja: USUARIO → TURNO → CAJA.
 * Flujo: iniciar turno → abrir caja → operar → cerrar caja (NO finaliza el turno) → finalizar turno.
 * No implementa aún tolerancia/puntualidad/tardanza (solo registra inicio/fin reales).
 */

/** Turno por hora de inicio (simple, sin config de horarios todavía). */
function shiftForHour(d: Date): 'MANANA' | 'TARDE' | 'NOCHE' {
  const h = d.getHours();
  if (h >= 6 && h < 14) return 'MANANA';
  if (h >= 14 && h < 22) return 'TARDE';
  return 'NOCHE';
}

async function activeShift(branchId: string, userId: string) {
  return prisma.workShift.findFirst({ where: { branchId, userId, status: 'ACTIVE' }, orderBy: { startedAt: 'desc' } });
}

export const workShiftsService = {
  /** ¿El usuario tiene un turno activo? (para el bloqueo de logout, sin necesidad de sucursal activa). */
  async hasActiveByUser(userId: string) {
    return prisma.workShift.findFirst({ where: { userId, status: 'ACTIVE' }, orderBy: { startedAt: 'desc' } });
  },

  /**
   * Motivo por el que NO se permite el logout VOLUNTARIO (null = permitido). Aplica solo cuando el
   * usuario tiene turno activo. No afecta expiración de token / cierre de navegador (eso no llega aquí
   * con un token válido). turno+caja abierta → cerrar caja y finalizar; turno+caja cerrada → finalizar.
   */
  async logoutBlockReason(userId: string): Promise<string | null> {
    const shift = await this.hasActiveByUser(userId);
    if (shift) {
      const openCaja = await cashRepository.findOpen(shift.branchId);
      return openCaja
        ? 'Debes cerrar tu caja y finalizar tu turno antes de cerrar sesión.'
        : 'Tu caja está cerrada, pero tu turno continúa activo. Finaliza tu turno antes de cerrar sesión.';
    }
    // Turno de LIMPIEZA abierto: bloquea el logout SOLO a usuarios de perfil Limpieza
    // (un recepcionista con un CleaningShift viejo/colgado NO debe quedar bloqueado).
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: { select: { name: true } } } });
    const isCleaning = (user?.role?.name ?? '').toLowerCase().includes('limpieza');
    if (isCleaning) {
      const cleaning = await prisma.cleaningShift.findFirst({ where: { userId, status: 'OPEN' }, orderBy: { openedAt: 'desc' } });
      if (cleaning) {
        return 'Envía la ropa a lavandería y finaliza tu turno de limpieza antes de cerrar sesión.';
      }
    }
    return null;
  },

  /**
   * Igual que `logoutBlockReason` PERO para el logout por HUELLA: NO bloquea por "turno de recepción
   * activo con caja cerrada" (finalizar ese turno es justo lo que hará la huella). Solo bloquea lo que
   * el usuario debe resolver a mano antes: caja ABIERTA y ropa pendiente de lavandería (limpieza).
   */
  async logoutBlockReasonForFingerprint(userId: string): Promise<string | null> {
    const shift = await this.hasActiveByUser(userId);
    if (shift) {
      const openCaja = await cashRepository.findOpen(shift.branchId);
      if (openCaja) return 'Debes cerrar tu caja antes de finalizar el turno.';
    }
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: { select: { name: true } } } });
    const isCleaning = (user?.role?.name ?? '').toLowerCase().includes('limpieza');
    if (isCleaning) {
      // La huella ES la que finaliza el turno de limpieza (pollLogout → cleaningService.closeShift), así
      // que un turno ABIERTO no bloquea por sí mismo: solo lo que el usuario debe resolver antes
      // (ropa sin enviar / limpiezas en curso). Antes bloqueaba con cualquier turno abierto y el
      // personal de Limpieza nunca podía finalizar aunque ya hubiera enviado la ropa.
      const cleaning = await prisma.cleaningShift.findFirst({ where: { userId, status: 'OPEN' }, orderBy: { openedAt: 'desc' } });
      if (cleaning) {
        if (!cleaning.laundrySent) return 'Envía la ropa a lavandería antes de finalizar tu turno.';
        const inProgress = await prisma.housekeepingTask.count({ where: { branchId: cleaning.branchId, status: 'IN_PROGRESS', assignedToUserId: userId } });
        if (inProgress > 0) return `Tienes ${inProgress} limpieza(s) en curso. Finalízala(s) antes de cerrar tu turno.`;
      }
    }
    return null;
  },

  /** Estado de la Gestión de Turno del usuario: turno activo (si hay) + estado de la caja. */
  async current(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shift = await activeShift(branchId, scope.userId);
    const openCaja = await cashRepository.findOpen(branchId);
    // ¿Ya se cerró una caja dentro de este turno? (para habilitar Finalizar turno con caja cerrada).
    const closedInShift = shift
      ? await prisma.cashSession.findFirst({ where: { branchId, workShiftId: shift.id, status: { in: ['CLOSED', 'AJUSTADA'] } } })
      : null;
    const cashState: 'NONE' | 'OPEN' | 'CLOSED' = openCaja ? 'OPEN' : (closedInShift ? 'CLOSED' : 'NONE');
    return {
      hasShift: !!shift,
      shift: shift ? { id: shift.id, shift: shift.shift, startedAt: shift.startedAt, status: shift.status } : null,
      cash: {
        state: cashState,
        openSessionId: openCaja?.id ?? null,
        openSessionNumber: openCaja?.number ?? null,
      },
      canOpenCash: !!shift && !openCaja,
      canEndShift: !!shift && !openCaja, // no se puede finalizar el turno con caja abierta
    };
  },

  /** Inicia el turno del usuario (si ya hay uno activo, lo devuelve tal cual). */
  async start(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const existing = await activeShift(branchId, scope.userId);
    if (existing) return existing;
    const ws = await prisma.workShift.create({
      data: { branchId, userId: scope.userId, shift: shiftForHour(new Date()), status: 'ACTIVE' },
    });
    void recordActivity(scope, { activity: 'SHIFT_OPEN', area: 'TURNO', shift: ws.shift, entityId: ws.id, detail: 'Inicio de turno', meta: { shift: ws.shift } });
    return ws;
  },

  /** Finaliza el turno. No permitido con una caja ABIERTA. */
  async end(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const shift = await activeShift(branchId, scope.userId);
    if (!shift) throw new ConflictError('No tienes un turno activo.');
    const openCaja = await cashRepository.findOpen(branchId);
    if (openCaja) throw new ConflictError('Debes cerrar tu caja antes de finalizar el turno.');
    const ended = await prisma.workShift.update({ where: { id: shift.id }, data: { status: 'CLOSED', endedAt: new Date() } });
    void recordActivity(scope, { activity: 'SHIFT_CLOSE', area: 'TURNO', shift: shift.shift, entityId: shift.id, detail: 'Cierre de turno', meta: { shift: shift.shift } });
    return ended;
  },
};
