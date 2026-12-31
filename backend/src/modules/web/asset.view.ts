import type { MediaAsset } from '@prisma/client';
import { mediaPath, type Variants } from './media.storage';

/** Public shape of one library file, resolved to URLs (relative to the API root). */
export interface PublicAsset {
  id: string;
  kind: 'IMAGE' | 'VIDEO' | 'AUDIO';
  name: string;
  mime: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  lg: string | null;
  md: string | null;
  sm: string | null;
  video: string | null;
  audio: string | null;
  poster: { lg: string; md: string; sm: string } | null;
}

export function parseVariants(json: string): Variants {
  try {
    return JSON.parse(json) as Variants;
  } catch {
    return {};
  }
}

export function toPublicAsset(a: MediaAsset): PublicAsset {
  const v = parseVariants(a.variantsJson);
  const p = (f?: string): string | null => (f ? mediaPath(a.branchId, a.id, f) : null);
  return {
    id: a.id,
    kind: a.kind === 'VIDEO' || a.kind === 'AUDIO' ? a.kind : 'IMAGE',
    name: a.name,
    mime: a.mimeType,
    width: a.width,
    height: a.height,
    durationSec: a.durationSec,
    lg: p(v.lg), md: p(v.md), sm: p(v.sm), video: p(v.video), audio: p(v.audio),
    poster: v.poster ? { lg: p(v.poster.lg)!, md: p(v.poster.md)!, sm: p(v.poster.sm)! } : null,
  };
}
