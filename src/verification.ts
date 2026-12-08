import { findActionAvoidance, findInternalActionCycle, checkProgress as findProgressViolations } from './checks.js';
import type { CycleWitness } from './checks.js';
import type { Diagnostic } from './diagnostics.js';
import { TAU } from './graph.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts, Transition } from './graph-document.js';
import { findAssertionCounterexample } from './ltl.js';
import { compiledModelBinding } from './model.js';
import type { CompiledModel } from './model.js';
import { WITNESS_SCHEMA, WITNESS_VERSION } from './witness.js';
import type {
  ActionAvoidanceWitness, AssertionFormula, AssertionProposition, AssertionWitness,
  InternalActionCycleWitness, ProgressWitness, SafetyWitness,
} from './witness.js';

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

export interface ProgressCheckOptions {
  readonly graph?: Lts;
}

export type ProgressObligationResult =
  | { readonly property: string; readonly kind: 'satisfied' }
  | { readonly property: string; readonly kind: 'violation'; readonly witnesses: readonly ProgressWitness[] };

export type ProgressResult = CheckResultBase & {
  readonly obligations: readonly ProgressObligationResult[];
} & (
  | { readonly kind: 'satisfied' | 'violation' }
  | { readonly kind: 'inconclusive'; readonly diagnostics: readonly Diagnostic[] }
);

export function checkProgress(model: CompiledModel, options: ProgressCheckOptions = {}): ProgressResult {
  const statistics = { visitedStates: 0, searchSteps: 0 };
  const binding = compiledModelBinding(model);
  if (!binding) {
    return {
      kind: 'inconclusive', graph: null, statistics, obligations: [],
      diagnostics: [{ code: 'invalid-model', severity: 'error', message: 'Progress requires a CompiledModel returned by compile', span: null }],
    };
  }
  if (!options.graph && !binding.original) {
    return {
      kind: 'inconclusive', graph: null, statistics, obligations: [],
      diagnostics: [{
        code: 'graph-unavailable', severity: 'error',
        message: `The original graph for '${model.target}' is unavailable; supply a graph explicitly`,
        span: null, target: model.target,
      }],
    };
  }
  const valid = validateGraphDocument(options.graph ?? binding.original);
  if (!valid.ok) return { kind: 'inconclusive', graph: null, statistics, obligations: [], diagnostics: valid.diagnostics };
  const graph = valid.value;
  const properties = model.progress.length ? model.progress
    : [{ name: 'DEFAULT', actions: graph.alphabet, condition: undefined }];
  const violations = findProgressViolations(graph, properties);
  const transitions = new Map(graph.transitions.map(edge => [`${edge.from}\0${edge.action}\0${edge.to}`, edge]));
  const project = (edges: readonly { from: number; action: string; to: number }[]) =>
    edges.map(edge => transitions.get(`${edge.from}\0${edge.action}\0${edge.to}`)!);
  const obligations: ProgressObligationResult[] = properties.map(property => {
    const witnesses: ProgressWitness[] = violations.filter(violation => violation.property === property.name)
      .map(violation => ({
        schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'progress', graph: graph.id,
        property: property.name, assumptions: { fairChoice: true },
        obligation: {
          actions: [...property.actions], ...(property.condition ? { condition: [...property.condition] } : {}),
        },
        terminal: {
          states: [...violation.states], actions: [...violation.actions],
          ...(violation.terminalState ? { state: { ...violation.terminalState } } : {}),
        },
        prefix: project(violation.prefix), cycle: project(violation.cycle),
      }));
    return witnesses.length ? { property: property.name, kind: 'violation', witnesses }
      : { property: property.name, kind: 'satisfied' };
  });
  statistics.visitedStates = graph.states.length;
  statistics.searchSteps = graph.transitions.length;
  return {
    kind: obligations.some(obligation => obligation.kind === 'violation') ? 'violation' : 'satisfied',
    graph: graph.id, statistics, obligations,
  };
}

export interface AssertionCheckOptions {
  readonly graph?: Lts;
  readonly fairChoice?: boolean;
}

interface AssertionResultBase extends CheckResultBase {
  readonly assertion: string;
  readonly assumptions: { readonly fairChoice: boolean };
  readonly formula: AssertionFormula | null;
  readonly propositions: readonly AssertionProposition[];
}

export type AssertionResult = AssertionResultBase & (
  | { readonly kind: 'satisfied' }
  | { readonly kind: 'violation'; readonly witness: AssertionWitness }
  | { readonly kind: 'inconclusive'; readonly diagnostics: readonly Diagnostic[] }
);

export function checkAssertion(model: CompiledModel, assertionName: string, options: AssertionCheckOptions = {}): AssertionResult {
  const fairChoice = options.fairChoice ?? true;
  const empty = {
    assertion: assertionName, assumptions: { fairChoice }, formula: null, propositions: [],
    statistics: { visitedStates: 0, searchSteps: 0 },
  } as const;
  const fail = (graph: string | null, code: string, message: string): AssertionResult => ({
    kind: 'inconclusive', ...empty, graph,
    diagnostics: [{ code, severity: 'error', message, span: null, ...(graph ? { graph } : {}), operation: 'checkAssertion' }],
  });
  const binding = compiledModelBinding(model);
  if (!binding) return fail(null, 'invalid-model', 'Assertion checking requires a CompiledModel returned by compile');
  const assertion = binding.assertions[assertionName];
  if (!assertion) return fail(binding.original?.id ?? null, 'unknown-assertion', `Unknown assertion '${assertionName}'`);
  const propositions: AssertionProposition[] = assertion.propositions.map(proposition => ({
    name: proposition.name, kind: proposition.kind, initially: proposition.initially,
    starts: [...proposition.starts].sort(), ends: [...proposition.ends].sort(),
  }));
  const formula: AssertionFormula = {
    root: assertion.negatedFormula,
    nodes: assertion.nodes.map(node => ({ ...node })),
  };
  const base = { assertion: assertionName, assumptions: { fairChoice }, formula, propositions };
  if (typeof fairChoice !== 'boolean') {
    return {
      kind: 'inconclusive', ...base, graph: binding.original?.id ?? null,
      statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{
        code: 'invalid-options', severity: 'error', message: 'Assertion fairChoice must be a boolean',
        span: null, operation: 'checkAssertion',
      }],
    };
  }
  if (!options.graph && !binding.original) {
    return {
      kind: 'inconclusive', ...base, graph: null, statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{
        code: 'graph-unavailable', severity: 'error',
        message: `The original graph for '${model.target}' is unavailable; supply a graph explicitly`,
        span: null, target: model.target, operation: 'checkAssertion',
      }],
    };
  }
  const valid = validateGraphDocument(options.graph ?? binding.original);
  if (!valid.ok) {
    return {
      kind: 'inconclusive', ...base, graph: null, statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: valid.diagnostics,
    };
  }
  const graph = valid.value;
  const result = findAssertionCounterexample(graph, assertion, { fairChoice });
  if (result.kind === 'inconclusive') {
    return {
      kind: 'inconclusive', ...base, graph: graph.id, statistics: result.statistics,
      diagnostics: [{
        code: 'state-limit', severity: 'error', message: `Assertion '${assertionName}' exceeded the tableau state budget`,
        span: null, graph: graph.id, operation: 'checkAssertion',
      }],
    };
  }
  if (result.kind === 'satisfied') return { kind: 'satisfied', ...base, graph: graph.id, statistics: result.statistics };
  const { prefix, cycle } = projectWalk(graph, result);
  const names = (valuation: bigint) => propositions.flatMap((proposition, index) =>
    valuation & (1n << BigInt(index)) ? [proposition.name] : []);
  const terminalState = prefix.at(-1)?.to ?? graph.initial;
  const terminal = result.stuttering ? {
    state: terminalState, kind: graph.states.find(state => state.id === terminalState)!.kind, stuttering: true as const,
  } : undefined;
  const witness: AssertionWitness = {
    schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'assertion', graph: graph.id,
    assertion: assertionName, assumptions: { fairChoice }, formula, propositions,
    prefix, cycle, valuations: result.valuations.map(names), ...(terminal ? { terminal } : {}),
  };
  return { kind: 'violation', ...base, graph: graph.id, statistics: result.statistics, witness };
}

interface DerivedResultBase extends CheckResultBase {
  readonly assumptions: { readonly fairChoice: null };
}

export type InternalActionCycleResult = DerivedResultBase & (
  | { readonly kind: 'satisfied'; readonly inspection: 'internal-action-cycle' }
  | { readonly kind: 'violation'; readonly inspection: 'internal-action-cycle'; readonly witness: InternalActionCycleWitness }
  | { readonly kind: 'inconclusive'; readonly inspection: 'internal-action-cycle'; readonly diagnostics: readonly Diagnostic[] }
);

export type ActionAvoidanceResult = DerivedResultBase & { readonly avoidedActions: readonly string[] } & (
  | { readonly kind: 'satisfied'; readonly inspection: 'action-avoidance' }
  | { readonly kind: 'violation'; readonly inspection: 'action-avoidance'; readonly witness: ActionAvoidanceWitness }
  | { readonly kind: 'inconclusive'; readonly inspection: 'action-avoidance'; readonly diagnostics: readonly Diagnostic[] }
);

function projectWalk(graph: Lts, walk: CycleWitness): { prefix: Transition[]; cycle: Transition[] } {
  const transitions = new Map(graph.transitions.map(edge => [`${edge.from}\0${edge.action}\0${edge.to}`, edge]));
  const project = (edges: readonly { from: number; action: string; to: number }[]) =>
    edges.map(edge => transitions.get(`${edge.from}\0${edge.action}\0${edge.to}`)!);
  return { prefix: project(walk.prefix), cycle: project(walk.cycle) };
}

function derivedStatistics(graph: Lts): CheckStatistics {
  return { visitedStates: graph.states.length, searchSteps: graph.transitions.length };
}

export function inspectInternalActionCycle(document: unknown): InternalActionCycleResult {
  const valid = validateGraphDocument(document);
  if (!valid.ok) {
    return {
      kind: 'inconclusive', inspection: 'internal-action-cycle', graph: null,
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 }, diagnostics: valid.diagnostics,
    };
  }
  const graph = valid.value;
  const walk = findInternalActionCycle(graph);
  const base = {
    inspection: 'internal-action-cycle' as const, graph: graph.id,
    assumptions: { fairChoice: null }, statistics: derivedStatistics(graph),
  };
  if (!walk) return { kind: 'satisfied', ...base };
  const { prefix, cycle } = projectWalk(graph, walk);
  const states = new Set(cycle.flatMap(edge => [edge.from, edge.to]));
  const visibleExits = graph.transitions.filter(edge => states.has(edge.from) && edge.action !== TAU);
  const witness: InternalActionCycleWitness = {
    schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'internal-action-cycle', graph: graph.id,
    assumptions: { fairChoice: null }, prefix, cycle, visibleExits,
  };
  return { kind: 'violation', ...base, witness };
}

export function inspectActionAvoidance(document: unknown, actions: readonly string[]): ActionAvoidanceResult {
  const valid = validateGraphDocument(document);
  if (!valid.ok) {
    return {
      kind: 'inconclusive', inspection: 'action-avoidance', graph: null, avoidedActions: [],
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 }, diagnostics: valid.diagnostics,
    };
  }
  const graph = valid.value;
  if (!Array.isArray(actions) || actions.some(action => typeof action !== 'string' || !action)) {
    return {
      kind: 'inconclusive', inspection: 'action-avoidance', graph: graph.id, avoidedActions: [],
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{
        code: 'invalid-options', severity: 'error', message: 'Avoided actions must be nonempty action-name strings',
        span: null, graph: graph.id,
      }],
    };
  }
  const avoidedActions = [...new Set(actions)].sort();
  const walk = findActionAvoidance(graph, avoidedActions);
  const base = {
    inspection: 'action-avoidance' as const, graph: graph.id, avoidedActions,
    assumptions: { fairChoice: null }, statistics: derivedStatistics(graph),
  };
  if (!walk) return { kind: 'satisfied', ...base };
  const witness: ActionAvoidanceWitness = {
    schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'action-avoidance', graph: graph.id,
    assumptions: { fairChoice: null }, avoidedActions, ...projectWalk(graph, walk),
  };
  return { kind: 'violation', ...base, witness };
}
