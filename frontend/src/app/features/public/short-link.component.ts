import { Component, Input, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { PublicApiService } from './public-api.service';

/**
 * WEB · FASE 07 — /w/<slug> inside the app. In production nginx answers /w/ with the preview page
 * (backend); this route only runs when the app itself navigates there (or without nginx, in development).
 */
@Component({
  selector: 'app-short-link',
  standalone: true,
  template: `<div class="sl">{{ missing() ? 'Este enlace no existe o ya no está activo.' : 'Abriendo la web…' }}</div>`,
  styles: [`.sl { min-height: 100vh; display: grid; place-items: center; font-family: system-ui, sans-serif; background: #0f1419; color: #ede8e0; padding: 1rem; text-align: center; }`],
})
export class ShortLinkComponent implements OnInit {
  private readonly api = inject(PublicApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  @Input() slug = '';
  readonly missing = signal(false);

  ngOnInit(): void {
    this.api.resolveSlug(this.slug).subscribe({
      next: (r) => void this.router.navigate(['/landing', r.data.branchId], {
        queryParams: this.route.snapshot.queryParams, fragment: this.route.snapshot.fragment ?? undefined, replaceUrl: true,
      }),
      error: () => this.missing.set(true),
    });
  }
}
