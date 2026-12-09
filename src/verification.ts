import { findActionAvoidance, findInternalActionCycle, checkProgress as findProgressViolations } from './checks.js';
import type { CycleWitness } from './checks.js';
import type { Diagnostic } from './diagnostics.js';
import { TAU } from './graph.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts, Transition } from './graph-document.js';
import { projectGraph } from './graph-projection.js';
import type { GraphProjection } from './graph-projection.js';
import { findAssertionCounterexample } from './ltl.js';
import { compiledModelBinding } from './model.js';
import type { CompiledModel } from './model.js';
import { WITNESS_SCHEMA, WITNESS_VERSION } from './witness.js';
import type {
  ActionAvoidanceWitness, AssertionFormula, AssertionProposition, AssertionWitness,
  InternalActionCycleWitness, ProgressWitness, SafetyWitness,
} from './witness.js';
import {
  DEFAULT_MAX_STATES, DEFAULT_MAX_STEPS, DEFAULT_MAX_TRANSITIONS, ResourceFailure, WorkBudget, validCancellation, validLimit,
} from './resources.js';

export interface CheckOptions {
  /** Maximum number of graph transitions inspected. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

export interface CheckStatistics {
  readonly visitedStates: number;
  readonly searchSteps: number;
}

function optionsError(options: CheckOptions, maxStates?: unknown, maxTransitions?: unknown): string | undefined {
  if (!validLimit(options.maxSteps)) return 'Check maxSteps must be a nonnegative safe integer';
  if (maxStates !== undefined && !validLimit(maxStates)) return 'Check maxStates must be a nonnegative safe integer';
  if (maxTransitions !== undefined && !validLimit(maxTransitions)) return 'Check maxTransitions must be a nonnegative safe integer';
  if (!validCancellation(options.shouldCancel)) return 'Check shouldCancel must be a function';
}

function resourceDiagnostic(error: ResourceFailure, operation: string, graph: string): Diagnostic {
  return { code: error.code, severity: 'error', message: error.message, span: error.span, operation, graph };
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
    diagnostics: [{ code, severity: 'error', message, span: null, operation: 'checkSafety', ...(graph ? { graph } : {}) }],
  };
}

export function checkSafety(document: unknown, options: CheckOptions = {}): SafetyResult {
  const statistics = { visitedStates: 0, searchSteps: 0 };
  const valid = validateGraphDocument(document);
  if (!valid.ok) return { kind: 'inconclusive', graph: null, statistics, diagnostics: valid.diagnostics };
  const graph: Lts = valid.value;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const invalid = optionsError(options);
  if (invalid) return inconclusive(graph.id, 'invalid-options', invalid, statistics);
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
      if (options.shouldCancel?.()) return inconclusive(graph.id, 'cancelled', 'Safety check was cancelled', statistics);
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

export interface ProgressCheckOptions extends CheckOptions {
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
  const invalid = optionsError(options);
  if (invalid) {
    return {
      kind: 'inconclusive', graph: graph.id, statistics, obligations: [],
      diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, graph: graph.id, operation: 'checkProgress' }],
    };
  }
  const control = new WorkBudget('Progress check', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  const projection = projectGraph(graph);
  let violations: ReturnType<typeof findProgressViolations>;
  try {
    violations = findProgressViolations(projection.dense, properties, control);
  } catch (error) {
    if (!(error instanceof ResourceFailure)) throw error;
    return {
      kind: 'inconclusive', graph: graph.id, statistics: control.statistics, obligations: [],
      diagnostics: [resourceDiagnostic(error, 'checkProgress', graph.id)],
    };
  }
  const obligations: ProgressObligationResult[] = properties.map(property => {
    const witnesses: ProgressWitness[] = violations.filter(violation => violation.property === property.name)
      .map(violation => ({
        schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'progress', graph: graph.id,
        property: property.name, assumptions: { fairChoice: true },
        obligation: {
          actions: [...property.actions], ...(property.condition ? { condition: [...property.condition] } : {}),
        },
        terminal: {
          states: violation.states.map(state => projection.state(state).id).sort((left, right) => left - right),
          actions: [...violation.actions],
          ...(violation.terminalState ? { state: { ...projection.state(violation.terminalState.id) } } : {}),
        },
        prefix: projection.transitions(violation.prefix), cycle: projection.transitions(violation.cycle),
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

export interface AssertionCheckOptions extends CheckOptions {
  readonly graph?: Lts;
  readonly fairChoice?: boolean;
  /** Maximum number of product-tableau states. */
  readonly maxStates?: number;
  /** Maximum number of generated product-tableau transitions. */
  readonly maxTransitions?: number;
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
  const invalid = typeof fairChoice !== 'boolean' ? 'Assertion fairChoice must be a boolean'
    : optionsError(options, options.maxStates, options.maxTransitions);
  if (invalid) {
    return {
      kind: 'inconclusive', ...base, graph: binding.original?.id ?? null,
      statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{
        code: 'invalid-options', severity: 'error', message: invalid,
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
  const projection = projectGraph(graph);
  const control = new WorkBudget(`Assertion '${assertionName}'`, options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  let result: ReturnType<typeof findAssertionCounterexample>;
  try {
    result = findAssertionCounterexample(projection.dense, assertion, {
      fairChoice, maxStates: options.maxStates ?? DEFAULT_MAX_STATES,
      maxTransitions: options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS, control,
    });
  } catch (error) {
    if (!(error instanceof ResourceFailure)) throw error;
    return {
      kind: 'inconclusive', ...base, graph: graph.id, statistics: control.statistics,
      diagnostics: [resourceDiagnostic(error, 'checkAssertion', graph.id)],
    };
  }
  if (result.kind === 'inconclusive') {
    const transitionLimit = result.reason === 'transition-limit';
    const maximum = transitionLimit ? options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS : options.maxStates ?? DEFAULT_MAX_STATES;
    return {
      kind: 'inconclusive', ...base, graph: graph.id, statistics: result.statistics,
      diagnostics: [{
        code: transitionLimit ? 'transition-limit' : 'state-limit', severity: 'error',
        message: `Assertion '${assertionName}' exceeded the ${maximum}-${transitionLimit ? 'transition' : 'state'} tableau budget`,
        span: null, graph: graph.id, operation: 'checkAssertion',
      }],
    };
  }
  if (result.kind === 'satisfied') return { kind: 'satisfied', ...base, graph: graph.id, statistics: result.statistics };
  const { prefix, cycle } = projectWalk(projection, result);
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

function projectWalk(projection: GraphProjection, walk: CycleWitness): { prefix: Transition[]; cycle: Transition[] } {
  return { prefix: projection.transitions(walk.prefix), cycle: projection.transitions(walk.cycle) };
}

export function inspectInternalActionCycle(document: unknown, options: CheckOptions = {}): InternalActionCycleResult {
  const valid = validateGraphDocument(document);
  if (!valid.ok) {
    return {
      kind: 'inconclusive', inspection: 'internal-action-cycle', graph: null,
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 }, diagnostics: valid.diagnostics,
    };
  }
  const graph = valid.value;
  const invalid = optionsError(options);
  if (invalid) {
    return {
      kind: 'inconclusive', inspection: 'internal-action-cycle', graph: graph.id,
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, graph: graph.id, operation: 'inspectInternalActionCycle' }],
    };
  }
  const control = new WorkBudget('Internal-action cycle inspection', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  const projection = projectGraph(graph);
  let walk: CycleWitness | undefined;
  try {
    walk = findInternalActionCycle(projection.dense, control);
  } catch (error) {
    if (!(error instanceof ResourceFailure)) throw error;
    return {
      kind: 'inconclusive', inspection: 'internal-action-cycle', graph: graph.id,
      assumptions: { fairChoice: null }, statistics: control.statistics,
      diagnostics: [resourceDiagnostic(error, 'inspectInternalActionCycle', graph.id)],
    };
  }
  const base = {
    inspection: 'internal-action-cycle' as const, graph: graph.id,
    assumptions: { fairChoice: null }, statistics: control.statistics,
  };
  if (!walk) return { kind: 'satisfied', ...base };
  const { prefix, cycle } = projectWalk(projection, walk);
  const states = new Set(cycle.flatMap(edge => [edge.from, edge.to]));
  const visibleExits = graph.transitions.filter(edge => states.has(edge.from) && edge.action !== TAU);
  const witness: InternalActionCycleWitness = {
    schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'internal-action-cycle', graph: graph.id,
    assumptions: { fairChoice: null }, prefix, cycle, visibleExits,
  };
  return { kind: 'violation', ...base, witness };
}

export function inspectActionAvoidance(document: unknown, actions: readonly string[], options: CheckOptions = {}): ActionAvoidanceResult {
  const valid = validateGraphDocument(document);
  if (!valid.ok) {
    return {
      kind: 'inconclusive', inspection: 'action-avoidance', graph: null, avoidedActions: [],
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 }, diagnostics: valid.diagnostics,
    };
  }
  const graph = valid.value;
  const invalid = !Array.isArray(actions) || actions.some(action => typeof action !== 'string' || !action)
    ? 'Avoided actions must be nonempty action-name strings' : optionsError(options);
  if (invalid) {
    return {
      kind: 'inconclusive', inspection: 'action-avoidance', graph: graph.id, avoidedActions: [],
      assumptions: { fairChoice: null }, statistics: { visitedStates: 0, searchSteps: 0 },
      diagnostics: [{
        code: 'invalid-options', severity: 'error', message: invalid,
        span: null, graph: graph.id, operation: 'inspectActionAvoidance',
      }],
    };
  }
  const avoidedActions = [...new Set(actions)].sort();
  const control = new WorkBudget('Action-avoidance inspection', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  const projection = projectGraph(graph);
  let walk: CycleWitness | undefined;
  try {
    walk = findActionAvoidance(projection.dense, avoidedActions, control);
  } catch (error) {
    if (!(error instanceof ResourceFailure)) throw error;
    return {
      kind: 'inconclusive', inspection: 'action-avoidance', graph: graph.id, avoidedActions,
      assumptions: { fairChoice: null }, statistics: control.statistics,
      diagnostics: [resourceDiagnostic(error, 'inspectActionAvoidance', graph.id)],
    };
  }
  const base = {
    inspection: 'action-avoidance' as const, graph: graph.id, avoidedActions,
    assumptions: { fairChoice: null }, statistics: control.statistics,
  };
  if (!walk) return { kind: 'satisfied', ...base };
  const witness: ActionAvoidanceWitness = {
    schema: WITNESS_SCHEMA, version: WITNESS_VERSION, kind: 'action-avoidance', graph: graph.id,
    assumptions: { fairChoice: null }, avoidedActions, ...projectWalk(projection, walk),
  };
  return { kind: 'violation', ...base, witness };
}
