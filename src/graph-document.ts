import type { OperationResult } from './diagnostics.js';
import type { Lts as SemanticGraph, Transition as SemanticTransition } from './graph.js';

export const GRAPH_SCHEMA = 'ltsa.lts' as const;
export const GRAPH_VERSION = 1 as const;

export type GraphProvenance =
  | { readonly kind: 'original'; readonly target: string }
  | { readonly kind: 'minimized' | 'determinized'; readonly source: string };

export interface Transition extends SemanticTransition {
  readonly id: number;
}

export interface Lts extends Omit<SemanticGraph, 'transitions'> {
  readonly schema: typeof GRAPH_SCHEMA;
  readonly version: typeof GRAPH_VERSION;
  readonly id: string;
  readonly provenance: GraphProvenance;
  readonly transitions: readonly Transition[];
}

function transitionKey(edge: SemanticTransition): string {
  return JSON.stringify([edge.from, edge.action, edge.to]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function graphIdentity(graph: Pick<Lts, 'initial' | 'states' | 'transitions' | 'alphabet'>): string {
  const identityPayload = {
    schema: GRAPH_SCHEMA,
    version: GRAPH_VERSION,
    initial: graph.initial,
    states: graph.states.map(({ id, kind }) => ({ id, kind })).sort((left, right) => left.id - right.id),
    transitions: graph.transitions.map(({ id, from, action, to }) => ({ from, action, to, id }))
      .sort((left, right) => left.id - right.id),
    alphabet: [...graph.alphabet].sort(),
  };
  return contentIdentity(JSON.stringify(identityPayload));
}

/** FNV-1a provides a small host-neutral content identity, not a security primitive. */
function contentIdentity(payload: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < payload.length; index++) {
    hash ^= BigInt(payload.charCodeAt(index));
    hash = hash * prime & mask;
  }
  return `g${hash.toString(16).padStart(16, '0')}`;
}

export function validateGraphDocument(document: unknown): OperationResult<Lts> {
  const invalid = (message: string): OperationResult<never> => ({
    ok: false,
    diagnostics: [{ code: 'invalid-graph', severity: 'error', message, span: null }],
  });
  if (!isRecord(document)) return invalid('Graph document must be an object');
  const candidate = document as Partial<Lts>;
  if (candidate.schema !== GRAPH_SCHEMA || candidate.version !== GRAPH_VERSION) {
    return {
      ok: false,
      diagnostics: [{
        code: 'unsupported-schema', severity: 'error',
        message: `Unsupported graph schema '${String(candidate.schema)}' version '${String(candidate.version)}'`,
        span: null,
      }],
    };
  }
  if (typeof candidate.id !== 'string' || !candidate.id) return invalid('Graph id must be a nonempty string');
  if (typeof candidate.name !== 'string') return invalid('Graph name must be a string');
  if (!Number.isInteger(candidate.initial) || (candidate.initial ?? -1) < 0) {
    return invalid('Graph initial state must be a nonnegative integer');
  }
  if (!Array.isArray(candidate.states) || candidate.states.length === 0) return invalid('Graph states must be a nonempty array');
  if (!Array.isArray(candidate.transitions)) return invalid('Graph transitions must be an array');
  if (!Array.isArray(candidate.alphabet)) return invalid('Graph alphabet must be an array');
  if (!isRecord(candidate.provenance)) return invalid('Graph provenance must be an object');
  const provenance = candidate.provenance as GraphProvenance;
  if (provenance.kind === 'original' ? typeof provenance.target !== 'string'
    : provenance.kind === 'minimized' || provenance.kind === 'determinized' ? typeof provenance.source !== 'string'
      : true) {
    return invalid('Graph provenance is malformed');
  }

  const stateIds = new Set<number>();
  for (const state of candidate.states) {
    if (!isRecord(state) || !Number.isInteger(state.id) || (state.id as number) < 0
      || state.kind !== 'normal' && state.kind !== 'end' && state.kind !== 'error') {
      return invalid('Every state must have a nonnegative integer id and a valid kind');
    }
    if (stateIds.has(state.id as number)) return invalid(`Duplicate state id '${state.id}'`);
    stateIds.add(state.id as number);
  }
  if (!stateIds.has(candidate.initial!)) return invalid(`Initial state '${candidate.initial}' does not exist`);

  const transitionIds = new Set<number>();
  const transitionKeys = new Set<string>();
  for (const edge of candidate.transitions) {
    if (!isRecord(edge) || !Number.isInteger(edge.id) || (edge.id as number) < 0
      || !Number.isInteger(edge.from) || !Number.isInteger(edge.to) || typeof edge.action !== 'string' || !edge.action) {
      return invalid('Every transition must have integer ids/endpoints and a nonempty action');
    }
    if (transitionIds.has(edge.id as number)) return invalid(`Duplicate transition id '${edge.id}'`);
    if (!stateIds.has(edge.from as number) || !stateIds.has(edge.to as number)) {
      return invalid(`Transition '${edge.id}' references an unknown state`);
    }
    const key = transitionKey(edge as unknown as SemanticTransition);
    if (transitionKeys.has(key)) return invalid(`Duplicate transition relation '${key}'`);
    transitionIds.add(edge.id as number);
    transitionKeys.add(key);
  }

  const alphabet = new Set<string>();
  for (const action of candidate.alphabet) {
    if (typeof action !== 'string' || !action) return invalid('Every alphabet action must be a nonempty string');
    if (alphabet.has(action)) return invalid(`Duplicate alphabet action '${action}'`);
    alphabet.add(action);
  }
  const graph = candidate as Lts;
  const expectedIdentity = graphIdentity(graph);
  if (graph.id !== expectedIdentity) return invalid(`Graph id '${graph.id}' does not match content identity '${expectedIdentity}'`);
  return { ok: true, value: graph };
}

/** Convert the private compiler graph into its canonical public document. */
export function createGraphDocument(graph: SemanticGraph, provenance: GraphProvenance): Lts {
  const unique = new Map<string, SemanticTransition>();
  for (const edge of graph.transitions) {
    const key = transitionKey(edge);
    if (!unique.has(key)) unique.set(key, edge);
  }
  const identities = new Map([...unique.keys()].sort().map((key, id) => [key, id] as const));
  const transitions = [...unique.values()].map(edge => ({
    from: edge.from, action: edge.action, to: edge.to, id: identities.get(transitionKey(edge))!,
  }));
  const states = graph.states.map(state => ({ id: state.id, kind: state.kind }));
  const alphabet = [...new Set(graph.alphabet)].sort();
  const document = {
    schema: GRAPH_SCHEMA,
    version: GRAPH_VERSION,
    id: '',
    name: graph.name,
    provenance,
    initial: graph.initial,
    alphabet,
    states,
    transitions,
  } satisfies Lts;
  return { ...document, id: graphIdentity(document) };
}
