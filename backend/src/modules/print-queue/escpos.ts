/**
 * ESC/POS document builder (pure, no dependencies). Turns a small document model into the raw
 * bytes a thermal receipt printer understands (tested target: Epson TM-T20III, 80 mm).
 *
 * Text is encoded in Windows-1252 (ESC t 16), which covers Spanish (á é í ó ú ñ ¿ ¡ °).
 * Any character outside the code page is printed as '?'.
 */

export type TicketLine =
  | { t: 'text'; text: string; align?: 'left' | 'center' | 'right'; bold?: boolean; size?: 1 | 2 }
  | { t: 'kv'; left: string; right: string; bold?: boolean }
  | { t: 'sep'; char?: string }
  | { t: 'feed'; lines?: number }
  | { t: 'qr'; data: string; size?: number };

export interface TicketDoc {
  lines: TicketLine[];
  /** 80 mm → 48 columns (font A); 58 mm → 32 columns. */
  paper?: '80' | '58';
  cut?: boolean;
  copies?: number;
}

const ESC = 0x1b;
const GS = 0x1d;

/** Windows-1252 bytes for the 0x80–0x9F block (the rest of Latin-1 maps 1:1). */
const CP1252_EXTRA: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89,
  'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

export function encodeCp1252(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 0x3f;
    if (code === 0x0a || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out.push(code);
    else if (CP1252_EXTRA[ch] !== undefined) out.push(CP1252_EXTRA[ch]);
    else out.push(0x3f); // '?'
  }
  return out;
}

export function columnsFor(paper: '80' | '58' = '80'): number {
  return paper === '58' ? 32 : 48;
}

/** Word-wraps a text to the given width (hard-cuts words longer than the line). */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > width) {
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, width));
        w = w.slice(width);
      }
      if (!line) line = w;
      else if (line.length + 1 + w.length <= width) line += ' ' + w;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

/** Renders the document into raw ESC/POS bytes. */
export function renderEscPos(doc: TicketDoc): Buffer {
  const cols = columnsFor(doc.paper);
  const b: number[] = [];
  const push = (...xs: number[]): void => { b.push(...xs); };

  push(ESC, 0x40); // initialize
  push(ESC, 0x74, 16); // code page WPC1252

  for (const line of doc.lines) {
    switch (line.t) {
      case 'text': {
        const size = line.size ?? 1;
        const width = Math.floor(cols / size);
        push(ESC, 0x61, line.align === 'center' ? 1 : line.align === 'right' ? 2 : 0);
        push(ESC, 0x45, line.bold ? 1 : 0);
        push(GS, 0x21, size === 2 ? 0x11 : 0x00);
        for (const l of wrap(line.text, width)) { b.push(...encodeCp1252(l)); push(0x0a); }
        push(GS, 0x21, 0x00, ESC, 0x45, 0, ESC, 0x61, 0);
        break;
      }
      case 'kv': {
        const right = line.right.slice(0, cols);
        const room = Math.max(1, cols - right.length - 1);
        const leftLines = wrap(line.left, room);
        push(ESC, 0x45, line.bold ? 1 : 0);
        leftLines.forEach((l, i) => {
          const isLast = i === leftLines.length - 1;
          const text = isLast ? l + ' '.repeat(Math.max(1, cols - l.length - right.length)) + right : l;
          b.push(...encodeCp1252(text));
          push(0x0a);
        });
        push(ESC, 0x45, 0);
        break;
      }
      case 'sep':
        b.push(...encodeCp1252((line.char ?? '-').repeat(cols)));
        push(0x0a);
        break;
      case 'feed':
        push(ESC, 0x64, Math.min(10, Math.max(1, line.lines ?? 1)));
        break;
      case 'qr': {
        const data = encodeCp1252(line.data);
        const len = data.length + 3;
        push(ESC, 0x61, 1);
        push(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00); // model 2
        push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, Math.min(16, Math.max(1, line.size ?? 6))); // module size
        push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31); // error correction M
        push(GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...data); // store
        push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // print
        push(0x0a, ESC, 0x61, 0);
        break;
      }
    }
  }

  if (doc.cut !== false) push(GS, 0x56, 66, 3); // feed 3 lines + partial cut
  else push(ESC, 0x64, 4);

  const one = Buffer.from(b);
  const copies = Math.min(5, Math.max(1, doc.copies ?? 1));
  return copies === 1 ? one : Buffer.concat(Array.from({ length: copies }, () => one));
}
