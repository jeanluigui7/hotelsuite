import { ValidationError } from '../../../shared/errors';
import { MockProvider } from './mock.provider';
import { EvolutionProvider } from './evolution.provider';
import type { ProviderKind, WaProvider } from './wa-provider';

const mock = new MockProvider();
const evolution = new EvolutionProvider();

/**
 * Proveedores con implementación FUNCIONAL. Evolution solo se ofrece si el servidor tiene
 * EVOLUTION_URL + EVOLUTION_API_KEY configurados.
 */
function registry(): Partial<Record<ProviderKind, WaProvider>> {
  return EvolutionProvider.isConfigured() ? { mock, evolution } : { mock };
}

export function availableProviders(): { value: ProviderKind; label: string }[] {
  return Object.values(registry()).map((p) => ({ value: p.kind, label: p.label }));
}

export function isProviderAvailable(kind: string): kind is ProviderKind {
  return kind in registry();
}

export function providerFor(kind: string): WaProvider {
  const p = registry()[kind as ProviderKind];
  if (!p) throw new ValidationError(`El proveedor «${kind}» no está disponible.`);
  return p;
}

export { mock as mockProvider };
export * from './wa-provider';
