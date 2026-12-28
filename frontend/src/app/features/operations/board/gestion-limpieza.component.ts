import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { forkJoin, map } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import type { FaultCatalogCategory, FaultSeverity } from '../services/operations.models';
import { FrigobarInspectionComponent } from './frigobar-inspection.component';
import { FrigobarRepositionComponent } from './frigobar-reposition.component';

interface CleanRoom { id: string; number: string; floor?: string | null; status: string; typeName: string; repaso: boolean; mantenimiento?: boolean; enCurso: boolean; revision?: boolean; renewal?: boolean; taskId: string | null; startedAt?: string | null; frigobarEnabled?: boolean; stayId?: string | null; frigobarReposition?: { reviewId: string | null; pending: { name: string; qty: number }[]; count: number } | null; }
interface Supply { id: string; roomId: string; room: string; floor?: string | null; roomType?: string; description: string; category?: string; quantity: number; status?: string; conceptId?: string | null; courtesy?: boolean; courtesyReason?: string | null; saleId?: string | null; }
interface SupplyGroup { roomId: string; room: string; floor?: string | null; roomType?: string; items: Supply[]; }
interface DeliverVariant { id: string; name: string; size: string | null; color: string | null; available: number; }
/** Una fila = una unidad solicitada (1 unidad = 1 fila). La cantidad la fija recepción; cleaning no la cambia. */
interface DeliverRow { key: string; supplyId: string; tipo: string; size: string | null; chosenId: string | null; chosenName: string; variants: DeliverVariant[]; }
interface DeliverSupply { id: string; concept: string; courtesy: boolean; courtesyReason?: string | null; quantity: number; }
interface LinenItem { id: string; type: string; name: string; color?: string | null; reusable: boolean; }
type UnitDecision = 'QUEDA' | 'RETIRA' | null;
type UnitIncidencia = null | 'ROBADA' | 'DETERIORADA';
type SectionKey = 'SABANAS' | 'TOALLAS' | 'EDREDONES' | 'AMENITIES' | 'OTROS';
/** Una unidad física de ropa/amenity = una fila (1 unidad = 1 fila). */
interface UnitRow {
  uid: string;
  item: LinenItem;
  section: SectionKey;
  tipo: 'BASE' | 'ADICIONAL';
  clasif: string; // "2 plazas", "Estándar", "Baño"…
  decision: UnitDecision;
  incidencia: UnitIncidencia;
}
const SECTION_META: Record<SectionKey, { label: string; color: string; hasInc: boolean }> = {
  SABANAS: { label: 'SÁBANAS', color: '#B000F0', hasInc: true },
  TOALLAS: { label: 'TOALLAS', color: '#2463F6', hasInc: true },
  EDREDONES: { label: 'EDREDONES', color: '#14B8A6', hasInc: false },
  AMENITIES: { label: 'AMENITIES', color: '#FFB800', hasInc: false },
  OTROS: { label: 'OTROS', color: '#64748B', hasInc: false },
};
const SECTION_ORDER: SectionKey[] = ['SABANAS', 'TOALLAS', 'EDREDONES', 'AMENITIES', 'OTROS'];
function sectionOf(type: string, isAmenity: boolean): SectionKey {
  if (isAmenity) return 'AMENITIES';
  const u = (type || '').toUpperCase();
  if (u.includes('SABANA') || u.includes('SÁBANA')) return 'SABANAS';
  if (u.includes('TOALLA')) return 'TOALLAS';
  if (u.includes('EDRED')) return 'EDREDONES';
  return 'OTROS';
}
interface RepoVariant { linenItemId?: string; productId?: string; name: string; size?: string | null; color?: string | null; available: number; }
interface RepoRow {
  section: string; tipo: string; name: string; code: string; type: string | null; size?: string | null; color: string | null; cant: number; mantiene: boolean; motivo: string; subName?: string; subIndex?: number;
  // Reposición desde el subalmacén / AMENITIES - LIMPIEZA: variantes disponibles y la elegida.
  recogidoLinenItemId?: string; recogidoProductId?: string; recogidoName?: string; category?: string; quantity?: number; variants?: RepoVariant[];
  chosenLinenItemId?: string; chosenProductId?: string;
  uid?: string; sectionKey?: SectionKey; // 1 unidad = 1 fila (identidad propia) + sección de color
}

const TYPE_LABEL: Record<string, string> = { TOALLA: 'Toalla', SABANA: 'Sábana', EDREDON: 'Edredón', AMENITY: 'Amenity' };

/** Variante del subalmacén (reposición física) / diseño del catálogo (regularización). */
interface LineDesign { linenItemId: string; name: string; size?: string | null; color?: string | null; available?: number; }
interface CurrentItem { linenItemId: string | null; name: string; quantity: number; }
/** Resolución de UNA unidad faltante/excedente de una línea de dotación. */
interface RepoSlot {
  uid: string;
  kind: 'SHORTFALL' | 'EXCESS';
  // SHORTFALL: FISICO (repone del subalmacén) | REGULARIZA (prenda ya presente, corrige registro).
  // EXCESS: LAVANDERIA (retira físico) | REGISTRO (corrige registro fantasma).
  mode: 'FISICO' | 'REGULARIZA' | 'LAVANDERIA' | 'REGISTRO' | null;
  linenItemId: string | null; // variante/diseño elegido
}
/** Una línea de dotación BASE (categoría + tamaño) a conciliar antes de finalizar. */
interface RepoLine {
  key: string; category: string; size: string | null; required: number;
  presentAfterPickup: number; shortfall: number; excess: number;
  currentItems: CurrentItem[]; variants: LineDesign[]; catalog: LineDesign[];
  sectionKey: SectionKey; slots: RepoSlot[];
}
interface ReposicionResponse { lines: RepoLine[]; amenities: RepoRow[]; adicionalesRetirados?: { name: string; category?: string | null; size?: string | null }[]; subalmacen?: string | null; }

/** Catálogo registrado de fallas por categoría (seleccionables en la revisión). */
const FALLAS: Record<string, string[]> = {
  MOBILIARIO: ['Mueble roto', 'Cajón dañado', 'Silla inestable', 'Closet/puerta dañada', 'Mesa de noche dañada', 'Otro'],
  ARTEFACTOS: ['TV no enciende', 'Frigobar no enfría', 'Aire acondicionado no funciona', 'Control remoto dañado', 'Secadora dañada', 'Otro'],
  BANO: ['Fuga de agua', 'Inodoro tapado', 'Grifo goteando', 'Ducha dañada', 'Espejo roto', 'Falta presión de agua', 'Otro'],
  CAMA: ['Colchón manchado', 'Cama rota', 'Cabecera suelta', 'Base dañada', 'Otro'],
  ELECTRICIDAD: ['Foco quemado', 'Tomacorriente dañado', 'Interruptor no funciona', 'Cableado expuesto', 'Otro'],
  PAREDES: ['Mancha/humedad', 'Pintura descascarada', 'Hueco o grieta', 'Papel mural dañado', 'Otro'],
  PUERTA: ['Cerradura dañada', 'Bisagra suelta', 'Puerta no cierra', 'Tarjeta/llave no funciona', 'Otro'],
  VENTANAS: ['Vidrio roto', 'Cortina dañada', 'Ventana no cierra', 'Espejo rajado', 'Otro'],
  REPARACION: ['Remodelación pendiente', 'Reparación mayor', 'Cambio de equipo', 'Otro'],
};

/** Acciones periódicas registradas (Mantenimiento Periódico). */
const ACCIONES_PERIODICAS = [
  'Cambio de cortinas', 'Reemplazo de colchones', 'Cambio de chapas y cerraduras',
  'Cambio de vidrios dañados', 'Limpieza profunda de ventiladores', 'Limpieza de paredes', 'Limpieza inodoro',
];

@Component({
  selector: 'app-gestion-limpieza',
  standalone: true,
  imports: [FormsModule, ButtonModule, DialogModule, SelectModule, FrigobarInspectionComponent, FrigobarRepositionComponent],
  template: `
    <section class="gl">
      <header class="top"><h1>Gestión de Habitaciones</h1><button class="refresh" (click)="reload()"><i class="pi pi-refresh"></i> Actualizar</button></header>

      @if (supplyGroups().length) {
        <h3 class="sup-t"><i class="pi pi-box"></i> Suministros Pendientes <span class="count amber">{{ supplyGroups().length }}</span></h3>
        <div class="grid">
          @for (g of supplyGroups(); track g.roomId) {
            <article class="card sup-pend">
              <span class="sp-qty" title="Cantidad solicitada">{{ groupQty(g) }}</span>
              <span class="sp-badge"><i class="pi pi-box"></i> Suministro Pendiente</span>
              <div class="num">Hab. {{ g.room }}</div><div class="ty">{{ g.roomType }}</div><div class="pi-flo">Piso {{ g.floor || '-' }}</div>
              <button class="cta suministrar" (click)="openDeliver(g)"><i class="pi pi-box"></i> Suministrar Habitación</button>
            </article>
          }
        </div>
      }

      @if (repasoRooms().length) {
        <h3 class="rep"><i class="pi pi-replay"></i> Requieren Repaso <span class="count">{{ repasoRooms().length }}</span></h3>
        <div class="grid">
          @for (r of repasoRooms(); track r.id) {
            <article class="card repaso">
              <div class="num">Hab. {{ r.number }}</div><div class="ty">{{ r.typeName }}</div><div class="pi-flo">Piso {{ r.floor || '-' }}</div>
              <button class="cta" (click)="openIniciar(r)"><i class="pi pi-refresh"></i> Iniciar Repaso</button>
            </article>
          }
        </div>
      }

      @if (revisionRooms().length) {
        <h3 class="rev"><i class="pi pi-wrench"></i> En Revisión de Mantenimiento <span class="count purple">{{ revisionRooms().length }}</span></h3>
        <div class="grid">
          @for (r of revisionRooms(); track r.id) {
            <article class="card revision">
              <div class="card-top"><div class="num">Hab. {{ r.number }}</div><span class="dot-purple"></span></div>
              <div class="ty">{{ r.typeName }}</div><div class="pi-flo">Piso {{ r.floor || '-' }}</div>
              <div class="timer rev-t"><i class="pi pi-clock"></i><div><span class="t">{{ elapsed(r.startedAt) }}</span><small>Revisión en curso</small></div></div>
              <button class="cta rev-btn" (click)="openRevPer(r)"><i class="pi pi-check"></i> Finalizar Revisión PERIÓDICA</button>
            </article>
          }
        </div>
      }

      @if (mantenimientoRooms().length) {
        <h3 class="mnt"><i class="pi pi-wrench"></i> Enviadas a Mantenimiento <span class="count red">{{ mantenimientoRooms().length }}</span></h3>
        <div class="grid">
          @for (r of mantenimientoRooms(); track r.id) {
            <article class="card mantenimiento">
              <div class="num">Hab. {{ r.number }}</div><div class="ty">{{ r.typeName }}</div><div class="pi-flo">Piso {{ r.floor || '-' }}</div>
              <div class="st">En mantenimiento</div>
              <button class="cta" (click)="openIniciar(r)"><i class="pi pi-play"></i> Iniciar Limpieza</button>
            </article>
          }
        </div>
      }

      <h3 class="ges"><i class="pi pi-th-large"></i> Gestionar Habitaciones</h3>
      @if (overTimeCount() > 0) {
        <div class="overalert"><i class="pi pi-exclamation-triangle"></i> {{ overTimeCount() }} limpieza(s) exceden el límite de {{ cleaningLimitMin() }} min.</div>
      }
      <div class="grid">
        @for (r of normalRooms(); track r.id) {
          <article class="card" [class.curso]="r.enCurso" [class.renewal]="r.renewal" [class.checkout]="!r.renewal">
            <div class="card-top">
              <div class="num">Hab. {{ r.number }}</div>
              @if (r.renewal) { <span class="kind-badge rn"><i class="pi pi-refresh"></i> Renovación</span> }
              @else { <span class="kind-badge co"><i class="pi pi-sign-out"></i> Check out</span> }
            </div>
            <div class="ty">{{ r.typeName }}</div><div class="pi-flo">Piso {{ r.floor || '-' }}</div>
            @if (r.enCurso) {
              <div class="timer" [class.over]="overTime(r.startedAt)">
                <i class="pi" [class.pi-clock]="!overTime(r.startedAt)" [class.pi-exclamation-triangle]="overTime(r.startedAt)"></i>
                <div><span class="t">{{ elapsed(r.startedAt) }}</span><small>{{ overTime(r.startedAt) ? 'Excedió el límite de ' + cleaningLimitMin() + ' min' : 'Límite: ' + cleaningLimitMin() + ' min' }}</small></div>
              </div>
              <button class="cta done" (click)="openFinalizar(r)"><i class="pi pi-check"></i> Finalizar Limpieza</button>
            } @else {
              <div class="st">Limpieza en espera</div>
              <button class="cta" (click)="openIniciar(r)"><i class="pi pi-play"></i> Iniciar Limpieza</button>
              @if (r.renewal) { <button class="cta reject" [disabled]="busy()" (click)="rechazar(r)"><i class="pi pi-times"></i> Rechazar limpieza</button> }
            }
            @if (r.frigobarEnabled && r.stayId) {
              <button class="cta frigo" (click)="openFrigoInsp(r)"><i class="pi pi-inbox"></i> Revisar frigobar</button>
            }
            @if (r.frigobarReposition?.pending?.length) {
              <div class="repo-card">
                <div class="repo-h"><i class="pi pi-exclamation-triangle"></i><div><b>REPOSICIÓN PENDIENTE</b><small>FRIGOBAR</small></div></div>
                <div class="repo-sub">PRODUCTOS POR REPONER:</div>
                @for (p of r.frigobarReposition!.pending; track p.name) { <div class="repo-l"><span>{{ p.name }}</span><span class="repo-q">×{{ p.qty }}</span></div> }
                <div class="repo-msg"><i class="pi pi-info-circle"></i> Detectado en revisión de frigobar</div>
                <button class="cta repo-btn" (click)="openRepo(r)"><i class="pi pi-box"></i> Reponer ahora</button>
              </div>
            }
          </article>
        } @empty { <p class="muted">No hay habitaciones pendientes de limpieza.</p> }
      </div>
    </section>

    <!-- Iniciar limpieza: FASE 1 (Recoger) → Confirmar Recojo -->
    <p-dialog [(visible)]="iniciarVisible" [modal]="true"
              [header]="(iniStep === 'fase1' ? 'Recojo · Habitación ' : 'Confirmar Recojo · Habitación ') + (selRoom?.number || '')"
              [style]="{ width: '56rem', maxWidth: '97vw' }" styleClass="dk-dialog">
      @if (iniStep === 'fase1') {
        <div class="rec-head">
          <div class="rh-main">
            <div class="rh-room"><b>Habitación {{ selRoom?.number }}</b> <span class="rh-sep">|</span> {{ selRoom?.typeName }} · Piso {{ selRoom?.floor || '-' }}</div>
            <h2 class="rh-title">ÍTEMS A RECOGER</h2>
            <p class="rh-sub">Para avanzar, selecciona qué prenda se queda o se retira.</p>
          </div>
          <div class="rh-note"><i class="pi pi-info-circle"></i> En sábanas y toallas, si alguna prenda está robada o deteriorada, selecciónala en el botón correspondiente.</div>
        </div>
        @for (sec of sections(); track sec.key) {
          <div class="cat">
            <div class="cat-hd" [style.background]="sec.color">{{ sec.label }}</div>
            <div class="cat-cols"><span>ÍTEM</span><span class="c-est">ESTADO</span>@if (sec.hasInc) { <span class="c-inc">INCIDENCIA</span> }</div>
            @for (u of sec.rows; track u.uid) {
              <div class="urow">
                <div class="u-it">
                  <div class="u-top"><span class="u-name">{{ u.item.name }}</span> <span class="u-tag" [class.adic]="u.tipo === 'ADICIONAL'">{{ u.tipo }}</span></div>
                  <div class="u-clasif">{{ u.clasif }}</div>
                </div>
                <div class="u-est">
                  @if (u.tipo === 'BASE') {
                    <button class="ub queda" [class.on]="u.decision === 'QUEDA' && !u.incidencia" [disabled]="!!u.incidencia" (click)="setDecision(u, 'QUEDA')"><i class="pi pi-shopping-bag"></i> Se queda</button>
                  }
                  <button class="ub retira" [class.on]="u.decision === 'RETIRA' && !u.incidencia" [disabled]="!!u.incidencia" (click)="setDecision(u, 'RETIRA')"><i class="pi pi-shopping-bag"></i> Se retira</button>
                </div>
                @if (sec.hasInc) {
                  <div class="u-inc">
                    <button class="ub inci" [class.on]="!!u.incidencia" (click)="openIncidencia(u)">{{ u.incidencia ? incLabel(u.incidencia) : 'ROBADA / DETERIORO' }}</button>
                  </div>
                }
              </div>
            }
          </div>
        } @empty { <p class="muted" style="padding:1rem">Esta habitación aún no tiene ropa dotada. Cárgala primero en <b>Inventario Inicial (Habitaciones)</b> antes de iniciar la limpieza.</p> }
      } @else {
        <p class="sub">Revisa el resumen de tu selección antes de confirmar</p>
        <div class="confbox recoger">
          <div class="cb-h">Se retiran / incidencias ({{ recogerList().length }})</div>
          @for (u of recogerList(); track u.uid) { <div class="cb-row"><span>{{ u.item.name }}</span><span class="ok-badge" [class.inc]="!!u.incidencia">{{ u.incidencia ? incLabel(u.incidencia) : 'SE RETIRA' }}</span></div> }
          @if (!recogerList().length) { <div class="cb-row muted">Ninguno</div> }
        </div>
        <div class="confbox dejar">
          <div class="cb-h">Se quedan ({{ dejarList().length }})</div>
          @for (u of dejarList(); track u.uid) { <div class="cb-row"><span>{{ u.item.name }}</span><span class="ok-badge stay">SE QUEDA</span></div> }
          @if (!dejarList().length) { <div class="cb-row muted">Ninguno</div> }
        </div>
        <div class="rep-info"><p><i class="pi pi-info-circle"></i> <strong>¿Estás seguro?</strong></p><p>Una vez confirmado, esta acción registrará el recojo de items y no podrá deshacerse. Si cometiste un error, presiona "Volver" para corregir.</p></div>
      }
      <ng-template pTemplate="footer">
        @if (iniStep === 'fase1') {
          <p-button label="Cancelar" [text]="true" (onClick)="iniciarVisible = false" />
          @if (!allValid()) { <span class="need"><i class="pi pi-exclamation-circle"></i> Faltan ítems por marcar</span> }
          <p-button label="Siguiente" icon="pi pi-arrow-right" iconPos="right" [disabled]="!allValid()" (onClick)="iniStep = 'confirmar'" />
        } @else {
          <p-button label="Volver" icon="pi pi-arrow-left" severity="secondary" (onClick)="iniStep = 'fase1'" />
          <p-button label="Confirmar Recojo" icon="pi pi-check" [loading]="busy()" (onClick)="confirmRecojo()" />
        }
      </ng-template>
    </p-dialog>

    <!-- Incidencia de una unidad (Robada/Ausente vs Deteriorada) -->
    <p-dialog [(visible)]="incVisible" [modal]="true" header="Registrar incidencia" [style]="{ width: '26rem', maxWidth: '94vw' }" styleClass="dk-dialog">
      <p class="sub">{{ incUnit?.item?.name }} — ¿qué ocurrió con esta unidad?</p>
      <div class="inc-opts">
        <button class="inc-op rob" (click)="setIncidencia('ROBADA')"><i class="pi pi-ban"></i> <b>Robada / Ausente</b><small>No está físicamente en la habitación.</small></button>
        <button class="inc-op det" (click)="setIncidencia('DETERIORADA')"><i class="pi pi-exclamation-triangle"></i> <b>Deteriorada</b><small>Existe pero dañada: se retira y se repone.</small></button>
      </div>
      <ng-template pTemplate="footer">
        @if (incUnit?.incidencia) { <p-button label="Quitar incidencia" severity="secondary" [text]="true" (onClick)="clearIncidencia()" /> }
        <p-button label="Cerrar" [text]="true" (onClick)="incVisible = false" />
      </ng-template>
    </p-dialog>

    <!-- Finalizar limpieza: Reposición → Revisión de Mantenimiento -->
    <p-dialog [(visible)]="finVisible" [modal]="true" [header]="finStep === 'reposicion' ? '' : ('Revisión de Mantenimiento · Hab. ' + (finRoom?.number || ''))" [style]="{ width: '44rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      @if (finStep === 'reposicion') {
        <div class="rep-head">
          <div class="rep-title">DOTACIÓN BASE · HABITACIÓN {{ finRoom?.number }}</div>
          <div class="rep-sub">CADA CATEGORÍA DEBE QUEDAR COMPLETA SEGÚN SU DOTACIÓN</div>
          <div class="rep-instr">Resuelve cada faltante (reponer o verificar presente) y cada exceso antes de finalizar.</div>
        </div>

        @if (repoLoading()) {
          <p class="muted center" style="padding:1.4rem"><i class="pi pi-spin pi-spinner"></i> Cargando dotación…</p>
        } @else {
          @for (ln of repoLines(); track ln.key) {
            <div class="cat">
              <div class="cat-hd" [style.background]="sectionColor(ln.sectionKey)">
                {{ ln.category }}{{ ln.size ? ' · ' + ln.size : '' }}
                <span class="dot-state" [class.ok]="lineResolved(ln)" [class.bad]="!lineResolved(ln)">{{ lineStateLabel(ln) }}</span>
              </div>
              <div class="dot-meta">Dotación: <b>{{ ln.required }}</b> · Presente: <b>{{ ln.presentAfterPickup }}</b></div>
              @for (s of ln.slots; track s.uid) {
                <div class="slot" [class.off]="!slotResolved(s)">
                  @if (s.kind === 'SHORTFALL') {
                    <div class="slot-top"><i class="pi pi-arrow-down"></i> Falta 1 prenda</div>
                    <div class="slot-modes">
                      <button type="button" [class.on]="s.mode==='FISICO'" [disabled]="!ln.variants.length" (click)="setSlotMode(s, 'FISICO', ln)"><i class="pi pi-box"></i> Reponer físico</button>
                      <button type="button" [class.on]="s.mode==='REGULARIZA'" (click)="setSlotMode(s, 'REGULARIZA', ln)"><i class="pi pi-check-square"></i> Ya está (regularizar)</button>
                    </div>
                    @if (s.mode === 'FISICO') {
                      <p-select [options]="ln.variants" optionLabel="name" optionValue="linenItemId" [ngModel]="s.linenItemId" (onChange)="s.linenItemId = $event.value" placeholder="Elige del subalmacén…" styleClass="wsel" appendTo="body" />
                      @if (!ln.variants.length) { <div class="req"><i class="pi pi-exclamation-triangle"></i> Sin stock en el subalmacén — usa «Ya está» si la prenda está físicamente.</div> }
                    } @else if (s.mode === 'REGULARIZA') {
                      <p-select [options]="ln.catalog" optionLabel="name" optionValue="linenItemId" [ngModel]="s.linenItemId" (onChange)="s.linenItemId = $event.value" placeholder="¿Qué prenda está físicamente?" styleClass="wsel" appendTo="body" />
                      <small class="muted">No descuenta del almacén: corrige el registro de una prenda que ya está en la habitación.</small>
                    } @else { <div class="req"><i class="pi pi-exclamation-triangle"></i> Elige cómo resolver el faltante.</div> }
                  } @else {
                    <div class="slot-top"><i class="pi pi-arrow-up"></i> Sobra 1 prenda</div>
                    <div class="slot-modes">
                      <button type="button" [class.on]="s.mode==='LAVANDERIA'" (click)="setSlotMode(s, 'LAVANDERIA', ln)"><i class="pi pi-inbox"></i> Retirar a lavandería</button>
                      <button type="button" [class.on]="s.mode==='REGISTRO'" (click)="setSlotMode(s, 'REGISTRO', ln)"><i class="pi pi-pencil"></i> No existe (corregir)</button>
                    </div>
                    <p-select [options]="ln.currentItems" optionLabel="name" optionValue="linenItemId" [ngModel]="s.linenItemId" (onChange)="s.linenItemId = $event.value" placeholder="¿Qué prenda?" styleClass="wsel" appendTo="body" />
                    @if (!s.mode) { <div class="req"><i class="pi pi-exclamation-triangle"></i> Elige cómo resolver el exceso.</div> }
                  }
                </div>
              }
              @if (!ln.slots.length) { <div class="dot-ok"><i class="pi pi-check-circle"></i> Completa</div> }
            </div>
          } @empty { <p class="muted center" style="padding:1.2rem">Esta habitación no tiene dotación base configurada.</p> }

          @if (repoAmenities().length) {
            <div class="cat">
              <div class="cat-hd" [style.background]="sectionColor('AMENITIES')">AMENITIES</div>
              @for (a of repoAmenities(); track a.uid) {
                <div class="urow rep"><div class="u-it"><div class="u-top"><span class="u-name">{{ a.subName || a.recogidoName || a.name }}</span> <span class="u-tag">BASE</span></div><div class="u-clasif">{{ a.category || 'Amenities' }}</div></div></div>
              }
            </div>
          }
          @if (adicRetirados().length) {
            <div class="adic-info">
              <div class="adic-hd"><i class="pi pi-arrow-up-right"></i> ADICIONALES RETIRADOS (no se reponen)</div>
              @for (a of adicRetirados(); track a.name) {
                <div class="adic-row"><span>{{ a.name }}</span><span class="adic-tag">ADICIONAL</span></div>
              }
            </div>
          }
        }
      } @else {
        <p class="hint"><i class="pi pi-info-circle"></i> Verifica el estado de la habitación e informa cualquier problema detectado.</p>
        <h4 class="q">¿Todo está en buen estado?</h4>
        <div class="okno">
          <button [class.on]="todoOk === true" (click)="setOk(true)"><i class="pi pi-check-circle"></i> Sí, todo OK</button>
          <button class="no" [class.on]="todoOk === false" (click)="setOk(false)"><i class="pi pi-exclamation-circle"></i> No, hay problemas</button>
        </div>
        @if (todoOk === false) {
          <h4>Selecciona los items con problemas</h4>
          <div class="cats">
            @for (c of cats; track c.key) {
              <div class="cat" [class.open]="c.selected">
                <button class="cat-h" (click)="c.selected = !c.selected"><input type="checkbox" [checked]="c.selected" /> {{ c.label }} <i class="pi" [class.pi-chevron-down]="c.selected" [class.pi-chevron-right]="!c.selected"></i></button>
                @if (c.selected) {
                  <div class="cat-b">
                    <small class="muted">{{ c.hint }}</small>
                    <label>Selecciona la Falla Detectada *</label>
                    <p-select [options]="fallaOpts(c.key)" optionLabel="label" optionValue="value" [ngModel]="c.faultTypeId" (onChange)="onCatFalla(c, $event.value)" placeholder="Selecciona una falla..." styleClass="wsel" appendTo="body" />
                    @if (!c.faultTypeId) { <div class="req"><i class="pi pi-exclamation-triangle"></i> Selecciona una falla específica para continuar</div> }
                    @else if (c.severity) { <div class="sev-line">Gravedad: <span class="sevb" [class.leve]="c.severity==='LEVE'" [class.inter]="c.severity==='INTERMEDIA'" [class.crit]="c.severity==='CRITICA'">{{ sevShort(c.severity) }}</span>@if (c.severity==='CRITICA') { <span class="sev-warn"><i class="pi pi-lock"></i> bloquea el alquiler</span> }</div> }
                    <label>Observación</label>
                    <textarea [(ngModel)]="c.observacion" rows="2" placeholder="Describe el problema..."></textarea>
                  </div>
                }
              </div>
            }
          </div>
          <label>Observaciones Generales (Opcional)</label>
          <input pInputText [(ngModel)]="obsGenerales" placeholder="Comentarios adicionales sobre la habitación..." />
        }
      }
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="finVisible = false" />
        @if (finStep === 'reposicion') {
          <p-button label="Siguiente" icon="pi pi-arrow-right" iconPos="right" [disabled]="!reposicionCompleta()" (onClick)="finStep = 'revision'" />
        } @else {
          <p-button label="Finalizar Limpieza" icon="pi pi-check" [disabled]="!canFinalizar()" [loading]="busy()" (onClick)="confirmFinalizar()" />
        }
      </ng-template>
    </p-dialog>

    <!-- Mantenimiento Periódico (Finalizar Revisión Periódica) -->
    <p-dialog [(visible)]="revPerVisible" [modal]="true" [header]="'Mantenimiento Periódico - Hab. ' + (revPerRoom?.number || '')" [style]="{ width: '42rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <p class="sub">Marca los items con problemas y selecciona las acciones periódicas realizadas.</p>
      <div class="rev-status" [class.bad]="revHasProblems()">
        <i class="pi" [class.pi-check-circle]="!revHasProblems()" [class.pi-exclamation-circle]="revHasProblems()"></i>
        <div><strong>{{ revHasProblems() ? 'Problemas detectados' : 'Sin problemas detectados' }}</strong><br><small>{{ revCats.length }} items | {{ selAcc().length }} acciones seleccionadas</small></div>
      </div>

      <h4 class="rp-h"><i class="pi pi-exclamation-triangle"></i> Marcar items con problemas</h4>
      <div class="cats">
        @for (c of revCats; track c.key) {
          <div class="cat" [class.open]="c.selected">
            <button class="cat-h" (click)="c.selected = !c.selected"><input type="checkbox" [checked]="c.selected" /> {{ c.label }} <i class="pi" [class.pi-chevron-down]="c.selected" [class.pi-chevron-right]="!c.selected"></i></button>
            @if (c.selected) {
              <div class="cat-b">
                <label>Selecciona la Falla Detectada *</label>
                <p-select [options]="fallasFor(c.key)" [(ngModel)]="c.falla" placeholder="Selecciona una falla..." styleClass="wsel" />
                @if (!c.falla) { <div class="req"><i class="pi pi-exclamation-triangle"></i> Selecciona una falla específica para continuar</div> }
                <label>Observación</label><textarea [(ngModel)]="c.observacion" rows="2" placeholder="Describe el problema..."></textarea>
              </div>
            }
          </div>
        }
      </div>

      <div class="acc-box" [class.warn]="selAcc().length === 0">
        <div class="acc-head"><span><i class="pi pi-sync"></i> Acciones Periódicas Realizadas</span><span class="acc-count">{{ selAcc().length }} seleccionadas</span></div>
        <small class="muted">Selecciona las acciones periódicas que realizaste (mínimo 1).</small>
        <div class="acc-grid">
          @for (a of revActions; track a.label) {
            <label class="acc" [class.on]="a.sel"><input type="checkbox" [(ngModel)]="a.sel" /> {{ a.label }}</label>
          }
        </div>
        @if (selAcc().length === 0) { <div class="req"><i class="pi pi-exclamation-triangle"></i> Debes seleccionar al menos 1 acción periódica</div> }
      </div>

      <div class="rp-foot">
        <div><label>Turno</label><div class="turno-chip"><i class="pi pi-moon"></i> {{ turnoActual() }} <span class="auto">Automático</span></div></div>
        <div><label>Imagen (Obligatoria)</label>
          <div class="foto-row">
            <label class="foto-btn"><i class="pi pi-camera"></i> {{ revFoto() ? 'Cambiar foto' : 'Tomar Foto' }}<input type="file" accept="image/*" capture="environment" (change)="onFoto($event)" hidden /></label>
            @if (revFoto(); as f) { <img [src]="f" class="foto-prev" alt="foto capturada" (click)="fotoZoom.set(f)" /> }
          </div>
        </div>
      </div>
      <label>Observaciones Generales</label>
      <textarea [(ngModel)]="revObs" rows="2" placeholder="Comentarios adicionales (opcional)..."></textarea>

      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="revPerVisible = false" />
        <p-button [label]="revHasProblems() ? 'Finalizar con observación' : 'Finalizar - Todo OK'" icon="pi pi-check-circle" [disabled]="!canRevPer()" [loading]="busy()" (onClick)="confirmRevPer()" />
      </ng-template>
    </p-dialog>

    <!-- Zoom de la foto capturada -->
    <p-dialog [visible]="!!fotoZoom()" (visibleChange)="fotoZoom.set(null)" [modal]="true" header="Foto capturada" [style]="{ width: 'auto', maxWidth: '95vw' }" [dismissableMask]="true" styleClass="dk-dialog">
      @if (fotoZoom(); as f) { <img [src]="f" class="foto-zoom" alt="foto capturada" /> }
    </p-dialog>

    <!-- Confirmar entrega de suministro -->
    <p-dialog [(visible)]="delVisible" [modal]="true" [header]="''" [style]="{ width: '46rem', maxWidth: '96vw' }" styleClass="dk-dialog">
      <div class="dl-head">
        <div class="dl-title">PRENDAS A ENTREGAR · HABITACIÓN {{ delGroup?.room }}</div>
        <div class="dl-sub">{{ delCount() }} PRENDA(S) SOLICITADA(S) POR RECEPCIÓN</div>
        <div class="dl-instr">Si alguna prenda es diferente, presiona <span class="chg-tag"><i class="pi pi-sync"></i> CAMBIAR</span>.</div>
      </div>

      @if (delLoading()) { <p class="muted center" style="padding:1rem">Cargando prendas…</p> }
      @else {
        <div class="cat">
          <div class="cat-cols dl"><span>TIPO</span><span>COLOR</span><span class="c-acc">ACCIÓN</span></div>
          @for (r of delRows(); track r.key) {
            <div class="urow dl" [class.off]="!r.chosenId">
              <div class="u-it"><div class="u-top"><span class="u-name">{{ r.tipo }}</span></div><div class="u-clasif">{{ r.size || 'Estándar' }}</div></div>
              <div class="dl-color">{{ r.chosenName || 'Seleccionar prenda' }}</div>
              <div class="u-acc">
                @if (r.variants.length > 1) { <button class="chg" (click)="cambiarDeliver(r)"><i class="pi pi-sync"></i> CAMBIAR</button> }
                @else if (!r.chosenId) { <span class="nostock"><i class="pi pi-exclamation-triangle"></i> Sin stock</span> }
              </div>
            </div>
          } @empty { <div class="urow"><span class="muted" style="padding:.5rem">No hay prendas por entregar.</span></div> }
        </div>

        <!-- Solicitudes (cortesía / observación) + rechazo por solicitud -->
        @for (s of delSupplies(); track s.id) {
          <div class="dl-sol">
            <div class="dl-sol-i"><b>{{ s.concept }}</b> <span class="sol-q">{{ s.quantity }} u.</span> @if (s.courtesy) { <span class="cort-badge"><i class="pi pi-gift"></i> Cortesía</span> } @if (s.courtesyReason) { <small>· {{ s.courtesyReason }}</small> }</div>
            @if (rejectingId === s.id) {
              <div class="dl-rej">
                <input pInputText [(ngModel)]="rejectReason" placeholder="Motivo del rechazo (breve)" />
                <button class="rej-ok" [disabled]="busy()" (click)="confirmRejectSupply(s)">Confirmar rechazo</button>
                <button class="rej-x" (click)="cancelReject()">Cancelar</button>
              </div>
            } @else {
              <button class="rej-link" (click)="startReject(s)"><i class="pi pi-times-circle"></i> Rechazar solicitud</button>
            }
          </div>
        }
      }

      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="delVisible = false" />
        <p-button label="Entregar" icon="pi pi-check" iconPos="right" severity="success" [disabled]="!canDeliver()" [loading]="busy()" (onClick)="confirmDeliver()" />
      </ng-template>
    </p-dialog>

    <!-- Inspección de frigobar (mismo modal que usa Recepción en el folio; aquí origen = HOUSEKEEPING) -->
    <app-frigobar-inspection [(visible)]="inspVisible" [stayId]="inspStayId" [roomNumber]="inspRoomNumber" origin="HOUSEKEEPING" (confirmed)="reload()" />

    <!-- Reposición de frigobar (mismo modal parcial que el folio/rack) -->
    <app-frigobar-reposition [(visible)]="repoVisible" [reviewId]="repoReviewId" [roomId]="repoRoomId" [roomNumber]="repoRoomNumber" contextLabel="Limpieza" (confirmed)="reload()" />
  `,
  styles: [
    `
      .gl { background: #0b1410; min-height: 100%; margin: -1.5rem; padding: 1.5rem; color: #e6efe9; }
      h1 { margin: 0; color: #fff; } h3 { margin: 1.4rem 0 0.7rem; color: #34d399; } h3.rep { color: #f87171; }
      .count { background: #7f1d1d; color: #fff; border-radius: 999px; padding: 0.1rem 0.6rem; font-size: 0.8rem; margin-left: 0.4rem; }
      .top { display: flex; align-items: center; justify-content: space-between; }
      .refresh { background: #12231b; border: 1px solid #1f3a2c; color: #b9f0d6; border-radius: 8px; padding: 0.5rem 0.8rem; cursor: pointer; }
      .muted { color: #8aa499; } .center { text-align: center; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px,1fr)); gap: 1rem; }
      .card { background: linear-gradient(160deg, #14352a, #0e241c); border: 1px solid #1f3a2c; border-radius: 14px; padding: 1.1rem; display: flex; flex-direction: column; gap: 0.3rem; }
      /* Color por TIPO de limpieza: check-out = naranja, renovación = fucsia (adicional/suministro = turquesa, ver .sup-pend). */
      .card.checkout { background: linear-gradient(160deg, #c2410c 0%, #9a3412 100%); border-color: #ea580c; color: #fff5ed; }
      .card.renewal { background: linear-gradient(160deg, #a21caf 0%, #86198f 55%, #701a75 100%); border-color: #d946ef; color: #fdf4ff; }
      /* "En curso" no cambia el color de tipo: solo agrega un resplandor ámbar. */
      .card.curso { box-shadow: inset 0 0 0 2px #fbbf24, 0 0 16px rgba(251,191,36,0.35); }
      .kind-badge { font-size: 0.62rem; font-weight: 800; border-radius: 999px; padding: 0.15rem 0.5rem; display: inline-flex; align-items: center; gap: 0.3rem; white-space: nowrap; }
      .kind-badge.rn { background: rgba(255,255,255,0.22); color: #fff; } .kind-badge.co { background: rgba(0,0,0,0.28); color: #ffedd5; }
      .card.repaso { background: linear-gradient(160deg, #5b1a1a, #3a0d0d); border-color: #b91c1c; }
      .card.revision { background: linear-gradient(160deg, #3b1c63, #1e1040); border-color: #7c3aed; }
      .card.mantenimiento { background: linear-gradient(160deg, #b91c1c, #7f1d1d); border-color: #ef4444; }
      .count.red { background: #ef4444; } .count.amber { background: #ea7a0b; }
      h3.sup-t { color: #fbbf24; } h3.sup-t .pi { color: #ea7a0b; }
      .card.sup-pend { background: linear-gradient(160deg, #0e7490 0%, #0891b2 55%, #06b6d4 100%); border-color: #22d3ee; text-align: center; align-items: center; position: relative; color: #ecfeff; }
      .card.sup-pend .sp-qty { position: absolute; top: 0.7rem; right: 0.8rem; min-width: 1.7rem; height: 1.7rem; padding: 0 0.45rem; border-radius: 999px; background: #ef4444; color: #fff; font-weight: 800; font-size: 0.9rem; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 2px 6px rgba(0,0,0,0.4); }
      .card.sup-pend .sp-badge { align-self: center; background: #ea7a0b; color: #fff; font-weight: 800; font-size: 0.7rem; border-radius: 999px; padding: 0.22rem 0.75rem; display: inline-flex; align-items: center; gap: 0.3rem; margin-bottom: 0.3rem; }
      .card.sup-pend .num { font-size: 1.7rem; }
      .cta.suministrar { background: #10b981; color: #06281c; }
      .cta.suministrar:hover { background: #34d399; }
      .del-head { display: flex; align-items: center; gap: 0.5rem; font-size: 1.25rem; font-weight: 800; color: #fff; } .del-head .pi { color: #ea7a0b; }
      .instr { background: rgba(37,99,235,0.1); border: 1px solid rgba(37,99,235,0.4); border-radius: 10px; padding: 0.8rem 1rem; color: #cdd8e6; font-size: 0.88rem; margin-bottom: 0.8rem; } .instr strong { color: #93c5fd; }
      .del-h { margin: 0 0 0.5rem; color: #cdd8e6; font-size: 0.9rem; }
      .del-item { display: flex; gap: 0.7rem; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 12px; padding: 0.9rem 1rem; margin-bottom: 0.5rem; }
      .del-item .pi { color: #34d399; font-size: 1.2rem; } .del-item strong { font-size: 1rem; } .del-item .muted { color: #8aa499; }
      h3.ges { color: #fbbf24; } h3.rev { color: #a78bfa; }
      .count.purple { background: #5b21b6; color: #fff; }
      .dot-purple { width: 12px; height: 12px; border-radius: 50%; background: #a78bfa; box-shadow: 0 0 0 4px rgba(167,139,250,0.2); }
      .timer.rev-t { background: rgba(124,58,237,0.25); border-color: #7c3aed; color: #ddd6fe; }
      .timer.rev-t .t { color: #c4b5fd; }
      .cta.rev-btn { background: #7c3aed; }
      .card-top { display: flex; align-items: center; justify-content: space-between; }
      .dot-amber { width: 12px; height: 12px; border-radius: 50%; background: #fbbf24; box-shadow: 0 0 0 4px rgba(251,191,36,0.2); }
      .num { font-size: 1.3rem; font-weight: 800; color: #fff; } .ty { font-size: 0.78rem; text-transform: uppercase; opacity: 0.9; } .pi-flo { font-size: 0.78rem; opacity: 0.7; }
      .st { font-size: 0.85rem; opacity: 0.9; margin: 0.2rem 0; }
      .timer { display: flex; align-items: center; gap: 0.6rem; margin: 0.6rem 0; padding: 0.7rem 0.9rem; background: rgba(16,185,129,0.14); border: 1px solid #14633f; border-radius: 12px; color: #a7f3d0; }
      .timer .pi { font-size: 1.1rem; }
      .timer .t { display: block; font-size: 1.35rem; font-weight: 800; color: #6ee7b7; letter-spacing: 0.04em; }
      .timer small { color: #6b9b86; font-size: 0.72rem; }
      .timer.over { background: rgba(127,29,29,0.5); border-color: #b91c1c; color: #fecaca; animation: pulseOver 1.4s ease-in-out infinite; }
      .timer.over .pi { color: #fca5a5; } .timer.over .t { color: #fca5a5; } .timer.over small { color: #f87171; }
      @keyframes pulseOver { 0%,100% { box-shadow: 0 0 0 0 rgba(185,28,28,0.5); } 50% { box-shadow: 0 0 0 5px rgba(185,28,28,0); } }
      .overalert { display: flex; align-items: center; gap: 0.5rem; margin: 0.4rem 0 0.9rem; padding: 0.6rem 0.9rem; background: rgba(245,158,11,0.14); border: 1px solid #b45309; border-radius: 10px; color: #fbbf24; font-weight: 700; font-size: 0.9rem; }
      .cta { margin-top: 0.6rem; width: 100%; background: #ec4899; color: #fff; border: 0; border-radius: 10px; padding: 0.6rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.4rem; justify-content: center; }
      .cta.done { background: #10b981; }
      .cta.reject { margin-top: 0.4rem; background: transparent; border: 1px solid rgba(248,113,113,0.6); color: #fecaca; } .cta.reject:hover { background: rgba(248,113,113,0.12); } .cta.reject:disabled { opacity: 0.5; cursor: not-allowed; }
      .cta.frigo { margin-top: 0.4rem; background: transparent; border: 1px solid rgba(59,130,246,0.6); color: #bfdbfe; } .cta.frigo:hover { background: rgba(59,130,246,0.14); }
      .repo-card { margin-top: 0.55rem; background: rgba(127,29,29,0.28); border: 1px solid rgba(248,113,113,0.4); border-radius: 12px; padding: 0.65rem 0.75rem; text-align: left; }
      .repo-h { display: flex; align-items: center; gap: 0.5rem; } .repo-h > .pi { font-size: 1.2rem; color: #fbbf24; } .repo-h b { display: block; font-size: 0.86rem; } .repo-h small { opacity: 0.85; font-size: 0.68rem; letter-spacing: 0.04em; }
      .repo-sub { margin: 0.5rem 0 0.3rem; font-size: 0.66rem; font-weight: 700; opacity: 0.85; letter-spacing: 0.04em; }
      .repo-l { display: flex; justify-content: space-between; gap: 0.5rem; background: rgba(0,0,0,0.22); border-radius: 7px; padding: 0.35rem 0.55rem; margin-bottom: 0.25rem; font-weight: 600; font-size: 0.9rem; } .repo-q { font-weight: 800; }
      .repo-msg { margin: 0.4rem 0 0.1rem; font-size: 0.72rem; font-style: italic; color: #fde68a; display: flex; align-items: center; gap: 0.3rem; }
      .cta.repo-btn { margin-top: 0.5rem; background: rgba(248,113,113,0.16); border: 1px solid rgba(248,113,113,0.5); color: #fecaca; } .cta.repo-btn:hover { background: rgba(248,113,113,0.26); }
      .hint { background: #0e241c; border: 1px solid #1f3a2c; color: #9fe7c4; padding: 0.55rem 0.8rem; border-radius: 8px; font-size: 0.82rem; }
      .insp { width: 100%; border-collapse: collapse; margin-top: 0.6rem; }
      .insp th { text-align: left; padding: 0.5rem; color: #8aa499; font-size: 0.8rem; border-bottom: 1px solid #1f3a2c; } .insp th.ck, .insp td.ck { text-align: center; width: 5rem; }
      .insp td { padding: 0.55rem 0.5rem; border-bottom: 1px solid #14271f; }
      .dot { display: inline-block; width: 0.8rem; height: 0.8rem; border-radius: 50%; margin-right: 0.4rem; vertical-align: middle; border: 1px solid rgba(255,255,255,0.3); }
      .states button { background: transparent; border: 1px solid #2a3f33; color: #cde8db; border-radius: 7px; padding: 0.3rem 0.6rem; cursor: pointer; font-size: 0.75rem; margin-right: 0.3rem; }
      .states .ok.on { background: #10b981; border-color: #10b981; color: #06281c; font-weight: 700; }
      .states .rob.on { background: #ef4444; border-color: #ef4444; color: #fff; }
      .states .det.on { background: #f59e0b; border-color: #f59e0b; color: #3a2606; font-weight: 700; }

      /* FASE 1 (Iniciar limpieza) */
      .sub { color: #8aa499; margin: 0 0 0.8rem; font-size: 0.85rem; }
      .instr { background: rgba(59,130,246,0.08); border: 1px solid #1e40af; border-radius: 10px; padding: 0.8rem 1rem; margin-bottom: 1rem; color: #cdd8e6; font-size: 0.8rem; }
      .instr strong { color: #93c5fd; display: block; margin-bottom: 0.4rem; } .instr p { margin: 0.25rem 0; } .instr b { color: #e6efe9; }
      .insp2 { border: 1px solid #1f3a2c; border-radius: 10px; overflow: hidden; }
      .ir { display: grid; grid-template-columns: 2fr 0.7fr 2fr 1fr; gap: 0.6rem; align-items: center; padding: 0.7rem 0.9rem; border-top: 1px solid #14271f; }
      .ir.ih { background: #12231b; border-top: 0; color: #8aa499; font-size: 0.75rem; }
      .ir .it strong { display: block; } .ir .it small { color: #8aa499; }
      .oblig { color: #fbbf24; } .qb { background: #14271f; border-radius: 999px; padding: 0.1rem 0.6rem; font-weight: 700; }
      .states2 { display: flex; gap: 0.3rem; flex-wrap: wrap; }
      .states2 button { background: #0b1410; border: 1px solid #2a3f33; color: #cde8db; border-radius: 7px; padding: 0.35rem 0.6rem; cursor: pointer; font-size: 0.74rem; }
      .states2 .ok.on { background: #10b981; border-color: #10b981; color: #06281c; font-weight: 700; }
      .states2 .rob.on { background: #ef4444; border-color: #ef4444; color: #fff; }
      .states2 .det.on { background: #f59e0b; border-color: #f59e0b; color: #3a2606; font-weight: 700; }
      .rc { text-align: center; } .ir .rc { display: flex; flex-direction: column; align-items: center; gap: 0.1rem; }
      .dash { color: #8aa499; font-weight: 700; font-size: 1.1rem; } .forced { color: #fbbf24; font-size: 0.66rem; }
      .ir-note { grid-column: 1 / -1; background: #0b1923; border-radius: 6px; padding: 0.4rem 0.6rem; color: #9fb0c3; font-size: 0.74rem; display: flex; align-items: center; gap: 0.4rem; }
      .done-bar { display: flex; align-items: center; justify-content: space-between; margin-top: 0.8rem; background: rgba(16,185,129,0.1); border: 1px solid #14633f; color: #6ee7b7; border-radius: 8px; padding: 0.6rem 0.9rem; font-size: 0.85rem; }
      .confbox { border-radius: 10px; padding: 0.9rem; margin-bottom: 0.8rem; }
      .confbox.recoger { border: 1px solid #14633f; } .confbox.dejar { border: 1px solid #6b4f2a; }
      .cb-h { font-weight: 700; margin-bottom: 0.5rem; } .confbox.recoger .cb-h { color: #6ee7b7; } .confbox.dejar .cb-h { color: #fbbf24; }
      .cb-row { display: flex; align-items: center; justify-content: space-between; padding: 0.45rem 0.6rem; border-radius: 8px; background: #0b1410; margin-bottom: 0.35rem; }
      .ok-badge { background: #00A83B; color: #fff; border-radius: 6px; padding: 0.1rem 0.5rem; font-size: 0.7rem; font-weight: 800; }
      .ok-badge.inc { background: #dc2626; } .ok-badge.stay { background: #2463F6; }

      /* ── Recojo por unidad (ÍTEMS A RECOGER) ── */
      .rec-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-bottom: 0.9rem; }
      .rh-room { font-size: 0.95rem; font-weight: 600; color: #cdd8e6; } .rh-room b { color: #fff; } .rh-sep { color: #46617a; margin: 0 0.3rem; }
      .rh-title { margin: 0.15rem 0 0.1rem; font-size: 1.4rem; font-weight: 800; color: #fff; letter-spacing: 0.02em; }
      .rh-sub { margin: 0; color: #9fb0c3; font-size: 0.92rem; }
      .rh-note { flex: 0 1 300px; display: flex; align-items: flex-start; gap: 0.45rem; background: rgba(37,99,235,0.1); border: 1px solid rgba(37,99,235,0.3); border-radius: 10px; padding: 0.6rem 0.8rem; color: #bcd0ea; font-size: 0.8rem; } .rh-note .pi { margin-top: 0.1rem; color: #60a5fa; }
      .cat { margin-bottom: 1rem; border: 1px solid #24455a; border-radius: 12px; overflow: hidden; }
      .cat-hd { padding: 0.5rem 0.9rem; font-weight: 800; color: #fff; letter-spacing: 0.05em; font-size: 0.95rem; text-shadow: 0 1px 2px rgba(0,0,0,0.4); }
      .cat-cols { display: flex; align-items: center; gap: 0.5rem; padding: 0.4rem 0.9rem; font-size: 0.68rem; font-weight: 700; letter-spacing: 0.05em; color: #8aa0bd; background: #0f1e28; border-bottom: 1px solid #1c3444; }
      .cat-cols span:first-child { flex: 1; } .cat-cols .c-est { width: 22rem; text-align: center; } .cat-cols .c-inc { width: 12rem; text-align: center; }
      .urow { display: flex; align-items: center; gap: 0.5rem; padding: 0.55rem 0.9rem; border-bottom: 1px solid #16283580; }
      .urow:last-child { border-bottom: 0; }
      .u-it { flex: 1; min-width: 0; }
      .u-top { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
      .u-name { font-weight: 700; font-size: 0.95rem; color: #fff; }
      .u-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.04em; border-radius: 5px; padding: 0.08rem 0.4rem; background: #2b4258; color: #9fc0e0; } .u-tag.adic { background: #B000F0; color: #fff; }
      .u-clasif { font-size: 0.8rem; color: #8aa0bd; margin-top: 0.1rem; }
      .u-est { display: flex; gap: 0.5rem; width: 22rem; justify-content: center; }
      .u-inc { width: 12rem; display: flex; justify-content: center; }
      .ub { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; border: 1px solid #2f4f6b; background: #14262f; color: #dbe7f0; border-radius: 9px; padding: 0.55rem 0.7rem; font-weight: 700; font-size: 0.85rem; cursor: pointer; min-width: 8.5rem; transition: filter 0.1s; }
      .ub:hover:not(:disabled) { filter: brightness(1.15); }
      .ub:disabled { opacity: 0.4; cursor: not-allowed; }
      .ub.queda.on { background: #2463F6; border-color: #2463F6; color: #fff; }
      .ub.retira.on { background: #00A83B; border-color: #00A83B; color: #fff; }
      .ub.inci { min-width: 11rem; border-color: #7f1d1d; color: #fca5a5; background: rgba(220,38,38,0.12); }
      .ub.inci.on { background: #dc2626; border-color: #dc2626; color: #fff; }
      .need { color: #f59e0b; font-size: 0.82rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; margin-right: auto; }
      /* Reposición (calcada del recojo) */
      .rep-head { padding: 0.1rem 0 0.8rem; }
      .rep-title { font-size: 1.35rem; font-weight: 800; color: #fff; letter-spacing: 0.02em; }
      .rep-sub { font-size: 0.95rem; font-weight: 700; color: #cfe0f5; margin-top: 0.15rem; letter-spacing: 0.03em; }
      .rep-instr { margin-top: 0.45rem; font-size: 0.85rem; color: #f87171; font-weight: 700; display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
      .chg-tag { display: inline-flex; align-items: center; gap: 0.3rem; background: #b6f23a; color: #1a2e05; border-radius: 6px; padding: 0.12rem 0.5rem; font-weight: 800; font-size: 0.78rem; letter-spacing: 0.03em; }
      .dot-state { float: right; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.03em; border-radius: 6px; padding: 0.1rem 0.5rem; }
      .dot-state.ok { background: #16a34a; color: #fff; } .dot-state.bad { background: #f59e0b; color: #1a1205; }
      .dot-meta { padding: 0.4rem 0.9rem; font-size: 0.82rem; color: #9fb3c8; border-bottom: 1px solid #16283580; }
      .dot-meta b { color: #e6eef7; }
      .dot-ok { padding: 0.5rem 0.9rem; color: #86efac; font-weight: 700; display: flex; align-items: center; gap: 0.4rem; font-size: 0.88rem; }
      .slot { padding: 0.6rem 0.9rem; border-bottom: 1px solid #16283580; display: flex; flex-direction: column; gap: 0.45rem; }
      .slot:last-child { border-bottom: 0; } .slot.off { background: rgba(245,158,11,0.06); }
      .slot-top { font-size: 0.85rem; font-weight: 700; color: #cbd5e1; display: flex; align-items: center; gap: 0.4rem; }
      .slot-modes { display: flex; gap: 0.5rem; flex-wrap: wrap; }
      .slot-modes button { display: inline-flex; align-items: center; gap: 0.4rem; background: #0f1c28; color: #cbd5e1; border: 1px solid #2a3f52; border-radius: 9px; padding: 0.45rem 0.8rem; font-weight: 700; font-size: 0.84rem; cursor: pointer; }
      .slot-modes button.on { background: #2463F6; color: #fff; border-color: #2463F6; }
      .slot-modes button:disabled { opacity: 0.45; cursor: not-allowed; }
      .req { font-size: 0.8rem; color: #f87171; font-weight: 700; display: flex; align-items: center; gap: 0.35rem; }
      .adic-info { margin-top: 0.9rem; border: 1px dashed #B000F0; border-radius: 8px; padding: 0.5rem 0.7rem; background: rgba(176,0,240,0.06); }
      .adic-hd { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.04em; color: #d59bff; display: flex; align-items: center; gap: 0.35rem; margin-bottom: 0.3rem; }
      .adic-row { display: flex; justify-content: space-between; align-items: center; padding: 0.2rem 0; color: #e7d6f5; font-size: 0.88rem; }
      .adic-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.04em; border-radius: 5px; padding: 0.08rem 0.4rem; background: #B000F0; color: #fff; }
      .cat-cols.rep span:first-child { flex: 1; } .cat-cols.rep .c-acc { width: 11rem; text-align: center; }
      .urow.rep { flex-wrap: wrap; } .urow.rep.off { opacity: 0.6; }
      .u-acc { width: 11rem; display: flex; justify-content: flex-end; }
      .chg { display: inline-flex; align-items: center; gap: 0.45rem; background: #b6f23a; color: #1a2e05; border: 0; border-radius: 10px; padding: 0.6rem 1.1rem; font-weight: 800; font-size: 0.9rem; letter-spacing: 0.03em; cursor: pointer; box-shadow: 0 1px 0 rgba(0,0,0,0.3); }
      .chg:hover { filter: brightness(1.05); } .chg .pi { font-size: 0.9rem; }
      .nostock { color: #f59e0b; font-size: 0.8rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; }
      .pick { width: 100%; display: flex; flex-wrap: wrap; gap: 0.4rem; margin-top: 0.5rem; padding-top: 0.5rem; border-top: 1px dashed #1c3444; }
      .pick-opt { display: inline-flex; align-items: center; gap: 0.4rem; background: #14262f; border: 1px solid #2f4f6b; color: #dbe7f0; border-radius: 9px; padding: 0.45rem 0.7rem; font-size: 0.84rem; cursor: pointer; }
      .pick-opt.on { background: #00A83B; border-color: #00A83B; color: #fff; }
      .pick-opt em { color: #8aa0bd; font-style: normal; } .pick-opt.on em { color: #d1fae5; } .pick-opt small { color: #8aa0bd; } .pick-opt.on small { color: #d1fae5; } .po-n { font-weight: 700; }
      .pick-opt:disabled { opacity: 0.4; cursor: not-allowed; }
      /* Modal PRENDAS A ENTREGAR */
      .dl-head { padding: 0.1rem 0 0.7rem; }
      .dl-title { font-size: 1.3rem; font-weight: 800; color: #fff; letter-spacing: 0.02em; }
      .dl-sub { font-size: 0.92rem; font-weight: 700; color: #cfe0f5; margin-top: 0.15rem; letter-spacing: 0.03em; }
      .dl-instr { margin-top: 0.45rem; font-size: 0.85rem; color: #f87171; font-weight: 700; display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
      .cat-cols.dl { display: grid; grid-template-columns: 1fr 12rem 11rem; gap: 0.5rem; }
      .cat-cols.dl .c-acc { width: auto; text-align: left; }
      .urow.dl { display: grid; grid-template-columns: 1fr 12rem 11rem; align-items: center; gap: 0.5rem; }
      .urow.dl .pick { grid-column: 1 / -1; }
      .dl-color { font-weight: 700; color: #fff; }
      .dl-sol { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; flex-wrap: wrap; border-top: 1px solid #16283580; padding: 0.5rem 0.2rem; }
      .dl-sol-i b { color: #e6edf5; } .dl-sol-i small { color: #8aa0bd; } .sol-q { color: #8aa0bd; font-size: 0.8rem; }
      .cort-badge { background: rgba(124,58,237,.18); color: #c4b5fd; border-radius: 999px; padding: 0.1rem 0.5rem; font-size: 0.72rem; font-weight: 700; }
      .rej-link { background: none; border: 0; color: #f87171; cursor: pointer; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.3rem; }
      .dl-rej { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
      .dl-rej input { background: #0f1a2b; border: 1px solid #243245; color: #e6edf5; border-radius: 8px; padding: 0.4rem 0.6rem; font: inherit; }
      .rej-ok { background: #dc2626; border: 0; color: #fff; border-radius: 8px; padding: 0.4rem 0.7rem; font-weight: 700; cursor: pointer; } .rej-ok:disabled { opacity: 0.5; }
      .rej-x { background: transparent; border: 1px solid #243245; color: #cdd8e6; border-radius: 8px; padding: 0.4rem 0.7rem; cursor: pointer; }
      .inc-opts { display: flex; flex-direction: column; gap: 0.6rem; margin-top: 0.4rem; }
      .inc-op { display: flex; flex-direction: column; align-items: flex-start; gap: 0.15rem; text-align: left; border-radius: 10px; padding: 0.7rem 0.9rem; cursor: pointer; border: 1px solid #2f4f6b; background: #14262f; color: #dbe7f0; }
      .inc-op b { font-size: 0.95rem; } .inc-op small { color: #8aa0bd; font-weight: 400; } .inc-op .pi { margin-right: 0.3rem; }
      .inc-op.rob:hover { border-color: #dc2626; background: rgba(220,38,38,0.1); } .inc-op.det:hover { border-color: #f59e0b; background: rgba(245,158,11,0.1); }

      /* Mantenimiento Periódico */
      .rev-status { display: flex; align-items: center; gap: 0.7rem; border: 1px solid #14633f; background: rgba(16,185,129,0.08); border-radius: 10px; padding: 0.8rem 1rem; color: #6ee7b7; margin-bottom: 1rem; }
      .rev-status.bad { border-color: #b45309; background: rgba(245,158,11,0.08); color: #fbbf24; }
      .rev-status .pi { font-size: 1.4rem; } .rev-status small { color: #8aa499; }
      .rp-h { color: #fbbf24; display: flex; align-items: center; gap: 0.4rem; margin: 0.8rem 0 0.5rem; }
      .acc-box { border: 1px solid #1f3a2c; border-radius: 12px; padding: 1rem; margin: 1rem 0; }
      .acc-box.warn { border-color: #6b4f2a; }
      .acc-head { display: flex; align-items: center; justify-content: space-between; color: #a78bfa; font-weight: 700; }
      .acc-count { background: #2e1065; color: #c4b5fd; border-radius: 999px; padding: 0.1rem 0.6rem; font-size: 0.72rem; }
      .acc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-top: 0.6rem; }
      .acc { display: flex; align-items: center; gap: 0.5rem; background: #0b1410; border: 1px solid #1f3a2c; border-radius: 10px; padding: 0.7rem 0.8rem; cursor: pointer; font-size: 0.85rem; }
      .acc.on { border-color: #7c3aed; color: #c4b5fd; }
      .rp-foot { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin: 0.6rem 0; }
      .turno-chip { background: #12231b; border: 1px solid #1f3a2c; border-radius: 10px; padding: 0.6rem 0.8rem; display: flex; align-items: center; gap: 0.5rem; }
      .turno-chip .auto { background: #14271f; color: #9fe7c4; border-radius: 999px; padding: 0.1rem 0.5rem; font-size: 0.7rem; margin-left: auto; }
      .foto-btn { display: inline-flex; align-items: center; gap: 0.5rem; background: #fbeef4; color: #be185d; border-radius: 10px; padding: 0.6rem 0.9rem; cursor: pointer; font-weight: 700; }
      .foto-row { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
      .foto-prev { width: 84px; height: 84px; object-fit: cover; border-radius: 8px; border: 1px solid #1f3a2c; cursor: zoom-in; }
      .foto-prev:hover { border-color: #34d399; }
      .foto-zoom { max-width: 80vw; max-height: 75vh; border-radius: 10px; display: block; }
      :host ::ng-deep .dk-dialog textarea { width: 100%; background: #0b1410; border: 1px solid #1f3a2c; color: #e6efe9; border-radius: 8px; padding: 0.5rem 0.7rem; font: inherit; }
      :host ::ng-deep .dk-dialog .p-dialog-content, :host ::ng-deep .dk-dialog .p-dialog-header, :host ::ng-deep .dk-dialog .p-dialog-footer { background: #0e1a14; color: #e6efe9; }
      .rep-info { background: rgba(59,130,246,0.1); border: 1px solid #1e40af; border-radius: 10px; padding: 0.8rem 1rem; color: #bfdbfe; font-size: 0.85rem; margin-top: 0.8rem; }
      .rep-info ul { margin: 0.3rem 0 0; padding-left: 1.1rem; }
      .ck-badge { background: #065f46; color: #6ee7b7; border-radius: 999px; padding: 0.1rem 0.5rem; font-size: 0.7rem; font-weight: 700; }
      .rep-h { color: #e6efe9; margin: 1rem 0 0.5rem; display: flex; align-items: center; gap: 0.4rem; }
      .rep-h .frac { background: #14271f; color: #9fe7c4; border-radius: 999px; padding: 0.1rem 0.5rem; font-size: 0.72rem; }
      .rep-tbl { border: 1px solid #1f3a2c; border-radius: 10px; overflow: hidden; }
      .rep-row { display: grid; grid-template-columns: 4rem 1.6fr 0.8fr 2fr; gap: 0.5rem; align-items: center; padding: 0.55rem 0.8rem; border-top: 1px solid #14271f; font-size: 0.82rem; }
      .rep-row.rh { background: #12231b; border-top: 0; color: #8aa499; font-size: 0.72rem; }
      .base { background: #064e3b; color: #6ee7b7; border: 1px solid #14633f; border-radius: 6px; padding: 0.1rem 0.45rem; font-size: 0.68rem; font-weight: 700; }
      .it strong { display: inline; } .it small { color: #8aa499; display: block; }
      .sz { display: inline-block; background: #14233a; color: #93c5fd; border-radius: 999px; padding: 0.05rem 0.45rem; font-size: 0.66rem; font-weight: 700; margin-left: 0.35rem; }
      .cant { color: #34d399; display: inline-flex; align-items: center; gap: 0.3rem; font-weight: 700; }
      .mant { background: #1e3a8a; color: #93c5fd; border-radius: 6px; padding: 0.1rem 0.5rem; font-size: 0.68rem; font-weight: 700; }
      .motivo { color: #9fe7c4; display: flex; align-items: center; gap: 0.4rem; }
      .refresh-i { background: transparent; border: 1px solid #14633f; color: #34d399; cursor: pointer; border-radius: 6px; padding: 0.1rem 0.45rem; font-size: 0.72rem; display: inline-flex; align-items: center; gap: 0.2rem; }
      .rep-row.norepo { background: rgba(180,35,24,0.08); }
      .norepo-msg { color: #f87171; display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.76rem; }
      .q { color: #34d399; margin: 0.8rem 0 0.5rem; }
      .okno { display: flex; gap: 0.6rem; margin-bottom: 0.8rem; }
      .okno button { flex: 1; background: #0e241c; border: 1px solid #1f3a2c; color: #e6efe9; border-radius: 10px; padding: 0.8rem; cursor: pointer; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; }
      .okno button.on { background: #10b981; color: #04130d; } .okno button.no.on { background: #ef4444; color: #fff; }
      .cats { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 0.6rem; }
      .cat { border: 1px solid #1f3a2c; border-radius: 10px; overflow: hidden; }
      .cat-h { width: 100%; background: #0e241c; border: 0; color: #e6efe9; padding: 0.7rem 0.9rem; cursor: pointer; display: flex; align-items: center; gap: 0.5rem; text-align: left; }
      .cat-h .pi { margin-left: auto; }
      .cat-b { padding: 0.7rem 0.9rem; display: flex; flex-direction: column; gap: 0.3rem; background: #0b1923; }
      .cat-b label { font-size: 0.8rem; color: #9fb0c3; margin-top: 0.3rem; }
      :host ::ng-deep .cat-b input, :host ::ng-deep .cat-b textarea, :host ::ng-deep .cat-b .wsel { width: 100%; }
      .cat-b textarea { background: #0b1410; border: 1px solid #1f3a2c; color: #e6efe9; border-radius: 8px; padding: 0.5rem 0.7rem; font: inherit; }
      .req { background: rgba(245,158,11,0.12); border: 1px solid #b45309; color: #fbbf24; border-radius: 8px; padding: 0.4rem 0.6rem; font-size: 0.78rem; display: flex; align-items: center; gap: 0.4rem; }
      .sev-line { display: flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; color: #9fb0c3; }
      .sevb { font-size: 0.72rem; font-weight: 800; border-radius: 999px; padding: 0.12rem 0.6rem; }
      .sevb.leve { color: #1f2937; background: #cbd5e1; }
      .sevb.inter { color: #7c2d12; background: #fcd34d; }
      .sevb.crit { color: #fff; background: #dc2626; }
      .sev-warn { color: #f87171; font-size: 0.76rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.25rem; }
    `,
  ],
})
export class GestionLimpiezaComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  private readonly toast = inject(MessageService);

  readonly rooms = signal<CleanRoom[]>([]);
  readonly linen = signal<LinenItem[]>([]);
  readonly rows = signal<UnitRow[]>([]);
  readonly busy = signal(false);
  // Inspección de frigobar (reusa el modal del folio; origen HOUSEKEEPING)
  inspVisible = false;
  inspStayId: string | null = null;
  inspRoomNumber = '';
  // Reposición de frigobar pendiente (reusa el modal de reposición)
  repoVisible = false;
  repoReviewId: string | null = null;
  repoRoomId: string | null = null;
  repoRoomNumber = '';
  // Incidencia (Robada/Deteriorada) por unidad
  incVisible = false;
  incUnit: UnitRow | null = null;
  /** Filas del recojo agrupadas por sección (SÁBANAS/TOALLAS/EDREDONES/AMENITIES), en orden fijo. */
  readonly sections = computed(() => {
    const groups = new Map<SectionKey, UnitRow[]>();
    for (const u of this.rows()) { const arr = groups.get(u.section) ?? []; arr.push(u); groups.set(u.section, arr); }
    return SECTION_ORDER.filter((k) => groups.has(k)).map((k) => ({ key: k, label: SECTION_META[k].label, color: SECTION_META[k].color, hasInc: SECTION_META[k].hasInc, rows: groups.get(k) as UnitRow[] }));
  });
  // Suministros pendientes (agrupados por habitación) para "Suministrar Habitación"
  readonly supplies = signal<Supply[]>([]);
  readonly supplyGroups = computed<SupplyGroup[]>(() => {
    const map = new Map<string, SupplyGroup>();
    for (const s of this.supplies()) {
      let g = map.get(s.roomId);
      if (!g) { g = { roomId: s.roomId, room: s.room, floor: s.floor, roomType: s.roomType, items: [] }; map.set(s.roomId, g); }
      g.items.push(s);
    }
    return [...map.values()];
  });
  delVisible = false;
  delGroup: SupplyGroup | null = null;
  readonly delRows = signal<DeliverRow[]>([]);
  readonly delSupplies = signal<DeliverSupply[]>([]);
  readonly delLoading = signal(false);
  rejectingId = ''; // solicitud en proceso de rechazo (motivo visible)
  rejectReason = '';
  iniciarVisible = false;
  iniStep: 'fase1' | 'confirmar' = 'fase1';
  selRoom: CleanRoom | null = null;

  // Finalizar limpieza (Reposición → Revisión de Mantenimiento)
  finVisible = false;
  finStep: 'reposicion' | 'revision' = 'reposicion';
  finRoom: CleanRoom | null = null;
  todoOk: boolean | null = null;
  obsGenerales = '';
  /** Conciliación de dotación BASE: una línea por categoría + sus slots de resolución. */
  readonly repoLines = signal<RepoLine[]>([]);
  readonly repoAmenities = signal<RepoRow[]>([]);
  readonly repoLoading = signal(false);
  /** Adicionales retirados en el recojo: se muestran como info (se retiran, NO se reponen). */
  readonly adicRetirados = signal<{ name: string; category?: string | null; size?: string | null }[]>([]);
  sectionColor(k: SectionKey): string { return SECTION_META[k].color; }
  /** Fija el modo de un slot y precarga una variante/diseño por defecto. */
  setSlotMode(s: RepoSlot, mode: RepoSlot['mode'], ln: RepoLine): void {
    s.mode = mode;
    if (mode === 'FISICO') s.linenItemId = ln.variants[0]?.linenItemId ?? null;
    else if (mode === 'REGULARIZA') s.linenItemId = ln.catalog[0]?.linenItemId ?? null;
    else s.linenItemId = ln.currentItems[0]?.linenItemId ?? null; // LAVANDERIA / REGISTRO
    this.repoLines.set([...this.repoLines()]);
  }
  slotResolved(s: RepoSlot): boolean {
    if (!s.mode) return false;
    return !!s.linenItemId;
  }
  lineResolved(ln: RepoLine): boolean { return ln.slots.every((s) => this.slotResolved(s)); }
  lineStateLabel(ln: RepoLine): string {
    if (!ln.slots.length) return 'OK';
    if (this.lineResolved(ln)) return 'Resuelto';
    return ln.shortfall ? `Faltan ${ln.shortfall}` : `Sobran ${ln.excess}`;
  }
  cats: { key: string; label: string; hint: string; selected: boolean; faultTypeId: string; falla: string; severity: FaultSeverity | ''; observacion: string }[] = [];
  // Catálogo unificado de fallas (mismo que "Reportar falla" de Recepción).
  readonly faultCatalog = signal<FaultCatalogCategory[]>([]);
  // Mantenimiento Periódico
  revPerVisible = false;
  revPerRoom: CleanRoom | null = null;
  revCats: { key: string; label: string; hint: string; selected: boolean; falla: string; observacion: string }[] = [];
  revActions: { label: string; sel: boolean }[] = [];
  readonly revFoto = signal<string | null>(null);
  readonly fotoZoom = signal<string | null>(null);
  revObs = '';
  private readonly CATS = [
    { key: 'MOBILIARIO', label: 'MOBILIARIO', hint: 'Revisar muebles, cajones, sillas.' },
    { key: 'ARTEFACTOS', label: 'ARTEFACTOS ELÉCTRICOS', hint: 'TV, frigobar, A/C, control remoto.' },
    { key: 'BANO', label: 'BAÑO', hint: 'Revisar baños: fugas, goteos, inodoro.' },
    { key: 'CAMA', label: 'CAMA/COLCHÓN/CABECERA', hint: 'Estado de cama, colchón, cabecera.' },
    { key: 'ELECTRICIDAD', label: 'ELECTRICIDAD/ILUMINACIÓN', hint: 'Focos, tomas, interruptores.' },
    { key: 'PAREDES', label: 'PAREDES', hint: 'Manchas, humedad, pintura.' },
    { key: 'PUERTA', label: 'PUERTA/CERRADURAS', hint: 'Chapas, seguros, bisagras.' },
    { key: 'VENTANAS', label: 'VENTANAS/ESPEJOS', hint: 'Vidrios, espejos, cortinas.' },
    { key: 'REPARACION', label: 'REPARACIÓN / REMODELACIÓN', hint: 'Trabajos mayores pendientes.' },
  ];
  private readonly tick = signal(0);
  private timer?: ReturnType<typeof setInterval>;
  // Tiempo límite de limpieza (Configuración Operativa); genera alerta al excederlo.
  readonly cleaningLimitMin = signal(12);
  /** Minutos transcurridos desde el inicio (reactivo al tick). */
  private elapsedMin(startedAt?: string | null): number {
    void this.tick();
    if (!startedAt) return 0;
    return (Date.now() - new Date(startedAt).getTime()) / 60000;
  }
  /** ¿La limpieza excedió el tiempo límite configurado? */
  overTime(startedAt?: string | null): boolean {
    const lim = this.cleaningLimitMin();
    return lim > 0 && !!startedAt && this.elapsedMin(startedAt) > lim;
  }
  /** Cantidad de limpiezas en curso que exceden el límite (para la alerta de cabecera). */
  readonly overTimeCount = computed(() => {
    void this.tick();
    return this.rooms().filter((r) => r.enCurso && this.overTime(r.startedAt)).length;
  });

  readonly repasoRooms = computed(() => this.rooms().filter((r) => r.repaso));
  readonly revisionRooms = computed(() => this.rooms().filter((r) => r.revision));
  readonly mantenimientoRooms = computed(() => this.rooms().filter((r) => r.mantenimiento && !r.enCurso));
  readonly normalRooms = computed(() => this.rooms().filter((r) => !r.repaso && !r.revision && !(r.mantenimiento && !r.enCurso)));

  ngOnInit(): void {
    this.reload();
    this.loadLinen();
    this.http.get<ApiResponse<FaultCatalogCategory[]>>(`${this.api}/fault-types/catalog`).subscribe({
      next: (res) => this.faultCatalog.set(res.data ?? []),
      error: () => {/* sin catálogo: el picker queda vacío */},
    });
    this.timer = setInterval(() => this.tick.update((v) => v + 1), 1000);
  }
  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Tiempo transcurrido HH:MM:SS desde el inicio de la limpieza. */
  elapsed(startedAt?: string | null): string {
    void this.tick();
    if (!startedAt) return '00:00:00';
    const ms = Date.now() - new Date(startedAt).getTime();
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(sec)}`;
  }

  /** Abre el modal de inspección de frigobar para la estancia activa de la habitación (origen HOUSEKEEPING). */
  openFrigoInsp(r: CleanRoom): void {
    if (!r.stayId) return;
    this.inspStayId = r.stayId;
    this.inspRoomNumber = r.number;
    this.inspVisible = true;
  }

  /** Abre el modal de reposición (parcial) para la reposición pendiente de la habitación. */
  openRepo(r: CleanRoom): void {
    // Faltante = Dotación Base − stock actual: se repone por habitación (puede no haber revisión, p. ej. tras una transferencia).
    if (!r.frigobarReposition) return;
    this.repoRoomId = r.id;
    this.repoReviewId = r.frigobarReposition.reviewId ?? null;
    this.repoRoomNumber = r.number;
    this.repoVisible = true;
  }

  reload(): void {
    this.http.get<ApiResponse<CleanRoom[]>>(`${this.api}/cleaning/rooms`).subscribe((r) => this.rooms.set(r.data ?? []));
    this.http.get<ApiResponse<Supply[]>>(`${this.api}/services/supplies?status=RESERVED`).subscribe((r) => this.supplies.set(r.data ?? []));
    this.http.get<ApiResponse<{ cleaningTimeLimitMin?: number }>>(`${this.api}/operations-config`)
      .subscribe((r) => { if (r.data?.cleaningTimeLimitMin != null) this.cleaningLimitMin.set(r.data.cleaningTimeLimitMin); });
  }

  /** Rechaza una limpieza SOLICITADA de renovación (el cliente no la quiso). No anula estadía ni renovación. */
  rechazar(r: CleanRoom): void {
    if (!confirm(`¿Rechazar la limpieza solicitada de la Hab. ${r.number}? La estadía y la renovación se conservan; solo se retira la solicitud de limpieza.`)) return;
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/${r.id}/reject-renewal`, {}).subscribe({
      next: () => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Limpieza rechazada', detail: `Hab. ${r.number}: solicitud retirada.` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo rechazar.' }); },
    });
  }

  groupQty(g: SupplyGroup): number { return g.items.reduce((n, it) => n + (it.quantity || 0), 0); }
  delCount(): number { return this.delRows().length; }

  /** Abre "PRENDAS A ENTREGAR": expande cada solicitud a 1 fila por unidad con una variante propuesta. */
  openDeliver(g: SupplyGroup): void {
    this.delGroup = g; this.delVisible = true; this.rejectingId = ''; this.rejectReason = '';
    this.delRows.set([]); this.delSupplies.set([]); this.delLoading.set(true);
    forkJoin(g.items.map((s) => this.http.get<ApiResponse<DeliverVariant[]>>(`${this.api}/services/supplies/${s.id}/variants`).pipe(map((r) => ({ s, variants: r.data ?? [] })))))
      .subscribe({
        next: (list) => {
          const rows: DeliverRow[] = []; const supplies: DeliverSupply[] = []; const usage = new Map<string, number>(); let seq = 0;
          for (const { s, variants } of list) {
            supplies.push({ id: s.id, concept: s.description, courtesy: !!s.courtesy, courtesyReason: s.courtesyReason, quantity: s.quantity });
            for (let u = 0; u < s.quantity; u++) {
              const v = variants.find((x) => x.available - (usage.get(x.id) ?? 0) > 0) ?? variants[0] ?? null;
              if (v) usage.set(v.id, (usage.get(v.id) ?? 0) + 1);
              rows.push({ key: `U${seq++}`, supplyId: s.id, tipo: s.category || 'Prenda', size: v?.size ?? null, chosenId: v?.id ?? null, chosenName: v?.name ?? '', variants });
            }
          }
          this.delRows.set(rows); this.delSupplies.set(supplies); this.delLoading.set(false);
        },
        error: () => { this.delLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudieron cargar las prendas.' }); },
      });
  }

  /** Stock libre de una variante para una fila (resta lo que ya eligieron las OTRAS filas). */
  freeFor(row: DeliverRow, v: DeliverVariant): number {
    const usedByOthers = this.delRows().filter((r) => r.key !== row.key && r.chosenId === v.id).length;
    return (v.available ?? 0) - usedByOthers;
  }
  /** CAMBIAR: sustituye el color por la SIGUIENTE variante compatible (mismo tipo/tamaño) con stock
   *  libre, recorriendo en círculo y respetando lo que usan las otras filas; sin selector. */
  cambiarDeliver(row: DeliverRow): void {
    const vs = row.variants;
    const start = Math.max(0, vs.findIndex((v) => v.id === row.chosenId));
    for (let step = 1; step <= vs.length; step++) {
      const v = vs[(start + step) % vs.length];
      if (v.id === row.chosenId) continue;
      if (this.freeFor(row, v) <= 0) continue;
      row.chosenId = v.id; row.chosenName = v.name; row.size = v.size;
      this.delRows.set([...this.delRows()]);
      return;
    }
    this.toast.add({ severity: 'info', summary: 'Sin alternativa', detail: 'No hay otro color disponible' });
  }
  canDeliver(): boolean { return !this.busy() && this.delRows().length > 0 && this.delRows().every((r) => !!r.chosenId); }

  /** ENTREGAR: confirma todas las unidades; cada solicitud se entrega con sus variantes (una sola vez). */
  confirmDeliver(): void {
    const g = this.delGroup; if (!g || !this.canDeliver()) return;
    const bySupply = new Map<string, string[]>();
    for (const r of this.delRows()) { const arr = bySupply.get(r.supplyId) ?? []; arr.push(r.chosenId as string); bySupply.set(r.supplyId, arr); }
    this.busy.set(true);
    forkJoin([...bySupply.entries()].map(([sid, units]) => this.http.post<ApiResponse<unknown>>(`${this.api}/services/supplies/${sid}/deliver`, { units }))).subscribe({
      next: () => { this.busy.set(false); this.delVisible = false; this.toast.add({ severity: 'success', summary: 'Entregado', detail: `Hab. ${g.room}: prendas entregadas y descontadas.` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo entregar.' }); this.reload(); },
    });
  }

  startReject(s: DeliverSupply): void { this.rejectingId = s.id; this.rejectReason = ''; }
  cancelReject(): void { this.rejectingId = ''; this.rejectReason = ''; }
  confirmRejectSupply(s: DeliverSupply): void {
    this.busy.set(true);
    this.http.post<ApiResponse<{ refund: number }>>(`${this.api}/services/supplies/${s.id}/reject`, { reason: this.rejectReason.trim() || undefined }).subscribe({
      next: (res) => {
        this.busy.set(false); this.rejectingId = '';
        const refund = res.data?.refund ?? 0;
        this.toast.add({ severity: 'warn', summary: 'Solicitud rechazada', detail: refund > 0 ? `Cargo anulado · Devolución pendiente S/ ${refund.toFixed(2)} (recepción).` : 'Cargo anulado.' });
        // Quitar la solicitud del modal; si no quedan, cerrar.
        this.delSupplies.set(this.delSupplies().filter((x) => x.id !== s.id));
        this.delRows.set(this.delRows().filter((r) => r.supplyId !== s.id));
        if (!this.delSupplies().length) this.delVisible = false;
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo rechazar.' }); },
    });
  }
  loadLinen(): void { this.http.get<ApiResponse<LinenItem[]>>(`${this.api}/cleaning/linen-items`).subscribe((r) => this.linen.set(r.data ?? [])); }
  typeLabel(t: string): string { return TYPE_LABEL[t] ?? t; }

  openIniciar(r: CleanRoom): void {
    this.selRoom = r;
    this.iniStep = 'fase1';
    this.rows.set([]);
    this.iniciarVisible = true;
    let seq = 0;
    // 1 UNIDAD FÍSICA = 1 FILA: se expande cada artículo dotado en `quantity` filas individuales.
    this.http.get<ApiResponse<{ items: { linenItemId: string; name: string; type: string; size?: string | null; color: string | null; quantity: number; baseQty?: number; adicionalQty?: number }[]; amenities: { productId: string; name: string; category?: string | null; reusable: boolean; quantity: number }[] }>>(`${this.api}/rooms/${r.id}/linen`).subscribe((res) => {
      const units: UnitRow[] = [];
      for (const it of res.data?.items ?? []) {
        const section = sectionOf(it.type, false);
        const clasif = it.size || this.typeLabel(it.type);
        const item: LinenItem = { id: it.linenItemId, type: it.type, name: it.name, color: it.color, reusable: true };
        const baseQty = it.baseQty ?? it.quantity; // sin desglose = todo BASE
        const adicQty = it.adicionalQty ?? Math.max(0, it.quantity - baseQty);
        for (let k = 0; k < baseQty; k++) units.push({ uid: `L${seq++}`, item, section, tipo: 'BASE', clasif, decision: null, incidencia: null });
        for (let k = 0; k < adicQty; k++) units.push({ uid: `L${seq++}`, item, section, tipo: 'ADICIONAL', clasif, decision: null, incidencia: null });
      }
      // Amenities dotados a la habitación (BASE, con decisión se queda/se retira).
      for (const a of res.data?.amenities ?? []) {
        const item: LinenItem = { id: 'amn-' + a.productId, type: 'AMENITY', name: a.name, reusable: a.reusable };
        for (let k = 0; k < a.quantity; k++) units.push({ uid: `A${seq++}`, item, section: 'AMENITIES', tipo: 'BASE', clasif: a.category || 'Amenity', decision: null, incidencia: null });
      }
      this.rows.set(units);
      // ADICIONAL: suministros pendientes de la habitación (retiro obligatorio).
      this.http.get<ApiResponse<{ id: string; room: string; description: string; quantity?: number }[]>>(`${this.api}/services/supplies?status=RESERVED`).subscribe((res2) => {
        const sups = (res2.data ?? []).filter((s) => s.room === r.number);
        if (!sups.length) return;
        const extras: UnitRow[] = [];
        for (const s of sups) {
          const item: LinenItem = { id: 'sup-' + s.id, type: 'AMENITY', name: s.description, reusable: true };
          const q = s.quantity ?? 1;
          for (let k = 0; k < q; k++) extras.push({ uid: `X${seq++}`, item, section: 'AMENITIES', tipo: 'ADICIONAL', clasif: 'Adicional', decision: null, incidencia: null });
        }
        if (extras.length) this.rows.set([...this.rows(), ...extras]);
      });
    });
  }

  incLabel(i: UnitIncidencia): string { return i === 'ROBADA' ? 'ROBADA / AUSENTE' : i === 'DETERIORADA' ? 'DETERIORADA' : ''; }
  /** Marca la decisión (se queda / se retira) de una unidad; excluye incidencia. */
  setDecision(u: UnitRow, d: 'QUEDA' | 'RETIRA'): void {
    if (u.incidencia) return;
    u.decision = d;
    this.rows.set([...this.rows()]);
  }
  openIncidencia(u: UnitRow): void { this.incUnit = u; this.incVisible = true; }
  setIncidencia(i: 'ROBADA' | 'DETERIORADA'): void {
    if (this.incUnit) { this.incUnit.incidencia = i; this.incUnit.decision = null; this.rows.set([...this.rows()]); }
    this.incVisible = false;
  }
  clearIncidencia(): void {
    if (this.incUnit) { this.incUnit.incidencia = null; this.rows.set([...this.rows()]); }
    this.incVisible = false;
  }
  /** Estado backend por unidad. */
  private stateOf(u: UnitRow): 'OK' | 'ROBADA' | 'DETERIORADA' { return u.incidencia ?? 'OK'; }
  /** Se recoge (retira físicamente): RETIRA o DETERIORADA. ROBADA no se recoge (ausente). */
  private pickupOf(u: UnitRow): boolean {
    if (u.incidencia === 'DETERIORADA') return true;
    if (u.incidencia === 'ROBADA') return false;
    return u.decision === 'RETIRA';
  }
  /** Una unidad es válida cuando tiene decisión: BASE se queda/retira o incidencia; ADICIONAL debe retirarse. */
  unitValid(u: UnitRow): boolean {
    if (u.incidencia) return true;
    if (u.tipo === 'ADICIONAL') return u.decision === 'RETIRA';
    return u.decision === 'QUEDA' || u.decision === 'RETIRA';
  }
  allValid(): boolean { return this.rows().length > 0 && this.rows().every((u) => this.unitValid(u)); }
  recogerList(): UnitRow[] { return this.rows().filter((u) => u.decision === 'RETIRA' || !!u.incidencia); }
  dejarList(): UnitRow[] { return this.rows().filter((u) => u.decision === 'QUEDA' && !u.incidencia); }

  confirmRecojo(): void {
    if (!this.selRoom || !this.allValid()) return;
    this.busy.set(true);
    // Una inspección POR UNIDAD: ropa lleva linenItemId; amenity lleva productId.
    const inspections = this.rows().map((u) => ({
      linenItemId: u.item.id.startsWith('sup-') || u.item.id.startsWith('amn-') ? undefined : u.item.id,
      productId: u.item.id.startsWith('amn-') ? u.item.id.slice(4) : undefined,
      description: `${this.typeLabel(u.item.type)} ${u.item.name}`,
      state: this.stateOf(u),
      pickup: this.pickupOf(u),
      // Persistir el origen para que reposición/finalización/historial NO funda adicional con base.
      origin: u.tipo,
    }));
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/${this.selRoom.id}/start`, { inspections }).subscribe({
      next: () => { this.busy.set(false); this.iniciarVisible = false; this.toast.add({ severity: 'success', summary: 'Limpieza iniciada', detail: `Hab. ${this.selRoom?.number} en curso` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo iniciar.' }); },
    });
  }

  finish(r: CleanRoom): void {
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/${r.id}/finish`, {}).subscribe({
      next: () => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Limpieza finalizada', detail: `Hab. ${r.number} disponible` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }

  openFinalizar(r: CleanRoom): void {
    this.finRoom = r;
    this.finStep = 'reposicion';
    this.todoOk = null;
    this.obsGenerales = '';
    this.cats = this.CATS.map((c) => ({ ...c, selected: false, faultTypeId: '', falla: '', severity: '' as FaultSeverity | '', observacion: '' }));
    this.repoLines.set([]);
    this.repoAmenities.set([]);
    this.adicRetirados.set([]);
    this.repoLoading.set(true); // la lista se carga asíncrona: el botón «Siguiente» queda bloqueado hasta que llegue
    this.finVisible = true;
    this.http.get<ApiResponse<ReposicionResponse>>(`${this.api}/cleaning/${r.id}/reposicion`).subscribe({
      next: (res) => {
        const data = res.data ?? { lines: [], amenities: [], adicionalesRetirados: [] };
        this.adicRetirados.set(data.adicionalesRetirados ?? []);
        let seq = 0;
        const lines: RepoLine[] = (data.lines ?? []).map((l) => {
          const slots: RepoSlot[] = [];
          for (let i = 0; i < (l.shortfall ?? 0); i++) {
            // Por defecto: reponer físico si hay stock en el subalmacén; si no, exige regularizar.
            const hasStock = (l.variants?.length ?? 0) > 0;
            slots.push({ uid: `S${seq++}`, kind: 'SHORTFALL', mode: hasStock ? 'FISICO' : null, linenItemId: hasStock ? l.variants[0].linenItemId : null });
          }
          // Reparte el exceso entre las prendas físicamente presentes (una unidad distinta por slot).
          const flatUnits: (string | null)[] = [];
          for (const ci of (l.currentItems ?? [])) for (let q = 0; q < ci.quantity; q++) flatUnits.push(ci.linenItemId);
          for (let i = 0; i < (l.excess ?? 0); i++) {
            slots.push({ uid: `S${seq++}`, kind: 'EXCESS', mode: 'LAVANDERIA', linenItemId: flatUnits[i] ?? (l.currentItems?.[0]?.linenItemId ?? null) });
          }
          return {
            key: l.key, category: l.category, size: l.size ?? null, required: l.required,
            presentAfterPickup: l.presentAfterPickup, shortfall: l.shortfall ?? 0, excess: l.excess ?? 0,
            currentItems: l.currentItems ?? [], variants: l.variants ?? [], catalog: l.catalog ?? [],
            sectionKey: sectionOf(l.category ?? '', false), slots,
          };
        });
        this.repoLines.set(lines);
        const amen = (data.amenities ?? []).map((row) => ({ ...row, uid: `A${seq++}`, sectionKey: 'AMENITIES' as SectionKey, chosenProductId: row.recogidoProductId, subName: row.recogidoName ?? row.name }));
        this.repoAmenities.set(amen);
        this.repoLoading.set(false);
      },
      error: (e: HttpErrorResponse) => { this.repoLoading.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cargar la dotación.' }); },
    });
  }
  setOk(v: boolean): void { this.todoOk = v; }
  /** Finalizar habilitado solo si TODA línea de dotación está conciliada (y terminó de cargar). */
  reposicionCompleta(): boolean {
    if (this.repoLoading()) return false;
    return this.repoLines().every((ln) => ln.slots.every((s) => this.slotResolved(s)))
      && this.repoAmenities().every((r) => r.mantiene || !!r.chosenProductId);
  }
  fallasFor(key: string): string[] { return FALLAS[key] ?? ['Otro']; }

  /** Opciones de falla del catálogo para una categoría (con gravedad). */
  fallaOpts(key: string): { label: string; value: string; severity: FaultSeverity }[] {
    const cat = this.faultCatalog().find((c) => c.category === key);
    return (cat?.fallas ?? []).map((f) => ({ label: `${f.label}  ·  ${this.sevShort(f.severity)}`, value: f.id, severity: f.severity }));
  }
  onCatFalla(c: { faultTypeId: string; falla: string; severity: FaultSeverity | '' }, faultTypeId: string): void {
    for (const cat of this.faultCatalog()) {
      const f = cat.fallas.find((x) => x.id === faultTypeId);
      if (f) { c.faultTypeId = faultTypeId; c.falla = f.label; c.severity = f.severity; return; }
    }
    c.faultTypeId = faultTypeId;
  }
  sevShort(s: FaultSeverity | '' | null | undefined): string {
    const map: Record<string, string> = { LEVE: 'Leve', INTERMEDIA: 'Intermedia', CRITICA: 'Crítica' };
    return map[s ?? ''] ?? '';
  }

  /** Habilita Finalizar: todo OK, o cada categoría marcada tiene una falla seleccionada. */
  canFinalizar(): boolean {
    if (this.todoOk === null) return false;
    if (this.todoOk === true) return true;
    const sel = this.cats.filter((c) => c.selected);
    return sel.length > 0 && sel.every((c) => !!c.faultTypeId);
  }
  confirmFinalizar(): void {
    const r = this.finRoom;
    if (!r || this.todoOk === null) return;
    const problems = this.todoOk
      ? []
      : this.cats.filter((c) => c.selected).map((c) => ({ faultTypeId: c.faultTypeId, category: c.key, categoryLabel: c.label, falla: c.falla, severity: c.severity || undefined, observacion: c.observacion }));
    if (!this.reposicionCompleta()) { this.toast.add({ severity: 'warn', summary: 'Dotación incompleta', detail: 'Resuelve cada faltante/exceso de la dotación base antes de finalizar.' }); return; }
    if (this.busy()) return; // evita doble-submit por doble clic
    // Conciliación por línea de dotación: reposición física / regularización / exceso a lavandería / corrección de registro.
    const lines = this.repoLines().map((ln) => {
      const fisico: { chosenLinenItemId: string; quantity: number }[] = [];
      const regulariza: { linenItemId: string; quantity: number }[] = [];
      const lavanderia: { linenItemId: string; quantity: number }[] = [];
      const registro: { linenItemId: string; quantity: number }[] = [];
      for (const s of ln.slots) {
        if (!s.linenItemId) continue;
        if (s.kind === 'SHORTFALL') {
          if (s.mode === 'FISICO') fisico.push({ chosenLinenItemId: s.linenItemId, quantity: 1 });
          else if (s.mode === 'REGULARIZA') regulariza.push({ linenItemId: s.linenItemId, quantity: 1 });
        } else {
          if (s.mode === 'LAVANDERIA') lavanderia.push({ linenItemId: s.linenItemId, quantity: 1 });
          else if (s.mode === 'REGISTRO') registro.push({ linenItemId: s.linenItemId, quantity: 1 });
        }
      }
      return { category: ln.category, size: ln.size, fisico, regulariza, lavanderia, registro };
    }).filter((l) => l.fisico.length || l.regulariza.length || l.lavanderia.length || l.registro.length);
    const amenRepo = this.repoAmenities()
      .filter((x) => !x.mantiene && x.recogidoProductId && x.chosenProductId)
      .map((x) => ({ recogidoProductId: x.recogidoProductId, chosenProductId: x.chosenProductId, quantity: x.quantity ?? 1 }));
    this.busy.set(true);
    this.http.post<ApiResponse<{ maintenance: boolean }>>(`${this.api}/cleaning/${r.id}/finish`, { problems, observacionesGenerales: this.obsGenerales, reposicion: { lines, amenities: amenRepo } }).subscribe({
      next: (res) => {
        this.busy.set(false); this.finVisible = false;
        const m = res.data?.maintenance;
        const hadProblems = this.todoOk === false;
        this.toast.add({
          severity: m ? 'warn' : 'success',
          summary: 'Limpieza finalizada',
          detail: m
            ? `Hab. ${r.number} BLOQUEADA por falla crítica (ver Mantenimientos)`
            : hadProblems ? `Hab. ${r.number} disponible · fallas registradas` : `Hab. ${r.number} disponible`,
        });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }

  // --- Mantenimiento Periódico (Finalizar Revisión Periódica) ---
  openRevPer(r: CleanRoom): void {
    this.revPerRoom = r;
    this.revCats = this.CATS.map((c) => ({ ...c, selected: false, falla: '', observacion: '' }));
    this.revActions = ACCIONES_PERIODICAS.map((label) => ({ label, sel: false }));
    this.revFoto.set(null);
    this.revObs = '';
    this.revPerVisible = true;
  }
  selAcc(): { label: string }[] { return this.revActions.filter((a) => a.sel); }
  revHasProblems(): boolean { return this.revCats.some((c) => c.selected); }
  turnoActual(): string { const h = new Date().getHours(); return h >= 7 && h < 15 ? 'Mañana' : h >= 15 && h < 23 ? 'Tarde' : 'Noche'; }
  onFoto(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { this.toast.add({ severity: 'warn', summary: 'Archivo inválido', detail: 'Selecciona una imagen.' }); input.value = ''; return; }
    if (file.size > 15 * 1024 * 1024) { this.toast.add({ severity: 'warn', summary: 'Imagen muy grande', detail: 'Máximo 15 MB.' }); input.value = ''; return; }
    // Comprime a máx 1024px / JPEG 0.6 para una miniatura ligera (la foto no se sube en bruto).
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 1024;
        let { width, height } = img;
        if (width > max || height > max) { const s = max / Math.max(width, height); width = Math.round(width * s); height = Math.round(height * s); }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d')?.drawImage(img, 0, 0, width, height);
        this.revFoto.set(canvas.toDataURL('image/jpeg', 0.6));
      };
      img.onerror = () => this.toast.add({ severity: 'error', summary: 'Error', detail: 'No se pudo leer la imagen.' });
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }
  /** Foto obligatoria + al menos 1 acción; cada problema marcado requiere su falla. */
  canRevPer(): boolean {
    if (!this.revFoto() || this.selAcc().length === 0) return false;
    return this.revCats.filter((c) => c.selected).every((c) => !!c.falla);
  }
  confirmRevPer(): void {
    const r = this.revPerRoom;
    if (!r || !this.canRevPer()) return;
    const problems = this.revCats.filter((c) => c.selected);
    const status = problems.length ? 'ISSUE' : 'OK';
    const tipoFalla = (problems.map((c) => `${c.label}: ${c.falla}`).join(' · ') || '').slice(0, 300) || undefined;
    const obs = [this.revObs, ...problems.filter((c) => c.observacion).map((c) => `${c.label}: ${c.observacion}`)].filter(Boolean).join(' | ');
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/revision`, {
      // Se envía la foto comprimida (data URL) para guardarla y poder visualizarla luego.
      roomId: r.id, status, tipoFalla, acciones: this.selAcc().map((a) => a.label), observaciones: obs, photo: this.revFoto() ?? undefined,
    }).subscribe({
      next: () => { this.busy.set(false); this.revPerVisible = false; this.toast.add({ severity: 'success', summary: 'Revisión finalizada', detail: status === 'OK' ? `Hab. ${r.number} disponible` : `Hab. ${r.number}: observaciones registradas` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }
}
