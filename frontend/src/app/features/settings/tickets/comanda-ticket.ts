/**
 * Plantilla FIJA de comanda RIZZOS (ticketera térmica 80 mm).
 *
 * Genera el HTML autocontenido de una comanda informativa (no tributaria) entregada al huésped.
 * Reutilizable por la vista previa de Configuración → Tickets y, más adelante, por el flujo de
 * impresión (navegador / QZ Tray). NO decide cuándo se imprime — eso es la capa Automatizaciones.
 *
 * Bienvenida y Renovación comparten este formato completo; la Renovación añade la marca de
 * renovación y usa la NUEVA hora límite y el NUEVO voucher. El Voucher Wi-Fi es una variante
 * reducida (solo el bloque de red/código).
 */

export type ComandaKind = 'BIENVENIDA' | 'RENOVACION' | 'TIEMPO_EXTRA' | 'VOUCHER_WIFI';

export interface ComandaIdentity {
  tradeName: string; // p. ej. "RIZZOS"
  subtitle?: string; // p. ej. "HOSPEDAJE"
  address: string; // dirección completa
  cityLine?: string; // "TRUJILLO - TRUJILLO - LA LIBERTAD"
  landline?: string; // "(044) 278045"
  mobile?: string; // "991 139 349"
  logoUrl?: string | null; // data URL o URL del logo (opcional)
}

export interface ComandaData {
  room: string; // "202"
  stayLabel: string; // "DIA HOTELERO"
  persons?: number; // 2
  checkinAt: string; // "01/09/2026 20:38" (ya formateado)
  checkoutNote: string; // "TARIFA DÍA HOTELERO CULMINA A LAS 12:00 P.M."
  wifiSsid: string; // "RIZZOS HOSPEDAJE"
  wifiCode: string; // "f6FWMw"
  wifiValidity?: string; // "Vigencia: 12h" (usado sobre todo en renovación/voucher)
  services?: boolean; // mostrar bloque Netflix/Prime/Room Service (default true)
  renewalNote?: string; // mensaje específico de renovación
}

/** Datos del bloque opcional «Fidelización» (Club RIZZOS). */
export interface ComandaLoyaltyFields {
  tier: boolean; previousBalance: boolean; earned: boolean; used: boolean; balance: boolean; equivalence: boolean;
}
export interface ComandaLoyaltyData {
  tier: string; previousBalance: number; earned: number; used: number; balance: number; equivalence: string;
}
/**
 * Bloque Fidelización. PREPARADO: hoy solo lo usa la vista previa de Configuración → Tickets.
 * La impresión real (check-in) no lo pasa, así que su salida no cambia.
 */
export interface ComandaLoyalty { fields: ComandaLoyaltyFields; data: ComandaLoyaltyData }

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Marco/estilos comunes de la ticketera de 80 mm. */
function frame(inner: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff; }
    .t { width: 72mm; margin: 0 auto; padding: 2mm 3mm 3mm; color: #000;
         font-family: "Consolas", "Menlo", "Courier New", monospace; font-size: 11px; line-height: 1.2; }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .sep { border: 0; border-top: 1px dashed #555; margin: 4px 0; }
    .sep-dot { border: 0; border-top: 1px dotted #444; margin: 4px 0; }
    .brand { text-align: center; margin-bottom: 3px; }
    .brand .logo { max-width: 40mm; max-height: 14mm; display: block; margin: 0 auto 2px; }
    .brand .name { font-weight: 800; font-size: 17px; letter-spacing: 1px; }
    .brand .sub { font-weight: 600; font-size: 11px; letter-spacing: 4px; color: #222; }
    .hl { text-align: center; font-weight: 700; }
    .muted { color: #222; }
    .big { font-size: 13px; font-weight: 800; text-align: center; letter-spacing: 1px; margin: 1px 0; }
    .row { text-align: center; }
    .code { font-family: "Consolas", monospace; font-weight: 800; font-size: 14px; letter-spacing: 1px; }
    .services { display: flex; justify-content: center; gap: 12px; font-weight: 600; }
    .legal { text-align: center; font-size: 10px; color: #222; line-height: 1.15; }
    .badge { text-align: center; font-weight: 800; letter-spacing: 2px; border: 1px solid #000; border-radius: 3px; padding: 2px 0; margin: 0 0 4px; }
    .small { font-size: 10px; }
  </style></head><body><div class="t">${inner}</div></body></html>`;
}

function brand(id: ComandaIdentity): string {
  // Si hay logo cargado (data URL desde Configuración → Hotel), es el wordmark: se muestra solo el
  // logo. Sin logo (p. ej. la vista de muestra) se usa el nombre + subtítulo en texto.
  if (id.logoUrl) return `<div class="brand"><img class="logo" src="${esc(id.logoUrl)}" alt=""></div>`;
  return `<div class="brand"><div class="name">${esc(id.tradeName)}</div>${
    id.subtitle ? `<div class="sub">${esc(id.subtitle)}</div>` : ''
  }</div>`;
}

/** Bloque de identidad del pie: dirección + ciudad + teléfonos. */
function footerIdentity(id: ComandaIdentity): string {
  const phones = [
    id.landline ? `&#9743; ${esc(id.landline)}` : '',
    id.mobile ? `&#128241; ${esc(id.mobile)}` : '',
  ].filter(Boolean).join(' &nbsp;|&nbsp; ');
  return `
    <div class="legal">${esc(id.address)}</div>
    ${id.cityLine ? `<div class="legal">${esc(id.cityLine)}</div>` : ''}
    ${phones ? `<div class="legal" style="margin-top:4px">${phones}</div>` : ''}`;
}

/** Aviso legal (no tributario). */
function legalLine(): string {
  return `
    <div class="legal bold" style="margin-top:4px">ESTE TICKET NO ES BOLETA NI FACTURA</div>
    <div class="legal">Solicítela en recepción.</div>`;
}

/** Pie completo de bienvenida: no-devolución + identidad + legal. */
function footer(id: ComandaIdentity): string {
  return `
    <div class="center bold small">Servicios y productos no sujetos a devolución.</div>
    <hr class="sep-dot">
    ${footerIdentity(id)}
    ${legalLine()}`;
}

function servicesBlock(): string {
  return `
    <hr class="sep">
    <div class="services"><span>&#128250; Netflix</span><span>&#9654; Amazon Prime</span></div>
    <hr class="sep">
    <div class="center bold">&#9743; ROOM SERVICE 24 HORAS</div>
    <div class="center">Levante el INTERCOMUNICADOR</div>
    <div class="center muted small">Para consultas, productos y ayuda</div>`;
}

function wifiBlock(d: ComandaData, gratis = true): string {
  return `
    <div class="big">${gratis ? 'WIFI GRATIS' : 'WIFI'}</div>
    <div class="row" style="margin-top:3px">Red: <span class="bold">${esc(d.wifiSsid)}</span></div>
    <div class="row" style="margin-top:4px">Código: <span class="code">${esc(d.wifiCode)}</span></div>
    ${d.wifiValidity ? `<div class="row muted small" style="margin-top:4px">${esc(d.wifiValidity)}</div>` : ''}`;
}

const pts = (n: number): string => n.toLocaleString('en-US');

function loyaltyBlock(l: ComandaLoyalty | null | undefined): string {
  if (!l) return '';
  const f = l.fields;
  const rows = [
    f.tier ? `<div class="row">Nivel: <span class="bold">${esc(l.data.tier)}</span></div>` : '',
    f.previousBalance ? `<div class="row">Saldo anterior: ${pts(l.data.previousBalance)} pts</div>` : '',
    f.earned ? `<div class="row">Puntos ganados: <span class="bold">+${pts(l.data.earned)}</span></div>` : '',
    f.used ? `<div class="row">Puntos utilizados: -${pts(l.data.used)}</div>` : '',
    f.balance ? `<div class="row bold">Saldo disponible: ${pts(l.data.balance)} pts</div>` : '',
    f.equivalence ? `<div class="row muted small">Equivale a ${esc(l.data.equivalence)}</div>` : '',
  ].filter(Boolean);
  if (!rows.length) return '';
  return `<hr class="sep"><div class="big">CLUB RIZZOS</div>${rows.join('')}`;
}

/** Datos de muestra del bloque Fidelización (vista previa). */
export const SAMPLE_LOYALTY_DATA: ComandaLoyaltyData = {
  tier: 'PLATA', previousBalance: 1330, earned: 120, used: 0, balance: 1450, equivalence: 'S/ 14.50',
};

/**
 * Construye el HTML de una comanda según su tipo. `loyalty` es opcional (bloque Fidelización):
 * sin él, la comanda sale exactamente igual que antes.
 */
export function buildComandaTicket(kind: ComandaKind, id: ComandaIdentity, d: ComandaData, loyalty?: ComandaLoyalty | null): string {
  // Voucher Wi-Fi: comanda reducida = marca + WIFI GRATIS (Red/Código/Tiempo) + identidad del pie.
  if (kind === 'VOUCHER_WIFI') {
    return frame(`
      ${brand(id)}
      <hr class="sep">
      <div class="big">WIFI GRATIS</div>
      <div class="row" style="margin-top:5px">Red: <span class="bold">${esc(d.wifiSsid)}</span></div>
      <div class="row" style="margin-top:4px">Código: <span class="code">${esc(d.wifiCode)}</span></div>
      ${d.wifiValidity ? `<div class="row" style="margin-top:4px">Tiempo: <span class="bold">${esc(d.wifiValidity)}</span></div>` : ''}
      <hr class="sep">
      ${footerIdentity(id)}
      ${legalLine()}`);
  }

  // Renovación y Tiempo extra: comanda COMPACTA = marca + badge + habitación + nueva hora límite +
  // BLOQUE WIFI, sin el bloque de servicios (Netflix/Prime/Room Service). El WiFi de renovación sale
  // del voucher asignado (pernocta); el de tiempo extra, de un voucher PERSONALIZADO.
  if (kind === 'RENOVACION' || kind === 'TIEMPO_EXTRA') {
    const badge = kind === 'RENOVACION' ? 'RENOVACIÓN' : 'TIEMPO EXTRA';
    return frame(`
      ${brand(id)}
      <div class="badge">${badge}</div>
      <hr class="sep">
      <div class="hl">HABITACIÓN: ${esc(d.room)}</div>
      ${d.renewalNote ? `<div class="center small bold" style="margin-top:4px">${esc(d.renewalNote)}</div>` : ''}
      <hr class="sep">
      ${wifiBlock(d, true)}
      ${loyaltyBlock(loyalty)}
      <hr class="sep">
      ${footer(id)}`);
  }

  const personsTxt = d.persons ? ` - ${d.persons} PERSONA${d.persons === 1 ? '' : 'S'}` : '';
  const showServices = d.services !== false;

  const head = `
    ${brand(id)}
    <hr class="sep">
    <div class="hl">HABITACIÓN: ${esc(d.room)} - ${esc(d.stayLabel)}${personsTxt}</div>
    <div class="center" style="margin-top:4px">${esc(d.checkinAt)}</div>
    <div class="center small muted" style="margin-top:2px">${esc(d.checkoutNote)}</div>
    <hr class="sep">
    ${wifiBlock(d, true)}`;

  return frame(`${head}${showServices ? servicesBlock() : ''}${loyaltyBlock(loyalty)}<hr class="sep">${footer(id)}`);
}

/** Datos de muestra fieles a la imagen de referencia (para la vista previa). */
export const SAMPLE_IDENTITY: ComandaIdentity = {
  tradeName: 'RIZZOS',
  subtitle: 'HOSPEDAJE',
  address: 'CAL. MANUEL SEOANE 119 URB. ALTO MOCHICA SC. 2',
  cityLine: 'TRUJILLO - TRUJILLO - LA LIBERTAD',
  landline: '(044) 278045',
  mobile: '991 139 349',
};

/** Mapea la identidad de la sucursal (Configuración → Hotel) al formato de la comanda. */
export function identityFromBranch(b: {
  name?: string; landline?: string; phone?: string; mobile?: string; address?: string; logoUrl?: string;
} | null | undefined): ComandaIdentity {
  if (!b || (!b.name && !b.logoUrl && !b.address)) return SAMPLE_IDENTITY;
  return {
    tradeName: b.name || SAMPLE_IDENTITY.tradeName,
    subtitle: undefined,
    address: b.address || '',
    landline: b.landline || b.phone || '',
    mobile: b.mobile || '',
    logoUrl: b.logoUrl || null,
  };
}

export function sampleComandaData(kind: ComandaKind): ComandaData {
  const base: ComandaData = {
    room: '202',
    stayLabel: 'DIA HOTELERO',
    persons: 2,
    checkinAt: '01/09/2026 20:38',
    checkoutNote: 'TARIFA DÍA HOTELERO CULMINA A LAS 12:00 P.M.',
    wifiSsid: 'RIZZOS HOSPEDAJE',
    wifiCode: 'f6FWMw',
  };
  if (kind === 'RENOVACION') {
    return {
      ...base,
      renewalNote: 'Estadía renovada - nueva hora límite 12:00 P.M.',
      wifiCode: 'K9pLm2',
      wifiValidity: 'Vigencia del nuevo voucher: 24 h',
    };
  }
  if (kind === 'TIEMPO_EXTRA') {
    // WiFi tomado de un voucher PERSONALIZADO (tiempo/precio editable).
    return {
      ...base,
      renewalNote: 'Tiempo extra - nueva hora límite 02:00 P.M.',
      wifiCode: 'X7pQ2a',
      wifiValidity: 'Tiempo del voucher: 3 h',
    };
  }
  if (kind === 'VOUCHER_WIFI') {
    return { ...base, wifiSsid: 'RIZZOS', wifiCode: '123456', wifiValidity: '5 minutos' };
  }
  return base;
}
