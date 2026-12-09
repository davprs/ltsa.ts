import type {
  ActionAvoidanceResult,
  AnimationAlternative,
  AnimationSnapshot,
  AssertionResult,
  CompileOptions,
  CompiledModel,
  CompiledRunMenu,
  CompositionOutcome,
  Diagnostic,
  GraphProvenance,
  InternalActionCycleResult,
  Lts,
  ProgressResult,
  SafetyResult,
  TransformOptions,
  Transition,
  TraversalSnapshot,
  WitnessCertificate,
} from '../../src/index.js';

/** The analysis protocol is deliberately separate from the language Worker's LSP transport. */
export const ANALYSIS_PROTOCOL = 'ltsa.analysis' as const;
export const ANALYSIS_PROTOCOL_VERSION = 1 as const;
/** Graph columns are an explicit wire representation, not semantic Lts object rows. */
export const ANALYSIS_GRAPH_TRANSFER = 'ltsa.graph-columns' as const;
export const ANALYSIS_GRAPH_TRANSFER_VERSION = 1 as const;
/** ADR 0008 browser-analysis defaults; callers may deliberately override them in operation options. */
export const ANALYSIS_DEFAULT_MAX_STATES = 100_000 as const;
export const ANALYSIS_DEFAULT_MAX_TRANSITIONS = 500_000 as const;
/** Work ceiling, separate from ADR 0008's 500,000-transition browser profile. */
export const ANALYSIS_DEFAULT_MAX_STEPS = 10_000_000 as const;

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | {
  readonly [key: string]: JsonValue;
};

export interface DocumentIdentity {
  readonly uri: string;
  readonly version: number;
}

export interface AnalysisJobIdentity {
  readonly document: DocumentIdentity;
  /** An empty target on compile selects the engine's default target. */
  readonly target: string;
}

export interface AnalysisRequestIdentity extends AnalysisJobIdentity {
  readonly protocol: typeof ANALYSIS_PROTOCOL;
  readonly version: typeof ANALYSIS_PROTOCOL_VERSION;
  readonly generation: number;
  readonly requestId: string;
}

export const ANALYSIS_OPERATIONS = [
  'compile',
  'model.get',
  'model.dispose',
  'graph.original',
  'graph.document',
  'graph.minimize',
  'graph.determinize',
  'check.safety',
  'check.progress',
  'check.assertion',
  'inspect.internalActionCycle',
  'inspect.actionAvoidance',
  'witness.validate',
  'export.aut',
  'export.dot',
  'export.json',
  'traversal.create',
  'traversal.restore',
  'traversal.snapshot',
  'traversal.eligible',
  'traversal.step',
  'traversal.back',
  'traversal.forward',
  'traversal.reset',
  'traversal.loadWitness',
  'animation.create',
  'animation.restore',
  'animation.snapshot',
  'animation.eligible',
  'animation.step',
  'animation.back',
  'animation.forward',
  'animation.reset',
  'animation.loadWitness',
  'session.dispose',
] as const;

export type AnalysisOperation = typeof ANALYSIS_OPERATIONS[number];
export type ModelId = string;
export type SessionId = string;

/** Functions and AbortSignals cannot cross the JSON protocol; forced cancellation belongs to AnalysisClient. */
export type WorkerCompileOptions = Omit<CompileOptions, 'shouldCancel' | 'autResolver'>;
export type WorkerTransformOptions = Omit<TransformOptions, 'shouldCancel'>;
export type WorkerCheckOptions = Omit<import('../../src/index.js').CheckOptions, 'shouldCancel'>;
export type WorkerProgressCheckOptions = Omit<import('../../src/index.js').ProgressCheckOptions, 'shouldCancel' | 'graph'>;
export type WorkerAssertionCheckOptions = Omit<import('../../src/index.js').AssertionCheckOptions, 'shouldCancel' | 'graph'>;

export interface ModelHandlePayload {
  readonly modelId: ModelId;
}

export interface GraphHandlePayload extends ModelHandlePayload {
  /** Defaults to the model's completed original graph. */
  readonly graphId?: string;
}

export interface AnalysisPayloadMap {
  readonly compile: {
    readonly source: string;
    /** Immutable, explicitly supplied AUT documents keyed by their workspace URI. */
    readonly imports?: readonly { readonly uri: string; readonly source: string }[];
    readonly options?: WorkerCompileOptions;
  };
  readonly 'model.get': ModelHandlePayload;
  readonly 'model.dispose': ModelHandlePayload;
  readonly 'graph.original': ModelHandlePayload;
  readonly 'graph.document': GraphHandlePayload;
  readonly 'graph.minimize': GraphHandlePayload & { readonly options?: WorkerTransformOptions };
  readonly 'graph.determinize': GraphHandlePayload & { readonly options?: WorkerTransformOptions };
  readonly 'check.safety': GraphHandlePayload & { readonly options?: WorkerCheckOptions };
  readonly 'check.progress': GraphHandlePayload & { readonly options?: WorkerProgressCheckOptions };
  readonly 'check.assertion': GraphHandlePayload & {
    readonly assertion: string;
    readonly options?: WorkerAssertionCheckOptions;
  };
  readonly 'inspect.internalActionCycle': GraphHandlePayload & { readonly options?: WorkerCheckOptions };
  readonly 'inspect.actionAvoidance': GraphHandlePayload & {
    readonly actions: readonly string[];
    readonly options?: WorkerCheckOptions;
  };
  readonly 'witness.validate': GraphHandlePayload & { readonly witness: unknown };
  readonly 'export.aut': GraphHandlePayload & { readonly provenance?: GraphProvenance };
  readonly 'export.dot': GraphHandlePayload & { readonly provenance?: GraphProvenance };
  readonly 'export.json': GraphHandlePayload & { readonly provenance?: GraphProvenance };
  readonly 'traversal.create': GraphHandlePayload;
  readonly 'traversal.restore': GraphHandlePayload & { readonly snapshot: unknown };
  readonly 'traversal.snapshot': { readonly sessionId: SessionId };
  readonly 'traversal.eligible': { readonly sessionId: SessionId };
  readonly 'traversal.step': { readonly sessionId: SessionId; readonly transitionId: number };
  readonly 'traversal.back': { readonly sessionId: SessionId };
  readonly 'traversal.forward': { readonly sessionId: SessionId };
  readonly 'traversal.reset': { readonly sessionId: SessionId };
  readonly 'traversal.loadWitness': { readonly sessionId: SessionId; readonly witness: unknown };
  readonly 'animation.create': ModelHandlePayload;
  readonly 'animation.restore': ModelHandlePayload & { readonly snapshot: unknown };
  readonly 'animation.snapshot': { readonly sessionId: SessionId };
  readonly 'animation.eligible': { readonly sessionId: SessionId };
  readonly 'animation.step': { readonly sessionId: SessionId; readonly alternativeId: string };
  readonly 'animation.back': { readonly sessionId: SessionId };
  readonly 'animation.forward': { readonly sessionId: SessionId };
  readonly 'animation.reset': { readonly sessionId: SessionId };
  readonly 'animation.loadWitness': { readonly sessionId: SessionId; readonly witness: unknown };
  readonly 'session.dispose': { readonly sessionId: SessionId };
}

export type AnalysisRequest = {
  readonly [Operation in AnalysisOperation]: AnalysisRequestIdentity & {
    readonly operation: Operation;
    readonly payload: AnalysisPayloadMap[Operation];
  };
}[AnalysisOperation];

export interface CompiledModelMetadata {
  readonly modelId: ModelId;
  readonly target: string;
  readonly targets: readonly string[];
  readonly warnings: readonly Diagnostic[];
  readonly components: readonly Lts[];
  readonly progress: CompiledModel['progress'];
  readonly assertions: CompiledModel['assertions'];
  /** Renderer-neutral menu and SceneBeans mappings; never inferred from graph layout. */
  readonly menus: readonly CompiledRunMenu[];
}

export interface ModelAnalysisResult {
  readonly model: CompiledModelMetadata;
  readonly composition: CompositionOutcome;
  /** Null for component-only and inconclusive composition, never a partial graph. */
  readonly original: Lts | null;
}

export interface GraphAnalysisResult {
  readonly graph: Lts;
}

/**
 * Transferable graph columns used only at the Worker boundary. Float64 columns preserve every
 * JavaScript integer ID exactly; state/transition array lengths remain available to raw observers.
 */
export interface GraphTransfer {
  readonly transfer: typeof ANALYSIS_GRAPH_TRANSFER;
  readonly transferVersion: typeof ANALYSIS_GRAPH_TRANSFER_VERSION;
  readonly schema: Lts['schema'];
  readonly version: Lts['version'];
  readonly id: string;
  readonly name: string;
  readonly provenance: GraphProvenance;
  readonly initial: number;
  readonly alphabet: readonly string[];
  readonly actionLabels: readonly string[];
  readonly states: Float64Array;
  readonly stateKinds: Uint8Array;
  readonly transitions: Float64Array;
  readonly from: Float64Array;
  readonly actions: Uint32Array;
  readonly to: Float64Array;
}

export interface ModelAnalysisWireResult {
  readonly model: Omit<CompiledModelMetadata, 'components'> & { readonly components: readonly GraphTransfer[] };
  readonly composition: CompositionOutcome;
  readonly original: GraphTransfer | null;
}

export interface GraphAnalysisWireResult {
  readonly graph: GraphTransfer;
}

export interface ExportAnalysisResult {
  readonly format: 'aut' | 'dot' | 'json';
  readonly graphId: string;
  readonly text: string;
}

export interface WitnessAnalysisResult {
  readonly witness: WitnessCertificate;
}

export interface TraversalSessionAnalysisResult {
  readonly sessionId: SessionId;
  readonly kind: 'traversal';
  readonly snapshot: TraversalSnapshot;
}

export interface AnimationSessionAnalysisResult {
  readonly sessionId: SessionId;
  readonly kind: 'animation';
  readonly snapshot: AnimationSnapshot;
}

export interface AnalysisResultMap {
  readonly compile: ModelAnalysisResult;
  readonly 'model.get': ModelAnalysisResult;
  readonly 'model.dispose': { readonly disposed: true };
  readonly 'graph.original': GraphAnalysisResult;
  readonly 'graph.document': GraphAnalysisResult;
  readonly 'graph.minimize': GraphAnalysisResult;
  readonly 'graph.determinize': GraphAnalysisResult;
  readonly 'check.safety': SafetyResult;
  readonly 'check.progress': ProgressResult;
  readonly 'check.assertion': AssertionResult;
  readonly 'inspect.internalActionCycle': InternalActionCycleResult;
  readonly 'inspect.actionAvoidance': ActionAvoidanceResult;
  readonly 'witness.validate': WitnessAnalysisResult;
  readonly 'export.aut': ExportAnalysisResult;
  readonly 'export.dot': ExportAnalysisResult;
  readonly 'export.json': ExportAnalysisResult;
  readonly 'traversal.create': TraversalSessionAnalysisResult;
  readonly 'traversal.restore': TraversalSessionAnalysisResult;
  readonly 'traversal.snapshot': TraversalSnapshot;
  readonly 'traversal.eligible': { readonly transitions: readonly Transition[] };
  readonly 'traversal.step': TraversalSnapshot;
  readonly 'traversal.back': TraversalSnapshot;
  readonly 'traversal.forward': TraversalSnapshot;
  readonly 'traversal.reset': TraversalSnapshot;
  readonly 'traversal.loadWitness': TraversalSnapshot;
  readonly 'animation.create': AnimationSessionAnalysisResult;
  readonly 'animation.restore': AnimationSessionAnalysisResult;
  readonly 'animation.snapshot': AnimationSnapshot;
  readonly 'animation.eligible': { readonly alternatives: readonly AnimationAlternative[] };
  readonly 'animation.step': AnimationSnapshot;
  readonly 'animation.back': AnimationSnapshot;
  readonly 'animation.forward': AnimationSnapshot;
  readonly 'animation.reset': AnimationSnapshot;
  readonly 'animation.loadWitness': AnimationSnapshot;
  readonly 'session.dispose': { readonly disposed: true };
}

export type AnalysisResult = AnalysisResultMap[AnalysisOperation];

export type AnalysisSuccessResponse = {
  readonly [Operation in AnalysisOperation]: AnalysisRequestIdentity & {
    readonly operation: Operation;
    readonly ok: true;
    readonly result: AnalysisResultMap[Operation];
  };
}[AnalysisOperation];

/** Malformed requests may not have a valid operation to echo, so failures retain a string operation field. */
export interface AnalysisFailureResponse extends AnalysisRequestIdentity {
  readonly operation: string;
  readonly ok: false;
  readonly diagnostics: readonly Diagnostic[];
}

export type AnalysisResponse = AnalysisSuccessResponse | AnalysisFailureResponse;

export type AnalysisWireResultMap = Omit<
  AnalysisResultMap,
  'compile' | 'model.get' | 'graph.original' | 'graph.document' | 'graph.minimize' | 'graph.determinize'
> & {
  readonly compile: ModelAnalysisWireResult;
  readonly 'model.get': ModelAnalysisWireResult;
  readonly 'graph.original': GraphAnalysisWireResult;
  readonly 'graph.document': GraphAnalysisWireResult;
  readonly 'graph.minimize': GraphAnalysisWireResult;
  readonly 'graph.determinize': GraphAnalysisWireResult;
};

export type AnalysisWireSuccessResponse = {
  readonly [Operation in AnalysisOperation]: AnalysisRequestIdentity & {
    readonly operation: Operation;
    readonly ok: true;
    readonly result: AnalysisWireResultMap[Operation];
  };
}[AnalysisOperation];

/** Semantic responses remain AnalysisResponse; this is solely their postMessage representation. */
export type AnalysisWireResponse = AnalysisWireSuccessResponse | AnalysisFailureResponse;

const operations: ReadonlySet<string> = new Set(ANALYSIS_OPERATIONS);

export function isAnalysisOperation(value: unknown): value is AnalysisOperation {
  return typeof value === 'string' && operations.has(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * JSON validation rejects values which JSON.stringify would silently rewrite in semantic positions
 * (non-finite numbers, sparse/undefined array items), cycles, functions, and non-plain objects.
 * Undefined object properties are accepted with JSON's usual omitted-optional-field semantics.
 */
export function isJsonValue(value: unknown): value is JsonValue {
  const ancestors = new Set<object>();
  const visit = (candidate: unknown, depth: number): boolean => {
    if (candidate === null || typeof candidate === 'string' || typeof candidate === 'boolean') return true;
    if (typeof candidate === 'number') return Number.isFinite(candidate);
    if (typeof candidate !== 'object' || depth > 200) return false;
    const object = candidate as object;
    if (ancestors.has(object)) return false;
    ancestors.add(object);
    let valid = true;
    if (Array.isArray(candidate)) {
      for (let index = 0; index < candidate.length; index++) {
        if (!Object.hasOwn(candidate, index) || !visit(candidate[index], depth + 1)) {
          valid = false;
          break;
        }
      }
    } else {
      const prototype = Object.getPrototypeOf(candidate) as object | null;
      if (prototype !== Object.prototype && prototype !== null) valid = false;
      if (valid && Reflect.ownKeys(candidate).some(key => typeof key !== 'string')) valid = false;
      if (valid) {
        for (const item of Object.values(candidate)) {
          if (item === undefined) continue;
          if (!visit(item, depth + 1)) {
            valid = false;
            break;
          }
        }
      }
    }
    ancestors.delete(object);
    return valid;
  };
  return visit(value, 0);
}
