/**
 * Configuración de eventos de WhatsApp por sucursal (Setting `whatsapp.events`, un JSON).
 *
 * La primera lectura MIGRA lo existente sin perderlo:
 * - `whatsapp.config` (Configuración de Mensajes antigua): autoSend y los números/estado de las
 *   notificaciones (recepción → Nuevo alquiler, productos, bajas, mantenimiento).
 * - `notify.adminPhone` (aviso de solicitudes ya en uso) → destinatario de «Solicitud de productos».
 * La plantilla de bienvenida antigua NO se migra (decía «Has sido aceptado… reserva confirmada»,
 * incorrecto para un alquiler): se usa la nueva predeterminada.
 */
import { z } from 'zod';
import { normalizePhone } from '../wa-phone';
import { whatsappRepository } from '../whatsapp.repository';
import { ADMIN_PHONE_KEY } from '../../../shared/notify';
import {
  EVENT_CATALOG,
  WELCOME_OPTIONS,
  eventDef,
  unknownVariables,
  type EventKey,
  type WelcomeOption,
} from './wa-events.catalog';

export const EVENTS_KEY = 'whatsapp.events';
const LEGACY_KEY = 'whatsapp.config';

export interface Recipient {
  phone: string; // E.164 sin '+'
  label: string;
}

export interface GuestEventConfig {
  enabled: boolean;
  title: string;
  template: string;
  options: Partial<Record<WelcomeOption, boolean>>;
  minutesBefore?: number;
}

export interface InternalEventConfig {
  enabled: boolean;
  title: string;
  template: string;
  instanceId: string | null;
  recipients: Recipient[];
}

export interface EventsConfig {
  version: 1;
  autoSend: boolean;
  aiAgent: boolean;
  defaultInstanceId: string | null;
  guest: Record<string, GuestEventConfig>;
  internal: Record<string, InternalEventConfig>;
}

// ── Validación del PUT ──
const recipientSchema = z.object({ phone: z.string().trim().min(6).max(20), label: z.string().trim().max(60).default('') });
const guestSchema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(120),
  template: z.string().max(4000),
  options: z.record(z.boolean()).optional(),
  minutesBefore: z.coerce.number().int().min(5).max(240).optional(),
});
const internalSchema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(120),
  template: z.string().max(4000),
  instanceId: z.string().uuid().nullable().optional(),
  recipients: z.array(recipientSchema).max(15).default([]),
});
export const eventsConfigSchema = z.object({
  autoSend: z.boolean().optional(),
  defaultInstanceId: z.string().uuid().nullable().optional(),
  guest: z.record(guestSchema).optional(),
  internal: z.record(internalSchema).optional(),
});
export type EventsConfigDto = z.infer<typeof eventsConfigSchema>;

function defaultOptions(): Partial<Record<WelcomeOption, boolean>> {
  return Object.fromEntries(Object.entries(WELCOME_OPTIONS).map(([k, v]) => [k, v.default]));
}

/** Configuración predeterminada: TODOS los eventos apagados. */
export function defaultEventsConfig(): EventsConfig {
  const guest: Record<string, GuestEventConfig> = {};
  const internal: Record<string, InternalEventConfig> = {};
  for (const e of EVENT_CATALOG) {
    if (e.audience === 'GUEST') {
      guest[e.key] = {
        enabled: false,
        title: e.title,
        template: e.template,
        options: e.key === 'CHECKIN_WELCOME' ? defaultOptions() : {},
        ...(e.minutesBefore ? { minutesBefore: e.minutesBefore } : {}),
      };
    } else {
      internal[e.key] = { enabled: false, title: e.title, template: e.template, instanceId: null, recipients: [] };
    }
  }
  return { version: 1, autoSend: true, aiAgent: false, defaultInstanceId: null, guest, internal };
}

/** Completa una configuración guardada con los eventos/campos nuevos del catálogo. */
function mergeWithDefaults(saved: Partial<EventsConfig>): EventsConfig {
  const base = defaultEventsConfig();
  const guest = { ...base.guest };
  for (const [k, v] of Object.entries(saved.guest ?? {})) {
    if (guest[k]) guest[k] = { ...guest[k], ...v, options: { ...guest[k].options, ...(v.options ?? {}) } };
  }
  const internal = { ...base.internal };
  for (const [k, v] of Object.entries(saved.internal ?? {})) {
    if (internal[k]) internal[k] = { ...internal[k], ...v, recipients: v.recipients ?? [] };
  }
  return {
    version: 1,
    autoSend: saved.autoSend ?? base.autoSend,
    aiAgent: false,
    defaultInstanceId: saved.defaultInstanceId ?? null,
    guest,
    internal,
  };
}

function toRecipients(numbers: unknown, label: string): Recipient[] {
  if (!Array.isArray(numbers)) return [];
  const out: Recipient[] = [];
  for (const n of numbers) {
    const phone = typeof n === 'string' ? normalizePhone(n) : null;
    if (phone && !out.some((r) => r.phone === phone)) out.push({ phone, label });
  }
  return out;
}

/** Construye la configuración inicial a partir de lo guardado en el esquema anterior. */
async function migrateLegacy(branchId: string): Promise<EventsConfig> {
  const cfg = defaultEventsConfig();
  const legacy = await whatsappRepository.getSetting(branchId, LEGACY_KEY);
  if (legacy?.value) {
    try {
      const old = JSON.parse(legacy.value) as {
        autoSend?: boolean;
        notifications?: Record<string, { enabled?: boolean; numbers?: string[] }>;
      };
      if (typeof old.autoSend === 'boolean') cfg.autoSend = old.autoSend;
      const map: Record<string, InternalEventKey[]> = {
        reception: ['NEW_RENTAL'],
        productRequest: ['PRODUCT_REQUEST'],
        productWriteoff: ['PRODUCT_WRITEOFF'],
        maintenance: ['FAULT_REPORTED', 'ROOM_MAINTENANCE'],
      };
      for (const [oldKey, keys] of Object.entries(map)) {
        const n = old.notifications?.[oldKey];
        if (!n) continue;
        for (const k of keys) {
          cfg.internal[k].recipients = toRecipients(n.numbers, 'Configurado anteriormente');
          cfg.internal[k].enabled = !!n.enabled && cfg.internal[k].recipients.length > 0;
        }
      }
    } catch {
      /* JSON antiguo inválido: se ignora */
    }
  }
  // El aviso de solicitudes que YA funcionaba (notify.adminPhone) sigue activo.
  const admin = await whatsappRepository.getSetting(branchId, ADMIN_PHONE_KEY);
  const adminPhone = admin?.value ? normalizePhone(admin.value) : null;
  if (adminPhone) {
    const pr = cfg.internal.PRODUCT_REQUEST;
    if (!pr.recipients.some((r) => r.phone === adminPhone)) pr.recipients.push({ phone: adminPhone, label: 'Administrador' });
    pr.enabled = true;
  }
  return cfg;
}

type InternalEventKey = Extract<EventKey, 'NEW_RENTAL' | 'PRODUCT_REQUEST' | 'PRODUCT_WRITEOFF' | 'FAULT_REPORTED' | 'ROOM_MAINTENANCE'>;

export const waEventsConfig = {
  async get(branchId: string): Promise<EventsConfig> {
    const s = await whatsappRepository.getSetting(branchId, EVENTS_KEY);
    if (s?.value) {
      try {
        return mergeWithDefaults(JSON.parse(s.value) as Partial<EventsConfig>);
      } catch {
        /* cae a la migración */
      }
    }
    const migrated = await migrateLegacy(branchId);
    await whatsappRepository.upsertSetting(branchId, EVENTS_KEY, JSON.stringify(migrated));
    return migrated;
  },

  /** Guarda cambios. Devuelve la lista de errores de validación (vacía si todo es correcto). */
  async update(branchId: string, dto: EventsConfigDto): Promise<{ config: EventsConfig; errors: string[] }> {
    const current = await this.get(branchId);
    const errors: string[] = [];
    if (dto.autoSend !== undefined) current.autoSend = dto.autoSend;
    if (dto.defaultInstanceId !== undefined) current.defaultInstanceId = dto.defaultInstanceId;

    for (const [key, v] of Object.entries(dto.guest ?? {})) {
      const def = eventDef(key);
      if (!def || def.audience !== 'GUEST' || !current.guest[key]) continue;
      const bad = unknownVariables(def, v.template);
      if (bad.length) errors.push(`«${v.title}»: variables no válidas para este evento: ${bad.map((b) => `{${b}}`).join(', ')}.`);
      if (!v.template.trim()) errors.push(`«${v.title}»: la plantilla está vacía.`);
      current.guest[key] = {
        enabled: v.enabled,
        title: v.title,
        template: v.template,
        options: { ...current.guest[key].options, ...(v.options ?? {}) },
        ...(def.minutesBefore ? { minutesBefore: v.minutesBefore ?? current.guest[key].minutesBefore ?? def.minutesBefore } : {}),
      };
    }

    for (const [key, v] of Object.entries(dto.internal ?? {})) {
      const def = eventDef(key);
      if (!def || def.audience !== 'INTERNAL' || !current.internal[key]) continue;
      const bad = unknownVariables(def, v.template);
      if (bad.length) errors.push(`«${v.title}»: variables no válidas para este evento: ${bad.map((b) => `{${b}}`).join(', ')}.`);
      if (!v.template.trim()) errors.push(`«${v.title}»: la plantilla está vacía.`);
      const recipients: Recipient[] = [];
      for (const r of v.recipients) {
        const phone = normalizePhone(r.phone);
        if (!phone) errors.push(`«${v.title}»: el número ${r.phone} no es válido.`);
        else if (!recipients.some((x) => x.phone === phone)) recipients.push({ phone, label: r.label });
      }
      if (v.enabled && !recipients.length) errors.push(`«${v.title}»: agrega al menos un número destinatario para activarlo.`);
      current.internal[key] = { enabled: v.enabled, title: v.title, template: v.template, instanceId: v.instanceId ?? null, recipients };
    }

    if (errors.length) return { config: current, errors };
    await whatsappRepository.upsertSetting(branchId, EVENTS_KEY, JSON.stringify(current));
    return { config: current, errors };
  },
};
