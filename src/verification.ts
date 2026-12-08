import type { Diagnostic } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts, Transition } from './graph-document.js';
import { WITNESS_SCHEMA, WITNESS_VERSION } from './witness.js';
import type { SafetyWitness } from './witness.js';

export interface CheckOptions {
  /** Maximum number of graph transitions inspected. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

export interface CheckStatistics {
  readonly visitedStates: number;
  readonly searchSteps: number;
}

interface CheckResultBase {
  readonly graph: string | null;
  readonly statistics: CheckStatistics;
}

export type SafetyResult = CheckResultBase & (
  | { readonly kind: 'satisfied' }
  | {
    readonly kind: 'violation';
    readonly failure: 'deadlock' | 'error';
    readonly state: number;
    readonly witness: SafetyWitness;
  }
  | { readonly kind: 'inconclusive'; readonly diagnostics: readonly Diagnostic[] }
);

function inconclusive(graph: string | null, code: string, message: string, statistics: CheckStatistics): SafetyResult {
  return {
    kind: 'inconclusive', graph, statistics,
    diagnostics: [{ code, severity: 'error', message, span: null, ...(graph ? { graph } : {}) }],
  };
}

export function checkSafety(document: unknown, options: CheckOptions = {}): SafetyResult {
  const statistics = { visitedStates: 0, searchSteps: 0 };
  const valid = validateGraphDocument(document);
  if (!valid.ok) return { kind: 'inconclusive', graph: null, statistics, diagnostics: valid.diagnostics };
  const graph: Lts = valid.value;
  const maxSteps = options.maxSteps ?? 500_000;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) {
    return inconclusive(graph.id, 'invalid-options', 'Safety maxSteps must be a nonnegative safe integer', statistics);
  }
  const states = new Map(graph.states.map(state => [state.id, state]));
  const outgoing = new Map<number, Transition[]>(graph.states.map(state => [state.id, []]));
  for (const edge of graph.transitions) outgoing.get(edge.from)!.push(edge);
  const previous = new Map<number, Transition | undefined>([[graph.initial, undefined]]);
  const pending = [graph.initial];
  for (const state of pending) {
    if (options.shouldCancel?.()) return inconclusive(graph.id, 'cancelled', 'Safety check was cancelled', statistics);
    statistics.visitedStates++;
    const failure = states.get(state)!.kind === 'error' ? 'error' as const
      : states.get(state)!.kind === 'normal' && !outgoing.get(state)!.length ? 'deadlock' as const : undefined;
    if (failure) {
      const prefix: Transition[] = [];
      for (let step = previous.get(state); step; step = previous.get(step.from)) prefix.push(step);
      prefix.reverse();
      const witness: SafetyWitness = {
        schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'safety', graph: graph.id,
        assumptions: { fairChoice: null }, failure, state, prefix, cycle: [],
      };
      return { kind: 'violation', graph: graph.id, failure, state, witness, statistics };
    }
    for (const edge of outgoing.get(state)!) {
      if (statistics.searchSteps >= maxSteps) {
        return inconclusive(graph.id, 'search-limit', `Safety check exceeded the ${maxSteps}-step budget`, statistics);
      }
      statistics.searchSteps++;
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      pending.push(edge.to);
    }
  }
  return { kind: 'satisfied', graph: graph.id, statistics };
}
