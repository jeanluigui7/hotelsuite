import { ValidationError } from '../../../shared/errors';
import { MockProvider } from './mock.provider';
import type { ProviderKind, WaProvider } from './wa-provider';

const mock = new MockProvider();

/**
 * Proveedores con implementación FUNCIONAL. Solo estos se ofrecen al crear instancias.
 * Evolution API se agregará aquí cuando su adaptador esté implementado y autorizado.
 */
const PROVIDERS: Partial<Record<ProviderKind, WaProvider>> = { mock };

export function availableProviders(): { value: ProviderKind; label: string }[] {
  return Object.values(PROVIDERS).map((p) => ({ value: p.kind, label: p.label }));
}

export function isProviderAvailable(kind: string): kind is ProviderKind {
  return kind in PROVIDERS;
}

export function providerFor(kind: string): WaProvider {
  const p = PROVIDERS[kind as ProviderKind];
  if (!p) throw new ValidationError(`El proveedor «${kind}» no está disponible.`);
  return p;
}

export { mock as mockProvider };
export * from './wa-provider';
