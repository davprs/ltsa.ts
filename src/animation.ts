import type { OperationResult } from './diagnostics.js';
import { TAU } from './graph.js';
import type { Lts, Transition } from './graph-document.js';
import { compiledModelBinding } from './model.js';
import type { CompiledModel } from './model.js';
import { validateWitness } from './witness.js';

export const ANIMATION_SCHEMA = 'ltsa.animation' as const;
export const ANIMATION_VERSION = 1 as const;

export interface AnimationStep {
  /** Deterministic identity of the action and each participating component transition. */
  readonly id: string;
  readonly action: string;
  readonly transitions: readonly (number | null)[];
  readonly participants: readonly number[];
}

export interface AnimationAlternative extends AnimationStep {
  readonly resultingStates: readonly number[];
}

export interface AnimationOverlay {
  readonly lastAction: string | null;
  readonly participatingComponents: readonly number[];
}

export interface AnimationSnapshot {
  readonly schema: typeof ANIMATION_SCHEMA;
  readonly version: typeof ANIMATION_VERSION;
  readonly target: string;
  readonly components: readonly string[];
  readonly componentStates: readonly number[];
  readonly eligibleAlternatives: readonly AnimationAlternative[];
  readonly history: readonly AnimationStep[];
  readonly cursor: number;
  readonly overlay: AnimationOverlay;
}

export interface AnimationSession {
  snapshot(): AnimationSnapshot;
  eligibleAlternatives(): readonly AnimationAlternative[];
  step(alternativeId: string): OperationResult<AnimationSnapshot>;
  back(): OperationResult<AnimationSnapshot>;
  forward(): OperationResult<AnimationSnapshot>;
  reset(): AnimationSnapshot;
  loadWitness(witness: unknown): OperationResult<AnimationSnapshot>;
}

function failure(model: CompiledModel, message: string): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{ code: 'invalid-session-step', severity: 'error', message, span: null, target: model.target }],
  };
}

function stepOf({ id, action, transitions, participants }: AnimationAlternative): AnimationStep {
  return { id, action, transitions: [...transitions], participants: [...participants] };
}

class ComponentAnimationSession implements AnimationSession {
  private readonly outgoing: readonly Map<number, Transition[]>[];
  private readonly participants = new Map<string, number[]>();

  constructor(private readonly model: CompiledModel, private history: AnimationStep[] = [], private cursor = 0) {
    this.outgoing = model.components.map(graph => {
      const edges = new Map<number, Transition[]>(graph.states.map(state => [state.id, []]));
      for (const edge of graph.transitions) edges.get(edge.from)!.push(edge);
      return edges;
    });
    for (const [index, graph] of model.components.entries()) {
      for (const action of graph.alphabet) {
        const components = this.participants.get(action) ?? [];
        components.push(index);
        this.participants.set(action, components);
      }
    }
  }

  eligibleAlternatives(): readonly AnimationAlternative[] {
    return this.alternatives(this.componentStates());
  }

  snapshot(): AnimationSnapshot {
    const last = this.cursor ? this.history[this.cursor - 1] : undefined;
    return {
      schema: ANIMATION_SCHEMA,
      version: ANIMATION_VERSION,
      target: this.model.target,
      components: this.model.components.map(graph => graph.id),
      componentStates: this.componentStates(),
      eligibleAlternatives: this.eligibleAlternatives(),
      history: this.history.map(step => ({
        ...step, transitions: [...step.transitions], participants: [...step.participants],
      })),
      cursor: this.cursor,
      overlay: { lastAction: last?.action ?? null, participatingComponents: [...(last?.participants ?? [])] },
    };
  }

  step(alternativeId: string): OperationResult<AnimationSnapshot> {
    const alternative = this.eligibleAlternatives().find(candidate => candidate.id === alternativeId);
    if (!alternative) return failure(this.model, `Animation alternative '${alternativeId}' is not enabled`);
    this.history.length = this.cursor;
    this.history.push(stepOf(alternative));
    this.cursor++;
    return { ok: true, value: this.snapshot() };
  }

  back(): OperationResult<AnimationSnapshot> {
    if (!this.cursor) return failure(this.model, 'Animation is already at its initial position');
    this.cursor--;
    return { ok: true, value: this.snapshot() };
  }

  forward(): OperationResult<AnimationSnapshot> {
    if (this.cursor >= this.history.length) return failure(this.model, 'Animation has no forward history');
    this.cursor++;
    return { ok: true, value: this.snapshot() };
  }

  reset(): AnimationSnapshot {
    this.history = [];
    this.cursor = 0;
    return this.snapshot();
  }

  loadWitness(witness: unknown): OperationResult<AnimationSnapshot> {
    const original = compiledModelBinding(this.model)?.original;
    if (!original) {
      return {
        ok: false,
        diagnostics: [{
          code: 'graph-unavailable', severity: 'error', span: null, target: this.model.target,
          message: 'Animation witness loading requires the model\'s completed original graph; component animation remains available for manual stepping',
        }],
      };
    }
    const valid = validateWitness(original, witness);
    if (!valid.ok) return valid;
    const actions = [...valid.value.prefix, ...valid.value.cycle].map(edge => edge.action);
    let paths: { states: readonly number[]; history: AnimationStep[] }[] = [{
      states: this.model.components.map(graph => graph.initial), history: [],
    }];
    for (const action of actions) {
      // Two histories per component-state tuple are sufficient to preserve ambiguity without exponential path growth.
      const next = new Map<string, { states: readonly number[]; histories: AnimationStep[][] }>();
      for (const path of paths) {
        for (const alternative of this.alternatives(path.states).filter(candidate => candidate.action === action)) {
          const key = alternative.resultingStates.join(',');
          const bucket = next.get(key) ?? { states: alternative.resultingStates, histories: [] };
          if (bucket.histories.length < 2) bucket.histories.push([...path.history, stepOf(alternative)]);
          next.set(key, bucket);
        }
      }
      paths = [...next.values()].flatMap(bucket => bucket.histories.map(history => ({ states: bucket.states, history })));
      if (!paths.length) {
        return {
          ok: false,
          diagnostics: [{
            code: 'invalid-session-step', severity: 'error', span: null, graph: original.id, target: this.model.target,
            message: 'Witness actions cannot be replayed by the synchronized components',
          }],
        };
      }
    }
    if (paths.length !== 1) {
      return {
        ok: false,
        diagnostics: [{
          code: 'ambiguous-witness', severity: 'error', span: null, graph: original.id, target: this.model.target,
          message: 'Witness has multiple synchronized component replays; use graph traversal to preserve its exact transitions',
        }],
      };
    }
    this.history = paths[0].history;
    this.cursor = this.history.length;
    return { ok: true, value: this.snapshot() };
  }

  restoreHistory(history: readonly AnimationStep[], cursor: number): boolean {
    let states = this.model.components.map(graph => graph.initial);
    const validated: AnimationStep[] = [];
    for (const step of history) {
      const alternative = this.alternatives(states).find(candidate => candidate.id === step.id);
      if (!alternative || step.action !== alternative.action
        || JSON.stringify(step.transitions) !== JSON.stringify(alternative.transitions)
        || JSON.stringify(step.participants) !== JSON.stringify(alternative.participants)) return false;
      validated.push(stepOf(alternative));
      states = [...alternative.resultingStates];
    }
    this.history = validated;
    this.cursor = cursor;
    return true;
  }

  private componentStates(): readonly number[] {
    let states = this.model.components.map(graph => graph.initial);
    for (const step of this.history.slice(0, this.cursor)) {
      const alternative = this.alternatives(states).find(candidate => candidate.id === step.id)!;
      states = [...alternative.resultingStates];
    }
    return states;
  }

  private alternatives(states: readonly number[]): readonly AnimationAlternative[] {
    const components = this.model.components;
    if (states.some((state, index) => components[index].states.find(candidate => candidate.id === state)?.kind === 'error')) return [];
    const active = components.map((graph, index) => this.outgoing[index].get(states[index]) ?? []);
    const candidates = new Set(active.flatMap(edges => edges.map(edge => edge.action)));
    const result: AnimationAlternative[] = [];
    const add = (action: string, selected: readonly (Transition | null)[]) => {
      const transitions = selected.map(edge => edge?.id ?? null);
      const next = states.map((state, index) => selected[index]?.to ?? state);
      const participants = selected.flatMap((edge, index) => edge ? [index] : []);
      result.push({
        id: JSON.stringify([action, transitions]), action, transitions, participants, resultingStates: next,
      });
    };
    for (const action of [...candidates].sort()) {
      if (action === TAU) {
        for (const [index, edges] of active.entries()) {
          for (const edge of edges.filter(candidate => candidate.action === TAU)) {
            add(action, components.map((_, component) => component === index ? edge : null));
          }
        }
        continue;
      }
      const members = this.participants.get(action) ?? [];
      if (!members.length || members.some(index => !active[index].some(edge => edge.action === action))) continue;
      let combinations: (Transition | null)[][] = [components.map(() => null)];
      for (const index of members) {
        combinations = combinations.flatMap(selected => active[index].filter(edge => edge.action === action)
          .map(edge => selected.map((value, component) => component === index ? edge : value)));
      }
      for (const selected of combinations) add(action, selected);
    }
    return result.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidSnapshot(model: CompiledModel, message: string): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{ code: 'invalid-snapshot', severity: 'error', message, span: null, target: model.target }],
  };
}

export function createAnimationSession(model: CompiledModel, snapshot?: unknown): OperationResult<AnimationSession> {
  if (!compiledModelBinding(model)) {
    return {
      ok: false,
      diagnostics: [{ code: 'invalid-model', severity: 'error', message: 'Animation requires a CompiledModel returned by compile', span: null }],
    };
  }
  if (snapshot === undefined) return { ok: true, value: new ComponentAnimationSession(model) };
  if (!isRecord(snapshot)) return invalidSnapshot(model, 'Animation snapshot must be an object');
  if (snapshot.schema !== ANIMATION_SCHEMA || snapshot.version !== ANIMATION_VERSION) {
    return {
      ok: false,
      diagnostics: [{
        code: 'unsupported-schema', severity: 'error',
        message: `Unsupported animation schema '${String(snapshot.schema)}' version '${String(snapshot.version)}'`,
        span: null, target: model.target,
      }],
    };
  }
  const componentIds = model.components.map(graph => graph.id);
  if (snapshot.target !== model.target || JSON.stringify(snapshot.components) !== JSON.stringify(componentIds)) {
    return invalidSnapshot(model, 'Animation snapshot belongs to a different model');
  }
  if (!Array.isArray(snapshot.history) || !Number.isInteger(snapshot.cursor)
    || (snapshot.cursor as number) < 0 || (snapshot.cursor as number) > snapshot.history.length) {
    return invalidSnapshot(model, 'Animation history and cursor are malformed');
  }
  const history: AnimationStep[] = [];
  for (const candidate of snapshot.history) {
    if (!isRecord(candidate) || typeof candidate.id !== 'string' || typeof candidate.action !== 'string'
      || !Array.isArray(candidate.transitions) || candidate.transitions.length !== model.components.length
      || !candidate.transitions.every(id => id === null || Number.isInteger(id))
      || !Array.isArray(candidate.participants) || !candidate.participants.every(Number.isInteger)) {
      return invalidSnapshot(model, 'Animation history contains a malformed step');
    }
    history.push(candidate as unknown as AnimationStep);
  }
  const restored = new ComponentAnimationSession(model);
  if (!restored.restoreHistory(history, snapshot.cursor as number)) {
    return invalidSnapshot(model, 'Animation history is not a contiguous synchronized execution');
  }
  const expected = restored.snapshot();
  const same = (key: keyof AnimationSnapshot) => JSON.stringify(snapshot[key]) === JSON.stringify(expected[key]);
  if (!same('componentStates') || !same('eligibleAlternatives') || !same('overlay')
    || !same('history') || !same('cursor')) {
    return invalidSnapshot(model, 'Animation snapshot metadata does not match its history');
  }
  return { ok: true, value: restored };
}
