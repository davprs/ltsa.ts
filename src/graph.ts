import type { WorkBudget } from './resources.js';

export const TAU = 'tau';

export type StateKind = 'normal' | 'end' | 'error';

export interface State {
  readonly id: number;
  readonly kind: StateKind;
}

export interface Transition {
  readonly from: number;
  readonly action: string;
  readonly to: number;
}

export interface Lts {
  readonly name: string;
  readonly initial: number;
  /** Visible action names, including alphabet extensions that have no reachable transitions. */
  readonly alphabet: readonly string[];
  readonly states: readonly State[];
  readonly transitions: readonly Transition[];
}

export function outgoing(lts: Lts): Transition[][] {
  const edges = lts.states.map((): Transition[] => []);
  for (const edge of lts.transitions) edges[edge.from].push(edge);
  return edges;
}

export function reachable(lts: Lts, control?: WorkBudget): Lts {
  const edges = outgoing(lts);
  const oldIds = [lts.initial];
  const ids = new Map([[lts.initial, 0]]);
  const transitions: Transition[] = [];
  for (const from of oldIds) {
    control?.visit();
    const seen = new Set<string>();
    for (const edge of edges[from]) {
      control?.step();
      if (!ids.has(edge.to)) {
        ids.set(edge.to, oldIds.length);
        oldIds.push(edge.to);
      }
      const key = JSON.stringify([edge.action, edge.to]);
      if (seen.has(key)) continue;
      seen.add(key);
      transitions.push({ from: ids.get(from)!, action: edge.action, to: ids.get(edge.to)! });
    }
  }
  return {
    ...lts,
    initial: 0,
    states: oldIds.map((oldId, id) => ({ id, kind: lts.states[oldId].kind })),
    transitions,
  };
}
