import type { BiometricDevice } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { logger } from '../../config/logger';
import { NotFoundError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import type { RequestScope } from '../../shared/context';
import { recordAttendance } from '../attendance/attendance.repository';
import { fpAuthStore } from '../fingerprint-login/fp-auth.store';
import { biometricsRepository } from './biometrics.repository';

/**
 * Receptor del protocolo PUSH / ADMS de ZKTeco (iclock). El huellero se conecta hacia AFUERA
 * (hacia este servidor en la nube) y empuja sus marcas por HTTP: así funciona detrás de NAT/DHCP en
 * cualquier red del hotel sin que el servidor deba alcanzar la IP LAN del equipo. No usamos JWT: el
 * equipo se identifica por su número de serie (SN), que un administrador VINCULA a un dispositivo.
 *
 * Endpoints que habla el equipo (bajo /api, servidos por Caddy):
 *   GET  /api/iclock/cdata?SN=..&options=all   -> handshake (opciones)
 *   POST /api/iclock/cdata?SN=..&table=ATTLOG   -> marcas (texto, tab-separado) -> "OK: n"
 *   GET  /api/iclock/getrequest?SN=..           -> comandos (respondemos "OK")
 *   POST /api/iclock/devicecmd?SN=..            -> resultados -> "OK"
 */

const SERIAL_PREFIX = 'biometrics.adms.serial.';
const SERIAL_KEY = (deviceId: string): string => `${SERIAL_PREFIX}${deviceId}`;
const SEEN_KEY = (deviceId: string): string => `biometrics.adms.seen.${deviceId}`;
// Interpretar la tecla ENTRADA/SALIDA (col 3 del ATTLOG) en vez de alternar. Off por defecto: se activa
// desde el panel SOLO tras verificar que el equipo realmente envía el estado (si no, todo saldría IN).
const STATE_KEY = (deviceId: string): string => `biometrics.adms.state.${deviceId}`;

// Dirección del servidor que el administrador debe cargar en el huellero (ADMS). El equipo le añade
// /iclock/... — como va bajo /api, Caddy lo proxya al backend sin cambios de infraestructura.
export const ADMS_SERVER_ADDRESS = 'rizzoshospedaje.com/api';

// Zona horaria del equipo (Perú UTC-5): el huellero envía hora local; se convierte al instante correcto.
const DEVICE_TZ_OFFSET = '-05:00';

// Zona horaria que se le FUERZA al huellero en el handshake ADMS. Los ZKTeco vienen de fábrica en
// UTC+8 y al conectar fijan su reloj con la hora del servidor (GMT) + su zona → en Perú quedan +13 h
// adelantados ("1 día después, 13 h"). Enviándole TimeZone=-5 el equipo adopta UTC-5 y muestra la hora
// local correcta (y las marcas llegan en hora de Perú, consistentes con DEVICE_TZ_OFFSET). El valor es
// configurable por si un firmware espera minutos (-300) en vez de horas: BIOMETRIC_DEVICE_TIMEZONE.
const DEVICE_TIMEZONE = (process.env.BIOMETRIC_DEVICE_TIMEZONE ?? '-5').trim();

// Tolerancia del reloj del equipo antes de usar la hora del servidor. Las marcas llegan en vivo
// (Realtime=1); si el equipo está desfasado más que esto, la marca se sella con la hora del servidor.
const MAX_DEVICE_DRIFT_MS = (Number(process.env.BIOMETRIC_MAX_DRIFT_HOURS) || 2) * 3_600_000;

// Último SN visto sin vincular (en memoria): el admin lo "reclama" desde el panel. Efímero a propósito;
// el equipo re-anuncia su SN en segundos tras un reinicio del backend.
let lastUnclaimed: { serial: string; at: string } | null = null;

async function getSetting(branchId: string, key: string): Promise<string | null> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
  return s?.value ?? null;
}
async function setSetting(branchId: string, key: string, value: string): Promise<void> {
  await prisma.setting.upsert({ where: { branchId_key: { branchId, key } }, update: { value }, create: { branchId, key, value } });
}

/** Dispositivo vinculado a un número de serie (busca el Setting serial.<deviceId> == SN). */
async function deviceForSerial(sn: string): Promise<BiometricDevice | null> {
  const clean = sn.trim();
  if (!clean) return null;
  const s = await prisma.setting.findFirst({ where: { key: { startsWith: SERIAL_PREFIX }, value: clean } });
  if (!s) return null;
  return biometricsRepository.findDevice(s.key.slice(SERIAL_PREFIX.length));
}

async function markSeen(device: BiometricDevice): Promise<void> {
  await setSetting(device.branchId, SEEN_KEY(device.id), new Date().toISOString());
  await biometricsRepository.updateDevice(device.id, { status: 'online', lastSyncAt: new Date() }).catch(() => undefined);
}

/** Convierte "YYYY-MM-DD HH:MM:SS" (hora local del equipo) al instante correcto (Date). */
function parseDeviceTime(s: string): Date {
  const iso = s.trim().replace(' ', 'T');
  const d = new Date(`${iso}${DEVICE_TZ_OFFSET}`);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/** Inicio del día de Perú (UTC-5) del instante dado, expresado en UTC. Para "¿ya marcó hoy?". */
function peruDayStart(d: Date): Date {
  const peru = new Date(d.getTime() - 5 * 3_600_000);
  return new Date(Date.UTC(peru.getUTCFullYear(), peru.getUTCMonth(), peru.getUTCDate(), 5, 0, 0));
}

/** Bloque de opciones del handshake (texto plano, una por línea). Realtime=1 → empuje en vivo.
 *  Enviamos TimeZone para forzar la zona horaria de Perú (UTC-5) y que el equipo no quede en su
 *  UTC+8 de fábrica. Va en el CUERPO, así que nginx no lo altera (a diferencia del header Date). */
function handshakeBody(sn: string): string {
  return [
    `GET OPTION FROM: ${sn}`,
    'ErrorDelay=30',
    'Delay=30',
    'TransTimes=00:00;23:59',
    'TransInterval=1',
    'TransFlag=TransData AttLog OpLog',
    'Realtime=1',
    'Encrypt=0',
    `TimeZone=${DEVICE_TIMEZONE}`,
  ].join('\n') + '\n';
}

export const biometricsAdmsService = {
  ADMS_SERVER_ADDRESS,

  /** (Equipo) Handshake GET /iclock/cdata. Devuelve las opciones; registra SN visto. */
  async handshake(sn: string): Promise<string> {
    const device = await deviceForSerial(sn);
    if (device) await markSeen(device);
    else { lastUnclaimed = { serial: sn.trim(), at: new Date().toISOString() }; logger.info(`ADMS: handshake de SN ${sn} (sin vincular)`); }
    return handshakeBody(sn);
  },

  /** (Equipo) Subida de datos POST /iclock/cdata. Solo ATTLOG registra asistencia; el resto se ACK. */
  async upload(sn: string, table: string, body: string): Promise<string> {
    const device = await deviceForSerial(sn);
    if (!device) { lastUnclaimed = { serial: sn.trim(), at: new Date().toISOString() }; return 'OK'; }
    await markSeen(device);
    if ((table || '').toUpperCase() !== 'ATTLOG') return 'OK';

    const lines = (body || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const useState = (await getSetting(device.branchId, STATE_KEY(device.id))) === 'on';
    let recorded = 0;
    let authConsumed = 0;
    for (const line of lines) {
      const cols = line.split('\t');
      const pin = (cols[0] ?? '').trim();
      const when = (cols[1] ?? '').trim();
      if (!pin || !when) continue;
      const stateRaw = (cols[2] ?? '').trim();
      // Hora de la asistencia: las marcas llegan EN VIVO (Realtime=1), así que la hora correcta es
      // la del servidor. Si el reloj del equipo está muy desfasado (> MAX_DRIFT), se usa la hora del
      // servidor; si está razonablemente en hora, se respeta la del equipo (marcas offline recientes).
      // La hora cruda del equipo se guarda en `note` (auditoría + dedupe de reintentos de la misma marca).
      const deviceAt = parseDeviceTime(when);
      const serverNow = new Date();
      const driftMs = Math.abs(deviceAt.getTime() - serverNow.getTime());
      const skewed = driftMs > MAX_DEVICE_DRIFT_MS;
      const at = skewed ? serverNow : deviceAt;
      const note = `huellero@${when}`;
      if (skewed) logger.warn(`ADMS: reloj del equipo ${device.id} desfasado ${(driftMs / 3600000).toFixed(1)}h (equipo="${when}"); se usa la hora del servidor.`);
      const enrollment = await biometricsRepository.findEnrollment(device.id, pin);
      if (!enrollment) { logger.warn(`ADMS: PIN ${pin} sin enrolar en device ${device.id}`); continue; }

      // ¿Esta marca responde a una solicitud de AUTENTICACIÓN por huella (login/logout)? Si es así, NO
      // genera asistencia: la huella se usó para autenticar la operación del PMS (flujo de 4 huellas).
      const consumed = fpAuthStore.consumeForMark(enrollment.userId, device.id);
      if (consumed) {
        authConsumed++;
        logger.info(`ADMS: marca de usuario ${enrollment.userId} usada como AUTENTICACIÓN (${consumed.result}/${consumed.op}); sin asistencia.`);
        // El login por huella TAMBIÉN marca el INGRESO del día: si el usuario aún no tiene NINGUNA
        // asistencia hoy (día de Perú), se registra su ingreso con esta misma marca. Logins siguientes
        // del día no duplican (ya hay asistencia hoy). El logout no genera asistencia.
        if (consumed.result === 'auth' && consumed.op === 'LOGIN') {
          const anyToday = await prisma.attendance.findFirst({ where: { branchId: device.branchId, userId: enrollment.userId, at: { gte: peruDayStart(at) } }, select: { id: true } });
          if (!anyToday) {
            await recordAttendance({ branchId: device.branchId, userId: enrollment.userId, type: 'IN', source: 'BIOMETRIC', deviceId: device.id, at, note: `${note} (ingreso por login)` });
            recorded++;
            logger.info(`ADMS: ingreso del día registrado al loguear por huella (user ${enrollment.userId}).`);
          }
        } else if (consumed.result === 'auth' && consumed.op === 'LOGOUT') {
          // El logout por huella TAMBIÉN marca la SALIDA del día: si el usuario está actualmente
          // DENTRO (su última marca de hoy es un ingreso), se registra la salida con esta misma marca.
          // Basado en el logout (no en qué tecla toquen), así se evita marcar una salida equivocada.
          const lastToday = await prisma.attendance.findFirst({ where: { branchId: device.branchId, userId: enrollment.userId, at: { gte: peruDayStart(at) } }, orderBy: { at: 'desc' }, select: { type: true } });
          if (lastToday?.type === 'IN') {
            await recordAttendance({ branchId: device.branchId, userId: enrollment.userId, type: 'OUT', source: 'BIOMETRIC', deviceId: device.id, at, note: `${note} (salida por logout)` });
            recorded++;
            logger.info(`ADMS: salida del día registrada al cerrar sesión por huella (user ${enrollment.userId}).`);
          }
        }
        continue;
      }

      // Dedupe por la marca FÍSICA del equipo (misma hora cruda en reintentos), no por `at` del servidor.
      const dup = await prisma.attendance.findFirst({ where: { branchId: device.branchId, userId: enrollment.userId, deviceId: device.id, note } });
      if (dup) continue;
      // Tipo: si el equipo envía la tecla ENTRADA/SALIDA (col 3) y está habilitado, se respeta; si no, se
      // alterna respecto a la última marca. El estado crudo se registra siempre para poder verificarlo.
      let type: 'IN' | 'OUT';
      if (useState && (stateRaw === '0' || stateRaw === '1')) {
        type = stateRaw === '0' ? 'IN' : 'OUT';
      } else {
        const last = await prisma.attendance.findFirst({ where: { branchId: device.branchId, userId: enrollment.userId }, orderBy: { at: 'desc' } });
        type = last?.type === 'IN' ? 'OUT' : 'IN';
      }
      logger.info(`ADMS: asistencia pin=${pin} estado="${stateRaw}" → ${type}${useState ? ' (por tecla)' : ' (alternado)'}`);
      await recordAttendance({ branchId: device.branchId, userId: enrollment.userId, type, source: 'BIOMETRIC', deviceId: device.id, at, note });
      recorded++;
    }
    logger.info(`ADMS: ${device.id} subió ${lines.length} línea(s) ATTLOG, ${recorded} asistencia(s), ${authConsumed} autenticación(es).`);
    return `OK: ${recorded}`;
  },

  /** (Equipo) Sondeo de comandos GET /iclock/getrequest. No enviamos comandos → "OK". */
  async getrequest(sn: string): Promise<string> {
    const device = await deviceForSerial(sn);
    if (device) await markSeen(device);
    return 'OK';
  },

  // ── Panel (administración) ──
  /** Estado ADMS de un dispositivo: SN vinculado, última señal, dirección a cargar y SN detectado. */
  async status(scope: RequestScope, deviceId: string): Promise<{ serial: string | null; lastSeen: string | null; serverAddress: string; detected: { serial: string; at: string } | null; useState: boolean }> {
    const branchId = requireActiveBranch(scope);
    const device = await biometricsRepository.findDevice(deviceId);
    if (!device || device.branchId !== branchId) throw new NotFoundError('Dispositivo no encontrado');
    const [serial, seen, state] = await Promise.all([
      getSetting(branchId, SERIAL_KEY(deviceId)),
      getSetting(branchId, SEEN_KEY(deviceId)),
      getSetting(branchId, STATE_KEY(deviceId)),
    ]);
    return { serial, lastSeen: seen, serverAddress: ADMS_SERVER_ADDRESS, detected: lastUnclaimed, useState: state === 'on' };
  },

  /** Activa/desactiva la lectura de la tecla ENTRADA/SALIDA (col 3 del ATTLOG) para ese equipo. */
  async setStateMode(scope: RequestScope, deviceId: string, on: boolean): Promise<{ useState: boolean }> {
    const branchId = requireActiveBranch(scope);
    const device = await biometricsRepository.findDevice(deviceId);
    if (!device || device.branchId !== branchId) throw new NotFoundError('Dispositivo no encontrado');
    await setSetting(branchId, STATE_KEY(deviceId), on ? 'on' : 'off');
    return { useState: on };
  },

  /** Vincula un número de serie a un dispositivo (el admin lo reclama). */
  async bindSerial(scope: RequestScope, deviceId: string, serial: string): Promise<{ serial: string }> {
    const branchId = requireActiveBranch(scope);
    const device = await biometricsRepository.findDevice(deviceId);
    if (!device || device.branchId !== branchId) throw new NotFoundError('Dispositivo no encontrado');
    const clean = serial.trim();
    await setSetting(branchId, SERIAL_KEY(deviceId), clean);
    if (lastUnclaimed && lastUnclaimed.serial === clean) lastUnclaimed = null;
    return { serial: clean };
  },
};
