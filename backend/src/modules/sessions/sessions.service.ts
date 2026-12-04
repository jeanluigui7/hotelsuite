import type { RequestScope } from '../../shared/context';
import { prisma } from '../../config/prisma';
import { requireActiveBranch } from '../../shared/scope';
import { DEVICE_LABELS, type DeviceType } from '../../shared/device';
import { attendanceReportService, type DailyRow, SHIFT_LABEL } from '../attendance/attendance-report.service';
import { deviceAccessService } from '../device-access/device-access.service';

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
};
