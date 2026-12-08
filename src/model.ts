import type { ProgressProperty } from './checks.js';
import type { Diagnostic } from './diagnostics.js';
import type { Lts } from './graph-document.js';
import type { Assertion } from './ltl.js';

export interface AssertionMetadata {
  readonly name: string;
}

export type CompositionOutcome =
  | { readonly kind: 'completed' }
  | { readonly kind: 'component-only' }
  | { readonly kind: 'inconclusive'; readonly diagnostics: readonly Diagnostic[] };

/** Immutable source-bound analysis context. Persistence uses source and target, not object serialization. */
export interface CompiledModel {
  readonly source: string;
  readonly target: string;
  readonly targets: readonly string[];
  readonly warnings: readonly Diagnostic[];
  readonly components: readonly Lts[];
  readonly progress: readonly ProgressProperty[];
  readonly assertions: readonly AssertionMetadata[];
}

interface ModelBinding {
  readonly assertions: Readonly<Record<string, Assertion>>;
  readonly original?: Lts;
}

const bindings = new WeakMap<CompiledModel, ModelBinding>();

export function bindCompiledModel(model: CompiledModel, binding: ModelBinding): CompiledModel {
  bindings.set(model, binding);
  return model;
}

export function compiledModelBinding(model: CompiledModel): ModelBinding | undefined {
  return bindings.get(model);
}
