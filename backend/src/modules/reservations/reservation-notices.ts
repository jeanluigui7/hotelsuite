import type { ReservasConfigDto } from '../reservations-config/reservations-config.service';

/**
 * R3 · Reglas puras de llegada y avisos al cliente (sin acceso a datos).
 *
 * - Tolerancia: la acordada en la reserva o, si no hay, la de Políticas › Tolerancia.
 * - Estado de llegada (tarjeta de la habitación): PROXIMA antes de la entrada; EN_TOLERANCIA mientras
 *   el retraso no supera la tolerancia; TOLERANCIA_AGOTADA después (recepción decide: No show o esperar).
 * - Avisos: RECORDATORIO y PAGO_PENDIENTE en una ventana antes de la entrada (solo si la reserva ya
 *   existía al abrirse la ventana); RETRASO pasado el tiempo configurado sin que el cliente ingrese.
 *   Cada aviso se identifica por (reserva, tipo, entrada vigente): reprogramar genera avisos nuevos.
 */
export type NoticeKind = 'RECORDATORIO' | 'PAGO_PENDIENTE' | 'RETRASO';
export const NOTICE_KINDS: NoticeKind[] = ['RECORDATORIO', 'PAGO_PENDIENTE', 'RETRASO'];
export const NOTICE_LABEL: Record<NoticeKind, string> = {
  RECORDATORIO: 'Recordatorio de llegada',
  PAGO_PENDIENTE: 'Pago pendiente',
  RETRASO: 'Aviso de retraso',
};

const H = 3_600_000;
const MIN = 60_000;
/** Pasadas estas horas desde la entrada ya no se avisa retraso ni se muestra en la tarjeta. */
export const LATE_CUTOFF_H = 12;
/** Horizonte de «reserva próxima» en la tarjeta de la habitación. */
export const UPCOMING_H = 12;

export interface NoticeSubject {
  status: string;
  paymentStatus: string;
  expectedCheckInAt: Date;
  createdAt: Date;
  toleranceMin: number | null;
  openUnits: number;
  inStayUnits: number;
}

export function toleranceOf(r: { toleranceMin: number | null }, cfg: ReservasConfigDto): { min: number; origen: 'RESERVA' | 'POLITICAS' } {
  return r.toleranceMin != null ? { min: r.toleranceMin, origen: 'RESERVA' } : { min: cfg.tolerancia.porDefectoMin, origen: 'POLITICAS' };
}

export const dueKeyOf = (entrada: Date): string => entrada.toISOString();

const isActive = (r: NoticeSubject): boolean => (r.status === 'PENDING' || r.status === 'CONFIRMED') && r.openUnits > 0;

/** Avisos que corresponden AHORA (el llamador descarta los ya registrados). */
export function dueKinds(r: NoticeSubject, cfg: ReservasConfigDto, now: Date = new Date()): NoticeKind[] {
  if (!isActive(r)) return [];
  const n = cfg.notificaciones;
  const t = now.getTime();
  const entrada = r.expectedCheckInAt.getTime();
  const out: NoticeKind[] = [];
  const inWindow = (hours: number): boolean => {
    const start = entrada - hours * H;
    return t >= start && t < entrada && r.createdAt.getTime() <= start;
  };
  if (n.recordatorio && inWindow(n.recordatorioHorasAntes)) out.push('RECORDATORIO');
  if (n.pagoPendiente && (r.paymentStatus === 'SIN_PAGO' || r.paymentStatus === 'ABONO_INSUFICIENTE') && inWindow(n.pagoPendienteHorasAntes)) out.push('PAGO_PENDIENTE');
  if (n.retraso && r.inStayUnits === 0 && t >= entrada + n.retrasoAvisoMin * MIN && t < entrada + LATE_CUTOFF_H * H) out.push('RETRASO');
  return out;
}

export type ArrivalState = 'PROXIMA' | 'EN_TOLERANCIA' | 'TOLERANCIA_AGOTADA';

/** Estado de llegada para la tarjeta de la habitación; null si está fuera del horizonte. */
export function arrivalState(entrada: Date, toleranceMin: number, now: Date = new Date(), upcomingH: number = UPCOMING_H): { estado: ArrivalState; minutosRetraso: number; limiteAt: string } | null {
  const t = now.getTime();
  const e = entrada.getTime();
  const limite = new Date(e + toleranceMin * MIN);
  if (t < e) return t >= e - upcomingH * H ? { estado: 'PROXIMA', minutosRetraso: 0, limiteAt: limite.toISOString() } : null;
  if (t >= e + LATE_CUTOFF_H * H) return null;
  const late = Math.floor((t - e) / MIN);
  return { estado: toleranceMin > 0 && late <= toleranceMin ? 'EN_TOLERANCIA' : 'TOLERANCIA_AGOTADA', minutosRetraso: late, limiteAt: limite.toISOString() };
}
