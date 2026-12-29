/**
 * FASE 2 · Bloque C — reglas ÚNICAS de qué operaciones admite una reserva según su estado y los
 * permisos del usuario. Las usan el detalle, el panel lateral del calendario y la lista, para que
 * los tres muestren solo acciones compatibles (el servidor valida igual).
 *
 *  - CANCELADA / FINALIZADA / VENCIDA / NO_SHOW → solo lectura (documentos e historial).
 *  - Con alguna habitación EN_ESTADIA (o reserva EN_ESTADIA) → sin Cancelar / No show / Reprogramar /
 *    Modificar / Registrar pago; solo «Confirmar llegada» de las habitaciones que aún no ingresaron.
 *  - No show: manual y definitivo, solo después de la hora de entrada y si está CONFIRMADA o recibió
 *    dinero (misma regla que el modal de gestión).
 *  - Tentativa vencida: tentativa sin dinero.
 */
import type { Reserva, UnidadEstado } from './reservas.model';

export type ReservaAccionKey = 'checkin' | 'pago' | 'modificar' | 'reprogramar' | 'cancelar' | 'noshow' | 'tentativaVencida' | 'confirmar';
export type ReservaAcciones = Record<ReservaAccionKey, boolean>;

const EPS = 0.009;
const OPEN_UNIT: UnidadEstado[] = ['RESERVADA', 'ASIGNADA'];

export const UNIDAD_ESTADO_LABEL: Record<string, string> = {
  RESERVADA: 'Reservada',
  ASIGNADA: 'Asignada',
  EN_ESTADIA: 'En estadía',
  FINALIZADA: 'Finalizada',
  CANCELADA: 'Cancelada',
};

export const COCHERA_ESTADO_LABEL: Record<string, string> = {
  SOLICITADA: 'Solicitada',
  CONFIRMADA: 'Confirmada',
};

/** Estado de la habitación en el mapa (RoomStatus) en español. */
export const ROOM_STATUS_LABEL: Record<string, string> = {
  FREE: 'Libre',
  OCCUPIED: 'Ocupada',
  CLEANING: 'En limpieza',
  LIMPIEZA_SOLICITADA: 'En limpieza (solicitada)',
  LIMPIEZA_EN_CURSO: 'En limpieza (en curso)',
  REQUIERE_REPASO: 'Requiere repaso',
  MAINTENANCE: 'Mantenimiento',
  RESERVADA: 'Reservada',
};

/** Estado de llegada (avisos.llegada.estado) en español. */
export const LLEGADA_LABEL: Record<string, string> = {
  PROXIMA: 'Llegada próxima',
  EN_TOLERANCIA: 'Retrasada · en tolerancia',
  TOLERANCIA_AGOTADA: 'Llegada retrasada',
};

export function unidadesAbiertas(r: Reserva): Reserva['habitaciones'] {
  return r.habitaciones.filter((h) => OPEN_UNIT.includes(h.estadoUnidad));
}

export function enEstadia(r: Reserva): boolean {
  return r.estadoReserva === 'EN_ESTADIA' || r.habitaciones.some((h) => h.estadoUnidad === 'EN_ESTADIA');
}

export function soloLectura(r: Reserva): boolean {
  return r.estadoReserva === 'CANCELADA' || r.estadoReserva === 'FINALIZADA' || r.estadoReserva === 'VENCIDA' || r.estadoReserva === 'NO_SHOW';
}

/** Operaciones compatibles con el estado de la reserva y los permisos (`edit` = operations:edit). */
export function accionesReserva(r: Reserva | null | undefined, perms: { edit: boolean }, now: number = Date.now()): ReservaAcciones {
  const none: ReservaAcciones = { checkin: false, pago: false, modificar: false, reprogramar: false, cancelar: false, noshow: false, tentativaVencida: false, confirmar: false };
  if (!r || !perms.edit || soloLectura(r)) return none;
  const activa = r.estadoReserva === 'TENTATIVA' || r.estadoReserva === 'CONFIRMADA';
  const ingreso = enEstadia(r);
  const demo = r.origin === 'DEMO';
  const conDinero = (r.pagado ?? 0) > EPS;
  const abiertas = unidadesAbiertas(r).length > 0;
  const ordinaria = activa && !ingreso;
  const saldoPend = r.total == null || r.total <= 0 ? true : (r.total - (r.pagado ?? 0) - (r.porVerificar ?? 0)) > EPS;
  const paso = now >= new Date(r.entradaAt).getTime();
  return {
    checkin: (activa || r.estadoReserva === 'EN_ESTADIA') && abiertas && !demo,
    pago: ordinaria && saldoPend,
    modificar: ordinaria && !r.habitaciones.some((h) => h.estadoUnidad === 'CANCELADA'),
    reprogramar: ordinaria && !demo,
    cancelar: ordinaria,
    noshow: ordinaria && paso && (r.estadoReserva === 'CONFIRMADA' || conDinero),
    tentativaVencida: ordinaria && !demo && r.estadoReserva === 'TENTATIVA' && !conDinero,
    confirmar: ordinaria && r.estadoReserva === 'TENTATIVA' && (demo || r.estadoPago === 'PARCIAL' || r.estadoPago === 'PAGADO'),
  };
}

/** Duración legible: «3 h 30 min» (por horas) o «2 noches» (pernocte). */
export function duracionLegible(r: Pick<Reserva, 'modalidad' | 'entradaAt' | 'salidaAt' | 'habitaciones'>): string {
  const mins = Math.max(0, Math.round((new Date(r.salidaAt).getTime() - new Date(r.entradaAt).getTime()) / 60000));
  if (r.modalidad === 'PERNOCTE') {
    const n = r.habitaciones.find((h) => h.noches != null)?.noches ?? Math.max(1, Math.round(mins / 1440));
    return `${n} ${n === 1 ? 'noche' : 'noches'}`;
  }
  const h = Math.floor(mins / 60), m = mins % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
}
