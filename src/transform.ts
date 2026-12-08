import { outgoing, reachable, TAU } from './graph.js';
import type { Lts, State, Transition } from './graph.js';

export class GraphLimitError extends RangeError {}

/** Minimize a composed LTS using LTSA-style observation equivalence and tau bypasses. */
export function minimize(input: Lts): Lts {
  return minimizeComposition(reachable(input));
}

/** Primitive processes use LTSA's direct state partition rather than composition tau bypasses. */
export function minimizeSequential(input: Lts): Lts {
  return quotient(input);
}

function minimizeComposition(input: Lts): Lts {
  let graph = input;
  while (graph.transitions.some(edge => edge.action === TAU)) {
    const transitions = graph.transitions.filter(edge => edge.action !== TAU || edge.from !== edge.to);
    const edges = outgoing({ ...graph, transitions });
    const bypass = edges.map((steps, state) => state !== graph.initial && graph.states[state].kind === 'normal'
      && steps.some(step => step.action === TAU) && steps.every(step => step.action === TAU || step.action.startsWith('@')));
    const next = reachable({ ...graph, transitions: transitions.flatMap(edge => bypass[edge.to] && !bypass[edge.from]
      ? edges[edge.to].filter(step => step.action === TAU).map(step => ({ ...edge, to: step.to })) : [edge]) });
    const reduced = next.states.length < graph.states.length;
    graph = next;
    if (!reduced) break;
  }
  return quotient(graph);
}

function closures(graph: Lts, edges: readonly Transition[][]): number[][] {
  return graph.states.map(({ id }) => {
    const queue = [id];
    const added = new Set(queue);
    for (const state of queue) {
      for (const edge of edges[state]) {
        if (edge.action !== TAU || added.has(edge.to)) continue;
        added.add(edge.to);
        queue.push(edge.to);
      }
    }
    return queue;
  });
}

function quotient(graph: Lts): Lts {
  const edges = outgoing(graph);
  const hasTau = graph.transitions.some(edge => edge.action === TAU);
  const closure = hasTau ? closures(graph, edges) : undefined;
  const observed = closure ? closure.map((states, from) => {
    const steps: Transition[] = [];
    for (const state of states) {
      steps.push({ from, action: TAU, to: state });
      for (const edge of edges[state]) {
        if (edge.action === TAU) continue;
        for (const to of closure[edge.to]) steps.push({ from, action: edge.action, to });
      }
    }
    return steps;
  }) : edges;
  const accepting = closure
    ? closure.map(group => group.some(state => graph.states[state].kind === 'end'))
    : graph.states.map(state => state.kind === 'end');
  let classes: number[] = graph.states.map(({ id, kind }) => kind === 'error' ? 2 : accepting[id] ? 1 : 0);
  let count = new Set(classes).size;
  while (true) {
    const groups = new Map<string, number>();
    classes = classes.map((previous, state) => {
      const steps = [...new Set(observed[state].map(edge => JSON.stringify([edge.action, classes[edge.to]])))].sort();
      const signature = JSON.stringify([previous, steps]);
      const found = groups.get(signature);
      if (found !== undefined) return found;
      groups.set(signature, groups.size);
      return groups.size - 1;
    });
    if (count === groups.size) break;
    count = groups.size;
  }
  const states: State[] = Array.from({ length: count }, (_, id) => ({ id, kind: 'normal' }));
  for (const state of graph.states) {
    if (state.kind !== 'normal') states[classes[state.id]] = { id: classes[state.id], kind: state.kind };
  }
  const transitions = graph.transitions.flatMap(edge => {
    const from = classes[edge.from];
    const to = classes[edge.to];
    return from === to && edge.action === TAU ? [] : [{ from, action: edge.action, to }];
  });
  return reachable({ ...graph, states, transitions, initial: classes[graph.initial] });
}

/** Subset construction over visible actions, with internal actions treated as epsilon. */
export function determinize(input: Lts): Lts {
  const graph = reachable(input);
  const edges = outgoing(graph);
  if (edges.every(steps => !steps.some(edge => edge.action === TAU) && new Set(steps.map(edge => edge.action)).size === steps.length)) return graph;
  const closure = closures(graph, edges);
  const subsets: number[][] = [];
  const states: State[] = [];
  const transitions: Transition[] = [];
  const ids = new Map<string, number>();
  function register(subset: Iterable<number>): number {
    const group = [...new Set(Array.from(subset).flatMap(state => closure[state]))].sort((a, b) => a - b);
    const kind = group.some(state => graph.states[state].kind === 'error') ? 'error'
      : group.some(state => graph.states[state].kind === 'end') ? 'end' : 'normal';
    const key = kind === 'error' ? 'error' : group.join(',');
    const present = ids.get(key);
    if (present !== undefined) return present;
    if (states.length >= 500_000) throw new GraphLimitError('Determinization exceeds the state limit');
    const id = states.length;
    ids.set(key, id);
    subsets.push(group);
    states.push({ id, kind });
    return id;
  }
  register([graph.initial]);
  for (const [from, group] of subsets.entries()) {
    if (states[from].kind === 'error') continue;
    const actions = new Map<string, Set<number>>();
    for (const state of group) {
      for (const edge of edges[state]) {
        if (edge.action === TAU) continue;
        const targets = actions.get(edge.action) ?? new Set<number>();
        targets.add(edge.to);
        actions.set(edge.action, targets);
      }
    }
    for (const [action, targets] of actions) transitions.push({ from, action, to: register(targets) });
  }
  return quotient({ ...graph, states, transitions });
}
