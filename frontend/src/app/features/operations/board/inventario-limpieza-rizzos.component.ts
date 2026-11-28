import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { forkJoin, of } from 'rxjs';
import { BuscadorArticuloComponent } from '../../../shared/search/buscador-articulo.component';
import type { BuscadorItem } from '../../../shared/search/articulo-search';
import { environment } from '../../../../environments/environment';
import type { ApiResponse } from '../../../core/models/api-response.model';
import { AuthService } from '../../../core/auth/auth.service';
import { printPdf } from '../../../core/utils/export';

interface Row { linenItemId: string; type: string; name: string; color?: string | null; rem: number; sum: number; }
interface Floor { floor: string; rows: Row[]; }
interface Supply { id: string; roomId: string; room: string; floor?: string | null; roomType?: string; description: string; category?: string; quantity: number; status: string; createdAt: string; }
interface SupplyGroup { roomId: string; room: string; floor?: string | null; roomType?: string; items: Supply[]; }
interface WriteoffRow { id: string; createdAt: string; user: string; floor: string; source: string; article: string; type: string; motivo: string; quantity: number; remBefore: number; remAfter: number; baseBefore: number; baseAfter: number; notes: string | null; }
/** Artículo seleccionado para transferir, con su disponible por columna (REM/SUM). */
interface TransferSelItem { linenItemId: string; name: string; type: string; color?: string | null; rem: number; sum: number; avail: number; }
/** Línea del pedido de "Solicitar ropa" (prenda del catálogo + cantidad acumulada). */
interface ReqOrderItem { linenItemId: string; name: string; type: string; cat: 'TOALLA' | 'SABANA' | 'EDREDON'; qty: number; }

// Colores conocidos por tipo (los ítems de ropa llevan como `type` el NOMBRE de su
// categoría, que varía por sucursal). Se normaliza a mayúsculas para el match.
const TYPE_COLORS: Record<string, string> = {
  TOALLA: '#2463F6', TOALLAS: '#2463F6',
  SABANA: '#B000F0', SABANAS: '#B000F0', 'SÁBANAS': '#B000F0', SABANAS_: '#B000F0',
  EDREDON: '#FFB800', EDREDONES: '#FFB800',
  FUNDA: '#22d3ee', FUNDAS: '#22d3ee', COBERTOR: '#a78bfa', COBERTORES: '#a78bfa',
};
const TYPE_PALETTE = ['#f97316', '#d946ef', '#eab308', '#22d3ee', '#a78bfa', '#34d399', '#fb7185', '#60a5fa'];

@Component({
  selector: 'app-inventario-limpieza-rizzos',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, ButtonModule, DialogModule, InputNumberModule, InputTextModule, SelectModule, BuscadorArticuloComponent],
  template: `
    <section class="il">
      <header class="top">
        <div>
          <h1>Inventario Limpieza</h1>
          <p class="sub">Usuario: {{ userName() }}</p>
        </div>
        <div class="top-actions">
          <div class="seg">
            <button [class.on]="mode() === 'real'" (click)="mode.set('real')">Tiempo Real</button>
            <button [class.on]="mode() === 'turno'" (click)="mode.set('turno')">Por Turnos</button>
          </div>
          <button class="transfer" (click)="openTransfer()" [disabled]="busy() || !transferReady()" [title]="transferBtnTitle()"><i class="pi pi-arrow-right-arrow-left"></i> Transferir@if (transferCount() > 0) { <span class="tcount">({{ transferCount() }})</span> }</button>
          <button class="cerrar" (click)="closeShift()" [disabled]="busy()" title="Pasa lo suministrado (SUM) al remanente (REM) y reinicia SUM a 0"><i class="pi pi-flag"></i> Cerrar Turno</button>
          <button class="icon" (click)="openHistory()" title="Historial de bajas"><i class="pi pi-history"></i></button>
          <button class="icon" (click)="print()" title="Imprimir"><i class="pi pi-print"></i></button>
        </div>
      </header>

      <h3>Inventario de Ropa por Pisos</h3>
      <div class="floors">
        @for (f of floors(); track f.floor) {
          <div class="floor">
            <div class="fh"><i class="pi pi-building"></i> {{ f.floor }}</div>
            <div class="matrix" [style.grid-template-columns]="gridCols()">
              <!-- Cabecera de tipos -->
              <div class="corner"></div>
              @for (c of cols(); track c.type) {
                <div class="thead" [style.background]="c.color">{{ c.label }}</div>
              }
              <!-- Fila REM (remanente del turno anterior; accionable: solicitar / manchada / regularizar) -->
              <div class="rowlabel rem">REM</div>
              @for (c of cols(); track c.type) {
                <div class="cell rem-cell">
                  @if (regFloor() === f.floor) {
                    @for (r of regRows(f, c.type); track r.linenItemId) {
                      <div class="rchip">
                        <button class="st" type="button" (click)="regDec(r.linenItemId)">−</button>
                        <b>{{ regProposal[r.linenItemId] ?? 0 }}</b>
                        <button class="st" type="button" (click)="regInc(r.linenItemId)">+</button>
                        <span class="rn">{{ r.name }}</span>
                        @if (r.isNew) { <span class="newb">NUEVO</span> }
                      </div>
                    } @empty { <span class="empty">—</span> }
                  } @else {
                    @for (r of byType(f, c.type); track r.linenItemId) {
                      @if (r.rem > 0) {
                        <label class="chip">
                          <input type="checkbox" class="cr" [checked]="isSel(f.floor, r.linenItemId, 'rem')" (change)="toggle(f.floor, r.linenItemId, 'rem')" />
                          <b>{{ r.rem }}</b> {{ r.name }}
                        </label>
                      }
                    } @empty { <span class="empty">—</span> }
                  }
                </div>
              }
              <!-- Fila SUM (suministrado este turno). En modo regularizar es SOLO referencia (sin controles). -->
              <div class="rowlabel sum">SUM</div>
              @for (c of cols(); track c.type) {
                <div class="cell sum-cell">
                  @for (r of byType(f, c.type); track r.linenItemId) {
                    @if (r.sum > 0) {
                      @if (regFloor() === f.floor) {
                        <span class="chip ref"><b>{{ r.sum }}</b> {{ r.name }}</span>
                      } @else {
                        <label class="chip">
                          <input type="checkbox" class="cs" [checked]="isSel(f.floor, r.linenItemId, 'sum')" (change)="toggle(f.floor, r.linenItemId, 'sum')" />
                          <b>{{ r.sum }}</b> {{ r.name }}
                        </label>
                      }
                    }
                  } @empty { <span class="empty">—</span> }
                </div>
              }
            </div>
            @if (regFloor() === f.floor) {
              <div class="reg-note"><i class="pi pi-info-circle"></i> SUM se mantiene sin cambios. Si necesitas un ítem que no aparece, usa "Agregar ropa no registrada".</div>
              <button class="addunreg" (click)="openAddUnreg(f.floor)"><i class="pi pi-plus-circle"></i> Agregar ropa no registrada</button>
              <div class="fbtns reg">
                <button class="regcancel" (click)="cancelReg()">Cancelar</button>
                <button class="regsend" [disabled]="busy()" (click)="sendReg(f.floor)"><i class="pi pi-check"></i> Enviar regularización</button>
              </div>
            } @else if (regFloor() === null) {
              <div class="fbtns">
                <button class="solicitar" (click)="openRequest(f.floor)" title="Pide al administrador cualquier prenda registrada en la sucursal">
                  <i class="pi pi-send"></i> Solicitar ropa
                </button>
                @if (canRegularize(f.floor)) {
                  <button class="regbtn" (click)="startReg(f.floor)"><i class="pi pi-plus-circle"></i> Regularizar stock</button>
                }
                <button class="manch" [disabled]="floorSel(f.floor).length === 0" (click)="openLaundry(f.floor)">
                  <i class="pi pi-exclamation-triangle"></i> Manchada / Deteriorada
                </button>
                @if (canWriteoffLinen()) {
                  <button class="baja" [disabled]="floorSel(f.floor).length === 0" (click)="openBaja(f.floor)">
                    <i class="pi pi-trash"></i> Dar de baja ({{ floorSel(f.floor).length }})
                  </button>
                }
              </div>
            }
          </div>
        } @empty { <p class="muted">Sin inventario de ropa configurado.</p> }
      </div>

      <h3>Amenities de Limpieza</h3>
      <div class="amen-grid">
        <div class="amen-card">
          <div class="amen-h">{{ amenWh() || 'AMENITIES - LIMPIEZA' }}<small>{{ amenities().length }} items</small></div>
          <div class="amen-sum">SUMINISTRADO</div>
          <div class="amen-list">
            @for (a of amenities(); track a.productId) {
              <div class="amen-row"><span class="an">{{ a.name }}</span><span class="aq">{{ a.quantity }}</span></div>
            } @empty { <p class="muted amen-empty">Aún no se ha suministrado amenities a limpieza. Transfiérelos desde Almacén de Amenities → "Transferir a Limpieza".</p> }
          </div>
        </div>
      </div>

      <h3>Suministros pendientes de entrega</h3>
      <div class="sup-grid">
        @for (g of groups(); track g.roomId) {
          <article class="sup-card">
            <span class="sp-badge"><i class="pi pi-box"></i> Suministro Pendiente</span>
            <div class="sp-num">Hab. {{ g.room }}</div>
            <div class="sp-ty">{{ g.roomType }}</div>
            <div class="sp-flo">Piso {{ g.floor || '-' }}</div>
            <button class="suministrar" (click)="openDeliver(g)"><i class="pi pi-box"></i> Suministrar Habitación</button>
          </article>
        } @empty { <p class="muted">No hay suministros pendientes.</p> }
      </div>
    </section>

    <!-- Confirmar entrega de suministro -->
    <p-dialog [(visible)]="delVisible" [modal]="true" [style]="{ width: '40rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><div class="del-head"><i class="pi pi-box"></i> Confirmar Entrega - Habitación {{ delGroup?.room }}</div></ng-template>
      <div class="instr"><strong>Instrucciones:</strong> Los siguientes items fueron solicitados desde recepción. Por favor, confirma que los has entregado a la habitación.</div>
      <h4 class="del-h">Items a entregar:</h4>
      @for (it of delGroup?.items || []; track it.id) {
        <div class="del-item">
          <i class="pi pi-check-circle"></i>
          <div><strong>{{ it.description }}</strong><div class="muted">Cantidad: <b>{{ it.quantity }}</b> unidad</div><div class="muted">Categoría: {{ it.category }}</div></div>
        </div>
      }
      <ng-template pTemplate="footer">
        <p-button label="Rechazar Entrega" icon="pi pi-times-circle" severity="danger" [loading]="busy()" (onClick)="confirmReject()" />
        <p-button label="Cerrar" severity="secondary" [text]="true" (onClick)="delVisible = false" />
        <p-button label="Confirmar Entrega" icon="pi pi-check-circle" severity="success" [loading]="busy()" (onClick)="confirmDeliver()" />
      </ng-template>
    </p-dialog>

    <!-- Solicitar ropa — pide cualquier prenda del catálogo de la sucursal (no limitado al piso/stock) -->
    <p-dialog [(visible)]="reqVisible" [modal]="true" [header]="'Solicitar ropa · ' + reqFloor" [style]="{ width: '34rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <div class="form">
        <p class="req-sub">Selecciona el tipo de prenda y la ropa que necesitas.</p>

        <div class="req-cats">
          @for (c of reqCats; track c.key) {
            <button class="req-cat" type="button" [class.on]="reqCat === c.key" [style.--cc]="c.color" (click)="selectReqCat(c.key)">
              <i class="pi" [ngClass]="c.icon"></i> {{ c.label }}
            </button>
          }
        </div>

        <label>Ropa (color / modelo)</label>
        <p-select [options]="catItems(reqCat)" optionLabel="name" optionValue="id" [(ngModel)]="reqPickId" [filter]="true" filterBy="name"
          placeholder="Selecciona la prenda…" appendTo="body" styleClass="w" emptyMessage="Sin prendas registradas en esta categoría" emptyFilterMessage="Sin coincidencias" />

        <label>Cantidad</label>
        <div class="req-add">
          <div class="tf-step">
            <button class="tfb" type="button" (click)="reqPickDec()" [disabled]="reqPickQty <= 1">−</button>
            <span class="tfq">{{ reqPickQty }}</span>
            <button class="tfb" type="button" (click)="reqPickInc()">+</button>
          </div>
          <button class="req-addbtn" type="button" [disabled]="!reqPickId" (click)="addToOrder()"><i class="pi pi-plus-circle"></i> Agregar al pedido</button>
        </div>

        <div class="req-order">
          <div class="req-order-h">
            <span>Ropa solicitada <b>({{ reqOrder.length }})</b></span>
            @if (reqOrder.length) { <button class="req-clear" type="button" (click)="clearOrder()"><i class="pi pi-trash"></i> Vaciar pedido</button> }
          </div>
          @for (g of reqGroups(); track g.key) {
            <div class="req-grp" [style.color]="g.color">{{ g.label }}</div>
            @for (o of g.items; track o.linenItemId) {
              <div class="req-line">
                <span class="req-dot" [style.background]="g.color"></span>
                <span class="req-nm">{{ o.name }}</span>
                <span class="req-qt">{{ o.qty }}</span>
                <button class="req-del" type="button" (click)="removeOrder(o.linenItemId)" title="Quitar"><i class="pi pi-trash"></i></button>
              </div>
            }
          } @empty { <p class="req-empty">Aún no agregaste prendas al pedido.</p> }
          @if (reqOrder.length) { <div class="req-total">Total: <b>{{ reqTotal() }}</b> unidad(es)</div> }
        </div>

        <p class="hint"><i class="pi pi-info-circle"></i> Se enviará un aviso al administrador para que provea la ropa. No descuenta stock hasta que se suministre.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="reqVisible = false" />
        <p-button label="Enviar solicitud" icon="pi pi-send" [loading]="busy()" [disabled]="reqOrder.length === 0" (onClick)="sendRequest()" />
      </ng-template>
    </p-dialog>

    <!-- Agregar ropa no registrada (dentro del modo Regularizar) -->
    <p-dialog [(visible)]="addUnregVisible" [modal]="true" [header]="'Agregar ropa no registrada · ' + addUnregFloor" [style]="{ width: '28rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <div class="form">
        <label class="au-lbl">TOALLA</label>
        <app-buscador-articulo [items]="catBuscador('TOALLA')" placeholder="Buscar toalla…" [value]="addSelNames.toalla" (select)="addSel.toalla = $event.id || null; addSelNames.toalla = $event.id ? $event.name : ''" />
        <div class="qrow2"><span>Cantidad</span><p-inputNumber [(ngModel)]="addSel.toallaQty" [min]="0" [showButtons]="true" buttonLayout="horizontal" /></div>
        <label class="au-lbl">SÁBANA</label>
        <app-buscador-articulo [items]="catBuscador('SABANA')" placeholder="Buscar sábana…" [value]="addSelNames.sabana" (select)="addSel.sabana = $event.id || null; addSelNames.sabana = $event.id ? $event.name : ''" />
        <div class="qrow2"><span>Cantidad</span><p-inputNumber [(ngModel)]="addSel.sabanaQty" [min]="0" [showButtons]="true" buttonLayout="horizontal" /></div>
        <label class="au-lbl">EDREDÓN</label>
        <app-buscador-articulo [items]="catBuscador('EDREDON')" placeholder="Buscar edredón…" [value]="addSelNames.edredon" (select)="addSel.edredon = $event.id || null; addSelNames.edredon = $event.id ? $event.name : ''" />
        <div class="qrow2"><span>Cantidad</span><p-inputNumber [(ngModel)]="addSel.edredonQty" [min]="0" [showButtons]="true" buttonLayout="horizontal" /></div>
        <p class="hint"><i class="pi pi-info-circle"></i> Los ítems agregados se incluirán en la fila REM. La fila SUM no se modifica.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="addUnregVisible = false" />
        <p-button label="Agregar" icon="pi pi-plus" (onClick)="confirmAddUnreg()" />
      </ng-template>
    </p-dialog>

    <!-- Lavandería / Manchada -->
    <p-dialog [(visible)]="lndVisible" [modal]="true" [header]="'Manchada / Deteriorada · Piso ' + reqFloor" [style]="{ width: '28rem' }" styleClass="dk-dialog">
      <div class="form">
        @for (s of floorSelUnique(reqFloor); track s.linenItemId) {
          <div class="qrow"><span>{{ s.name }} (disp. {{ avail(s) }})</span><p-inputNumber [(ngModel)]="lndQty[s.linenItemId]" [min]="1" [max]="avail(s)" [showButtons]="true" buttonLayout="horizontal" /></div>
        }
        <label>Motivo</label>
        <input pInputText [(ngModel)]="lndReason" placeholder="Manchada / Deteriorada" />
        <p class="hint"><i class="pi pi-info-circle"></i> Disminuye el remanente y la envía a lavandería.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="lndVisible = false" />
        <p-button label="Enviar a lavandería" icon="pi pi-check" [loading]="busy()" (onClick)="sendLaundry()" />
      </ng-template>
    </p-dialog>

    <!-- Dar de Baja Masiva -->
    <p-dialog [(visible)]="bajaVisible" [modal]="true" [style]="{ width: '38rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <ng-template pTemplate="header"><div class="baja-head"><i class="pi pi-trash"></i> Dar de Baja Masiva</div></ng-template>
      <p class="baja-sub">Dando de baja {{ bajaRows.length }} referencia(s) · Piso {{ bajaFloor }}</p>
      <div class="form">
        <label>Motivo</label>
        <p-select [options]="motivos" [(ngModel)]="bajaMotivo" optionLabel="label" optionValue="value" appendTo="body" styleClass="w" />
        <p class="baja-hint">
          @switch (bajaMotivo) {
            @case ('RETORNO') { <i class="pi pi-undo"></i> <span>Se transfirió por error o de más. Devuelve la ropa al <b>almacén</b> (baja el Transferido, sube el Disponible). <b>No altera el Stock Base.</b></span> }
            @case ('DANADO') { <i class="pi pi-exclamation-triangle"></i> <span>Prenda inutilizable. Sale <b>definitivamente</b> del piso y <b>reduce el Stock Base.</b></span> }
            @case ('ROBADO') { <i class="pi pi-ban"></i> <span>Prenda perdida o sustraída. Sale <b>definitivamente</b> del piso y <b>reduce el Stock Base.</b></span> }
          }
        </p>

        <div class="baja-list">
          @for (r of bajaRows; track r.source + r.linenItemId; let i = $index) {
            <div class="baja-row">
              <div class="bi">
                <strong><span class="dot" [style.background]="r.color || '#888'"></span>{{ r.name }} <span class="src" [class.rem]="r.source === 'rem'" [class.sum]="r.source === 'sum'">{{ r.source === 'rem' ? 'REM' : 'SUM' }}</span></strong>
                <small>Piso: {{ r.floor }} | {{ r.source === 'rem' ? 'Remanente' : 'Suministrado' }} | Máx: {{ r.avail }}</small>
              </div>
              <p-inputNumber [(ngModel)]="r.qty" [min]="1" [max]="r.avail" [showButtons]="true" buttonLayout="horizontal" inputStyleClass="qi" />
              <button class="bx" (click)="removeBajaRow(i)" title="Quitar"><i class="pi pi-trash"></i></button>
            </div>
          } @empty { <p class="muted">No hay prendas seleccionadas.</p> }
        </div>

        <label>Notas</label>
        <input pInputText [(ngModel)]="bajaNotes" placeholder="Notas adicionales (opcional)" />
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" severity="secondary" [text]="true" (onClick)="bajaVisible = false" />
        <p-button label="Dar de Baja Productos" icon="pi pi-check" severity="danger" [loading]="busy()" [disabled]="bajaRows.length === 0" (onClick)="confirmBaja()" />
      </ng-template>
    </p-dialog>

    <!-- Historial de Bajas -->
    <p-dialog [(visible)]="histVisible" [modal]="true" header="Historial de Bajas de Ropa" [style]="{ width: '64rem', maxWidth: '97vw' }" styleClass="dk-dialog">
      <div class="hist-wrap">
        <table class="hist">
          <thead><tr><th>Fecha/Hora</th><th>Usuario</th><th>Piso</th><th class="cn">Origen</th><th>Artículo</th><th class="cn">Cant.</th><th>Motivo</th><th class="cn">Stock origen</th><th class="cn">Base</th><th>Notas</th></tr></thead>
          <tbody>
            @for (h of history(); track h.id) {
              <tr>
                <td>{{ h.createdAt | date: 'dd/MM/yy HH:mm' }}</td>
                <td>{{ h.user }}</td>
                <td>{{ h.floor }}</td>
                <td class="cn"><span class="src" [class.rem]="h.source === 'REM'" [class.sum]="h.source === 'SUM'">{{ h.source }}</span></td>
                <td class="art"><b>{{ h.article }}</b><small>{{ h.type }}</small></td>
                <td class="cn">{{ h.quantity }}</td>
                <td><span class="mtag" [class.ret]="h.motivo === 'RETORNO'" [class.dan]="h.motivo === 'DANADO'" [class.rob]="h.motivo === 'ROBADO'">{{ motivoLabel(h.motivo) }}</span></td>
                <td class="cn">{{ h.remBefore }} → {{ h.remAfter }}</td>
                <td class="cn">{{ h.baseBefore }} → {{ h.baseAfter }}</td>
                <td class="nt">{{ h.notes || '—' }}</td>
              </tr>
            } @empty { <tr><td colspan="10" class="muted" style="padding:1rem;text-align:center;">Aún no hay bajas registradas.</td></tr> }
          </tbody>
        </table>
      </div>
    </p-dialog>

    <!-- Transferencia de ropa entre pisos (limpieza, sin aprobación del administrador).
         Dirigida por los checkbox de la matriz: origen fijo + solo los ítems marcados. -->
    <p-dialog [(visible)]="transferVisible" [modal]="true" header="Transferir ropa entre pisos" [style]="{ width: '34rem', maxWidth: '95vw' }" styleClass="dk-dialog">
      <div class="form">
        <div class="tf-floors">
          <div class="tf-col">
            <label>Desde (origen)</label>
            <div class="tf-fixed"><i class="pi pi-building"></i> <b>{{ transferFrom }}</b> <span class="tf-lock"><i class="pi pi-lock"></i> Fijo</span></div>
          </div>
          <i class="pi pi-arrow-right tf-arrow"></i>
          <div class="tf-col">
            <label>Hacia (destino)</label>
            <p-select [options]="transferToOpts()" optionLabel="label" optionValue="value" [(ngModel)]="transferTo" placeholder="Seleccionar piso" appendTo="body" styleClass="w" />
          </div>
        </div>

        <div class="tf-count">Artículos seleccionados <b>({{ transferSel.length }})</b></div>

        @for (g of transferGroups(); track g.type) {
          <div class="tf-cat" [style.background]="g.color">{{ g.label }}</div>
          @for (it of g.items; track it.linenItemId) {
            <div class="tf-item">
              <div class="tf-name"><b>{{ it.name }}</b><small>Disponible: {{ it.avail }} unidades</small></div>
              <div class="tf-step">
                <button class="tfb" type="button" (click)="tfDec(it.linenItemId)" [disabled]="(transferQty[it.linenItemId] || 1) <= 1">−</button>
                <span class="tfq">{{ transferQty[it.linenItemId] || 1 }}</span>
                <button class="tfb" type="button" (click)="tfInc(it.linenItemId, it.avail)" [disabled]="(transferQty[it.linenItemId] || 1) >= it.avail">+</button>
              </div>
            </div>
          }
        } @empty { <p class="muted">No hay artículos seleccionados.</p> }

        <p class="hint"><i class="pi pi-info-circle"></i> La ropa se descuenta del piso de origen y se acredita al de destino. Queda registrada en el kardex de ropa.</p>
      </div>
      <ng-template pTemplate="footer">
        <p-button label="Cancelar" [text]="true" (onClick)="transferVisible = false" />
        <p-button label="Transferir" icon="pi pi-arrow-right-arrow-left" [loading]="busy()" [disabled]="!transferTo || transferSel.length === 0" (onClick)="sendTransfer()" />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .il { background: #0b1410; min-height: 100%; margin: -1.5rem; padding: 1.5rem; color: #e6efe9; }
      h1 { margin: 0; color: #fff; } h3 { margin: 1.4rem 0 0.7rem; color: #34d399; }
      .sub { margin: 0.1rem 0 0; color: #8aa499; font-size: 0.82rem; }
      .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
      .top-actions { display: flex; align-items: center; gap: 0.6rem; }
      .seg { display: inline-flex; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 9px; padding: 3px; }
      .seg button { background: transparent; border: 0; color: #9fb0c3; padding: 0.4rem 0.8rem; border-radius: 7px; cursor: pointer; font-size: 0.8rem; }
      .seg button.on { background: #7c3aed; color: #fff; }
      .icon { background: #0e241c; border: 1px solid #1f3a2c; color: #b9f0d6; border-radius: 8px; padding: 0.45rem 0.6rem; cursor: pointer; }
      .cerrar { background: #047857; border: 0; color: #fff; border-radius: 8px; padding: 0.45rem 0.85rem; cursor: pointer; font-weight: 700; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.4rem; } .cerrar:hover { background: #059669; } .cerrar:disabled { opacity: 0.5; cursor: not-allowed; }
      .transfer { background: #1d4ed8; border: 0; color: #fff; border-radius: 8px; padding: 0.45rem 0.85rem; cursor: pointer; font-weight: 700; font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.4rem; } .transfer:hover:not(:disabled) { background: #2563eb; } .transfer:disabled { opacity: 0.5; cursor: not-allowed; }
      .transfer .tcount { font-weight: 800; }
      .tf-floors { display: flex; align-items: flex-end; gap: 0.7rem; }
      .tf-col { flex: 1; display: flex; flex-direction: column; gap: 0.3rem; } .tf-col label { font-size: 0.78rem; color: #9fb0c3; }
      .tf-arrow { color: #5fd0a3; padding-bottom: 0.7rem; }
      .tf-fixed { display: flex; align-items: center; gap: 0.4rem; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 9px; padding: 0.62rem 0.7rem; color: #e6efe9; font-size: 0.92rem; } .tf-fixed .pi-building { color: #5fd0a3; } .tf-fixed b { color: #fff; }
      .tf-lock { margin-left: auto; display: inline-flex; align-items: center; gap: 0.25rem; background: #17213F; border: 1px solid #2f4f6b; color: #9fb0c3; font-size: 0.68rem; font-weight: 800; letter-spacing: 0.04em; border-radius: 999px; padding: 0.12rem 0.5rem; } .tf-lock .pi { font-size: 0.62rem; }
      .tf-count { margin: 1rem 0 0.1rem; color: #cdd8e6; font-size: 0.86rem; font-weight: 700; } .tf-count b { color: #34d399; }
      .tf-cat { color: #fff; font-weight: 800; font-size: 0.74rem; letter-spacing: 0.05em; padding: 0.45rem 0.7rem; border-radius: 8px; margin-top: 0.6rem; text-shadow: 0 1px 2px rgba(0,0,0,0.45); }
      .tf-item { display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; background: #0f1e28; border: 1px solid #24455a; border-radius: 10px; padding: 0.6rem 0.75rem; margin-top: 0.4rem; }
      .tf-name { display: flex; flex-direction: column; gap: 0.1rem; } .tf-name b { color: #fff; font-size: 0.92rem; } .tf-name small { color: #8aa499; font-size: 0.76rem; }
      .tf-step { display: inline-flex; align-items: center; gap: 0.1rem; background: #0b1410; border: 1px solid #2f4f6b; border-radius: 10px; padding: 0.15rem; }
      .tfb { width: 2.6rem; height: 2.6rem; border: 0; background: #16324a; color: #eaf2ec; border-radius: 8px; cursor: pointer; font-weight: 800; font-size: 1.35rem; line-height: 1; display: inline-flex; align-items: center; justify-content: center; } .tfb:hover:not(:disabled) { background: #1E3474; } .tfb:disabled { opacity: 0.35; cursor: not-allowed; }
      .tfq { min-width: 2.4rem; text-align: center; color: #fff; font-weight: 800; font-size: 1.1rem; font-variant-numeric: tabular-nums; }
      .muted { color: #8aa499; }

      .floors { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px,1fr)); gap: 1.1rem; }
      .floor { background: #0f1e28; border: 1px solid #24455a; border-radius: 16px; overflow: hidden; box-shadow: 0 2px 6px rgba(0,0,0,0.25), 0 10px 26px rgba(0,0,0,0.22); }
      .fh { background: linear-gradient(180deg, #16324a 0%, #112637 100%); text-align: center; font-weight: 800; padding: 0.7rem; color: #fff; letter-spacing: 0.08em; font-size: 0.95rem; border-bottom: 1px solid #24455a; display: flex; align-items: center; justify-content: center; gap: 0.45rem; }
      .fh .pi { color: #5fd0a3; font-size: 0.9rem; }
      .matrix { display: grid; gap: 2px; background: #24455a; padding: 2px; }
      .corner { background: #0f1e28; }
      .thead { color: #fff; font-weight: 800; font-size: 0.7rem; text-align: center; padding: 0.5rem 0.2rem; letter-spacing: 0.04em; text-shadow: 0 1px 2px rgba(0,0,0,0.45); display: flex; align-items: center; justify-content: center; }
      .rowlabel { display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 0.76rem; color: #fff; letter-spacing: 0.05em; }
      .rowlabel.rem { background: linear-gradient(180deg, #F00018, #c40014); } .rowlabel.sum { background: linear-gradient(180deg, #00A83B, #048531); }
      .cell { padding: 0.45rem; display: flex; flex-direction: column; gap: 0.35rem; min-height: 2.6rem; justify-content: center; }
      .rem-cell { background: #17213F; box-shadow: inset 3px 0 0 rgba(240,0,24,0.6); }
      .sum-cell { background: #17213F; box-shadow: inset 3px 0 0 rgba(0,168,59,0.6); }
      .empty { color: #45606c; font-size: 0.8rem; text-align: center; }
      .chip { display: inline-flex; align-items: center; gap: 0.35rem; font-size: 0.79rem; color: #eaf2ec; cursor: pointer; padding: 0.12rem 0.15rem; border-radius: 6px; transition: background 0.12s; } .chip:hover { background: rgba(255,255,255,0.05); }
      .chip b { color: #fff; font-weight: 800; } .chip.ro { cursor: default; }
      .chip input[type=checkbox] { accent-color: #F00018; width: 0.95rem; height: 0.95rem; }
      .chip input.cs { accent-color: #00A83B; }
      .chip.ref { cursor: default; opacity: 0.8; }

      /* Modo regularizar: stepper de propuesta REM por ítem */
      .rchip { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.79rem; color: #eaf2ec; padding: 0.1rem 0.15rem; }
      .rchip b { color: #fff; font-weight: 800; min-width: 1.1rem; text-align: center; }
      .rchip .rn { color: #cdd8e6; }
      .st { width: 1.35rem; height: 1.35rem; border: 1px solid #2f4f6b; background: #0f2130; color: #eaf2ec; border-radius: 6px; cursor: pointer; font-weight: 800; line-height: 1; display: inline-flex; align-items: center; justify-content: center; padding: 0; } .st:hover { background: #16324a; }
      .newb { font-size: 0.6rem; font-weight: 800; letter-spacing: 0.04em; color: #04130d; background: #00A83B; border-radius: 999px; padding: 0.05rem 0.35rem; }

      /* Modo regularizar: nota + acciones */
      .reg-note { display: flex; align-items: flex-start; gap: 0.4rem; margin: 0.7rem 0.8rem 0; padding: 0.55rem 0.7rem; background: rgba(0,168,59,0.1); border: 1px solid rgba(0,168,59,0.35); border-radius: 10px; color: #b7e6c6; font-size: 0.76rem; } .reg-note .pi { margin-top: 0.1rem; color: #34d399; }
      .addunreg { margin: 0.6rem 0.8rem 0; background: #17213F; border: 1px dashed #3a5a86; color: #cdd8e6; border-radius: 10px; padding: 0.55rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; font-size: 0.8rem; } .addunreg:hover { background: #1E3474; }
      .fbtns.reg { flex-direction: row; }
      .regbtn { background: linear-gradient(180deg, #00A83B, #048531); border: 0; border-radius: 10px; padding: 0.62rem; font-weight: 800; cursor: pointer; font-size: 0.82rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; color: #fff; letter-spacing: 0.02em; transition: filter 0.12s, transform 0.05s; box-shadow: 0 2px 6px rgba(0,0,0,0.3); } .regbtn:hover { filter: brightness(1.1); } .regbtn:active { transform: translateY(1px); }
      .regcancel { flex: 1; background: #17213F; border: 1px solid #2f4f6b; color: #cdd8e6; border-radius: 10px; padding: 0.62rem; font-weight: 700; cursor: pointer; font-size: 0.82rem; } .regcancel:hover { background: #1E3474; }
      .regsend { flex: 2; background: linear-gradient(180deg, #00A83B, #048531); border: 0; color: #fff; border-radius: 10px; padding: 0.62rem; font-weight: 800; cursor: pointer; font-size: 0.82rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; } .regsend:hover { filter: brightness(1.1); } .regsend:disabled { opacity: 0.5; cursor: not-allowed; }
      .au-lbl { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.05em; color: #9fb0c3; margin-top: 0.5rem; }
      .qrow2 { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; } .qrow2 span { font-size: 0.85rem; color: #cdd8e6; }
      .fbtns { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.8rem; }
      .solicitar, .manch, .baja { border: 0; border-radius: 10px; padding: 0.62rem; font-weight: 800; cursor: pointer; font-size: 0.82rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; color: #fff; letter-spacing: 0.02em; transition: filter 0.12s, transform 0.05s; box-shadow: 0 2px 6px rgba(0,0,0,0.3); }
      .solicitar:hover, .manch:hover, .baja:hover { filter: brightness(1.1); } .solicitar:active, .manch:active, .baja:active { transform: translateY(1px); }
      .solicitar { background: linear-gradient(180deg, #2f6bf0, #2158d8); }
      .manch { background: linear-gradient(180deg, #f59e0b, #d97706); color: #241300; }
      .baja { background: linear-gradient(180deg, #ef4444, #b91c1c); }
      .solicitar:disabled, .manch:disabled, .baja:disabled { opacity: 0.4; cursor: not-allowed; filter: none; box-shadow: none; }

      .baja-head { display: flex; align-items: center; gap: 0.5rem; font-size: 1.2rem; font-weight: 800; color: #fff; } .baja-head .pi { color: #f87171; }
      .baja-sub { margin: 0 0 0.6rem; color: #8aa499; font-size: 0.84rem; }
      .baja-hint { display: flex; align-items: flex-start; gap: 0.45rem; background: rgba(180,35,35,0.1); border: 1px solid rgba(180,35,35,0.35); border-radius: 10px; padding: 0.6rem 0.8rem; color: #f0c9c9; font-size: 0.8rem; margin: 0.3rem 0 0.3rem; } .baja-hint .pi { margin-top: 0.1rem; color: #f87171; } .baja-hint b { color: #fff; }
      .baja-lock { display: flex; align-items: flex-start; gap: 0.45rem; background: rgba(234,179,8,0.12); border: 1px solid rgba(234,179,8,0.4); border-radius: 10px; padding: 0.6rem 0.8rem; color: #f5e0a3; font-size: 0.8rem; margin: 0 0 0.3rem; } .baja-lock .pi { margin-top: 0.1rem; color: #eab308; } .baja-lock b { color: #fff; }
      .baja-list { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 0.3rem; }
      .baja-row { display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 0.7rem; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 10px; padding: 0.55rem 0.7rem; }
      .baja-row .bi strong { display: flex; align-items: center; gap: 0.35rem; font-size: 0.9rem; color: #e6efe9; } .baja-row .bi small { color: #8aa499; font-size: 0.74rem; }
      .bx { background: transparent; border: 0; color: #f87171; cursor: pointer; padding: 0.3rem 0.4rem; border-radius: 6px; } .bx:hover { background: rgba(248,113,113,0.15); }
      :host ::ng-deep .w { width: 100%; }

      .hist-wrap { overflow-x: auto; }
      .hist { width: 100%; border-collapse: collapse; min-width: 780px; font-size: 0.82rem; }
      .hist thead th { text-align: left; color: #9fb0c3; font-weight: 700; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.03em; padding: 0.5rem 0.6rem; border-bottom: 1px solid #1f3a2c; position: sticky; top: 0; background: #0e1a14; }
      .hist thead th.cn, .hist td.cn { text-align: center; }
      .hist td { padding: 0.5rem 0.6rem; border-bottom: 1px solid #14251d; color: #dbe7f0; vertical-align: middle; }
      .hist td.art b { display: block; } .hist td.art small { color: #8aa499; font-size: 0.72rem; } .hist td.nt { color: #9fb0c3; max-width: 220px; }
      .mtag { font-size: 0.7rem; font-weight: 800; border-radius: 999px; padding: 0.1rem 0.5rem; }
      .mtag.ret { color: #93c5fd; background: rgba(37,99,235,0.18); } .mtag.dan { color: #fbbf24; background: rgba(217,119,6,0.18); } .mtag.rob { color: #fca5a5; background: rgba(180,35,35,0.2); }
      .src { font-size: 0.62rem; font-weight: 800; border-radius: 999px; padding: 0.05rem 0.4rem; letter-spacing: 0.03em; } .src.rem { color: #fca5a5; background: rgba(240,0,24,0.2); } .src.sum { color: #7ee2a0; background: rgba(0,168,59,0.22); }

      .amen-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1rem; margin-bottom: 0.5rem; }
      .amen-card { background: #0c1f1a; border: 1px solid #14603f; border-radius: 14px; overflow: hidden; }
      .amen-h { background: #0f2a22; color: #6ee7b7; font-weight: 800; text-align: center; padding: 0.7rem; display: flex; flex-direction: column; gap: 0.15rem; } .amen-h small { color: #8aa89b; font-weight: 500; font-size: 0.72rem; }
      .amen-sum { background: #10b981; color: #04130d; font-weight: 800; font-size: 0.72rem; letter-spacing: 0.04em; padding: 0.25rem 0.7rem; }
      .amen-list { padding: 0.3rem 0; }
      .amen-row { display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.9rem; border-bottom: 1px solid #10241d; font-size: 0.85rem; } .amen-row:last-child { border-bottom: 0; }
      .amen-row .aq { color: #34d399; font-weight: 800; } .amen-empty { padding: 0.9rem; }
      .sup-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 1rem; }
      .sup-card { background: #11202c; border: 1px solid #1c3340; border-radius: 16px; padding: 1.1rem; text-align: center; display: flex; flex-direction: column; gap: 0.3rem; }
      .sp-badge { align-self: center; background: #ea7a0b; color: #fff; font-weight: 800; font-size: 0.72rem; border-radius: 999px; padding: 0.25rem 0.8rem; display: inline-flex; align-items: center; gap: 0.35rem; margin-bottom: 0.4rem; }
      .sp-num { font-size: 1.8rem; font-weight: 800; color: #fff; }
      .sp-ty { font-weight: 700; color: #dbe7f0; letter-spacing: 0.03em; }
      .sp-flo { color: #8aa499; font-size: 0.85rem; }
      .suministrar { margin-top: 0.9rem; background: #10b981; color: #06281c; border: 0; border-radius: 12px; padding: 0.8rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; }
      .suministrar:hover { background: #34d399; }
      .del-head { display: flex; align-items: center; gap: 0.5rem; font-size: 1.25rem; font-weight: 800; color: #fff; } .del-head .pi { color: #ea7a0b; }
      .instr { background: rgba(37,99,235,0.1); border: 1px solid rgba(37,99,235,0.4); border-radius: 10px; padding: 0.8rem 1rem; color: #cdd8e6; font-size: 0.88rem; margin-bottom: 0.8rem; } .instr strong { color: #93c5fd; }
      .del-h { margin: 0 0 0.5rem; color: #cdd8e6; font-size: 0.9rem; }
      .del-item { display: flex; gap: 0.7rem; background: #0e241c; border: 1px solid #1f3a2c; border-radius: 12px; padding: 0.9rem 1rem; margin-bottom: 0.5rem; }
      .del-item .pi { color: #34d399; font-size: 1.2rem; } .del-item strong { font-size: 1rem; }
      .form { display: flex; flex-direction: column; gap: 0.5rem; }
      .form label { font-size: 0.85rem; color: #9fb0c3; margin-top: 0.4rem; }
      :host ::ng-deep .form input { width: 100%; }
      .qrow { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; }
      .hint { color: #9fe7c4; font-size: 0.82rem; display: flex; align-items: center; gap: 0.4rem; margin-top: 0.4rem; }

      /* Solicitar ropa (catálogo) */
      .req-sub { margin: 0 0 0.3rem; color: #9fb0c3; font-size: 0.86rem; }
      .req-cats { display: flex; gap: 0.5rem; }
      .req-cat { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; border: 2px solid var(--cc); background: transparent; color: #e6efe9; border-radius: 10px; padding: 0.7rem 0.4rem; font-weight: 800; font-size: 0.85rem; cursor: pointer; transition: background 0.12s, color 0.12s; } .req-cat .pi { color: var(--cc); }
      .req-cat.on { background: var(--cc); color: #fff; } .req-cat.on .pi { color: #fff; } .req-cat:hover:not(.on) { background: color-mix(in srgb, var(--cc) 18%, transparent); }
      .req-add { display: flex; align-items: center; gap: 0.7rem; }
      .req-addbtn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; background: linear-gradient(180deg, #10b981, #059669); border: 0; color: #04130d; font-weight: 800; border-radius: 10px; padding: 0.8rem; font-size: 0.86rem; cursor: pointer; } .req-addbtn:hover:not(:disabled) { filter: brightness(1.08); } .req-addbtn:disabled { opacity: 0.45; cursor: not-allowed; }
      .req-order { margin-top: 0.8rem; background: #0b1410; border: 1px solid #1f3a2c; border-radius: 12px; padding: 0.7rem 0.8rem; }
      .req-order-h { display: flex; align-items: center; justify-content: space-between; color: #cdd8e6; font-size: 0.9rem; font-weight: 700; } .req-order-h b { color: #34d399; }
      .req-clear { display: inline-flex; align-items: center; gap: 0.3rem; background: transparent; border: 1px solid #5b2330; color: #f0a9b4; border-radius: 8px; padding: 0.28rem 0.55rem; font-size: 0.74rem; font-weight: 700; cursor: pointer; } .req-clear:hover { background: rgba(240,0,24,0.12); }
      .req-grp { margin: 0.6rem 0 0.25rem; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.05em; }
      .req-line { display: flex; align-items: center; gap: 0.6rem; background: #0f1e28; border: 1px solid #24455a; border-radius: 9px; padding: 0.5rem 0.65rem; margin-top: 0.35rem; }
      .req-dot { width: 0.7rem; height: 0.7rem; border-radius: 3px; flex: 0 0 auto; }
      .req-nm { flex: 1; color: #eaf2ec; font-size: 0.9rem; font-weight: 600; }
      .req-qt { color: #fff; font-weight: 800; font-size: 1rem; font-variant-numeric: tabular-nums; min-width: 1.6rem; text-align: right; }
      .req-del { background: transparent; border: 0; color: #f87171; cursor: pointer; padding: 0.25rem 0.35rem; border-radius: 6px; } .req-del:hover { background: rgba(248,113,113,0.15); }
      .req-empty { color: #8aa499; font-size: 0.82rem; margin: 0.6rem 0 0.2rem; }
      .req-total { margin-top: 0.7rem; text-align: right; color: #cdd8e6; font-size: 0.86rem; } .req-total b { color: #34d399; font-size: 1.05rem; }

      :host ::ng-deep .dk-dialog .p-dialog-content, :host ::ng-deep .dk-dialog .p-dialog-header, :host ::ng-deep .dk-dialog .p-dialog-footer { background: #0e1a14; color: #e6efe9; }
    `,
  ],
})
export class InventarioLimpiezaRizzosComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;
  private readonly toast = inject(MessageService);
  private readonly auth = inject(AuthService);

  readonly floors = signal<Floor[]>([]);
  /**
   * Columnas: SIEMPRE las tres canónicas (Toallas / Sábanas / Edredones) aunque estén
   * vacías, y luego cualquier otra categoría con data (dedup por nombre, sin distinguir
   * mayúsculas). Así se recupera la columna EDREDONES aunque no tenga prendas.
   */
  readonly cols = computed<{ type: string; label: string; color: string }[]>(() => {
    const CANON = [
      { type: 'Toallas', label: 'TOALLAS' },
      { type: 'Sabanas', label: 'SÁBANAS' },
      { type: 'Edredones', label: 'EDREDONES' },
    ];
    const seen = new Set(CANON.map((c) => c.type.toUpperCase()));
    const out = CANON.map((c) => ({ type: c.type, label: c.label, color: TYPE_COLORS[c.type.toUpperCase()] ?? '#888' }));
    const extras: string[] = [];
    for (const f of this.floors()) for (const r of f.rows) {
      const u = (r.type || '').toUpperCase();
      if (r.type && !seen.has(u) && !extras.some((e) => e.toUpperCase() === u)) extras.push(r.type);
    }
    extras.sort((a, b) => a.localeCompare(b, 'es'));
    extras.forEach((t, i) => out.push({ type: t, label: t.toUpperCase(), color: TYPE_COLORS[t.toUpperCase()] ?? TYPE_PALETTE[i % TYPE_PALETTE.length] }));
    return out;
  });
  gridCols(): string { return `3rem ${'1fr '.repeat(Math.max(1, this.cols().length)).trim()}`; }
  readonly amenities = signal<{ productId: string; name: string; code: string | null; quantity: number }[]>([]);
  readonly amenWh = signal<string | null>(null);
  readonly supplies = signal<Supply[]>([]);
  readonly selected = signal<Set<string>>(new Set());
  readonly busy = signal(false);
  readonly mode = signal<'real' | 'turno'>('real');
  // Permiso "Dar de Baja Inventario de Limpieza" (Configuración Operativa). Admin siempre puede.
  // Con el permiso INACTIVO, limpieza NO puede dar de baja (ningún motivo); solo enviar a lavandería.
  private readonly isAdmin = (this.auth.user()?.isSuperAdmin ?? false) || this.auth.can('settings', 'edit');
  readonly linenWriteoffAllowed = signal(false);
  canWriteoffLinen(): boolean { return this.isAdmin || this.linenWriteoffAllowed(); }
  lndQty: Record<string, number> = {};
  lndReason = '';
  reqVisible = false;
  lndVisible = false;
  reqFloor = '';
  delVisible = false;
  delGroup: SupplyGroup | null = null;

  // ── Solicitar ropa (catálogo de la sucursal, no limitado al piso/stock) ──
  readonly reqCats: { key: 'TOALLA' | 'SABANA' | 'EDREDON'; label: string; color: string; icon: string }[] = [
    { key: 'TOALLA', label: 'Toallas', color: '#2463F6', icon: 'pi-bookmark' },
    { key: 'SABANA', label: 'Sábanas', color: '#B000F0', icon: 'pi-moon' },
    { key: 'EDREDON', label: 'Edredones', color: '#FFB800', icon: 'pi-inbox' },
  ];
  reqCat: 'TOALLA' | 'SABANA' | 'EDREDON' = 'TOALLA';
  reqPickId: string | null = null;
  reqPickQty = 1;
  reqOrder: ReqOrderItem[] = [];

  // Dar de baja masiva
  readonly motivos = [
    { label: 'Retorno', value: 'RETORNO' },
    { label: 'Dañado', value: 'DANADO' },
    { label: 'Robado', value: 'ROBADO' },
  ];
  bajaVisible = false;
  bajaFloor = '';
  bajaMotivo: 'RETORNO' | 'DANADO' | 'ROBADO' = 'RETORNO';
  bajaRows: { linenItemId: string; name: string; color?: string | null; floor: string; source: 'rem' | 'sum'; avail: number; qty: number }[] = [];
  bajaNotes = '';
  // Historial de bajas
  histVisible = false;
  readonly history = signal<WriteoffRow[]>([]);

  // ── Transferencia de ropa entre pisos (limpieza, sin aprobación admin) ──
  // Dirigida por los checkbox de la matriz: el origen se autodetecta de la selección y
  // queda FIJO; en el modal solo se elige el destino y la cantidad por artículo.
  transferVisible = false;
  transferFrom = '';
  transferTo = '';
  transferQty: Record<string, number> = {};
  /** Artículos seleccionados del piso origen, agregados por artículo con su disponible REM/SUM. */
  transferSel: TransferSelItem[] = [];

  /** Pisos reales (excluye el almacén central, que no participa en transferencias entre pisos). */
  floorOpts(): { label: string; value: string }[] {
    return this.floors().filter((f) => f.floor !== 'ALMACEN').map((f) => ({ label: f.floor, value: f.floor }));
  }
  transferToOpts(): { label: string; value: string }[] {
    return this.floorOpts().filter((o) => o.value !== this.transferFrom);
  }

  /** Pisos (reales) que tienen al menos un chip seleccionado en la matriz. */
  transferFloors(): string[] {
    return this.floors().filter((f) => f.floor !== 'ALMACEN' && this.floorSel(f.floor).length > 0).map((f) => f.floor);
  }
  /** Total de chips seleccionados (en los pisos reales). Alimenta el contador del botón. */
  transferCount(): number {
    return this.transferFloors().reduce((n, fl) => n + this.floorSel(fl).length, 0);
  }
  /** Transferible solo si hay selección y está contenida en UN solo piso. */
  transferReady(): boolean {
    return this.transferFloors().length === 1 && this.transferCount() > 0;
  }
  transferBtnTitle(): string {
    if (this.transferCount() === 0) return 'Selecciona artículos con los checkbox para transferir a otro piso';
    if (!this.transferReady()) return 'Solo puedes transferir artículos de un mismo piso a la vez';
    return 'Transferir los artículos seleccionados a otro piso';
  }

  /** Agrega los chips seleccionados del piso por artículo, guardando el disponible por columna (REM/SUM). */
  private buildTransferSel(floor: string): TransferSelItem[] {
    const map = new Map<string, TransferSelItem>();
    for (const e of this.floorSel(floor)) {
      let m = map.get(e.linenItemId);
      if (!m) { m = { linenItemId: e.linenItemId, name: e.name, type: e.type, color: e.color, rem: 0, sum: 0, avail: 0 }; map.set(e.linenItemId, m); }
      if (e.source === 'rem') m.rem += e.avail; else m.sum += e.avail;
      m.avail += e.avail;
    }
    return [...map.values()];
  }
  /** Artículos seleccionados agrupados por categoría (solo las categorías con selección). */
  transferGroups(): { type: string; label: string; color: string; items: TransferSelItem[] }[] {
    const out: { type: string; label: string; color: string; items: TransferSelItem[] }[] = [];
    for (const c of this.cols()) {
      const items = this.transferSel.filter((it) => (it.type || '').toUpperCase() === c.type.toUpperCase());
      if (items.length) out.push({ type: c.type, label: c.label, color: c.color, items });
    }
    return out;
  }
  tfInc(id: string, max: number): void { this.transferQty[id] = Math.min(max, (this.transferQty[id] || 1) + 1); }
  tfDec(id: string): void { this.transferQty[id] = Math.max(1, (this.transferQty[id] || 1) - 1); }

  openTransfer(): void {
    const floors = this.transferFloors();
    if (floors.length !== 1) {
      this.toast.add({
        severity: 'warn',
        summary: floors.length === 0 ? 'Sin selección' : 'Varios pisos',
        detail: floors.length === 0 ? 'Selecciona artículos con los checkbox del piso que quieres transferir.' : 'Solo puedes transferir artículos de un mismo piso a la vez.',
      });
      return;
    }
    this.transferFrom = floors[0];
    this.transferTo = '';
    this.transferSel = this.buildTransferSel(this.transferFrom);
    this.transferQty = {};
    for (const it of this.transferSel) this.transferQty[it.linenItemId] = 1;
    this.transferVisible = true;
  }

  sendTransfer(): void {
    if (!this.transferFrom || !this.transferTo) { this.toast.add({ severity: 'warn', summary: 'Falta destino', detail: 'Elige el piso de destino.' }); return; }
    if (this.transferFrom === this.transferTo) { this.toast.add({ severity: 'warn', summary: 'Pisos iguales', detail: 'El origen y el destino no pueden ser el mismo piso.' }); return; }
    // Una línea por procedencia (REM/SUM): respeta la columna que marcó el usuario. Al
    // repartir una cantidad se consume REM primero y luego SUM (misma regla del inventario).
    const rows: { linenItemId: string; quantity: number; source: 'REM' | 'SUM' }[] = [];
    for (const it of this.transferSel) {
      const qty = Math.min(Number(this.transferQty[it.linenItemId]) || 0, it.avail);
      if (qty <= 0) continue;
      const fromRem = Math.min(it.rem, qty);
      if (fromRem > 0) rows.push({ linenItemId: it.linenItemId, quantity: fromRem, source: 'REM' });
      const fromSum = qty - fromRem;
      if (fromSum > 0) rows.push({ linenItemId: it.linenItemId, quantity: fromSum, source: 'SUM' });
    }
    if (!rows.length) { this.toast.add({ severity: 'warn', summary: 'Nada que transferir', detail: 'Indica al menos un artículo con cantidad.' }); return; }
    this.busy.set(true);
    this.http.post<ApiResponse<{ moved: number; rows: number }>>(`${this.api}/admin/linen/transfer-floors`, { fromFloor: this.transferFrom, toFloor: this.transferTo, rows }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.transferVisible = false;
        this.clearFloor(this.transferFrom);
        this.toast.add({ severity: 'success', summary: 'Transferencia realizada', detail: `${r.data?.moved ?? 0} prenda(s) movida(s) de ${this.transferFrom} a ${this.transferTo}.` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo transferir.' }); },
    });
  }

  // ── Regularización de stock REM ──
  readonly blockedFloors = signal<string[]>([]); // pisos que ya regularizaron este turno
  readonly regFloor = signal<string | null>(null); // piso en modo regularizar (uno a la vez)
  regProposal: Record<string, number> = {}; // cantidad REM propuesta por linenItemId
  readonly regExtras = signal<(Row & { isNew: boolean })[]>([]); // ropa no registrada agregada
  readonly regItems = signal<{ id: string; name: string; type: string; color?: string | null }[]>([]);
  addUnregVisible = false;
  addUnregFloor = '';
  addSel: { toalla: string | null; toallaQty: number; sabana: string | null; sabanaQty: number; edredon: string | null; edredonQty: number } =
    { toalla: null, toallaQty: 0, sabana: null, sabanaQty: 0, edredon: null, edredonQty: 0 };
  addSelNames = { toalla: '', sabana: '', edredon: '' };
  /** Universo del buscador por tipo de prenda (mismo filtrado que catItems). */
  catBuscador(cat: 'TOALLA' | 'SABANA' | 'EDREDON'): BuscadorItem[] {
    return this.catItems(cat).map((i) => ({ id: i.id, name: i.name, category: cat }));
  }

  loadBlocked(): void {
    this.http.get<ApiResponse<string[]>>(`${this.api}/cleaning/linen/regularization/blocked`).subscribe((r) => this.blockedFloors.set(r.data ?? []));
  }
  isRegBlocked(floor: string): boolean { return this.blockedFloors().includes(floor); }
  canRegularize(floor: string): boolean { return !this.isRegBlocked(floor); }

  startReg(floor: string): void {
    const f = this.floors().find((x) => x.floor === floor);
    if (!f) return;
    this.regProposal = {};
    for (const r of f.rows) if (r.rem > 0) this.regProposal[r.linenItemId] = r.rem;
    this.regExtras.set([]);
    this.regFloor.set(floor);
    if (!this.regItems().length) {
      this.http.get<ApiResponse<{ id: string; name: string; type: string; color?: string | null }[]>>(`${this.api}/cleaning/linen/regularization/items`)
        .subscribe((r) => this.regItems.set(r.data ?? []));
    }
  }
  cancelReg(): void { this.regFloor.set(null); this.regProposal = {}; this.regExtras.set([]); }
  /** Filas REM del piso en modo regularizar: las que tienen REM > 0 + los ítems agregados (NUEVO). */
  regRows(f: Floor, type: string): (Row & { isNew?: boolean })[] {
    const u = type.toUpperCase();
    const base = f.rows.filter((r) => (r.type || '').toUpperCase() === u && r.rem > 0);
    const baseIds = new Set(base.map((r) => r.linenItemId));
    const extras = this.regExtras().filter((r) => (r.type || '').toUpperCase() === u && !baseIds.has(r.linenItemId));
    return [...base, ...extras];
  }
  regDec(id: string): void { this.regProposal[id] = Math.max(0, (this.regProposal[id] ?? 0) - 1); }
  regInc(id: string): void { this.regProposal[id] = (this.regProposal[id] ?? 0) + 1; }

  /** Ítems del desplegable por categoría canónica (Toalla/Sábana/Edredón), ya filtrados por sucursal en backend. */
  catItems(cat: 'TOALLA' | 'SABANA' | 'EDREDON'): { id: string; name: string }[] {
    const match = (t: string): boolean => {
      const u = (t || '').toUpperCase();
      return cat === 'TOALLA' ? u.includes('TOALLA') : cat === 'SABANA' ? (u.includes('SABANA') || u.includes('SÁBANA')) : u.includes('EDREDON');
    };
    return this.regItems().filter((i) => match(i.type)).map((i) => ({ id: i.id, name: i.name }));
  }
  openAddUnreg(floor: string): void {
    this.addUnregFloor = floor;
    this.addSel = { toalla: null, toallaQty: 0, sabana: null, sabanaQty: 0, edredon: null, edredonQty: 0 };
    this.addSelNames = { toalla: '', sabana: '', edredon: '' };
    this.addUnregVisible = true;
  }
  confirmAddUnreg(): void {
    const picks = [
      { id: this.addSel.toalla ?? '', qty: this.addSel.toallaQty },
      { id: this.addSel.sabana ?? '', qty: this.addSel.sabanaQty },
      { id: this.addSel.edredon ?? '', qty: this.addSel.edredonQty },
    ].filter((p) => p.id && p.qty > 0);
    if (!picks.length) { this.toast.add({ severity: 'warn', summary: 'Nada que agregar', detail: 'Elige al menos un artículo con cantidad.' }); return; }
    const extras = [...this.regExtras()];
    const f = this.floors().find((x) => x.floor === this.addUnregFloor);
    for (const p of picks) {
      const item = this.regItems().find((i) => i.id === p.id);
      if (!item) continue;
      const inBase = !!f?.rows.find((r) => r.linenItemId === p.id && r.rem > 0);
      if (!inBase && !extras.some((e) => e.linenItemId === p.id)) {
        extras.push({ linenItemId: item.id, type: item.type, name: item.name, color: item.color, rem: 0, sum: 0, isNew: true });
      }
      this.regProposal[p.id] = (this.regProposal[p.id] ?? 0) + p.qty;
    }
    this.regExtras.set(extras);
    this.addUnregVisible = false;
  }
  sendReg(floor: string): void {
    const f = this.floors().find((x) => x.floor === floor);
    if (!f) return;
    const ids = new Set<string>();
    const lines: { linenItemId: string; requestedQty: number }[] = [];
    for (const r of f.rows) if (r.rem > 0 && !ids.has(r.linenItemId)) { ids.add(r.linenItemId); lines.push({ linenItemId: r.linenItemId, requestedQty: this.regProposal[r.linenItemId] ?? r.rem }); }
    for (const e of this.regExtras()) if (!ids.has(e.linenItemId)) { ids.add(e.linenItemId); lines.push({ linenItemId: e.linenItemId, requestedQty: this.regProposal[e.linenItemId] ?? 0 }); }
    if (!lines.length) { this.toast.add({ severity: 'warn', summary: 'Sin datos', detail: 'No hay artículos para regularizar.' }); return; }
    this.busy.set(true);
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/linen/regularization`, { floor, lines }).subscribe({
      next: () => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Regularización enviada', detail: 'Pendiente de aprobación administrativa.' }); this.cancelReg(); this.loadBlocked(); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo enviar la regularización.' }); },
    });
  }

  /** Agrupa los suministros pendientes por habitación (una tarjeta por habitación). */
  readonly groups = computed<SupplyGroup[]>(() => {
    const map = new Map<string, SupplyGroup>();
    for (const s of this.supplies()) {
      let g = map.get(s.roomId);
      if (!g) { g = { roomId: s.roomId, room: s.room, floor: s.floor, roomType: s.roomType, items: [] }; map.set(s.roomId, g); }
      g.items.push(s);
    }
    return [...map.values()];
  });

  ngOnInit(): void {
    this.reload();
    this.loadBlocked();
    this.http.get<ApiResponse<{ cleaning?: { linenWriteoff?: boolean } }>>(`${this.api}/operations-config`)
      .subscribe((r) => this.linenWriteoffAllowed.set(!!r.data?.cleaning?.linenWriteoff));
  }

  reload(): void {
    this.http.get<ApiResponse<{ floors: Floor[] }>>(`${this.api}/cleaning/linen-inventory`).subscribe((r) => this.floors.set(r.data?.floors ?? []));
    this.http.get<ApiResponse<{ warehouse: string | null; items: { productId: string; name: string; code: string | null; quantity: number }[] }>>(`${this.api}/cleaning/amenities-inventory`)
      .subscribe((r) => { this.amenWh.set(r.data?.warehouse ?? null); this.amenities.set(r.data?.items ?? []); });
    this.http.get<ApiResponse<Supply[]>>(`${this.api}/services/supplies?status=PENDING`).subscribe((r) => this.supplies.set(r.data ?? []));
  }

  userName(): string {
    return this.auth.user()?.email?.split('@')[0] ?? 'Limpieza';
  }

  byType(f: Floor, type: string): Row[] {
    const u = type.toUpperCase();
    return f.rows.filter((r) => (r.type || '').toUpperCase() === u);
  }

  /** Disponible del piso = remanente (REM) + suministrado en el turno (SUM). */
  avail(r: Row): number { return (r.rem || 0) + (r.sum || 0); }

  /** Cierra el turno: NUEVO REM = REM + SUM, NUEVO SUM = 0 (en todos los pisos). */
  closeShift(): void {
    if (!confirm('¿Cerrar el turno de ropa? Lo suministrado (SUM) pasará al remanente (REM) y SUM se reinicia a 0. El total disponible no cambia.')) return;
    this.busy.set(true);
    this.http.post<ApiResponse<{ floors: number; moved: number }>>(`${this.api}/admin/linen/close-shift`, {}).subscribe({
      next: (r) => { this.busy.set(false); this.toast.add({ severity: 'success', summary: 'Turno cerrado', detail: `Se consolidó el remanente en ${r.data?.floors ?? 0} piso(s).` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo cerrar el turno.' }); },
    });
  }

  // La selección distingue la COLUMNA (rem o sum): un mismo ítem puede marcarse en
  // ambas filas por separado. Clave: floor|linenItemId|source.
  private k(floor: string, id: string, source: 'rem' | 'sum'): string { return `${floor}|${id}|${source}`; }
  isSel(floor: string, id: string, source: 'rem' | 'sum'): boolean { return this.selected().has(this.k(floor, id, source)); }
  toggle(floor: string, id: string, source: 'rem' | 'sum'): void {
    const s = new Set(this.selected());
    const key = this.k(floor, id, source);
    if (s.has(key)) s.delete(key);
    else s.add(key);
    this.selected.set(s);
  }

  /** Entradas seleccionadas del piso, cada una con su columna de origen (rem/sum) y su disponible. */
  floorSel(floor: string): (Row & { source: 'rem' | 'sum'; avail: number })[] {
    const f = this.floors().find((x) => x.floor === floor);
    if (!f) return [];
    const out: (Row & { source: 'rem' | 'sum'; avail: number })[] = [];
    for (const r of f.rows) {
      if (r.rem > 0 && this.isSel(floor, r.linenItemId, 'rem')) out.push({ ...r, source: 'rem', avail: r.rem });
      if (r.sum > 0 && this.isSel(floor, r.linenItemId, 'sum')) out.push({ ...r, source: 'sum', avail: r.sum });
    }
    return out;
  }

  /** Ítems únicos seleccionados (sin distinguir columna): para Solicitar y Manchada. */
  floorSelUnique(floor: string): Row[] {
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const e of this.floorSel(floor)) if (!seen.has(e.linenItemId)) { seen.add(e.linenItemId); out.push(e); }
    return out;
  }

  openRequest(floor: string): void {
    this.reqFloor = floor;
    this.reqCat = 'TOALLA';
    this.reqPickId = null;
    this.reqPickQty = 1;
    this.reqOrder = [];
    this.loadLinenCatalog();
    this.reqVisible = true;
  }

  /** Carga (una vez) el catálogo de ropa de la sucursal usado por los desplegables por categoría. */
  private loadLinenCatalog(): void {
    if (this.regItems().length) return;
    this.http.get<ApiResponse<{ id: string; name: string; type: string; color?: string | null }[]>>(`${this.api}/cleaning/linen/regularization/items`)
      .subscribe((r) => this.regItems.set(r.data ?? []));
  }
  selectReqCat(cat: 'TOALLA' | 'SABANA' | 'EDREDON'): void { this.reqCat = cat; this.reqPickId = null; }
  reqPickInc(): void { this.reqPickQty = this.reqPickQty + 1; }
  reqPickDec(): void { this.reqPickQty = Math.max(1, this.reqPickQty - 1); }

  /** Agrega la prenda seleccionada al pedido (acumula si ya estaba) y limpia los campos. */
  addToOrder(): void {
    if (!this.reqPickId) { this.toast.add({ severity: 'warn', summary: 'Elige una prenda', detail: 'Selecciona el color / modelo antes de agregar.' }); return; }
    const item = this.regItems().find((i) => i.id === this.reqPickId);
    if (!item) return;
    const qty = Math.max(1, Number(this.reqPickQty) || 1);
    const ex = this.reqOrder.find((o) => o.linenItemId === this.reqPickId);
    if (ex) ex.qty += qty;
    else this.reqOrder.push({ linenItemId: item.id, name: item.name, type: item.type, cat: this.reqCat, qty });
    this.reqPickId = null;
    this.reqPickQty = 1;
  }
  removeOrder(id: string): void { this.reqOrder = this.reqOrder.filter((o) => o.linenItemId !== id); }
  clearOrder(): void { this.reqOrder = []; }
  reqTotal(): number { return this.reqOrder.reduce((n, o) => n + o.qty, 0); }
  /** Pedido agrupado por categoría (solo las que tienen ítems), para el resumen "Ropa solicitada". */
  reqGroups(): { key: string; label: string; color: string; items: ReqOrderItem[] }[] {
    const out: { key: string; label: string; color: string; items: ReqOrderItem[] }[] = [];
    for (const c of this.reqCats) {
      const items = this.reqOrder.filter((o) => o.cat === c.key);
      if (items.length) out.push({ key: c.key, label: c.label.toUpperCase(), color: c.color, items });
    }
    return out;
  }

  sendRequest(): void {
    // Advierte si quedó una prenda seleccionada sin agregar (para no perderla).
    if (this.reqPickId && !confirm('Tienes una prenda seleccionada que aún no agregaste al pedido. ¿Enviar la solicitud sin incluirla?')) return;
    if (!this.reqOrder.length) { this.toast.add({ severity: 'warn', summary: 'Pedido vacío', detail: 'Agrega al menos una prenda al pedido.' }); return; }
    this.busy.set(true);
    const items = this.reqOrder.map((o) => ({ linenItemId: o.linenItemId, floor: this.reqFloor, quantity: o.qty }));
    this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/linen/request`, { items }).subscribe({
      next: () => { this.busy.set(false); this.reqVisible = false; this.reqOrder = []; this.toast.add({ severity: 'success', summary: 'Solicitud enviada', detail: 'Se avisó al administrador.' }); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }

  openLaundry(floor: string): void {
    this.reqFloor = floor;
    for (const s of this.floorSelUnique(floor)) this.lndQty[s.linenItemId] = Math.min(this.lndQty[s.linenItemId] || 1, this.avail(s));
    this.lndReason = '';
    this.lndVisible = true;
  }

  sendLaundry(): void {
    const items = this.floorSelUnique(this.reqFloor);
    if (!items.length) return;
    this.busy.set(true);
    // Envía cada prenda seleccionada de forma secuencial.
    const send = (i: number): void => {
      if (i >= items.length) {
        this.busy.set(false);
        this.lndVisible = false;
        this.clearFloor(this.reqFloor);
        this.toast.add({ severity: 'success', summary: 'Enviado a lavandería', detail: '' });
        this.reload();
        return;
      }
      const s = items[i];
      this.http.post<ApiResponse<unknown>>(`${this.api}/cleaning/linen/laundry`, { linenItemId: s.linenItemId, floor: this.reqFloor, quantity: this.lndQty[s.linenItemId] || 1, reason: this.lndReason }).subscribe({
        next: () => send(i + 1),
        error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
      });
    };
    send(0);
  }

  private clearFloor(floor: string): void {
    const s = new Set(this.selected());
    for (const key of [...s]) if (key.startsWith(floor + '|')) s.delete(key);
    this.selected.set(s);
  }

  openDeliver(g: SupplyGroup): void {
    this.delGroup = g;
    this.delVisible = true;
  }

  /** Confirma la entrega de TODOS los items de la habitación (descuenta inventario). */
  confirmDeliver(): void {
    const g = this.delGroup;
    if (!g) return;
    this.busy.set(true);
    forkJoin(g.items.map((it) => this.http.post<ApiResponse<unknown>>(`${this.api}/services/supplies/${it.id}/deliver`, {}))).subscribe({
      next: () => { this.busy.set(false); this.delVisible = false; this.toast.add({ severity: 'success', summary: 'Entregado', detail: `Hab. ${g.room}: suministro entregado y descontado del inventario.` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }

  confirmReject(): void {
    const g = this.delGroup;
    if (!g) return;
    this.busy.set(true);
    forkJoin(g.items.map((it) => this.http.post<ApiResponse<unknown>>(`${this.api}/services/supplies/${it.id}/reject`, {}))).subscribe({
      next: () => { this.busy.set(false); this.delVisible = false; this.toast.add({ severity: 'warn', summary: 'Rechazado', detail: `Hab. ${g.room}: entrega rechazada.` }); this.reload(); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'Error.' }); },
    });
  }

  // ── Dar de baja masiva ──
  openBaja(floor: string): void {
    if (!this.canWriteoffLinen()) {
      this.toast.add({ severity: 'warn', summary: 'Sin autorización', detail: 'Dar de baja el inventario de limpieza requiere autorización de administración. Solo puedes enviar a lavandería la ropa dañada.' });
      return;
    }
    this.bajaFloor = floor;
    this.bajaMotivo = 'RETORNO';
    this.bajaNotes = '';
    this.bajaRows = this.floorSel(floor)
      .filter((r) => r.avail > 0)
      .map((r) => ({ linenItemId: r.linenItemId, name: r.name, color: r.color, floor, source: r.source, avail: r.avail, qty: 1 }));
    this.bajaVisible = true;
  }

  removeBajaRow(i: number): void {
    const removed = this.bajaRows[i];
    this.bajaRows = this.bajaRows.filter((_, idx) => idx !== i);
    // Deselecciona la casilla correspondiente (misma columna) en la matriz.
    if (removed) {
      const s = new Set(this.selected());
      s.delete(this.k(this.bajaFloor, removed.linenItemId, removed.source));
      this.selected.set(s);
    }
    if (this.bajaRows.length === 0) this.bajaVisible = false;
  }

  confirmBaja(): void {
    if (!this.canWriteoffLinen()) {
      this.toast.add({ severity: 'warn', summary: 'Sin autorización', detail: 'Dar de baja el inventario de limpieza requiere autorización de administración.' });
      return;
    }
    const rows = this.bajaRows
      .filter((r) => (Number(r.qty) || 0) > 0)
      .map((r) => ({ linenItemId: r.linenItemId, floor: r.floor, source: r.source.toUpperCase(), quantity: Math.min(Number(r.qty) || 1, r.avail) }));
    if (!rows.length) return;
    this.busy.set(true);
    this.http.post<ApiResponse<{ count: number; motivo: string }>>(`${this.api}/admin/linen/writeoff`, { motivo: this.bajaMotivo, notes: this.bajaNotes, rows }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.bajaVisible = false;
        this.clearFloor(this.bajaFloor);
        this.toast.add({ severity: 'success', summary: 'Baja registrada', detail: `${r.data?.count ?? rows.length} prenda(s) dadas de baja por ${this.motivoLabel(this.bajaMotivo)}.` });
        this.reload();
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.toast.add({ severity: 'error', summary: 'Error', detail: e.error?.error?.message ?? 'No se pudo dar de baja.' }); },
    });
  }

  motivoLabel(m: string): string { return this.motivos.find((x) => x.value === m)?.label ?? m; }

  openHistory(): void {
    this.histVisible = true;
    this.http.get<ApiResponse<WriteoffRow[]>>(`${this.api}/admin/linen/writeoffs`).subscribe((r) => this.history.set(r.data ?? []));
  }

  print(): void {
    const cols = this.cols();
    const body = this.floors()
      .map((f) => {
        const cell = (type: string, key: 'rem' | 'sum'): string =>
          this.byType(f, type).filter((r) => r[key] > 0).map((r) => `${r[key]} ${r.name}`).join('<br>') || '—';
        return `<h2>Piso ${f.floor}</h2><table><thead><tr><th></th>${cols.map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>
          <tbody>
            <tr><td><b>REM</b></td>${cols.map((c) => `<td>${cell(c.type, 'rem')}</td>`).join('')}</tr>
            <tr><td><b>SUM</b></td>${cols.map((c) => `<td>${cell(c.type, 'sum')}</td>`).join('')}</tr>
          </tbody></table>`;
      })
      .join('');
    printPdf('Inventario de Limpieza · RIZZOS', body);
  }
}
