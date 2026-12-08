import { outgoing, TAU } from './graph.js';
import type { Lts, State, Transition } from './graph.js';
import type { WorkBudget } from './resources.js';

export function search<Edge extends Transition>(initial: number, edges: readonly Edge[][],
  match: (state: number) => boolean, control?: WorkBudget) {
  const pending = [initial];
  const previous = new Map<number, Edge | undefined>([[initial, undefined]]);
  for (const state of pending) {
    control?.visit();
    if (match(state)) {
      const trace: Edge[] = [];
      for (let step = previous.get(state); step; step = previous.get(step.from)) trace.push(step);
      return { state, trace: trace.reverse() };
    }
    for (const edge of edges[state]) {
      control?.step();
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      pending.push(edge.to);
    }
  }
}

export interface ProgressProperty {
  readonly name: string;
  readonly actions: readonly string[];
  readonly condition?: readonly string[];
}

export interface CycleWitness {
  readonly prefix: readonly Transition[];
  readonly cycle: readonly Transition[];
}

export type ProgressViolation = CycleWitness & {
  readonly property: string;
  readonly states: readonly number[];
  readonly actions: readonly string[];
  readonly terminalState?: State;
};

/** Iterative Kosaraju: graph checks do not use the JS call stack for model depth. */
export function components(edges: readonly Transition[][], control?: WorkBudget): number[][] {
  const incoming = edges.map((): number[] => []);
  for (const list of edges) for (const edge of list) {
    control?.step();
    incoming[edge.to].push(edge.from);
  }
  const seen = new Uint8Array(edges.length);
  const ordered: number[] = [];
  for (let start = 0; start < edges.length; start++) {
    if (seen[start]) continue;
    control?.visit();
    const stack = [{ state: start, next: 0 }];
    seen[start] = 1;
    while (stack.length) {
      const item = stack[stack.length - 1];
      const edge = edges[item.state][item.next++];
      if (!edge) {
        ordered.push(stack.pop()!.state);
      } else {
        control?.step();
        if (!seen[edge.to]) {
          seen[edge.to] = 1;
          stack.push({ state: edge.to, next: 0 });
        }
      }
    }
  }
  const result: number[][] = [];
  for (let index = ordered.length - 1; index >= 0; index--) {
    const state = ordered[index];
    if (!seen[state]) continue;
    control?.visit();
    const part = [state];
    seen[state] = 0;
    for (const next of part) {
      for (const predecessor of incoming[next]) {
        control?.step();
        if (!seen[predecessor]) continue;
        seen[predecessor] = 0;
        part.push(predecessor);
      }
    }
    result.push(part);
  }
  return result;
}

function witness(initial: number, graph: readonly Transition[][], cycleGraph: readonly Transition[][],
  component: ReadonlySet<number>, edge: Transition, control?: WorkBudget): CycleWitness | undefined {
  const prefix = search(initial, graph, state => state === edge.from, control);
  if (!prefix) return;
  const within = cycleGraph.map((list, state) => component.has(state) ? list.filter(step => component.has(step.to)) : []);
  const back = search(edge.to, within, state => state === edge.from, control);
  if (back) return { prefix: prefix.trace, cycle: [edge, ...back.trace] };
}

function terminalWitness(initial: number, graph: readonly Transition[][],
  component: ReadonlySet<number>, states: readonly number[], control?: WorkBudget): CycleWitness | undefined {
  const prefix = search(initial, graph, state => component.has(state), control);
  if (!prefix) return;
  const within = graph.map((list, state) => component.has(state) ? list.filter(step => component.has(step.to)) : []);
  const start = prefix.state;
  const cycle: Transition[] = [];
  let current = start;
  for (const state of states) {
    for (const edge of within[state]) {
      const path = search(current, within, candidate => candidate === edge.from, control);
      if (!path) return;
      cycle.push(...path.trace, edge);
      current = edge.to;
    }
  }
  const back = search(current, within, state => state === start, control);
  if (!back) return;
  cycle.push(...back.trace);
  return { prefix: prefix.trace, cycle };
}

/** LTSA progress uses terminal strongly connected components (fair choice). */
export function checkProgress(lts: Lts, properties?: readonly ProgressProperty[], control?: WorkBudget): readonly ProgressViolation[] {
  const edges = outgoing(lts);
  const checks = properties?.length ? properties : [{ name: 'DEFAULT', actions: lts.alphabet, condition: undefined }];
  const violations: ProgressViolation[] = [];
  for (const group of components(edges, control)) {
    control?.checkCancellation();
    const ids = new Set(group);
    const states = [...ids].sort((left, right) => left - right);
    const steps = states.flatMap(state => edges[state]);
    if (steps.some(edge => !ids.has(edge.to))) continue;
    const alphabet = new Set(steps.map(edge => edge.action));
    const actions = [...alphabet].sort();
    for (const { name, actions: required, condition } of checks) {
      control?.step();
      if (required.some(action => alphabet.has(action))) continue;
      if (condition && !steps.some(edge => condition.includes(edge.action))) continue;
      if (!steps.length) {
        const state = states[0];
        const prefix = search(lts.initial, edges, candidate => candidate === state, control);
        if (prefix) violations.push({
          property: name, states, actions, prefix: prefix.trace, cycle: [],
          terminalState: { id: state, kind: lts.states[state].kind },
        });
        continue;
      }
      const walk = terminalWitness(lts.initial, edges, ids, states, control);
      if (walk) violations.push({ property: name, states, actions, ...walk });
    }
  }
  return violations;
}

/** Find a reachable cycle of internal actions, whether or not a visible exit is enabled. */
export function findInternalActionCycle(lts: Lts, control?: WorkBudget): CycleWitness | undefined {
  const edges = outgoing(lts);
  const silent = edges.map(list => list.filter(edge => edge.action === TAU));
  for (const group of components(silent, control)) {
    control?.checkCancellation();
    const ids = new Set(group);
    const edge = group.flatMap(state => silent[state]).find(step => ids.has(step.to));
    if (!edge) continue;
    const walk = witness(lts.initial, edges, silent, ids, edge, control);
    if (walk) return walk;
  }
}

/** Find a reachable infinite execution that avoids all requested actions, without assuming fairness. */
export function findActionAvoidance(lts: Lts, actions: readonly string[], control?: WorkBudget): CycleWitness | undefined {
  const edges = outgoing(lts);
  const sought = new Set(actions);
  const avoiding = edges.map(list => list.filter(edge => !sought.has(edge.action)));
  for (const group of components(avoiding, control)) {
    control?.checkCancellation();
    const ids = new Set(group);
    const edge = group.flatMap(state => avoiding[state]).find(step => ids.has(step.to));
    if (!edge) continue;
    const walk = witness(lts.initial, edges, avoiding, ids, edge, control);
    if (walk) return walk;
  }
}
