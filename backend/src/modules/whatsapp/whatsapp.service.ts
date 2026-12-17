import type { WhatsAppInstance } from '@prisma/client';
import type { RequestScope } from '../../shared/context';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { requireActiveBranch } from '../../shared/scope';
import { renderTemplate } from '../../shared/whatsapp';
import { ADMIN_PHONE_KEY } from '../../shared/notify';
import { recordActivity } from '../activity-log/activity.emitter';
import { whatsappRepository } from './whatsapp.repository';
import { waRepository } from './wa.repository';
import { waMessagingService } from './wa-messaging.service';
import { normalizePhone } from './wa-phone';
import { availableProviders, isProviderAvailable, mockProvider, providerFor, type StateResult } from './providers';
import type {
  CreateInstanceDto,
  CreateTemplateDto,
  SendDto,
  TestMessageDto,
  UpdateInstanceDto,
  UpdateTemplateDto,
} from './whatsapp.schema';

/** Vista pública de una instancia: nunca expone `config` (legado) ni secretos. */
function toView(i: WhatsAppInstance) {
  return {
    id: i.id,
    name: i.name,
    provider: i.provider,
    description: i.description,
    phoneNumber: i.phoneNumber,
    status: i.status,
    active: i.active,
    connectionMode: i.connectionMode,
    externalName: i.externalName,
    serverUrl: i.serverUrl,
    credentialRef: i.credentialRef,
    simulated: i.provider === 'mock',
    lastConnectedAt: i.lastConnectedAt,
    lastStateAt: i.lastStateAt,
    lastError: i.lastError,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  };
}
export type InstanceView = ReturnType<typeof toView>;

export const whatsappService = {
  // ── Instances ──
  providers() {
    return availableProviders();
  },

  async listInstances(scope: RequestScope) {
    const rows = await whatsappRepository.listInstances(requireActiveBranch(scope));
    return rows.map(toView);
  },

  async findOwned(scope: RequestScope, id: string): Promise<WhatsAppInstance> {
    const i = await whatsappRepository.findInstance(id);
    if (!i || i.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Instancia no encontrada');
    return i;
  },

  async getInstance(scope: RequestScope, id: string) {
    return toView(await this.findOwned(scope, id));
  },

  async createInstance(scope: RequestScope, dto: CreateInstanceDto) {
    if (!isProviderAvailable(dto.provider)) throw new ValidationError(`El proveedor «${dto.provider}» todavía no está disponible.`);
    const isMock = dto.provider === 'mock';
    let phone: string | null = null;
    if (dto.phoneNumber) {
      phone = normalizePhone(dto.phoneNumber);
      if (!phone) throw new ValidationError('El número de WhatsApp no es válido.');
    }
    // Guardar NO conecta: la instancia nace DESCONECTADA hasta vincularla.
    const created = await whatsappRepository.createInstance({
      branchId: requireActiveBranch(scope),
      name: dto.name,
      provider: dto.provider,
      description: dto.description || null,
      phoneNumber: phone,
      active: dto.active,
      status: 'DISCONNECTED',
      connectionMode: isMock ? 'SIMULATED' : (dto.connectionMode ?? 'QR'),
      serverUrl: isMock ? null : dto.serverUrl || null,
      externalName: isMock ? null : dto.externalName || null,
      credentialRef: isMock ? null : dto.credentialRef || null,
    });
    void recordActivity(scope, { activity: 'WA_INSTANCE_CREATE', area: 'WHATSAPP', detail: `Creó la instancia de WhatsApp «${created.name}» (${dto.provider}).`, entityId: created.id });
    return toView(created);
  },

  async updateInstance(scope: RequestScope, id: string, dto: UpdateInstanceDto) {
    const current = await this.findOwned(scope, id);
    if (dto.provider && dto.provider !== current.provider) {
      if (current.status !== 'DISCONNECTED') throw new ValidationError('Desconecta la instancia antes de cambiar de proveedor.');
      if (!isProviderAvailable(dto.provider)) throw new ValidationError(`El proveedor «${dto.provider}» todavía no está disponible.`);
    }
    let phone: string | null | undefined;
    if (dto.phoneNumber !== undefined) {
      // El número vinculado de un proveedor real lo confirma el proveedor; solo Mock admite editarlo.
      if (current.provider !== 'mock' && current.status === 'CONNECTED') throw new ValidationError('El número lo confirma el proveedor al vincular.');
      phone = dto.phoneNumber ? normalizePhone(dto.phoneNumber) : null;
      if (dto.phoneNumber && !phone) throw new ValidationError('El número de WhatsApp no es válido.');
    }
    const updated = await whatsappRepository.updateInstance(id, {
      name: dto.name,
      provider: dto.provider,
      description: dto.description === undefined ? undefined : dto.description || null,
      phoneNumber: phone,
      serverUrl: dto.serverUrl === undefined ? undefined : dto.serverUrl || null,
      externalName: dto.externalName === undefined ? undefined : dto.externalName || null,
      credentialRef: dto.credentialRef === undefined ? undefined : dto.credentialRef || null,
      connectionMode: dto.connectionMode,
    });
    return toView(updated);
  },

  /** Aplica el estado informado por el proveedor (única fuente de verdad del estado). */
  async applyState(instance: WhatsAppInstance, st: StateResult, extra: { connectedNow?: boolean; error?: string | null } = {}) {
    const updated = await whatsappRepository.updateInstance(instance.id, {
      status: st.state,
      phoneNumber: st.phoneNumber ?? instance.phoneNumber,
      lastStateAt: new Date(),
      lastError: extra.error === undefined ? (st.state === 'ERROR' ? instance.lastError : null) : extra.error,
      ...(extra.connectedNow ? { lastConnectedAt: new Date() } : {}),
    });
    return toView(updated);
  },

  /** Inicia la vinculación. Devuelve QR real (si el proveedor lo da) o la indicación de simulación. */
  async linkInstance(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    if (!inst.active) throw new ValidationError('La instancia está desactivada. Actívala para vincularla.');
    if (inst.status === 'CONNECTED') throw new ValidationError('La instancia ya está conectada.');
    const r = await providerFor(inst.provider).link(inst);
    const view = await this.applyState(inst, { state: r.state, phoneNumber: inst.phoneNumber, simulated: r.simulated });
    return { instance: view, qr: r.qr, qrExpiresInSec: r.qrExpiresInSec, simulated: r.simulated };
  },

  /** Mock: confirma la vinculación simulada. Rechazado para proveedores reales. */
  async simulateLink(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    if (inst.provider !== 'mock') throw new ValidationError('La vinculación simulada solo existe en el proveedor Mock.');
    if (inst.status !== 'PENDING_LINK') throw new ValidationError('Primero inicia la vinculación.');
    const view = await this.applyState(inst, mockProvider.confirmSimulatedLink(inst), { connectedNow: true });
    void recordActivity(scope, { activity: 'WA_INSTANCE_LINK', area: 'WHATSAPP', detail: `Vinculó (simulación) la instancia «${inst.name}».`, entityId: inst.id });
    return view;
  },

  async refreshInstance(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    try {
      return await this.applyState(inst, await providerFor(inst.provider).getState(inst));
    } catch (err) {
      return this.applyState(inst, { state: 'ERROR', phoneNumber: inst.phoneNumber, simulated: false }, { error: err instanceof Error ? err.message : 'Error al consultar el estado.' });
    }
  },

  async reconnectInstance(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    if (!inst.active) throw new ValidationError('La instancia está desactivada.');
    const st = await providerFor(inst.provider).reconnect(inst);
    void recordActivity(scope, { activity: 'WA_INSTANCE_RECONNECT', area: 'WHATSAPP', detail: `Reconectó la instancia «${inst.name}».`, entityId: inst.id });
    return this.applyState(inst, st, { connectedNow: st.state === 'CONNECTED' });
  },

  async disconnectInstance(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    await providerFor(inst.provider).disconnect(inst);
    void recordActivity(scope, { activity: 'WA_INSTANCE_DISCONNECT', area: 'WHATSAPP', detail: `Desconectó la instancia «${inst.name}».`, entityId: inst.id });
    return this.applyState(inst, { state: 'DISCONNECTED', phoneNumber: inst.phoneNumber, simulated: inst.provider === 'mock' });
  },

  async setActive(scope: RequestScope, id: string, active: boolean) {
    const inst = await this.findOwned(scope, id);
    if (!active && inst.status !== 'DISCONNECTED') {
      await providerFor(inst.provider).disconnect(inst).catch(() => undefined);
    }
    const updated = await whatsappRepository.updateInstance(id, {
      active,
      ...(active ? {} : { status: 'DISCONNECTED', lastStateAt: new Date() }),
    });
    void recordActivity(scope, { activity: active ? 'WA_INSTANCE_ENABLE' : 'WA_INSTANCE_DISABLE', area: 'WHATSAPP', detail: `${active ? 'Activó' : 'Desactivó'} la instancia «${inst.name}».`, entityId: inst.id });
    return toView(updated);
  },

  async removeInstance(scope: RequestScope, id: string) {
    const inst = await this.findOwned(scope, id);
    await providerFor(inst.provider).disconnect(inst).catch(() => undefined);
    await whatsappRepository.deleteInstance(id); // el historial conserva instanceId (sin FK)
    void recordActivity(scope, { activity: 'WA_INSTANCE_DELETE', area: 'WHATSAPP', detail: `Eliminó la instancia «${inst.name}».`, entityId: inst.id });
  },

  /** Mensaje de prueba por una instancia concreta: espera el resultado real o simulado. */
  async sendTest(scope: RequestScope, id: string, dto: TestMessageDto) {
    const inst = await this.findOwned(scope, id);
    const msg = await waMessagingService.enqueue(
      {
        branchId: inst.branchId,
        to: dto.number,
        countryCode: dto.countryCode.replace('+', ''),
        body: dto.body,
        origin: 'TEST',
        eventKey: 'TEST_MESSAGE',
        instanceId: inst.id,
        userId: scope.userId,
      },
      { waitForDispatch: true },
    );
    void recordActivity(scope, { activity: 'WA_TEST_MESSAGE', area: 'WHATSAPP', detail: `Envió un mensaje de prueba por «${inst.name}» (${msg.status}).`, entityId: msg.id });
    return { id: msg.id, status: msg.status, simulated: msg.simulated, error: msg.lastError, to: msg.toPhone };
  },

  // ── Templates ──
  listTemplates(scope: RequestScope) {
    return whatsappRepository.listTemplates(requireActiveBranch(scope));
  },
  async getTemplate(scope: RequestScope, id: string) {
    const t = await whatsappRepository.findTemplate(id);
    if (!t || t.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Plantilla no encontrada');
    return t;
  },
  createTemplate(scope: RequestScope, dto: CreateTemplateDto) {
    return whatsappRepository.createTemplate({ branchId: requireActiveBranch(scope), ...dto });
  },
  async updateTemplate(scope: RequestScope, id: string, dto: UpdateTemplateDto) {
    await this.getTemplate(scope, id);
    return whatsappRepository.updateTemplate(id, dto);
  },
  async removeTemplate(scope: RequestScope, id: string) {
    await this.getTemplate(scope, id);
    return whatsappRepository.deleteTemplate(id);
  },

  // ── Send / historial ──
  /** Envío manual (pasa por el servicio central: queda en historial y conversación). */
  async send(scope: RequestScope, dto: SendDto) {
    const branchId = requireActiveBranch(scope);
    let body = dto.body ?? '';
    if (dto.templateId) body = (await this.getTemplate(scope, dto.templateId)).body;
    if (!body) throw new ValidationError('Indique una plantilla o un cuerpo de mensaje');
    if (dto.instanceId) await this.findOwned(scope, dto.instanceId);
    return waMessagingService.enqueue({
      branchId,
      to: dto.to,
      countryCode: dto.countryCode,
      body: renderTemplate(body, dto.variables),
      origin: 'MANUAL',
      instanceId: dto.instanceId ?? null,
      userId: scope.userId,
    });
  },

  listLogs(scope: RequestScope) {
    return waRepository.listRecent(requireActiveBranch(scope), 100);
  },

  async retryMessage(scope: RequestScope, id: string) {
    const msg = await waRepository.findMessage(id);
    if (!msg || msg.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Mensaje no encontrado');
    const result = await waMessagingService.retry(msg, scope.userId);
    void recordActivity(scope, { activity: 'WA_MESSAGE_RETRY', area: 'WHATSAPP', detail: `Reintentó un envío de WhatsApp (${result.status}).`, entityId: msg.id });
    return result;
  },

  // ── Notify config (teléfono del admin para avisos de solicitudes, R5) ──
  async getNotifyConfig(scope: RequestScope) {
    const s = await whatsappRepository.getSetting(requireActiveBranch(scope), ADMIN_PHONE_KEY);
    return { adminPhone: s?.value ?? '' };
  },
  async setNotifyConfig(scope: RequestScope, adminPhone: string) {
    const value = adminPhone.trim();
    await whatsappRepository.upsertSetting(requireActiveBranch(scope), ADMIN_PHONE_KEY, value);
    return { adminPhone: value };
  },
};
