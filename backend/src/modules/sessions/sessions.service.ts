import type { RequestScope } from '../../shared/context';
import { prisma } from '../../config/prisma';
import { requireActiveBranch } from '../../shared/scope';
import { ForbiddenError, NotFoundError } from '../../shared/errors';
import { roleRank } from '../../shared/rbac';
import { DEVICE_LABELS, type DeviceType } from '../../shared/device';
import { attendanceReportService, type DailyRow, SHIFT_LABEL } from '../attendance/attendance-report.service';
import { deviceAccessService } from '../device-access/device-access.service';
import { authRepository } from '../auth/auth.repository';
import { cashService } from '../cash/cash.service';
import { recordActivity } from '../activity-log/activity.emitter';

/**
 * Herramienta administrativa USUARIOS — FASE 1 (solo lectura): lista las SESIONES ABIERTAS reales del
 * servidor (RefreshToken vigentes), las clasifica en EN LÍNEA / ANOMALÍAS a partir de datos reales
 * (turno abierto, horario de referencia, asistencia biométrica, dispositivo autorizado) y las enriquece
 * con todo lo necesario para las tarjetas. NO ejecuta ningún cierre (eso es de fases posteriores).
 */

const PERU_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC-5

function peruKey(d: Date): string {
  const local = new Date(d.getTime() - PERU_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, '0');
  const day = String(local.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function peruAtInstant(dateKey: string, hhmm: string): number {
  return new Date(`${dateKey}T${hhmm}:00.000-05:00`).getTime();
}
function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
function shiftDurationMin(start: string, end: string): number {
  const diff = (hhmmToMin(end) - hhmmToMin(start) + 1440) % 1440;
  return diff === 0 ? 1440 : diff;
}
function humanDuration(ms: number): string {
  if (ms <= 0) return '0 min';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h > 0 ? `${h} h ` : ''}${m} min`;
}

export type SessionState = 'EN_LINEA' | 'ANOMALIA';

export interface ActiveSessionCard {
  sessionId: string;
  userId: string;
  name: string;
  roleName: string;
  deviceType: DeviceType | null;
  deviceLabel: string | null;
  horario: string | null; // "HH:mm – HH:mm"
  shiftLabel: string | null; // Mañana | Tarde | Noche
  entradaBiometricaAt: string | null; // ISO
  puntualidad: DailyRow['puntualidad'] | null;
  inicioTurnoAt: string | null; // ISO (apertura de WorkShift/CleaningShift)
  estadoTurno: 'ACTIVO' | 'SIN_TURNO';
  inicioSesionAt: string; // ISO (loginAt real, sobrevive a la rotación)
  ultimaActividadAt: string; // ISO (último refresco del token vivo)
  estadoSesion: SessionState;
  anomalias: string[];
}

export interface ActiveSessionsResult {
  counts: { total: number; online: number; anomalies: number };
  generatedAt: string;
  sessions: ActiveSessionCard[];
}

export const sessionsService = {
  /** Lista + clasifica las sesiones abiertas de los usuarios de la sucursal activa. */
  async active(scope: RequestScope): Promise<ActiveSessionsResult> {
    const branchId = requireActiveBranch(scope);
    const now = new Date();
    const todayKey = peruKey(now);

    // Usuarios de la sucursal activa (activos).
    const users = await prisma.user.findMany({
      where: { status: 'active', branches: { some: { branchId } } },
      select: { id: true, name: true, role: { select: { id: true, name: true } } },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));
    const userIds = users.map((u) => u.id);
    if (userIds.length === 0) {
      return { counts: { total: 0, online: 0, anomalies: 0 }, generatedAt: now.toISOString(), sessions: [] };
    }

    // Sesiones vigentes (una fila viva por sesión gracias a la rotación), turnos abiertos, asistencia hoy,
    // y la matriz de dispositivos permitidos por rol — todo en paralelo.
    const [tokens, workShifts, cleaningShifts, dailyReport, deviceCfg] = await Promise.all([
      prisma.refreshToken.findMany({
        where: { userId: { in: userIds }, revokedAt: null, expiresAt: { gt: now } },
        select: { id: true, userId: true, deviceType: true, userAgent: true, loginAt: true, createdAt: true },
      }),
      prisma.workShift.findMany({
        where: { branchId, userId: { in: userIds }, status: 'ACTIVE' },
        orderBy: { startedAt: 'desc' },
        select: { userId: true, shift: true, startedAt: true },
      }),
      prisma.cleaningShift.findMany({
        where: { branchId, userId: { in: userIds }, status: 'OPEN' },
        orderBy: { openedAt: 'desc' },
        select: { userId: true, shiftType: true, openedAt: true },
      }),
      attendanceReportService.daily(scope, todayKey, todayKey),
      deviceAccessService.getForUi(),
    ]);

    // Índices por usuario.
    const wsByUser = new Map<string, { startedAt: Date; shift: string }>();
    for (const ws of workShifts) if (!wsByUser.has(ws.userId)) wsByUser.set(ws.userId, { startedAt: ws.startedAt, shift: ws.shift });
    const csByUser = new Map<string, { openedAt: Date; shift: string }>();
    for (const cs of cleaningShifts) if (!csByUser.has(cs.userId)) csByUser.set(cs.userId, { openedAt: cs.openedAt, shift: cs.shiftType });

    // Asistencia del día por usuario (preferimos la jornada con entrada / con mayor info).
    const attByUser = new Map<string, DailyRow>();
    for (const row of dailyReport.rows) {
      const prev = attByUser.get(row.userId);
      if (!prev || (row.entradaAt && !prev.entradaAt)) attByUser.set(row.userId, row);
    }

    // Dispositivos permitidos por rol (default = todos → nunca marca anomalía).
    const allowedByRole = new Map<string, DeviceType[]>(deviceCfg.roles.map((r) => [r.id, r.allowed]));

    // Sesiones simultáneas por usuario.
    const sessionCountByUser = new Map<string, number>();
    for (const t of tokens) sessionCountByUser.set(t.userId, (sessionCountByUser.get(t.userId) ?? 0) + 1);

    const sessions: ActiveSessionCard[] = [];
    for (const t of tokens) {
      const u = userMap.get(t.userId);
      if (!u) continue;
      const deviceType = (t.deviceType as DeviceType | null) ?? null;
      const att = attByUser.get(t.userId) ?? null;
      const ref = att?.reference ?? null;
      const ws = wsByUser.get(t.userId);
      const cs = csByUser.get(t.userId);
      const turnoOpenedAt = ws?.startedAt ?? cs?.openedAt ?? null;

      const motives = new Set<string>();

      // (c) Turno anterior sin finalizar: el turno abierto proviene de un día anterior.
      if (turnoOpenedAt && peruKey(turnoOpenedAt) < todayKey) {
        motives.add('Turno sin finalizar (abierto en un día anterior)');
      }

      // (a/b) Sesión/turno pasado el fin del horario asignado (exceso de tiempo).
      if (ref) {
        const endInstant = peruAtInstant(todayKey, ref.start) + shiftDurationMin(ref.start, ref.end) * 60000;
        const over = now.getTime() - endInstant;
        if (over > 0) motives.add(`Horario excedido en ${humanDuration(over)}`);
      }

      // (d) Sin huella de salida tras el horario correspondiente.
      if (att?.situacion === 'FALTA_SALIDA') motives.add('Sin huella de salida después del horario');

      // (e/g) Dispositivo no autorizado para el rol (solo si la sesión registró dispositivo).
      if (deviceType) {
        const allowed = allowedByRole.get(u.role.id);
        if (allowed && allowed.length > 0 && !allowed.includes(deviceType)) {
          motives.add(`Dispositivo no autorizado para el rol (${DEVICE_LABELS[deviceType]})`);
        }
      }

      // (f) Sesiones simultáneas abiertas por el mismo usuario.
      if ((sessionCountByUser.get(t.userId) ?? 1) > 1) motives.add('Sesiones simultáneas abiertas');

      const anomalias = [...motives];
      sessions.push({
        sessionId: t.id,
        userId: t.userId,
        name: u.name,
        roleName: u.role.name,
        deviceType,
        deviceLabel: deviceType ? DEVICE_LABELS[deviceType] : null,
        horario: ref ? `${ref.start} – ${ref.end}` : null,
        shiftLabel: ref ? SHIFT_LABEL[ref.shift] ?? ref.shift : null,
        entradaBiometricaAt: att?.entradaAt ?? null,
        puntualidad: att?.puntualidad ?? null,
        inicioTurnoAt: turnoOpenedAt ? turnoOpenedAt.toISOString() : null,
        estadoTurno: turnoOpenedAt ? 'ACTIVO' : 'SIN_TURNO',
        inicioSesionAt: (t.loginAt ?? t.createdAt).toISOString(),
        ultimaActividadAt: t.createdAt.toISOString(),
        estadoSesion: anomalias.length ? 'ANOMALIA' : 'EN_LINEA',
        anomalias,
      });
    }

    // Orden: anomalías primero, luego por nombre.
    sessions.sort((a, b) => {
      if (a.estadoSesion !== b.estadoSesion) return a.estadoSesion === 'ANOMALIA' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const anomalies = sessions.filter((s) => s.estadoSesion === 'ANOMALIA').length;
    return {
      counts: { total: sessions.length, online: sessions.length - anomalies, anomalies },
      generatedAt: now.toISOString(),
      sessions,
    };
  },

  /**
   * CIERRE FORZADO administrativo de una sesión (FASES 2–4). Se ejecuta en el servidor invalidando
   * credenciales reales (revocación de RefreshToken); el dispositivo conectado quedará sin poder refrescar
   * y será redirigido a login en cuanto caduque su access token (JWT stateless, TTL ≤ 15 min).
   *
   * - mode SESSION (Modo A): invalida SOLO esa sesión/dispositivo. No cierra turno, caja, lavandería ni
   *   asistencia.
   * - mode TURN (Modo B): cierra el turno operativo del usuario de forma HONESTA según su rol y luego
   *   invalida TODAS sus sesiones:
   *     · Recepción/caja → cierre forzado de caja SIN conteo físico (esperado desde movimientos,
   *       sin inventar conteo ni diferencia; caja OBSERVADA + huella) y fin del WorkShift.
   *     · Limpieza → cierra el turno de limpieza SIN finalizar las limpiezas en curso ni resetear
   *       habitaciones (se preservan); marca el envío de ropa y lo registra; no fabrica movimientos de
   *       ropa ni simula recepción de lavandería.
   *     · Otros roles → fin de turno (si lo hay) + invalidación de sesiones.
   *
   * Todo queda auditado en el Historial de actividades. Si un paso falla, el error se propaga y NO se
   * reporta el turno como finalizado.
   */
  async close(
    scope: RequestScope,
    sessionId: string,
    input: { mode: 'SESSION' | 'TURN'; reason: string },
  ): Promise<ForceCloseResult> {
    const branchId = requireActiveBranch(scope);
    const reason = input.reason.trim();

    const token = await prisma.refreshToken.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, revokedAt: true },
    });
    if (!token) throw new NotFoundError('La sesión no existe o ya fue cerrada.');

    const target = await prisma.user.findFirst({
      where: { id: token.userId, branches: { some: { branchId } } },
      select: { id: true, name: true, role: { select: { name: true } } },
    });
    if (!target) throw new NotFoundError('El usuario de la sesión no pertenece a esta sucursal.');

    // Jerarquía: nadie (salvo Super Admin) cierra la sesión de un usuario de rango mayor.
    if (!scope.isSuperAdmin && roleRank(target.role.name) > roleRank(scope.roleName)) {
      throw new ForbiddenError('No puedes cerrar la sesión de un usuario con rango mayor al tuyo.');
    }

    const actor = await prisma.user.findUnique({ where: { id: scope.userId }, select: { name: true } });
    const actorName = actor?.name ?? null;

    // ── Modo A: solo esta sesión/dispositivo ──
    if (input.mode === 'SESSION') {
      await authRepository.revokeRefreshTokenById(sessionId);
      void recordActivity(scope, {
        activity: 'SESSION_FORCE_LOGOUT', area: 'SESION', entityId: target.id,
        reference: `Usuario ${target.name}`,
        detail: `${actorName ?? 'Un administrador'} forzó el cierre de una sesión de ${target.name}. Motivo: ${reason}`,
        meta: { targetUserId: target.id, sessionId, reason, mode: 'SESSION' },
      });
      return { mode: 'SESSION', target: target.name, cash: null, cleaning: null, workShiftsClosed: 0, sessionsRevoked: 1 };
    }

    // ── Modo B: turno operativo + todas las sesiones ──
    // 1) Recepción/caja: cierre forzado SIN conteo (idempotente si el usuario no tiene caja abierta).
    const cash = await cashService.forceCloseForUser(scope, target.id, { reason, actorName });
    // 2) Fin del turno personal (WorkShift) si está activo.
    const endedWork = await prisma.workShift.updateMany({
      where: { branchId, userId: target.id, status: 'ACTIVE' },
      data: { status: 'CLOSED', endedAt: new Date() },
    });
    // 3) Limpieza: cierra el turno PRESERVANDO las limpiezas en curso (no finaliza, no resetea habitaciones).
    let cleaning: ForceCloseResult['cleaning'] = null;
    const cleaningShift = await prisma.cleaningShift.findFirst({
      where: { branchId, userId: target.id, status: 'OPEN' },
      select: { id: true },
    });
    if (cleaningShift) {
      const inProgress = await prisma.housekeepingTask.count({
        where: { branchId, assignedToUserId: target.id, status: 'IN_PROGRESS' },
      });
      await prisma.cleaningShift.update({
        where: { id: cleaningShift.id },
        data: { status: 'CLOSED', closedAt: new Date(), laundrySent: true },
      });
      cleaning = { closed: true, preservedInProgress: inProgress };
      void recordActivity(scope, {
        activity: 'CLEANING_FORCE_CLOSE', area: 'LIMPIEZA', entityId: cleaningShift.id,
        reference: `Turno de limpieza de ${target.name}`,
        detail:
          `Cierre forzado del turno de limpieza de ${target.name}. ${inProgress} limpieza(s) en curso PRESERVADA(s) ` +
          `(no finalizadas, habitaciones sin resetear). ENVÍO AUTOMÁTICO POR CIERRE FORZADO (ropa marcada como enviada). Motivo: ${reason}`,
        meta: { targetUserId: target.id, inProgress, reason, autoLaundry: true },
      });
    }
    // 4) Invalida TODAS las sesiones del usuario (el turno operativo quedó cerrado).
    const revoked = await authRepository.revokeAllForUser(target.id);
    void recordActivity(scope, {
      activity: 'SESSION_FORCE_CLOSE_TURN', area: 'SESION', entityId: target.id,
      reference: `Usuario ${target.name}`,
      detail: `${actorName ?? 'Un administrador'} forzó el cierre de TURNO y todas las sesiones de ${target.name}. Motivo: ${reason}`,
      meta: { targetUserId: target.id, reason, mode: 'TURN', cash, cleaning, workShiftsClosed: endedWork.count },
    });

    return {
      mode: 'TURN', target: target.name, cash, cleaning,
      workShiftsClosed: endedWork.count, sessionsRevoked: revoked.count,
    };
  },
};

export interface ForceCloseResult {
  mode: 'SESSION' | 'TURN';
  target: string;
  cash: { hadCash: boolean; sessionId?: string; number?: number | null; expectedCash?: number } | null;
  cleaning: { closed: boolean; preservedInProgress: number } | null;
  workShiftsClosed: number;
  sessionsRevoked: number;
}
