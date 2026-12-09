import { validCancellation, validLimit } from '../resources.js';
import { analyzeSource } from './analysis.js';
import type { ReadySourceAnalysis, SourceAnalysis } from './analysis.js';
import { SourcePositions } from './positions.js';
import { completion, definition, documentSymbols, hover, references } from './features.js';
import { signatureHelp } from './signature.js';
import { semanticTokens } from './semantic-tokens.js';
import { formatting, rangeFormatting } from './formatting.js';
import { codeActions } from './code-actions.js';
import { prepareRename, rename } from './editing.js';
import { importDefinition } from './imports.js';
import { LanguageError } from './types.js';
import type {
  AnalysisOptions, CodeAction, CodeActionContext, CompletionItem, DiagnosticReport, DocumentSymbol, FormattingOptions,
  Hover, Location, Position,
  PrepareRenameResult, Range, RequestOptions, SemanticTokens, SignatureHelp, TextDocumentContentChange, TextDocumentSnapshot,
  TextEdit, VersionedLanguageResult,
  WorkspaceEdit,
  WorkspaceLanguageResult, WorkspaceSymbol,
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
  private workspaceRevision = 0;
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
    this.workspaceRevision++;
    return this.update(document, 'open');
  }

  private changeText(
    current: DocumentState,
    text: string,
    version: number,
    options: AnalysisOptions,
  ): VersionedLanguageResult<DiagnosticReport> {
    validateVersion(version);
    validateOptions(options);
    if (version <= current.version) {
      throw new LanguageError('invalid-version', `Document version ${version} does not follow current version ${current.version}`);
    }
    if (typeof text !== 'string') throw new LanguageError('invalid-options', 'Document text must be a string');
    const analysis = analyzeSource(text, options);
    this.ensureActive();
    if (this.documents.get(current.uri) !== current) {
      throw new LanguageError('cancelled', `Document '${current.uri}' changed during analysis`);
    }
    const document: DocumentState = { ...current, text, version, analysis };
    this.documents.set(current.uri, document);
    this.workspaceRevision++;
    return this.update(document, 'change');
  }

  change(uri: string, text: string, version: number, options: AnalysisOptions = {}): VersionedLanguageResult<DiagnosticReport> {
    return this.changeText(this.document(uri), text, version, options);
  }

  /** Apply LSP full or incremental changes in array order, then analyze and commit once atomically. */
  applyChanges(
    uri: string,
    changes: readonly TextDocumentContentChange[],
    version: number,
    options: AnalysisOptions = {},
  ): VersionedLanguageResult<DiagnosticReport> {
    const current = this.document(uri);
    validateVersion(version);
    validateOptions(options);
    if (version <= current.version) {
      throw new LanguageError('invalid-version', `Document version ${version} does not follow current version ${current.version}`);
    }
    if (!Array.isArray(changes)) throw new LanguageError('invalid-change', 'Document changes must be an array');
    let text = current.text;
    for (const change of changes) {
      if (!change || typeof change !== 'object' || typeof change.text !== 'string') {
        throw new LanguageError('invalid-change', 'Every document change must contain text');
      }
      if (change.range === undefined) {
        if (change.rangeLength !== undefined) {
          throw new LanguageError('invalid-change', 'A full-document change cannot contain rangeLength');
        }
        text = change.text;
        continue;
      }
      if (!change.range || typeof change.range !== 'object') {
        throw new LanguageError('invalid-change', 'An incremental change must contain a valid range');
      }
      const positions = new SourcePositions(text);
      const range = positions.offsetRange(change.range);
      if (change.rangeLength !== undefined) {
        if (!Number.isSafeInteger(change.rangeLength) || change.rangeLength < 0) {
          throw new LanguageError('invalid-change', 'rangeLength must be a nonnegative safe integer');
        }
        if (change.rangeLength !== range.end - range.start) {
          throw new LanguageError('invalid-change', 'rangeLength does not match the UTF-16 range');
        }
      }
      text = text.slice(0, range.start) + change.text + text.slice(range.end);
    }
    return this.changeText(current, text, version, options);
  }

  close(uri: string): VersionedLanguageResult<DiagnosticReport> {
    const document = this.document(uri);
    this.documents.delete(uri);
    this.tombstones.set(uri, { version: document.version, incarnation: document.incarnation });
    this.workspaceRevision++;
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
    run: (analysis: ReadySourceAnalysis, document: DocumentState) => T,
  ): VersionedLanguageResult<T> {
    const document = this.document(uri);
    if (!validCancellation(options.shouldCancel)) throw new LanguageError('invalid-options', 'Request shouldCancel must be a function');
    if (document.analysis.status === 'unavailable') {
      const diagnostic = document.analysis.report.diagnostics[0];
      throw new LanguageError('analysis-unavailable', diagnostic?.message ?? 'Language analysis is unavailable');
    }
    if (options.shouldCancel?.()) throw new LanguageError('cancelled', `Request for '${uri}' was cancelled`);
    const value = run(document.analysis, document);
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
    return this.request(uri, options, analysis => {
      const locations = definition(analysis, uri, position);
      return locations.length ? locations : importDefinition(analysis, uri, position, target => this.documents.has(target));
    });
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

  codeActions(
    uri: string,
    range: Range,
    context: CodeActionContext = {},
    options: RequestOptions = {},
  ): VersionedLanguageResult<readonly CodeAction[]> {
    return this.request(uri, options, analysis => codeActions(analysis, uri, range, context));
  }

  formatting(
    uri: string,
    options: FormattingOptions,
    requestOptions: RequestOptions = {},
  ): VersionedLanguageResult<readonly TextEdit[]> {
    return this.request(uri, requestOptions, analysis => formatting(analysis, options, requestOptions.shouldCancel));
  }

  rangeFormatting(
    uri: string,
    range: Range,
    options: FormattingOptions,
    requestOptions: RequestOptions = {},
  ): VersionedLanguageResult<readonly TextEdit[]> {
    return this.request(uri, requestOptions, analysis => rangeFormatting(analysis, range, options, requestOptions.shouldCancel));
  }

  signatureHelp(
    uri: string,
    position: Position,
    options: RequestOptions = {},
  ): VersionedLanguageResult<SignatureHelp | null> {
    return this.request(uri, options, analysis => signatureHelp(analysis, position));
  }

  prepareRename(
    uri: string,
    position: Position,
    options: RequestOptions = {},
  ): VersionedLanguageResult<PrepareRenameResult | null> {
    return this.request(uri, options, analysis => prepareRename(analysis, position));
  }

  rename(
    uri: string,
    position: Position,
    newName: string,
    options: RequestOptions = {},
  ): VersionedLanguageResult<WorkspaceEdit> {
    return this.request(uri, options, analysis => rename(analysis, uri, position, newName));
  }

  documentSymbols(uri: string, options: RequestOptions = {}): VersionedLanguageResult<readonly DocumentSymbol[]> {
    return this.request(uri, options, analysis => documentSymbols(analysis));
  }

  semanticTokens(uri: string, options: RequestOptions = {}): VersionedLanguageResult<SemanticTokens> {
    return this.request(uri, options, (analysis, document) => semanticTokens(
      analysis,
      `${this.generation}:${document.incarnation}:${document.version}`,
      options.shouldCancel,
    ));
  }

  workspaceSymbols(query = '', options: RequestOptions = {}): WorkspaceLanguageResult<readonly WorkspaceSymbol[]> {
    this.ensureActive();
    if (typeof query !== 'string' || !validCancellation(options.shouldCancel)) {
      throw new LanguageError('invalid-options', 'Workspace symbol query must be a string and shouldCancel must be a function');
    }
    if (options.shouldCancel?.()) throw new LanguageError('cancelled', 'Workspace symbol request was cancelled');
    const revision = this.workspaceRevision;
    const documents = [...this.documents.values()].sort((left, right) => left.uri.localeCompare(right.uri));
    const identities = Object.freeze(documents.map(document => Object.freeze({
      uri: document.uri, version: document.version, incarnation: document.incarnation,
    })));
    const folded = query.toLowerCase();
    const symbols: WorkspaceSymbol[] = [];
    for (const document of documents) {
      if (document.analysis.status === 'unavailable') {
        const diagnostic = document.analysis.report.diagnostics[0];
        throw new LanguageError('analysis-unavailable', diagnostic?.message ?? `Analysis for '${document.uri}' is unavailable`);
      }
      for (const symbol of document.analysis.symbols) {
        if (symbol.kind === 'parameter' || symbol.kind === 'variable') continue;
        if (symbol.kind === 'state' && symbol.parent?.token === symbol.token) continue;
        if (folded && !symbol.name.toLowerCase().includes(folded)) continue;
        symbols.push(Object.freeze({
          name: symbol.name,
          kind: symbol.kind,
          detail: symbol.detail,
          location: Object.freeze({
            uri: document.uri,
            range: document.analysis.positions.range({ offset: symbol.token.offset, length: symbol.token.text.length }),
          }),
          ...(symbol.parent ? { containerName: symbol.parent.name } : {}),
        }));
      }
      if (options.shouldCancel?.()) throw new LanguageError('cancelled', 'Workspace symbol request was cancelled');
    }
    symbols.sort((left, right) => left.name.localeCompare(right.name)
      || left.location.uri.localeCompare(right.location.uri)
      || left.location.range.start.line - right.location.range.start.line
      || left.location.range.start.character - right.location.range.start.character);
    this.ensureActive();
    if (options.shouldCancel?.()) throw new LanguageError('cancelled', 'Workspace symbol request was cancelled');
    if (this.workspaceRevision !== revision) throw new LanguageError('cancelled', 'The workspace changed during the symbol request');
    return Object.freeze({
      generation: this.generation,
      kind: 'workspace-query',
      revision,
      documents: identities,
      value: Object.freeze(symbols),
    });
  }

  /** Whether a host may still apply this result. Close publications have their own tombstone semantics. */
  isCurrent(result: VersionedLanguageResult<unknown> | WorkspaceLanguageResult<unknown>): boolean {
    if (this.disposed || result.generation !== this.generation) return false;
    if (result.kind === 'workspace-query') return result.revision === this.workspaceRevision;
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
