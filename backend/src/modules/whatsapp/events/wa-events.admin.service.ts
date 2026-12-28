import { z } from 'zod';
import type { RequestScope } from '../../../shared/context';
import { ValidationError } from '../../../shared/errors';
import { requireActiveBranch } from '../../../shared/scope';
import { recordActivity } from '../../activity-log/activity.emitter';
import { waMessagingService } from '../wa-messaging.service';
import { waEventsConfig, type EventsConfigDto } from './wa-events.config';
import { waEvents } from './wa-events.service';
import { EVENT_CATALOG, WELCOME_OPTIONS, eventDef, renderEventTemplate, stripLoyaltyLines, unknownVariables, type EventKey } from './wa-events.catalog';

export const previewSchema = z.object({
  key: z.string().min(1),
  template: z.string().max(4000),
  options: z.record(z.boolean()).optional(),
});
export const eventTestSchema = previewSchema.extend({
  countryCode: z.string().trim().regex(/^\+?\d{1,4}$/).default('51'),
  number: z.string().trim().min(6).max(20),
});

/** Pantallas de Configuración de Mensajes / Notificaciones Internas. */
export const waEventsAdminService = {
  async get(scope: RequestScope) {
    const config = await waEventsConfig.get(requireActiveBranch(scope));
    return {
      config,
      catalog: EVENT_CATALOG.map((e) => ({
        key: e.key,
        audience: e.audience,
        title: e.title,
        description: e.description,
        variables: e.variables,
        defaultTemplate: e.template,
        minutesBefore: e.minutesBefore ?? null,
        category: e.category ?? 'STAY',
        comingSoon: !!e.comingSoon,
      })),
      welcomeOptions: Object.entries(WELCOME_OPTIONS).map(([key, v]) => ({ key, label: v.label, default: v.default })),
    };
  },

  async update(scope: RequestScope, dto: EventsConfigDto) {
    const branchId = requireActiveBranch(scope);
    const { errors } = await waEventsConfig.update(branchId, dto);
    if (errors.length) throw new ValidationError(errors.join(' '));
    void recordActivity(scope, { activity: 'WA_EVENTS_CONFIG', area: 'WHATSAPP', detail: 'Actualizó la configuración de mensajes automáticos / notificaciones de WhatsApp.' });
    return this.get(scope);
  },

  preview(dto: z.infer<typeof previewSchema>) {
    const def = eventDef(dto.key);
    if (!def) throw new ValidationError('Evento desconocido.');
    return { text: waEvents.preview(def.key, dto.template, dto.options ?? {}), unknown: unknownVariables(def, dto.template) };
  },

  /** Envía la plantilla (con datos de ejemplo) a un número, para probarla. */
  async test(scope: RequestScope, dto: z.infer<typeof eventTestSchema>) {
    const branchId = requireActiveBranch(scope);
    const def = eventDef(dto.key);
    if (!def) throw new ValidationError('Evento desconocido.');
    if (def.comingSoon) throw new ValidationError('Los eventos de Fidelización aún no están conectados: no se envían pruebas.');
    const bad = unknownVariables(def, dto.template);
    if (bad.length) throw new ValidationError(`Variables no válidas para este evento: ${bad.map((b) => `{${b}}`).join(', ')}.`);
    const cfg = await waEventsConfig.get(branchId);
    const instanceId = def.audience === 'INTERNAL' ? (cfg.internal[def.key]?.instanceId ?? cfg.defaultInstanceId) : cfg.defaultInstanceId;
    // La prueba refleja lo que se enviaría hoy: sin las líneas de fidelización (aún no conectada).
    const template = stripLoyaltyLines(dto.template);
    const body = `🧪 *PRUEBA* (datos de ejemplo)\n\n${waEvents.preview(def.key as EventKey, template, dto.options ?? {}) || renderEventTemplate(template, def.sample)}`;
    const msg = await waMessagingService.enqueue(
      {
        branchId,
        to: dto.number,
        countryCode: dto.countryCode.replace('+', ''),
        body,
        origin: 'TEST',
        eventKey: `TEST:${def.key}`,
        instanceId,
        userId: scope.userId,
      },
      { waitForDispatch: true },
    );
    void recordActivity(scope, { activity: 'WA_TEST_MESSAGE', area: 'WHATSAPP', detail: `Envió una prueba del evento «${def.title}» (${msg.status}).`, entityId: msg.id });
    return { id: msg.id, status: msg.status, simulated: msg.simulated, error: msg.lastError, to: msg.toPhone };
  },
};
