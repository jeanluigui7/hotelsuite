/**
 * PLANTILLAS Y ATAJOS DE WHATSAPP (Tanda 4.3).
 *
 * - Plantilla = CONTENIDO (texto con variables + archivos ordenados, cada uno con su texto).
 * - Atajo = ACCESO rápido en la barra del chat a una plantilla, una categoría o una acción del PMS.
 *   Un atajo NUNCA envía por sí solo: abre una vista previa que recepción revisa, puede editar para
 *   ese envío (sin tocar la plantilla) y confirma.
 * - El envío reutiliza el servicio central (teléfono o LID, historial, estados, usuario). WhatsApp no
 *   permite varios archivos en un mensaje → se envía un mensaje por parte, EN ORDEN. Cada parte lleva
 *   una clave idempotente derivada del `batchId` → un doble clic o un reintento no duplica.
 * - Los archivos no se copian por envío: el mensaje los referencia («wa-asset:<id>»).
 */
import type { RequestScope } from '../../../shared/context';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors';
import { requireActiveBranch } from '../../../shared/scope';
import { renderTemplate } from '../../../shared/whatsapp';
import { recordActivity } from '../../activity-log/activity.emitter';
import { normalizePhone } from '../wa-phone';
import { ASSET_REF, waMessagingService } from '../wa-messaging.service';
import type { MessageType } from '../providers';
import { common, stayVars } from '../events/wa-events.service';
import { readableDateTime } from '../events/wa-format';
import { waConversationsService } from '../conversations/wa-conversations.service';
import { waTemplatesRepository as repo, type TemplateRow } from './wa-templates.repository';
import type { CategoryDto, SendTemplateDto, ShortcutAction, ShortcutDto, TemplateDto } from './wa-templates.schema';

export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_ASSETS = 10;

/** Formatos aceptados por WhatsApp/Evolution para plantillas. */
const ASSET_MIME: Record<string, MessageType> = {
  'image/jpeg': 'IMAGE',
  'image/png': 'IMAGE',
  'image/webp': 'IMAGE',
  'application/pdf': 'DOCUMENT',
  'application/msword': 'DOCUMENT',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCUMENT',
  'application/vnd.ms-excel': 'DOCUMENT',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'DOCUMENT',
};

/** Variables disponibles en plantillas (las mismas de los mensajes automáticos). */
export const TEMPLATE_VARS: Array<{ key: string; label: string; needsStay: boolean }> = [
  { key: 'guest_first_name', label: 'Nombre del huésped', needsStay: false },
  { key: 'guest_name', label: 'Nombre completo', needsStay: false },
  { key: 'hotel_name', label: 'Nombre del hospedaje', needsStay: false },
  { key: 'staff_name', label: 'Usuario que envía', needsStay: false },
  { key: 'date', label: 'Fecha y hora actual', needsStay: false },
  { key: 'reservation_code', label: 'Código de reserva', needsStay: false },
  { key: 'room_number', label: 'Habitación', needsStay: true },
  { key: 'room_type', label: 'Tipo de habitación', needsStay: true },
  { key: 'checkin_date', label: 'Ingreso', needsStay: true },
  { key: 'checkout_readable', label: 'Hora de salida', needsStay: true },
  { key: 'wifi_ssid', label: 'Red WiFi', needsStay: true },
  { key: 'wifi_code', label: 'Código WiFi', needsStay: true },
  { key: 'folio_code', label: 'Folio', needsStay: true },
];

/** Acciones dinámicas del PMS. */
const ACTIONS: Record<ShortcutAction, { label: string; pending?: string }> = {
  WIFI: { label: 'Reenviar WiFi' },
  CHECKOUT: { label: 'Hora de salida' },
  INVOICES: { label: 'Comprobantes', pending: 'Pendiente de integración con la facturación electrónica.' },
};

const DEFAULTS_KEY = 'whatsapp.library.defaults';
const DEFAULT_CATEGORIES = [
  'Habitaciones',
  'Tarifas',
  'Productos',
  'Ubicación',
  'Pagos',
  'Publicidad',
  'Promociones',
  'Reservas',
  'Información general',
  'Servicios',
];
type SeedShortcut = { label: string; icon: string; type: 'CATEGORY' | 'ACTION'; ref: string; more?: boolean };
const DEFAULT_BARS: Record<'ACTIVE' | 'INACTIVE', SeedShortcut[]> = {
  ACTIVE: [
    { label: 'WiFi', icon: 'pi-wifi', type: 'ACTION', ref: 'WIFI' },
    { label: 'Salida', icon: 'pi-clock', type: 'ACTION', ref: 'CHECKOUT' },
    { label: 'Productos', icon: 'pi-shopping-cart', type: 'CATEGORY', ref: 'Productos' },
    { label: 'Comprobantes', icon: 'pi-file', type: 'ACTION', ref: 'INVOICES' },
    { label: 'Ubicación', icon: 'pi-map-marker', type: 'CATEGORY', ref: 'Ubicación' },
    { label: 'Pagos', icon: 'pi-wallet', type: 'CATEGORY', ref: 'Pagos' },
    { label: 'Servicios', icon: 'pi-star', type: 'CATEGORY', ref: 'Servicios', more: true },
    { label: 'Información', icon: 'pi-info-circle', type: 'CATEGORY', ref: 'Información general', more: true },
  ],
  INACTIVE: [
    { label: 'Habitaciones', icon: 'pi-home', type: 'CATEGORY', ref: 'Habitaciones' },
    { label: 'Tarifas', icon: 'pi-tag', type: 'CATEGORY', ref: 'Tarifas' },
    { label: 'Ubicación', icon: 'pi-map-marker', type: 'CATEGORY', ref: 'Ubicación' },
    { label: 'Promociones', icon: 'pi-megaphone', type: 'CATEGORY', ref: 'Promociones' },
    { label: 'Reservas', icon: 'pi-calendar', type: 'CATEGORY', ref: 'Reservas' },
    { label: 'Pagos', icon: 'pi-wallet', type: 'CATEGORY', ref: 'Pagos' },
    { label: 'Publicidad', icon: 'pi-images', type: 'CATEGORY', ref: 'Publicidad', more: true },
    { label: 'Servicios', icon: 'pi-star', type: 'CATEGORY', ref: 'Servicios', more: true },
    { label: 'Información', icon: 'pi-info-circle', type: 'CATEGORY', ref: 'Información general', more: true },
  ],
};

const RATE_NOTE = 'Información referencial: la disponibilidad y la tarifa final se confirman al reservar.';

function stripDataUrl(data: string): string {
  const i = data.indexOf('base64,');
  return i >= 0 ? data.slice(i + 7) : data;
}

function parseRoles(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function fits(context: string, bar: 'ACTIVE' | 'INACTIVE'): boolean {
  return context === 'BOTH' || context === bar;
}

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? '';
}

function templateDto(t: TemplateRow) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    body: t.body,
    context: t.context,
    active: t.active,
    category: t.category ? { id: t.category.id, name: t.category.name, active: t.category.active } : null,
    assets: t.assets.map((a) => ({ id: a.id, caption: a.caption, mime: a.mime, name: a.name, size: a.size, type: ASSET_MIME[a.mime] ?? 'DOCUMENT' })),
    updatedAt: t.updatedAt,
  };
}

type ChatContext = Awaited<ReturnType<typeof waConversationsService.chatContext>>;

/** Variables de la conversación: las de la estadía vigente o, sin estadía, las básicas. */
async function varsFor(scope: RequestScope, chat: ChatContext): Promise<Record<string, string>> {
  const branchId = chat.conversation.branchId;
  const stayId = chat.stays[0]?.stayId;
  const fromStay = stayId ? await stayVars(stayId, scope.userId) : null;
  if (fromStay) return { ...fromStay, reservation_code: '' };
  const base = await common(branchId, scope.userId);
  return {
    ...base,
    guest_name: chat.guestName || '',
    guest_first_name: firstName(chat.guestName) || '',
    reservation_code: chat.reservation?.code ?? '',
  };
}

/** Partes de una plantilla ya renderizadas (en el orden en que se enviarán). */
function renderParts(t: TemplateRow, vars: Record<string, string>) {
  const parts: Array<{ type: 'TEXT'; body: string } | { type: 'FILE'; assetId: string; caption: string | null; name: string | null; mime: string; size: number; kind: MessageType }> = [];
  const body = t.body ? renderTemplate(t.body, vars).trim() : '';
  if (body) parts.push({ type: 'TEXT', body });
  for (const a of t.assets) {
    const caption = a.caption ? renderTemplate(a.caption, vars).trim() : '';
    parts.push({ type: 'FILE', assetId: a.id, caption: caption || null, name: a.name, mime: a.mime, size: a.size, kind: ASSET_MIME[a.mime] ?? 'DOCUMENT' });
  }
  return parts;
}

/** ¿El usuario puede usar el atajo según sus roles autorizados? */
function roleAllowed(scope: RequestScope, roleIds: string | null): boolean {
  if (scope.isSuperAdmin) return true;
  const roles = parseRoles(roleIds);
  return roles.length === 0 || roles.includes(scope.roleId);
}

function isTemplateUsable(t: TemplateRow, bar: 'ACTIVE' | 'INACTIVE'): boolean {
  return t.active && fits(t.context, bar) && (!t.category || t.category.active) && (!!t.body?.trim() || t.assets.length > 0);
}

export const waTemplatesService = {
  /** Crea las categorías y las barras iniciales UNA sola vez por sucursal (sin plantillas ficticias). */
  async ensureDefaults(branchId: string): Promise<void> {
    if (!(await repo.claimDefaults(branchId, DEFAULTS_KEY))) return;
    const ids = new Map<string, string>();
    for (const [i, name] of DEFAULT_CATEGORIES.entries()) {
      const found = (await repo.findCategoryByName(branchId, name)) ?? (await repo.createCategory({ branchId, name, sortOrder: i }));
      ids.set(name, found.id);
    }
    const rows = (['ACTIVE', 'INACTIVE'] as const).flatMap((context) =>
      DEFAULT_BARS[context].map((s, idx) => ({
        branchId,
        context,
        label: s.label,
        icon: s.icon,
        sortOrder: idx,
        inMore: !!s.more,
        actionType: s.type,
        categoryId: s.type === 'CATEGORY' ? (ids.get(s.ref) ?? null) : null,
        action: s.type === 'ACTION' ? s.ref : null,
      })),
    );
    await repo.createShortcuts(rows);
  },

  variables() {
    return TEMPLATE_VARS;
  },

  // ===================== Categorías =====================
  async listCategories(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    await this.ensureDefaults(branchId);
    const [cats, counts] = await Promise.all([repo.categories(branchId), repo.templateCountsByCategory(branchId)]);
    return cats.map((c) => ({ id: c.id, name: c.name, active: c.active, sortOrder: c.sortOrder, templates: counts.get(c.id) ?? 0 }));
  },

  async ownedCategory(scope: RequestScope, id: string) {
    const c = await repo.findCategory(id);
    if (!c || c.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Categoría no encontrada');
    return c;
  },

  async createCategory(scope: RequestScope, dto: CategoryDto) {
    const branchId = requireActiveBranch(scope);
    if (await repo.findCategoryByName(branchId, dto.name)) throw new ConflictError('Ya existe una categoría con ese nombre.');
    const all = await repo.categories(branchId);
    return repo.createCategory({ branchId, name: dto.name, active: dto.active, sortOrder: dto.sortOrder ?? all.length });
  },

  async updateCategory(scope: RequestScope, id: string, dto: CategoryDto) {
    const c = await this.ownedCategory(scope, id);
    const dup = await repo.findCategoryByName(c.branchId, dto.name);
    if (dup && dup.id !== id) throw new ConflictError('Ya existe una categoría con ese nombre.');
    return repo.updateCategory(id, { name: dto.name, active: dto.active, ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}) });
  },

  async removeCategory(scope: RequestScope, id: string) {
    const c = await this.ownedCategory(scope, id);
    const n = await repo.countTemplatesInCategory(id);
    if (n > 0) throw new ValidationError(`La categoría tiene ${n} plantilla(s). Muévelas a otra categoría o desactívala.`);
    await repo.deleteCategory(id);
    void recordActivity(scope, { activity: 'WA_TEMPLATE_CATEGORY_DELETE', area: 'WHATSAPP', entityId: id, detail: `Eliminó la categoría de plantillas «${c.name}».` });
    return { id };
  },

  // ===================== Plantillas =====================
  async listTemplates(scope: RequestScope, q: { q?: string; categoryId?: string; status: 'all' | 'active' | 'inactive' }) {
    const branchId = requireActiveBranch(scope);
    await this.ensureDefaults(branchId);
    const rows = await repo.templates({
      branchId,
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.status === 'active' ? { active: true } : q.status === 'inactive' ? { active: false } : {}),
    });
    const term = (q.q ?? '').trim().toLowerCase();
    const filtered = term
      ? rows.filter((t) => [t.name, t.description ?? '', t.body ?? '', t.category?.name ?? ''].some((s) => s.toLowerCase().includes(term)))
      : rows;
    return filtered.map(templateDto);
  },

  async ownedTemplate(scope: RequestScope, id: string): Promise<TemplateRow> {
    const t = await repo.findTemplate(id);
    if (!t || t.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Plantilla no encontrada');
    return t;
  },

  async getTemplate(scope: RequestScope, id: string) {
    return templateDto(await this.ownedTemplate(scope, id));
  },

  async checkCategory(scope: RequestScope, categoryId: string | null | undefined): Promise<string | null> {
    if (!categoryId) return null;
    await this.ownedCategory(scope, categoryId);
    return categoryId;
  },

  async createTemplate(scope: RequestScope, dto: TemplateDto) {
    const branchId = requireActiveBranch(scope);
    const categoryId = await this.checkCategory(scope, dto.categoryId);
    const t = await repo.createTemplate({
      branchId,
      categoryId,
      name: dto.name,
      description: dto.description,
      body: dto.body,
      context: dto.context,
      active: dto.active,
      createdByUserId: scope.userId,
      updatedByUserId: scope.userId,
    });
    void recordActivity(scope, { activity: 'WA_TEMPLATE_CREATE', area: 'WHATSAPP', entityId: t.id, detail: `Creó la plantilla de WhatsApp «${t.name}».` });
    return templateDto(t);
  },

  async updateTemplate(scope: RequestScope, id: string, dto: TemplateDto) {
    const prev = await this.ownedTemplate(scope, id);
    const categoryId = await this.checkCategory(scope, dto.categoryId);
    const t = await repo.updateTemplate(id, {
      categoryId,
      name: dto.name,
      description: dto.description,
      body: dto.body,
      context: dto.context,
      active: dto.active,
      updatedByUserId: scope.userId,
    });
    void recordActivity(scope, {
      activity: prev.active !== t.active ? (t.active ? 'WA_TEMPLATE_ENABLE' : 'WA_TEMPLATE_DISABLE') : 'WA_TEMPLATE_UPDATE',
      area: 'WHATSAPP',
      entityId: id,
      detail: prev.active !== t.active ? `${t.active ? 'Activó' : 'Desactivó'} la plantilla «${t.name}».` : `Editó la plantilla de WhatsApp «${t.name}».`,
    });
    return templateDto(t);
  },

  async setTemplateActive(scope: RequestScope, id: string, active: boolean) {
    const t = await this.ownedTemplate(scope, id);
    return this.updateTemplate(scope, id, {
      name: t.name,
      categoryId: t.categoryId,
      description: t.description,
      body: t.body,
      context: t.context as TemplateDto['context'],
      active,
    });
  },

  async duplicateTemplate(scope: RequestScope, id: string) {
    const src = await this.ownedTemplate(scope, id);
    const copy = await repo.createTemplate({
      branchId: src.branchId,
      categoryId: src.categoryId,
      name: `${src.name} (copia)`.slice(0, 120),
      description: src.description,
      body: src.body,
      context: src.context,
      active: false, // la copia nace inactiva para revisarla antes de usarla
      createdByUserId: scope.userId,
      updatedByUserId: scope.userId,
    });
    const assets = await repo.activeAssetsWithData(id);
    await repo.copyAssets(
      assets.map((a) => ({ branchId: a.branchId, templateId: copy.id, sortOrder: a.sortOrder, caption: a.caption, mime: a.mime, name: a.name, size: a.size, data: a.data })),
    );
    void recordActivity(scope, { activity: 'WA_TEMPLATE_DUPLICATE', area: 'WHATSAPP', entityId: copy.id, detail: `Duplicó la plantilla «${src.name}».` });
    return this.getTemplate(scope, copy.id);
  },

  async removeTemplate(scope: RequestScope, id: string) {
    const t = await this.ownedTemplate(scope, id);
    await repo.softDeleteTemplate(id, scope.userId);
    void recordActivity(scope, { activity: 'WA_TEMPLATE_DELETE', area: 'WHATSAPP', entityId: id, detail: `Eliminó la plantilla de WhatsApp «${t.name}».` });
    return { id };
  },

  async addAsset(scope: RequestScope, id: string, dto: { name?: string; mime: string; data: string; caption: string | null }) {
    const t = await this.ownedTemplate(scope, id);
    if (!ASSET_MIME[dto.mime]) throw new ValidationError('Formato no admitido. Usa JPG, PNG, WEBP, PDF, Word o Excel.');
    const data = Buffer.from(stripDataUrl(dto.data), 'base64');
    if (!data.length) throw new ValidationError('El archivo está vacío.');
    if (data.length > MAX_ASSET_BYTES) throw new ValidationError('El archivo supera el máximo de 5 MB.');
    const n = await repo.activeAssetCount(id);
    if (n >= MAX_ASSETS) throw new ValidationError(`Una plantilla admite hasta ${MAX_ASSETS} archivos.`);
    return repo.createAsset({ branchId: t.branchId, templateId: id, sortOrder: n, caption: dto.caption, mime: dto.mime, name: dto.name?.slice(0, 180) || null, size: data.length, data });
  },

  async setAssets(scope: RequestScope, id: string, items: Array<{ id: string; caption: string | null }>) {
    await this.ownedTemplate(scope, id);
    const own = new Set((await repo.activeAssetsWithData(id)).map((a) => a.id));
    if (items.some((i) => !own.has(i.id))) throw new ValidationError('Un archivo no pertenece a la plantilla.');
    await repo.setAssets(id, items);
    return this.getTemplate(scope, id);
  },

  /** Archivo de plantilla (vista previa). También los quitados: el historial puede mostrarlos. */
  async asset(scope: RequestScope, assetId: string) {
    const a = await repo.findAsset(assetId);
    if (!a || a.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Archivo no encontrado');
    return { mime: a.mime, name: a.name, data: Buffer.from(a.data) };
  },

  /** Envío de prueba a un número: datos de ejemplo, origen TEST (no crea conversación). */
  async testSend(scope: RequestScope, id: string, dto: { phone: string; countryCode?: string; batchId: string }) {
    const t = await this.ownedTemplate(scope, id);
    const to = normalizePhone(dto.phone, dto.countryCode);
    if (!to) throw new ValidationError('El número de WhatsApp no es válido.');
    const base = await common(t.branchId, scope.userId);
    const vars = {
      ...base,
      guest_name: 'Huésped de prueba',
      guest_first_name: 'Huésped',
      reservation_code: 'R-0000',
      room_number: '101',
      room_type: 'Matrimonial',
      checkin_date: base.date,
      checkout_readable: readableDateTime(new Date(Date.now() + 12 * 3600_000)),
      wifi_ssid: 'RIZZOS-WIFI',
      wifi_code: '000000',
      folio_code: 'F-0000',
    };
    const parts = renderParts(t, vars);
    if (!parts.length) throw new ValidationError('La plantilla no tiene contenido.');
    const ids = await this.enqueueParts(scope, {
      branchId: t.branchId,
      to,
      keyPrefix: `TPLTEST:${t.id}:${dto.batchId}`,
      origin: 'TEST',
      sourceRef: t.id,
      parts: parts.map((p) => (p.type === 'TEXT' ? { type: 'TEXT' as const, body: p.body } : { type: 'FILE' as const, assetId: p.assetId, caption: p.caption })),
      assets: new Map(t.assets.map((a) => [a.id, a])),
      stay: null,
    });
    await waMessagingService.dispatchInOrder(ids);
    const { waRepository } = await import('../wa.repository');
    const msgs = await Promise.all(ids.map((m) => waRepository.findMessage(m)));
    return { sent: msgs.filter((m) => m && ['SENT', 'SIMULATED', 'DELIVERED', 'READ'].includes(m.status)).length, total: ids.length, errors: msgs.filter((m) => m?.status === 'FAILED').map((m) => m?.lastError) };
  },

  // ===================== Atajos (configuración) =====================
  async listShortcuts(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    await this.ensureDefaults(branchId);
    const [rows, cats, tpls] = await Promise.all([repo.shortcuts(branchId), repo.categories(branchId), repo.templates({ branchId })]);
    const catName = new Map(cats.map((c) => [c.id, c.name]));
    const tplName = new Map(tpls.map((t) => [t.id, t.name]));
    return rows.map((s) => ({
      id: s.id,
      label: s.label,
      icon: s.icon,
      context: s.context,
      active: s.active,
      inMore: s.inMore,
      sortOrder: s.sortOrder,
      actionType: s.actionType,
      templateId: s.templateId,
      categoryId: s.categoryId,
      action: s.action,
      roleIds: parseRoles(s.roleIds),
      target:
        s.actionType === 'TEMPLATE'
          ? (tplName.get(s.templateId ?? '') ?? 'Plantilla eliminada')
          : s.actionType === 'CATEGORY'
            ? (catName.get(s.categoryId ?? '') ?? 'Categoría eliminada')
            : (ACTIONS[s.action as ShortcutAction]?.label ?? s.action),
      pending: s.actionType === 'ACTION' ? (ACTIONS[s.action as ShortcutAction]?.pending ?? null) : null,
    }));
  },

  async shortcutOptions(scope: RequestScope) {
    requireActiveBranch(scope);
    return {
      roles: await repo.chatRoles(),
      actions: (Object.keys(ACTIONS) as ShortcutAction[]).map((k) => ({ key: k, label: ACTIONS[k].label, pending: ACTIONS[k].pending ?? null })),
    };
  },

  async validateShortcutTarget(scope: RequestScope, dto: ShortcutDto) {
    if (dto.actionType === 'TEMPLATE') await this.ownedTemplate(scope, dto.templateId as string);
    if (dto.actionType === 'CATEGORY') await this.ownedCategory(scope, dto.categoryId as string);
    // Las acciones del PMS (WiFi, salida, comprobantes) requieren una estadía activa.
    if (dto.actionType === 'ACTION' && dto.context !== 'ACTIVE') throw new ValidationError('Las acciones del PMS solo están disponibles con estadía activa.');
  },

  shortcutData(dto: ShortcutDto) {
    return {
      label: dto.label,
      icon: dto.icon,
      context: dto.context,
      active: dto.active,
      inMore: dto.inMore,
      actionType: dto.actionType,
      templateId: dto.actionType === 'TEMPLATE' ? (dto.templateId ?? null) : null,
      categoryId: dto.actionType === 'CATEGORY' ? (dto.categoryId ?? null) : null,
      action: dto.actionType === 'ACTION' ? (dto.action ?? null) : null,
      roleIds: dto.roleIds.length ? JSON.stringify(dto.roleIds) : null,
    };
  },

  async createShortcut(scope: RequestScope, dto: ShortcutDto) {
    const branchId = requireActiveBranch(scope);
    await this.validateShortcutTarget(scope, dto);
    const n = (await repo.shortcuts(branchId)).length;
    const s = await repo.createShortcut({ branchId, sortOrder: n, ...this.shortcutData(dto) });
    void recordActivity(scope, { activity: 'WA_SHORTCUT_CREATE', area: 'WHATSAPP', entityId: s.id, detail: `Creó el atajo de WhatsApp «${s.label}».` });
    return s;
  },

  async ownedShortcut(scope: RequestScope, id: string) {
    const s = await repo.findShortcut(id);
    if (!s || s.branchId !== requireActiveBranch(scope)) throw new NotFoundError('Atajo no encontrado');
    return s;
  },

  async updateShortcut(scope: RequestScope, id: string, dto: ShortcutDto) {
    await this.ownedShortcut(scope, id);
    await this.validateShortcutTarget(scope, dto);
    const s = await repo.updateShortcut(id, this.shortcutData(dto));
    void recordActivity(scope, { activity: 'WA_SHORTCUT_UPDATE', area: 'WHATSAPP', entityId: id, detail: `Editó el atajo de WhatsApp «${s.label}».` });
    return s;
  },

  async removeShortcut(scope: RequestScope, id: string) {
    const s = await this.ownedShortcut(scope, id);
    await repo.deleteShortcut(id);
    void recordActivity(scope, { activity: 'WA_SHORTCUT_DELETE', area: 'WHATSAPP', entityId: id, detail: `Eliminó el atajo de WhatsApp «${s.label}».` });
    return { id };
  },

  async reorderShortcuts(scope: RequestScope, items: Array<{ id: string; inMore: boolean }>) {
    const branchId = requireActiveBranch(scope);
    await repo.reorderShortcuts(branchId, items);
    void recordActivity(scope, { activity: 'WA_SHORTCUT_REORDER', area: 'WHATSAPP', detail: 'Reorganizó la barra de atajos de WhatsApp.' });
    return this.listShortcuts(scope);
  },

  // ===================== Barra del chat =====================
  /**
   * Barra de atajos de una conversación: con estadía activa → barra ACTIVE; sin estadía (o reserva
   * sin check-in) → barra INACTIVE, que nunca muestra acciones que requieren estadía.
   */
  async bar(scope: RequestScope, conversationId: string) {
    const chat = await waConversationsService.chatContext(scope, conversationId);
    const branchId = chat.conversation.branchId;
    await this.ensureDefaults(branchId);
    const bar: 'ACTIVE' | 'INACTIVE' = chat.stays.length ? 'ACTIVE' : 'INACTIVE';
    const [rows, templates, cats, wifi] = await Promise.all([
      repo.shortcuts(branchId),
      repo.templates({ branchId }),
      repo.categories(branchId),
      chat.stays.length ? repo.wifiForStays(chat.stays.map((s) => s.stayId)) : Promise.resolve([]),
    ]);
    const catById = new Map(cats.map((c) => [c.id, c]));
    const usable = templates.filter((t) => isTemplateUsable(t, bar));
    const items = [];
    for (const s of rows) {
      if (!s.active || !fits(s.context, bar) || !roleAllowed(scope, s.roleIds)) continue;
      let enabled = true;
      let reason: string | null = null;
      if (s.actionType === 'ACTION') {
        if (bar !== 'ACTIVE') continue;
        const def = ACTIONS[s.action as ShortcutAction];
        if (!def) continue;
        if (def.pending) [enabled, reason] = [false, def.pending];
        else if (s.action === 'WIFI' && !wifi.length) [enabled, reason] = [false, 'La estadía no tiene un voucher WiFi asignado.'];
      } else if (s.actionType === 'TEMPLATE') {
        if (!usable.some((t) => t.id === s.templateId)) continue;
      } else {
        const cat = catById.get(s.categoryId ?? '');
        if (!cat || !cat.active) continue;
        if (!usable.some((t) => t.categoryId === cat.id)) [enabled, reason] = [false, `Aún no hay plantillas activas en «${cat.name}».`];
      }
      items.push({ id: s.id, label: s.label, icon: s.icon, inMore: s.inMore, actionType: s.actionType, enabled, reason });
    }
    return {
      context: bar,
      rooms: chat.stays.map((s) => s.roomNumber),
      reservation: chat.reservation?.code ?? null,
      items,
    };
  },

  /**
   * Abre un atajo: devuelve lo que se ENVIARÍA (ya con los datos vigentes del PMS) para revisarlo.
   * No envía nada.
   */
  async open(scope: RequestScope, conversationId: string, shortcutId: string) {
    const chat = await waConversationsService.chatContext(scope, conversationId);
    const s = await this.ownedShortcut(scope, shortcutId);
    if (!s.active || !roleAllowed(scope, s.roleIds)) throw new ForbiddenError('No tienes acceso a este atajo.');
    const bar: 'ACTIVE' | 'INACTIVE' = chat.stays.length ? 'ACTIVE' : 'INACTIVE';
    if (!fits(s.context, bar)) throw new ValidationError('Este atajo no aplica a esta conversación.');

    if (s.actionType === 'ACTION') return this.openAction(scope, chat, s.action as ShortcutAction, s.label);

    const vars = await varsFor(scope, chat);
    const all = await repo.templates({ branchId: chat.conversation.branchId, ...(s.actionType === 'TEMPLATE' ? { id: s.templateId ?? '' } : { categoryId: s.categoryId ?? '' }) });
    const list = all.filter((t) => isTemplateUsable(t, bar));
    const catName = all[0]?.category?.name ?? null;
    return {
      kind: 'templates' as const,
      title: s.label,
      note: /tarifa/i.test(`${s.label} ${catName ?? ''}`) ? RATE_NOTE : null,
      templates: list.map((t) => ({ id: t.id, name: t.name, description: t.description, parts: renderParts(t, vars) })),
    };
  },

  async openAction(scope: RequestScope, chat: ChatContext, action: ShortcutAction, title: string) {
    if (!chat.stays.length) throw new ValidationError('Esta acción requiere una estadía activa.');
    const def = ACTIONS[action];
    if (!def) throw new ValidationError('Acción desconocida.');
    if (def.pending) throw new ValidationError(def.pending);
    const greet = firstName(chat.guestName) ? `¡Hola, ${firstName(chat.guestName)}! ` : '¡Hola! ';
    const stayIds = chat.stays.map((s) => s.stayId);

    if (action === 'WIFI') {
      // Solo LECTURA del voucher vigente: no asigna, no rota, no consume.
      const creds = await repo.wifiForStays(stayIds);
      if (!creds.length) throw new ValidationError('La estadía no tiene un voucher WiFi asignado.');
      const lines = chat.stays
        .map((st) => {
          const c = creds.find((x) => x.assignedStayId === st.stayId);
          if (!c) return null;
          const code = c.code || c.voucher || '';
          return `${chat.stays.length > 1 ? `🛏️ Habitación ${st.roomNumber}\n` : ''}Red: ${c.ssid}\n${code ? `Código de acceso: ${code}` : `Contraseña: ${c.password}`}`;
        })
        .filter(Boolean);
      return { kind: 'action' as const, action, title, note: 'Se reenvía el voucher ya asignado; no se consume uno nuevo.', parts: [{ type: 'TEXT' as const, body: `${greet}📶\n\n*Datos de tu WiFi*\n${lines.join('\n\n')}` }] };
    }

    // CHECKOUT: hora de salida VIGENTE (renovaciones y tiempo extra incluidos).
    const now = await repo.staysNow(stayIds);
    if (!now.length) throw new ValidationError('La estadía ya no está activa.');
    const lines = now
      .sort((a, b) => a.room.number.localeCompare(b.room.number, 'es', { numeric: true }))
      .map((st) => `${now.length > 1 ? `🛏️ Habitación ${st.room.number}: ` : `🛏️ Habitación ${st.room.number}\n`}${readableDateTime(st.plannedCheckoutAt)}`);
    return {
      kind: 'action' as const,
      action,
      title,
      note: null,
      parts: [{ type: 'TEXT' as const, body: `${greet}🕒\n\nTu hora de salida es:\n${lines.join('\n')}\n\nSi necesitas más tiempo, escríbenos y te ayudamos.` }],
    };
  },

  /** Registra las partes como mensajes (en orden, idempotentes). No las envía. */
  async enqueueParts(
    scope: RequestScope,
    p: {
      branchId: string;
      to: string;
      keyPrefix: string;
      origin: 'MANUAL' | 'TEST';
      sourceRef: string;
      parts: SendTemplateDto['parts'];
      assets: Map<string, { id: string; mime: string; name: string | null }>;
      stay: { stayId: string; roomId: string; guestId: string | null } | null;
    },
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const [i, part] of p.parts.entries()) {
      const asset = part.type === 'FILE' ? p.assets.get(part.assetId) : null;
      if (part.type === 'FILE' && !asset) throw new ValidationError('Un archivo ya no forma parte de la plantilla. Vuelve a abrirla.');
      const msg = await waMessagingService.enqueue(
        {
          branchId: p.branchId,
          to: p.to,
          body: part.type === 'TEXT' ? part.body : part.caption,
          type: asset ? (ASSET_MIME[asset.mime] ?? 'DOCUMENT') : 'TEXT',
          mediaUrl: asset ? `${ASSET_REF}${asset.id}` : null,
          mediaName: asset?.name ?? null,
          mediaMime: asset?.mime ?? null,
          origin: p.origin,
          sourceRef: p.sourceRef,
          idempotencyKey: `${p.keyPrefix}:${i}`,
          userId: scope.userId,
          roomId: p.stay?.roomId ?? null,
          stayId: p.stay?.stayId ?? null,
          guestId: p.stay?.guestId ?? null,
        },
        { holdDispatch: true },
      );
      ids.push(msg.id);
    }
    return ids;
  },

  /**
   * Envía lo revisado en la vista previa (con las ediciones temporales del usuario). La plantilla
   * original NO se modifica. Responde en cuanto los mensajes quedan registrados; se envían en orden
   * en segundo plano y el chat muestra el estado de cada uno.
   */
  async send(scope: RequestScope, conversationId: string, dto: SendTemplateDto) {
    const chat = await waConversationsService.chatContext(scope, conversationId);
    const branchId = chat.conversation.branchId;
    const bar: 'ACTIVE' | 'INACTIVE' = chat.stays.length ? 'ACTIVE' : 'INACTIVE';
    let assets = new Map<string, { id: string; mime: string; name: string | null }>();
    let sourceRef: string;
    let label: string;

    if (dto.templateId) {
      const t = await this.ownedTemplate(scope, dto.templateId);
      if (!isTemplateUsable(t, bar)) throw new ValidationError('La plantilla no está disponible para esta conversación.');
      assets = new Map(t.assets.map((a) => [a.id, a]));
      sourceRef = `template:${t.id}`;
      label = `la plantilla «${t.name}»`;
    } else {
      const action = dto.action as ShortcutAction;
      if (dto.parts.some((p) => p.type !== 'TEXT')) throw new ValidationError('Esta acción solo envía texto.');
      await this.openAction(scope, chat, action, ''); // revalida (estadía activa, voucher vigente, etc.)
      sourceRef = `action:${action}`;
      label = action === 'WIFI' ? 'los datos de WiFi' : 'la hora de salida';
    }

    const st = chat.stays[0];
    const ids = await this.enqueueParts(scope, {
      branchId,
      to: chat.conversation.contact.phone,
      keyPrefix: `TPL:${conversationId}:${dto.batchId}`,
      origin: 'MANUAL',
      sourceRef,
      parts: dto.parts,
      assets,
      stay: st ? { stayId: st.stayId, roomId: st.roomId, guestId: chat.guestId } : null,
    });
    setImmediate(() => void waMessagingService.dispatchInOrder(ids));
    void recordActivity(scope, {
      activity: 'WA_TEMPLATE_SEND',
      area: 'WHATSAPP',
      entityId: conversationId,
      reference: st ? `Hab. ${st.roomNumber}` : null,
      roomId: st?.roomId ?? null,
      detail: `Envió ${label} por WhatsApp (${ids.length} mensaje${ids.length === 1 ? '' : 's'}).`,
      meta: { batchId: dto.batchId, messages: ids, source: sourceRef },
    });
    return { conversationId, messageIds: ids, batchId: dto.batchId };
  },
};
