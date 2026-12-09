import type { OperationResult, SourceSpan } from './diagnostics.js';
import { Expressions } from './expressions.js';
import type { Environment } from './expressions.js';
import { DEFAULT_MAX_STEPS, ResourceFailure, WorkBudget, validCancellation, validLimit } from './resources.js';
import { FspError, parse } from './syntax.js';
import { stringLiteral } from './aut.js';
import type { AnimationDefinition, MenuDefinition, Program, Relabel, Token, TopLevelDeclaration } from './syntax.js';

export interface RunMenuMapping {
  /** SceneBeans/control name after classic relation inversion and composition relabelling. */
  readonly from: string;
  /** Concrete FSP action label. */
  readonly to: string;
}

export interface RunMenuPart {
  readonly name: string;
  readonly span: SourceSpan;
}

interface RunMenuBase {
  readonly name: string;
  readonly span: SourceSpan;
  readonly nameSpan: SourceSpan;
  readonly enabled: boolean;
}

export interface RunMenu extends RunMenuBase {
  readonly kind: 'menu';
  readonly alphabet: readonly string[];
  readonly actions: null;
  readonly controls: null;
}

export interface RunAnimation extends RunMenuBase {
  readonly kind: 'animation';
  readonly scene: string;
  readonly sceneSpan: SourceSpan;
  readonly target?: string;
  readonly targetSpan?: SourceSpan;
  readonly parts: readonly RunMenuPart[];
  readonly actions: readonly RunMenuMapping[];
  readonly controls: readonly RunMenuMapping[];
}

export type CompiledRunMenu = RunMenu | RunAnimation;

export interface MenuAnalysis {
  readonly source: string;
  readonly target?: string;
  readonly menus: readonly CompiledRunMenu[];
}

export interface MenuAnalysisOptions {
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

const emptyEnv: Environment = new Map();
const span = (token: Token): SourceSpan => ({ offset: token.offset, length: token.text.length });

interface Entry extends RunMenuMapping {}

class Relations {
  static add(entries: Entry[], from: string, to: string): void {
    if (!entries.some(entry => entry.from === from && entry.to === to)) entries.push({ from, to });
  }

  static union(target: Entry[], additions: readonly Entry[]): void {
    for (const entry of additions) this.add(target, entry.from, entry.to);
  }

  static inverse(entries: readonly Entry[]): Entry[] {
    const result: Entry[] = [];
    for (const entry of entries) this.add(result, entry.to, entry.from);
    return result;
  }

  static relabel(entries: readonly Entry[], rules: readonly Entry[]): Entry[] {
    const result: Entry[] = [];
    for (const entry of entries) {
      let prefix = entry.from;
      let replacements: readonly string[] = [];
      while (true) {
        const matches = rules.filter(rule => rule.from === prefix).map(rule => rule.to);
        if (matches.length) {
          replacements = matches;
          break;
        }
        const end = prefix.lastIndexOf('.');
        if (end === -1) break;
        prefix = prefix.slice(0, end);
      }
      if (!replacements.length) {
        this.add(result, entry.from, entry.to);
        continue;
      }
      // Classic Relation.relabel replaces exact keys but retains the original entry for a
      // dotted-prefix match while adding the relabelled entry.
      if (prefix !== entry.from) this.add(result, entry.from, entry.to);
      const suffix = entry.from.slice(prefix.length);
      for (const replacement of replacements) this.add(result, replacement + suffix, entry.to);
    }
    return result;
  }
}

function declarationSpans(program: Program): Map<object, TopLevelDeclaration> {
  return new Map(program.declarations.flatMap(declaration =>
    declaration.kind === 'unsupported' && (declaration.construct === 'menu' || declaration.construct === 'animation')
      ? [[declaration.value, declaration] as const] : []));
}

/** Expand declarations to classic RunMenu-shaped data without changing any process graph. */
export function compileMenus(program: Program, target: string | undefined, control = new WorkBudget('Menu compilation')): CompiledRunMenu[] {
  if (!program.menus?.size) return [];
  const expressions = new Expressions(program);
  const locations = declarationSpans(program);
  const cache = new Map<string, { actions: Entry[]; controls: Entry[] }>();
  const pending: string[] = [];

  const rules = (definitions: readonly Relabel[] | undefined): Entry[] => {
    const result: Entry[] = [];
    if (!definitions) return result;
    const visit = (items: readonly Relabel[], env: Environment) => {
      for (const rule of items) {
        control.step();
        if (rule.kind === 'forall') {
          for (const binding of expressions.iterate(rule.domains, env)) visit(rule.rules, binding.env);
          continue;
        }
        for (const replacement of expressions.labels(rule.to, env)) {
          for (const old of expressions.labels(rule.from, replacement.env)) {
            Relations.add(result, old.text, replacement.text);
          }
        }
      }
    };
    visit(definitions, emptyEnv);
    return result;
  };

  const animation = (definition: AnimationDefinition): { actions: Entry[]; controls: Entry[] } => {
    const cached = cache.get(definition.name.text);
    if (cached) return { actions: cached.actions.map(entry => ({ ...entry })), controls: cached.controls.map(entry => ({ ...entry })) };
    if (pending.includes(definition.name.text)) {
      const cycle = [...pending.slice(pending.indexOf(definition.name.text)), definition.name.text].join(' -> ');
      throw new FspError(`Recursive animation composition '${cycle}'`, definition.name);
    }
    pending.push(definition.name.text);
    try {
      const actions = Relations.inverse(rules(definition.actions));
      const controls = Relations.inverse(rules(definition.controls));
      for (const part of definition.parts) {
        control.step(span(part.name));
        const included = program.menus?.get(part.name.text);
        if (!included) throw new FspError(`Animation not found: ${part.name.text}`, part.name);
        if (!('scene' in included)) throw new FspError(`Not an animation: ${part.name.text}`, part.name);
        const compiled = animation(included);
        const relabel = part.relabel ? rules(part.relabel) : [];
        Relations.union(actions, part.relabel ? Relations.relabel(compiled.actions, relabel) : compiled.actions);
        Relations.union(controls, part.relabel ? Relations.relabel(compiled.controls, relabel) : compiled.controls);
      }
      cache.set(definition.name.text, { actions: actions.map(entry => ({ ...entry })), controls: controls.map(entry => ({ ...entry })) });
      return { actions, controls };
    } finally {
      pending.pop();
    }
  };

  return [...program.menus.values()].map((definition): CompiledRunMenu => {
    const location = locations.get(definition);
    const start = location?.start ?? definition.name;
    const end = location?.end ?? definition.name;
    const base = {
      name: definition.name.text,
      span: { offset: start.offset, length: end.offset + end.text.length - start.offset },
      nameSpan: span(definition.name),
      enabled: true,
    };
    if (!('scene' in definition)) {
      const alphabet: string[] = [];
      for (const action of expressions.labels(definition.actions, emptyEnv)) {
        control.step();
        if (!alphabet.includes(action.text)) alphabet.push(action.text);
      }
      return { ...base, kind: 'menu', alphabet, actions: null, controls: null };
    }
    const enabled = definition.target === undefined || definition.target.text === target;
    const compiled = animation(definition);
    return {
      ...base,
      kind: 'animation',
      enabled,
      scene: stringLiteral(definition.scene),
      sceneSpan: span(definition.scene),
      ...(definition.target ? { target: definition.target.text, targetSpan: span(definition.target) } : {}),
      parts: definition.parts.map(part => ({ name: part.name.text, span: span(part.name) })),
      actions: compiled.actions,
      controls: compiled.controls,
    };
  });
}

/** Public, graph-independent declaration result; suitable for animation-only FSP documents. */
export function inspectMenus(source: string, target?: string, options: MenuAnalysisOptions = {}): OperationResult<MenuAnalysis> {
  const invalid = typeof source !== 'string' ? 'Menu analysis source must be a string'
    : target !== undefined && typeof target !== 'string' ? 'Menu analysis target must be a string'
      : !validLimit(options.maxSteps) ? 'Menu analysis maxSteps must be a nonnegative safe integer'
        : !validCancellation(options.shouldCancel) ? 'Menu analysis shouldCancel must be a function' : undefined;
  if (invalid) return { ok: false, diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, operation: 'menus' }] };
  const control = new WorkBudget('Menu compilation', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  try {
    const program = parse(source, control);
    const selected = target ?? [...program.definitions.values()].find(definition => definition.kind === 'composite')?.name.text
      ?? program.definitions.keys().next().value as string | undefined;
    return { ok: true, value: { source, target: selected, menus: compileMenus(program, selected, control) } };
  } catch (error) {
    if (error instanceof ResourceFailure) {
      return { ok: false, diagnostics: [{ code: error.code, severity: 'error', message: error.message, span: error.span, operation: 'menus' }] };
    }
    if (!(error instanceof FspError)) throw error;
    return {
      ok: false,
      diagnostics: [{ code: 'invalid-source', severity: 'error', message: error.message, span: span(error.token), operation: 'menus' }],
    };
  }
}

export type { MenuDefinition, AnimationDefinition } from './syntax.js';
