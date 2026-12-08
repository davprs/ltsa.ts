import type { OperationResult } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import { TAU } from './graph.js';
import type { State } from './graph.js';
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

export interface InternalActionCycleWitness extends WitnessCertificate {
  readonly kind: 'internal-action-cycle';
  readonly assumptions: { readonly fairChoice: null };
  /** Visible transitions enabled from states on the cycle; their presence prevents a livelock claim. */
  readonly visibleExits: readonly Transition[];
}

export interface ActionAvoidanceWitness extends WitnessCertificate {
  readonly kind: 'action-avoidance';
  readonly assumptions: { readonly fairChoice: null };
  readonly avoidedActions: readonly string[];
}

export interface ProgressWitness extends WitnessCertificate {
  readonly kind: 'progress';
  readonly assumptions: { readonly fairChoice: true };
  readonly property: string;
  readonly obligation: {
    readonly actions: readonly string[];
    readonly condition?: readonly string[];
  };
  readonly terminal: {
    readonly states: readonly number[];
    readonly actions: readonly string[];
    readonly state?: State;
  };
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

function adjacency(graph: Lts, reverse = false): Map<number, Transition[]> {
  const edges = new Map<number, Transition[]>(graph.states.map(state => [state.id, []]));
  for (const edge of graph.transitions) edges.get(reverse ? edge.to : edge.from)!.push(edge);
  return edges;
}

function shortestDistance(graph: Lts, targets: ReadonlySet<number>, failure = false): number | undefined {
  const edges = adjacency(graph);
  const states = new Map(graph.states.map(state => [state.id, state]));
  const pending: [number, number][] = [[graph.initial, 0]];
  const seen = new Set(pending.map(([state]) => state));
  for (const [state, distance] of pending) {
    const kind = states.get(state)!.kind;
    if (targets.has(state) || failure && (kind === 'error' || kind === 'normal' && !edges.get(state)!.length)) return distance;
    for (const edge of edges.get(state)!) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      pending.push([edge.to, distance + 1]);
    }
  }
}

function reachableFrom(graph: Lts, initial: number, reverse = false): Set<number> {
  const edges = adjacency(graph, reverse);
  const reached = new Set([initial]);
  const pending = [initial];
  for (const state of pending) {
    for (const edge of edges.get(state)!) {
      const next = reverse ? edge.from : edge.to;
      if (reached.has(next)) continue;
      reached.add(next);
      pending.push(next);
    }
  }
  return reached;
}

function sameNumbers(left: unknown, right: readonly number[]): boolean {
  return Array.isArray(left) && left.every(Number.isInteger)
    && JSON.stringify(left) === JSON.stringify(right);
}

function sameStrings(left: unknown, right: readonly string[]): boolean {
  return Array.isArray(left) && left.every(value => typeof value === 'string')
    && JSON.stringify(left) === JSON.stringify(right);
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
  if (!['safety', 'progress', 'internal-action-cycle', 'action-avoidance'].includes(String(witness.kind))) {
    return invalid(graph, `Unsupported witness kind '${String(witness.kind)}'`);
  }
  if (!Array.isArray(witness.prefix) || !Array.isArray(witness.cycle)) {
    return invalid(graph, 'Witness prefix and cycle must be arrays');
  }
  const transitions = new Map(graph.transitions.map(edge => [edge.id, edge]));
  const states = new Map(graph.states.map(state => [state.id, state]));
  const read = (candidates: readonly unknown[], initial: number, label: string): { edges: Transition[]; state: number } | DiagnosticFailure => {
    let state = initial;
    const edges: Transition[] = [];
    for (const candidate of candidates) {
      if (!isRecord(candidate) || !Number.isInteger(candidate.id)) return { failure: 'Witness transition is malformed' };
      const edge = transitions.get(candidate.id as number);
      if (!edge || edge.from !== state || candidate.from !== edge.from || candidate.to !== edge.to
        || candidate.action !== edge.action) return { failure: `Witness ${label} is not a contiguous graph path` };
      edges.push(edge);
      state = edge.to;
    }
    return { edges, state };
  };
  const prefix = read(witness.prefix, graph.initial, 'prefix');
  if ('failure' in prefix) return invalid(graph, prefix.failure);
  const cycle = read(witness.cycle, prefix.state, 'cycle');
  if ('failure' in cycle) return invalid(graph, cycle.failure);
  if (cycle.edges.length && cycle.state !== prefix.state) return invalid(graph, 'Witness cycle does not return to its starting state');

  if (witness.kind === 'safety') {
    if (!isRecord(witness.assumptions) || witness.assumptions.fairChoice !== null || cycle.edges.length) {
      return invalid(graph, 'Safety witnesses require no fairness assumption and an explicitly empty cycle');
    }
    if (witness.failure !== 'error' && witness.failure !== 'deadlock' || witness.state !== prefix.state) {
      return invalid(graph, 'Safety witness failure and terminal state do not match its prefix');
    }
    const terminal = states.get(prefix.state)!;
    if (witness.failure === 'error' ? terminal.kind !== 'error'
      : terminal.kind !== 'normal' || graph.transitions.some(edge => edge.from === prefix.state)) {
      return invalid(graph, 'Safety witness does not end at the claimed failure');
    }
    if (shortestDistance(graph, new Set(), true) !== prefix.edges.length) {
      return invalid(graph, 'Safety witness prefix is not a shortest failure trace');
    }
    return { ok: true, value: witness as unknown as SafetyWitness };
  }

  if (witness.kind === 'internal-action-cycle' || witness.kind === 'action-avoidance') {
    if (!isRecord(witness.assumptions) || witness.assumptions.fairChoice !== null || !cycle.edges.length) {
      return invalid(graph, 'Derived inspections require a nonempty cycle and no Fair Choice claim');
    }
    if (witness.kind === 'internal-action-cycle') {
      if (cycle.edges.some(edge => edge.action !== TAU)) {
        return invalid(graph, 'Internal-action-cycle witnesses must contain only tau cycle transitions');
      }
      const members = new Set(cycle.edges.flatMap(edge => [edge.from, edge.to]));
      const expected = graph.transitions.filter(edge => members.has(edge.from) && edge.action !== TAU);
      const actual = witness.visibleExits;
      if (!Array.isArray(actual) || actual.length !== expected.length || actual.some((edge, index) =>
        !isRecord(edge) || edge.id !== expected[index].id || edge.from !== expected[index].from
        || edge.action !== expected[index].action || edge.to !== expected[index].to)) {
        return invalid(graph, 'Internal-action-cycle visible exits do not match the cycle states');
      }
      return { ok: true, value: witness as unknown as InternalActionCycleWitness };
    }
    if (!Array.isArray(witness.avoidedActions)
      || witness.avoidedActions.some(action => typeof action !== 'string' || !action)
      || !sameStrings(witness.avoidedActions, [...new Set(witness.avoidedActions as string[])].sort())) {
      return invalid(graph, 'Action-avoidance actions must be unique, sorted, nonempty strings');
    }
    const avoided = new Set(witness.avoidedActions as string[]);
    if (cycle.edges.some(edge => avoided.has(edge.action))) {
      return invalid(graph, 'Action-avoidance cycle contains an avoided action');
    }
    return { ok: true, value: witness as unknown as ActionAvoidanceWitness };
  }

  if (!isRecord(witness.assumptions) || witness.assumptions.fairChoice !== true
    || typeof witness.property !== 'string' || !witness.property
    || !isRecord(witness.obligation) || !isRecord(witness.terminal)) {
    return invalid(graph, 'Progress witness assumptions, obligation, or terminal metadata are malformed');
  }
  const forward = reachableFrom(graph, prefix.state);
  const backward = reachableFrom(graph, prefix.state, true);
  const members = new Set(cycle.edges.length
    ? [...forward].filter(state => backward.has(state))
    : [prefix.state]);
  const outgoing = adjacency(graph);
  const internal = [...members].flatMap(state => outgoing.get(state)!).filter(edge => members.has(edge.to));
  if ([...members].some(state => outgoing.get(state)!.some(edge => !members.has(edge.to)))) {
    return invalid(graph, 'Progress witness terminal set has an outgoing transition');
  }
  if (!cycle.edges.length && internal.length) return invalid(graph, 'A nonempty terminal SCC requires a nonempty closed walk');
  const expectedStates = [...members].sort((left, right) => left - right);
  const expectedActions = [...new Set(internal.map(edge => edge.action))].sort();
  if (!sameNumbers(witness.terminal.states, expectedStates) || !sameStrings(witness.terminal.actions, expectedActions)) {
    return invalid(graph, 'Progress witness terminal states or actions do not match the SCC');
  }
  if (!Array.isArray(witness.obligation.actions)
    || !witness.obligation.actions.every(action => typeof action === 'string')) {
    return invalid(graph, 'Progress obligation actions are malformed');
  }
  const required = witness.obligation.actions as string[];
  if (required.some(action => expectedActions.includes(action))) {
    return invalid(graph, 'Progress terminal set contains an action required by the obligation');
  }
  if (witness.obligation.condition !== undefined
    && (!Array.isArray(witness.obligation.condition)
      || !witness.obligation.condition.every(action => typeof action === 'string')
      || !(witness.obligation.condition as string[]).some(action => expectedActions.includes(action)))) {
    return invalid(graph, 'Progress terminal set does not satisfy the obligation condition');
  }
  const covered = new Set(cycle.edges.map(edge => edge.id));
  if (internal.some(edge => !covered.has(edge.id))) {
    return invalid(graph, 'Progress closed walk does not cover every terminal-SCC transition');
  }
  if (cycle.edges.length ? witness.terminal.state !== undefined
    : !isRecord(witness.terminal.state) || witness.terminal.state.id !== prefix.state
      || witness.terminal.state.kind !== states.get(prefix.state)!.kind) {
    return invalid(graph, 'Progress empty-cycle terminal-state marker is missing or incorrect');
  }
  if (shortestDistance(graph, members) !== prefix.edges.length) {
    return invalid(graph, 'Progress witness prefix is not a shortest path to its terminal SCC');
  }
  return { ok: true, value: witness as unknown as ProgressWitness };
}

interface DiagnosticFailure {
  readonly failure: string;
}
