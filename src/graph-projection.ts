import type { Lts as SemanticGraph, State, Transition as SemanticTransition } from './graph.js';
import type { Lts, Transition } from './graph-document.js';

/** Private dense indexing for algorithms, with lossless projection back to opaque public references. */
export interface GraphProjection {
  readonly dense: SemanticGraph;
  state(id: number): State;
  transition(edge: SemanticTransition): Transition;
  transitions(edges: readonly SemanticTransition[]): Transition[];
}

function relation(from: number, action: string, to: number): string {
  return JSON.stringify([from, action, to]);
}

export function projectGraph(document: Lts): GraphProjection {
  const denseIds = new Map(document.states.map((state, id) => [state.id, id] as const));
  const dense: SemanticGraph = {
    name: document.name,
    initial: denseIds.get(document.initial)!,
    alphabet: document.alphabet,
    states: document.states.map((state, id) => ({ id, kind: state.kind })),
    transitions: document.transitions.map(edge => ({
      from: denseIds.get(edge.from)!, action: edge.action, to: denseIds.get(edge.to)!,
    })),
  };
  const transitions = new Map(document.transitions.map(edge => [relation(edge.from, edge.action, edge.to), edge] as const));
  const state = (id: number): State => document.states[id];
  const transition = (edge: SemanticTransition): Transition => {
    const projected = transitions.get(relation(state(edge.from).id, edge.action, state(edge.to).id));
    if (!projected) throw new Error('Internal transition does not belong to the projected graph');
    return projected;
  };
  return {
    dense,
    state,
    transition,
    transitions: edges => edges.map(transition),
  };
}
