import { Compiler } from './compiler.js';
import type { ProgressProperty } from './checks.js';
import type { Assertion } from './ltl.js';
import type { Diagnostic, OperationResult } from './diagnostics.js';
import { createGraphDocument, validateGraphDocument } from './graph-document.js';
import type { Lts } from './graph-document.js';
import { bindCompiledModel } from './model.js';
import type { CompiledModel, CompositionOutcome } from './model.js';
import { FspError, parse, UnsupportedConstructError } from './syntax.js';
import { determinize as determinizeGraph, GraphLimitError, minimize as minimizeGraph } from './transform.js';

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

function transformationFailure(operation: string, graph: Lts, error: GraphLimitError): OperationResult<never> {
  return {
    ok: false,
    diagnostics: [{
      code: 'state-limit', severity: 'error', message: error.message, span: null,
      operation, graph: graph.id,
    }],
  };
}

export function minimize(graph: Lts): OperationResult<Lts> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  try {
    return { ok: true, value: createGraphDocument(minimizeGraph(graph), { kind: 'minimized', source: graph.id }) };
  } catch (error) {
    if (error instanceof GraphLimitError) return transformationFailure('minimize', graph, error);
    throw error;
  }
}

export function determinize(graph: Lts): OperationResult<Lts> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  try {
    return { ok: true, value: createGraphDocument(determinizeGraph(graph), { kind: 'determinized', source: graph.id }) };
  } catch (error) {
    if (error instanceof GraphLimitError) return transformationFailure('determinize', graph, error);
    throw error;
  }
}

export interface CompileOptions {
  /** Retain component LTSs without attempting exhaustive composition. */
  readonly componentOnly?: boolean;
}

export type CompileResult =
  | {
    readonly ok: true;
    readonly model: CompiledModel;
    readonly lts?: Lts;
    readonly composition: CompositionOutcome;
    readonly targets: readonly string[];
    readonly warnings: readonly Diagnostic[];
    readonly progress: readonly ProgressProperty[];
    readonly assertions: Readonly<Record<string, Assertion>>;
  }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

export function compile(source: string, target?: string, options: CompileOptions = {}): CompileResult {
  try {
    const program = parse(source);
    const targets = [...program.definitions.keys()];
    const selected = target ?? [...program.definitions.values()].find(definition => definition.kind === 'composite')?.name.text ?? targets[0];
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
    const compiler = new Compiler(program);
    const components = compiler.components(selected).map(component =>
      createGraphDocument(component, { kind: 'original', target: selected }));
    const lts = options.componentOnly ? undefined
      : createGraphDocument(compiler.compose(selected, compiler.components(selected)), { kind: 'original', target: selected });
    const progress = compiler.progress();
    const assertions = compiler.assertions();
    const model: CompiledModel = {
      source, target: selected, targets, warnings: compiler.warnings, components, progress,
      assertions: Object.keys(assertions).map(name => ({ name })),
    };
    bindCompiledModel(model, { assertions, original: lts });
    return {
      ok: true,
      model,
      ...(lts ? { lts } : {}),
      composition: options.componentOnly ? { kind: 'component-only' } : { kind: 'completed' },
      targets,
      warnings: compiler.warnings,
      progress,
      assertions,
    };
  } catch (error) {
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
