import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { environment } from '../../../../environments/environment';

/** Resultado de buscar por documento: PMS primero; si no existe, RENIEC (DNI) o SUNAT (RUC). */
export interface DocumentLookup {
  source: 'PMS' | 'RENIEC' | 'SUNAT' | null;
  guestId: string | null;
  documentType: string;
  documentNumber: string;
  firstName: string;
  lastName: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  blacklisted: boolean;
  warning: string | null;
}

/** ¿El número ya está completo para consultar? (DNI 8 dígitos, RUC 11). */
export function docReady(type: string, num: string): boolean {
  const n = (num ?? '').trim();
  if (type === 'DNI') return /^\d{8}$/.test(n);
  if (type === 'RUC') return /^\d{11}$/.test(n);
  return n.length >= 4;
}

/** Texto corto del origen para la UI. */
export function lookupSourceLabel(l: DocumentLookup | null): string {
  if (!l) return '';
  if (l.source === 'PMS') return 'Cliente registrado en el PMS · se vincula sin duplicar';
  if (l.source === 'RENIEC') return 'Datos de RENIEC · se registrará como cliente al guardar';
  if (l.source === 'SUNAT') return 'Datos de SUNAT · se registrará como cliente al guardar';
  return l.warning ?? 'No se encontró: completa los datos manualmente (se registrará al guardar).';
}

/** Reutiliza la integración de identificación de Recepción (RENIEC / SUNAT vía Decolecta). */
@Injectable({ providedIn: 'root' })
export class DocumentLookupService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  lookup(documentType: string, documentNumber: string): Observable<DocumentLookup> {
    return this.http
      .get<{ data: DocumentLookup }>(`${this.api}/guests-document-lookup`, { params: { documentType, documentNumber: documentNumber.trim() } })
      .pipe(map((r) => r.data));
  }
}
