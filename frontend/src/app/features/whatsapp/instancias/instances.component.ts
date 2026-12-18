import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { MenuModule, type Menu } from 'primeng/menu';
import { TextareaModule } from 'primeng/textarea';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { TooltipModule } from 'primeng/tooltip';
import { ConfirmationService, MessageService, type MenuItem } from 'primeng/api';
import { AuthService } from '../../../core/auth/auth.service';
import {
  WhatsappApiService,
  type InstanceInput,
  type InstanceStatus,
  type LinkResponse,
  type ProviderOption,
  type TestResult,
  type WhatsAppInstance,
} from '../services/whatsapp-api.service';

type Severity = 'success' | 'danger' | 'warn' | 'secondary' | 'info' | 'contrast';

const STATUS: Record<InstanceStatus, { label: string; sev: Severity }> = {
  CONNECTED: { label: 'Conectado', sev: 'success' },
  DISCONNECTED: { label: 'Desconectado', sev: 'danger' },
  CONNECTING: { label: 'Conectando', sev: 'warn' },
  PENDING_LINK: { label: 'Esperando vinculación', sev: 'warn' },
  ERROR: { label: 'Error', sev: 'danger' },
};

const DEFAULT_TEST_MSG = '✅ Mensaje de prueba de RIZZOS HOSPEDAJE. Si lo recibes, la instancia de WhatsApp funciona correctamente.';

@Component({
  selector: 'app-wa-instances',
  standalone: true,
  imports: [
    DatePipe, FormsModule, ButtonModule, DialogModule, InputTextModule, SelectModule, TableModule, TagModule,
    MenuModule, TextareaModule, ToggleSwitchModule, TooltipModule,
  ],
  template: `
    <section>
      <header class="cat-head">
        <div>
          <h1><i class="pi pi-whatsapp wa"></i> Instancias de WhatsApp</h1>
          <p class="muted">Conexiones con las que el PMS envía y recibe mensajes de WhatsApp.</p>
        </div>
        <div class="head-actions">
          <p-button label="Actualizar" icon="pi pi-refresh" severity="secondary" [outlined]="true" [loading]="loading()" (onClick)="reload()" />
          @if (canCreate) { <p-button label="Nueva instancia" icon="pi pi-plus" (onClick)="openNew()" /> }
        </div>
      </header>

      <div class="kpis">
        <div class="kpi"><span class="n">{{ items().length }}</span><span class="l">Total de instancias</span></div>
        <div class="kpi ok"><span class="n">{{ connectedCount() }}</span><span class="l">Conectadas</span></div>
        <div class="kpi bad"><span class="n">{{ disconnectedCount() }}</span><span class="l">Desconectadas</span></div>
      </div>

      <p-table [value]="items()" [loading]="loading()" [paginator]="items().length > 10" [rows]="10" styleClass="p-datatable-sm" [scrollable]="true">
        <ng-template pTemplate="header">
          <tr>
            <th>Nombre de instancia</th><th>Proveedor</th><th>Número vinculado</th><th>Estado</th>
            <th>Fecha de creación</th><th>Última conexión</th><th style="width:7rem"></th>
          </tr>
        </ng-template>
        <ng-template pTemplate="body" let-row>
          <tr [class.inactive]="!row.active">
            <td>
              <strong>{{ row.name }}</strong>
              @if (row.description) { <div class="sub">{{ row.description }}</div> }
            </td>
            <td>
              {{ providerLabel(row.provider) }}
              @if (row.simulated) { <p-tag value="Simulación" severity="info" styleClass="mini" pTooltip="Proveedor Mock: no envía mensajes reales" /> }
            </td>
            <td>{{ row.phoneNumber ? fmtPhone(row.phoneNumber) : '—' }}</td>
            <td>
              @if (!row.active) { <p-tag value="Desactivado" severity="secondary" /> }
              @else { <p-tag [value]="statusLabel(row.status)" [severity]="statusSev(row.status)" /> }
              @if (row.status === 'ERROR' && row.lastError) { <div class="err">{{ row.lastError }}</div> }
            </td>
            <td class="muted-cell">{{ row.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
            <td class="muted-cell">{{ row.lastConnectedAt ? (row.lastConnectedAt | date: 'dd/MM/yyyy HH:mm') : 'Nunca' }}</td>
            <td>
              <p-button label="Acciones" icon="pi pi-chevron-down" iconPos="right" size="small" severity="secondary" [outlined]="true"
                        (onClick)="openMenu($event, row, actions)" />
            </td>
          </tr>
        </ng-template>
        <ng-template pTemplate="emptymessage">
          <tr><td colspan="7" class="center empty">
            <i class="pi pi-whatsapp"></i>
            <p>Aún no hay instancias. Crea una para empezar (en esta etapa, con el proveedor Mock de prueba).</p>
          </td></tr>
        </ng-template>
      </p-table>
      <p class="legal"><i class="pi pi-info-circle"></i><span>La conexión real con WhatsApp usa <a href="https://github.com/EvolutionAPI/evolution-api" target="_blank" rel="noopener">Evolution API</a> (software libre, instalado en el servidor del hotel). El proveedor Mock solo simula los envíos, sin enviar mensajes reales.</span></p>
      <p-menu #actions [popup]="true" [model]="menuModel()" appendTo="body" />
    </section>

    <!-- Nueva / editar instancia -->
    <p-dialog [(visible)]="formVisible" [modal]="true" [style]="{ width: '600px', maxWidth: '95vw' }" [contentStyle]="{ maxHeight: '70vh', overflowY: 'auto' }"
              [header]="form.id ? 'Editar instancia de WhatsApp' : 'Nueva instancia de WhatsApp'">
      <div class="cat-form">
        <label>Nombre de instancia *</label>
        <input pInputText [(ngModel)]="form.name" maxlength="120" placeholder="Ej. Recepción principal" />
        <label>Proveedor *</label>
        <p-select [options]="providers()" optionLabel="label" optionValue="value" [(ngModel)]="form.provider" styleClass="w-full"
                  [disabled]="!!form.id && editing()?.status !== 'DISCONNECTED'" />
        <label>Descripción o finalidad (opcional)</label>
        <input pInputText [(ngModel)]="form.description" maxlength="300" placeholder="Ej. Atención a huéspedes" />
        @if (form.provider === 'mock') {
          <label>Número de prueba (opcional)</label>
          <input pInputText [(ngModel)]="form.phoneNumber" placeholder="Ej. 987654321 (sin +51; se agrega solo)" inputmode="tel" />
          <div class="note sim"><i class="pi pi-info-circle"></i><span>Proveedor <strong>Mock (local)</strong>: no se enviarán mensajes reales. Todos los envíos quedan marcados como <strong>Simulado</strong>.</span></div>
        }
        @if (form.provider === 'evolution') {
          <div class="note real"><i class="pi pi-whatsapp"></i><span><strong>Conexión real.</strong> Al vincular escanearás un código QR con el teléfono; el número lo confirma WhatsApp. Los mensajes <strong>sí se envían</strong>. Usa un número de prueba hasta que se autorice el oficial.</span></div>
        }
        <div class="sw"><p-toggleswitch [(ngModel)]="form.active" /><span>Instancia activa</span></div>
        <p class="hint">Guardar la instancia no la conecta: después usa <strong>Vincular</strong>.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="formVisible = false" />
        <p-button label="Guardar instancia" icon="pi pi-check" [loading]="saving()" (onClick)="save()" />
      </ng-template>
    </p-dialog>

    <!-- Vincular -->
    <p-dialog [(visible)]="linkVisible" [modal]="true" [style]="{ width: '500px', maxWidth: '95vw' }" header="Vincular WhatsApp" (onHide)="onLinkHide()">
      @if (linkTarget(); as t) {
        <div class="link">
          <p class="lname"><i class="pi pi-whatsapp wa"></i> {{ t.name }}</p>
          @if (t.status === 'CONNECTED') {
            <div class="done">
              <i class="pi pi-check-circle"></i>
              <strong>{{ t.simulated ? 'Vinculación simulada completada' : '¡WhatsApp vinculado!' }}</strong>
              <span>{{ t.simulated ? 'Número de prueba' : 'Número conectado' }}: {{ fmtPhone(t.phoneNumber) || '—' }}</span>
            </div>
          } @else if (!linkInfo()) {
            <div class="simbox"><i class="pi pi-spin pi-spinner"></i><strong>Preparando vinculación…</strong></div>
          } @else if (linkInfo()?.simulated) {
            <div class="simbox">
              <i class="pi pi-desktop"></i>
              <strong>Simulación de vinculación</strong>
              <p>Este es el proveedor <strong>Mock</strong>: no hay un código QR real ni se conecta ningún teléfono. Confirma para simular que el dispositivo se vinculó.</p>
            </div>
            <p class="state">Estado: <p-tag [value]="statusLabel(t.status)" [severity]="statusSev(t.status)" /></p>
          } @else if (linkInfo()?.qr) {
            <img class="qr" [src]="linkInfo()!.qr" alt="Código QR para vincular WhatsApp" />
            <ol class="steps">
              <li>Abre WhatsApp en el teléfono que vas a vincular.</li>
              <li>Toca <strong>⋮ / Configuración</strong> → <strong>Dispositivos vinculados</strong> → <strong>Vincular un dispositivo</strong>.</li>
              <li>Apunta la cámara a este código.</li>
            </ol>
            <p class="state"><i class="pi pi-spin pi-spinner"></i> Esperando que escanees el código… (se renueva solo)</p>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        @if (linkTarget()?.status === 'CONNECTED') {
          <p-button label="Cerrar" severity="success" (onClick)="linkVisible = false" />
        } @else {
          <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="linkVisible = false" />
          @if (linkInfo()?.simulated) {
            <p-button label="Simular vinculación" icon="pi pi-link" [loading]="busy()" (onClick)="confirmSimulatedLink()" />
          } @else {
            @if (linkInfo()?.qr) { <p-button label="Actualizar QR" icon="pi pi-refresh" [loading]="busy()" (onClick)="startLink(linkTarget()!)" /> }
          }
        }
      </ng-template>
    </p-dialog>

    <!-- Mensaje de prueba -->
    <p-dialog [(visible)]="testVisible" [modal]="true" [style]="{ width: '520px', maxWidth: '95vw' }" header="Enviar mensaje de prueba">
      @if (testTarget(); as t) {
        <div class="cat-form">
          <label>Instancia</label>
          <input pInputText [value]="t.name + (t.simulated ? ' (Simulación)' : '')" disabled />
          <div class="row">
            <div class="col cc"><label>Código de país</label><input pInputText [(ngModel)]="test.countryCode" maxlength="5" /></div>
            <div class="col"><label>Número de destino *</label><input pInputText [(ngModel)]="test.number" placeholder="987654321" inputmode="tel" /></div>
          </div>
          <label>Mensaje *</label>
          <textarea pTextarea [(ngModel)]="test.body" rows="4" maxlength="4000"></textarea>
          @if (!t.simulated) { <div class="note real"><i class="pi pi-exclamation-triangle"></i><span>Se enviará un mensaje <strong>REAL</strong> por WhatsApp desde {{ fmtPhone(t.phoneNumber) || 'el número vinculado' }}.</span></div> }
          @if (t.simulated) { <div class="note sim"><i class="pi pi-info-circle"></i><span>Es una <strong>simulación</strong>: el mensaje no se enviará a WhatsApp. (Para probar un error, usa un número que termine en 0000.)</span></div> }
          @if (testResult(); as r) {
            <div class="result" [class.fail]="r.status === 'FAILED'" [class.pend]="r.status === 'PENDING'">
              @switch (r.status) {
                @case ('SIMULATED') { <i class="pi pi-check-circle"></i> <span><strong>Simulado.</strong> El mensaje quedó registrado; no se envió a WhatsApp.</span> }
                @case ('SENT') { <i class="pi pi-check-circle"></i> <span><strong>Enviado.</strong> WhatsApp aceptó el mensaje; debería llegar en segundos.</span> }
                @case ('PENDING') { <i class="pi pi-clock"></i> <span><strong>Pendiente.</strong> {{ r.error }} Se reintentará automáticamente.</span> }
                @default { <i class="pi pi-times-circle"></i> <span><strong>Falló.</strong> {{ r.error }}</span> }
              }
            </div>
          }
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="testVisible = false" />
        <p-button label="Enviar prueba" icon="pi pi-send" [loading]="busy()" (onClick)="sendTest()" />
      </ng-template>
    </p-dialog>

    <!-- Detalles -->
    <p-dialog [(visible)]="detailVisible" [modal]="true" [style]="{ width: '520px', maxWidth: '95vw' }" header="Detalles de la instancia">
      @if (detail(); as d) {
        <dl class="det">
          <dt>Nombre</dt><dd>{{ d.name }}</dd>
          <dt>Descripción</dt><dd>{{ d.description || '—' }}</dd>
          <dt>Proveedor</dt><dd>{{ providerLabel(d.provider) }} @if (d.simulated) { <p-tag value="Simulación" severity="info" styleClass="mini" /> }</dd>
          <dt>Modalidad</dt><dd>{{ modeLabel(d.connectionMode) }}</dd>
          <dt>Número vinculado</dt><dd>{{ d.phoneNumber ? fmtPhone(d.phoneNumber) : '—' }}</dd>
          <dt>Estado</dt><dd>@if (!d.active) { <p-tag value="Desactivado" severity="secondary" /> } @else { <p-tag [value]="statusLabel(d.status)" [severity]="statusSev(d.status)" /> }</dd>
          <dt>Última conexión</dt><dd>{{ d.lastConnectedAt ? (d.lastConnectedAt | date: 'dd/MM/yyyy HH:mm') : 'Nunca' }}</dd>
          <dt>Último estado consultado</dt><dd>{{ d.lastStateAt ? (d.lastStateAt | date: 'dd/MM/yyyy HH:mm:ss') : '—' }}</dd>
          <dt>Creada</dt><dd>{{ d.createdAt | date: 'dd/MM/yyyy HH:mm' }}</dd>
          @if (d.lastError) { <dt>Último error</dt><dd class="err">{{ d.lastError }}</dd> }
        </dl>
      }
    </p-dialog>
  `,
  styleUrls: ['../../settings/catalogs/catalog.styles.scss'],
  styles: [
    `
      .wa { color: #25d366; }
      h1 .wa { margin-right: 0.35rem; }
      .head-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem; margin-bottom: 1rem; }
      .kpi { border: 1px solid var(--p-content-border-color, #2b3a4f); border-radius: 12px; padding: 0.8rem 1rem; display: flex; flex-direction: column; gap: 0.15rem; }
      .kpi .n { font-size: 1.6rem; font-weight: 800; font-variant-numeric: tabular-nums; }
      .kpi .l { font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); }
      .kpi.ok .n { color: #22c55e; } .kpi.bad .n { color: #ef4444; }
      .sub { font-size: 0.78rem; color: var(--p-text-muted-color, #8aa0ba); }
      .muted-cell { color: var(--p-text-muted-color, #8aa0ba); font-variant-numeric: tabular-nums; white-space: nowrap; }
      tr.inactive td { opacity: 0.6; }
      .err { color: #f87171; font-size: 0.78rem; margin-top: 0.2rem; }
      :host ::ng-deep .mini { font-size: 0.68rem; padding: 0.1rem 0.4rem; margin-left: 0.3rem; }
      .empty { padding: 2rem 1rem !important; color: var(--p-text-muted-color, #8aa0ba); }
      .empty .pi { font-size: 2rem; color: #25d366; }
      .legal { margin-top: 0.9rem; font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); display: flex; gap: 0.4rem; align-items: flex-start; }
      .note { margin-top: 0.75rem; padding: 0.65rem 0.8rem; border-radius: 10px; font-size: 0.85rem; display: flex; gap: 0.5rem; align-items: flex-start; }
      .note.real { background: rgba(37, 211, 102, 0.1); border: 1px solid rgba(37, 211, 102, 0.4); color: #86efac; }
      .note.sim { background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; }
      .sw { display: flex; align-items: center; gap: 0.6rem; margin-top: 1rem; }
      .hint { font-size: 0.8rem; color: var(--p-text-muted-color, #8aa0ba); margin: 0.75rem 0 0; }
      .col.cc { flex: 0 0 8rem; }
      .link { display: flex; flex-direction: column; align-items: center; gap: 0.8rem; text-align: center; }
      .lname { font-weight: 700; margin: 0; }
      .simbox { border: 1px dashed rgba(59, 130, 246, 0.55); background: rgba(59, 130, 246, 0.08); border-radius: 12px; padding: 1.2rem; display: flex; flex-direction: column; gap: 0.4rem; align-items: center; }
      .simbox .pi { font-size: 2rem; color: #93c5fd; }
      .simbox p { margin: 0; font-size: 0.88rem; color: var(--p-text-muted-color, #8aa0ba); }
      .qr { width: 240px; height: 240px; background: #fff; border-radius: 10px; padding: 0.5rem; }
      .steps { text-align: left; font-size: 0.88rem; margin: 0; padding-left: 1.2rem; }
      .state { margin: 0; font-size: 0.88rem; display: flex; gap: 0.4rem; align-items: center; }
      .done { display: flex; flex-direction: column; align-items: center; gap: 0.3rem; color: #22c55e; }
      .done .pi { font-size: 2.4rem; }
      .done span { color: var(--p-text-muted-color, #8aa0ba); font-size: 0.88rem; }
      .result { margin-top: 0.9rem; padding: 0.7rem 0.85rem; border-radius: 10px; display: flex; gap: 0.5rem; align-items: flex-start; font-size: 0.88rem;
                background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.4); color: #86efac; }
      .result.fail { background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.45); color: #fca5a5; }
      .result.pend { background: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; }
      textarea[pTextarea] { width: 100%; resize: vertical; }
      .det { display: grid; grid-template-columns: 11rem 1fr; gap: 0.55rem 1rem; margin: 0; }
      .det dt { color: var(--p-text-muted-color, #8aa0ba); font-size: 0.85rem; }
      .det dd { margin: 0; }
      @media (max-width: 640px) {
        .kpis { grid-template-columns: 1fr; }
        .det { grid-template-columns: 1fr; }
        .row { flex-direction: column; gap: 0 !important; }
      }
    `,
  ],
})
export class WaInstancesComponent implements OnInit, OnDestroy {
  private readonly api = inject(WhatsappApiService);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);

  readonly items = signal<WhatsAppInstance[]>([]);
  readonly providers = signal<ProviderOption[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly busy = signal(false);
  readonly menuTarget = signal<WhatsAppInstance | null>(null);
  /** Built once per open: a fresh array on every change detection made PrimeNG re-render the popup and drop clicks. */
  readonly menuModel = signal<MenuItem[]>([]);
  readonly editing = signal<WhatsAppInstance | null>(null);
  readonly linkTarget = signal<WhatsAppInstance | null>(null);
  readonly linkInfo = signal<LinkResponse | null>(null);
  readonly testTarget = signal<WhatsAppInstance | null>(null);
  readonly testResult = signal<TestResult | null>(null);
  readonly detail = signal<WhatsAppInstance | null>(null);

  readonly connectedCount = computed(() => this.items().filter((i) => i.active && i.status === 'CONNECTED').length);
  readonly disconnectedCount = computed(() => this.items().filter((i) => !i.active || i.status === 'DISCONNECTED' || i.status === 'ERROR').length);

  formVisible = false;
  linkVisible = false;
  /** Sondeo del estado mientras se espera el escaneo del QR real (y renovación del código). */
  private linkPoll: ReturnType<typeof setInterval> | null = null;
  private linkPollTicks = 0;
  testVisible = false;
  detailVisible = false;
  form: InstanceInput & { id?: string } = this.emptyForm();
  test = { countryCode: '+51', number: '', body: DEFAULT_TEST_MSG };

  readonly canCreate = this.auth.can('whatsappadmin', 'create');
  readonly canEdit = this.auth.can('whatsappadmin', 'edit');
  readonly canDelete = this.auth.can('whatsappadmin', 'delete');

  ngOnInit(): void {
    this.api.providers().subscribe({ next: (r) => this.providers.set(r.data ?? []), error: () => this.providers.set([]) });
    this.reload();
  }

  ngOnDestroy(): void {
    this.stopLinkPoll();
  }

  reload(): void {
    this.loading.set(true);
    this.api.listInstances().subscribe({
      next: (res) => { this.items.set(res.data ?? []); this.loading.set(false); },
      error: (err: HttpErrorResponse) => { this.loading.set(false); this.error(err, 'No se pudieron cargar las instancias.'); },
    });
  }

  // ── Presentación ──
  statusLabel(s: InstanceStatus): string { return STATUS[s]?.label ?? s; }
  statusSev(s: InstanceStatus): Severity { return STATUS[s]?.sev ?? 'secondary'; }
  providerLabel(p: string): string { return this.providers().find((x) => x.value === p)?.label ?? (p === 'mock' ? 'Mock (local)' : p); }
  modeLabel(m: string): string { return m === 'SIMULATED' ? 'Simulación' : m === 'QR' ? 'Código QR' : m === 'CLOUD' ? 'API oficial (Cloud)' : m; }
  fmtPhone(p: string | null): string {
    if (!p) return '';
    return p.startsWith('51') && p.length === 11 ? `+51 ${p.slice(2, 5)} ${p.slice(5, 8)} ${p.slice(8)}` : `+${p}`;
  }

  // ── Menú de acciones (según estado) ──
  openMenu(event: Event, row: WhatsAppInstance, menu: Menu): void {
    this.menuTarget.set(row);
    this.menuModel.set(this.menuItems());
    menu.toggle(event);
  }

  menuItems(): MenuItem[] {
    const r = this.menuTarget();
    if (!r) return [];
    const connected = r.status === 'CONNECTED';
    const items: MenuItem[] = [{ label: 'Ver detalles', icon: 'pi pi-eye', command: () => this.openDetail(r) }];
    if (this.canEdit) {
      items.push({ label: 'Editar', icon: 'pi pi-pencil', command: () => this.openEdit(r) });
      if (r.active && !connected) items.push({ label: 'Vincular', icon: 'pi pi-link', command: () => this.openLink(r) });
      if (r.active && !connected && r.lastConnectedAt) items.push({ label: 'Reconectar', icon: 'pi pi-sync', command: () => this.reconnect(r) });
      items.push({ label: 'Actualizar estado', icon: 'pi pi-refresh', command: () => this.refreshOne(r) });
      if (r.active && connected) items.push({ label: 'Enviar mensaje de prueba', icon: 'pi pi-send', command: () => this.openTest(r) });
      if (r.active && connected && r.provider === 'evolution') items.push({ label: 'Sincronizar mensajes', icon: 'pi pi-cloud-download', command: () => this.syncMessages(r) });
      if (r.status !== 'DISCONNECTED') items.push({ label: 'Desconectar', icon: 'pi pi-power-off', command: () => this.askDisconnect(r) });
      items.push(r.active
        ? { label: 'Desactivar', icon: 'pi pi-ban', command: () => this.askActive(r, false) }
        : { label: 'Activar', icon: 'pi pi-check', command: () => this.askActive(r, true) });
    }
    if (this.canDelete) items.push({ separator: true }, { label: 'Eliminar', icon: 'pi pi-trash', styleClass: 'danger-item', command: () => this.askDelete(r) });
    return items;
  }

  // ── Crear / editar ──
  private emptyForm(): InstanceInput & { id?: string } {
    return { name: '', provider: 'mock', description: '', phoneNumber: '', active: true };
  }
  openNew(): void {
    this.editing.set(null);
    this.form = this.emptyForm();
    if (this.providers().length && !this.providers().some((p) => p.value === this.form.provider)) this.form.provider = this.providers()[0].value;
    this.formVisible = true;
  }
  openEdit(r: WhatsAppInstance): void {
    this.editing.set(r);
    this.form = { id: r.id, name: r.name, provider: r.provider, description: r.description ?? '', phoneNumber: r.phoneNumber ?? '', active: r.active };
    this.formVisible = true;
  }
  save(): void {
    if (!this.form.name.trim()) return void this.messages.add({ severity: 'warn', summary: 'Falta el nombre', detail: 'Ingresa el nombre de la instancia.' });
    const { id, ...dto } = this.form;
    this.saving.set(true);
    const req$ = id ? this.api.updateInstance(id, dto) : this.api.createInstance(dto);
    req$.subscribe({
      next: () => {
        this.saving.set(false);
        this.formVisible = false;
        this.messages.add({ severity: 'success', summary: 'Instancia guardada', detail: id ? 'Cambios guardados.' : 'Creada como desconectada. Usa «Vincular» para conectarla.' });
        this.reload();
      },
      error: (err: HttpErrorResponse) => { this.saving.set(false); this.error(err, 'No se pudo guardar.'); },
    });
  }

  // ── Vincular ──
  openLink(r: WhatsAppInstance): void {
    this.linkTarget.set(r);
    this.linkInfo.set(null);
    this.linkVisible = true;
    this.startLink(r);
  }
  startLink(r: WhatsAppInstance): void {
    this.busy.set(true);
    this.api.link(r.id).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.linkInfo.set(res.data);
        this.linkTarget.set(res.data.instance);
        this.patch(res.data.instance);
        if (!res.data.simulated && res.data.instance.status === 'PENDING_LINK') this.startLinkPoll();
      },
      error: (err: HttpErrorResponse) => { this.busy.set(false); this.linkVisible = false; this.error(err, 'No se pudo iniciar la vinculación.'); },
    });
  }
  confirmSimulatedLink(): void {
    const t = this.linkTarget();
    if (!t) return;
    this.busy.set(true);
    this.api.simulateLink(t.id).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.linkTarget.set(res.data);
        this.patch(res.data);
        this.messages.add({ severity: 'success', summary: 'Vinculación simulada', detail: `«${res.data.name}» quedó conectada en modo simulación.` });
      },
      error: (err: HttpErrorResponse) => { this.busy.set(false); this.error(err, 'No se pudo completar la simulación.'); },
    });
  }
  /** Cada 3 s consulta el estado; cada ~30 s pide un QR nuevo (el de WhatsApp vence). */
  private startLinkPoll(): void {
    this.stopLinkPoll();
    this.linkPollTicks = 0;
    this.linkPoll = setInterval(() => {
      const t = this.linkTarget();
      if (!this.linkVisible || !t) return this.stopLinkPoll();
      this.linkPollTicks++;
      if (this.linkPollTicks % 10 === 0 && !this.busy()) {
        this.api.link(t.id).subscribe({
          next: (res) => { this.linkInfo.set(res.data); this.linkTarget.set(res.data.instance); this.patch(res.data.instance); if (res.data.instance.status === 'CONNECTED') this.onLinked(res.data.instance); },
          error: () => undefined,
        });
        return;
      }
      this.api.refresh(t.id).subscribe({
        next: (res) => { if (res.data.status === 'CONNECTED') { this.linkTarget.set(res.data); this.patch(res.data); this.onLinked(res.data); } },
        error: () => undefined,
      });
    }, 3000);
  }
  private stopLinkPoll(): void {
    if (this.linkPoll) clearInterval(this.linkPoll);
    this.linkPoll = null;
  }
  private onLinked(i: WhatsAppInstance): void {
    this.stopLinkPoll();
    this.messages.add({ severity: 'success', summary: 'WhatsApp vinculado', detail: `«${i.name}» quedó conectada${i.phoneNumber ? ' con el ' + this.fmtPhone(i.phoneNumber) : ''}.` });
  }
  onLinkHide(): void {
    this.stopLinkPoll();
    this.linkTarget.set(null);
    this.linkInfo.set(null);
    this.reload();
  }

  // ── Estado ──
  refreshOne(r: WhatsAppInstance): void {
    this.api.refresh(r.id).subscribe({
      next: (res) => { this.patch(res.data); this.messages.add({ severity: 'info', summary: 'Estado actualizado', detail: `${res.data.name}: ${this.statusLabel(res.data.status)}.` }); },
      error: (err: HttpErrorResponse) => this.error(err, 'No se pudo consultar el estado.'),
    });
  }
  syncMessages(r: WhatsAppInstance): void {
    this.messages.add({ severity: 'info', summary: 'Sincronizando…', detail: 'Buscando mensajes de los últimos 3 días que no llegaron al PMS.' });
    this.api.sync(r.id, 72).subscribe({
      next: (res) => {
        const d = res.data;
        this.messages.add({
          severity: 'success',
          summary: 'Sincronización completa',
          detail: d.imported > 0
            ? `Se recuperaron ${d.imported} mensaje(s) de ${d.scanned} revisados.`
            : `Todo estaba al día (${d.scanned} mensajes revisados).`,
        });
      },
      error: (err: HttpErrorResponse) => this.error(err, 'No se pudo sincronizar.'),
    });
  }
  reconnect(r: WhatsAppInstance): void {
    this.api.reconnect(r.id).subscribe({
      next: (res) => {
        this.patch(res.data);
        const ok = res.data.status === 'CONNECTED';
        this.messages.add({ severity: ok ? 'success' : 'warn', summary: ok ? 'Reconectada' : 'Requiere vinculación', detail: ok ? `«${res.data.name}» está conectada.` : 'La sesión no pudo recuperarse: vuelve a vincular.' });
      },
      error: (err: HttpErrorResponse) => this.error(err, 'No se pudo reconectar.'),
    });
  }
  askDisconnect(r: WhatsAppInstance): void {
    this.confirm.confirm({
      header: 'Desconectar instancia',
      message: `¿Desconectar «${r.name}»? Dejará de enviar y recibir mensajes hasta que se reconecte.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Desconectar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.api.disconnect(r.id).subscribe({
        next: (res) => { this.patch(res.data); this.messages.add({ severity: 'success', summary: 'Desconectada', detail: `«${r.name}» se desconectó.` }); },
        error: (err: HttpErrorResponse) => this.error(err, 'No se pudo desconectar.'),
      }),
    });
  }
  askActive(r: WhatsAppInstance, active: boolean): void {
    const run = () => this.api.setActive(r.id, active).subscribe({
      next: (res) => { this.patch(res.data); this.messages.add({ severity: 'success', summary: active ? 'Activada' : 'Desactivada', detail: `«${r.name}» ${active ? 'está activa' : 'quedó desactivada'}.` }); },
      error: (err: HttpErrorResponse) => this.error(err, 'No se pudo cambiar el estado.'),
    });
    if (active) return void run();
    this.confirm.confirm({
      header: 'Desactivar instancia',
      message: `¿Desactivar «${r.name}»? Se desconectará y no podrá enviar mensajes hasta activarla de nuevo.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Desactivar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: run,
    });
  }
  askDelete(r: WhatsAppInstance): void {
    this.confirm.confirm({
      header: 'Eliminar instancia',
      message: `¿Eliminar «${r.name}»? Se desconectará y se borrará la instancia. El historial de mensajes se conserva.`,
      icon: 'pi pi-exclamation-triangle', acceptLabel: 'Eliminar', rejectLabel: 'Cancelar', acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.api.removeInstance(r.id).subscribe({
        next: () => { this.messages.add({ severity: 'success', summary: 'Eliminada', detail: `«${r.name}» se eliminó.` }); this.reload(); },
        error: (err: HttpErrorResponse) => this.error(err, 'No se pudo eliminar.'),
      }),
    });
  }

  // ── Prueba ──
  openTest(r: WhatsAppInstance): void {
    this.testTarget.set(r);
    this.testResult.set(null);
    this.test = { countryCode: '+51', number: '', body: DEFAULT_TEST_MSG };
    this.testVisible = true;
  }
  sendTest(): void {
    const t = this.testTarget();
    if (!t) return;
    if (!this.test.number.trim()) return void this.messages.add({ severity: 'warn', summary: 'Falta el número', detail: 'Ingresa el número de destino.' });
    this.busy.set(true);
    this.testResult.set(null);
    this.api.sendTest(t.id, { countryCode: this.test.countryCode, number: this.test.number, body: this.test.body }).subscribe({
      next: (res) => { this.busy.set(false); this.testResult.set(res.data); },
      error: (err: HttpErrorResponse) => { this.busy.set(false); this.error(err, 'No se pudo enviar la prueba.'); },
    });
  }

  // ── Detalles ──
  openDetail(r: WhatsAppInstance): void {
    this.detail.set(r);
    this.detailVisible = true;
  }

  private patch(i: WhatsAppInstance): void {
    this.items.update((list) => list.map((x) => (x.id === i.id ? i : x)));
  }
  private error(err: HttpErrorResponse, fallback: string): void {
    this.messages.add({ severity: 'error', summary: 'Error', detail: err.error?.error?.message ?? fallback });
  }
}
