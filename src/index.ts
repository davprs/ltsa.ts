import { Compiler } from './compiler.js';
import { AutSyntaxError, parseAUT as parseAutGraph, resolveImports } from './aut.js';
import type { AutResolver } from './aut.js';
import type { Diagnostic, OperationResult } from './diagnostics.js';
import { createGraphDocument, validateGraphDocument } from './graph-document.js';
import type { Lts } from './graph-document.js';
import { projectGraph } from './graph-projection.js';
import { bindCompiledModel } from './model.js';
import type { CompiledModel, CompositionOutcome } from './model.js';
import { compileMenus, inspectMenus } from './menus.js';
import type { CompiledRunMenu } from './menus.js';
import { FspError, parse, UnsupportedConstructError } from './syntax.js';
import { determinize as determinizeGraph, minimize as minimizeGraph } from './transform.js';
import {
  DEFAULT_MAX_STATES, DEFAULT_MAX_STEPS, DEFAULT_MAX_TRANSITIONS, ResourceFailure, WorkBudget, validCancellation, validLimit,
} from './resources.js';

export type { Diagnostic, DiagnosticSeverity, OperationResult, SourceSpan } from './diagnostics.js';
export type { AutResolver, ImportResolutionContext } from './aut.js';
export { exportAUT, exportDOT } from './graph-export.js';
export { TAU } from './graph.js';
export type { State, StateKind } from './graph.js';
export { GRAPH_SCHEMA, GRAPH_VERSION, validateGraphDocument } from './graph-document.js';
export type { GraphProvenance, Lts, Transition } from './graph-document.js';
export { checkAssertion, checkProgress, checkSafety, inspectActionAvoidance, inspectInternalActionCycle } from './verification.js';
export type {
  ActionAvoidanceResult, AssertionCheckOptions, AssertionResult, CheckOptions, CheckStatistics, InternalActionCycleResult,
  ProgressCheckOptions, ProgressObligationResult, ProgressResult, SafetyResult,
} from './verification.js';
export { validateWitness, WITNESS_SCHEMA, WITNESS_VERSION } from './witness.js';
export type {
  ActionAvoidanceWitness, AssertionFormula, AssertionFormulaNode, AssertionProposition, AssertionWitness,
  InternalActionCycleWitness, ProgressWitness, SafetyWitness, WitnessAssumptions, WitnessCertificate,
} from './witness.js';
export type { AssertionMetadata, CompiledModel, CompositionOutcome } from './model.js';
export { inspectMenus } from './menus.js';
export type {
  CompiledRunMenu, MenuAnalysis, MenuAnalysisOptions, RunAnimation, RunMenu, RunMenuMapping, RunMenuPart,
} from './menus.js';
export { createTraversalSession, TRAVERSAL_SCHEMA, TRAVERSAL_VERSION } from './traversal.js';
export type { TraversalOverlay, TraversalSession, TraversalSnapshot } from './traversal.js';
export { ANIMATION_SCHEMA, ANIMATION_VERSION, createAnimationSession } from './animation.js';
export type {
  AnimationAlternative, AnimationOverlay, AnimationSession, AnimationSnapshot, AnimationStep,
} from './animation.js';

export interface TransformOptions {
  /** Maximum number of generated subset/quotient states. */
  readonly maxStates?: number;
  /** Maximum generated transitions; exactly the configured limit is accepted. */
  readonly maxTransitions?: number;
  /** Maximum deterministic transformation work units. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

function transformationFailure(operation: string, graph: Lts, error: ResourceFailure): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{
      code: error.code, severity: 'error', message: error.message, span: error.span,
      operation, graph: graph.id,
    }],
  };
}

function transformationBudget(operation: string, graph: Lts, options: TransformOptions): OperationResult<WorkBudget> {
  const invalid = !validLimit(options.maxStates) ? 'Transformation maxStates must be a nonnegative safe integer'
    : !validLimit(options.maxTransitions) ? 'Transformation maxTransitions must be a nonnegative safe integer'
      : !validLimit(options.maxSteps) ? 'Transformation maxSteps must be a nonnegative safe integer'
      : !validCancellation(options.shouldCancel) ? 'Transformation shouldCancel must be a function' : undefined;
  if (invalid) {
    return {
      ok: false,
      diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, operation, graph: graph.id }],
    };
  }
  return { ok: true, value: new WorkBudget(operation, options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel) };
}

export function minimize(graph: Lts, options: TransformOptions = {}): OperationResult<Lts> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  const budget = transformationBudget('Minimization', graph, options);
  if (!budget.ok) return budget;
  try {
    return {
      ok: true,
      value: createGraphDocument(minimizeGraph(
        projectGraph(graph).dense, budget.value, options.maxStates ?? DEFAULT_MAX_STATES,
        options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS,
      ), {
        kind: 'minimized', source: graph.id,
      }),
    };
  } catch (error) {
    if (error instanceof ResourceFailure) return transformationFailure('minimize', graph, error);
    throw error;
  }
}

export function determinize(graph: Lts, options: TransformOptions = {}): OperationResult<Lts> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  const budget = transformationBudget('Determinization', graph, options);
  if (!budget.ok) return budget;
  try {
    return {
      ok: true,
      value: createGraphDocument(determinizeGraph(
        projectGraph(graph).dense, budget.value, options.maxStates ?? DEFAULT_MAX_STATES,
        options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS,
      ), {
        kind: 'determinized', source: graph.id,
      }),
    };
  } catch (error) {
    if (error instanceof ResourceFailure) return transformationFailure('determinize', graph, error);
    throw error;
  }
}

export interface AutParseOptions {
  /** Maximum states declared by the AUT header. */
  readonly maxStates?: number;
  /** Maximum transitions declared/generated by the AUT document. */
  readonly maxTransitions?: number;
  /** Maximum deterministic AUT parsing work units. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

/** Parse AUT without filesystem access and return the canonical public graph representation. */
export function parseAUT(source: string, name = 'IMPORT', options: AutParseOptions = {}): OperationResult<Lts> {
  const invalid = typeof source !== 'string' ? 'AUT source must be a string'
    : typeof name !== 'string' || !name ? 'AUT graph name must be a nonempty string'
      : !validLimit(options.maxStates) ? 'AUT maxStates must be a nonnegative safe integer'
        : !validLimit(options.maxTransitions) ? 'AUT maxTransitions must be a nonnegative safe integer'
          : !validLimit(options.maxSteps) ? 'AUT maxSteps must be a nonnegative safe integer'
          : !validCancellation(options.shouldCancel) ? 'AUT shouldCancel must be a function' : undefined;
  if (invalid) {
    return { ok: false, diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, operation: 'parse-aut' }] };
  }
  const control = new WorkBudget('AUT parsing', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  try {
    const graph = parseAutGraph(
      source, name, control, options.maxStates ?? DEFAULT_MAX_STATES,
      options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS,
    );
    return { ok: true, value: createGraphDocument(graph, { kind: 'original', target: name }) };
  } catch (error) {
    if (error instanceof ResourceFailure) {
      return {
        ok: false,
        diagnostics: [{ code: error.code, severity: 'error', message: error.message, span: error.span, operation: 'parse-aut' }],
      };
    }
    if (error instanceof AutSyntaxError) {
      return {
        ok: false,
        diagnostics: [{ code: 'invalid-source', severity: 'error', message: error.message, span: null, operation: 'parse-aut' }],
      };
    }
    throw error;
  }
}

export interface CompileOptions {
  /** Automatic composition selection when no target is supplied. Defaults to the first composition for API compatibility. */
  readonly automaticTarget?: 'first' | 'last';
  /** Retain component LTSs without attempting exhaustive composition. */
  readonly componentOnly?: boolean;
  /** Maximum states in each required component or intermediate component composition. */
  readonly maxComponentStates?: number;
  /** Maximum states in the final composed graph. */
  readonly maxCompositionStates?: number;
  /** Maximum states accepted in each AUT file before component compilation. */
  readonly maxImportStates?: number;
  /** Maximum generated transitions in each component, composition, transformation, or AUT import. */
  readonly maxTransitions?: number;
  /** Explicit host-neutral AUT lookup. No filesystem or ambient workspace is consulted. */
  readonly autResolver?: AutResolver;
  /** Maximum deterministic parsing, expansion, and composition work units. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

/** Source compilation adds renderer-neutral menu and SceneBeans mapping metadata to the reusable model. */
export interface SourceCompiledModel extends CompiledModel {
  readonly menus: readonly CompiledRunMenu[];
}

export type CompileResult =
  | {
    readonly ok: true;
    readonly model: SourceCompiledModel;
    readonly lts?: Lts;
    readonly composition: CompositionOutcome;
    readonly warnings: readonly Diagnostic[];
  }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

function compilationDiagnostic(error: ResourceFailure, target?: string): Diagnostic {
  return {
    code: error.code, severity: 'error', message: error.message, span: error.span,
    operation: 'compile', ...(target ? { target } : {}),
  };
}

export function compile(source: string, target?: string, options: CompileOptions = {}): CompileResult {
  let selected: string | undefined;
  const invalid = typeof source !== 'string' ? 'Compilation source must be a string'
    : target !== undefined && typeof target !== 'string' ? 'Compilation target must be a string'
      : options.automaticTarget !== undefined && options.automaticTarget !== 'first' && options.automaticTarget !== 'last'
        ? "Compilation automaticTarget must be 'first' or 'last'"
      : typeof options.componentOnly !== 'boolean' && options.componentOnly !== undefined ? 'Compilation componentOnly must be a boolean'
        : !validLimit(options.maxComponentStates) ? 'Compilation maxComponentStates must be a nonnegative safe integer'
          : !validLimit(options.maxCompositionStates) ? 'Compilation maxCompositionStates must be a nonnegative safe integer'
            : !validLimit(options.maxImportStates) ? 'Compilation maxImportStates must be a nonnegative safe integer'
              : !validLimit(options.maxTransitions) ? 'Compilation maxTransitions must be a nonnegative safe integer'
                : options.autResolver !== undefined && typeof options.autResolver !== 'function' ? 'Compilation autResolver must be a function'
                : !validLimit(options.maxSteps) ? 'Compilation maxSteps must be a nonnegative safe integer'
                  : !validCancellation(options.shouldCancel) ? 'Compilation shouldCancel must be a function' : undefined;
  if (invalid) {
    return { ok: false, diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, operation: 'compile' }] };
  }
  const control = new WorkBudget('Compilation', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  try {
    const parsed = parse(source, control);
    const program = resolveImports(
      parsed, options.autResolver, control, options.maxImportStates ?? options.maxComponentStates ?? DEFAULT_MAX_STATES,
      options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS,
    );
    const targets = [...program.definitions.keys()];
    const compositions = [...program.definitions.values()].filter(definition => definition.kind === 'composite');
    const automatic = options.automaticTarget === 'last' ? compositions.at(-1) : compositions[0];
    selected = target ?? automatic?.name.text ?? targets[0];
    if (selected === undefined || !program.definitions.has(selected)) {
      return {
        ok: false,
        diagnostics: [{
          code: selected ? 'unknown-target' : 'no-definitions',
          severity: 'error',
          message: selected ? `Unknown target '${selected}'` : 'No process definitions',
          span: selected ? null : { offset: 0, length: 0 },
        }],
      };
    }
    const compiler = new Compiler(
      program, control, options.maxComponentStates ?? DEFAULT_MAX_STATES, options.maxCompositionStates ?? DEFAULT_MAX_STATES,
      options.maxTransitions ?? DEFAULT_MAX_TRANSITIONS,
    );
    const rawComponents = compiler.components(selected);
    const menus = compileMenus(program, selected, control);
    const progress = compiler.progress();
    const assertions = compiler.assertions();
    const components = rawComponents.map(component => createGraphDocument(component, { kind: 'original', target: selected! }));
    const model: SourceCompiledModel = {
      source, target: selected, targets, warnings: compiler.warnings, components, progress, menus,
      assertions: Object.keys(assertions).map(name => ({ name })),
    };
    let lts: Lts | undefined;
    let composition: CompositionOutcome = { kind: 'component-only' };
    if (!options.componentOnly) {
      try {
        const composed = compiler.compose(selected, rawComponents);
        lts = createGraphDocument(composed, { kind: 'original', target: selected });
        composition = { kind: 'completed' };
      } catch (error) {
        if (!(error instanceof ResourceFailure)) throw error;
        composition = { kind: 'inconclusive', diagnostics: [compilationDiagnostic(error, selected)] };
      }
    }
    bindCompiledModel(model, { assertions, original: lts });
    return {
      ok: true,
      model,
      ...(lts ? { lts } : {}),
      composition,
      warnings: compiler.warnings,
    };
  } catch (error) {
    if (error instanceof ResourceFailure) {
      return { ok: false, diagnostics: [compilationDiagnostic(error, selected ?? target)] };
    }
    if (!(error instanceof FspError)) throw error;
    return {
      ok: false,
      diagnostics: [{
        code: error instanceof UnsupportedConstructError ? 'unsupported-construct' : 'invalid-source',
        severity: 'error',
        message: error.message,
        span: { offset: error.token.offset, length: error.token.text.length },
        ...(error instanceof UnsupportedConstructError ? { construct: error.construct } : {}),
      }],
    };
  }
}
