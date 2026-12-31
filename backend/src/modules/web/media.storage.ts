import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { env } from '../../config/env';
import { ValidationError } from '../../shared/errors';

/**
 * Disk storage for the web media library (outside the database: SQL Server Express caps at 10 GB).
 * Layout: {MEDIA_DIR}/{branchId}/{assetId}/{variant}-v{version}.{ext}. File names carry the version so
 * the public URL changes on replace and browsers can cache them forever.
 */

export const MEDIA_ROOT = path.resolve(env.MEDIA_DIR);

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 40 * 1024 * 1024;
export const VIDEO_MAX_SECONDS = 60;
export const AUDIO_MAX_BYTES = 15 * 1024 * 1024;
export const AUDIO_MAX_SECONDS = 600;
export const BRANCH_QUOTA_BYTES = 3 * 1024 * 1024 * 1024;

const IMAGE_SIZES = { lg: 2400, md: 1200, sm: 480 } as const;
type ImageVariant = keyof typeof IMAGE_SIZES;
export type ImageFiles = Record<ImageVariant, string>;

export interface Variants {
  lg?: string;
  md?: string;
  sm?: string;
  video?: string;
  audio?: string;
  poster?: ImageFiles | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assetDir(branchId: string, assetId: string): string {
  // Ids come from the DB/scope, but never join untrusted segments into a path.
  if (!UUID.test(branchId) || !UUID.test(assetId)) throw new ValidationError('Identificador de archivo inválido');
  return path.join(MEDIA_ROOT, branchId, assetId);
}

/** Public path (relative to the API root) of one stored file. */
export function mediaPath(branchId: string, assetId: string, file: string): string {
  return `media/${branchId}/${assetId}/${file}`;
}

export interface ProcessedImage {
  files: ImageFiles;
  width: number;
  height: number;
  bytes: number;
}

/**
 * Validates the real content (not the extension) and writes 3 WebP sizes. EXIF metadata — including
 * the GPS position phone photos carry — is dropped; orientation is applied first.
 */
export async function storeImage(branchId: string, assetId: string, buf: Buffer, version: number, prefix = ''): Promise<ProcessedImage> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(buf, { limitInputPixels: 60_000_000 }).metadata();
  } catch {
    throw new ValidationError('El archivo no es una imagen válida');
  }
  if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) {
    throw new ValidationError('Formato de imagen no permitido. Use JPG, PNG o WebP.');
  }
  const dir = assetDir(branchId, assetId);
  await fs.mkdir(dir, { recursive: true });
  const files = {} as ImageFiles;
  let bytes = 0;
  let width = 0;
  let height = 0;
  for (const [variant, size] of Object.entries(IMAGE_SIZES) as [ImageVariant, number][]) {
    const name = `${prefix}${variant}-v${version}.webp`;
    const info = await sharp(buf, { limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: variant === 'sm' ? 72 : 80 })
      .toFile(path.join(dir, name));
    files[variant] = name;
    bytes += info.size;
    if (variant === 'lg') { width = info.width; height = info.height; }
  }
  return { files, width, height, bytes };
}

/** Reads the movie duration from the MP4 `mvhd` box (null if it cannot be found). */
function mp4Duration(buf: Buffer): number | null {
  try {
    const at = buf.indexOf('mvhd');
    if (at < 4) return null;
    // box: [size][mvhd][version:1][flags:3] then v0 → creation:4 modification:4 timescale:4 duration:4
    //                                            v1 → creation:8 modification:8 timescale:4 duration:8
    const version = buf.readUInt8(at + 4);
    if (version === 1) {
      const timescale = buf.readUInt32BE(at + 24);
      const duration = Number(buf.readBigUInt64BE(at + 28));
      return timescale ? duration / timescale : null;
    }
    const timescale = buf.readUInt32BE(at + 16);
    const duration = buf.readUInt32BE(at + 20);
    return timescale ? duration / timescale : null;
  } catch {
    return null;
  }
}

export interface StoredVideo {
  file: string;
  mime: 'video/mp4' | 'video/webm';
  bytes: number;
  durationSec: number | null;
}

/**
 * Videos are NOT re-encoded on the server (small VPS). Only web-playable containers are accepted:
 * MP4 (H.264/AV1) and WebM. iPhone .mov files and HEVC videos are rejected with a clear message
 * because most browsers cannot play them.
 */
export async function storeVideo(branchId: string, assetId: string, buf: Buffer, version: number, clientDuration: number | null): Promise<StoredVideo> {
  const isWebm = buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3;
  const brand = buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp' ? buf.toString('latin1', 8, 12) : null;
  if (!isWebm && !brand) throw new ValidationError('Formato de video no permitido. Use MP4 o WebM.');
  if (brand === 'qt  ') throw new ValidationError('Los videos .MOV (iPhone) no se reproducen en todos los navegadores. Expórtelo como MP4 (H.264).');
  if (brand) {
    const head = buf.subarray(0, Math.min(buf.length, 4 * 1024 * 1024));
    const tail = buf.subarray(Math.max(0, buf.length - 4 * 1024 * 1024));
    const hasHevc = (b: Buffer): boolean => b.includes('hvc1') || b.includes('hev1');
    if (hasHevc(head) || hasHevc(tail)) {
      throw new ValidationError('El video usa el códec HEVC (H.265), que muchos navegadores no reproducen. Expórtelo como MP4 (H.264).');
    }
  }
  const durationSec = brand ? mp4Duration(buf) ?? clientDuration : clientDuration;
  if (durationSec !== null && durationSec > VIDEO_MAX_SECONDS + 0.5) {
    throw new ValidationError(`El video dura ${Math.round(durationSec)} s; el máximo es ${VIDEO_MAX_SECONDS} s.`);
  }
  const dir = assetDir(branchId, assetId);
  await fs.mkdir(dir, { recursive: true });
  const ext = isWebm ? 'webm' : 'mp4';
  const file = `video-v${version}.${ext}`;
  await fs.writeFile(path.join(dir, file), buf);
  return { file, mime: isWebm ? 'video/webm' : 'video/mp4', bytes: buf.length, durationSec };
}

export type AudioMime = 'audio/mpeg' | 'audio/mp4' | 'audio/ogg' | 'audio/wav';

export interface StoredAudio {
  file: string;
  mime: AudioMime;
  bytes: number;
  durationSec: number | null;
}

/** WAV duration from the RIFF header (byte rate) — null if the header is not the usual PCM layout. */
function wavDuration(buf: Buffer): number | null {
  try {
    const byteRate = buf.readUInt32LE(28);
    const data = buf.indexOf('data', 12);
    if (!byteRate || data < 0) return null;
    return buf.readUInt32LE(data + 4) / byteRate;
  } catch {
    return null;
  }
}

/**
 * Audio files are stored as uploaded (no re-encoding). The real content decides the format, not the
 * extension: MP3, M4A (AAC), OGG or WAV.
 */
export async function storeAudio(branchId: string, assetId: string, buf: Buffer, version: number, clientDuration: number | null): Promise<StoredAudio> {
  const head = (a: number, b: number): string => (buf.length >= b ? buf.toString('latin1', a, b) : '');
  let mime: AudioMime | null = null;
  let ext = '';
  let duration: number | null = null;
  if (head(0, 3) === 'ID3' || (buf.length > 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) { mime = 'audio/mpeg'; ext = 'mp3'; }
  else if (head(0, 4) === 'OggS') { mime = 'audio/ogg'; ext = 'ogg'; }
  else if (head(0, 4) === 'RIFF' && head(8, 12) === 'WAVE') { mime = 'audio/wav'; ext = 'wav'; duration = wavDuration(buf); }
  else if (head(4, 8) === 'ftyp') {
    if (head(8, 12) === 'qt  ') throw new ValidationError('Formato de audio no permitido. Use MP3, M4A, OGG o WAV.');
    mime = 'audio/mp4'; ext = 'm4a'; duration = mp4Duration(buf);
  }
  if (!mime) throw new ValidationError('Formato de audio no permitido. Use MP3, M4A, OGG o WAV.');
  const durationSec = duration ?? clientDuration;
  if (durationSec !== null && durationSec > AUDIO_MAX_SECONDS + 0.5) {
    throw new ValidationError(`El audio dura ${Math.round(durationSec / 60)} min; el máximo es ${AUDIO_MAX_SECONDS / 60} min.`);
  }
  const dir = assetDir(branchId, assetId);
  await fs.mkdir(dir, { recursive: true });
  const file = `audio-v${version}.${ext}`;
  await fs.writeFile(path.join(dir, file), buf);
  return { file, mime, bytes: buf.length, durationSec };
}

/** Deletes the given files of one asset (missing files are ignored). */
export async function removeFiles(branchId: string, assetId: string, files: string[]): Promise<void> {
  const dir = assetDir(branchId, assetId);
  await Promise.all(files.map((f) => fs.rm(path.join(dir, path.basename(f)), { force: true })));
}

/** Deletes the whole folder of one asset. */
export async function removeAssetDir(branchId: string, assetId: string): Promise<void> {
  await fs.rm(assetDir(branchId, assetId), { recursive: true, force: true });
}

export function variantFiles(v: Variants): string[] {
  return [v.lg, v.md, v.sm, v.video, v.audio, v.poster?.lg, v.poster?.md, v.poster?.sm].filter((x): x is string => !!x);
}
