import { components, search } from './checks.js';
import type { CycleWitness } from './checks.js';
import type { Environment, Expressions } from './expressions.js';
import { outgoing } from './graph.js';
import type { Lts, Transition } from './graph.js';
import { FspError } from './syntax.js';
import type { FormulaExpr, Program } from './syntax.js';
import { DEFAULT_MAX_STATES, DEFAULT_MAX_TRANSITIONS, WorkBudget } from './resources.js';

export type FormulaNode =
  | { readonly kind: 'true' | 'false' }
  | { readonly kind: 'atom'; readonly proposition: number; readonly positive: boolean }
  | { readonly kind: 'next'; readonly body: number }
  | { readonly kind: 'and' | 'or' | 'until' | 'release'; readonly left: number; readonly right: number };

export interface Proposition {
  readonly name: string;
  readonly kind: 'action' | 'fluent';
  readonly starts: ReadonlySet<string>;
  readonly ends: ReadonlySet<string>;
  readonly initially: boolean;
}

/** A parsed assertion bound to the action names and fluent definitions in its FSP source. */
export interface Assertion {
  readonly propositions: readonly Proposition[];
  readonly nodes: readonly FormulaNode[];
  readonly negatedFormula: number;
}

export type AssertionSearchResult = ({ readonly kind: 'satisfied' }
  | ({ readonly kind: 'violation'; readonly stuttering: boolean; readonly valuations: readonly bigint[] } & CycleWitness)
  | { readonly kind: 'inconclusive'; readonly reason: 'state-limit' | 'transition-limit' }) & {
    readonly statistics: { readonly visitedStates: number; readonly searchSteps: number };
  };

export interface AssertionOptions {
  /** Under fair choice, transitions enabled infinitely often must occur infinitely often. */
  readonly fairChoice?: boolean;
  readonly maxStates?: number;
  /** Maximum generated product-tableau transitions; the limit itself is inclusive. */
  readonly maxTransitions?: number;
  readonly control?: WorkBudget;
}

class FormulaTable {
  readonly nodes: FormulaNode[] = [{ kind: 'false' }, { kind: 'true' }];
  private readonly ids = new Map(this.nodes.map((node, id) => [JSON.stringify(node), id]));

  add(node: FormulaNode): number {
    const key = JSON.stringify(node);
    const existing = this.ids.get(key);
    if (existing !== undefined) return existing;
    const id = this.nodes.length;
    this.ids.set(key, id);
    this.nodes.push(node);
    return id;
  }

  binary(kind: 'and' | 'or' | 'until' | 'release', left: number, right: number): number {
    if (left === right) return left;
    if (kind === 'and' || kind === 'or') {
      const absorbing = kind === 'and' ? 0 : 1;
      if (left === absorbing || right === absorbing) return absorbing;
      if (left === 1 - absorbing) return right;
      if (right === 1 - absorbing) return left;
    }
    return this.add({ kind, left, right });
  }
}

export function bindAssertions(program: Program, expressions: Expressions, control?: WorkBudget): Record<string, Assertion> {
  const propositions: Proposition[] = [];
  const ids = new Map<string, number>();
  const labels = (label: Parameters<Expressions['labels']>[0], env: Environment) =>
    new Set(Array.from(expressions.labels(label, env), item => item.text));
  const bind = (key: string, make: () => Omit<Proposition, 'name'>): number => {
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = propositions.length;
    ids.set(key, id);
    propositions.push({ name: key, ...make() });
    return id;
  };
  const fluents = new Map<string, number>();
  for (const { name, domains, starts, ends, initially } of program.fluents.values()) {
    for (const { text, env } of expressions.iterate(domains, expressions.constants)) {
      control?.step({ offset: name.offset, length: name.text.length });
      const key = text ? `${name.text}.${text}` : name.text;
      const on = labels(starts, env);
      const off = labels(ends, env);
      if ([...on].some(action => off.has(action))) throw new FspError(`Fluent '${key}' has overlapping start and end actions`, name);
      fluents.set(key, bind(`fluent:${key}`, () => ({
        kind: 'fluent', starts: on, ends: off, initially: initially ? expressions.truth(initially, env) : false,
      })));
    }
  }

  const table = new FormulaTable();
  const pending = new Set<string>();
  const literal = (proposition: number, positive: boolean) => table.add({ kind: 'atom', proposition, positive });
  function formula(syntax: FormulaExpr, env: Environment, positive: boolean): number {
    control?.step();
    const select = (every: boolean, terms: Iterable<number>): number => {
      const operator = every === positive ? 'and' : 'or';
      let value = operator === 'and' ? 1 : 0;
      for (const term of terms) value = table.binary(operator, value, term);
      return value;
    };
    if (syntax.kind === 'quantifier') {
      const terms = Array.from(expressions.iterate(syntax.domains, env), item => formula(syntax.body, item.env, positive));
      return select(syntax.every, terms);
    }
    if (syntax.kind === 'atom') {
      const { name } = syntax;
      if (syntax.action) {
        const starts = labels(syntax.action, env);
        const key = JSON.stringify([...starts].sort());
        return literal(bind(`action:${key}`, () => ({ kind: 'action', starts, ends: new Set(), initially: false })), positive);
      }
      if (name.text === 'TRUE' || name.text === 'FALSE') return Number((name.text === 'TRUE') === positive);
      if (syntax.indices.length || fluents.has(name.text)) {
        const members = Array.from(expressions.iterate(syntax.indices, env), ({ text }) => {
          const key = text ? `${name.text}.${text}` : name.text;
          const id = fluents.get(key);
          if (id === undefined) throw new FspError(`Unknown fluent '${key}'`, name);
          return literal(id, positive);
        });
        return select(false, members);
      }
      const assertion = program.assertions.get(name.text);
      if (!assertion) throw new FspError(`Unknown fluent or assertion '${name.text}'`, name);
      if (pending.has(name.text)) throw new FspError(`Recursive assertion '${name.text}'`, name);
      pending.add(name.text);
      const result = formula(assertion, expressions.constants, positive);
      pending.delete(name.text);
      return result;
    }
    if (syntax.kind === 'unary') {
      const body = formula(syntax.body, env, syntax.operation === '!' ? !positive : positive);
      if (syntax.operation === '!') return body;
      if (syntax.operation === 'X') return table.add({ kind: 'next', body });
      return (syntax.operation === '<>') === positive ? table.binary('until', 1, body) : table.binary('release', 0, body);
    }
    const left = (polarity = positive) => formula(syntax.left, env, polarity);
    const right = (polarity = positive) => formula(syntax.right, env, polarity);
    switch (syntax.operation) {
      case '&&': return table.binary(positive ? 'and' : 'or', left(), right());
      case '||': return table.binary(positive ? 'or' : 'and', left(), right());
      case '->': return table.binary(positive ? 'or' : 'and', left(!positive), right());
      case '<->':
        return table.binary('or', table.binary('and', left(true), right(positive)), table.binary('and', left(false), right(!positive)));
      case 'U': return table.binary(positive ? 'until' : 'release', left(), right());
      case 'R': return table.binary(positive ? 'release' : 'until', left(), right());
      case 'W':
        return table.binary(positive ? 'or' : 'and', table.binary(positive ? 'until' : 'release', left(), right()),
          table.binary(positive ? 'release' : 'until', positive ? 0 : 1, left()));
      default: throw new Error(`Unknown LTL operator '${syntax.operation}'`);
    }
  }
  return Object.fromEntries(Array.from(program.assertions, ([name, syntax]) => [name, {
    propositions, nodes: table.nodes, negatedFormula: formula(syntax, expressions.constants, false),
  }]));
}

interface Expansion {
  readonly next: readonly number[];
  readonly postponed: ReadonlySet<number>;
}

/** Consume one valuation and return the possible obligations for the next valuation. */
function* expand(nodes: readonly FormulaNode[], formula: readonly number[], valuation: bigint): Generator<Expansion> {
  const pending = [{ todo: [...formula], seen: new Set<number>(), next: new Set<number>(), postponed: new Set<number>() }];
  for (const branch of pending) {
    let valid = true;
    while (branch.todo.length) {
      const id = branch.todo.pop()!;
      if (branch.seen.has(id)) continue;
      branch.seen.add(id);
      const node = nodes[id];
      const alternative = () => {
        const copy = { todo: [...branch.todo], seen: new Set(branch.seen), next: new Set(branch.next), postponed: new Set(branch.postponed) };
        pending.push(copy);
        return copy;
      };
      switch (node.kind) {
        case 'false': valid = false; break;
        case 'true': break;
        case 'atom': valid = !!(valuation & (1n << BigInt(node.proposition))) === node.positive; break;
        case 'next': branch.next.add(node.body); break;
        case 'and': branch.todo.push(node.left, node.right); break;
        case 'or':
          alternative().todo.push(node.right);
          branch.todo.push(node.left);
          break;
        case 'until': {
          const later = alternative();
          later.todo.push(node.left);
          later.next.add(id);
          later.postponed.add(id);
          branch.todo.push(node.right);
          break;
        }
        case 'release':
          alternative().todo.push(node.right, node.left);
          branch.todo.push(node.right);
          branch.next.add(id);
          break;
      }
      if (!valid) break;
    }
    if (valid) yield { next: [...branch.next].sort((a, b) => a - b), postponed: branch.postponed };
  }
}

interface TableauEdge extends Transition {
  readonly step?: Transition;
  readonly postponed: ReadonlySet<number>;
}

/** Check all executions; a terminal state repeats its final valuation indefinitely. */
export function findAssertionCounterexample(lts: Lts, assertion: Assertion, {
  fairChoice = true, maxStates = DEFAULT_MAX_STATES, maxTransitions = DEFAULT_MAX_TRANSITIONS,
  control = new WorkBudget('Assertion check'),
}: AssertionOptions = {}): AssertionSearchResult {
  const { nodes, propositions, negatedFormula } = assertion;
  const edges = outgoing(lts);
  const masks = new Map<string, { on: bigint; off: bigint }>();
  const mask = (action: string) => {
    let entry = masks.get(action);
    if (!entry) {
      entry = { on: 0n, off: 0n };
      for (const [index, prop] of propositions.entries()) {
        const bit = 1n << BigInt(index);
        if (prop.starts.has(action)) entry.on |= bit;
        else if (prop.kind === 'action' || prop.ends.has(action)) entry.off |= bit;
      }
      masks.set(action, entry);
    }
    return entry;
  };
  const initial = propositions.reduce((bits, prop, index) => prop.initially ? bits | (1n << BigInt(index)) : bits, 0n);
  const obligations = nodes.flatMap((node, id) => node.kind === 'until' ? [id] : []);
  const conditions = new Map<string, readonly Expansion[]>();
  const tableau: TableauEdge[][] = [[]];
  const states = [{ id: 0, model: lts.initial, valuation: initial, next: [negatedFormula] }];
  const registered = new Map<string, number>();
  let searchSteps = 0;
  let limitReason: 'state-limit' | 'transition-limit' = 'state-limit';
  const statistics = () => ({ visitedStates: states.length, searchSteps });
  const limited = (): AssertionSearchResult => ({ kind: 'inconclusive', reason: limitReason, statistics: statistics() });
  function advance(from: number, model: number, valuation: bigint, pending: readonly number[], step?: Transition): boolean {
    const key = `${valuation}:${pending.join(',')}`;
    let expansions = conditions.get(key);
    if (!expansions) {
      expansions = [...expand(nodes, pending, valuation)];
      conditions.set(key, expansions);
    }
    for (const { next, postponed } of expansions) {
      control.step();
      const stateKey = `${model}:${valuation}:${next.join(',')}`;
      let to = registered.get(stateKey);
      if (to === undefined) {
        if (states.length >= maxStates) return false;
        control.visit();
        to = states.length;
        registered.set(stateKey, to);
        states.push({ id: to, model, valuation, next: [...next] });
        tableau.push([]);
      }
      if (searchSteps >= maxTransitions) {
        limitReason = 'transition-limit';
        return false;
      }
      tableau[from].push({ from, to, action: step?.action ?? '', step, postponed });
      searchSteps++;
    }
    return true;
  }
  control.checkCancellation();
  if (states.length > maxStates) return limited();
  if (!advance(0, lts.initial, initial, [negatedFormula])) return limited();
  for (const { id, model, valuation, next } of states) {
    control.checkCancellation();
    if (id === 0) continue;
    if (!edges[model].length && !advance(id, model, valuation, next)) return limited();
    for (const step of edges[model]) {
      control.step();
      const { on, off } = mask(step.action);
      if (!advance(id, step.to, valuation & ~off | on, next, step)) return limited();
    }
  }
  for (const group of components(tableau, control)) {
    control.checkCancellation();
    const members = new Set(group);
    const internal = group.flatMap(state => tableau[state].filter(step => members.has(step.to)));
    if (!internal.length) continue;
    const required = obligations.map(until => internal.find(edge => !edge.postponed.has(until)));
    if (required.some(edge => edge === undefined)) continue;
    const fairEdges: TableauEdge[] = [];
    if (fairChoice) {
      const realizations = new Map(internal.flatMap(edge => edge.step ? [[edge.step, edge] as const] : []));
      const projected = new Set(group.map(id => states[id].model));
      const fair = [...projected].every(state => edges[state].every(step => {
        const representative = realizations.get(step);
        if (!representative) return false;
        fairEdges.push(representative);
        return true;
      }));
      if (!fair) continue;
    }
    const cycleEdges = [...new Set([...required.filter(edge => edge !== undefined), ...fairEdges])];
    if (!cycleEdges.length) cycleEdges.push(internal[0]);
    const anchor = cycleEdges[0].from;
    const within = tableau.map((list, state) => members.has(state) ? list.filter(step => members.has(step.to)) : []);
    const cycle: TableauEdge[] = [];
    let current = anchor;
    for (const edge of cycleEdges) {
      cycle.push(...search(current, within, state => state === edge.from, control)!.trace, edge);
      current = edge.to;
    }
    cycle.push(...search(current, within, state => state === anchor, control)!.trace);
    const prefix = search(0, tableau, state => state === anchor, control)!.trace;
    const project = (steps: readonly TableauEdge[]) => steps.flatMap(step => step.step ?? []);
    const valuationsAtSteps = (steps: readonly TableauEdge[]) => steps.flatMap(step =>
      step.step ? [states[step.from].valuation] : []);
    const loop = project(cycle);
    const valuations = loop.length
      ? [...valuationsAtSteps(prefix), ...valuationsAtSteps(cycle)]
      : [...valuationsAtSteps(prefix), states[cycle[0].from].valuation];
    return {
      kind: 'violation', prefix: project(prefix), cycle: loop, stuttering: loop.length === 0,
      valuations, statistics: statistics(),
    };
  }
  return { kind: 'satisfied', statistics: statistics() };
}
