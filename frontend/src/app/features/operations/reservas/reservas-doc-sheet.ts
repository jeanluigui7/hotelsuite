/**
 * FASE 2 · Bloque F · utilidades compartidas de los documentos imprimibles de Reservas
 * (Confirmación de reserva y Constancia de abono).
 *
 * `DOC_SHEET_CSS` es la ÚNICA fuente de estilos de la hoja: se usa en la vista previa (styles del
 * componente) y dentro del iframe de impresión, así lo que se ve es lo que se imprime.
 */

/** Leyenda obligatoria: estos documentos no son comprobantes de pago (no hay emisión SUNAT). */
export const LEYENDA_NO_TRIBUTARIO = 'Este documento no es un comprobante de pago tributario.';

/** Estilos de la hoja (vista previa + impresión). Todo bajo `.doc-sheet` para no afectar la app. */
export const DOC_SHEET_CSS = `
  .doc-sheet { background: #ffffff; color: #1a1a2e; width: 720px; max-width: 100%; padding: 2.2rem 2.4rem;
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.35); font-size: 13px; line-height: 1.45; box-sizing: border-box; }
  .doc-sheet * { box-sizing: border-box; }
  .doc-sheet.ticket { width: 320px; padding: 1.1rem 0.9rem; font-size: 11.5px; }
  .doc-sheet h1, .doc-sheet h2, .doc-sheet h3, .doc-sheet h4 { color: #111; }
  .doc-sheet p { margin: 0 0 4px; }
  .doc-sheet .muted { color: #5b5b6b; }
  .doc-sheet .small { font-size: 0.85em; }
  .doc-sheet .right { text-align: right; }
  .doc-sheet .nowrap { white-space: nowrap; }
  .doc-sheet .doc-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px;
    border-bottom: 2px solid #1a1a2e; padding-bottom: 10px; }
  .doc-sheet.ticket .doc-top { flex-direction: column; align-items: center; text-align: center; gap: 6px; }
  .doc-sheet .brand { display: flex; gap: 12px; align-items: center; }
  .doc-sheet.ticket .brand { flex-direction: column; gap: 4px; }
  .doc-sheet .brand .logo { max-height: 56px; max-width: 120px; object-fit: contain; }
  .doc-sheet .brand h2 { margin: 0 0 2px; font-size: 16px; }
  .doc-sheet .doc-meta { text-align: right; }
  .doc-sheet.ticket .doc-meta { text-align: center; }
  .doc-sheet .doc-meta .code { font-size: 18px; font-weight: 800; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .doc-sheet .badge { display: inline-block; border: 1px solid #1a1a2e; border-radius: 6px; padding: 2px 8px;
    font-size: 10.5px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
  .doc-sheet .badge.ok { border-color: #15803d; color: #15803d; background: #f0fdf4; }
  .doc-sheet .badge.warn { border-color: #b45309; color: #b45309; background: #fffbeb; }
  .doc-sheet .badge.danger { border-color: #b91c1c; color: #b91c1c; background: #fef2f2; }
  .doc-sheet .badge.info { border-color: #1d4ed8; color: #1d4ed8; background: #eff6ff; }
  .doc-sheet .doc-title { font-size: 19px; margin: 12px 0 8px; text-align: center; border-top: 2px solid #111;
    border-bottom: 2px solid #111; padding: 6px 0; }
  .doc-sheet.ticket .doc-title { font-size: 15px; }
  .doc-sheet .doc-title.pending { border-style: dashed; color: #92400e; }
  .doc-sheet .doc-title.closed { border-style: dashed; color: #7f1d1d; }
  .doc-sheet .state { border-radius: 8px; padding: 8px 12px; margin: 6px 0 10px; font-size: 12px; border: 1px solid; }
  .doc-sheet .state.ok { background: #f0fdf4; border-color: #86efac; }
  .doc-sheet .state.warn { background: #fffbeb; border-color: #fcd34d; }
  .doc-sheet .state.pending { background: #fff7ed; border-color: #fdba74; }
  .doc-sheet .state.danger { background: #fef2f2; border-color: #fca5a5; }
  .doc-sheet .state.info { background: #eff6ff; border-color: #93c5fd; }
  .doc-sheet h3 { font-size: 12.5px; margin: 12px 0 4px; text-transform: uppercase; letter-spacing: .04em;
    border-bottom: 1px solid #e2e2ee; padding-bottom: 2px; }
  .doc-sheet .doc-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .doc-sheet.ticket .doc-cols { grid-template-columns: 1fr; gap: 0; }
  .doc-sheet .kv { display: flex; justify-content: space-between; gap: 10px; padding: 2px 0; }
  .doc-sheet .kv > span:first-child { color: #5b5b6b; }
  .doc-sheet .kv > b, .doc-sheet .kv > span:last-child { text-align: right; }
  .doc-sheet table { width: 100%; border-collapse: collapse; margin: 4px 0; }
  .doc-sheet th, .doc-sheet td { padding: 4px 6px; border-bottom: 1px solid #e2e2ee; text-align: left; font-size: 0.92em; vertical-align: top; }
  .doc-sheet th { background: #f4f4fb; font-size: 0.8em; text-transform: uppercase; letter-spacing: .03em; }
  .doc-sheet.ticket th, .doc-sheet.ticket td { padding: 3px 2px; }
  .doc-sheet.ticket .hide-t { display: none; }
  .doc-sheet .room { border: 1px solid #e2e2ee; border-radius: 8px; padding: 6px 10px; margin: 6px 0; break-inside: avoid; }
  .doc-sheet .room-head { display: flex; justify-content: space-between; gap: 8px; font-weight: 700; }
  .doc-sheet .room .line { margin: 2px 0; }
  .doc-sheet .totals { margin-top: 6px; }
  .doc-sheet .totals .kv { padding: 3px 0; }
  .doc-sheet .totals .grand { font-weight: 800; border-top: 2px solid #1a1a2e; margin-top: 4px; padding-top: 5px; font-size: 1.08em; }
  .doc-sheet .amount { font-size: 22px; font-weight: 800; text-align: center; margin: 8px 0; font-variant-numeric: tabular-nums; }
  .doc-sheet .cond { margin: 4px 0; padding-left: 16px; }
  .doc-sheet .cond li { margin: 2px 0; white-space: pre-line; }
  .doc-sheet .pre { white-space: pre-line; }
  .doc-sheet .legend { margin-top: 12px; text-align: center; font-weight: 700; font-size: 11.5px; border: 1px dashed #1a1a2e;
    border-radius: 6px; padding: 5px 8px; }
  .doc-sheet .doc-foot { margin-top: 10px; border-top: 1px dashed #bbb; padding-top: 6px; text-align: center; font-size: 10.5px; color: #666; white-space: pre-line; }
  .doc-sheet .void { color: #b91c1c; font-weight: 800; text-align: center; letter-spacing: .1em; border: 2px solid #b91c1c; border-radius: 6px; padding: 4px; margin: 6px 0; }
`;

/** Overrides solo para la impresión (sin sombra/padding: los márgenes los da @page). */
const PRINT_ONLY_CSS = `
  body { margin: 0; font-family: 'Segoe UI', Roboto, Arial, sans-serif; }
  .doc-sheet, .doc-sheet.ticket { box-shadow: none; padding: 0; width: 100%; max-width: none; }
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/**
 * Imprime una hoja vía un iframe aislado (no popup, no lo bloquea el navegador) y abre el diálogo
 * del navegador, donde se puede imprimir o «Guardar como PDF». @page según el formato (A4 o 80 mm).
 */
export function printDocSheet(el: HTMLElement | null | undefined, formato: 'A4' | 'TICKET', title: string): void {
  if (!el) return;
  const page = formato === 'TICKET' ? '@page { size: 80mm auto; margin: 4mm; }' : '@page { size: A4; margin: 14mm; }';
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(iframe);
  const cleanup = (): void => { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); };
  iframe.onload = (): void => {
    const win = iframe.contentWindow;
    if (!win) { cleanup(); return; }
    win.onafterprint = (): void => { setTimeout(cleanup, 100); };
    win.focus();
    win.print();
    setTimeout(cleanup, 60_000);
  };
  const doc = iframe.contentWindow?.document;
  if (!doc) { cleanup(); return; }
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${DOC_SHEET_CSS}${PRINT_ONLY_CSS}${page}</style></head><body>${el.outerHTML}</body></html>`);
  doc.close();
}

const LIMA_FMT = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

/** Fecha y hora DD/MM/AAAA HH:mm en hora de Lima (independiente de la zona del navegador). '—' si no hay fecha. */
export function fechaLima(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const parts: Record<string, string> = {};
  for (const p of LIMA_FMT.formatToParts(d)) parts[p.type] = p.value;
  const hour = parts['hour'] === '24' ? '00' : parts['hour'];
  return `${parts['day']}/${parts['month']}/${parts['year']} ${hour}:${parts['minute']}`;
}

/** Importe con 2 decimales y separador de miles (es-PE). */
export function importe(n: number | null | undefined): string {
  return (Number(n) || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
