import { outgoing, TAU } from './graph.js';
import type { Lts, Transition } from './graph.js';

export type SafetyResult = { readonly kind: 'safe' } | {
  readonly kind: 'deadlock' | 'error';
  readonly state: number;
  readonly trace: readonly Transition[];
};

export function search<Edge extends Transition>(initial: number, edges: readonly Edge[][], match: (state: number) => boolean) {
  const pending = [initial];
  const previous = new Map<number, Edge | undefined>([[initial, undefined]]);
  for (const state of pending) {
    if (match(state)) {
      const trace: Edge[] = [];
      for (let step = previous.get(state); step; step = previous.get(step.from)) trace.push(step);
      return { state, trace: trace.reverse() };
    }
    for (const edge of edges[state]) {
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      pending.push(edge.to);
    }
  }
}

export function checkSafety(lts: Lts): SafetyResult {
  const edges = outgoing(lts);
  const result = search(lts.initial, edges, state => lts.states[state].kind === 'error'
    || lts.states[state].kind === 'normal' && edges[state].length === 0);
  if (!result) return { kind: 'safe' };
  return { kind: lts.states[result.state].kind === 'error' ? 'error' : 'deadlock', ...result };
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

export type ProgressViolation = CycleWitness & { readonly property: string };

/** Iterative Kosaraju: graph checks do not use the JS call stack for model depth. */
export function components(edges: readonly Transition[][]): number[][] {
  const incoming = edges.map((): number[] => []);
  for (const list of edges) for (const edge of list) incoming[edge.to].push(edge.from);
  const seen = new Uint8Array(edges.length);
  const ordered: number[] = [];
  for (let start = 0; start < edges.length; start++) {
    if (seen[start]) continue;
    const stack = [{ state: start, next: 0 }];
    seen[start] = 1;
    while (stack.length) {
      const item = stack[stack.length - 1];
      const edge = edges[item.state][item.next++];
      if (!edge) {
        ordered.push(stack.pop()!.state);
      } else if (!seen[edge.to]) {
        seen[edge.to] = 1;
        stack.push({ state: edge.to, next: 0 });
      }
    }
  }
  const result: number[][] = [];
  for (let index = ordered.length - 1; index >= 0; index--) {
    const state = ordered[index];
    if (!seen[state]) continue;
    const part = [state];
    seen[state] = 0;
    for (const next of part) {
      for (const predecessor of incoming[next]) {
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
  component: ReadonlySet<number>, edge: Transition): CycleWitness | undefined {
  const prefix = search(initial, graph, state => state === edge.from);
  if (!prefix) return;
  const within = cycleGraph.map((list, state) => component.has(state) ? list.filter(step => component.has(step.to)) : []);
  const back = search(edge.to, within, state => state === edge.from);
  if (back) return { prefix: prefix.trace, cycle: [edge, ...back.trace] };
}

/** LTSA progress uses terminal strongly connected components (fair choice). */
export function checkProgress(lts: Lts, properties?: readonly ProgressProperty[]): readonly ProgressViolation[] {
  const edges = outgoing(lts);
  const checks = properties?.length ? properties : lts.alphabet.map(action => ({ name: action, actions: [action], condition: undefined }));
  const violations: ProgressViolation[] = [];
  for (const group of components(edges)) {
    const ids = new Set(group);
    const steps = group.flatMap(state => edges[state]);
    if (!steps.length || steps.some(edge => !ids.has(edge.to))) continue;
    const alphabet = new Set(steps.map(edge => edge.action));
    for (const { name, actions, condition } of checks) {
      if (actions.some(action => alphabet.has(action))) continue;
      const example = condition ? steps.find(edge => condition.includes(edge.action)) : steps[0];
      if (!example) continue;
      const walk = witness(lts.initial, edges, edges, ids, example);
      if (walk) violations.push({ property: name, ...walk });
    }
  }
  return violations;
}

/** Find a reachable cycle of internal actions, whether or not a visible exit is enabled. */
export function checkLivelock(lts: Lts): CycleWitness | undefined {
  const edges = outgoing(lts);
  const silent = edges.map(list => list.filter(edge => edge.action === TAU));
  for (const group of components(silent)) {
    const ids = new Set(group);
    const edge = group.flatMap(state => silent[state]).find(step => ids.has(step.to));
    if (!edge) continue;
    const walk = witness(lts.initial, edges, silent, ids, edge);
    if (walk) return walk;
  }
}

/** Find a reachable infinite execution that avoids all requested actions, without assuming fairness. */
export function checkStarvation(lts: Lts, actions: readonly string[]): CycleWitness | undefined {
  const edges = outgoing(lts);
  const sought = new Set(actions);
  const avoiding = edges.map(list => list.filter(edge => !sought.has(edge.action)));
  for (const group of components(avoiding)) {
    const ids = new Set(group);
    const edge = group.flatMap(state => avoiding[state]).find(step => ids.has(step.to));
    if (!edge) continue;
    const walk = witness(lts.initial, edges, avoiding, ids, edge);
    if (walk) return walk;
  }
}
