import { validCancellation, validLimit } from '../resources.js';
import { analyzeSource } from './analysis.js';
import type { ReadySourceAnalysis, SourceAnalysis } from './analysis.js';
import { completion, definition, documentSymbols, hover, references } from './features.js';
import { LanguageError } from './types.js';
import type {
  AnalysisOptions, CompletionItem, DiagnosticReport, DocumentSymbol, Hover, Location, Position, RequestOptions,
  TextDocumentSnapshot, VersionedLanguageResult,
} from './types.js';

let nextGeneration = 1;

interface DocumentState extends TextDocumentSnapshot {
  readonly analysis: SourceAnalysis;
}

interface Tombstone {
  readonly version: number;
  readonly incarnation: number;
}

function validateOptions(options: AnalysisOptions): void {
  if (!validLimit(options.maxSteps) || !validCancellation(options.shouldCancel)) {
    throw new LanguageError('invalid-options', 'Language analysis maxSteps must be a nonnegative safe integer and shouldCancel must be a function');
  }
}

function validateUri(uri: string): void {
  if (typeof uri !== 'string' || !uri) throw new LanguageError('invalid-uri', 'A document URI must be a nonempty string');
}

function validateVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new LanguageError('invalid-version', 'A document version must be a nonnegative safe integer');
  }
}

/** Independent in-memory documents and editor queries, with no transport, DOM, filesystem, or graph analysis. */
export class FspLanguageService {
  readonly generation = nextGeneration++;
  private readonly documents = new Map<string, DocumentState>();
  private readonly tombstones = new Map<string, Tombstone>();
  private nextIncarnation = 1;
  private disposed = false;

  private ensureActive(): void {
    if (this.disposed) throw new LanguageError('disposed', 'The language service has been disposed');
  }

  private document(uri: string): DocumentState {
    this.ensureActive();
    validateUri(uri);
    const document = this.documents.get(uri);
    if (!document) throw new LanguageError('document-not-open', `Document '${uri}' is not open`);
    return document;
  }

  private result<T>(document: TextDocumentSnapshot, kind: VersionedLanguageResult<T>['kind'], value: T): VersionedLanguageResult<T> {
    return Object.freeze({
      uri: document.uri, version: document.version, incarnation: document.incarnation,
      generation: this.generation, kind, value,
    });
  }

  private update(document: DocumentState, kind: 'open' | 'change'): VersionedLanguageResult<DiagnosticReport> {
    return this.result(document, kind, document.analysis.report);
  }

  open(uri: string, text: string, version = 0, options: AnalysisOptions = {}): VersionedLanguageResult<DiagnosticReport> {
    this.ensureActive();
    validateUri(uri);
    validateVersion(version);
    validateOptions(options);
    if (this.documents.has(uri)) throw new LanguageError('document-already-open', `Document '${uri}' is already open`);
    if (typeof text !== 'string') throw new LanguageError('invalid-options', 'Document text must be a string');
    const tombstone = this.tombstones.get(uri);
    const analysis = analyzeSource(text, options);
    this.ensureActive();
    if (this.documents.has(uri) || this.tombstones.get(uri) !== tombstone) {
      throw new LanguageError('cancelled', `Document '${uri}' changed during analysis`);
    }
    const document: DocumentState = {
      uri, text, version, analysis, generation: this.generation, incarnation: this.nextIncarnation++,
    };
    this.tombstones.delete(uri);
    this.documents.set(uri, document);
    return this.update(document, 'open');
  }

  change(uri: string, text: string, version: number, options: AnalysisOptions = {}): VersionedLanguageResult<DiagnosticReport> {
    const current = this.document(uri);
    validateVersion(version);
    validateOptions(options);
    if (version <= current.version) {
      throw new LanguageError('invalid-version', `Document version ${version} does not follow current version ${current.version}`);
    }
    if (typeof text !== 'string') throw new LanguageError('invalid-options', 'Document text must be a string');
    const analysis = analyzeSource(text, options);
    this.ensureActive();
    if (this.documents.get(uri) !== current) {
      throw new LanguageError('cancelled', `Document '${uri}' changed during analysis`);
    }
    const document: DocumentState = { ...current, text, version, analysis };
    this.documents.set(uri, document);
    return this.update(document, 'change');
  }

  close(uri: string): VersionedLanguageResult<DiagnosticReport> {
    const document = this.document(uri);
    this.documents.delete(uri);
    this.tombstones.set(uri, { version: document.version, incarnation: document.incarnation });
    return this.result(document, 'close', { status: 'ready', diagnostics: Object.freeze([]) });
  }

  snapshot(uri: string): TextDocumentSnapshot {
    const { analysis: _, ...document } = this.document(uri);
    return Object.freeze(document);
  }

  diagnostics(uri: string): VersionedLanguageResult<DiagnosticReport> {
    const document = this.document(uri);
    return this.result(document, 'diagnostics', document.analysis.report);
  }

  private request<T>(
    uri: string,
    options: RequestOptions,
    run: (analysis: ReadySourceAnalysis) => T,
  ): VersionedLanguageResult<T> {
    const document = this.document(uri);
    if (!validCancellation(options.shouldCancel)) throw new LanguageError('invalid-options', 'Request shouldCancel must be a function');
    if (document.analysis.status === 'unavailable') {
      const diagnostic = document.analysis.report.diagnostics[0];
      throw new LanguageError('analysis-unavailable', diagnostic?.message ?? 'Language analysis is unavailable');
    }
    if (options.shouldCancel?.()) throw new LanguageError('cancelled', `Request for '${uri}' was cancelled`);
    const value = run(document.analysis);
    if (options.shouldCancel?.()) throw new LanguageError('cancelled', `Request for '${uri}' was cancelled`);
    const current = this.documents.get(uri);
    if (current?.incarnation !== document.incarnation || current.version !== document.version) {
      throw new LanguageError('cancelled', `Document '${uri}' changed during the request`);
    }
    return this.result(document, 'query', value);
  }

  completion(uri: string, position: Position, options: RequestOptions = {}): VersionedLanguageResult<readonly CompletionItem[]> {
    return this.request(uri, options, analysis => completion(analysis, position));
  }

  hover(uri: string, position: Position, options: RequestOptions = {}): VersionedLanguageResult<Hover | null> {
    return this.request(uri, options, analysis => hover(analysis, position));
  }

  definition(uri: string, position: Position, options: RequestOptions = {}): VersionedLanguageResult<readonly Location[]> {
    return this.request(uri, options, analysis => definition(analysis, uri, position));
  }

  references(
    uri: string,
    position: Position,
    includeDeclaration: boolean,
    options: RequestOptions = {},
  ): VersionedLanguageResult<readonly Location[]> {
    if (typeof includeDeclaration !== 'boolean') throw new LanguageError('invalid-options', 'includeDeclaration must be a boolean');
    return this.request(uri, options, analysis => references(analysis, uri, position, includeDeclaration));
  }

  documentSymbols(uri: string, options: RequestOptions = {}): VersionedLanguageResult<readonly DocumentSymbol[]> {
    return this.request(uri, options, analysis => documentSymbols(analysis));
  }

  /** Whether a host may still apply this result. Close publications have their own tombstone semantics. */
  isCurrent(result: VersionedLanguageResult<unknown>): boolean {
    if (this.disposed || result.generation !== this.generation) return false;
    if (result.kind === 'close') {
      const tombstone = this.tombstones.get(result.uri);
      return tombstone?.version === result.version && tombstone.incarnation === result.incarnation;
    }
    const document = this.documents.get(result.uri);
    return document?.version === result.version && document.incarnation === result.incarnation;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.documents.clear();
    this.tombstones.clear();
  }
}
