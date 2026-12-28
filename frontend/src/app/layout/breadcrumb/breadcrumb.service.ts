import { Injectable, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

/** Path segments of a router URL (no query/fragment/matrix params), URI-decoded. */
export function urlSegments(url: string): string[] {
  return url
    .split(/[?#]/)[0]
    .split('/')
    .map((s) => s.split(';')[0])
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
}

/**
 * Readable labels for dynamic URL segments (ids) shown in the topbar breadcrumb.
 * A detail page calls `set(idSegment, 'Caja #537')` once its data is loaded; on every navigation the
 * labels whose segment is no longer part of the URL are dropped, so they never leak to other pages.
 */
@Injectable({ providedIn: 'root' })
export class BreadcrumbService {
  private readonly router = inject(Router);
  private readonly _labels = signal<Readonly<Record<string, string>>>({});
  readonly labels = this._labels.asReadonly();

  constructor() {
    // Root singleton: the subscription lives as long as the app.
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => this.prune(e.urlAfterRedirects));
  }

  /** Sets the label for a URL segment (typically a route `:id`). Empty values are ignored. */
  set(segment: string | null | undefined, label: string | null | undefined): void {
    if (!segment || !label) return;
    if (untracked(this._labels)[segment] === label) return;
    this._labels.update((m) => ({ ...m, [segment]: label }));
  }

  /** Keeps only the labels whose segment is still present in the current path. */
  private prune(url: string): void {
    const current = this._labels();
    const keys = Object.keys(current);
    if (!keys.length) return;
    const segments = new Set(urlSegments(url));
    const kept = keys.filter((k) => segments.has(k));
    if (kept.length === keys.length) return;
    const next: Record<string, string> = {};
    for (const k of kept) next[k] = current[k];
    this._labels.set(next);
  }
}
