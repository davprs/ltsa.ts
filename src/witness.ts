import type { OperationResult } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts, Transition } from './graph-document.js';

export const WITNESS_SCHEMA = 'ltsa.witness' as const;
export const WITNESS_VERSION = 1 as const;

export interface WitnessAssumptions {
  /** Null means fairness is not applicable to this finite witness. */
  readonly fairChoice: boolean | null;
}

export interface WitnessCertificate {
  readonly schema: typeof WITNESS_SCHEMA;
  readonly version: typeof WITNESS_VERSION;
  readonly kind: 'safety' | 'progress' | 'assertion' | 'internal-action-cycle' | 'action-avoidance';
  readonly graph: string;
  readonly assumptions: WitnessAssumptions;
  readonly prefix: readonly Transition[];
  readonly cycle: readonly Transition[];
}

export interface SafetyWitness extends WitnessCertificate {
  readonly kind: 'safety';
  readonly assumptions: { readonly fairChoice: null };
  readonly failure: 'deadlock' | 'error';
  readonly state: number;
  readonly cycle: readonly [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(graph: Lts, message: string): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{ code: 'invalid-witness', severity: 'error', message, span: null, graph: graph.id }],
  };
}

/** Independently replay and validate a persisted witness against exactly one graph. */
export function validateWitness(document: unknown, witness: unknown): OperationResult<WitnessCertificate> {
  const graphResult = validateGraphDocument(document);
  if (!graphResult.ok) return graphResult;
  const graph = graphResult.value;
  if (!isRecord(witness)) return invalid(graph, 'Witness must be an object');
  if (witness.schema !== WITNESS_SCHEMA || witness.version !== WITNESS_VERSION) {
    return {
      ok: false,
      diagnostics: [{
        code: 'unsupported-schema', severity: 'error',
        message: `Unsupported witness schema '${String(witness.schema)}' version '${String(witness.version)}'`,
        span: null, graph: graph.id,
      }],
    };
  }
  if (witness.graph !== graph.id) return invalid(graph, 'Witness belongs to a different graph');
  if (witness.kind !== 'safety') return invalid(graph, `Unsupported witness kind '${String(witness.kind)}'`);
  if (!isRecord(witness.assumptions) || witness.assumptions.fairChoice !== null) {
    return invalid(graph, 'Safety witnesses must record that Fair Choice is not applicable');
  }
  if (!Array.isArray(witness.prefix) || !Array.isArray(witness.cycle) || witness.cycle.length) {
    return invalid(graph, 'Safety witnesses require a prefix and an explicitly empty cycle');
  }
  const transitions = new Map(graph.transitions.map(edge => [edge.id, edge]));
  const states = new Map(graph.states.map(state => [state.id, state]));
  let current = graph.initial;
  const prefix: Transition[] = [];
  for (const candidate of witness.prefix) {
    if (!isRecord(candidate) || !Number.isInteger(candidate.id)) return invalid(graph, 'Witness transition is malformed');
    const edge = transitions.get(candidate.id as number);
    if (!edge || edge.from !== current || candidate.from !== edge.from || candidate.to !== edge.to
      || candidate.action !== edge.action) return invalid(graph, 'Witness prefix is not a contiguous graph path');
    prefix.push(edge);
    current = edge.to;
  }
  if (witness.failure !== 'error' && witness.failure !== 'deadlock' || witness.state !== current) {
    return invalid(graph, 'Safety witness failure and terminal state do not match its prefix');
  }
  const terminal = states.get(current)!;
  if (witness.failure === 'error' ? terminal.kind !== 'error'
    : terminal.kind !== 'normal' || graph.transitions.some(edge => edge.from === current)) {
    return invalid(graph, 'Safety witness does not end at the claimed failure');
  }

  const outgoing = new Map<number, Transition[]>(graph.states.map(state => [state.id, []]));
  for (const edge of graph.transitions) outgoing.get(edge.from)!.push(edge);
  const pending: [number, number][] = [[graph.initial, 0]];
  const seen = new Set(pending.map(([state]) => state));
  let shortest: number | undefined;
  for (const [state, distance] of pending) {
    const kind = states.get(state)!.kind;
    if (kind === 'error' || kind === 'normal' && !outgoing.get(state)!.length) {
      shortest = distance;
      break;
    }
    for (const edge of outgoing.get(state)!) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      pending.push([edge.to, distance + 1]);
    }
  }
  if (shortest !== prefix.length) return invalid(graph, 'Safety witness prefix is not a shortest failure trace');
  return { ok: true, value: witness as unknown as SafetyWitness };
}
