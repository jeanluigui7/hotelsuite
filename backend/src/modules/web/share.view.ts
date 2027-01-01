/**
 * WEB · FASE 07 — HTML of the short link (/w/<slug>). WhatsApp, Facebook and other link previewers do
 * not run JavaScript, so this small page carries the title, description and image of the web as meta
 * tags, and sends people to the real page with a one-line script. It keeps the query (utm_*) and
 * passes the external referrer as `_r`, so Estadísticas still knows where the visit came from.
 */

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** JSON for an inline script: never lets the content close the <script> element. */
const jsonForScript = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

export interface ShareView {
  title: string;
  description: string;
  imageUrl: string | null;
  shareUrl: string;
  targetPath: string;
  allowIndexing: boolean;
  nonce: string;
}

export function shareHtml(v: ShareView): string {
  const meta = [
    `<meta name="description" content="${esc(v.description)}">`,
    `<meta name="robots" content="${v.allowIndexing ? 'index, follow' : 'noindex, nofollow'}">`,
    `<link rel="canonical" href="${esc(v.shareUrl)}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:locale" content="es_PE">',
    `<meta property="og:site_name" content="${esc(v.title)}">`,
    `<meta property="og:title" content="${esc(v.title)}">`,
    `<meta property="og:description" content="${esc(v.description)}">`,
    `<meta property="og:url" content="${esc(v.shareUrl)}">`,
    ...(v.imageUrl ? [`<meta property="og:image" content="${esc(v.imageUrl)}">`, `<meta property="og:image:alt" content="${esc(v.title)}">`] : []),
    `<meta name="twitter:card" content="${v.imageUrl ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${esc(v.title)}">`,
    `<meta name="twitter:description" content="${esc(v.description)}">`,
    ...(v.imageUrl ? [`<meta name="twitter:image" content="${esc(v.imageUrl)}">`] : []),
  ].join('\n  ');
  const script = `(function(){var t=${jsonForScript(v.targetPath)};var p=new URLSearchParams(location.search);try{var h=document.referrer?new URL(document.referrer).hostname:"";if(h&&h!==location.hostname&&!p.has("_r"))p.set("_r",h);}catch(e){}var s=p.toString();location.replace(t+(s?"?"+s:"")+location.hash);})();`;
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(v.title)}</title>
  ${meta}
  <style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f1419;color:#ede8e0}a{color:#c8a15a}</style>
  <script nonce="${esc(v.nonce)}">${script}</script>
</head>
<body>
  <p><a href="${esc(v.targetPath)}">Ir a la web de ${esc(v.title)}</a></p>
</body>
</html>`;
}

export function notFoundHtml(): string {
  return `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Enlace no disponible</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f1419;color:#ede8e0;text-align:center;padding:1rem}</style></head>
<body><div><h1>Enlace no disponible</h1><p>Este enlace no existe o ya no está activo.</p></div></body>
</html>`;
}

/** Strict CSP for these pages: only the inline redirect script (by nonce) may run. */
export const shareCsp = (nonce: string): string =>
  `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
