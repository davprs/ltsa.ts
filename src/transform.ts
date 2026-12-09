import { outgoing, reachable, TAU } from './graph.js';
import type { Lts, State, Transition } from './graph.js';
import { DEFAULT_MAX_STATES, DEFAULT_MAX_TRANSITIONS, WorkBudget } from './resources.js';

/** Partition by mutually matching weak successors after closing over internal actions. */
export function minimize(
  input: Lts, control = new WorkBudget('Minimization'), maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Lts {
  return quotient(reachable(input, control), control, maxStates, maxTransitions);
}

export function minimizeProcess(
  input: Lts, control = new WorkBudget('Minimization'), maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Lts {
  return quotient(input, control, maxStates, maxTransitions);
}

function closures(graph: Lts, edges: readonly Transition[][], control: WorkBudget): number[][] {
  return graph.states.map(({ id }) => {
    control.visit();
    const queue = [id];
    const added = new Set(queue);
    for (const state of queue) {
      for (const edge of edges[state]) {
        control.step();
        if (edge.action !== TAU || added.has(edge.to)) continue;
        added.add(edge.to);
        queue.push(edge.to);
      }
    }
    return queue;
  });
}

function quotient(graph: Lts, control: WorkBudget, maxStates: number, maxTransitions: number): Lts {
  control.checkCancellation();
  const edges = outgoing(graph);
  const hasTau = graph.transitions.some(edge => edge.action === TAU);
  const closure = hasTau ? closures(graph, edges, control) : undefined;
  const endMarker = '\0END';
  const observed = closure ? closure.map((states, from) => {
    const steps: Transition[] = [];
    for (const state of states) {
      steps.push({ from, action: TAU, to: state });
      if (graph.states[state].kind === 'end') steps.push({ from, action: endMarker, to: state });
      for (const edge of edges[state]) {
        control.step();
        if (edge.action === TAU) continue;
        for (const to of closure[edge.to]) steps.push({ from, action: edge.action, to });
      }
    }
    return steps;
  }) : edges;
  let classes: number[] = graph.states.map(({ kind }) => kind === 'error' ? 2 : kind === 'end' ? 1 : 0);
  let count = new Set(classes).size;
  while (true) {
    control.checkCancellation();
    const groups = new Map<string, number>();
    classes = classes.map((previous, state) => {
      control.visit();
      const signatures = new Set<string>();
      for (const edge of observed[state]) {
        control.step();
        signatures.add(JSON.stringify([edge.action, classes[edge.to]]));
      }
      const signature = JSON.stringify([previous, [...signatures].sort()]);
      const found = groups.get(signature);
      if (found !== undefined) return found;
      groups.set(signature, groups.size);
      return groups.size - 1;
    });
    if (count === groups.size) break;
    count = groups.size;
  }
  control.ensureStates(count, maxStates, `Minimization exceeds the ${maxStates}-state limit`);
  const states: State[] = Array.from({ length: count }, (_, id) => ({ id, kind: 'normal' }));
  for (const state of graph.states) {
    if (state.kind !== 'normal') states[classes[state.id]] = { id: classes[state.id], kind: state.kind };
  }
  const transitions: Transition[] = [];
  for (const edge of graph.transitions) {
    control.step();
    const from = classes[edge.from];
    const to = classes[edge.to];
    if (from === to && edge.action === TAU) continue;
    control.ensureTransitions(
      transitions.length + 1, maxTransitions, `Minimization exceeds the ${maxTransitions}-transition limit`,
    );
    transitions.push({ from, action: edge.action, to });
  }
  return reachable({ ...graph, states, transitions, initial: classes[graph.initial] }, control);
}

/** Subset construction over visible actions, with internal actions treated as epsilon. */
export function determinize(
  input: Lts, control = new WorkBudget('Determinization'), maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Lts {
  const graph = reachable(input, control);
  const edges = outgoing(graph);
  if (edges.every(steps => !steps.some(edge => edge.action === TAU) && new Set(steps.map(edge => edge.action)).size === steps.length)) {
    control.ensureStates(graph.states.length, maxStates, `Determinization exceeds the ${maxStates}-state limit`);
    control.ensureTransitions(
      graph.transitions.length, maxTransitions, `Determinization exceeds the ${maxTransitions}-transition limit`,
    );
    return graph;
  }
  const closure = closures(graph, edges, control);
  const subsets: number[][] = [];
  const states: State[] = [];
  const transitions: Transition[] = [];
  const ids = new Map<string, number>();
  function register(subset: Iterable<number>): number {
    const group = [...new Set(Array.from(subset).flatMap(state => closure[state]))].sort((a, b) => a - b);
    const kind = group.some(state => graph.states[state].kind === 'error') ? 'error'
      : group.every(state => graph.states[state].kind === 'end') ? 'end' : 'normal';
    const key = kind === 'error' ? 'error' : group.join(',');
    const present = ids.get(key);
    if (present !== undefined) return present;
    control.ensureStates(states.length + 1, maxStates, `Determinization exceeds the ${maxStates}-state limit`);
    control.visit();
    const id = states.length;
    ids.set(key, id);
    subsets.push(group);
    states.push({ id, kind });
    return id;
  }
  register([graph.initial]);
  for (const [from, group] of subsets.entries()) {
    control.visit();
    if (states[from].kind === 'error') continue;
    const actions = new Map<string, Set<number>>();
    for (const state of group) {
      for (const edge of edges[state]) {
        control.step();
        if (edge.action === TAU) continue;
        const targets = actions.get(edge.action) ?? new Set<number>();
        targets.add(edge.to);
        actions.set(edge.action, targets);
      }
    }
    for (const [action, targets] of actions) {
      control.ensureTransitions(
        transitions.length + 1, maxTransitions, `Determinization exceeds the ${maxTransitions}-transition limit`,
      );
      transitions.push({ from, action, to: register(targets) });
    }
  }
  return quotient({ ...graph, states, transitions }, control, maxStates, maxTransitions);
}
