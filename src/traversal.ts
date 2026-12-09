import type { OperationResult } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts, Transition } from './graph-document.js';
import { validateWitness } from './witness.js';

export const TRAVERSAL_SCHEMA = 'ltsa.traversal' as const;
export const TRAVERSAL_VERSION = 1 as const;

export interface TraversalOverlay {
  readonly visitedStates: readonly number[];
  readonly lastTransition: number | null;
}

export interface TraversalSnapshot {
  readonly schema: typeof TRAVERSAL_SCHEMA;
  readonly version: typeof TRAVERSAL_VERSION;
  readonly graph: string;
  readonly initialState: number;
  readonly currentState: number;
  readonly eligibleTransitions: readonly number[];
  readonly history: readonly number[];
  /** Number of history entries currently applied; later entries are forward history. */
  readonly cursor: number;
  readonly overlay: TraversalOverlay;
}

export interface TraversalSession {
  snapshot(): TraversalSnapshot;
  eligibleTransitions(): readonly Transition[];
  step(transitionId: number): OperationResult<TraversalSnapshot>;
  back(): OperationResult<TraversalSnapshot>;
  forward(): OperationResult<TraversalSnapshot>;
  reset(): TraversalSnapshot;
  loadWitness(witness: unknown): OperationResult<TraversalSnapshot>;
}

function failure(graph: Lts, message: string): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{ code: 'invalid-session-step', severity: 'error', message, span: null, graph: graph.id }],
  };
}

class GraphTraversalSession implements TraversalSession {
  private readonly transitions = new Map<number, Transition>();
  private readonly outgoing = new Map<number, Transition[]>();

  constructor(private readonly graph: Lts, private history: number[] = [], private cursor = 0) {
    for (const state of graph.states) this.outgoing.set(state.id, []);
    for (const edge of graph.transitions) {
      this.transitions.set(edge.id, edge);
      this.outgoing.get(edge.from)!.push(edge);
    }
  }

  eligibleTransitions(): readonly Transition[] {
    return [...(this.outgoing.get(this.currentState()) ?? [])];
  }

  snapshot(): TraversalSnapshot {
    const currentState = this.currentState();
    const visitedStates = [this.graph.initial];
    let state = this.graph.initial;
    for (const id of this.history.slice(0, this.cursor)) {
      state = this.transitions.get(id)!.to;
      if (!visitedStates.includes(state)) visitedStates.push(state);
    }
    return {
      schema: TRAVERSAL_SCHEMA,
      version: TRAVERSAL_VERSION,
      graph: this.graph.id,
      initialState: this.graph.initial,
      currentState,
      eligibleTransitions: this.eligibleTransitions().map(edge => edge.id),
      history: [...this.history],
      cursor: this.cursor,
      overlay: {
        visitedStates,
        lastTransition: this.cursor ? this.history[this.cursor - 1] : null,
      },
    };
  }

  step(transitionId: number): OperationResult<TraversalSnapshot> {
    if (!this.eligibleTransitions().some(edge => edge.id === transitionId)) {
      return failure(this.graph, `Transition '${transitionId}' is not enabled in state '${this.currentState()}'`);
    }
    this.history.length = this.cursor;
    this.history.push(transitionId);
    this.cursor++;
    return { ok: true, value: this.snapshot() };
  }

  back(): OperationResult<TraversalSnapshot> {
    if (!this.cursor) return failure(this.graph, 'Traversal is already at its initial position');
    this.cursor--;
    return { ok: true, value: this.snapshot() };
  }

  forward(): OperationResult<TraversalSnapshot> {
    if (this.cursor >= this.history.length) return failure(this.graph, 'Traversal has no forward history');
    this.cursor++;
    return { ok: true, value: this.snapshot() };
  }

  reset(): TraversalSnapshot {
    this.history = [];
    this.cursor = 0;
    return this.snapshot();
  }

  loadWitness(witness: unknown): OperationResult<TraversalSnapshot> {
    const valid = validateWitness(this.graph, witness);
    if (!valid.ok) return valid;
    const history = [...valid.value.prefix, ...valid.value.cycle].map(edge => edge.id);
    this.history = history;
    this.cursor = history.length;
    return { ok: true, value: this.snapshot() };
  }

  private currentState(): number {
    let state = this.graph.initial;
    for (const id of this.history.slice(0, this.cursor)) state = this.transitions.get(id)!.to;
    return state;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidSnapshot(graph: Lts, message: string): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{ code: 'invalid-snapshot', severity: 'error', message, span: null, graph: graph.id }],
  };
}

export function createTraversalSession(document: unknown, snapshot?: unknown): OperationResult<TraversalSession> {
  const valid = validateGraphDocument(document);
  if (!valid.ok) return valid;
  const graph = valid.value;
  if (snapshot === undefined) return { ok: true, value: new GraphTraversalSession(graph) };
  if (!isRecord(snapshot)) return invalidSnapshot(graph, 'Traversal snapshot must be an object');
  if (snapshot.schema !== TRAVERSAL_SCHEMA || snapshot.version !== TRAVERSAL_VERSION) {
    return {
      ok: false,
      diagnostics: [{
        code: 'unsupported-schema', severity: 'error',
        message: `Unsupported traversal schema '${String(snapshot.schema)}' version '${String(snapshot.version)}'`,
        span: null, graph: graph.id,
      }],
    };
  }
  if (snapshot.graph !== graph.id) return invalidSnapshot(graph, 'Traversal snapshot belongs to a different graph');
  if (!Array.isArray(snapshot.history) || !snapshot.history.every(Number.isInteger)
    || !Number.isInteger(snapshot.cursor) || (snapshot.cursor as number) < 0
    || (snapshot.cursor as number) > snapshot.history.length) {
    return invalidSnapshot(graph, 'Traversal history and cursor are malformed');
  }
  const transitions = new Map(graph.transitions.map(edge => [edge.id, edge]));
  let state = graph.initial;
  for (const id of snapshot.history) {
    const edge = transitions.get(id as number);
    if (!edge || edge.from !== state) return invalidSnapshot(graph, 'Traversal history is not a contiguous graph path');
    state = edge.to;
  }
  const restored = new GraphTraversalSession(graph, [...snapshot.history] as number[], snapshot.cursor as number);
  const expected = restored.snapshot();
  const same = (key: keyof TraversalSnapshot) => JSON.stringify(snapshot[key]) === JSON.stringify(expected[key]);
  if (!same('initialState') || !same('currentState') || !same('eligibleTransitions')
    || !same('overlay') || !same('history') || !same('cursor')) {
    return invalidSnapshot(graph, 'Traversal snapshot metadata does not match its history');
  }
  return { ok: true, value: restored };
}
