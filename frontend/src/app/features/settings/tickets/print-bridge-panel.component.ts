import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { DialogModule } from 'primeng/dialog';
import { ConfirmationService, MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';

interface BridgePrinter { name: string; port?: string; driver?: string; status?: string }
interface Bridge {
  id: string;
  name: string;
  active: boolean;
  defaultPrinter: string | null;
  printers: BridgePrinter[];
  version: string | null;
  hostname: string | null;
  lastSeenAt: string | null;
  online: boolean;
}
type JobStatus = 'PENDING' | 'SENT' | 'PRINTED' | 'FAILED' | 'CANCELLED';
interface PrintJob {
  id: string;
  title: string | null;
  kind: string;
  printer: string | null;
  status: JobStatus;
  attempts: number;
  error: string | null;
  createdAt: string;
  printedAt: string | null;
}

const STATUS_LABEL: Record<JobStatus, string> = {
  PENDING: 'En cola', SENT: 'Enviado al puente', PRINTED: 'Impreso', FAILED: 'Falló', CANCELLED: 'Cancelado',
};
const STATUS_SEVERITY: Record<JobStatus, 'info' | 'warn' | 'success' | 'danger' | 'secondary'> = {
  PENDING: 'info', SENT: 'warn', PRINTED: 'success', FAILED: 'danger', CANCELLED: 'secondary',
};

/**
 * Impresión automática centralizada: puentes de impresión (agente en la PC de recepción) y la cola
 * de trabajos del servidor. Cualquier dispositivo o evento del PMS encola; el puente imprime.
 */
@Component({
  selector: 'app-print-bridge-panel',
  standalone: true,
  imports: [FormsModule, DatePipe, ButtonModule, InputTextModule, SelectModule, TagModule, DialogModule],
  template: `
    <div class="panel">
      <div class="head">
        <div>
          <h3><i class="pi pi-server"></i> Impresión automática (puente de impresión)</h3>
          <p class="muted">El puente se instala en la PC de recepción y queda siempre activo. Imprime los tickets que el sistema le envía, sin abrir ninguna pantalla ni mostrar diálogos, desde cualquier PC o tablet.</p>
        </div>
        @if (canCreate) { <p-button label="Agregar puente" icon="pi pi-plus" size="small" (onClick)="openCreate()" /> }
      </div>

      @if (!bridges().length && !loading()) {
        <p class="empty"><i class="pi pi-info-circle"></i> Todavía no hay un puente registrado. Agregue uno y siga los pasos de instalación en la PC de recepción.</p>
      }

      @for (b of bridges(); track b.id) {
        <div class="bridge" [class.off]="!b.active">
          <div class="brow">
            <b>{{ b.name }}</b>
            <p-tag [value]="!b.active ? 'Desactivado' : b.online ? 'En línea' : 'Sin conexión'" [severity]="!b.active ? 'secondary' : b.online ? 'success' : 'danger'" />
            <span class="muted small">
              @if (b.lastSeenAt) { Última señal: {{ b.lastSeenAt | date: 'dd/MM HH:mm:ss' }} } @else { Aún no se conectó }
              @if (b.hostname) { · Equipo {{ b.hostname }} } @if (b.version) { · v{{ b.version }} }
            </span>
          </div>
          <div class="brow">
            <label>Impresora predeterminada</label>
            @if (b.printers.length) {
              <p-select [options]="printerOptions(b)" optionLabel="label" optionValue="value" [ngModel]="b.defaultPrinter" (ngModelChange)="setDefaultPrinter(b, $event)"
                [showClear]="true" placeholder="La configurada en el equipo" [disabled]="!canEdit" styleClass="psel" />
            } @else {
              <input pInputText [ngModel]="b.defaultPrinter" (change)="setDefaultPrinter(b, $any($event.target).value)" placeholder="Nombre exacto o tcp://IP:9100" [disabled]="!canEdit" />
            }
          </div>
          <div class="brow actions">
            @if (canEdit) {
              <p-button label="Imprimir prueba" icon="pi pi-print" size="small" severity="secondary" [disabled]="!b.active" [loading]="testing() === b.id" (onClick)="testPrint(b)" />
              <p-button label="Nuevo token" icon="pi pi-key" size="small" [text]="true" (onClick)="rotate(b)" />
              <p-button [label]="b.active ? 'Desactivar' : 'Activar'" [icon]="b.active ? 'pi pi-pause' : 'pi pi-play'" size="small" [text]="true" (onClick)="toggle(b)" />
            }
            @if (canDelete) { <p-button label="Eliminar" icon="pi pi-trash" size="small" [text]="true" severity="danger" (onClick)="remove(b)" /> }
          </div>
        </div>
      }

      <div class="jobs-head">
        <h4>Últimas impresiones</h4>
        <span class="muted small">
          En cola {{ count('PENDING') + count('SENT') }} · Impresas {{ count('PRINTED') }} ·
          <span [class.bad]="count('FAILED') > 0">Fallidas {{ count('FAILED') }}</span>
        </span>
      </div>
      @if (jobs().length) {
        <div class="tbl-wrap">
          <table class="tbl">
            <thead><tr><th>Fecha</th><th>Documento</th><th>Impresora</th><th>Estado</th><th>Detalle</th><th></th></tr></thead>
            <tbody>
              @for (j of jobs(); track j.id) {
                <tr>
                  <td class="num">{{ j.createdAt | date: 'dd/MM HH:mm:ss' }}</td>
                  <td>{{ j.title || j.kind }}</td>
                  <td>{{ j.printer || 'Predeterminada' }}</td>
                  <td><p-tag [value]="label(j.status)" [severity]="severity(j.status)" /></td>
                  <td class="err">{{ j.error || (j.attempts > 1 ? j.attempts + ' intentos' : '') }}</td>
                  <td class="right">
                    @if (canEdit && (j.status === 'FAILED' || j.status === 'CANCELLED')) { <p-button label="Reintentar" size="small" [text]="true" (onClick)="retry(j)" /> }
                    @if (canEdit && j.status === 'PENDING') { <p-button label="Cancelar" size="small" [text]="true" severity="secondary" (onClick)="cancel(j)" /> }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <p class="muted small">Aún no hay impresiones registradas.</p>
      }
    </div>

    <p-dialog header="Agregar puente de impresión" [(visible)]="createOpen" [modal]="true" [style]="{ width: '34rem' }">
      <label class="lbl">Nombre del puente</label>
      <input pInputText [(ngModel)]="newName" placeholder="Ej. PC Recepción" class="w" maxlength="60" />
      <div class="dlg-actions">
        <p-button label="Cancelar" [text]="true" (onClick)="createOpen = false" />
        <p-button label="Crear y obtener token" icon="pi pi-check" [disabled]="!newName.trim()" (onClick)="create()" />
      </div>
    </p-dialog>

    <p-dialog header="Instalar el puente en la PC de recepción" [(visible)]="tokenOpen" [modal]="true" [style]="{ width: '44rem' }" [closable]="true">
      <p class="warn"><i class="pi pi-exclamation-triangle"></i> Copie el token ahora: por seguridad no se volverá a mostrar. Si lo pierde, genere uno nuevo.</p>
      <label class="lbl">Token</label>
      <div class="copy"><code>{{ token() }}</code><p-button icon="pi pi-copy" [text]="true" (onClick)="copy(token())" ariaLabel="Copiar token" /></div>
      <ol class="steps">
        <li>Instale <b>Node.js LTS</b> desde nodejs.org (solo la primera vez).</li>
        <li>Copie la carpeta <b>print-agent</b> a la PC, por ejemplo en <code>C:\\RIZZOS\\print-agent</code>.</li>
        <li>Abra PowerShell <b>como Administrador</b> en esa carpeta y ejecute:</li>
      </ol>
      <div class="copy"><code>{{ installCommand() }}</code><p-button icon="pi pi-copy" [text]="true" (onClick)="copy(installCommand())" ariaLabel="Copiar comando" /></div>
      <p class="muted small">El puente arranca solo con Windows (antes de iniciar sesión) y se recupera si se detiene. En unos segundos aparecerá aquí como «En línea».</p>
    </p-dialog>
  `,
  styles: [
    `
      .panel { background: var(--p-content-background, #fff); border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 12px; padding: 1.25rem; margin-bottom: 1rem; display: flex; flex-direction: column; gap: 0.85rem; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
      .head p-button { flex-shrink: 0; white-space: nowrap; }
      h3 { margin: 0 0 0.25rem; font-size: 1.05rem; display: flex; gap: 0.5rem; align-items: center; }
      h4 { margin: 0; font-size: 0.95rem; }
      .muted { color: var(--p-text-muted-color, #64748b); margin: 0; }
      .small { font-size: 0.82rem; }
      .empty { margin: 0; padding: 0.75rem; border-radius: 8px; background: rgba(100, 116, 139, 0.12); }
      .bridge { border: 1px solid var(--p-content-border-color, #e2e8f0); border-radius: 10px; padding: 0.85rem 1rem; display: flex; flex-direction: column; gap: 0.6rem; }
      .bridge.off { opacity: 0.7; }
      .brow { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; }
      .brow label { font-size: 0.85rem; color: var(--p-text-muted-color, #64748b); min-width: 11rem; }
      :host ::ng-deep .psel { min-width: 18rem; }
      .actions { gap: 0.25rem; }
      .jobs-head { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin-top: 0.4rem; }
      .bad { color: #ef4444; font-weight: 600; }
      .tbl-wrap { overflow-x: auto; }
      .tbl { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
      .tbl th { text-align: left; font-weight: 600; color: var(--p-text-muted-color, #64748b); padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); white-space: nowrap; }
      .tbl td { padding: 0.35rem 0.5rem; border-bottom: 1px solid var(--p-content-border-color, #e2e8f0); vertical-align: middle; }
      .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .err { color: #ef4444; max-width: 22rem; }
      .right { text-align: right; white-space: nowrap; }
      .lbl { display: block; font-size: 0.85rem; color: var(--p-text-muted-color, #64748b); margin: 0.5rem 0 0.3rem; }
      .w { width: 100%; }
      .dlg-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
      .warn { background: rgba(245, 158, 11, 0.14); color: #d97706; border-radius: 8px; padding: 0.6rem 0.75rem; margin: 0 0 0.5rem; }
      .copy { display: flex; align-items: center; gap: 0.25rem; background: rgba(100, 116, 139, 0.15); border-radius: 8px; padding: 0.4rem 0.6rem; }
      .copy code { flex: 1; overflow-x: auto; white-space: nowrap; font-size: 0.8rem; }
      .steps { margin: 0.75rem 0 0.5rem; padding-left: 1.2rem; font-size: 0.9rem; display: flex; flex-direction: column; gap: 0.25rem; }
    `,
  ],
})
export class PrintBridgePanelComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly base = `${environment.apiUrl}/print-queue`;
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly canCreate = this.auth.can('settings', 'create');
  readonly canEdit = this.auth.can('settings', 'edit');
  readonly canDelete = this.auth.can('settings', 'delete');

  readonly loading = signal(true);
  readonly bridges = signal<Bridge[]>([]);
  readonly jobs = signal<PrintJob[]>([]);
  readonly byStatus = signal<Partial<Record<JobStatus, number>>>({});
  readonly testing = signal<string | null>(null);
  readonly token = signal('');
  private tokenBridge: Bridge | null = null;

  createOpen = false;
  tokenOpen = false;
  newName = 'PC Recepción';

  ngOnInit(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), 8000);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    try {
      const [b, j] = await Promise.all([
        firstValueFrom(this.http.get<ApiResponse<Bridge[]>>(`${this.base}/agents`)),
        firstValueFrom(this.http.get<ApiResponse<PrintJob[]>>(`${this.base}/jobs`, { params: { pageSize: 15 } })),
      ]);
      this.bridges.set(b.data);
      this.jobs.set(j.data);
      this.byStatus.set((j.meta?.['byStatus'] as Partial<Record<JobStatus, number>>) ?? {});
    } catch {
      /* transient: the next tick retries */
    } finally {
      this.loading.set(false);
    }
  }

  count(s: JobStatus): number { return this.byStatus()[s] ?? 0; }
  label(s: JobStatus): string { return STATUS_LABEL[s]; }
  severity(s: JobStatus): 'info' | 'warn' | 'success' | 'danger' | 'secondary' { return STATUS_SEVERITY[s]; }

  printerOptions(b: Bridge): { label: string; value: string }[] {
    const opts = b.printers.map((p) => ({ label: p.status && p.status !== 'Normal' ? `${p.name} (${p.status})` : p.name, value: p.name }));
    if (b.defaultPrinter && !opts.some((o) => o.value === b.defaultPrinter)) opts.unshift({ label: b.defaultPrinter, value: b.defaultPrinter });
    return opts;
  }

  installCommand(): string {
    const printer = this.tokenBridge?.defaultPrinter || 'EPSON TM-T20III Receipt';
    return `powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Token "${this.token()}" -Printer "${printer}"`;
  }

  openCreate(): void {
    this.newName = 'PC Recepción';
    this.createOpen = true;
  }

  async create(): Promise<void> {
    try {
      const r = await firstValueFrom(this.http.post<ApiResponse<{ agent: Bridge; token: string }>>(`${this.base}/agents`, { name: this.newName.trim() }));
      this.createOpen = false;
      this.showToken(r.data.agent, r.data.token);
      await this.refresh();
    } catch (e) { this.error(e); }
  }

  rotate(b: Bridge): void {
    this.confirm.confirm({
      header: 'Generar nuevo token',
      message: `El token actual de «${b.name}» dejará de funcionar de inmediato. Tendrá que volver a ejecutar el instalador con el nuevo token. ¿Continuar?`,
      acceptLabel: 'Generar', rejectLabel: 'Cancelar',
      accept: async () => {
        try {
          const r = await firstValueFrom(this.http.post<ApiResponse<{ agent: Bridge; token: string }>>(`${this.base}/agents/${b.id}/token`, {}));
          this.showToken(r.data.agent, r.data.token);
        } catch (e) { this.error(e); }
      },
    });
  }

  async setDefaultPrinter(b: Bridge, printer: string | null): Promise<void> {
    try {
      await firstValueFrom(this.http.patch(`${this.base}/agents/${b.id}`, { defaultPrinter: printer || null }));
      this.messages.add({ severity: 'success', summary: 'Impresora guardada', detail: printer || 'La configurada en el equipo' });
      await this.refresh();
    } catch (e) { this.error(e); }
  }

  async toggle(b: Bridge): Promise<void> {
    try {
      await firstValueFrom(this.http.patch(`${this.base}/agents/${b.id}`, { active: !b.active }));
      await this.refresh();
    } catch (e) { this.error(e); }
  }

  remove(b: Bridge): void {
    this.confirm.confirm({
      header: 'Eliminar puente',
      message: `Se eliminará «${b.name}» y su token dejará de funcionar. El historial de impresiones se conserva. ¿Continuar?`,
      acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: async () => {
        try {
          await firstValueFrom(this.http.delete(`${this.base}/agents/${b.id}`));
          await this.refresh();
        } catch (e) { this.error(e); }
      },
    });
  }

  async testPrint(b: Bridge): Promise<void> {
    this.testing.set(b.id);
    try {
      await firstValueFrom(this.http.post(`${this.base}/jobs/test`, { agentId: b.id }));
      this.messages.add({
        severity: b.online ? 'success' : 'warn',
        summary: 'Prueba enviada',
        detail: b.online ? 'El ticket se imprimirá en unos segundos.' : 'El puente está sin conexión: se imprimirá cuando vuelva.',
      });
      await this.refresh();
    } catch (e) { this.error(e); } finally { this.testing.set(null); }
  }

  async retry(j: PrintJob): Promise<void> {
    try { await firstValueFrom(this.http.post(`${this.base}/jobs/${j.id}/retry`, {})); await this.refresh(); } catch (e) { this.error(e); }
  }

  async cancel(j: PrintJob): Promise<void> {
    try { await firstValueFrom(this.http.post(`${this.base}/jobs/${j.id}/cancel`, {})); await this.refresh(); } catch (e) { this.error(e); }
  }

  async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.messages.add({ severity: 'success', summary: 'Copiado' });
    } catch {
      this.messages.add({ severity: 'warn', summary: 'No se pudo copiar', detail: 'Selecciónelo y cópielo manualmente.' });
    }
  }

  private showToken(b: Bridge, token: string): void {
    this.tokenBridge = b;
    this.token.set(token);
    this.tokenOpen = true;
  }

  private error(e: unknown): void {
    const msg = e instanceof HttpErrorResponse ? (e.error?.error?.message ?? e.message) : 'Error inesperado';
    this.messages.add({ severity: 'error', summary: 'Impresión', detail: msg });
  }
}
