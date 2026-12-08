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
  const identityPayload = {
    schema: GRAPH_SCHEMA,
    version: GRAPH_VERSION,
    initial: graph.initial,
    states: [...states].sort((left, right) => left.id - right.id),
    transitions: [...transitions].sort((left, right) => left.id - right.id),
    alphabet,
  };
  return {
    schema: GRAPH_SCHEMA,
    version: GRAPH_VERSION,
    id: contentIdentity(JSON.stringify(identityPayload)),
    name: graph.name,
    provenance,
    initial: graph.initial,
    alphabet,
    states,
    transitions,
  };
}
