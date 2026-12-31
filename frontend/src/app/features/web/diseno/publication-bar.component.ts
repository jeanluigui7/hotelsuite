import { Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { PrimeTemplate } from 'primeng/api';
import { WebSiteApiService, type SitePublication } from '../services/web-site-api.service';
import { WebDesignStore } from './web-design.store';

/**
 * Draft / publication bar shared by «Diseño y contenido» and «Catálogo web»: both edit the SAME draft
 * of the public web, so one «Publicar cambios» publishes design and catalog together.
 */
@Component({
  selector: 'app-publication-bar',
  standalone: true,
  imports: [DatePipe, FormsModule, DialogModule, ButtonModule, PrimeTemplate],
  template: `
    @if (store.state(); as st) {
      <div class="pubbar" role="region" aria-label="Estado de publicación">
        <div class="status">
          @if (store.dirty()) {
            <span class="dot warn"></span><div><strong>Cambios sin guardar</strong><small>Guarda el borrador para no perderlos.</small></div>
          } @else if (st.hasUnpublishedChanges) {
            <span class="dot info"></span><div><strong>Borrador guardado, sin publicar</strong><small>Guardado {{ st.draftUpdatedAt | date: 'dd/MM/yyyy HH:mm' }}{{ st.draftUpdatedBy ? ' por ' + st.draftUpdatedBy : '' }}</small></div>
          } @else {
            <span class="dot ok"></span><div><strong>Todo publicado</strong><small>La web muestra el borrador actual.</small></div>
          }
          <div class="pubinfo">
            @if (st.published; as p) {
              <span class="pill ok">Publicado v{{ p.version }}</span><small>{{ p.at | date: 'dd/MM/yyyy HH:mm' }}{{ p.by ? ' · ' + p.by : '' }}</small>
            } @else {
              <span class="pill">Nunca publicado</span><small>La web se ve como antes de estas fases.</small>
            }
          </div>
        </div>
        <div class="acts">
          <button type="button" class="btn-lite" (click)="preview.emit('desktop')"><i class="pi pi-eye"></i> {{ previewLabel }}</button>
          @if (store.canEdit) {
            <button type="button" class="btn-lite" [disabled]="!store.dirty() || !!store.busy()" (click)="store.save()"><i class="pi" [class.pi-save]="store.busy() !== 'save'" [class.pi-spin]="store.busy() === 'save'" [class.pi-spinner]="store.busy() === 'save'"></i> Guardar borrador</button>
            <button type="button" class="btn-lite" [disabled]="!!store.busy() || (!store.dirty() && !st.hasUnpublishedChanges)" (click)="confirm.set('discard')"><i class="pi pi-undo"></i> Descartar cambios</button>
            <button type="button" class="btn-lite" [disabled]="!!store.busy()" (click)="openHistory()"><i class="pi pi-history"></i> Restaurar</button>
            <p-button label="Publicar cambios" icon="pi pi-send" [disabled]="!store.pendingPublish() || !!store.busy()" [loading]="store.busy() === 'publish'" (onClick)="confirm.set('publish')" />
          }
        </div>
      </div>
      @if (!store.canEdit) {
        <p class="ro"><i class="pi pi-lock"></i> Solo lectura: tu perfil puede ver la configuración web pero no modificarla.</p>
      }
    }

    @if (confirm() === 'publish') {
      <p-dialog [visible]="true" (visibleChange)="$event || confirm.set(null)" [modal]="true" [draggable]="false" header="Publicar cambios" [style]="{ width: '32rem', maxWidth: '96vw' }">
        <p>La página web pública mostrará {{ store.dirty() ? 'el borrador con tus cambios (se guardará primero)' : 'el borrador guardado' }}: diseño, contenido y catálogo. Quedará registrado con tu usuario y la fecha.</p>
        <div class="field"><label for="pn">Nota de la publicación (opcional)</label><input id="pn" class="inp" maxlength="300" placeholder="Ej.: Nuevas fotos de las suites" [(ngModel)]="note" /></div>
        <ng-template pTemplate="footer">
          <p-button label="Cancelar" [text]="true" (onClick)="confirm.set(null)" />
          <p-button label="Publicar" icon="pi pi-send" [loading]="store.busy() === 'publish' || store.busy() === 'save'" (onClick)="doPublish()" />
        </ng-template>
      </p-dialog>
    }
    @if (confirm() === 'discard') {
      <p-dialog [visible]="true" (visibleChange)="$event || confirm.set(null)" [modal]="true" [draggable]="false" header="Descartar cambios" [style]="{ width: '30rem', maxWidth: '96vw' }">
        <p>{{ store.state()?.published ? 'El borrador volverá a ser igual a la versión publicada' : 'El borrador volverá a la propuesta inicial' }}. Se perderán los cambios no publicados{{ store.dirty() ? ', incluidos los que aún no guardaste' : '' }}.</p>
        <ng-template pTemplate="footer">
          <p-button label="Cancelar" [text]="true" (onClick)="confirm.set(null)" />
          <p-button label="Descartar" icon="pi pi-undo" severity="danger" [loading]="store.busy() === 'discard'" (onClick)="doDiscard()" />
        </ng-template>
      </p-dialog>
    }
    @if (history(); as list) {
      <p-dialog [visible]="true" (visibleChange)="$event || history.set(null)" [modal]="true" [draggable]="false" header="Restaurar una versión publicada" [style]="{ width: '40rem', maxWidth: '96vw' }">
        <p class="hint"><i class="pi pi-info-circle"></i><span>La versión elegida se carga en el <b>borrador</b>; la página pública no cambia hasta que publiques.{{ store.dirty() ? ' Tus cambios sin guardar se perderán.' : '' }}</span></p>
        <ul class="hist">
          @for (p of list; track p.id; let first = $first) {
            <li>
              <div><strong>Versión {{ p.version }}</strong>@if (first) { <span class="pill ok">En la web</span> }
                <small>{{ p.publishedAt | date: 'dd/MM/yyyy HH:mm' }} · {{ p.publishedBy || '—' }}{{ p.note ? ' · ' + p.note : '' }}</small></div>
              <button type="button" class="btn-lite" [disabled]="!!store.busy()" (click)="doRestore(p)"><i class="pi pi-replay"></i> Cargar en el borrador</button>
            </li>
          } @empty { <li class="muted">Todavía no hay publicaciones.</li> }
        </ul>
      </p-dialog>
    }
  `,
  styles: [`
    .pubbar { position: sticky; top: 0; z-index: 5; display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; background: var(--p-content-background, #1f1f23); border: 1px solid var(--p-content-border-color, #2b2b30); border-radius: 12px; padding: 0.75rem 1rem; margin-bottom: 1rem; box-shadow: 0 6px 18px rgba(0,0,0,0.12); }
    .status { display: flex; align-items: center; gap: 0.7rem; flex-wrap: wrap; }
    .status strong { display: block; font-size: 0.9rem; }
    .status small { color: var(--p-text-muted-color, #a1a1aa); font-size: 0.76rem; }
    .dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
    .dot.warn { background: #f59e0b; box-shadow: 0 0 0 4px rgba(245,158,11,0.18); }
    .dot.info { background: #0ea5e9; box-shadow: 0 0 0 4px rgba(14,165,233,0.18); }
    .dot.ok { background: #10b981; box-shadow: 0 0 0 4px rgba(16,185,129,0.18); }
    .pubinfo { display: flex; align-items: center; gap: 0.45rem; padding-left: 0.9rem; border-left: 1px solid var(--p-content-border-color, #3f3f46); }
    .acts { display: flex; gap: 0.45rem; flex-wrap: wrap; align-items: center; }
    .ro { font-size: 0.82rem; color: var(--p-text-muted-color, #a1a1aa); margin: -0.4rem 0 0.8rem; }
    .hist { list-style: none; margin: 0.8rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
    .hist li { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.6rem 0.7rem; border: 1px solid var(--p-content-border-color, #3f3f46); border-radius: 10px; }
    .hist strong { margin-right: 0.4rem; }
    .hist small { display: block; color: var(--p-text-muted-color, #a1a1aa); font-size: 0.76rem; margin-top: 0.15rem; }
    .field { margin-top: 0.8rem; }
  `],
  styleUrls: ['./diseno.styles.scss'],
})
export class PublicationBarComponent {
  readonly store = inject(WebDesignStore);
  private readonly api = inject(WebSiteApiService);
  @Input() previewLabel = 'Vista previa';
  @Output() readonly preview = new EventEmitter<'desktop' | 'mobile'>();
  readonly confirm = signal<'publish' | 'discard' | null>(null);
  readonly history = signal<SitePublication[] | null>(null);
  note = '';

  async doPublish(): Promise<void> {
    if (await this.store.publish(this.note.trim())) {
      this.note = '';
      this.confirm.set(null);
    }
  }
  async doDiscard(): Promise<void> {
    await this.store.discard();
    this.confirm.set(null);
  }
  openHistory(): void {
    this.api.publications().subscribe({
      next: (r) => this.history.set(r.data),
      error: (e) => this.store.toastError(e, 'No se pudo cargar el historial.'),
    });
  }
  async doRestore(p: SitePublication): Promise<void> {
    await this.store.restore(p.id, p.version);
    this.history.set(null);
  }
}
