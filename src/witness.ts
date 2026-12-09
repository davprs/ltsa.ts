import type { OperationResult } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import { TAU } from './graph.js';
import type { State, StateKind } from './graph.js';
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

export type AssertionFormulaNode =
  | { readonly kind: 'true' | 'false' }
  | { readonly kind: 'atom'; readonly proposition: number; readonly positive: boolean }
  | { readonly kind: 'next'; readonly body: number }
  | { readonly kind: 'and' | 'or' | 'until' | 'release'; readonly left: number; readonly right: number };

/** A negated assertion formula in negation normal form; array indices are formula-node identities. */
export interface AssertionFormula {
  readonly root: number;
  readonly nodes: readonly AssertionFormulaNode[];
}

export interface AssertionProposition {
  readonly name: string;
  readonly kind: 'action' | 'fluent';
  readonly starts: readonly string[];
  readonly ends: readonly string[];
  readonly initially: boolean;
}

export interface AssertionWitness extends WitnessCertificate {
  readonly kind: 'assertion';
  readonly assertion: string;
  readonly assumptions: { readonly fairChoice: boolean };
  readonly formula: AssertionFormula;
  readonly propositions: readonly AssertionProposition[];
  /** Active proposition names at each lasso position; terminal stuttering includes its final position. */
  readonly valuations: readonly (readonly string[])[];
  readonly terminal?: { readonly state: number; readonly kind: StateKind; readonly stuttering: true };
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
  if (!['safety', 'progress', 'assertion', 'internal-action-cycle', 'action-avoidance'].includes(String(witness.kind))) {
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

  if (witness.kind === 'assertion') {
    return validateAssertionWitness(graph, witness, prefix.edges, cycle.edges);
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

function formulaOrder(formula: AssertionFormula, propositionCount: number): number[] | undefined {
  const { nodes, root } = formula;
  if (!Number.isInteger(root) || root < 0 || root >= nodes.length || !nodes.length) return;
  const reference = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < nodes.length;
  const children = (node: AssertionFormulaNode): number[] => {
    if (node.kind === 'next') return [node.body];
    if (node.kind === 'and' || node.kind === 'or' || node.kind === 'until' || node.kind === 'release') return [node.left, node.right];
    return [];
  };
  for (const candidate of nodes) {
    if (!isRecord(candidate) || typeof candidate.kind !== 'string') return;
    const node = candidate as AssertionFormulaNode;
    if (node.kind === 'atom') {
      if (!Number.isInteger(node.proposition) || node.proposition < 0 || node.proposition >= propositionCount
        || typeof node.positive !== 'boolean') return;
    } else if (node.kind === 'next') {
      if (!reference(node.body)) return;
    } else if (node.kind === 'and' || node.kind === 'or' || node.kind === 'until' || node.kind === 'release') {
      if (!reference(node.left) || !reference(node.right)) return;
    } else if (node.kind !== 'true' && node.kind !== 'false') return;
  }
  const marks = new Uint8Array(nodes.length);
  const order: number[] = [];
  for (let start = 0; start < nodes.length; start++) {
    if (marks[start]) continue;
    const stack: { id: number; next: number }[] = [{ id: start, next: 0 }];
    marks[start] = 1;
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const dependencies = children(nodes[frame.id]);
      if (frame.next === dependencies.length) {
        order.push(frame.id);
        marks[frame.id] = 2;
        stack.pop();
        continue;
      }
      const dependency = dependencies[frame.next++];
      if (marks[dependency] === 1) return;
      if (!marks[dependency]) {
        marks[dependency] = 1;
        stack.push({ id: dependency, next: 0 });
      }
    }
  }
  return order;
}

/** Evaluate a negation-normal-form LTL formula directly on one ultimately periodic valuation trace. */
function formulaHolds(formula: AssertionFormula, propositions: readonly AssertionProposition[],
  valuations: readonly (readonly string[])[], order: readonly number[], loopStart: number): boolean {
  const length = valuations.length;
  const nextPosition = (position: number) => position === length - 1 ? loopStart : position + 1;
  const values = formula.nodes.map(() => new Array<boolean>(length).fill(false));
  for (const id of order) {
    const node = formula.nodes[id];
    if (node.kind === 'true') values[id].fill(true);
    else if (node.kind === 'false') values[id].fill(false);
    else if (node.kind === 'atom') {
      const name = propositions[node.proposition].name;
      for (let position = 0; position < length; position++) {
        values[id][position] = valuations[position].includes(name) === node.positive;
      }
    } else if (node.kind === 'next') {
      for (let position = 0; position < length; position++) values[id][position] = values[node.body][nextPosition(position)];
    } else if (node.kind === 'and' || node.kind === 'or') {
      for (let position = 0; position < length; position++) {
        values[id][position] = node.kind === 'and'
          ? values[node.left][position] && values[node.right][position]
          : values[node.left][position] || values[node.right][position];
      }
    } else if (node.kind === 'until' || node.kind === 'release') {
      // Until is a least fixed point and release its dual greatest fixed point on the periodic positions.
      values[id].fill(node.kind === 'release');
      for (let pass = 0; pass <= length; pass++) {
        let changed = false;
        const next = values[id].slice();
        for (let position = 0; position < length; position++) {
          next[position] = node.kind === 'until'
            ? values[node.right][position] || values[node.left][position] && values[id][nextPosition(position)]
            : values[node.right][position] && (values[node.left][position] || values[id][nextPosition(position)]);
          if (next[position] !== values[id][position]) changed = true;
        }
        values[id] = next;
        if (!changed) break;
      }
    }
  }
  return values[formula.root][0];
}

function validateAssertionWitness(graph: Lts, witness: Record<string, unknown>,
  prefix: readonly Transition[], cycle: readonly Transition[]): OperationResult<WitnessCertificate> {
  if (typeof witness.assertion !== 'string' || !witness.assertion
    || !isRecord(witness.assumptions) || typeof witness.assumptions.fairChoice !== 'boolean'
    || !isRecord(witness.formula) || !Array.isArray(witness.formula.nodes)
    || !Array.isArray(witness.propositions) || !Array.isArray(witness.valuations)) {
    return invalid(graph, 'Assertion identity, formula, propositions, valuations, or assumptions are malformed');
  }
  const fairChoice = witness.assumptions.fairChoice;
  const propositions: AssertionProposition[] = [];
  const names = new Set<string>();
  for (const candidate of witness.propositions) {
    if (!isRecord(candidate) || typeof candidate.name !== 'string' || !candidate.name || names.has(candidate.name)
      || candidate.kind !== 'action' && candidate.kind !== 'fluent' || typeof candidate.initially !== 'boolean'
      || !Array.isArray(candidate.starts) || !Array.isArray(candidate.ends)
      || !candidate.starts.every(action => typeof action === 'string' && action)
      || !candidate.ends.every(action => typeof action === 'string' && action)) {
      return invalid(graph, 'Assertion proposition definitions are malformed');
    }
    const starts = candidate.starts as string[];
    const ends = candidate.ends as string[];
    if (!sameStrings(starts, [...new Set(starts)].sort()) || !sameStrings(ends, [...new Set(ends)].sort())
      || starts.some(action => ends.includes(action)) || candidate.kind === 'action' && (ends.length || candidate.initially)) {
      return invalid(graph, 'Assertion proposition actions are overlapping, noncanonical, or inconsistent');
    }
    names.add(candidate.name);
    propositions.push(candidate as unknown as AssertionProposition);
  }
  const formula = witness.formula as unknown as AssertionFormula;
  const order = formulaOrder(formula, propositions.length);
  if (!order) return invalid(graph, 'Assertion formula nodes or references are malformed');

  const active = (set: ReadonlySet<string>) => propositions.flatMap(proposition => set.has(proposition.name) ? [proposition.name] : []);
  const advance = (current: ReadonlySet<string>, action: string) => {
    const next = new Set(current);
    for (const proposition of propositions) {
      if (proposition.starts.includes(action)) next.add(proposition.name);
      else if (proposition.kind === 'action' || proposition.ends.includes(action)) next.delete(proposition.name);
    }
    return next;
  };
  let current = new Set(propositions.flatMap(proposition => proposition.initially ? [proposition.name] : []));
  const expected: string[][] = [];
  let cycleStart: string[] | undefined;
  for (const [index, edge] of [...prefix, ...cycle].entries()) {
    if (index === prefix.length) cycleStart = active(current);
    expected.push(active(current));
    current = advance(current, edge.action);
  }
  if (cycle.length) {
    if (!sameStrings(active(current), cycleStart!)) return invalid(graph, 'Assertion valuations are not periodic around the cycle');
  } else expected.push(active(current));
  if (witness.valuations.length !== expected.length || witness.valuations.some((valuation, index) =>
    !Array.isArray(valuation) || !sameStrings(valuation, expected[index]))) {
    return invalid(graph, 'Assertion valuations do not match the projected model transitions');
  }

  const terminalState = prefix.at(-1)?.to ?? graph.initial;
  if (cycle.length) {
    if (witness.terminal !== undefined) return invalid(graph, 'A nonempty assertion cycle cannot have a terminal-stuttering marker');
    if (fairChoice) {
      const members = new Set(cycle.flatMap(edge => [edge.from, edge.to]));
      const covered = new Set(cycle.map(edge => edge.id));
      if (graph.transitions.some(edge => members.has(edge.from) && !covered.has(edge.id))) {
        return invalid(graph, 'Fair Choice assertion cycle omits an enabled model transition');
      }
    }
  } else {
    const state = graph.states.find(candidate => candidate.id === terminalState)!;
    if (!isRecord(witness.terminal) || witness.terminal.stuttering !== true
      || witness.terminal.state !== terminalState || witness.terminal.kind !== state.kind
      || adjacency(graph).get(terminalState)!.length) {
      return invalid(graph, 'Assertion terminal-stuttering marker does not identify an outgoing-free terminal state');
    }
  }
  if (!formulaHolds(formula, propositions, witness.valuations as string[][], order,
    cycle.length ? prefix.length : expected.length - 1)) {
    return invalid(graph, 'Projected assertion lasso does not satisfy the recorded negated formula');
  }
  return { ok: true, value: witness as unknown as AssertionWitness };
}

interface DiagnosticFailure {
  readonly failure: string;
}
