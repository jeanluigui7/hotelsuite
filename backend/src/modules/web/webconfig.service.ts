import { z } from 'zod';
import type { RequestScope } from '../../shared/context';
import { requireActiveBranch } from '../../shared/scope';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { recordActivity } from '../activity-log/activity.emitter';
import { webConfigRepository as repo } from './webconfig.repository';

/**
 * WEB · FASE 07 — «Configuración» of the web of a branch. Applies immediately (no draft/publish):
 * web status (online / maintenance / off), pause of online booking requests, short link (/w/<slug>),
 * whether the main address of the domain shows this web, and the privacy policy text. Contact data
 * and social links are NOT stored here: they live in Configuraciones › Hotel (read-only panel).
 */

export const WEB_STATUSES = ['ONLINE', 'MAINTENANCE', 'OFF'] as const;
export type WebStatus = (typeof WEB_STATUSES)[number];
export const STATUS_LABEL: Record<WebStatus, string> = { ONLINE: 'En línea', MAINTENANCE: 'En mantenimiento', OFF: 'Desactivada' };

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;
const text = (max: number) => z.string().trim().max(max).default('');

const webConfigSchema = z.object({
  status: z.enum(WEB_STATUSES).default('ONLINE'),
  maintenanceMessage: text(400),
  bookingPaused: z.boolean().default(false),
  bookingPausedMessage: text(200),
  slug: z.string().regex(SLUG_RE).nullable().default(null),
  rootHome: z.boolean().default(false),
  privacyText: text(20000),
  privacyUpdatedAt: z.string().nullable().default(null),
});
export type WebConfig = z.infer<typeof webConfigSchema>;
const DEFAULTS: WebConfig = webConfigSchema.parse({});

export const statusSchema = z.object({
  status: z.enum(WEB_STATUSES),
  maintenanceMessage: text(400),
  bookingPaused: z.boolean(),
  bookingPausedMessage: text(200),
});
export const linksSchema = z.object({
  slug: z.string().trim().toLowerCase().max(40)
    .transform((v) => v || null)
    .refine((v) => v === null || SLUG_RE.test(v), 'Usa solo letras minúsculas, números y guiones (de 2 a 40 caracteres, sin empezar ni terminar en guion).')
    .nullable(),
  rootHome: z.boolean(),
});
export const privacySchema = z.object({ text: z.string().trim().max(20000, 'La política de privacidad admite hasta 20 000 caracteres.') });

function parse(value: string | null | undefined): WebConfig {
  if (!value) return { ...DEFAULTS };
  try {
    const r = webConfigSchema.safeParse(JSON.parse(value));
    return r.success ? r.data : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

/** All configured branches (few rows): used for uniqueness and public resolution. */
async function allConfigs() {
  return (await repo.all()).map((r) => ({ branchId: r.branchId as string, name: r.branch?.name ?? '', active: r.branch?.status === 'active', cfg: parse(r.value) }));
}

/** Base privacy text built from the hotel's own data. The hotel must review it before publishing. */
function privacyTemplate(b: { name: string; legalName: string | null; address: string | null; email: string | null; mobile: string | null }): string {
  const owner = b.legalName || b.name;
  const contact = [b.email, b.mobile].filter(Boolean).join(' o ') || 'nuestros canales de atención';
  return [
    `Política de privacidad de ${b.name}`,
    '',
    `${owner}${b.address ? `, con domicilio en ${b.address},` : ''} es responsable del tratamiento de los datos personales que nos entregas a través de esta página web, conforme a la Ley N.° 29733, Ley de Protección de Datos Personales, y su reglamento.`,
    '',
    'Datos que recopilamos: nombres y apellidos, número de celular, correo electrónico, tipo y número de documento de identidad, y los detalles de la reserva que solicitas (fechas, categoría, número de personas y comentarios).',
    '',
    'Finalidad: atender tu solicitud de reserva, confirmar disponibilidad, comunicarnos contigo sobre tu estadía, emitir los comprobantes que correspondan y cumplir las obligaciones legales del establecimiento de hospedaje.',
    '',
    'Conservación: tus datos se conservan mientras sean necesarios para estas finalidades y por los plazos que exige la ley.',
    '',
    'Medición de visitas: esta página cuenta visitas de forma anónima. No usa cookies ni guarda tu dirección IP; solo un identificador aleatorio en tu navegador que no revela quién eres.',
    '',
    'Transferencia: no vendemos ni cedemos tus datos a terceros. Solo se comparten cuando la ley lo exige.',
    '',
    `Tus derechos: puedes solicitar el acceso, la rectificación, la cancelación o la oposición al tratamiento de tus datos escribiendo a ${contact}.`,
  ].join('\n');
}

const CONTACT_FIELDS: Array<{ key: string; label: string; recommended: boolean }> = [
  { key: 'name', label: 'Nombre comercial', recommended: true },
  { key: 'address', label: 'Dirección', recommended: true },
  { key: 'landline', label: 'Teléfono fijo', recommended: false },
  { key: 'mobile', label: 'Celular', recommended: true },
  { key: 'whatsapp', label: 'WhatsApp', recommended: true },
  { key: 'email', label: 'Correo', recommended: true },
  { key: 'mapsUrl', label: 'Enlace de Google Maps', recommended: true },
  { key: 'website', label: 'Sitio web', recommended: false },
  { key: 'facebook', label: 'Facebook', recommended: false },
  { key: 'instagram', label: 'Instagram', recommended: false },
  { key: 'tiktok', label: 'TikTok', recommended: false },
];

export const webConfigService = {
  async forBranch(branchId: string): Promise<WebConfig> {
    return parse((await repo.find(branchId))?.value);
  },

  /** What the public page needs to know (status, pause, short link, privacy available). */
  async publicState(branchId: string) {
    const c = await this.forBranch(branchId);
    return {
      status: c.status,
      message: c.status === 'MAINTENANCE' ? c.maintenanceMessage : '',
      bookingPaused: c.bookingPaused,
      bookingPausedMessage: c.bookingPaused ? c.bookingPausedMessage : '',
      slug: c.slug,
      hasPrivacy: !!c.privacyText,
    };
  },

  // ── Admin ──

  async get(scope: RequestScope) {
    const branchId = requireActiveBranch(scope);
    const [row, branch, all, logs] = await Promise.all([
      repo.find(branchId),
      repo.branch(branchId),
      allConfigs(),
      repo.history(branchId, ['WEB_STATUS', 'WEB_LINKS', 'WEB_PRIVACY']),
    ]);
    if (!branch) throw new NotFoundError('Sucursal no encontrada');
    const config = parse(row?.value);
    const owner = all.find((x) => x.cfg.rootHome && x.branchId !== branchId) ?? null;
    const names = new Map((await repo.userNames([...new Set(logs.map((l) => l.userId).filter((x): x is string => !!x))])).map((u) => [u.id, u.name]));
    const whatsapp = branch.whatsappSameAsMobile ? branch.mobile : branch.whatsapp;
    const values: Record<string, string | null> = {
      name: branch.name, address: branch.address, landline: branch.landline ?? branch.phone, mobile: branch.mobile, whatsapp,
      email: branch.email, mapsUrl: branch.mapsUrl, website: branch.website, facebook: branch.facebook, instagram: branch.instagram, tiktok: branch.tiktok,
    };
    const contact = CONTACT_FIELDS.map((f) => ({ ...f, value: values[f.key]?.trim() || null }));
    return {
      config,
      updatedAt: row?.updatedAt ?? null,
      branch: { id: branch.id, name: branch.name, active: branch.status === 'active' },
      links: { landing: `/landing/${branch.id}`, short: config.slug ? `/w/${config.slug}` : null },
      rootHomeOwner: owner ? { branchId: owner.branchId, name: owner.name } : null,
      contact,
      contactMissing: contact.filter((f) => f.recommended && !f.value).map((f) => f.label),
      privacyTemplate: privacyTemplate({ name: branch.name, legalName: branch.legalName, address: branch.address, email: branch.email, mobile: branch.mobile }),
      history: logs.map((l) => ({ id: l.id, activity: l.activity, detail: l.detail, user: (l.userId && names.get(l.userId)) || l.userEmail || '—', at: l.createdAt })),
    };
  },

  async setStatus(scope: RequestScope, dto: z.infer<typeof statusSchema>) {
    const branchId = requireActiveBranch(scope);
    const before = await this.forBranch(branchId);
    const next: WebConfig = { ...before, ...dto };
    await repo.save(branchId, JSON.stringify(next));
    const parts: string[] = [];
    if (before.status !== next.status) parts.push(`Estado de la web: ${STATUS_LABEL[before.status]} → ${STATUS_LABEL[next.status]}`);
    if (before.bookingPaused !== next.bookingPaused) parts.push(next.bookingPaused ? 'Solicitudes de reserva pausadas' : 'Solicitudes de reserva reanudadas');
    if (before.maintenanceMessage !== next.maintenanceMessage) parts.push('Mensaje de mantenimiento actualizado');
    if (before.bookingPausedMessage !== next.bookingPausedMessage) parts.push('Mensaje de pausa actualizado');
    if (parts.length) {
      void recordActivity(scope, {
        activity: 'WEB_STATUS', area: 'WEB', reference: 'Web › Configuración', detail: parts.join(' · '),
        meta: { before: { status: before.status, bookingPaused: before.bookingPaused }, after: { status: next.status, bookingPaused: next.bookingPaused } },
      });
    }
    return this.get(scope);
  },

  async setLinks(scope: RequestScope, dto: z.infer<typeof linksSchema>) {
    const branchId = requireActiveBranch(scope);
    const before = await this.forBranch(branchId);
    const all = await allConfigs();
    if (dto.slug && all.some((x) => x.branchId !== branchId && x.cfg.slug === dto.slug)) {
      throw new ConflictError(`El enlace «/w/${dto.slug}» ya lo usa otra sucursal. Elige otro.`);
    }
    if (dto.rootHome) {
      const other = all.find((x) => x.branchId !== branchId && x.cfg.rootHome);
      if (other) throw new ConflictError(`La dirección principal ya muestra la web de «${other.name}». Apágala allí primero.`);
    }
    const next: WebConfig = { ...before, slug: dto.slug, rootHome: dto.rootHome };
    await repo.save(branchId, JSON.stringify(next));
    const parts: string[] = [];
    if (before.slug !== next.slug) parts.push(`Enlace corto: ${before.slug ? `/w/${before.slug}` : 'sin enlace'} → ${next.slug ? `/w/${next.slug}` : 'sin enlace'}`);
    if (before.rootHome !== next.rootHome) parts.push(next.rootHome ? 'La dirección principal muestra esta web' : 'La dirección principal vuelve al acceso del personal');
    if (parts.length) {
      void recordActivity(scope, { activity: 'WEB_LINKS', area: 'WEB', reference: 'Web › Configuración', detail: parts.join(' · '), meta: { before: { slug: before.slug, rootHome: before.rootHome }, after: { slug: next.slug, rootHome: next.rootHome } } });
    }
    return this.get(scope);
  },

  async setPrivacy(scope: RequestScope, dto: z.infer<typeof privacySchema>) {
    const branchId = requireActiveBranch(scope);
    const before = await this.forBranch(branchId);
    if (before.privacyText === dto.text) return this.get(scope);
    const next: WebConfig = { ...before, privacyText: dto.text, privacyUpdatedAt: new Date().toISOString() };
    await repo.save(branchId, JSON.stringify(next));
    void recordActivity(scope, {
      activity: 'WEB_PRIVACY', area: 'WEB', reference: 'Web › Configuración',
      detail: dto.text ? (before.privacyText ? 'Política de privacidad actualizada' : 'Política de privacidad publicada') : 'Política de privacidad retirada de la web',
    });
    return this.get(scope);
  },

  // ── Public ──

  /** Branch of a short link (only active branches whose web is not turned off). */
  async resolveSlug(slug: string): Promise<{ branchId: string; name: string; cfg: WebConfig } | null> {
    const s = slug.trim().toLowerCase();
    if (!SLUG_RE.test(s)) return null;
    const hit = (await allConfigs()).find((x) => x.cfg.slug === s && x.active);
    return hit ? { branchId: hit.branchId, name: hit.name, cfg: hit.cfg } : null;
  },

  /** Web shown at the main address of the domain (null = the main address opens the staff login). */
  async home(): Promise<{ branchId: string; slug: string | null } | null> {
    const hit = (await allConfigs()).find((x) => x.cfg.rootHome && x.active && x.cfg.status !== 'OFF');
    return hit ? { branchId: hit.branchId, slug: hit.cfg.slug } : null;
  },

  async privacy(branchId: string) {
    const branch = await repo.branch(branchId);
    if (!branch || branch.status !== 'active') throw new NotFoundError('Hotel no encontrado');
    const c = await this.forBranch(branchId);
    if (!c.privacyText || c.status === 'OFF') throw new NotFoundError('Este hotel no tiene una política de privacidad publicada.');
    return { hotel: branch.name, text: c.privacyText, updatedAt: c.privacyUpdatedAt };
  },
};
