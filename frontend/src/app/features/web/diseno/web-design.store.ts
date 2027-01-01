import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { MessageService } from 'primeng/api';
import { Observable, firstValueFrom } from 'rxjs';
import { AuthService } from '../../../core/auth/auth.service';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type {
  BookingConfig, CatalogConfig, OffersConfig, PublicAsset, PublicBooking, PublicPromotion, PublicServices, ResolvedCatalog, SiteConfig,
} from '../site-model';
import {
  WebSiteApiService, type CatalogSource, type ImportPhotosResult, type OffersSource, type MediaFolder, type MediaItem, type MediaList, type SiteState,
} from '../services/web-site-api.service';

export interface UploadJob { id: string; name: string; progress: number; error: string | null }

const errMsg = (e: unknown, fallback: string): string =>
  (e instanceof HttpErrorResponse ? e.error?.error?.message : null) ?? fallback;

export const formatBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

const AUDIO_EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav' };
const AUDIO_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];

/** Audio file with a usable MIME type (some systems report .m4a/.wav without one). Null = not audio. */
function asAudio(file: File): File | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.type.startsWith('audio/')) return file;
  if (!file.type && AUDIO_EXT[ext]) return new File([file], file.name, { type: AUDIO_EXT[ext] });
  return null;
}

/** Reads the duration of a local audio file (null if the browser cannot tell). */
function inspectAudio(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('audio');
    const done = (d: number | null): void => { URL.revokeObjectURL(url); resolve(d); };
    const timer = setTimeout(() => done(null), 8000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => { clearTimeout(timer); done(Number.isFinite(a.duration) ? a.duration : null); };
    a.onerror = () => { clearTimeout(timer); done(null); };
    a.src = url;
  });
}

/** Reads duration/size of a local video and grabs a frame (≈1 s) as JPEG for its poster image. */
function inspectVideo(file: File): Promise<{ duration: number | null; width: number | null; height: number | null; poster: Blob | null }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let done = false;
    const finish = (r: { duration: number | null; width: number | null; height: number | null; poster: Blob | null }): void => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ duration: null, width: null, height: null, poster: null }), 8000);
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(1, (v.duration || 2) / 2);
    };
    v.onseeked = () => {
      clearTimeout(timer);
      const meta = { duration: Number.isFinite(v.duration) ? v.duration : null, width: v.videoWidth || null, height: v.videoHeight || null };
      try {
        const c = document.createElement('canvas');
        const scale = Math.min(1, 1920 / (v.videoWidth || 1920));
        c.width = Math.round((v.videoWidth || 1280) * scale);
        c.height = Math.round((v.videoHeight || 720) * scale);
        c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
        c.toBlob((b) => finish({ ...meta, poster: b }), 'image/jpeg', 0.86);
      } catch {
        finish({ ...meta, poster: null });
      }
    };
    v.onerror = () => { clearTimeout(timer); finish({ duration: null, width: null, height: null, poster: null }); };
    v.src = url;
  });
}

/**
 * State of the «Diseño y contenido» editor: server state + local draft copy (unsaved edits),
 * media library and upload jobs. Provided per editor instance.
 */
@Injectable()
export class WebDesignStore {
  private readonly api = inject(WebSiteApiService);
  private readonly messages = inject(MessageService);
  private readonly auth = inject(AuthService);

  readonly canEdit = this.auth.can('settings', 'edit');
  readonly canDelete = this.auth.can('settings', 'delete');

  readonly state = signal<SiteState | null>(null);
  readonly draft = signal<SiteConfig | null>(null);
  private readonly savedJson = signal('');
  readonly loading = signal(true);
  readonly busy = signal<'' | 'save' | 'publish' | 'discard' | 'restore'>('');

  readonly media = signal<MediaItem[]>([]);
  readonly storage = signal<MediaList['storage'] | null>(null);
  readonly limits = signal<MediaList['limits']>({
    imageMaxBytes: 10 * 1024 * 1024, videoMaxBytes: 40 * 1024 * 1024, videoMaxSeconds: 60, audioMaxBytes: 15 * 1024 * 1024, audioMaxSeconds: 600,
  });
  readonly uploads = signal<UploadJob[]>([]);

  /** Local edits not yet saved to the server draft. */
  readonly dirty = computed(() => {
    const d = this.draft();
    return !!d && JSON.stringify(d) !== this.savedJson();
  });
  /** Saved draft differs from the published page (or nothing was ever published). */
  readonly pendingPublish = computed(() => this.dirty() || !!this.state()?.hasUnpublishedChanges);
  readonly mediaById = computed(() => new Map(this.media().map((m) => [m.id, m])));
  /** Library as the public page/preview expects it. */
  readonly assetMap = computed<Record<string, PublicAsset>>(() => Object.fromEntries(this.media().map((m) => [m.id, m])));

  // ── FASE 03 · Catálogo web ──
  /** PMS data for the catalog editor (loaded on demand). */
  readonly catalogSource = signal<CatalogSource | null>(null);
  /** Draft catalog resolved with the public rule, for the preview. */
  readonly previewCatalog = signal<ResolvedCatalog | null>(null);
  /** FASE 04 · draft booking rules resolved with the public rule, for the preview. */
  readonly previewBooking = signal<PublicBooking | null>(null);
  /** FASE 05 · draft promotions/services resolved with the public rule, for the preview. */
  readonly previewPromotions = signal<PublicPromotion[] | null>(null);
  readonly previewServices = signal<PublicServices | null>(null);
  /** FASE 05 · PMS data for «Promociones y servicios» (loaded on demand). */
  readonly offersSource = signal<OffersSource | null>(null);
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private previewSeq = 0;

  /** Catalog being edited: the saved decisions, or the starting proposal (today's page) if never configured. */
  readonly catalog = computed<CatalogConfig | null>(() => {
    const d = this.draft();
    const src = this.catalogSource();
    if (!d) return null;
    if (d.catalog.initialized) return d.catalog;
    return src ? src.seed : null;
  });

  loadCatalogSource(): void {
    this.api.catalogSource().subscribe({
      next: (r) => this.catalogSource.set(r.data),
      error: (e) => this.toastError(e, 'No se pudieron cargar las categorías y habitaciones del PMS.'),
    });
  }

  /** Edits the catalog; the first edit turns the starting proposal into saved decisions. */
  updateCatalog(fn: (c: CatalogConfig) => void): void {
    const seed = this.catalogSource()?.seed;
    this.update((cfg) => {
      if (!cfg.catalog.initialized) {
        if (!seed) return;
        cfg.catalog = structuredClone(seed);
      }
      fn(cfg.catalog);
    });
  }

  /** Asks the server to resolve the draft catalog (same rule as the public page), debounced. */
  refreshPreviewCatalog(): void {
    const d = this.draft();
    if (!d) return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    const seq = ++this.previewSeq;
    this.previewTimer = setTimeout(() => {
      this.api.catalogPreview(d.catalog, d.booking, d.offers).subscribe({
        next: (r) => {
          if (seq !== this.previewSeq) return;
          this.previewCatalog.set(r.data.catalog);
          this.previewBooking.set(r.data.booking);
          this.previewPromotions.set(r.data.promotions);
          this.previewServices.set(r.data.services);
          // Files of promotions/services chosen in the draft are already in the library map.
        },
        error: (e) => this.toastError(e, 'No se pudo preparar la vista previa del catálogo.'),
      });
    }, 350);
  }

  /** FASE 05 · promotions/services being edited: saved decisions, or the starting proposal (today's page). */
  readonly offers = computed<OffersConfig | null>(() => {
    const d = this.draft();
    const src = this.offersSource();
    if (!d) return null;
    const seed = src?.seed;
    const promotions = d.offers.promotions.initialized ? d.offers.promotions : seed?.promotions;
    const services = d.offers.services.initialized ? d.offers.services : seed?.services;
    return promotions && services ? { promotions, services } : null;
  });

  loadOffersSource(): void {
    this.api.offersSource().subscribe({
      next: (r) => this.offersSource.set(r.data),
      error: (e) => this.toastError(e, 'No se pudieron cargar las promociones y servicios del PMS.'),
    });
  }

  /** Edits promotions or services; the first edit of each part turns its starting proposal into saved decisions. */
  updateOffers(part: 'promotions' | 'services', fn: (o: OffersConfig) => void): void {
    const seed = this.offersSource()?.seed;
    this.update((cfg) => {
      if (!cfg.offers.promotions.initialized && part === 'promotions') {
        if (!seed) return;
        cfg.offers.promotions = structuredClone(seed.promotions);
      }
      if (!cfg.offers.services.initialized && part === 'services') {
        if (!seed) return;
        cfg.offers.services = structuredClone(seed.services);
      }
      fn(cfg.offers);
    });
  }

  /** FASE 04 · edits the online booking rules of the draft. */
  updateBooking(fn: (b: BookingConfig) => void): void {
    this.update((cfg) => fn(cfg.booking));
  }

  /** Copies the PMS photo of each room into the library. Returns null on error. */
  async importRoomPhotos(roomIds: string[]): Promise<ImportPhotosResult | null> {
    try {
      const r = await firstValueFrom(this.api.importRoomPhotos(roomIds));
      this.loadMedia();
      return r.data;
    } catch (e) {
      this.toastError(e, 'No se pudieron importar las fotos del PMS.');
      return null;
    }
  }

  load(): void {
    this.loading.set(true);
    this.api.state().subscribe({
      next: (r) => { this.applyState(r.data); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.toastError(e, 'No se pudo cargar la configuración web.'); },
    });
    this.loadMedia();
  }

  loadMedia(): void {
    this.api.media().subscribe({
      next: (r) => { this.media.set(r.data.items); this.storage.set(r.data.storage); this.limits.set(r.data.limits); },
      error: (e) => this.toastError(e, 'No se pudo cargar la biblioteca multimedia.'),
    });
  }

  private applyState(s: SiteState): void {
    this.state.set(s);
    this.draft.set(structuredClone(s.draft));
    this.savedJson.set(JSON.stringify(s.draft));
  }

  /** Mutates a copy of the local draft (signals stay immutable). */
  update(fn: (c: SiteConfig) => void): void {
    const d = this.draft();
    if (!d || !this.canEdit) return;
    const c = structuredClone(d);
    fn(c);
    this.draft.set(c);
  }

  async save(silent = false): Promise<boolean> {
    const d = this.draft();
    const s = this.state();
    if (!d || !s) return false;
    this.busy.set('save');
    try {
      const r = await firstValueFrom(this.api.saveDraft(d, s.revision));
      this.applyState(r.data);
      if (!silent) this.messages.add({ severity: 'success', summary: 'Borrador guardado', detail: 'La página pública no cambia hasta que publiques.' });
      return true;
    } catch (e) {
      this.toastError(e, 'No se pudo guardar el borrador.');
      return false;
    } finally {
      this.busy.set('');
    }
  }

  async publish(note: string): Promise<boolean> {
    if (this.dirty() && !(await this.save(true))) return false;
    const s = this.state();
    if (!s) return false;
    this.busy.set('publish');
    try {
      const r = await firstValueFrom(this.api.publish(s.revision, note));
      this.applyState(r.data);
      this.loadMedia();
      this.messages.add({ severity: 'success', summary: 'Cambios publicados', detail: `La página web ya muestra la versión ${r.data.published?.version}.` });
      return true;
    } catch (e) {
      this.toastError(e, 'No se pudo publicar.');
      return false;
    } finally {
      this.busy.set('');
    }
  }

  async discard(): Promise<void> {
    const s = this.state();
    if (!s) return;
    this.busy.set('discard');
    try {
      const r = await firstValueFrom(this.api.discard(s.revision));
      this.applyState(r.data);
      this.loadMedia();
      this.messages.add({ severity: 'info', summary: 'Cambios descartados', detail: s.published ? 'El borrador volvió a la versión publicada.' : 'El borrador volvió a la propuesta inicial.' });
    } catch (e) {
      this.toastError(e, 'No se pudieron descartar los cambios.');
    } finally {
      this.busy.set('');
    }
  }

  async restore(publicationId: string, version: number): Promise<void> {
    const s = this.state();
    if (!s) return;
    this.busy.set('restore');
    try {
      const r = await firstValueFrom(this.api.restore(publicationId, s.revision));
      this.applyState(r.data);
      this.loadMedia();
      this.messages.add({ severity: 'info', summary: `Versión ${version} cargada en el borrador`, detail: 'Revísala y publícala para que se vea en la web.' });
    } catch (e) {
      this.toastError(e, 'No se pudo restaurar esa versión.');
    } finally {
      this.busy.set('');
    }
  }

  /** Client-side checks first (friendly messages), then upload with progress. Returns the stored item. */
  async upload(file: File, folder: MediaFolder, replaceId?: string): Promise<MediaItem | null> {
    const lim = this.limits();
    const audioFile = asAudio(file);
    if (audioFile) file = audioFile;
    const isAudio = !!audioFile;
    const isVideo = file.type.startsWith('video/');
    const isImage = file.type.startsWith('image/');
    const job: UploadJob = { id: Math.random().toString(36).slice(2), name: file.name, progress: 0, error: null };
    const fail = (msg: string): null => {
      this.messages.add({ severity: 'warn', summary: file.name, detail: msg, life: 7000 });
      return null;
    };
    if (!isVideo && !isImage && !isAudio) return fail('Solo se permiten fotografías (JPG, PNG, WebP), videos cortos (MP4, WebM) y audios (MP3, M4A, OGG, WAV).');
    if (isAudio && !AUDIO_TYPES.includes(file.type)) return fail('Formato de audio no permitido. Use MP3, M4A, OGG o WAV.');
    if (isAudio && file.size > lim.audioMaxBytes) return fail(`El audio pesa ${formatBytes(file.size)}; el máximo es ${formatBytes(lim.audioMaxBytes)}.`);
    if (isImage && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return fail('Formato de imagen no permitido. Use JPG, PNG o WebP.');
    if (isVideo && !['video/mp4', 'video/webm'].includes(file.type)) return fail('Formato de video no permitido. Use MP4 (H.264) o WebM.');
    if (isImage && file.size > lim.imageMaxBytes) return fail(`La imagen pesa ${formatBytes(file.size)}; el máximo es ${formatBytes(lim.imageMaxBytes)}.`);
    if (isVideo && file.size > lim.videoMaxBytes) return fail(`El video pesa ${formatBytes(file.size)}; el máximo es ${formatBytes(lim.videoMaxBytes)}.`);

    let extra: { duration: number | null; width: number | null; height: number | null; poster: Blob | null } = { duration: null, width: null, height: null, poster: null };
    if (isAudio) {
      const duration = await inspectAudio(file);
      if (duration && duration > lim.audioMaxSeconds + 0.5) return fail(`El audio dura ${Math.round(duration / 60)} min; el máximo es ${lim.audioMaxSeconds / 60} min.`);
      extra = { ...extra, duration };
    }
    if (isVideo) {
      extra = await inspectVideo(file);
      if (extra.duration && extra.duration > lim.videoMaxSeconds + 0.5) return fail(`El video dura ${Math.round(extra.duration)} s; el máximo es ${lim.videoMaxSeconds} s.`);
    }

    this.uploads.update((l) => [...l, job]);
    const patch = (p: Partial<UploadJob>): void => this.uploads.update((l) => l.map((j) => (j.id === job.id ? { ...j, ...p } : j)));
    try {
      const item = await new Promise<MediaItem>((resolve, reject) => {
        const obs: Observable<unknown> = this.api.upload({ file, folder, poster: extra.poster, durationSec: extra.duration, width: extra.width, height: extra.height }, replaceId);
        obs.subscribe({
          next: (ev) => {
            const e = ev as { type: HttpEventType; loaded?: number; total?: number; body?: ApiResponse<MediaItem> };
            if (e.type === HttpEventType.UploadProgress && e.total) patch({ progress: Math.round(((e.loaded ?? 0) / e.total) * 100) });
            if (e.type === HttpEventType.Response && e.body) resolve(e.body.data);
          },
          error: reject,
        });
      });
      this.uploads.update((l) => l.filter((j) => j.id !== job.id));
      this.loadMedia();
      if (replaceId && item.replacedAsNew) {
        // The draft now points to the new file: reload it so local edits stay consistent.
        this.messages.add({ severity: 'info', summary: 'Archivo reemplazado en el borrador', detail: 'La página publicada conserva el archivo anterior hasta que publiques.', life: 7000 });
        this.reloadDraftKeepingEdits(replaceId, item.id);
      }
      return item;
    } catch (e) {
      const msg = errMsg(e, 'No se pudo subir el archivo.');
      patch({ error: msg });
      setTimeout(() => this.uploads.update((l) => l.filter((j) => j.id !== job.id)), 8000);
      this.messages.add({ severity: 'error', summary: file.name, detail: msg, life: 8000 });
      return null;
    }
  }

  /** After a server-side reference rewrite: refresh state but keep the user's unsaved local edits. */
  private reloadDraftKeepingEdits(oldId: string | null, newId: string | null): void {
    const local = this.draft();
    const wasDirty = this.dirty();
    this.api.state().subscribe((r) => {
      this.state.set(r.data);
      this.savedJson.set(JSON.stringify(r.data.draft));
      if (wasDirty && local) {
        const swapped = JSON.parse(JSON.stringify(local).split(`"${oldId}"`).join(newId ? `"${newId}"` : 'null')) as SiteConfig;
        if (!newId) {
          swapped.hero.carouselAssetIds = swapped.hero.carouselAssetIds.filter(Boolean);
          for (const s of swapped.sections) s.mediaAssetIds = s.mediaAssetIds.filter(Boolean);
          for (const t of swapped.catalog.types) t.galleryAssetIds = t.galleryAssetIds.filter(Boolean);
          for (const r of swapped.catalog.rooms) r.galleryAssetIds = r.galleryAssetIds.filter(Boolean);
          // Single-file slots (promotion/service images) simply become null, which is valid.
        }
        this.draft.set(swapped);
      } else {
        this.draft.set(structuredClone(r.data.draft));
      }
    });
  }

  async rename(id: string, dto: { name?: string; folder?: MediaFolder }): Promise<void> {
    try {
      await firstValueFrom(this.api.updateMedia(id, dto));
      this.loadMedia();
      this.messages.add({ severity: 'success', summary: 'Archivo actualizado' });
    } catch (e) {
      this.toastError(e, 'No se pudo actualizar el archivo.');
    }
  }

  /** Returns 'IN_USE' when the server asks for confirmation (file used in the draft). */
  async remove(id: string, confirm: boolean): Promise<'OK' | 'IN_USE' | 'ERROR'> {
    try {
      const r = await firstValueFrom(this.api.deleteMedia(id, confirm));
      this.loadMedia();
      if (r.data.removedFromDraft.length) this.reloadDraftKeepingEdits(id, null);
      this.messages.add({ severity: 'success', summary: 'Archivo eliminado', detail: r.data.removedFromDraft.length ? 'También se quitó del borrador.' : undefined });
      return 'OK';
    } catch (e) {
      if (e instanceof HttpErrorResponse && e.error?.error?.code === 'MEDIA_IN_USE') return 'IN_USE';
      this.toastError(e, 'No se pudo eliminar el archivo.');
      return 'ERROR';
    }
  }

  toastError(e: unknown, fallback: string): void {
    this.messages.add({ severity: 'error', summary: 'Error', detail: errMsg(e, fallback), life: 8000 });
  }
}
