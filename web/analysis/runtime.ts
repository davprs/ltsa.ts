import {
  checkAssertion,
  checkProgress,
  checkSafety,
  compile as compileSource,
  createAnimationSession,
  createTraversalSession,
  determinize,
  exportAUT,
  exportDOT,
  inspectActionAvoidance,
  inspectInternalActionCycle,
  minimize,
  validateWitness,
} from '../../src/index.js';
import type {
  AnimationSession,
  AnimationSnapshot,
  SourceCompiledModel,
  CompositionOutcome,
  Diagnostic,
  Lts,
  OperationResult,
  TraversalSession,
  TraversalSnapshot,
} from '../../src/index.js';
import { resolveImportUri } from '../../src/language/imports.js';
import { encodeAnalysisResponse } from './graph-transfer.js';
import {
  ANALYSIS_DEFAULT_MAX_STATES,
  ANALYSIS_DEFAULT_MAX_STEPS,
  ANALYSIS_DEFAULT_MAX_TRANSITIONS,
  ANALYSIS_PROTOCOL,
  ANALYSIS_PROTOCOL_VERSION,
  isAnalysisOperation,
  isJsonValue,
  isRecord,
} from './protocol.js';
import type {
  AnalysisOperation,
  AnalysisRequest,
  AnalysisRequestIdentity,
  AnalysisResponse,
  AnalysisResult,
  AnalysisWireResponse,
  DocumentIdentity,
  ModelAnalysisResult,
  SessionId,
} from './protocol.js';

interface ResponseIdentity extends AnalysisRequestIdentity {
  readonly operation: string;
}

interface ModelEntry {
  readonly id: string;
  readonly generation: number;
  readonly document: DocumentIdentity;
  readonly target: string;
  readonly model: SourceCompiledModel;
  readonly composition: CompositionOutcome;
  readonly original: Lts | null;
  readonly graphs: Map<string, Lts[]>;
}

interface SessionBase {
  readonly id: SessionId;
  readonly modelId: string;
}

interface TraversalEntry extends SessionBase {
  readonly kind: 'traversal';
  readonly session: TraversalSession;
}

interface AnimationEntry extends SessionBase {
  readonly kind: 'animation';
  readonly session: AnimationSession;
}

type SessionEntry = TraversalEntry | AnimationEntry;

class RequestFailure extends Error {
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super(diagnostics[0]?.message ?? 'Analysis request failed');
  }
}

function emptyIdentity(): ResponseIdentity {
  return {
    protocol: ANALYSIS_PROTOCOL,
    version: ANALYSIS_PROTOCOL_VERSION,
    generation: -1,
    requestId: '',
    document: { uri: '', version: -1 },
    target: '',
    operation: 'unknown',
  };
}

function responseIdentity(value: unknown): ResponseIdentity {
  if (!isRecord(value)) return emptyIdentity();
  const document = isRecord(value.document) ? value.document : {};
  return {
    protocol: ANALYSIS_PROTOCOL,
    version: ANALYSIS_PROTOCOL_VERSION,
    generation: typeof value.generation === 'number' && Number.isSafeInteger(value.generation) ? value.generation : -1,
    requestId: typeof value.requestId === 'string' ? value.requestId : '',
    document: {
      uri: typeof document.uri === 'string' ? document.uri : '',
      version: typeof document.version === 'number' && Number.isSafeInteger(document.version) ? document.version : -1,
    },
    target: typeof value.target === 'string' ? value.target : '',
    operation: typeof value.operation === 'string' ? value.operation : 'unknown',
  };
}

function responseBase(identity: AnalysisRequestIdentity | ResponseIdentity, operation: string) {
  return {
    protocol: ANALYSIS_PROTOCOL,
    version: ANALYSIS_PROTOCOL_VERSION,
    generation: identity.generation,
    requestId: identity.requestId,
    document: { ...identity.document },
    target: identity.target,
    operation,
  };
}

function failure(identity: ResponseIdentity, diagnostics: readonly Diagnostic[]): AnalysisResponse {
  return { ...responseBase(identity, identity.operation), ok: false, diagnostics };
}

function success(request: AnalysisRequest, result: AnalysisResult): AnalysisResponse {
  return { ...responseBase(request, request.operation), ok: true, result } as AnalysisResponse;
}

function protocolDiagnostic(identity: ResponseIdentity, code: string, message: string): Diagnostic {
  return { code, severity: 'error', message, span: null, operation: identity.operation };
}

function reject(identity: ResponseIdentity, code: string, message: string): never {
  throw new RequestFailure([protocolDiagnostic(identity, code, message)]);
}

function unwrap<T>(result: OperationResult<T>): T {
  if (!result.ok) throw new RequestFailure(result.diagnostics);
  return result.value;
}

/**
 * Owns all non-serializable analysis state for exactly one Worker generation.
 * If generation is omitted, the first well-formed supported request claims the runtime.
 */
export class AnalysisRuntime {
  private runtimeGeneration: number | undefined;
  private readonly models = new Map<string, ModelEntry>();
  private readonly sessions = new Map<SessionId, SessionEntry>();
  private readonly latestDocuments = new Map<string, number>();
  private nextModel = 0;
  private nextSession = 0;

  constructor(generation?: number) {
    if (generation !== undefined && (!Number.isSafeInteger(generation) || generation < 0)) {
      throw new RangeError('Analysis runtime generation must be a nonnegative safe integer');
    }
    this.runtimeGeneration = generation;
  }

  get generation(): number | undefined {
    return this.runtimeGeneration;
  }

  get modelCount(): number {
    return this.models.size;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  /** Handle one unknown transport value. Expected failures are always data, never thrown across postMessage. */
  handleMessage(message: unknown): AnalysisResponse {
    let identity = emptyIdentity();
    try {
      identity = responseIdentity(message);
      const request = this.validateRequest(message, identity);
      const result = this.execute(request);
      return success(request, result);
    } catch (error) {
      if (error instanceof RequestFailure) return failure(identity, error.diagnostics);
      const message = error instanceof Error ? error.message : String(error);
      return failure(identity, [protocolDiagnostic(identity, 'internal-error', `Analysis operation failed: ${message}`)]);
    }
  }

  private validateRequest(message: unknown, identity: ResponseIdentity): AnalysisRequest {
    if (!isRecord(message) || !isJsonValue(message)) {
      return reject(identity, 'malformed-request', 'Analysis request must be a finite, acyclic JSON object');
    }
    if (message.protocol !== ANALYSIS_PROTOCOL || message.version !== ANALYSIS_PROTOCOL_VERSION) {
      return reject(
        identity,
        'unsupported-protocol',
        `Unsupported analysis protocol '${String(message.protocol)}' version '${String(message.version)}'`,
      );
    }
    if (typeof message.requestId !== 'string' || !message.requestId
      || !Number.isSafeInteger(message.generation) || (message.generation as number) < 0
      || !isRecord(message.document) || typeof message.document.uri !== 'string' || !message.document.uri
      || !Number.isSafeInteger(message.document.version) || (message.document.version as number) < 0
      || typeof message.target !== 'string') {
      return reject(identity, 'malformed-request', 'Analysis request identity is malformed');
    }
    if (!isAnalysisOperation(message.operation)) {
      return reject(identity, 'unknown-operation', `Unknown analysis operation '${String(message.operation)}'`);
    }
    if (!isRecord(message.payload)) {
      return reject(identity, 'malformed-request', 'Analysis request payload must be an object');
    }
    if (message.payload.options !== undefined && !isRecord(message.payload.options)) {
      return reject(identity, 'invalid-request', 'Analysis operation options must be an object');
    }
    if (this.runtimeGeneration !== undefined && message.generation !== this.runtimeGeneration) {
      return reject(
        identity,
        'stale-generation',
        `Request generation '${message.generation}' does not match runtime generation '${this.runtimeGeneration}'`,
      );
    }
    const latest = this.latestDocuments.get(message.document.uri);
    const cleanup = message.operation === 'model.dispose' || message.operation === 'session.dispose';
    if (!cleanup && latest !== undefined && (message.document.version as number) < latest) {
      return reject(
        identity,
        'stale-document',
        `Document '${message.document.uri}' version '${message.document.version}' is older than version '${latest}'`,
      );
    }
    this.runtimeGeneration ??= message.generation as number;
    return message as unknown as AnalysisRequest;
  }

  private execute(request: AnalysisRequest): AnalysisResult {
    const payload = request.payload as Record<string, unknown>;
    switch (request.operation) {
      case 'compile': return this.compile(request, payload);
      case 'model.get': return this.describe(this.model(payload, request));
      case 'model.dispose': {
        const entry = this.model(payload, request);
        for (const [id, session] of this.sessions) {
          if (session.modelId === entry.id) this.sessions.delete(id);
        }
        this.models.delete(entry.id);
        return { disposed: true };
      }
      case 'graph.original': return { graph: this.originalGraph(this.model(payload, request), request) };
      case 'graph.document': {
        const entry = this.model(payload, request);
        return { graph: this.graph(payload, request, entry) };
      }
      case 'graph.minimize': return this.transform(request, payload, 'minimize');
      case 'graph.determinize': return this.transform(request, payload, 'determinize');
      case 'check.safety': {
        const entry = this.model(payload, request);
        return checkSafety(this.graph(payload, request, entry), this.options(payload));
      }
      case 'check.progress': {
        const entry = this.model(payload, request);
        const graph = this.optionalGraph(payload, request, entry);
        return checkProgress(entry.model, { ...this.options(payload), ...(graph ? { graph } : {}) });
      }
      case 'check.assertion': {
        const entry = this.model(payload, request);
        const assertion = this.string(payload, 'assertion', request);
        const graph = this.optionalGraph(payload, request, entry);
        return checkAssertion(entry.model, assertion, { ...this.options(payload, 'assertion'), ...(graph ? { graph } : {}) });
      }
      case 'inspect.internalActionCycle': {
        const entry = this.model(payload, request);
        return inspectInternalActionCycle(this.graph(payload, request, entry), this.options(payload));
      }
      case 'inspect.actionAvoidance': {
        const entry = this.model(payload, request);
        const actions = payload.actions;
        if (!Array.isArray(actions) || actions.some(action => typeof action !== 'string' || !action)) {
          return reject(request, 'invalid-request', 'Avoided actions must be nonempty action-name strings');
        }
        return inspectActionAvoidance(
          this.graph(payload, request, entry), actions as string[], this.options(payload),
        );
      }
      case 'witness.validate': {
        const entry = this.model(payload, request);
        const graph = this.graph(payload, request, entry);
        return { witness: unwrap(validateWitness(graph, payload.witness)) };
      }
      case 'export.aut':
      case 'export.dot':
      case 'export.json': {
        const entry = this.model(payload, request);
        const graph = this.graph(payload, request, entry);
        const format = request.operation.slice('export.'.length) as 'aut' | 'dot' | 'json';
        const text = format === 'aut' ? unwrap(exportAUT(graph))
          : format === 'dot' ? unwrap(exportDOT(graph)) : JSON.stringify(graph, null, 2);
        return { format, graphId: graph.id, text };
      }
      case 'traversal.create':
      case 'traversal.restore': {
        const entry = this.model(payload, request);
        const graph = this.graph(payload, request, entry);
        const created = request.operation === 'traversal.restore'
          ? createTraversalSession(graph, payload.snapshot) : createTraversalSession(graph);
        const session = unwrap(created);
        const id = this.newSessionId();
        this.sessions.set(id, { id, modelId: entry.id, kind: 'traversal', session });
        return { sessionId: id, kind: 'traversal', snapshot: session.snapshot() };
      }
      case 'traversal.snapshot': return this.traversal(payload, request).session.snapshot();
      case 'traversal.eligible': return { transitions: this.traversal(payload, request).session.eligibleTransitions() };
      case 'traversal.step': {
        const transitionId = payload.transitionId;
        if (!Number.isInteger(transitionId)) return reject(request, 'invalid-request', 'transitionId must be an integer');
        return unwrap(this.traversal(payload, request).session.step(transitionId as number));
      }
      case 'traversal.back': return unwrap(this.traversal(payload, request).session.back());
      case 'traversal.forward': return unwrap(this.traversal(payload, request).session.forward());
      case 'traversal.reset': return this.traversal(payload, request).session.reset();
      case 'traversal.loadWitness': {
        return unwrap(this.traversal(payload, request).session.loadWitness(payload.witness));
      }
      case 'animation.create':
      case 'animation.restore': {
        const entry = this.model(payload, request);
        const created = request.operation === 'animation.restore'
          ? createAnimationSession(entry.model, payload.snapshot) : createAnimationSession(entry.model);
        const session = unwrap(created);
        const id = this.newSessionId();
        this.sessions.set(id, { id, modelId: entry.id, kind: 'animation', session });
        return { sessionId: id, kind: 'animation', snapshot: session.snapshot() };
      }
      case 'animation.snapshot': return this.animation(payload, request).session.snapshot();
      case 'animation.eligible': return { alternatives: this.animation(payload, request).session.eligibleAlternatives() };
      case 'animation.step': {
        const alternativeId = this.string(payload, 'alternativeId', request);
        return unwrap(this.animation(payload, request).session.step(alternativeId));
      }
      case 'animation.back': return unwrap(this.animation(payload, request).session.back());
      case 'animation.forward': return unwrap(this.animation(payload, request).session.forward());
      case 'animation.reset': return this.animation(payload, request).session.reset();
      case 'animation.loadWitness': return unwrap(this.animation(payload, request).session.loadWitness(payload.witness));
      case 'session.dispose': {
        const entry = this.session(payload, request);
        this.sessions.delete(entry.id);
        return { disposed: true };
      }
    }
  }

  private compile(request: AnalysisRequest, payload: Record<string, unknown>): ModelAnalysisResult {
    if (typeof payload.source !== 'string') return reject(request, 'invalid-request', 'Compilation source must be a string');
    const imports = new Map<string, string>();
    if (payload.imports !== undefined) {
      if (!Array.isArray(payload.imports)) return reject(request, 'invalid-request', 'Compilation imports must be an array');
      const encoder = new TextEncoder();
      for (const item of payload.imports) {
        if (!isRecord(item) || typeof item.uri !== 'string' || !item.uri || typeof item.source !== 'string') {
          return reject(request, 'invalid-request', 'Each compilation import requires a nonempty URI and source string');
        }
        if (imports.has(item.uri)) return reject(request, 'invalid-request', `Duplicate compilation import '${item.uri}'`);
        if (encoder.encode(item.source).byteLength > 2 * 1024 * 1024) {
          return reject(request, 'invalid-request', `Compilation import '${item.uri}' exceeds the 2 MiB source limit`);
        }
        imports.set(item.uri, item.source);
      }
    }
    const supplied = this.options(payload, 'compile');
    const options = payload.imports === undefined ? supplied : {
      ...supplied,
      autResolver: (filename: string): string | undefined => {
        const uri = resolveImportUri(request.document.uri, filename);
        return uri ? imports.get(uri) : undefined;
      },
    };
    const result = compileSource(payload.source, request.target || undefined, options);
    const known = this.latestDocuments.get(request.document.uri);
    if (known === undefined || request.document.version > known) {
      this.latestDocuments.set(request.document.uri, request.document.version);
    }
    if (!result.ok) throw new RequestFailure(result.diagnostics);
    const id = `m${this.runtimeGeneration!}:${++this.nextModel}`;
    const entry: ModelEntry = {
      id,
      generation: this.runtimeGeneration!,
      document: { ...request.document },
      target: result.model.target,
      model: result.model,
      composition: result.composition,
      original: result.lts ?? null,
      graphs: new Map<string, Lts[]>(),
    };
    for (const component of result.model.components) this.rememberGraph(entry, component);
    if (result.lts) this.rememberGraph(entry, result.lts);
    this.models.set(id, entry);
    return this.describe(entry);
  }

  private describe(entry: ModelEntry): ModelAnalysisResult {
    return {
      model: {
        modelId: entry.id,
        target: entry.model.target,
        targets: entry.model.targets,
        warnings: entry.model.warnings,
        components: entry.model.components,
        progress: entry.model.progress,
        assertions: entry.model.assertions,
        menus: entry.model.menus,
      },
      composition: entry.composition,
      original: entry.original,
    };
  }

  private transform(request: AnalysisRequest, payload: Record<string, unknown>, kind: 'minimize' | 'determinize') {
    const entry = this.model(payload, request);
    const graph = this.graph(payload, request, entry);
    const transformed = kind === 'minimize'
      ? minimize(graph, this.options(payload, 'transform')) : determinize(graph, this.options(payload, 'transform'));
    const value = unwrap(transformed);
    this.rememberGraph(entry, value);
    return { graph: value };
  }

  private rememberGraph(entry: ModelEntry, graph: Lts): void {
    const variants = entry.graphs.get(graph.id) ?? [];
    const existing = variants.findIndex(candidate => JSON.stringify(candidate.provenance) === JSON.stringify(graph.provenance));
    if (existing === -1) variants.push(graph);
    else variants[existing] = graph;
    entry.graphs.set(graph.id, variants);
  }

  private model(payload: Record<string, unknown>, request: AnalysisRequest): ModelEntry {
    const id = this.string(payload, 'modelId', request);
    const entry = this.models.get(id);
    if (!entry) return reject(request, 'unknown-model', `Unknown or expired model handle '${id}'`);
    this.checkOwnership(entry, request);
    return entry;
  }

  private checkOwnership(entry: ModelEntry, request: AnalysisRequest): void {
    if (entry.generation !== request.generation) {
      return reject(request, 'stale-generation', `Model '${entry.id}' belongs to an older runtime generation`);
    }
    const cleanup = request.operation === 'model.dispose' || request.operation === 'session.dispose';
    const wrongVersion = cleanup
      ? request.document.version < entry.document.version
      : request.document.version !== entry.document.version;
    if (entry.document.uri !== request.document.uri || wrongVersion) {
      return reject(
        request,
        'stale-document',
        `Model '${entry.id}' belongs to '${entry.document.uri}' version '${entry.document.version}', not requested version '${request.document.version}'`,
      );
    }
    if (entry.target !== request.target) {
      return reject(request, 'target-mismatch', `Model '${entry.id}' target is '${entry.target}', not '${request.target}'`);
    }
  }

  private originalGraph(entry: ModelEntry, request: AnalysisRequest): Lts {
    if (!entry.original) {
      return reject(request, 'graph-unavailable', `The completed original graph for '${entry.target}' is unavailable`);
    }
    return entry.original;
  }

  private optionalGraph(payload: Record<string, unknown>, request: AnalysisRequest, entry: ModelEntry): Lts | undefined {
    const graphId = this.optionalString(payload, 'graphId', request);
    return graphId === undefined ? entry.original ?? undefined : this.graph(payload, request, entry);
  }

  private graph(payload: Record<string, unknown>, request: AnalysisRequest, entry: ModelEntry): Lts {
    const graphId = this.optionalString(payload, 'graphId', request);
    if (graphId === undefined) return this.originalGraph(entry, request);
    const variants = entry.graphs.get(graphId);
    const graph = payload.provenance === undefined ? variants?.at(-1) : variants?.find(candidate =>
      JSON.stringify(candidate.provenance) === JSON.stringify(payload.provenance));
    if (!graph) return reject(request, 'unknown-graph', `Unknown graph '${graphId}' with the requested provenance for model '${entry.id}'`);
    return graph;
  }

  private session(payload: Record<string, unknown>, request: AnalysisRequest): SessionEntry {
    const id = this.string(payload, 'sessionId', request);
    const entry = this.sessions.get(id);
    if (!entry) return reject(request, 'unknown-session', `Unknown or expired session handle '${id}'`);
    const model = this.models.get(entry.modelId);
    if (!model) return reject(request, 'unknown-session', `Session '${id}' has no live owning model`);
    this.checkOwnership(model, request);
    return entry;
  }

  private traversal(payload: Record<string, unknown>, request: AnalysisRequest): TraversalEntry {
    const entry = this.session(payload, request);
    if (entry.kind !== 'traversal') return reject(request, 'unknown-session', `Session '${entry.id}' is not a traversal session`);
    return entry;
  }

  private animation(payload: Record<string, unknown>, request: AnalysisRequest): AnimationEntry {
    const entry = this.session(payload, request);
    if (entry.kind !== 'animation') return reject(request, 'unknown-session', `Session '${entry.id}' is not an animation session`);
    return entry;
  }

  private newSessionId(): SessionId {
    return `s${this.runtimeGeneration!}:${++this.nextSession}`;
  }

  private string(payload: Record<string, unknown>, key: string, request: AnalysisRequest): string {
    const value = payload[key];
    if (typeof value !== 'string' || !value) return reject(request, 'invalid-request', `${key} must be a nonempty string`);
    return value;
  }

  private optionalString(payload: Record<string, unknown>, key: string, request: AnalysisRequest): string | undefined {
    const value = payload[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value) return reject(request, 'invalid-request', `${key} must be a nonempty string`);
    return value;
  }

  private options(
    payload: Record<string, unknown>,
    profile: 'compile' | 'transform' | 'assertion' | 'check' = 'check',
  ): Record<string, unknown> {
    const supplied = isRecord(payload.options) ? payload.options : {};
    if (profile === 'compile') {
      return {
        maxComponentStates: ANALYSIS_DEFAULT_MAX_STATES,
        maxCompositionStates: ANALYSIS_DEFAULT_MAX_STATES,
        maxTransitions: ANALYSIS_DEFAULT_MAX_TRANSITIONS,
        maxSteps: ANALYSIS_DEFAULT_MAX_STEPS,
        ...supplied,
      };
    }
    if (profile === 'transform' || profile === 'assertion') {
      return {
        maxStates: ANALYSIS_DEFAULT_MAX_STATES,
        maxTransitions: ANALYSIS_DEFAULT_MAX_TRANSITIONS,
        maxSteps: ANALYSIS_DEFAULT_MAX_STEPS,
        ...supplied,
      };
    }
    return { maxSteps: ANALYSIS_DEFAULT_MAX_STEPS, ...supplied };
  }
}

/** Browser Worker entry-point adapter; graph columns use fresh transferable buffers at this boundary. */
export interface AnalysisWorkerScope {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: AnalysisWireResponse, transfer: ArrayBuffer[]): void;
}

export function installAnalysisWorker(scope: AnalysisWorkerScope, runtime = new AnalysisRuntime()): AnalysisRuntime {
  scope.onmessage = event => {
    const response = encodeAnalysisResponse(runtime.handleMessage(event.data));
    scope.postMessage(response.message, response.transfer);
  };
  return runtime;
}
