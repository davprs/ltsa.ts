import { Expressions } from './expressions.js';
import type { Environment } from './expressions.js';
import { outgoing, reachable, TAU } from './graph.js';
import type { Lts, State, StateKind, Transition } from './graph.js';
import { FspError } from './syntax.js';
import type { AlphabetModifiers, Call, CompositeExpr, Definition, Program, Relabel, StateExpr, Token, Value } from './syntax.js';
import type { Diagnostic } from './diagnostics.js';
import { determinize, minimize, minimizeProcess } from './transform.js';
import type { ProgressProperty } from './checks.js';
import { bindAssertions } from './ltl.js';
import { DEFAULT_MAX_STATES, DEFAULT_MAX_TRANSITIONS, WorkBudget } from './resources.js';
import { compileConstraint, mapConstraintExpansion, materializeConstraints, syntheticConstraintAction } from './constraints.js';

const emptyEnv: Environment = new Map();
const span = (token: Token) => ({ offset: token.offset, length: token.text.length });

function matches(action: string, prefix: string): boolean {
  return action === prefix || action.startsWith(`${prefix}.`);
}

function changeActions(graph: Lts, change: (action: string) => readonly string[]): Lts {
  const changed: Lts = {
    ...graph,
    alphabet: [...new Set(graph.alphabet.flatMap(change))].filter(action => action !== TAU).sort(),
    transitions: graph.transitions.flatMap(edge => edge.action === TAU ? [edge]
      : change(edge.action).map(action => ({ ...edge, action }))),
  };
  return mapConstraintExpansion(changed, change, graph);
}

type Destination =
  | { kind: 'normal'; key: string; env: Environment; choice: Extract<StateExpr, { kind: 'choice' }>; accepting?: string }
  | { kind: 'sequence'; key: string; graph: Lts; state: number; next: Continuation }
  | { kind: 'stop' | 'end' | 'error'; key: string };

interface Continuation {
  readonly key: string;
  resolve(): Destination;
}

export class Compiler {
  readonly warnings: Diagnostic[] = [];
  private readonly expressions: Expressions;
  private readonly instances = new Map<string, readonly Lts[]>();
  private readonly compiling = new Set<string>();
  private prepared = false;
  private maxStates: number;

  constructor(
    private readonly program: Program,
    private readonly control = new WorkBudget('Compilation'),
    private readonly componentMaxStates = DEFAULT_MAX_STATES,
    private readonly compositionMaxStates = DEFAULT_MAX_STATES,
    private readonly maxTransitions = DEFAULT_MAX_TRANSITIONS,
  ) {
    this.maxStates = componentMaxStates;
    this.expressions = new Expressions(program);
  }

  private boundTransitions<T extends Lts>(graph: T, marker: Token, description = 'Process'): T {
    this.control.ensureTransitions(
      graph.transitions.length, this.maxTransitions,
      `${description} exceeds the ${this.maxTransitions}-transition limit`, span(marker),
    );
    return graph;
  }

  components(target: string): readonly Lts[] {
    this.maxStates = this.componentMaxStates;
    this.control.checkCancellation();
    this.prepareExternals();
    return this.instance(this.program.definitions.get(target)!);
  }

  private prepareExternals(): void {
    if (this.prepared) return;
    this.prepared = true;
    // Classic LTSA loads every AUT file and compiles every constraint, even when unused by the target.
    for (const definition of this.program.definitions.values()) {
      if (definition.kind === 'process' && (definition.import || definition.constraint)) this.instance(definition);
    }
  }

  compose(target: string, graphs: readonly Lts[]): Lts {
    this.maxStates = this.compositionMaxStates;
    this.control.checkCancellation();
    const definition = this.program.definitions.get(target)!;
    if (graphs.length === 1) {
      this.control.ensureStates(
        graphs[0].states.length, this.compositionMaxStates,
        `Composition exceeds the ${this.compositionMaxStates}-state limit`, span(definition.name),
      );
      return { ...graphs[0], name: target };
    }
    return this.product(target, graphs, definition.name);
  }

  compile(target: string): Lts {
    return this.compose(target, this.components(target));
  }

  progress(): ProgressProperty[] {
    return [...this.program.progress.values()].flatMap(property =>
      Array.from(this.expressions.iterate(property.domains, emptyEnv), ({ text, env }) => {
        this.control.step(span(property.name));
        return {
          name: text ? `${property.name.text}.${text}` : property.name.text,
          actions: this.actions(property.actions, env),
          condition: property.condition && this.actions(property.condition, env),
        };
      }));
  }

  assertions() {
    return bindAssertions(this.program, this.expressions, this.control);
  }

  private instance(definition: Definition, args?: readonly Value[]): readonly Lts[] {
    const { name, parameters } = definition;
    const key = JSON.stringify([name.text, args]);
    const cached = this.instances.get(key);
    if (cached) return cached;
    this.control.step(span(name));
    if (args && args.length !== parameters.length) throw new FspError(`Expected ${parameters.length} arguments to '${name.text}'`, name);
    if (this.compiling.has(key) || this.compiling.size >= 256) {
      throw new FspError(`Unbounded recursive instantiation of '${name.text}'`, name);
    }
    const env = new Map(parameters.map(({ name, value }, index) => [name.text, args?.[index] ?? this.expressions.value(value, emptyEnv)]));
    const instanceName = args ? `${name.text}(${args.join(',')})` : name.text;
    this.compiling.add(key);
    try {
      let graphs: readonly Lts[];
      if (definition.kind === 'process') {
        let graph = this.sequential(definition, instanceName, env);
        graph = this.modify(graph, definition, env);
        graphs = [this.applyFlags(graph, definition)];
      } else {
        graphs = this.composite(definition.body, env);
        if (definition.flags.size || definition.priority || definition.visibility) {
          const labels = definition.priority && this.actions(definition.priority.labels, env);
          const priority = definition.priority && { high: definition.priority.high, labels: labels! };
          let graph = this.product(instanceName, graphs, name, priority);
          graph = this.modify(graph, definition, env);
          graphs = [this.applyFlags(graph, definition)];
        }
      }
      graphs = graphs.map(graph => this.boundTransitions(graph, name, `Component '${instanceName}'`));
      this.instances.set(key, graphs);
      return graphs;
    } finally {
      this.compiling.delete(key);
    }
  }

  private resolve(call: Call, env: Environment): readonly Lts[] {
    const definition = this.program.definitions.get(call.name.text);
    if (!definition) throw new FspError(`Unknown process '${call.name.text}'`, call.name);
    return this.instance(definition, call.args?.map(arg => this.expressions.value(arg, env)));
  }

  private sequential(definition: Extract<Definition, { kind: 'process' }>, name: string, params: Environment): Lts {
    if (definition.import) {
      const imported = definition.import.graph;
      if (!imported) throw new FspError(`AUT import '${definition.name.text}' requires an explicit resolver`, definition.import.filename);
      this.control.ensureStates(
        imported.states.length, this.maxStates,
        `Imported component '${name}' exceeds the ${this.maxStates}-state limit`, span(definition.name),
      );
      return {
        ...imported, name,
        states: imported.states.map(state => ({ ...state })),
        transitions: imported.transitions.map(edge => ({ ...edge })),
        alphabet: [...imported.alphabet],
      };
    }
    if (definition.constraint) {
      return compileConstraint(this.program, definition, params, this.control, this.maxStates, this.maxTransitions);
    }
    const { expressions } = this;
    const explicit = new Map<string, { expression: StateExpr; env: Environment; accepting?: string }>();
    const alphabet = new Set<string>();
    const states: State[] = [];
    const transitions: Transition[] = [];
    const ids = new Map<string, number>();
    const pending: Destination[] = [];
    const reported = new Set<string>();
    const resolves = new Map<string, Destination>();
    const resolving = new Set<string>();
    const stop: Destination = { kind: 'stop', key: 'stop' };
    const end: Destination = { kind: 'end', key: 'end' };
    const error: Destination = { kind: 'error', key: 'error' };

    for (const state of definition.states) {
      if (['STOP', 'END', 'ERROR'].includes(state.name.text)) throw new FspError('Reserved state name', state.name);
      const entries = state.indices ? expressions.labels(state.indices, params) : [{ text: '', env: params }];
      for (const { text, env } of entries) {
        this.control.step(span(state.name));
        const key = text ? `${state.name.text}.${text}` : state.name.text;
        if (explicit.has(key)) throw new FspError(`Duplicate state '${key}'`, state.name);
        this.control.ensureStates(explicit.size + 1, this.maxStates, `State definition exceeds the ${this.maxStates}-state expansion limit`, span(state.name));
        explicit.set(key, { env, expression: state.expression, accepting: state.accepting ? `@${name}` : undefined });
      }
    }

    const register = (destination: Destination): number => {
      const existing = ids.get(destination.key);
      if (existing !== undefined) return existing;
      this.control.ensureStates(states.length + 1, this.maxStates, `Process exceeds the ${this.maxStates}-state limit`, span(definition.name));
      const id = states.length;
      ids.set(destination.key, id);
      pending.push(destination);
      const kind: StateKind = destination.kind === 'error' || destination.kind === 'end' ? destination.kind : 'normal';
      states.push({ id, kind });
      return id;
    };

    const resolved = (key: string, token: Token): Destination => {
      if (key === 'STOP') return stop;
      if (key === 'END') return end;
      if (key === 'ERROR') return error;
      const cached = resolves.get(key);
      if (cached) return cached;
      const state = explicit.get(key);
      if (!state) {
        const location = `${token.offset}:${key}`;
        if (!reported.has(location)) {
          reported.add(location);
          this.warnings.push({
            code: 'undefined-state',
            severity: 'warning',
            message: `Undefined state '${key}' is treated as ERROR`,
            span: { offset: token.offset, length: token.text.length },
          });
        }
        return error;
      }
      if (resolving.has(key)) throw new FspError(`Unguarded reference to '${key}'`, token);
      resolving.add(key);
      const result = destination(state.expression, state.env, `state:${key}`, state.accepting);
      resolving.delete(key);
      resolves.set(key, result);
      return result;
    };

    const sequenceSteps = new Map<Lts, Transition[][]>();
    const sequenceIds = new Map<Lts, number>();
    const insert = (graph: Lts, state: number, next: Continuation): Destination => {
      if (graph.states[state].kind === 'end') return next.resolve();
      if (graph.states[state].kind === 'error') return error;
      if (!sequenceIds.has(graph)) {
        sequenceIds.set(graph, sequenceIds.size);
        sequenceSteps.set(graph, outgoing(graph));
        for (const action of graph.alphabet) alphabet.add(action);
      }
      return { kind: 'sequence', key: `seq:${sequenceIds.get(graph)}:${state}:${next.key}`, graph, state, next };
    };

    const destination = (expression: StateExpr, env: Environment, key: string, accepting?: string): Destination => {
      switch (expression.kind) {
        case 'if': {
          const branch = expressions.truth(expression.condition, env) ? expression.yes : expression.no;
          return branch ? destination(branch, env, key, accepting) : stop;
        }
        case 'choice': return { kind: 'normal', key, env, choice: expression, accepting };
        case 'reference': {
          const lookup = [expression.name.text, ...expression.indices.map(index => expressions.value(index, env))].join('.');
          let target: Continuation = { key: `ref:${lookup}`, resolve: () => resolved(lookup, expression.name) };
          for (let index = expression.sequence.length - 1; index >= 0; index--) {
            const call = expression.sequence[index];
            const graphs = this.resolve(call, env);
            const graph = graphs.length === 1 ? graphs[0] : this.product(call.name.text, graphs, call.name);
            if (!graph.states.some(state => state.kind === 'end')) throw new FspError(`Process '${call.name.text}' does not terminate with END`, call.name);
            const tail = target;
            // Resolve the continuation only on END, so a sequence may loop back to its own entry.
            const instance = insert(graph, graph.initial, tail);
            target = { key: instance.key, resolve: () => instance };
          }
          return target.resolve();
        }
      }
    };

    const initial = resolved(definition.name.text, definition.name);
    if (initial.kind === 'error') {
      states.push({ id: 0, kind: 'normal' });
      this.control.ensureTransitions(
        1, this.maxTransitions, `Process exceeds the ${this.maxTransitions}-transition limit`, span(definition.name),
      );
      transitions.push({ from: 0, action: TAU, to: register(error) });
    } else register(initial);
    // An LTSA alphabet includes actions from declared states even when they are unreachable.
    for (const key of explicit.keys()) register(resolved(key, definition.name));
    for (const state of pending) {
      this.control.checkCancellation(span(definition.name));
      const from = ids.get(state.key)!;
      const add = (action: string, next: Destination) => {
        this.control.step(span(definition.name));
        if (action !== TAU) alphabet.add(action);
        this.control.ensureTransitions(
          transitions.length + 1, this.maxTransitions,
          `Process exceeds the ${this.maxTransitions}-transition limit`, span(definition.name),
        );
        transitions.push({ from, action, to: register(next) });
      };
      if (state.kind === 'sequence') {
        for (const { action, to } of sequenceSteps.get(state.graph)![state.state]) add(action, insert(state.graph, to, state.next));
      } else if (state.kind === 'normal') {
        let step = 0;
        for (const branch of state.choice.branches) {
          if (branch.guard && !expressions.truth(branch.guard, state.env)) continue;
          for (const { text, env } of expressions.labels(branch.action, state.env)) {
            add(text, destination(branch.next, env, `edge:${from}:${step++}`));
          }
        }
        if (state.accepting) add(state.accepting, state);
      }
    }
    if (definition.additions) for (const action of this.actions(definition.additions, params)) alphabet.add(action);
    return { name, initial: 0, states, transitions, alphabet: [...alphabet].sort() };
  }

  private actions(label: Parameters<Expressions['labels']>[0], env: Environment): string[] {
    const actions = new Set<string>();
    for (const { text } of this.expressions.labels(label, env)) {
      this.control.step();
      actions.add(text);
    }
    return [...actions];
  }

  private relabelRules(rules: readonly Relabel[], env: Environment, result = new Map<string, Set<string>>()): Map<string, Set<string>> {
    for (const rule of rules) {
      if (rule.kind === 'forall') {
        for (const match of this.expressions.iterate(rule.domains, env)) this.relabelRules(rule.rules, match.env, result);
      } else {
        for (const replacement of this.expressions.labels(rule.to, env)) {
          for (const old of this.actions(rule.from, replacement.env)) {
            const replacements = result.get(old) ?? new Set<string>();
            replacements.add(replacement.text);
            result.set(old, replacements);
          }
        }
      }
    }
    return result;
  }

  private relabeler(rules: readonly Relabel[], env: Environment): (action: string) => string[] {
    const replacements = this.relabelRules(rules, env);
    return action => {
      let prefix = action;
      while (true) {
        const labels = replacements.get(prefix);
        if (labels) return Array.from(labels, label => label + action.slice(prefix.length));
        const end = prefix.lastIndexOf('.');
        if (end === -1) return [action];
        prefix = prefix.slice(0, end);
      }
    };
  }

  private modify(graph: Lts, modifiers: AlphabetModifiers, env: Environment): Lts {
    if (modifiers.relabel) graph = changeActions(graph, this.relabeler(modifiers.relabel, env));
    if (modifiers.visibility) {
      const { labels, expose } = modifiers.visibility;
      const selected = this.actions(labels, env);
      graph = changeActions(graph, action => selected.some(label => matches(action, label)) === expose ? [action] : [TAU]);
    }
    return reachable(graph, this.control);
  }

  private applyFlags(graph: Lts, definition: Definition): Lts {
    const compound = definition.kind === 'composite';
    if (definition.flags.has('deterministic') || compound && definition.flags.has('property')) {
      graph = determinize(graph, this.control, this.maxStates, this.maxTransitions);
    } else if (definition.flags.has('minimal')) {
      graph = compound
        ? minimize(graph, this.control, this.maxStates, this.maxTransitions)
        : minimizeProcess(graph, this.control, this.maxStates, this.maxTransitions);
    }
    if (definition.flags.has('property')) {
      const transitions = [...graph.transitions];
      const states = [...graph.states];
      let error = states.find(state => state.kind === 'error')?.id;
      for (const [from, edges] of outgoing(graph).entries()) {
        if (states[from].kind === 'error') continue;
        const available = new Set(edges.map(edge => edge.action));
        if (available.size !== edges.length || available.has(TAU)) throw new FspError('Property processes must be deterministic and have no internal actions', definition.name);
        for (const action of graph.alphabet) {
          if (available.has(action)) continue;
          if (error === undefined) {
            error = states.length;
            states.push({ id: error, kind: 'error' });
          }
          this.control.ensureTransitions(
            transitions.length + 1, this.maxTransitions,
            `Property process exceeds the ${this.maxTransitions}-transition limit`, span(definition.name),
          );
          transitions.push({ from, action, to: error });
        }
      }
      graph = reachable({ ...graph, states, transitions });
    }
    return graph;
  }

  private composite(expression: CompositeExpr, env: Environment): readonly Lts[] {
    if (expression.kind === 'if') {
      const branch = this.expressions.truth(expression.condition, env) ? expression.yes : expression.no;
      return branch ? this.composite(branch, env) : [];
    }
    if (expression.kind === 'forall') {
      const graphs: Lts[] = [];
      for (const binding of this.expressions.iterate(expression.domains, env)) {
        this.control.step(span(expression.domains[0].token));
        graphs.push(...this.composite(expression.body, binding.env));
        this.control.ensureStates(graphs.length, this.maxStates, `Composition exceeds the ${this.maxStates}-process limit`, span(expression.domains[0].token));
      }
      return graphs;
    }
    const direct = (bindings: Environment) => expression.kind === 'group'
      ? expression.children.flatMap(child => this.composite(child, bindings)) : this.resolve(expression, bindings);
    let graphs: readonly Lts[] = expression.prefix
      ? Array.from(this.expressions.labels(expression.prefix, env), ({ text, env: bindings }) =>
        direct(bindings).map(graph => changeActions(graph, action => [`${text}.${action}`]))).flat()
      : direct(env);
    if (expression.access) {
      const accessors = this.actions(expression.access, env);
      graphs = graphs.map(graph => changeActions(graph, action => accessors.map(prefix => `${prefix}.${action}`)));
    }
    if (expression.relabel) {
      const change = this.relabeler(expression.relabel, env);
      if (expression.kind === 'call' && graphs.length > 1) {
        const owners = new Map<string, string>();
        const collision = [...new Set(graphs.flatMap(graph => graph.alphabet))].some(action => change(action).some(label => {
          const owner = owners.get(label);
          owners.set(label, action);
          return owner !== undefined && owner !== action;
        }));
        if (collision) graphs = [this.product(expression.name.text, graphs, expression.name)];
      }
      graphs = graphs.map(graph => reachable(changeActions(graph, change), this.control));
    }
    return graphs;
  }

  private product(name: string, components: readonly Lts[], marker: Token, priority?: { labels: readonly string[]; high: boolean }): Lts {
    const graphs = materializeConstraints(components);
    const states: State[] = [];
    const transitions: Transition[] = [];
    const tuples: number[][] = [];
    const ids = new Map<string, number>();
    const edges = graphs.map(graph => outgoing(graph).map(list => {
      const actions = new Map<string, number[]>();
      for (const edge of list) {
        const targets = actions.get(edge.action) ?? [];
        targets.push(edge.to);
        actions.set(edge.action, targets);
      }
      return actions;
    }));
    const participants = new Map<string, number[]>();
    for (const [index, graph] of graphs.entries()) {
      for (const action of graph.alphabet) {
        // Constraint implementation labels (including prefixed wildcards) never synchronize or escape.
        if (syntheticConstraintAction(action)) continue;
        const members = participants.get(action) ?? [];
        members.push(index);
        participants.set(action, members);
      }
    }
    const alphabet = [...participants.keys()].sort();
    const terminates = graphs.map(graph => graph.states.some(state => state.kind === 'end'));
    const terminatingAlphabet = new Set(graphs.flatMap((graph, index) => terminates[index] ? graph.alphabet : []));
    const canTerminate = terminates.some(Boolean) && graphs.every((graph, index) =>
      terminates[index] || graph.alphabet.every(action => terminatingAlphabet.has(action)));
    const add = (from: number, action: string, to: number) => {
      this.control.step(span(marker));
      this.control.ensureTransitions(
        transitions.length + 1, this.maxTransitions,
        `Composition exceeds the ${this.maxTransitions}-transition limit`, span(marker),
      );
      transitions.push({ from, action, to });
    };
    const register = (tuple: number[]): number => {
      const kind = tuple.some((id, index) => graphs[index].states[id].kind === 'error') ? 'error'
        : canTerminate && tuple.every((id, index) => !terminates[index] || graphs[index].states[id].kind === 'end') ? 'end' : 'normal';
      const key = kind === 'error' ? 'error' : tuple.join(',');
      const present = ids.get(key);
      if (present !== undefined) return present;
      this.control.ensureStates(states.length + 1, this.maxStates, `Composition exceeds the ${this.maxStates}-state limit`, span(marker));
      const id = states.length;
      tuples.push(tuple);
      states.push({ id, kind });
      ids.set(key, id);
      return id;
    };
    register(graphs.map(graph => graph.initial));
    for (const [from, tuple] of tuples.entries()) {
      this.control.checkCancellation(span(marker));
      if (states[from].kind === 'error') continue;
      const active = tuple.map((state, index) => edges[index][state]);
      const candidates = new Set(active.flatMap(actions => [...actions.keys()]));
      const enabled = [...candidates].filter(action => !syntheticConstraintAction(action)
        && (action === TAU || participants.get(action)!.every(index => active[index].has(action))));
      const isHigh = (action: string) => action.startsWith('@') || (action === TAU ? !priority?.high :
        priority!.labels.some(label => matches(action, label)) === priority!.high);
      const chosen = priority && enabled.some(action => !action.startsWith('@') && isHigh(action)) ? enabled.filter(isHigh) : enabled;
      const synchronized = (action: string): number[][] => {
        let result = [tuple];
        for (const index of participants.get(action)!) {
          const next: number[][] = [];
          for (const base of result) {
            for (const to of active[index].get(action)!) {
              const successor = [...base];
              successor[index] = to;
              next.push(successor);
            }
          }
          result = next;
        }
        return result;
      };
      if (chosen.length && states[from].kind === 'end') states[from] = { id: from, kind: 'normal' };
      for (const action of chosen) {
        if (action === TAU) {
          for (const [index, local] of active.entries()) {
            for (const to of local.get(TAU) ?? []) {
              const next = [...tuple];
              next[index] = to;
              add(from, action, register(next));
            }
          }
          continue;
        }
        for (const next of synchronized(action)) add(from, action, register(next));
      }
    }
    const end = states.find(state => state.kind === 'end')?.id;
    const merged = end === undefined || !states.some(state => state.kind === 'end' && state.id !== end) ? transitions
      : transitions.map(edge => states[edge.to].kind === 'end' ? { ...edge, to: end } : edge);
    return reachable({ name, initial: 0, alphabet, states, transitions: merged }, this.control);
  }
}
