import type { Diagnostic, SourceSpan } from '../diagnostics.js';
import { Expressions } from '../expressions.js';
import type { Environment } from '../expressions.js';
import { ResourceFailure, WorkBudget } from '../resources.js';
import {
  DuplicateDefinitionError, FspError, parseForLanguage, UnsupportedConstructError,
} from '../syntax.js';
import type {
  Call, CompositeExpr, Definition, Domain, Expr, FluentDeclaration, FormulaExpr, Label, LabelPart,
  Program, ProgressDeclaration, Relabel, StateDef, StateExpr, Token, TopLevelDeclaration, Value,
} from '../syntax.js';
import { SourcePositions } from './positions.js';
import type { AnalysisOptions, DiagnosticReport, LanguageSymbolKind } from './types.js';

const span = (token: Token): SourceSpan => ({ offset: token.offset, length: token.text.length });
const key = (namespace: string, name: string) => `${namespace}:${name}`;
const builtins = new Set(['STOP', 'END', 'ERROR']);

export interface KeywordDocumentation {
  readonly detail: string;
  readonly documentation: string;
}

export const keywordDocumentation: Readonly<Record<string, KeywordDocumentation>> = Object.freeze({
  const: { detail: 'Constant declaration', documentation: 'Declares a compile-time numeric or action-label constant.' },
  range: { detail: 'Range declaration', documentation: 'Declares a finite integer range for indices and quantification.' },
  set: { detail: 'Action-set declaration', documentation: 'Declares a reusable finite set of action labels.' },
  progress: { detail: 'Progress declaration', documentation: 'Declares a named Progress obligation for an explicit workbench check.' },
  fluent: { detail: 'Fluent declaration', documentation: 'Declares a state proposition from its starting and ending actions.' },
  assert: { detail: 'Assertion declaration', documentation: 'Declares a linear-time temporal assertion for an explicit workbench check.' },
  if: { detail: 'Conditional', documentation: 'Selects a process or composition expression from a static condition.' },
  then: { detail: 'Conditional branch', documentation: 'Introduces the branch used when a static condition is true.' },
  else: { detail: 'Conditional branch', documentation: 'Introduces the optional branch used when a static condition is false.' },
  when: { detail: 'Guard', documentation: 'Enables an action branch only when its guard evaluates to a nonzero value.' },
  forall: { detail: 'Replicated binding', documentation: 'Iterates a composition, relabelling, or formula over finite domains.' },
  exists: { detail: 'Existential quantifier', documentation: 'Forms a finite disjunction over an assertion domain.' },
  compose: { detail: 'Composition modifier', documentation: 'Requests composition at a sequential process boundary.' },
  minimal: { detail: 'Minimization modifier', documentation: 'Requests weak-bisimulation minimization during explicit compilation.' },
  deterministic: { detail: 'Determinization modifier', documentation: 'Requests determinization during explicit compilation.' },
  property: { detail: 'Property modifier', documentation: 'Marks a deterministic safety property process.' },
  initially: { detail: 'Initial fluent value', documentation: 'Sets the initial value of a fluent with a static expression.' },
  STOP: { detail: 'Stopped local state', documentation: 'A local state with no outgoing transitions; it is not successful termination.' },
  END: { detail: 'Successful local state', documentation: 'Marks successful termination and enables sequential composition.' },
  ERROR: { detail: 'Error local state', documentation: 'Explicitly enters the safety-error state.' },
  TRUE: { detail: 'Assertion constant', documentation: 'The always-true assertion proposition.' },
  FALSE: { detail: 'Assertion constant', documentation: 'The always-false assertion proposition.' },
});

interface Scope {
  readonly parent?: Scope;
  readonly owner?: SemanticSymbol;
  readonly names: Map<string, SemanticSymbol>;
  readonly values: Map<string, Value>;
}

interface LabelExpansion {
  readonly text: string;
  readonly env: Environment;
  /** Input environment before this label introduced any nested domain variables. */
  readonly input: Environment;
}

interface LabelWalk {
  readonly scope: Scope;
  readonly environments: readonly Environment[];
  readonly expansions: readonly LabelExpansion[];
}

interface ExpandedState {
  readonly key: string;
  readonly symbol: SemanticSymbol;
  readonly expression: StateExpr;
  readonly env: Environment;
}

interface StateTable {
  readonly byName: ReadonlyMap<string, readonly SemanticSymbol[]>;
  readonly expanded: ReadonlyMap<string, ExpandedState>;
}

export interface Occurrence {
  readonly symbol: SemanticSymbol;
  readonly token: Token;
  readonly declaration: boolean;
}

export interface SemanticSymbol {
  readonly id: number;
  readonly name: string;
  readonly kind: LanguageSymbolKind;
  readonly token: Token;
  readonly detail: string;
  readonly documentation: string;
  readonly parent?: SemanticSymbol;
  readonly declaration: TopLevelDeclaration | StateDef | null;
  readonly occurrences: Occurrence[];
  fullSpan: SourceSpan;
}

export interface ReadySourceAnalysis {
  readonly status: 'ready';
  readonly source: string;
  readonly positions: SourcePositions;
  readonly tokens: readonly Token[];
  readonly program: Program;
  /** False when recovering parsing had a lexical or syntax error; semantic errors do not clear this flag. */
  readonly syntaxValid: boolean;
  readonly symbols: readonly SemanticSymbol[];
  readonly topLevelSymbols: readonly SemanticSymbol[];
  readonly occurrences: ReadonlyMap<string, readonly Occurrence[]>;
  readonly completionScopes: readonly CompletionScope[];
  readonly actions: ReadonlySet<string>;
  readonly report: DiagnosticReport;
}

export interface UnavailableSourceAnalysis {
  readonly status: 'unavailable';
  readonly source: string;
  readonly positions: SourcePositions;
  readonly report: DiagnosticReport;
}

export type SourceAnalysis = ReadySourceAnalysis | UnavailableSourceAnalysis;

function diagnostic(error: FspError): Diagnostic {
  return {
    code: error instanceof UnsupportedConstructError ? 'unsupported-construct' : 'invalid-source',
    severity: 'error',
    message: error.message,
    span: span(error.token),
    ...(error instanceof UnsupportedConstructError ? { construct: error.construct } : {}),
  };
}

function sortDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  const unique = new Map<string, Diagnostic>();
  for (const item of diagnostics) {
    const identity = JSON.stringify([item.code, item.severity, item.message, item.span, item.construct]);
    if (!unique.has(identity)) unique.set(identity, Object.freeze(item));
  }
  return Object.freeze([...unique.values()].sort((left, right) =>
    (left.span?.offset ?? -1) - (right.span?.offset ?? -1)
    || (left.span?.length ?? 0) - (right.span?.length ?? 0)
    || left.severity.localeCompare(right.severity)
    || left.code.localeCompare(right.code)
    || left.message.localeCompare(right.message)));
}

function emptyProgram(): Program {
  return {
    constants: new Map(), ranges: new Map(), sets: new Map(), definitions: new Map(), progress: new Map(),
    fluents: new Map(), assertions: new Map(), declarations: [],
  };
}

function expressionOffsets(expression: Expr): { start: number; end: number } {
  switch (expression.kind) {
    case 'literal': case 'variable': return { start: expression.token.offset, end: expression.token.offset + expression.token.text.length };
    case 'unary': {
      const operand = expressionOffsets(expression.operand);
      return { start: Math.min(expression.token.offset, operand.start), end: Math.max(expression.token.offset + expression.token.text.length, operand.end) };
    }
    case 'binary': {
      const left = expressionOffsets(expression.left);
      const right = expressionOffsets(expression.right);
      return { start: left.start, end: right.end };
    }
    case 'labels': {
      const label = labelOffsets(expression.label);
      const index = expression.index && expressionOffsets(expression.index);
      return {
        start: Math.min(expression.token.offset, label.start, index?.start ?? Infinity),
        end: Math.max(expression.token.offset + expression.token.text.length, label.end, index?.end ?? 0),
      };
    }
  }
}

function domainOffsets(domain: Domain): { start: number; end: number } {
  const offsets = [{ start: domain.token.offset, end: domain.token.offset + domain.token.text.length }];
  if (domain.reference) offsets.push({ start: domain.reference.offset, end: domain.reference.offset + domain.reference.text.length });
  if (domain.variableToken) offsets.push({ start: domain.variableToken.offset, end: domain.variableToken.offset + domain.variableToken.text.length });
  if (!domain.reference) {
    if (domain.lower) offsets.push(expressionOffsets(domain.lower));
    if (domain.upper) offsets.push(expressionOffsets(domain.upper));
    if (domain.labels) offsets.push(labelOffsets(domain.labels));
  }
  return { start: Math.min(...offsets.map(item => item.start)), end: Math.max(...offsets.map(item => item.end)) + 1 };
}

function labelPartOffsets(part: LabelPart): { start: number; end: number } {
  if (part.kind === 'text') return { start: part.token.offset, end: part.token.offset + part.token.text.length };
  if (part.kind === 'domain') return domainOffsets(part.domain);
  const offsets = part.token.text === '{' ? part.labels.map(labelOffsets) : [];
  if (part.except) offsets.push(labelOffsets(part.except));
  offsets.push({ start: part.token.offset, end: part.token.offset + part.token.text.length });
  return { start: Math.min(...offsets.map(item => item.start)), end: Math.max(...offsets.map(item => item.end)) + (part.token.text === '{' ? 1 : 0) };
}

function labelOffsets(label: Label): { start: number; end: number } {
  const offsets = label.map(labelPartOffsets);
  return { start: Math.min(...offsets.map(item => item.start)), end: Math.max(...offsets.map(item => item.end)) };
}

function combineOffsets(...items: readonly { start: number; end: number }[]): { start: number; end: number } {
  if (!items.length) return { start: 0, end: 0 };
  return { start: Math.min(...items.map(item => item.start)), end: Math.max(...items.map(item => item.end)) };
}

function callOffsets(call: Call): { start: number; end: number } {
  return combineOffsets({ start: call.name.offset, end: call.name.offset + call.name.text.length },
    ...(call.args ?? []).map(expressionOffsets));
}

function stateOffsets(expression: StateExpr): { start: number; end: number } {
  switch (expression.kind) {
    case 'reference':
      return combineOffsets({ start: expression.name.offset, end: expression.name.offset + expression.name.text.length },
        ...expression.indices.map(expressionOffsets), ...expression.sequence.map(callOffsets));
    case 'if':
      return combineOffsets(expressionOffsets(expression.condition), stateOffsets(expression.yes),
        ...(expression.no ? [stateOffsets(expression.no)] : []));
    case 'choice':
      return combineOffsets(...expression.branches.flatMap(branch => [
        labelOffsets(branch.action), stateOffsets(branch.next), ...(branch.guard ? [expressionOffsets(branch.guard)] : []),
      ]));
  }
}

function compositeOffsets(expression: CompositeExpr): { start: number; end: number } {
  switch (expression.kind) {
    case 'if':
      return combineOffsets(expressionOffsets(expression.condition), compositeOffsets(expression.yes),
        ...(expression.no ? [compositeOffsets(expression.no)] : []));
    case 'forall':
      return combineOffsets(...expression.domains.map(domainOffsets), compositeOffsets(expression.body));
    case 'group': case 'call': {
      const items = [
        ...(expression.prefix ? [labelOffsets(expression.prefix)] : []),
        ...(expression.access ? [labelOffsets(expression.access)] : []),
        ...(expression.relabel ? relabelOffsets(expression.relabel) : []),
      ];
      return combineOffsets(...items, ...(expression.kind === 'group'
        ? expression.children.map(compositeOffsets) : [callOffsets(expression)]));
    }
  }
}

function relabelOffsets(rules: readonly Relabel[]): { start: number; end: number }[] {
  return rules.map(rule => rule.kind === 'forall'
    ? combineOffsets(...rule.domains.map(domainOffsets), ...relabelOffsets(rule.rules))
    : combineOffsets(labelOffsets(rule.to), labelOffsets(rule.from)));
}

function formulaOffsets(formula: FormulaExpr): { start: number; end: number } {
  switch (formula.kind) {
    case 'atom': return combineOffsets({ start: formula.name.offset, end: formula.name.offset + formula.name.text.length },
      ...formula.indices.map(domainOffsets), ...(formula.action ? [labelOffsets(formula.action)] : []));
    case 'unary': return formulaOffsets(formula.body);
    case 'binary': return combineOffsets(formulaOffsets(formula.left), formulaOffsets(formula.right));
    case 'quantifier': return combineOffsets(...formula.domains.map(domainOffsets), formulaOffsets(formula.body));
  }
}

export interface CompletionScope {
  readonly start: number;
  readonly end: number;
  readonly symbols: readonly SemanticSymbol[];
}

class Binder {
  readonly symbols: SemanticSymbol[] = [];
  readonly topLevelSymbols: SemanticSymbol[] = [];
  readonly actions = new Set<string>();
  readonly diagnostics: Diagnostic[] = [];
  readonly occurrences = new Map<string, Occurrence[]>();
  readonly completionScopes: CompletionScope[] = [];
  readonly globalScope: Scope = { names: new Map(), values: new Map() };
  private readonly expressions = new Expressions(emptyProgram());
  private readonly entrySymbols = new Map<TopLevelDeclaration, SemanticSymbol>();
  private readonly invalidConstants = new Set<string>();
  private readonly expandedFluents = new Map<string, SemanticSymbol>();
  private readonly assertionReferences = new Map<string, { name: string; token: Token }[]>();
  private diagnosticSuppression = 0;

  private get reportsDiagnostics(): boolean {
    return this.checks && this.diagnosticSuppression === 0;
  }

  constructor(
    private readonly source: string,
    private readonly program: Program,
    private readonly checks: boolean,
    private readonly control: WorkBudget,
  ) {}

  analyze(): void {
    for (const declaration of this.program.declarations) this.declareTopLevel(declaration);
    for (const declaration of this.program.declarations) {
      const symbol = this.entrySymbols.get(declaration);
      if (symbol) {
        const start = declaration.start.offset;
        const end = declaration.end.offset + declaration.end.text.length;
        symbol.fullSpan = { offset: start, length: Math.max(symbol.token.offset + symbol.token.text.length - start, end - start) };
      }
    }
    // Strict compilation initializes the complete constant table before expanding any other
    // declaration, but constant expressions themselves still depend only on earlier constants.
    for (const declaration of this.program.declarations) {
      if (declaration.kind !== 'constant') continue;
      this.control.step(span(declaration.start));
      this.walkTopLevel(declaration);
    }
    // Assertion expansion likewise sees the complete fluent table, independently of source order.
    for (const declaration of this.program.declarations) {
      if (declaration.kind !== 'fluent') continue;
      this.control.step(span(declaration.start));
      this.walkTopLevel(declaration);
    }
    for (const declaration of this.program.declarations) {
      if (declaration.kind === 'constant' || declaration.kind === 'fluent') continue;
      this.control.step(span(declaration.start));
      this.walkTopLevel(declaration);
    }
    this.checkAssertionCycles();
  }

  private text(expression: Expr): string {
    const { start, end } = expressionOffsets(expression);
    return this.source.slice(start, end);
  }

  private domainsText(domains: readonly Domain[]): string {
    return domains.map(domain => {
      const { start, end } = domainOffsets(domain);
      return this.source.slice(start, end);
    }).join('');
  }

  private labelText(label: Label): string {
    const { start, end } = labelOffsets(label);
    return this.source.slice(start, end);
  }

  private documentation(kind: LanguageSymbolKind): string {
    const documentation: Record<LanguageSymbolKind, string> = {
      process: 'A sequential FSP process declaration.',
      composite: 'A parallel FSP composition declaration.',
      state: 'A local process state. References resolve within the containing process.',
      constant: 'A compile-time constant in document scope.',
      range: 'A finite range in document scope.',
      set: 'A reusable action set in document scope.',
      progress: 'A named Progress obligation; editing does not run the check.',
      fluent: 'A fluent proposition defined by start and end actions.',
      assertion: 'A named linear-time temporal assertion; editing does not run the check.',
      parameter: 'A process or composition parameter with a static default value.',
      variable: 'A lexically scoped domain or quantifier variable.',
      menu: 'A named set of animation-menu actions.',
      animation: 'Animation scene metadata and explicit action/control mappings.',
      constraint: 'A safety property compiled into a monitor process.',
      import: 'An AUT process resolved only through an explicit host-supplied resolver.',
    };
    return documentation[kind];
  }

  private topLevelSignature(declaration: TopLevelDeclaration): { name: Token; kind: LanguageSymbolKind; detail: string } {
    switch (declaration.kind) {
      case 'constant': return { name: declaration.name, kind: 'constant', detail: `const ${declaration.name.text} = ${this.text(declaration.value)}` };
      case 'range': return {
        name: declaration.name, kind: 'range',
        detail: `range ${declaration.name.text} = ${this.text(declaration.value.lower!)}..${this.text(declaration.value.upper!)}`,
      };
      case 'set': return { name: declaration.name, kind: 'set', detail: `set ${declaration.name.text}` };
      case 'progress': return { name: declaration.value.name, kind: 'progress', detail: `progress ${declaration.value.name.text}${this.domainsText(declaration.value.domains)}` };
      case 'fluent': return { name: declaration.value.name, kind: 'fluent', detail: `fluent ${declaration.value.name.text}${this.domainsText(declaration.value.domains)}` };
      case 'assertion': return { name: declaration.name, kind: 'assertion', detail: `assert ${declaration.name.text}` };
      case 'definition': {
        const definition = declaration.value;
        const parameters = definition.parameters.map(parameter => `${parameter.name.text} = ${this.text(parameter.value)}`).join(', ');
        const prefix = definition.kind === 'composite' ? 'composition' : 'process';
        return {
          name: definition.name,
          kind: definition.kind === 'composite' ? 'composite' : 'process',
          detail: `${prefix} ${definition.name.text}${parameters ? `(${parameters})` : ''}`,
        };
      }
      case 'unsupported':
        switch (declaration.construct) {
          case 'menu': return { name: declaration.name, kind: 'menu', detail: `menu ${declaration.name.text}` };
          case 'animation': return {
            name: declaration.name, kind: 'animation',
            detail: `animation ${declaration.name.text} = ${declaration.value.scene.text}${declaration.value.target ? ` target ${declaration.value.target.text}` : ''}`,
          };
          case 'constraint': return { name: declaration.name, kind: 'constraint', detail: `constraint ${declaration.name.text}` };
          case 'import': return { name: declaration.name, kind: 'import', detail: `import ${declaration.name.text} = ${declaration.value.import.filename.text}` };
        }
    }
  }

  private declareTopLevel(declaration: TopLevelDeclaration): void {
    const signature = this.topLevelSignature(declaration);
    const symbol = this.declare(this.globalScope, signature.name, signature.kind, signature.detail, undefined, declaration);
    this.topLevelSymbols.push(symbol);
    this.entrySymbols.set(declaration, symbol);
  }

  private addOccurrence(symbol: SemanticSymbol, token: Token, declaration: boolean): Occurrence {
    const identity = `${token.offset}:${token.text.length}`;
    const existing = this.occurrences.get(identity) ?? [];
    const previous = symbol.occurrences.find(occurrence => occurrence.token === token && occurrence.declaration === declaration);
    if (previous) return previous;
    const occurrence = { symbol, token, declaration };
    symbol.occurrences.push(occurrence);
    existing.push(occurrence);
    this.occurrences.set(identity, existing);
    return occurrence;
  }

  private declare(
    scope: Scope,
    token: Token,
    kind: LanguageSymbolKind,
    detail: string,
    parent?: SemanticSymbol,
    declaration: TopLevelDeclaration | StateDef | null = null,
    duplicateMessage?: string,
  ): SemanticSymbol {
    const symbol: SemanticSymbol = {
      id: this.symbols.length, name: token.text, kind, token, detail, documentation: this.documentation(kind), parent,
      declaration, occurrences: [], fullSpan: span(token),
    };
    this.symbols.push(symbol);
    this.addOccurrence(symbol, token, true);
    const identity = key(kind === 'parameter' || kind === 'variable' ? 'variable'
      : kind === 'composite' || kind === 'process' || kind === 'constraint' || kind === 'import' ? 'definition'
        : kind === 'animation' ? 'menu' : kind, token.text);
    const previous = scope.names.get(identity);
    if (!previous) scope.names.set(identity, symbol);
    else if (this.checks && duplicateMessage) this.error(duplicateMessage, token);
    return symbol;
  }

  private child(scope: Scope, owner?: SemanticSymbol): Scope {
    return { parent: scope, owner, names: new Map(), values: new Map() };
  }

  private recordCompletionScope(scope: Scope, start: number, end: number): void {
    const symbolCount = this.symbols.length;
    let symbols: readonly SemanticSymbol[] | undefined;
    this.completionScopes.push({
      start,
      end,
      // Diagnostic-only edits must not copy the growing global symbol table into every
      // declaration. Resolve the same point-in-time scope snapshot only if completion selects it.
      get symbols() {
        if (symbols === undefined) {
          const visible = new Map<number, SemanticSymbol>();
          for (let current: Scope | undefined = scope; current; current = current.parent) {
            for (const symbol of current.names.values()) {
              if (symbol.id < symbolCount) visible.set(symbol.id, symbol);
            }
          }
          symbols = [...visible.values()];
        }
        return symbols;
      },
    });
  }

  private resolve(scope: Scope, namespaces: readonly string[], name: string): SemanticSymbol | undefined {
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      for (const namespace of namespaces) {
        const symbol = current.names.get(key(namespace, name));
        if (symbol) return symbol;
      }
    }
    return undefined;
  }

  private reference(scope: Scope, namespaces: readonly string[], token: Token, unknown?: string): SemanticSymbol | undefined {
    this.control.step(span(token));
    const symbol = this.resolve(scope, namespaces, token.text);
    if (symbol) this.addOccurrence(symbol, token, false);
    else if (unknown && this.checks) this.error(unknown, token);
    return symbol;
  }

  private error(message: string, token: Token): void {
    if (this.reportsDiagnostics) this.diagnostics.push({ code: 'invalid-source', severity: 'error', message, span: span(token) });
  }

  private environment(scope: Scope): Environment {
    const values = new Map<string, Value>();
    const chain: Scope[] = [];
    for (let current: Scope | undefined = scope; current; current = current.parent) chain.push(current);
    for (const current of chain.reverse()) for (const [name, value] of current.values) values.set(name, value);
    return values;
  }

  private suppressEvaluation(error: FspError, scope: Scope, environment: Environment): boolean {
    const match = /^Unknown constant or variable '(.+)'$/.exec(error.message);
    if (!match) return false;
    if (this.invalidConstants.has(match[1])) return true;
    const variable = this.resolve(scope, ['variable'], match[1]);
    return variable !== undefined && !environment.has(match[1]);
  }

  private evaluate(expression: Expr, scope: Scope, environment: Environment, truth: false): Value | undefined;
  private evaluate(expression: Expr, scope: Scope, environment: Environment, truth: true): boolean | undefined;
  private evaluate(expression: Expr, scope: Scope, environment: Environment, truth: boolean): Value | boolean | undefined {
    if (!this.checks) return undefined;
    this.control.step(span(expression.token));
    try {
      return truth ? this.expressions.truth(expression, environment) : this.expressions.value(expression, environment);
    } catch (error) {
      if (!(error instanceof FspError)) throw error;
      if (!this.suppressEvaluation(error, scope, environment)) this.error(error.message, error.token);
      return undefined;
    }
  }

  private value(expression: Expr, scope: Scope): Value | undefined {
    return this.evaluate(expression, scope, this.environment(scope), false);
  }

  private values(expression: Expr, scope: Scope, environments: readonly Environment[]): readonly (Value | undefined)[] {
    return environments.map(environment => this.evaluate(expression, scope, environment, false));
  }

  private condition(expression: Expr, scope: Scope, environments?: readonly Environment[]): readonly (boolean | undefined)[] {
    this.walkExpression(expression, scope);
    const inputs = environments ?? [this.environment(scope)];
    return inputs.map(environment => this.evaluate(expression, scope, environment, true));
  }

  private expand(label: Label, scope: Scope, collect: boolean, environments: readonly Environment[]): readonly LabelExpansion[] | undefined {
    if (!this.checks) return undefined;
    const result: LabelExpansion[] = [];
    for (const environment of environments) {
      try {
        for (const item of this.expressions.labels(label, environment)) {
          this.control.step();
          result.push({ ...item, input: environment });
          if (collect && item.text !== 'tau') this.actions.add(item.text);
        }
      } catch (error) {
        if (!(error instanceof FspError)) throw error;
        if (!this.suppressEvaluation(error, scope, environment)) this.error(error.message, error.token);
        return undefined;
      }
    }
    return result;
  }

  private labels(label: Label, scope: Scope, collect: boolean): ReadonlySet<string> | undefined {
    const expansions = this.expand(label, scope, collect, [this.environment(scope)]);
    return expansions && new Set(expansions.map(item => item.text));
  }

  private expandDomains(
    domains: readonly Domain[],
    scope: Scope,
    environments?: readonly Environment[],
  ): readonly LabelExpansion[] | undefined {
    return this.expand(domains.map(domain => ({ kind: 'domain', domain })), scope, false,
      environments ?? [this.environment(scope)]);
  }

  private expression(expression: Expr, scope: Scope, environments?: readonly Environment[]): void {
    this.walkExpression(expression, scope);
    this.values(expression, scope, environments ?? [this.environment(scope)]);
  }

  private walkExpression(expression: Expr, scope: Scope): void {
    this.control.step(span(expression.token));
    switch (expression.kind) {
      case 'literal': return;
      case 'variable':
        this.reference(scope, ['variable', 'constant'], expression.token, `Unknown constant or variable '${expression.token.text}'`);
        return;
      case 'unary': this.walkExpression(expression.operand, scope); return;
      case 'binary':
        this.walkExpression(expression.left, scope);
        this.walkExpression(expression.right, scope);
        return;
      case 'labels':
        this.walkLabel(expression.label, scope, true, false);
        if (expression.index) this.walkExpression(expression.index, scope);
        return;
    }
  }

  private walkDomain(domain: Domain, scope: Scope): void {
    this.control.step(span(domain.token));
    if (domain.reference) {
      this.reference(scope, ['range'], domain.reference, `Unknown range '${domain.reference.text}'`);
    } else {
      if (domain.labels) this.walkLabel(domain.labels, scope, true, false);
      if (domain.lower) this.walkExpression(domain.lower, scope);
      if (domain.upper) this.walkExpression(domain.upper, scope);
    }
    if (domain.variable && domain.variableToken) {
      const previous = this.resolve(scope, ['variable'], domain.variable);
      if (previous) this.error(`Duplicate variable '${domain.variable}'`, domain.variableToken);
      const detail = `variable ${domain.variable}: ${this.domainsText([domain])}`;
      this.declare(scope, domain.variableToken, 'variable', detail, scope.owner);
    }
  }

  private walkDomains(domains: readonly Domain[], scope: Scope): void {
    for (const domain of domains) this.walkDomain(domain, scope);
  }

  private walkLabel(
    label: Label,
    scope: Scope,
    collect: boolean,
    evaluate: boolean,
    environments?: readonly Environment[],
  ): LabelWalk {
    const current = this.child(scope, scope.owner);
    const inputs = environments ?? [this.environment(scope)];
    const expansions = evaluate ? this.expand(label, current, collect, inputs) : undefined;
    for (const part of label) {
      this.control.step(span(part.kind === 'domain' ? part.domain.token : part.token));
      if (part.kind === 'text') {
        if (collect && part.token.text !== 'tau') this.actions.add(part.token.text);
      } else if (part.kind === 'domain') {
        this.walkDomain(part.domain, current);
      } else if (part.token.text === '{') {
        for (const member of part.labels) this.walkLabel(member, current, collect, false);
        if (part.except) this.walkLabel(part.except, current, collect, false);
      } else {
        this.reference(current, ['set'], part.token, `Unknown action set '${part.token.text}'`);
      }
    }
    return {
      scope: current,
      environments: evaluate ? expansions?.map(item => item.env) ?? [] : inputs,
      expansions: expansions ?? [],
    };
  }

  private walkRelabels(rules: readonly Relabel[], scope: Scope, environments?: readonly Environment[]): void {
    const inputs = environments ?? [this.environment(scope)];
    for (const rule of rules) {
      if (rule.kind === 'forall') {
        const current = this.child(scope, scope.owner);
        this.walkDomains(rule.domains, current);
        const expansions = this.expandDomains(rule.domains, current, inputs);
        const extent = combineOffsets(...rule.domains.map(domainOffsets), ...relabelOffsets(rule.rules));
        this.recordCompletionScope(current, extent.start, extent.end);
        this.walkRelabels(rule.rules, current, expansions?.map(item => item.env) ?? []);
      } else {
        const replacements = this.walkLabel(rule.to, scope, true, true, inputs);
        this.walkLabel(rule.from, replacements.scope, true, true, replacements.environments);
      }
    }
  }

  private walkModifiers(definition: Definition, scope: Scope, environments?: readonly Environment[]): void {
    if (definition.additions) this.walkLabel(definition.additions, scope, true, true, environments);
    if (definition.relabel) this.walkRelabels(definition.relabel, scope, environments);
    if (definition.visibility) this.walkLabel(definition.visibility.labels, scope, true, true, environments);
  }

  private walkCall(call: Call, scope: Scope, environments?: readonly Environment[]): void {
    const definition = this.reference(scope, ['definition'], call.name, `Unknown process '${call.name.text}'`);
    for (const argument of call.args ?? []) this.expression(argument, scope, environments);
    if (definition && call.args && definition.declaration && 'kind' in definition.declaration && definition.declaration.kind === 'definition') {
      const expected = definition.declaration.value.parameters.length;
      if (call.args.length !== expected) this.error(`Expected ${expected} arguments to '${call.name.text}'`, call.name);
    }
  }

  private walkState(expression: StateExpr, scope: Scope, states: StateTable, environments?: readonly Environment[]): void {
    const inactive = environments?.length === 0;
    if (inactive) this.diagnosticSuppression++;
    try {
      this.walkStateBody(expression, scope, states, environments);
    } finally {
      if (inactive) this.diagnosticSuppression--;
    }
  }

  private walkStateBody(expression: StateExpr, scope: Scope, states: StateTable, environments?: readonly Environment[]): void {
    this.control.step();
    const inputs = environments ?? [this.environment(scope)];
    switch (expression.kind) {
      case 'if': {
        const conditions = this.condition(expression.condition, scope, inputs);
        this.walkState(expression.yes, scope, states, inputs.filter((_, index) => conditions[index] === true));
        if (expression.no) this.walkState(expression.no, scope, states, inputs.filter((_, index) => conditions[index] === false));
        return;
      }
      case 'choice':
        for (const branch of expression.branches) {
          const conditions = branch.guard ? this.condition(branch.guard, scope, inputs) : undefined;
          const enabled = conditions ? inputs.filter((_, index) => conditions[index] === true) : inputs;
          const next = this.walkLabel(branch.action, scope, true, true, enabled);
          const extent = combineOffsets(labelOffsets(branch.action), stateOffsets(branch.next));
          this.recordCompletionScope(next.scope, extent.start, extent.end);
          this.walkState(branch.next, next.scope, states, next.environments);
        }
        return;
      case 'reference': {
        for (const call of expression.sequence) this.walkCall(call, scope, inputs);
        const indices = expression.indices.map(index => {
          this.walkExpression(index, scope);
          return this.values(index, scope, inputs);
        });
        if (builtins.has(expression.name.text) && expression.indices.length === 0) return;
        const candidates = states.byName.get(expression.name.text) ?? [];
        const attachCandidates = () => {
          for (const candidate of candidates) this.addOccurrence(candidate, expression.name, false);
        };
        if (inputs.length === 0) {
          attachCandidates();
          if (candidates.length === 0 && this.reportsDiagnostics) {
            this.diagnostics.push({
              code: 'undefined-state', severity: 'warning',
              message: `Undefined state '${expression.name.text}' is treated as ERROR`, span: span(expression.name),
            });
          }
          return;
        }
        const missing = new Set<string>();
        let indeterminate = false;
        for (let index = 0; index < inputs.length; index++) {
          const values = indices.map(values => values[index]);
          if (values.some(value => value === undefined)) {
            indeterminate = true;
            continue;
          }
          const lookup = [expression.name.text, ...values].join('.');
          const state = states.expanded.get(lookup);
          if (state) this.addOccurrence(state.symbol, expression.name, false);
          else missing.add(lookup);
        }
        if (indeterminate) attachCandidates();
        for (const lookup of missing) {
          if (!this.reportsDiagnostics) continue;
          this.diagnostics.push({
            code: 'undefined-state', severity: 'warning',
            message: `Undefined state '${lookup}' is treated as ERROR`, span: span(expression.name),
          });
        }
        return;
      }
    }
  }

  private checkUnguardedStates(states: ReadonlyMap<string, ExpandedState>): void {
    if (!this.checks) return;
    const edges = new Map<string, { target: string; token: Token }>();
    for (const [key, state] of states) {
      let expression = state.expression;
      while (expression.kind === 'if') {
        this.control.step(span(expression.condition.token));
        let condition: boolean;
        try {
          condition = this.expressions.truth(expression.condition, state.env);
        } catch (error) {
          if (!(error instanceof FspError)) throw error;
          break;
        }
        const next = condition ? expression.yes : expression.no;
        if (!next) break;
        expression = next;
      }
      if (expression.kind !== 'reference' || expression.sequence.length) continue;
      try {
        const target = [expression.name.text, ...expression.indices.map(index => this.expressions.value(index, state.env))].join('.');
        if (states.has(target)) edges.set(key, { target, token: expression.name });
      } catch (error) {
        if (!(error instanceof FspError)) throw error;
      }
    }

    const visited = new Set<string>();
    const pending = new Set<string>();
    for (const root of states.keys()) {
      if (visited.has(root)) continue;
      visited.add(root);
      pending.add(root);
      const stack = [{ key: root, followed: false }];
      while (stack.length) {
        const frame = stack[stack.length - 1];
        if (frame.followed) {
          pending.delete(frame.key);
          stack.pop();
          continue;
        }
        frame.followed = true;
        const edge = edges.get(frame.key);
        if (!edge) continue;
        this.control.step(span(edge.token));
        if (pending.has(edge.target)) {
          this.error(`Unguarded reference to '${edge.target}'`, edge.token);
          return;
        }
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          pending.add(edge.target);
          stack.push({ key: edge.target, followed: false });
        }
      }
    }
  }

  private walkComposite(expression: CompositeExpr, scope: Scope, environments?: readonly Environment[]): void {
    const inactive = environments?.length === 0;
    if (inactive) this.diagnosticSuppression++;
    try {
      this.walkCompositeBody(expression, scope, environments);
    } finally {
      if (inactive) this.diagnosticSuppression--;
    }
  }

  private walkCompositeBody(expression: CompositeExpr, scope: Scope, environments?: readonly Environment[]): void {
    this.control.step();
    const inputs = environments ?? [this.environment(scope)];
    switch (expression.kind) {
      case 'if': {
        const conditions = this.condition(expression.condition, scope, inputs);
        this.walkComposite(expression.yes, scope, inputs.filter((_, index) => conditions[index] === true));
        if (expression.no) this.walkComposite(expression.no, scope, inputs.filter((_, index) => conditions[index] === false));
        return;
      }
      case 'forall': {
        const current = this.child(scope, scope.owner);
        this.walkDomains(expression.domains, current);
        const expansions = this.expandDomains(expression.domains, current, inputs);
        const extent = compositeOffsets(expression.body);
        this.recordCompletionScope(current, extent.start, extent.end);
        this.walkComposite(expression.body, current, expansions?.map(item => item.env) ?? []);
        return;
      }
      case 'group': case 'call': {
        let bodyScope = scope;
        let bodyEnvironments = inputs;
        if (expression.access) this.walkLabel(expression.access, scope, true, true, inputs);
        if (expression.prefix) {
          const prefix = this.walkLabel(expression.prefix, scope, true, true, inputs);
          bodyScope = prefix.scope;
          bodyEnvironments = prefix.environments;
        }
        const extent = compositeOffsets(expression);
        this.recordCompletionScope(bodyScope, extent.start, extent.end);
        if (expression.kind === 'group') {
          for (const child of expression.children) this.walkComposite(child, bodyScope, bodyEnvironments);
        } else {
          this.walkCall(expression, bodyScope, bodyEnvironments);
        }
        if (expression.relabel) this.walkRelabels(expression.relabel, scope, inputs);
        return;
      }
    }
  }

  private walkDefinition(declaration: Extract<TopLevelDeclaration, { kind: 'definition' }>, symbol: SemanticSymbol): void {
    const definition = declaration.value;
    const scope = this.child(this.globalScope, symbol);
    const defaults = new Map<string, Value>();
    for (const parameter of definition.parameters) {
      const value = this.value(parameter.value, this.globalScope);
      this.walkExpression(parameter.value, this.globalScope);
      if (value !== undefined) defaults.set(parameter.name.text, value);
    }
    for (const parameter of definition.parameters) {
      this.declare(scope, parameter.name, 'parameter', `parameter ${parameter.name.text} = ${this.text(parameter.value)}`, symbol, null,
        `Duplicate parameter '${parameter.name.text}'`);
      const value = defaults.get(parameter.name.text);
      if (value !== undefined) scope.values.set(parameter.name.text, value);
    }
    if (definition.kind === 'composite') {
      this.recordCompletionScope(scope, symbol.fullSpan.offset, symbol.fullSpan.offset + symbol.fullSpan.length);
      this.walkComposite(definition.body, scope);
      if (definition.priority) this.walkLabel(definition.priority.labels, scope, true, true);
      this.walkModifiers(definition, scope);
      return;
    }

    const stateSymbols = new Map<StateDef, SemanticSymbol>();
    const byName = new Map<string, SemanticSymbol[]>();
    for (const [index, state] of definition.states.entries()) {
      if (builtins.has(state.name.text)) this.error('Reserved state name', state.name);
      const indices = state.indices ? this.labelText(state.indices) : '';
      const detail = `state ${state.name.text}${indices && !indices.startsWith('[') ? '.' : ''}${indices}`;
      const stateSymbol = this.declare(scope, state.name, 'state', detail, symbol, state);
      stateSymbols.set(state, stateSymbol);
      const overloads = byName.get(state.name.text) ?? [];
      overloads.push(stateSymbol);
      byName.set(state.name.text, overloads);
      stateSymbol.fullSpan = {
        offset: state.name.offset,
        length: Math.max(state.name.text.length, (definition.states[index + 1]?.name.offset ?? symbol.fullSpan.offset + symbol.fullSpan.length) - state.name.offset),
      };
    }
    this.recordCompletionScope(scope, symbol.fullSpan.offset, symbol.fullSpan.offset + symbol.fullSpan.length);

    const expanded = new Map<string, ExpandedState>();
    const prepared: { state: StateDef; scope: Scope; environments: readonly Environment[] }[] = [];
    for (const state of definition.states) {
      const stateSymbol = stateSymbols.get(state)!;
      const baseScope = this.child(scope, stateSymbol);
      let stateScope = baseScope;
      let expansions: readonly LabelExpansion[];
      if (state.indices) {
        const indices = this.walkLabel(state.indices, baseScope, false, true);
        stateScope = indices.scope;
        expansions = indices.expansions;
      } else {
        const environment = this.environment(scope);
        expansions = [{ text: '', env: environment, input: environment }];
      }
      // Overloaded base names are valid; only identical expanded keys are duplicate declarations.
      for (const expansion of expansions) {
        const identity = expansion.text ? `${state.name.text}.${expansion.text}` : state.name.text;
        if (expanded.has(identity)) this.error(`Duplicate state '${identity}'`, state.name);
        else expanded.set(identity, { key: identity, symbol: stateSymbol, expression: state.expression, env: expansion.env });
      }
      prepared.push({ state, scope: stateScope, environments: expansions.map(expansion => expansion.env) });
      this.recordCompletionScope(stateScope, stateSymbol.fullSpan.offset, stateSymbol.fullSpan.offset + stateSymbol.fullSpan.length);
    }
    const states: StateTable = { byName, expanded };
    for (const item of prepared) this.walkState(item.state.expression, item.scope, states, item.environments);
    this.checkUnguardedStates(expanded);
    this.walkModifiers(definition, scope);
  }

  private walkProgress(declaration: ProgressDeclaration, symbol: SemanticSymbol): void {
    const scope = this.child(this.globalScope, symbol);
    this.walkDomains(declaration.domains, scope);
    const expansions = this.expandDomains(declaration.domains, scope);
    const environments = expansions?.map(item => item.env) ?? [];
    this.recordCompletionScope(scope, symbol.fullSpan.offset, symbol.fullSpan.offset + symbol.fullSpan.length);
    if (declaration.condition) this.walkLabel(declaration.condition, scope, true, true, environments);
    this.walkLabel(declaration.actions, scope, true, true, environments);
  }

  private walkFluent(declaration: FluentDeclaration, symbol: SemanticSymbol): void {
    const scope = this.child(this.globalScope, symbol);
    this.walkDomains(declaration.domains, scope);
    const declarations = this.expandDomains(declaration.domains, scope) ?? [];
    const environments = declarations.map(item => item.env);
    this.recordCompletionScope(scope, symbol.fullSpan.offset, symbol.fullSpan.offset + symbol.fullSpan.length);
    const starts = this.walkLabel(declaration.starts, scope, true, true, environments);
    const ends = this.walkLabel(declaration.ends, scope, true, true, environments);
    if (declaration.initially) this.condition(declaration.initially, scope, environments);
    for (const expansion of declarations) {
      const identity = expansion.text ? `${declaration.name.text}.${expansion.text}` : declaration.name.text;
      if (!this.expandedFluents.has(identity)) this.expandedFluents.set(identity, symbol);
      const on = new Set(starts.expansions.filter(item => item.input === expansion.env).map(item => item.text));
      const off = new Set(ends.expansions.filter(item => item.input === expansion.env).map(item => item.text));
      if ([...on].some(action => off.has(action))) {
        this.error(`Fluent '${identity}' has overlapping start and end actions`, declaration.name);
      }
    }
  }

  private walkFormula(formula: FormulaExpr, scope: Scope, environments?: readonly Environment[]): void {
    this.control.step();
    const inputs = environments ?? [this.environment(scope)];
    switch (formula.kind) {
      case 'unary': this.walkFormula(formula.body, scope, inputs); return;
      case 'binary':
        this.walkFormula(formula.left, scope, inputs);
        this.walkFormula(formula.right, scope, inputs);
        return;
      case 'quantifier': {
        const current = this.child(scope, scope.owner);
        this.walkDomains(formula.domains, current);
        const expansions = this.expandDomains(formula.domains, current, inputs);
        const extent = formulaOffsets(formula.body);
        this.recordCompletionScope(current, extent.start, extent.end);
        this.walkFormula(formula.body, current, expansions?.map(item => item.env) ?? []);
        return;
      }
      case 'atom': {
        if (formula.action) {
          this.walkLabel(formula.action, scope, true, true, inputs);
          return;
        }
        const current = this.child(scope, scope.owner);
        this.walkDomains(formula.indices, current);
        if (formula.name.text === 'TRUE' || formula.name.text === 'FALSE') return;
        if (formula.indices.length || this.expandedFluents.has(formula.name.text)) {
          const declared = this.resolve(current, ['fluent'], formula.name.text);
          const expansions = this.expandDomains(formula.indices, current, inputs);
          if (!expansions) {
            if (declared) this.addOccurrence(declared, formula.name, false);
            return;
          }
          if (expansions.length === 0 && declared) this.addOccurrence(declared, formula.name, false);
          for (const expansion of expansions) {
            const identity = expansion.text ? `${formula.name.text}.${expansion.text}` : formula.name.text;
            const fluent = this.expandedFluents.get(identity);
            if (fluent) this.addOccurrence(fluent, formula.name, false);
            else this.error(`Unknown fluent '${identity}'`, formula.name);
          }
        } else {
          const assertion = this.reference(current, ['assertion'], formula.name, `Unknown fluent or assertion '${formula.name.text}'`);
          if (assertion && scope.owner?.kind === 'assertion') {
            const references = this.assertionReferences.get(scope.owner.name) ?? [];
            references.push({ name: assertion.name, token: formula.name });
            this.assertionReferences.set(scope.owner.name, references);
          }
        }
        return;
      }
    }
  }

  private checkAssertionCycles(): void {
    const visited = new Set<string>();
    const pending = new Set<string>();
    const visit = (root: string): void => {
      if (visited.has(root)) return;
      visited.add(root);
      pending.add(root);
      const stack = [{ name: root, index: 0 }];
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const references = this.assertionReferences.get(frame.name) ?? [];
        if (frame.index === references.length) {
          pending.delete(frame.name);
          stack.pop();
          continue;
        }
        const reference = references[frame.index++];
        this.control.step(span(reference.token));
        if (pending.has(reference.name)) {
          this.error(`Recursive assertion '${reference.name}'`, reference.token);
          return;
        }
        if (!visited.has(reference.name)) {
          visited.add(reference.name);
          pending.add(reference.name);
          stack.push({ name: reference.name, index: 0 });
        }
      }
    };
    for (const declaration of this.program.declarations) {
      if (declaration.kind === 'assertion') visit(declaration.name.text);
    }
  }

  private walkTopLevel(declaration: TopLevelDeclaration): void {
    const symbol = this.entrySymbols.get(declaration)!;
    switch (declaration.kind) {
      case 'constant': {
        this.walkExpression(declaration.value, this.globalScope);
        const value = this.value(declaration.value, this.globalScope);
        if (value === undefined) this.invalidConstants.add(declaration.name.text);
        else if (this.program.constants.get(declaration.name.text) === declaration.value) this.expressions.constants.set(declaration.name.text, value);
        return;
      }
      case 'range': {
        this.walkExpression(declaration.value.lower!, this.globalScope);
        this.walkExpression(declaration.value.upper!, this.globalScope);
        this.labels([{ kind: 'domain', domain: declaration.value }], this.globalScope, false);
        return;
      }
      case 'set': this.walkLabel(declaration.value, this.globalScope, true, true); return;
      case 'definition': this.walkDefinition(declaration, symbol); return;
      case 'progress': this.walkProgress(declaration.value, symbol); return;
      case 'fluent': this.walkFluent(declaration.value, symbol); return;
      case 'assertion':
        this.walkFormula(declaration.value, this.child(this.globalScope, symbol));
        if (declaration.alphabet) this.walkLabel(declaration.alphabet, this.globalScope, true, true);
        return;
      case 'unsupported':
        switch (declaration.construct) {
          case 'menu': this.walkLabel(declaration.value.actions, this.globalScope, true, true); return;
          case 'animation': {
            if (declaration.value.target) {
              this.reference(this.globalScope, ['definition'], declaration.value.target,
                `Unknown animation target '${declaration.value.target.text}'`);
            }
            for (const part of declaration.value.parts) {
              const definition = this.resolve(this.globalScope, ['definition'], part.name.text);
              if (definition) this.addOccurrence(definition, part.name, false);
              if (part.relabel) this.walkRelabels(part.relabel, this.globalScope);
            }
            if (declaration.value.actions) this.walkRelabels(declaration.value.actions, this.globalScope);
            if (declaration.value.controls) this.walkRelabels(declaration.value.controls, this.globalScope);
            return;
          }
          case 'constraint':
            this.walkFormula(declaration.value.constraint.formula, this.child(this.globalScope, symbol));
            if (declaration.value.constraint.alphabet) {
              this.walkLabel(declaration.value.constraint.alphabet, this.globalScope, true, true);
            }
            return;
          case 'import': return;
        }
    }
  }
}

function unavailable(source: string, positions: SourcePositions, error: ResourceFailure): SourceAnalysis {
  return {
    status: 'unavailable', source, positions,
    report: {
      status: 'unavailable',
      diagnostics: [{ code: error.code, severity: 'error', message: error.message, span: error.span }],
    },
  };
}

export function analyzeSource(source: string, options: AnalysisOptions = {}): SourceAnalysis {
  const positions = new SourcePositions(source);
  const control = new WorkBudget('Language analysis', options.maxSteps, options.shouldCancel);
  try {
    const syntax = parseForLanguage(source, control);
    const checks = syntax.problems.every(problem => problem instanceof DuplicateDefinitionError || problem instanceof UnsupportedConstructError);
    const binder = new Binder(source, syntax.program, checks, control);
    binder.analyze();
    const diagnostics = sortDiagnostics([...syntax.problems].map(diagnostic).concat(binder.diagnostics));
    const occurrences = new Map<string, readonly Occurrence[]>();
    for (const [identity, values] of binder.occurrences) occurrences.set(identity, Object.freeze([...values]));
    return {
      status: 'ready', source, positions, tokens: syntax.tokens, program: syntax.program, syntaxValid: checks,
      symbols: binder.symbols, topLevelSymbols: binder.topLevelSymbols, occurrences,
      completionScopes: binder.completionScopes, actions: binder.actions,
      report: { status: 'ready', diagnostics },
    };
  } catch (error) {
    if (error instanceof ResourceFailure) return unavailable(source, positions, error);
    if (error instanceof RangeError) {
      return unavailable(source, positions, new ResourceFailure(
        'search-limit', 'Language analysis exceeded the available parser or analysis stack', null,
      ));
    }
    throw error;
  }
}
