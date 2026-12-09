import { Compiler } from './compiler.js';
import type { Diagnostic, OperationResult } from './diagnostics.js';
import { createGraphDocument, validateGraphDocument } from './graph-document.js';
import type { Lts } from './graph-document.js';
import { projectGraph } from './graph-projection.js';
import { bindCompiledModel } from './model.js';
import type { CompiledModel, CompositionOutcome } from './model.js';
import { FspError, parse, UnsupportedConstructError } from './syntax.js';
import { determinize as determinizeGraph, minimize as minimizeGraph } from './transform.js';
import {
  DEFAULT_MAX_STATES, DEFAULT_MAX_STEPS, ResourceFailure, WorkBudget, validCancellation, validLimit,
} from './resources.js';

export type { Diagnostic, DiagnosticSeverity, OperationResult, SourceSpan } from './diagnostics.js';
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
export { createTraversalSession, TRAVERSAL_SCHEMA, TRAVERSAL_VERSION } from './traversal.js';
export type { TraversalOverlay, TraversalSession, TraversalSnapshot } from './traversal.js';
export { ANIMATION_SCHEMA, ANIMATION_VERSION, createAnimationSession } from './animation.js';
export type {
  AnimationAlternative, AnimationOverlay, AnimationSession, AnimationSnapshot, AnimationStep,
} from './animation.js';

export interface TransformOptions {
  /** Maximum number of generated subset/quotient states. */
  readonly maxStates?: number;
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
      value: createGraphDocument(minimizeGraph(projectGraph(graph).dense, budget.value, options.maxStates ?? DEFAULT_MAX_STATES), {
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
      value: createGraphDocument(determinizeGraph(projectGraph(graph).dense, budget.value, options.maxStates ?? DEFAULT_MAX_STATES), {
        kind: 'determinized', source: graph.id,
      }),
    };
  } catch (error) {
    if (error instanceof ResourceFailure) return transformationFailure('determinize', graph, error);
    throw error;
  }
}

export interface CompileOptions {
  /** Retain component LTSs without attempting exhaustive composition. */
  readonly componentOnly?: boolean;
  /** Maximum states in each required component or intermediate component composition. */
  readonly maxComponentStates?: number;
  /** Maximum states in the final composed graph. */
  readonly maxCompositionStates?: number;
  /** Maximum deterministic parsing, expansion, and composition work units. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

export type CompileResult =
  | {
    readonly ok: true;
    readonly model: CompiledModel;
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
      : typeof options.componentOnly !== 'boolean' && options.componentOnly !== undefined ? 'Compilation componentOnly must be a boolean'
        : !validLimit(options.maxComponentStates) ? 'Compilation maxComponentStates must be a nonnegative safe integer'
          : !validLimit(options.maxCompositionStates) ? 'Compilation maxCompositionStates must be a nonnegative safe integer'
            : !validLimit(options.maxSteps) ? 'Compilation maxSteps must be a nonnegative safe integer'
              : !validCancellation(options.shouldCancel) ? 'Compilation shouldCancel must be a function' : undefined;
  if (invalid) {
    return { ok: false, diagnostics: [{ code: 'invalid-options', severity: 'error', message: invalid, span: null, operation: 'compile' }] };
  }
  const control = new WorkBudget('Compilation', options.maxSteps ?? DEFAULT_MAX_STEPS, options.shouldCancel);
  try {
    const program = parse(source, control);
    const targets = [...program.definitions.keys()];
    selected = target ?? [...program.definitions.values()].find(definition => definition.kind === 'composite')?.name.text ?? targets[0];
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
    );
    const rawComponents = compiler.components(selected);
    const progress = compiler.progress();
    const assertions = compiler.assertions();
    const components = rawComponents.map(component => createGraphDocument(component, { kind: 'original', target: selected! }));
    const model: CompiledModel = {
      source, target: selected, targets, warnings: compiler.warnings, components, progress,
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
