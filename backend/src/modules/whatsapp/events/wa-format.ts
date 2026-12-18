/**
 * Formato de fechas/importes para mensajes de WhatsApp. Siempre en la zona horaria del hospedaje
 * (America/Lima) de forma EXPLÍCITA, sin depender del TZ del proceso.
 */
const TZ = 'America/Lima';
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

interface Parts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  weekday: number; // 0 = domingo
}

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
  weekday: 'short',
});
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function parts(d: Date): Parts {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: WD[p.weekday] ?? 0,
  };
}

/** "7:30 p. m." · "12:00 p. m. (mediodía)" · "12:00 a. m. (medianoche)". */
export function timeText(d: Date, withNoonHint = true): string {
  const { hour, minute } = parts(d);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const base = `${h12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'a. m.' : 'p. m.'}`;
  if (withNoonHint && minute === 0 && hour === 12) return `${base} (mediodía)`;
  if (withNoonHint && minute === 0 && hour === 0) return `${base} (medianoche)`;
  return base;
}

/** "17/12/2026 10:15 p. m." */
export function dateTimeText(d: Date): string {
  const p = parts(d);
  return `${String(p.day).padStart(2, '0')}/${String(p.month).padStart(2, '0')}/${p.year} ${timeText(d, false)}`;
}

/** Día calendario (en Lima) como número comparable. */
function dayIndex(d: Date): number {
  const p = parts(d);
  return Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
}

/**
 * Hora de salida legible y sin ambigüedad:
 * "Hoy, 17 de diciembre, a las 7:30 p. m." · "Mañana, 18 de diciembre, a las 12:00 p. m. (mediodía)"
 * · "El sábado 20 de diciembre, a las 12:00 p. m. (mediodía)".
 */
export function readableDateTime(d: Date, now = new Date()): string {
  const p = parts(d);
  const diff = dayIndex(d) - dayIndex(now);
  const date = `${p.day} de ${MONTHS[p.month - 1]}`;
  const at = `a las ${timeText(d)}`;
  if (diff === 0) return `Hoy, ${date}, ${at}`;
  if (diff === 1) return `Mañana, ${date}, ${at}`;
  return `El ${WEEKDAYS[p.weekday]} ${date}, ${at}`;
}

/** 120 → "120.00" */
export function money(v: unknown): string {
  const n = Number(v ?? 0);
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}

/** Duración legible: "3 horas", "1 h 30 min", "1 noche", "2 noches". */
export function durationText(minutes: number, overnight = false): string {
  if (overnight || minutes >= 1440) {
    const nights = Math.max(1, Math.round(minutes / 1440));
    return `${nights} ${nights === 1 ? 'noche' : 'noches'}`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  if (!m) return `${h} ${h === 1 ? 'hora' : 'horas'}`;
  return `${h} h ${m} min`;
}
