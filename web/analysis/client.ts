/// <reference lib="dom" />

import type { Diagnostic } from '../../src/index.js';
import { decodeGraphTransfer, prepareAnalysisResponse } from './graph-transfer.js';
import type { PreparedAnalysisResponse } from './graph-transfer.js';
import {
  ANALYSIS_PROTOCOL,
  ANALYSIS_PROTOCOL_VERSION,
  isJsonValue,
  isRecord,
} from './protocol.js';
import type {
  AnalysisJobIdentity,
  AnalysisOperation,
  AnalysisPayloadMap,
  AnalysisRequest,
  AnalysisResponse,
  AnalysisResult,
  AnalysisResultMap,
  AnalysisSuccessResponse,
} from './protocol.js';

/** Structural subset of a dedicated Worker. Keeping the factory explicit avoids owning any other Worker. */
export interface AnalysisWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

export type AnalysisClientState = 'ready' | 'busy' | 'cancelling' | 'unavailable' | 'disposed';

export interface AnalysisClientStatus {
  readonly state: AnalysisClientState;
  readonly generation: number;
  readonly activeRequestId: string | null;
  /** Active plus queued requests. */
  readonly pending: number;
  readonly queued: number;
  readonly detail: string | null;
}

export interface AnalysisClientOptions {
  /** Maximum active plus queued requests; must be a positive safe integer. */
  readonly maxPending?: number;
  /** Cooperative macrotask yield between bounded graph decode batches. Defaults to setTimeout(0). */
  readonly yieldControl?: () => Promise<void>;
  readonly onStatus?: (status: AnalysisClientStatus) => void;
}

export class AnalysisClientError extends Error {
  readonly code: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly generation: number;
  readonly requestId: string;
  readonly document: AnalysisRequest['document'];
  readonly target: string;
  readonly operation: AnalysisOperation;

  constructor(request: AnalysisRequest, code: string, message: string, diagnostics?: readonly Diagnostic[]) {
    super(message);
    this.name = 'AnalysisClientError';
    this.code = code;
    this.diagnostics = diagnostics ?? [{ code, severity: 'error', message, span: null, operation: request.operation }];
    this.generation = request.generation;
    this.requestId = request.requestId;
    this.document = { ...request.document };
    this.target = request.target;
    this.operation = request.operation;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      diagnostics: this.diagnostics,
      generation: this.generation,
      requestId: this.requestId,
      document: this.document,
      target: this.target,
      operation: this.operation,
    };
  }
}

interface PendingEntry {
  readonly request: AnalysisRequest;
  readonly resolve: (result: AnalysisResult) => void;
  readonly reject: (error: AnalysisClientError) => void;
  settled: boolean;
  decoding: boolean;
}

class DecodeInterrupted extends Error {
  constructor(readonly staleDocument: boolean = false) {
    super(staleDocument ? 'Document became stale during graph decoding' : 'Graph decoding was invalidated');
  }
}

/**
 * Sequential request adapter for one analysis Worker. A single in-flight request makes stale and
 * duplicate response handling deterministic; queued work has a hard bound and stale queued edits
 * are discarded before they reach the Worker.
 */
export class AnalysisClient {
  private worker: AnalysisWorkerLike | null = null;
  private active: PendingEntry | null = null;
  private readonly queue: PendingEntry[] = [];
  private readonly latestDocuments = new Map<string, number>();
  private readonly maxPending: number;
  private readonly yieldControl: () => Promise<void>;
  private readonly onStatus: ((status: AnalysisClientStatus) => void) | undefined;
  private currentGeneration = 1;
  private nextRequest = 0;
  private currentStatus: AnalysisClientStatus;

  constructor(private readonly workerFactory: () => AnalysisWorkerLike, options: AnalysisClientOptions = {}) {
    this.maxPending = options.maxPending ?? 32;
    if (!Number.isSafeInteger(this.maxPending) || this.maxPending <= 0) {
      throw new RangeError('AnalysisClient maxPending must be a positive safe integer');
    }
    this.yieldControl = options.yieldControl ?? (() => new Promise(resolve => setTimeout(resolve, 0)));
    this.onStatus = options.onStatus;
    this.currentStatus = {
      state: 'unavailable', generation: this.currentGeneration, activeRequestId: null,
      pending: 0, queued: 0, detail: null,
    };
    this.createWorker();
  }

  get status(): AnalysisClientStatus {
    return this.currentStatus;
  }

  get generation(): number {
    return this.currentGeneration;
  }

  request<Operation extends AnalysisOperation>(
    operation: Operation,
    identity: AnalysisJobIdentity,
    payload: AnalysisPayloadMap[Operation],
  ): Promise<AnalysisResultMap[Operation]> {
    const request = {
      protocol: ANALYSIS_PROTOCOL,
      version: ANALYSIS_PROTOCOL_VERSION,
      generation: this.currentGeneration,
      requestId: `r${++this.nextRequest}`,
      document: { ...identity.document },
      target: identity.target,
      operation,
      payload,
    } as AnalysisRequest;

    if (this.currentStatus.state === 'disposed') {
      return Promise.reject(this.error(request, 'client-disposed', 'Analysis client is disposed'));
    }
    if (!this.worker || this.currentStatus.state === 'unavailable') {
      return Promise.reject(this.error(request, 'worker-unavailable', 'Analysis Worker is unavailable; restart is required'));
    }
    if (!isRecord(identity.document) || typeof identity.document.uri !== 'string' || !identity.document.uri
      || !Number.isSafeInteger(identity.document.version) || identity.document.version < 0
      || typeof identity.target !== 'string' || !isJsonValue(request)) {
      return Promise.reject(this.error(request, 'malformed-request', 'Analysis request must have a valid JSON identity and payload'));
    }
    const latest = this.latestDocuments.get(request.document.uri);
    const cleanup = request.operation === 'model.dispose' || request.operation === 'session.dispose';
    if (!cleanup && latest !== undefined && request.document.version < latest) {
      return Promise.reject(this.error(
        request,
        'stale-document',
        `Document '${request.document.uri}' version '${request.document.version}' is older than version '${latest}'`,
      ));
    }
    if (this.pendingCount >= this.maxPending) {
      return Promise.reject(this.error(
        request,
        'queue-full',
        `Analysis pending queue is full (${this.maxPending} requests)`,
      ));
    }

    for (let index = this.queue.length - 1; index >= 0; index--) {
      const queued = this.queue[index];
      if (queued.request.operation !== 'model.dispose' && queued.request.operation !== 'session.dispose'
        && queued.request.document.uri === request.document.uri
        && queued.request.document.version < request.document.version) {
        this.queue.splice(index, 1);
        this.settle(queued, () => queued.reject(this.error(
          queued.request,
          'stale-document',
          `Queued document version '${queued.request.document.version}' was superseded by version '${request.document.version}'`,
        )));
      }
    }
    if (latest === undefined || request.document.version > latest) {
      this.latestDocuments.set(request.document.uri, request.document.version);
    }

    const promise = new Promise<AnalysisResultMap[Operation]>((resolve, reject) => {
      this.queue.push({
        request,
        resolve: result => resolve(result as AnalysisResultMap[Operation]),
        reject,
        settled: false,
        decoding: false,
      });
    });
    this.emitStatus('busy', null);
    this.dispatchNext();
    return promise;
  }

  /** Force-cancel active and queued work, invalidate every handle, and recreate only this Worker. */
  cancel(reason = 'Analysis cancelled'): AnalysisClientStatus {
    return this.replaceWorker('cancelled', reason);
  }

  /** Force a fresh generation. Recovery must recompile source and explicitly restore snapshots. */
  restart(reason = 'Analysis Worker restarted'): AnalysisClientStatus {
    return this.replaceWorker('worker-restarted', reason);
  }

  dispose(reason = 'Analysis client disposed'): void {
    if (this.currentStatus.state === 'disposed') return;
    this.rejectAll('client-disposed', reason);
    this.detachAndTerminate();
    this.currentGeneration++;
    this.emitStatus('disposed', reason);
  }

  private createWorker(): void {
    try {
      const worker = this.workerFactory();
      this.worker = worker;
      worker.onmessage = event => this.receive(event.data);
      worker.onerror = event => {
        event.preventDefault?.();
        this.failWorker('worker-error', `Analysis Worker failed: ${event.message || 'unknown error'}`);
      };
      worker.onmessageerror = () => this.failWorker('worker-error', 'Analysis Worker emitted an unreadable message');
      this.emitStatus(this.active || this.queue.length ? 'busy' : 'ready', null);
      this.dispatchNext();
    } catch (error) {
      this.worker = null;
      this.emitStatus('unavailable', error instanceof Error ? error.message : String(error));
    }
  }

  private replaceWorker(code: 'cancelled' | 'worker-restarted', reason: string): AnalysisClientStatus {
    if (this.currentStatus.state === 'disposed') return this.currentStatus;
    this.emitStatus('cancelling', reason);
    this.rejectAll(code, reason);
    this.detachAndTerminate();
    this.currentGeneration++;
    this.createWorker();
    return this.currentStatus;
  }

  private detachAndTerminate(): void {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  private failWorker(code: 'worker-error', detail: string): void {
    if (this.currentStatus.state === 'disposed') return;
    this.rejectAll(code, detail);
    this.detachAndTerminate();
    this.emitStatus('unavailable', detail);
  }

  private rejectAll(code: string, detail: string): void {
    const entries = [...(this.active ? [this.active] : []), ...this.queue];
    this.active = null;
    this.queue.length = 0;
    for (const entry of entries) {
      this.settle(entry, () => entry.reject(this.error(entry.request, code, detail)));
    }
  }

  private dispatchNext(): void {
    if (this.active || !this.worker || !this.queue.length || this.currentStatus.state === 'disposed') return;
    const entry = this.queue.shift()!;
    this.active = entry;
    this.emitStatus('busy', null);
    try {
      this.worker.postMessage(entry.request);
    } catch (error) {
      this.failWorker('worker-error', `Could not post analysis request: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private receive(data: unknown): void {
    const active = this.active;
    if (!active || active.decoding) return; // Duplicates cannot restart or settle an active graph decode.
    if (!isRecord(data) || typeof data.requestId !== 'string') {
      this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis Worker returned a malformed response')));
      return;
    }
    if (data.requestId !== active.request.requestId) return; // Never let a duplicate settle the next request.

    if (data.protocol !== ANALYSIS_PROTOCOL || data.version !== ANALYSIS_PROTOCOL_VERSION
      || typeof data.generation !== 'number' || !isRecord(data.document) || typeof data.operation !== 'string'
      || typeof data.ok !== 'boolean') {
      this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis Worker returned a malformed response')));
      return;
    }

    let prepared: PreparedAnalysisResponse | undefined;
    if (data.ok) {
      if (!('result' in data) || data.result === undefined) {
        this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis success has no result')));
        return;
      }
      prepared = prepareAnalysisResponse(data as unknown as AnalysisSuccessResponse);
      if (!isJsonValue(prepared.response)) {
        this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis Worker returned a malformed response')));
        return;
      }
    } else if (!isJsonValue(data)) {
      this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis Worker returned a malformed response')));
      return;
    }

    const response = data as unknown as AnalysisResponse;
    const staleIdentity = response.generation !== active.request.generation
      || response.generation !== this.currentGeneration
      || response.document.uri !== active.request.document.uri
      || response.document.version !== active.request.document.version
      || response.target !== active.request.target
      || response.operation !== active.request.operation;
    if (staleIdentity || this.isStaleDocument(active.request)) {
      this.finishActive(entry => entry.reject(this.error(
        entry.request,
        'stale-response',
        'Analysis response identity or document version is stale',
      )));
      return;
    }

    if (response.ok && prepared) {
      active.decoding = true;
      void this.decodeActive(active, prepared);
      return;
    }
    if (response.ok) return;
    if (!Array.isArray(response.diagnostics)) {
      this.finishActive(entry => entry.reject(this.error(entry.request, 'protocol-response', 'Analysis failure has no diagnostics')));
      return;
    }
    const first = response.diagnostics[0];
    const code = first && typeof first.code === 'string' ? first.code : 'analysis-failed';
    const message = first && typeof first.message === 'string' ? first.message : 'Analysis operation failed';
    this.finishActive(entry => entry.reject(this.error(entry.request, code, message, response.diagnostics)));
  }

  private isStaleDocument(request: AnalysisRequest): boolean {
    const latest = this.latestDocuments.get(request.document.uri);
    const cleanup = request.operation === 'model.dispose' || request.operation === 'session.dispose';
    return !cleanup && latest !== undefined && request.document.version < latest;
  }

  private assertDecodeActive(active: PendingEntry): void {
    if (this.active !== active || active.settled || active.request.generation !== this.currentGeneration) {
      throw new DecodeInterrupted();
    }
    if (this.isStaleDocument(active.request)) throw new DecodeInterrupted(true);
  }

  private async yieldDecode(active: PendingEntry): Promise<void> {
    await this.yieldControl();
    this.assertDecodeActive(active);
  }

  private async decodeActive(active: PendingEntry, prepared: PreparedAnalysisResponse): Promise<void> {
    try {
      for (let index = 0; index < prepared.graphs.length; index++) {
        this.assertDecodeActive(active);
        const slot = prepared.graphs[index];
        const graph = await decodeGraphTransfer(slot.transfer, () => this.yieldDecode(active));
        slot.assign(graph);
        // Many small component graphs must yield between graphs as well as within a large graph.
        if (index + 1 < prepared.graphs.length) await this.yieldDecode(active);
      }
      this.assertDecodeActive(active);
      this.finishActive(entry => entry.resolve(prepared.response.result));
    } catch (error) {
      if (this.active !== active || active.settled) return;
      if (error instanceof DecodeInterrupted && !error.staleDocument) return;
      const stale = error instanceof DecodeInterrupted && error.staleDocument;
      this.finishActive(entry => entry.reject(this.error(
        entry.request,
        stale ? 'stale-response' : 'protocol-response',
        stale
          ? 'Analysis response identity or document version is stale'
          : 'Analysis Worker returned a malformed graph transfer',
      )));
    }
  }

  private finishActive(settle: (entry: PendingEntry) => void): void {
    const entry = this.active;
    if (!entry) return;
    this.active = null;
    this.settle(entry, () => settle(entry));
    this.emitStatus(this.queue.length ? 'busy' : 'ready', null);
    this.dispatchNext();
  }

  private settle(entry: PendingEntry, callback: () => void): void {
    if (entry.settled) return;
    entry.settled = true;
    callback();
  }

  private error(
    request: AnalysisRequest,
    code: string,
    message: string,
    diagnostics?: readonly Diagnostic[],
  ): AnalysisClientError {
    return new AnalysisClientError(request, code, message, diagnostics);
  }

  private get pendingCount(): number {
    return (this.active ? 1 : 0) + this.queue.length;
  }

  private emitStatus(state: AnalysisClientState, detail: string | null): void {
    this.currentStatus = {
      state,
      generation: this.currentGeneration,
      activeRequestId: this.active?.request.requestId ?? null,
      pending: this.pendingCount,
      queued: this.queue.length,
      detail,
    };
    // Status observers are UI adapters and must not interfere with request settlement.
    try {
      this.onStatus?.(this.currentStatus);
    } catch {
      // Deliberately isolated from the transport lifecycle.
    }
  }
}
