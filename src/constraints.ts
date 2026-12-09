import { Expressions } from './expressions.js';
import type { Environment } from './expressions.js';
import { reachable, TAU } from './graph.js';
import type { Lts, State, Transition } from './graph.js';
import { bindAssertions, findAssertionCounterexample } from './ltl.js';
import type { Assertion, FormulaNode, Proposition } from './ltl.js';
import { DEFAULT_MAX_STATES, DEFAULT_MAX_TRANSITIONS, ResourceFailure, WorkBudget } from './resources.js';
import { FspError } from './syntax.js';
import type { ConstraintDefinition, FormulaExpr, Label, Program, Token } from './syntax.js';
import { minimizeProcess } from './transform.js';

const OTHER = '\0ltsa.other';
const syntheticPrefix = '\0ltsa.';
const expansion = Symbol('ltsa.constraint.expansion');
interface ConstraintExpansion {
  readonly wildcard: Lts;
  readonly expand: (alphabet: readonly string[]) => Lts;
}
type ExpandableLts = Lts & { readonly [expansion]?: ConstraintExpansion };

function span(token: Token) {
  return { offset: token.offset, length: token.text.length };
}

function expandWildcard(wildcard: Lts, alphabet: readonly string[]): Lts {
  const explicit = new Set(wildcard.alphabet.filter(action => action !== OTHER && action !== TAU));
  const additional = [...new Set(alphabet)].filter(action => action !== OTHER && action !== TAU && !explicit.has(action)).sort();
  return {
    ...wildcard,
    alphabet: [...new Set([...explicit, ...additional])].sort(),
    // Classic alphabet expansion is independent of the formula's internal OTHER tableau edges:
    // every newly discovered peer action self-loops and therefore cannot consume X or change fluents.
    transitions: [
      ...wildcard.transitions.filter(edge => edge.action !== OTHER),
      ...additional.flatMap(action => wildcard.states.map(state => ({ from: state.id, action, to: state.id }))),
    ],
  };
}

function setExpander(graph: Lts, wildcard: Lts): Lts {
  const value: ConstraintExpansion = { wildcard, expand: alphabet => expandWildcard(wildcard, alphabet) };
  Object.defineProperty(graph, expansion, { value, enumerable: true, configurable: true });
  return graph;
}

function changeWildcardActions(graph: Lts, change: (action: string) => readonly string[]): Lts {
  return {
    ...graph,
    alphabet: [...new Set(graph.alphabet.flatMap(change))].filter(action => action !== TAU).sort(),
    transitions: graph.transitions.flatMap(edge => edge.action === TAU ? [edge]
      : change(edge.action).map(action => ({ ...edge, action }))),
  };
}

/** Synthetic wildcard actions are compiler implementation details, including after prefixing. */
export function syntheticConstraintAction(action: string): boolean {
  return action.includes(syntheticPrefix);
}

/** Propagate an unmaterialized wildcard through ordinary alphabet transformations. */
export function mapConstraintExpansion(graph: Lts, change: (action: string) => readonly string[], source: Lts): Lts {
  const previous = (source as ExpandableLts)[expansion];
  return previous ? setExpander(graph, changeWildcardActions(previous.wildcard, change)) : graph;
}

/** Expand every constraint over the complete peer alphabet before parallel synchronization. */
export function materializeConstraints(graphs: readonly Lts[]): readonly Lts[] {
  const alphabet = [...new Set(graphs.flatMap(graph => graph.alphabet))];
  return graphs.map(graph => (graph as ExpandableLts)[expansion]?.expand(alphabet) ?? graph);
}

interface Expansion {
  readonly next: readonly number[];
  readonly postponed: ReadonlySet<number>;
}

/** The same one-step NNF tableau expansion used by assertion checking. */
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

function usedPropositions(nodes: readonly FormulaNode[], root: number): number[] {
  const used = new Set<number>();
  const seen = new Set<number>();
  const pending = [root];
  for (let index = 0; index < pending.length; index++) {
    const id = pending[index];
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    if (node.kind === 'atom') used.add(node.proposition);
    if (node.kind === 'next') pending.push(node.body);
    if (node.kind === 'and' || node.kind === 'or' || node.kind === 'until' || node.kind === 'release') {
      pending.push(node.left, node.right);
    }
  }
  return [...used].sort((a, b) => a - b);
}

function constant(name: string, token: Token, value: boolean): FormulaExpr {
  return { kind: 'atom', name: { ...token, text: value ? 'TRUE' : 'FALSE' }, indices: [] };
}

function concreteLabel(label: Label, expressions: Expressions, env: Environment, control: WorkBudget): Label {
  const first = label[0];
  const token = !first ? { text: '', kind: 'symbol' as const, offset: 0 }
    : first.kind === 'domain' ? first.domain.token : first.token;
  const labels: Label[] = [];
  for (const { text } of expressions.labels(label, env)) {
    control.step(span(token));
    labels.push([{ kind: 'text', token: { ...token, kind: 'identifier', text } }]);
  }
  return [{ kind: 'set', token, labels }];
}

/** Instantiate rigid expressions and quantifiers before binding to the assertion engine. */
function materializeFormula(
  syntax: FormulaExpr,
  program: Program,
  expressions: Expressions,
  env: Environment,
  control: WorkBudget,
): FormulaExpr {
  control.step();
  if (syntax.kind === 'atom') {
    if (syntax.rigid) return constant(syntax.name.text, syntax.name, expressions.truth(syntax.rigid, env));
    // Unlike the assertion engine's convenience constants, classic constraint source treats these
    // as ordinary fluent/assertion references and diagnoses them when no such declaration exists.
    if (!syntax.action && (syntax.name.text === 'TRUE' || syntax.name.text === 'FALSE')) {
      throw new FspError(`Unknown fluent or assertion '${syntax.name.text}'`, syntax.name);
    }
    if (syntax.arguments?.length) {
      throw new FspError(`Assertion '${syntax.name.text}' does not declare parameters`, syntax.name);
    }
    if (syntax.action) {
      return { ...syntax, action: concreteLabel(syntax.action, expressions, env, control) };
    }
    if (syntax.indices.length) {
      // The assertion binder treats indexed fluents as a disjunction. Evaluate those indices while
      // the quantifier environment is still available, then refer to each fully instantiated name.
      let result: FormulaExpr | undefined;
      for (const { text } of expressions.iterate(syntax.indices, env)) {
        control.step(span(syntax.name));
        const name = { ...syntax.name, text: text ? `${syntax.name.text}.${text}` : syntax.name.text };
        const atom: FormulaExpr = { kind: 'atom', name, indices: [] };
        result = result ? { kind: 'binary', operation: '||', left: result, right: atom } : atom;
      }
      return result ?? constant(syntax.name.text, syntax.name, false);
    }
    return syntax;
  }
  if (syntax.kind === 'quantifier') {
    const operation = syntax.every ? '&&' : '||';
    let result: FormulaExpr = constant('', syntax.domains[0]?.token ?? { text: '', kind: 'symbol', offset: 0 }, syntax.every);
    for (const binding of expressions.iterate(syntax.domains, env)) {
      const body = materializeFormula(syntax.body, program, expressions, binding.env, control);
      result = { kind: 'binary', operation, left: result, right: body };
    }
    return result;
  }
  if (syntax.kind === 'unary') {
    return { ...syntax, body: materializeFormula(syntax.body, program, expressions, env, control) };
  }
  return {
    ...syntax,
    left: materializeFormula(syntax.left, program, expressions, env, control),
    right: materializeFormula(syntax.right, program, expressions, env, control),
  };
}

interface BoundFormula {
  readonly assertion: Assertion;
  readonly root: number;
}

function bind(program: Program, name: string, formula: FormulaExpr, expressions: Expressions, control: WorkBudget): BoundFormula {
  const assertions = new Map(program.assertions);
  assertions.set(name, formula);
  const bound = bindAssertions({ ...program, assertions }, expressions, control)[name];
  return { assertion: bound, root: bound.negatedFormula };
}

function valuation(action: string, current: bigint, propositions: readonly Proposition[], used: readonly number[]): bigint {
  let next = current;
  for (const index of used) {
    const proposition = propositions[index];
    const bit = 1n << BigInt(index);
    if (proposition.starts.has(action)) next |= bit;
    else if (proposition.kind === 'action' || proposition.ends.has(action)) next &= ~bit;
  }
  return next;
}

function initialValuation(propositions: readonly Proposition[], used: readonly number[]): bigint {
  return used.reduce((bits, index) => propositions[index].initially ? bits | (1n << BigInt(index)) : bits, 0n);
}

function configKey(config: readonly number[]): string {
  return config.join(',');
}

/**
 * Compile a positive safety formula into a deterministic monitor. Error transitions are omitted,
 * matching classic constraint composition; the internal OTHER action is never publicly exposed.
 */
export function compileConstraint(
  program: Program,
  definition: ConstraintDefinition,
  parameters: Environment,
  control = new WorkBudget('Constraint compilation'),
  maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Lts {
  const local = new Expressions(program);
  for (const [name, value] of parameters) local.constants.set(name, value);
  const formula = materializeFormula(definition.constraint.formula, program, local, parameters, control);
  const negated: FormulaExpr = { kind: 'unary', operation: '!', body: formula };
  // bindAssertions stores the negated formula, so binding !phi yields the positive monitor root.
  const positive = bind(program, definition.name.text, negated, local, control);
  // Assertion checking evaluates its root at an initial valuation. Constraint propositions instead
  // describe consumed transitions, so delay only the validation formula to the first real action.
  const negative = bind(program, definition.name.text, { kind: 'unary', operation: 'X', body: formula }, local, control);
  const used = usedPropositions(positive.assertion.nodes, positive.root);
  const required = new Set<string>();
  if (definition.constraint.alphabet) {
    for (const action of local.labels(definition.constraint.alphabet, parameters)) {
      control.step();
      required.add(action.text);
    }
  }
  for (const index of used) {
    for (const action of positive.assertion.propositions[index].starts) required.add(action);
    for (const action of positive.assertion.propositions[index].ends) required.add(action);
  }

  const build = (): Lts => {
    const actions = [...required].filter(action => action !== TAU && action !== OTHER).sort();
    const withOther = [...actions, OTHER];
    const configurations: { valuation: bigint; configs: number[][] }[] = [];
    const states: State[] = [];
    const transitions: Transition[] = [];
    const ids = new Map<string, number>();
    const register = (value: bigint, configs: Iterable<readonly number[]>): number => {
      const unique = new Map<string, readonly number[]>();
      for (const config of configs) {
        const sorted = [...new Set(config)].sort((a, b) => a - b);
        unique.set(configKey(sorted), sorted);
      }
      const normalized = [...unique.values()].map(config => [...config]).sort((left, right) =>
        configKey(left).localeCompare(configKey(right)));
      const key = `${value}:${normalized.map(configKey).sort().join('|')}`;
      const present = ids.get(key);
      if (present !== undefined) return present;
      control.ensureStates(configurations.length + 1, maxStates,
        `Constraint '${definition.name.text}' exceeds the ${maxStates}-state limit`, span(definition.name));
      control.visit(span(definition.name));
      const id = configurations.length;
      ids.set(key, id);
      configurations.push({ valuation: value, configs: normalized });
      states.push({ id, kind: 'normal' });
      return id;
    };

    register(initialValuation(positive.assertion.propositions, used), [[positive.root]]);
    for (const [from, state] of configurations.entries()) {
      control.checkCancellation(span(definition.name));
      for (const action of withOther) {
        const nextValuation = valuation(action, state.valuation, positive.assertion.propositions, used);
        const successors = new Map<string, readonly number[]>();
        for (const config of state.configs) {
          for (const result of expand(positive.assertion.nodes, config, nextValuation)) {
            control.step(span(definition.name));
            const next = [...result.next];
            successors.set(configKey(next), next);
          }
        }
        if (!successors.size) continue;
        control.ensureTransitions(
          transitions.length + 1, maxTransitions,
          `Constraint '${definition.name.text}' exceeds the ${maxTransitions}-transition limit`, span(definition.name),
        );
        transitions.push({ from, action, to: register(nextValuation, successors.values()) });
      }
    }
    const complete: Lts = {
      name: definition.name.text, initial: 0, alphabet: withOther, states, transitions,
    };
    const violation = findAssertionCounterexample(complete, negative.assertion, {
      fairChoice: false, maxStates, maxTransitions, control,
    });
    if (violation.kind === 'inconclusive') {
      if (violation.reason === 'transition-limit') {
        throw new ResourceFailure(
          'transition-limit',
          `Constraint '${definition.name.text}' safety check exceeded the ${maxTransitions}-transition tableau limit`,
          span(definition.name),
        );
      }
      throw new ResourceFailure('state-limit', `Constraint '${definition.name.text}' safety check exceeded the ${maxStates}-state limit`, span(definition.name));
    }
    if (violation.kind === 'violation' && violation.cycle.length > 0) {
      throw new FspError(`LTL constraint must be safety: ${definition.name.text}`, definition.name);
    }
    const wildcard = minimizeProcess(complete, control, maxStates, maxTransitions);
    const concrete = reachable(expandWildcard(wildcard, actions), control);
    return setExpander(concrete, wildcard);
  };
  return build();
}
