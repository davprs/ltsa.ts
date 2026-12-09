import type { WorkBudget } from './resources.js';
import type { Lts } from './graph.js';

export interface Token {
  readonly text: string;
  readonly kind: 'identifier' | 'number' | 'quoted' | 'string' | 'symbol' | 'eof';
  readonly offset: number;
}

export class FspError extends Error {
  constructor(message: string, readonly token: Token) {
    super(message);
  }
}

export class UnsupportedConstructError extends FspError {
  constructor(readonly construct: string, token: Token) {
    super(`Construct '${construct}' is not supported`, token);
  }
}

export class DuplicateDefinitionError extends FspError {}

export class LexError extends FspError {}

export function lex(source: string, control?: WorkBudget, problems?: FspError[]): Token[] {
  const pattern = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'[A-Za-z_][\w]*|0[xX][a-fA-F\d]+|\d+|[A-Za-z_][\w]*|<->|->|\.\.|\|\||&&|==|!=|<=|>=|<<|>>|::|<>|\[\]|[()[\]{}.,;:=|+*/%\-!~<>&^\\@#?]/y;
  const tokens: Token[] = [];
  while (pattern.lastIndex < source.length) {
    const offset = pattern.lastIndex;
    if (problems && source.startsWith('/*', offset) && source.indexOf('*/', offset + 2) === -1) {
      const text = source.slice(offset);
      control?.step({ offset, length: text.length });
      problems.push(new LexError('Unterminated block comment', { text, kind: 'symbol', offset }));
      pattern.lastIndex = source.length;
      break;
    }
    const match = pattern.exec(source);
    if (!match || source.startsWith('/*', offset) && !match[0].endsWith('*/')) {
      if (problems && source[offset] === '"') {
        const newline = source.slice(offset).search(/[\r\n]/);
        const end = newline === -1 ? source.length : offset + newline;
        const text = source.slice(offset, end);
        control?.step({ offset, length: text.length });
        problems.push(new LexError('Unterminated string literal', { text, kind: 'string', offset }));
        tokens.push({ text, kind: 'string', offset });
        pattern.lastIndex = end;
        continue;
      }
      const text = String.fromCodePoint(source.codePointAt(offset)!);
      const error = new LexError(`Unexpected character ${JSON.stringify(text)}`, { text, kind: 'symbol', offset });
      if (!problems) throw error;
      control?.step({ offset, length: text.length });
      problems.push(error);
      // A failed sticky RegExp resets lastIndex; advance from the failure offset, not from zero.
      pattern.lastIndex = offset + text.length;
      continue;
    }
    const text = match[0];
    control?.step({ offset, length: text.length });
    if (/^\s|^\/[/\*]/.test(text)) continue;
    const kind = /^\d/.test(text) ? 'number'
      : /^[A-Za-z_]/.test(text) ? 'identifier'
      : text.startsWith("'") ? 'quoted'
      : text.startsWith('"') ? 'string' : 'symbol';
    tokens.push({ text, kind, offset });
  }
  control?.checkCancellation({ offset: source.length, length: 0 });
  tokens.push({ text: '', kind: 'eof', offset: source.length });
  return tokens;
}

export function upper(token: Token): boolean {
  return token.kind === 'identifier' && /^[A-Z]/.test(token.text);
}

export type Value = number | string;

export type Expr =
  | { kind: 'literal'; value: Value; token: Token }
  | { kind: 'variable'; token: Token }
  | { kind: 'unary'; token: Token; operand: Expr }
  | { kind: 'binary'; token: Token; left: Expr; right: Expr }
  | { kind: 'labels'; token: Token; label: Label; operation: 'single' | 'size' | 'select'; index?: Expr };

export interface Domain {
  readonly token: Token;
  readonly variable?: string;
  readonly variableToken?: Token;
  /** Named ranges are evaluated in global constant scope, not a caller's parameter scope. */
  readonly global?: boolean;
  readonly lower?: Expr;
  readonly upper?: Expr;
  readonly labels?: Label;
  /** Name token when this domain refers to a previously declared range. */
  readonly reference?: Token;
}

export type LabelPart =
  | { kind: 'text'; token: Token }
  | { kind: 'set'; token: Token; labels: readonly Label[]; except?: Label }
  | { kind: 'domain'; domain: Domain };
export type Label = readonly LabelPart[];

export interface Call {
  readonly name: Token;
  readonly args?: readonly Expr[];
}

export interface Branch {
  readonly guard?: Expr;
  readonly action: Label;
  readonly next: StateExpr;
}

export type StateExpr =
  | { kind: 'reference'; name: Token; indices: readonly Expr[]; sequence: readonly Call[] }
  | { kind: 'choice'; branches: readonly Branch[] }
  | { kind: 'if'; condition: Expr; yes: StateExpr; no?: StateExpr };

export type Relabel =
  | { kind: 'pair'; from: Label; to: Label }
  | { kind: 'forall'; domains: readonly Domain[]; rules: readonly Relabel[] };

export interface AlphabetModifiers {
  readonly additions?: Label;
  readonly relabel?: readonly Relabel[];
  readonly visibility?: { readonly expose: boolean; readonly labels: Label };
}

export interface StateDef {
  readonly name: Token;
  readonly indices?: Label;
  readonly accepting: boolean;
  readonly expression: StateExpr;
}

export type CompositeExpr =
  | { kind: 'if'; condition: Expr; yes: CompositeExpr; no?: CompositeExpr }
  | { kind: 'forall'; domains: readonly Domain[]; body: CompositeExpr }
  | { kind: 'group'; children: readonly CompositeExpr[]; prefix?: Label; access?: Label; relabel?: readonly Relabel[] }
  | ({ kind: 'call'; prefix?: Label; access?: Label; relabel?: readonly Relabel[] } & Call);

export interface DefinitionParameter {
  readonly name: Token;
  readonly value: Expr;
}

interface DefinitionBase extends AlphabetModifiers {
  readonly name: Token;
  readonly parameters: readonly DefinitionParameter[];
  readonly flags: ReadonlySet<string>;
}

export interface ConstraintBody {
  readonly formula: FormulaExpr;
  readonly alphabet?: Label;
}

export interface ConstraintDefinition extends DefinitionBase {
  readonly kind: 'process';
  readonly states: readonly [];
  readonly constraint: ConstraintBody;
  readonly import?: never;
}

export interface ImportDefinition extends DefinitionBase {
  readonly kind: 'process';
  readonly states: readonly [];
  readonly import: { readonly filename: Token; readonly graph?: Lts };
  readonly constraint?: never;
}

export type Definition =
  | (DefinitionBase & { kind: 'process'; states: readonly StateDef[]; constraint?: never; import?: never })
  | ConstraintDefinition
  | ImportDefinition
  | (DefinitionBase & {
    kind: 'composite'; body: CompositeExpr;
    priority?: { readonly high: boolean; readonly labels: Label };
  });

export interface MenuDefinition {
  readonly name: Token;
  readonly actions: Label;
}

export interface AnimationPart {
  readonly name: Token;
  readonly relabel?: readonly Relabel[];
}

export interface AnimationDefinition {
  readonly name: Token;
  readonly scene: Token;
  readonly target?: Token;
  readonly parts: readonly AnimationPart[];
  readonly actions?: readonly Relabel[];
  readonly controls?: readonly Relabel[];
}

export interface ProgressDeclaration {
  readonly name: Token;
  readonly domains: readonly Domain[];
  readonly actions: Label;
  readonly condition?: Label;
}

export type FormulaExpr =
  | { kind: 'atom'; name: Token; indices: readonly Domain[]; action?: Label; rigid?: Expr; arguments?: readonly Expr[] }
  | { kind: 'unary'; operation: '!' | '[]' | '<>' | 'X'; body: FormulaExpr }
  | { kind: 'binary'; operation: string; left: FormulaExpr; right: FormulaExpr }
  | { kind: 'quantifier'; every: boolean; domains: readonly Domain[]; body: FormulaExpr };

export interface FluentDeclaration {
  readonly name: Token;
  readonly domains: readonly Domain[];
  readonly starts: Label;
  readonly ends: Label;
  readonly initially?: Expr;
}

type TopLevelDeclarationBody =
  | { readonly kind: 'constant'; readonly name: Token; readonly value: Expr }
  | { readonly kind: 'range'; readonly name: Token; readonly value: Domain }
  | { readonly kind: 'set'; readonly name: Token; readonly value: Label }
  | { readonly kind: 'definition'; readonly value: Definition }
  | { readonly kind: 'progress'; readonly value: ProgressDeclaration }
  | { readonly kind: 'fluent'; readonly value: FluentDeclaration }
  | { readonly kind: 'assertion'; readonly name: Token; readonly value: FormulaExpr; readonly alphabet?: Label }
  // The editor's legacy discriminator is retained so its read-only exhaustive walkers remain
  // source-compatible. These declarations are fully supported by strict compilation.
  | { readonly kind: 'unsupported'; readonly construct: 'menu'; readonly token: Token; readonly name: Token; readonly value: MenuDefinition }
  | { readonly kind: 'unsupported'; readonly construct: 'animation'; readonly token: Token; readonly name: Token; readonly value: AnimationDefinition }
  | { readonly kind: 'unsupported'; readonly construct: 'constraint'; readonly token: Token; readonly name: Token; readonly value: ConstraintDefinition }
  | { readonly kind: 'unsupported'; readonly construct: 'import'; readonly token: Token; readonly name: Token; readonly value: ImportDefinition };

export type TopLevelDeclaration = { readonly start: Token; readonly end: Token } & TopLevelDeclarationBody;
type PendingTopLevelDeclaration = { readonly start: Token } & TopLevelDeclarationBody;

export interface Program {
  readonly constants: Map<string, Expr>;
  readonly ranges: Map<string, Domain>;
  readonly sets: Map<string, Label>;
  readonly definitions: Map<string, Definition>;
  readonly progress: Map<string, ProgressDeclaration>;
  readonly fluents: Map<string, FluentDeclaration>;
  readonly assertions: Map<string, FormulaExpr>;
  readonly constraints?: Map<string, ConstraintDefinition>;
  readonly imports?: Map<string, ImportDefinition>;
  readonly menus?: Map<string, MenuDefinition | AnimationDefinition>;
  /** Source-ordered declarations, including duplicates and UI declarations for editor analysis. */
  readonly declarations: readonly TopLevelDeclaration[];
}

export interface LanguageSyntax {
  readonly program: Program;
  readonly tokens: readonly Token[];
  readonly problems: readonly FspError[];
}

/** Recovering editor entry point. Strict compilation continues to use parse(). */
export function parseForLanguage(source: string, control?: WorkBudget): LanguageSyntax {
  const problems: FspError[] = [];
  const tokens = lex(source, control, problems);
  const program = new Parser(tokens, source, problems, control).program();
  return { program, tokens, problems };
}

const precedence = new Map([
  ['||', 1], ['&&', 2], ['|', 3], ['^', 4], ['&', 5], ['==', 6], ['!=', 6],
  ['<', 7], ['>', 7], ['<=', 7], ['>=', 7], ['<<', 8], ['>>', 8], ['+', 9], ['-', 9],
  ['*', 10], ['/', 10], ['%', 10],
]);
const keywords = new Set([
  'const', 'range', 'set', 'progress', 'menu', 'animation', 'fluent', 'assert', 'constraint', 'import',
  'if', 'then', 'else', 'when', 'forall', 'exists', 'compose', 'minimal', 'deterministic', 'property', 'initially',
]);
const flags = new Set(['compose', 'minimal', 'deterministic', 'property']);
const formulaPrecedence = new Map([['<->', 1], ['->', 2], ['||', 3], ['&&', 4], ['U', 5], ['W', 5], ['R', 5]]);

export function parse(source: string, control?: WorkBudget): Program {
  return new Parser(lex(source, control)).program();
}

class Parser {
  private cursor = 0;
  private readonly lineStarts?: readonly boolean[];
  private readonly model: Program = {
    constants: new Map(), ranges: new Map(), sets: new Map(), definitions: new Map(), progress: new Map(),
    fluents: new Map(), assertions: new Map(), constraints: new Map(), imports: new Map(), menus: new Map(), declarations: [],
  };

  constructor(
    private readonly tokens: readonly Token[],
    source?: string,
    private readonly problems?: FspError[],
    private readonly control?: WorkBudget,
  ) {
    if (source === undefined) return;
    // Compute declaration-boundary trivia once. Repeatedly slicing each token's line prefix makes
    // recovery quadratic on a malformed long line, even when most tokens cannot start declarations.
    const starts = new Array<boolean>(tokens.length);
    let index = 0;
    let indentOnly = true;
    for (let offset = 0; offset <= source.length; offset++) {
      while (index < tokens.length && tokens[index].offset === offset) starts[index++] = indentOnly;
      if (offset === source.length) break;
      const character = source[offset];
      if (character === '\n') indentOnly = true;
      else if (indentOnly && character !== ' ' && character !== '\t') indentOnly = false;
    }
    this.lineStarts = starts;
  }

  private get current(): Token { return this.tokens[this.cursor]; }

  private take(text: string): boolean {
    if (this.current.text !== text) return false;
    this.cursor++;
    return true;
  }

  private expect(text: string) {
    if (!this.take(text)) throw new FspError(`Expected '${text}'`, this.current);
  }

  private name(): Token {
    const token = this.current;
    if (!upper(token)) throw new FspError('Expected a process, state, or declaration name', token);
    this.cursor++;
    return token;
  }

  private lineStart(index: number): boolean {
    return this.lineStarts?.[index] ?? false;
  }

  private referenceName(): Token {
    if (this.problems && upper(this.current) && this.tokens[this.cursor + 1].text === '=' && this.lineStart(this.cursor)) {
      throw new FspError('Expected a process, state, or declaration name', this.current);
    }
    return this.name();
  }

  private list<T>(read: () => T, delimiter = ','): T[] {
    const items = [read()];
    while (this.take(delimiter)) items.push(read());
    return items;
  }

  private store<T>(map: Map<string, T>, name: Token, value: T, declaration: PendingTopLevelDeclaration) {
    if (map.has(name.text)) {
      const error = new DuplicateDefinitionError(`Duplicate definition '${name.text}'`, name);
      if (!this.problems) throw error;
      this.problems.push(error);
    } else {
      map.set(name.text, value);
    }
    (this.model.declarations as TopLevelDeclaration[]).push({ ...declaration, end: this.tokens[this.cursor - 1] });
  }

  private startsDeclaration(index: number): boolean {
    const token = this.tokens[index];
    if (['const', 'range', 'set', 'progress', 'menu', 'animation', 'constraint', 'import', 'fluent', 'assert'].includes(token.text)) return true;
    if (flags.has(token.text)) return true;
    if (token.text === '||') return upper(this.tokens[index + 1]);
    if (!upper(token)) return false;
    if (['=', '->', ',', '|', '||', ':', ';'].includes(this.tokens[index - 1]?.text)) return this.tokens[index + 1]?.text === '=';
    return true;
  }

  private recover(start: number): void {
    const eof = this.tokens.length - 1;
    if (this.cursor >= eof) {
      this.cursor = eof;
      return;
    }
    if (this.cursor === start) this.cursor++;
    for (let index = this.cursor; index < this.tokens.length; index++) {
      const token = this.tokens[index];
      if (token.kind === 'eof') {
        this.cursor = index;
        return;
      }
      this.control?.step({ offset: token.offset, length: token.text.length });
      if (token.text === '.' && (this.tokens[index + 1].kind === 'eof' || this.startsDeclaration(index + 1))) {
        this.cursor = index + 1;
        return;
      }
      if (index > start && this.startsDeclaration(index) && this.lineStart(index)) {
        this.cursor = index;
        return;
      }
    }
  }

  program(): Program {
    while (this.current.kind !== 'eof') {
      const declaration = this.current;
      const start = this.cursor;
      try {
        switch (declaration.text) {
          case 'const': {
            this.cursor++;
            const name = this.name();
            this.expect('=');
            const value = this.expression(8);
            this.store(this.model.constants, name, value, { start: declaration, kind: 'constant', name, value });
            break;
          }
          case 'range': {
            this.cursor++;
            const name = this.name();
            this.expect('=');
            const lower = this.expression(8);
            this.expect('..');
            const value: Domain = { token: name, lower, upper: this.expression(8) };
            this.store(this.model.ranges, name, value, { start: declaration, kind: 'range', name, value });
            break;
          }
          case 'set': {
            this.cursor++;
            const name = this.name();
            this.expect('=');
            const value = [this.labelSet()];
            this.store(this.model.sets, name, value, { start: declaration, kind: 'set', name, value });
            break;
          }
          case 'progress': {
            this.cursor++;
            const name = this.name();
            const domains = this.domains();
            this.expect('=');
            const condition = this.take('if') ? this.label() : undefined;
            if (condition) this.expect('then');
            const value: ProgressDeclaration = { name, domains, condition, actions: this.label() };
            this.store(this.model.progress, name, value, { start: declaration, kind: 'progress', value });
            break;
          }
          case 'menu': {
            this.cursor++;
            const name = this.name();
            this.expect('=');
            const value: MenuDefinition = { name, actions: this.label() };
            this.store(this.model.menus!, name, value, { start: declaration, kind: 'unsupported', construct: 'menu', token: declaration, name, value });
            break;
          }
          case 'animation': {
            this.cursor++;
            const value = this.animation();
            const { name } = value;
            this.store(this.model.menus!, name, value, { start: declaration, kind: 'unsupported', construct: 'animation', token: declaration, name, value });
            break;
          }
          case 'constraint': {
            this.cursor++;
            const value = this.constraint();
            const { name } = value;
            this.store(this.model.definitions, name, value, { start: declaration, kind: 'unsupported', construct: 'constraint', token: declaration, name, value });
            if (this.model.definitions.get(name.text) === value) this.model.constraints!.set(name.text, value);
            break;
          }
          case 'import': {
            this.cursor++;
            const name = this.name();
            this.expect('=');
            if (this.current.kind !== 'string') throw new FspError('Expected a quoted AUT filename', this.current);
            const filename = this.tokens[this.cursor++];
            const value: ImportDefinition = {
              kind: 'process', name, parameters: [], flags: new Set(), states: [], import: { filename },
            };
            this.store(this.model.definitions, name, value, { start: declaration, kind: 'unsupported', construct: 'import', token: declaration, name, value });
            if (this.model.definitions.get(name.text) === value) this.model.imports!.set(name.text, value);
            break;
          }
          case 'fluent': {
            this.cursor++;
            const name = this.name();
            const domains = this.domains();
            this.expect('=');
            this.expect('<');
            const starts = this.label();
            this.expect(',');
            const ends = this.label();
            this.expect('>');
            const initially = this.take('initially') ? this.expression(9) : undefined;
            const value: FluentDeclaration = { name, domains, starts, ends, initially };
            this.store(this.model.fluents, name, value, { start: declaration, kind: 'fluent', value });
            break;
          }
          case 'assert':
            this.cursor++;
            this.assertion(declaration);
            break;
          default: {
            const value = this.definition();
            this.store(this.model.definitions, value.name, value, { start: declaration, kind: 'definition', value });
          }
        }
      } catch (error) {
        if (!this.problems || !(error instanceof FspError)) throw error;
        this.problems.push(error);
        this.recover(start);
      }
    }
    return this.model;
  }

  private animation(): AnimationDefinition {
    const name = this.name();
    this.expect('=');
    if (this.current.kind !== 'string') throw new FspError('Expected a quoted animation filename', this.current);
    const scene = this.tokens[this.cursor++];
    const target = this.take('target') ? this.name() : undefined;
    const parts: AnimationPart[] = [];
    if (this.take('compose')) {
      this.expect('{');
      parts.push(this.animationPart());
      while (this.take('||')) parts.push(this.animationPart());
      this.expect('}');
    }
    const actions = this.take('actions') ? this.relabels() : undefined;
    const controls = this.take('controls') ? this.relabels() : undefined;
    return { name, scene, target, parts, actions, controls };
  }

  private animationPart(): AnimationPart {
    const name = this.name();
    return { name, relabel: this.take('/') ? this.relabels() : undefined };
  }

  private constraint(): ConstraintDefinition {
    const name = this.name();
    const parameters = this.take('(') ? this.list<DefinitionParameter>(() => {
      const name = this.name();
      this.expect('=');
      return { name, value: this.expression() };
    }) : [];
    if (parameters.length) this.expect(')');
    this.expect('=');
    const formula = this.constraintUnary();
    const alphabet = this.take('+') ? [this.labelSet()] : undefined;
    return {
      kind: 'process', name, parameters, flags: new Set(), states: [], constraint: { formula, alphabet },
    };
  }

  private constraintUnary(): FormulaExpr {
    const token = this.current;
    if (['!', 'X', '<>', '[]'].includes(token.text)) {
      this.cursor++;
      return { kind: 'unary', operation: token.text as '!' | 'X' | '<>' | '[]', body: this.constraintUnary() };
    }
    if (token.text === 'forall' || token.text === 'exists') {
      this.cursor++;
      const domains = this.domains();
      if (!domains.length) throw new FspError('Expected at least one quantifier range', this.current);
      return { kind: 'quantifier', every: token.text === 'forall', domains, body: this.constraintUnary() };
    }
    if (this.take('(')) {
      const formula = this.constraintOr();
      this.expect(')');
      return formula;
    }
    if (this.take('rigid')) {
      return { kind: 'atom', name: token, indices: [], rigid: this.expression() };
    }
    if (upper(token)) {
      this.cursor++;
      const indices = this.domains();
      const args = this.take('(') ? this.list(() => this.expression()) : undefined;
      if (args) this.expect(')');
      return { kind: 'atom', name: token, indices, arguments: args };
    }
    return { kind: 'atom', name: token, indices: [], action: this.label() };
  }

  private constraintAnd(): FormulaExpr {
    let left = this.constraintUnary();
    while (this.take('&&')) left = { kind: 'binary', operation: '&&', left, right: this.constraintUnary() };
    return left;
  }

  private constraintBinary(): FormulaExpr {
    const left = this.constraintAnd();
    if (['U', 'W', '->', '<->'].includes(this.current.text)) {
      const operation = this.tokens[this.cursor++].text;
      return { kind: 'binary', operation, left, right: this.constraintAnd() };
    }
    return left;
  }

  private constraintOr(): FormulaExpr {
    let left = this.constraintBinary();
    while (this.take('||')) left = { kind: 'binary', operation: '||', left, right: this.constraintBinary() };
    return left;
  }

  private assertion(start: Token) {
    const name = this.name();
    this.expect('=');
    const value = this.formula();
    this.store(this.model.assertions, name, value, { start, kind: 'assertion', name, value, alphabet: this.take('+') ? this.label() : undefined });
  }

  private formula(minimum = 1): FormulaExpr {
    let left = this.formulaAtom();
    for (let level = formulaPrecedence.get(this.current.text) ?? 0; level >= minimum; level = formulaPrecedence.get(this.current.text) ?? 0) {
      const operation = this.tokens[this.cursor++].text;
      left = { kind: 'binary', operation, left, right: this.formula(level + (operation === '->' ? 0 : 1)) };
    }
    return left;
  }

  private formulaAtom(): FormulaExpr {
    const token = this.current;
    switch (token.text) {
      case '!': case '<>': case '[]': case 'X':
        this.cursor++;
        return { kind: 'unary', operation: token.text, body: this.formulaAtom() };
      case 'forall': case 'exists':
        this.cursor++;
        return { kind: 'quantifier', every: token.text === 'forall', domains: this.domains(), body: this.formulaAtom() };
      case '(': {
        this.cursor++;
        const together = this.formula();
        this.expect(')');
        return together;
      }
      default:
        if (upper(token)) {
          this.cursor++;
          return { kind: 'atom', name: token, indices: this.domains() };
        }
        return { kind: 'atom', name: token, indices: [], action: this.label() };
    }
  }

  private definition(): Definition {
    const modifiers = new Set<string>();
    while (flags.has(this.current.text)) modifiers.add(this.tokens[this.cursor++].text);
    const composite = this.take('||');
    const name = this.name();
    const parameters = this.take('(') ? this.list(() => {
      const name = this.name();
      this.expect('=');
      return { name, value: this.expression() };
    }) : [];
    if (parameters.length) this.expect(')');
    const base = { name, parameters, flags: modifiers };
    if (composite) {
      this.expect('=');
      const body = this.composite();
      const high = this.take('<<');
      const priority = high || this.take('>>') ? { high, labels: this.label() } : undefined;
      const visibility = this.visibility();
      this.expect('.');
      return { ...base, kind: 'composite', body, priority, visibility };
    }
    const states = [this.stateDefinition(name)];
    while (this.take(',')) states.push(this.stateDefinition(this.name()));
    const additions = this.take('+') ? [this.labelSet(false)] : undefined;
    const relabel = this.take('/') ? this.relabels() : undefined;
    const visibility = this.visibility();
    this.expect('.');
    return { ...base, kind: 'process', states, additions, relabel, visibility };
  }

  private visibility(): AlphabetModifiers['visibility'] {
    const expose = this.take('@');
    if (!expose && !this.take('\\')) return;
    return { expose, labels: this.label() };
  }

  private relabels(): Relabel[] {
    this.expect('{');
    const rules = this.list<Relabel>(() => {
      if (this.take('forall')) {
        const domains = this.domains();
        if (!domains.length) throw new FspError('Expected at least one relabel range', this.current);
        return { kind: 'forall', domains, rules: this.relabels() };
      }
      const to = this.label();
      this.expect('/');
      return { kind: 'pair', to, from: this.label() };
    });
    this.expect('}');
    return rules;
  }

  private stateDefinition(name: Token): StateDef {
    const accepting = this.take('@');
    const indices = this.take('.') || this.current.text === '[' ? this.label() : undefined;
    this.expect('=');
    return { name, accepting, indices, expression: this.state() };
  }

  private state(): StateExpr {
    if (this.take('if')) {
      const condition = this.expression();
      this.expect('then');
      const yes = this.state();
      return { kind: 'if', condition, yes, no: this.take('else') ? this.state() : undefined };
    }
    if (this.take('(')) {
      const branches = this.list(() => this.branch(), '|');
      this.expect(')');
      return { kind: 'choice', branches };
    }
    const sequence: Call[] = [];
    let name = this.referenceName();
    while (this.current.text === '(' || this.current.text === ';') {
      sequence.push({ name, args: this.args() });
      this.expect(';');
      name = this.referenceName();
    }
    const indices = [];
    while (this.take('[')) {
      indices.push(this.expression());
      this.expect(']');
    }
    return { kind: 'reference', name, indices, sequence };
  }

  private branch(): Branch {
    const guard = this.take('when') ? this.expression() : undefined;
    const action = this.label();
    this.expect('->');
    const next = this.startsLabel() ? { kind: 'choice' as const, branches: [this.branch()] } : this.state();
    return { guard, action, next };
  }

  private args(): Expr[] | undefined {
    if (!this.take('(')) return;
    const args = this.list(() => this.expression());
    this.expect(')');
    return args;
  }

  private composite(): CompositeExpr {
    if (this.take('if')) {
      const condition = this.expression();
      this.expect('then');
      const yes = this.composite();
      return { kind: 'if', condition, yes, no: this.take('else') ? this.composite() : undefined };
    }
    if (this.take('forall')) return { kind: 'forall', domains: this.domains(), body: this.composite() };
    let prefix: Label | undefined;
    let access: Label | undefined;
    if (this.startsLabel()) {
      const labels = this.label();
      if (this.take('::')) {
        access = labels;
        if (this.startsLabel()) { prefix = this.label(); this.expect(':'); }
      } else {
        this.expect(':');
        prefix = labels;
      }
    }
    let part: CompositeExpr;
    if (this.take('(')) {
      const children = this.current.text === ')' ? [] : this.list(() => this.composite(), '||');
      this.expect(')');
      part = { kind: 'group', children, prefix, access };
    } else {
      part = { kind: 'call', name: this.referenceName(), args: this.args(), prefix, access };
    }
    return { ...part, relabel: this.take('/') ? this.relabels() : undefined };
  }

  private startsLabel(ahead = 0): boolean {
    const token = this.tokens[this.cursor + ahead];
    return token.text === '{' || token.text === '[' || this.model.sets.has(token.text)
      || token.kind === 'identifier' && !upper(token) && !keywords.has(token.text);
  }

  private label(): Label {
    const parts: LabelPart[] = [];
    do {
      const token = this.current;
      if (token.text === '[') {
        parts.push({ kind: 'domain', domain: this.domain() });
      } else if (token.text === '{' || this.model.sets.has(token.text)) {
        parts.push(this.labelSet());
      } else if (this.startsLabel()) {
        if (token.text === 'tau') throw new FspError("'tau' is reserved for internal actions", token);
        this.cursor++;
        parts.push({ kind: 'text', token });
      } else {
        throw new FspError('Expected an action label', token);
      }
      if (this.current.text === '.' && this.startsLabel(1)) this.cursor++;
      else if (this.current.text !== '[') break;
    } while (true);
    return parts;
  }

  private labelSet(allowDifference = true): LabelPart {
    const token = this.current;
    if (!this.take('{')) {
      const labels = this.model.sets.get(token.text);
      if (!labels) throw new FspError('Expected a set of action labels', token);
      this.cursor++;
      return { kind: 'set', token, labels: [labels], except: allowDifference ? this.setDifference() : undefined };
    }
    if (this.current.text === '}') throw new FspError('Expected a nonempty set of action labels', this.current);
    const labels = this.list(() => this.label());
    this.expect('}');
    return { kind: 'set', token, labels, except: allowDifference ? this.setDifference() : undefined };
  }

  private setDifference(): Label | undefined {
    if (this.current.text === '\\' && (this.tokens[this.cursor + 1].text === '{' || this.model.sets.has(this.tokens[this.cursor + 1].text))) {
      this.cursor++;
      return [this.labelSet()];
    }
  }

  private domains(): Domain[] {
    const domains = [];
    while (this.current.text === '[') domains.push(this.domain());
    return domains;
  }

  private domain(): Domain {
    const token = this.current;
    this.expect('[');
    let variable: string | undefined;
    let variableToken: Token | undefined;
    if (this.current.kind === 'identifier' && !upper(this.current) && this.tokens[this.cursor + 1].text === ':') {
      variableToken = this.tokens[this.cursor];
      variable = variableToken.text;
      this.cursor += 2;
    }
    const named = this.model.ranges.get(this.current.text);
    let body: Omit<Domain, 'token' | 'variable'>;
    if (named) {
      body = { ...named, global: true, reference: this.current };
      this.cursor++;
    } else if (this.current.text === '{' || this.model.sets.has(this.current.text)) {
      body = { labels: [this.labelSet()] };
    } else {
      const lower = this.expression();
      body = { lower, upper: this.take('..') ? this.expression() : undefined };
    }
    this.expect(']');
    return { ...body, token, variable, variableToken };
  }

  private expression(minimum = 1): Expr {
    let left = this.operand();
    for (let level = precedence.get(this.current.text) ?? 0; level >= minimum; level = precedence.get(this.current.text) ?? 0) {
      const token = this.tokens[this.cursor++];
      left = { kind: 'binary', token, left, right: this.expression(level + 1) };
    }
    return left;
  }

  private operand(): Expr {
    if (this.problems && upper(this.current) && this.tokens[this.cursor + 1].text === '=' && this.lineStart(this.cursor)) {
      throw new FspError('Expected an expression', this.current);
    }
    const token = this.tokens[this.cursor++];
    switch (token.text) {
      case '+': case '-': case '!': case '~':
        return { kind: 'unary', token, operand: this.operand() };
      case '(': {
        const expr = this.expression();
        this.expect(')');
        return expr;
      }
      case '#':
        return { kind: 'labels', token, label: this.label(), operation: 'size' };
      case '@': {
        this.expect('(');
        const label = this.label();
        this.expect(',');
        const index = this.expression();
        this.expect(')');
        return { kind: 'labels', token, label, operation: 'select', index };
      }
    }
    if (token.kind === 'number') return { kind: 'literal', token, value: Number(token.text) | 0 };
    if (token.kind === 'quoted') return { kind: 'literal', token, value: token.text.slice(1) };
    if (token.kind === 'identifier' && !keywords.has(token.text)) return { kind: 'variable', token };
    throw new FspError('Expected an expression', token);
  }
}
