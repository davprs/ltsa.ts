import {
  CompletionItemKind, DiagnosticSeverity, ErrorCodes, LSPErrorCodes, PositionEncodingKind,
  ResponseError, SymbolKind, TextDocumentSyncKind,
} from 'vscode-languageserver';
import type {
  CancellationToken, CodeAction, CodeActionParams, CompletionItem, CompletionParams, Connection, DefinitionParams, Diagnostic,
  DidChangeTextDocumentParams, DidCloseTextDocumentParams, DidOpenTextDocumentParams, Disposable,
  DocumentFormattingParams, DocumentRangeFormattingParams, DocumentSymbol, DocumentSymbolParams, Hover, HoverParams,
  InitializeParams, InitializeResult, Location, PrepareRenameParams, PublishDiagnosticsParams, ReferenceParams,
  RenameParams, SemanticTokens, SemanticTokensParams, SignatureHelp, SignatureHelpParams, TextEdit,
  VersionedTextDocumentIdentifier, WorkspaceEdit, WorkspaceSymbol, WorkspaceSymbolParams,
} from 'vscode-languageserver';
import { FspLanguageService, LanguageError, semanticTokensLegend } from '../language/index.js';
import { SourcePositions } from '../language/positions.js';
import type {
  AnalysisOptions, CodeAction as FspCodeAction, CompletionItem as FspCompletionItem, DocumentSymbol as FspDocumentSymbol,
  RequestOptions, VersionedLanguageResult, WorkspaceLanguageResult, WorkspaceSymbol as FspWorkspaceSymbol,
} from '../language/index.js';
import type { DiagnosticReport } from '../language/index.js';
import { INVALID_REQUEST_METHOD } from './transport.js';

export type FspLspPhase = 'created' | 'ready' | 'shutdown' | 'exited' | 'disposed';

export interface FspLanguageServerOptions {
  /** Optional existing service, primarily for embedding and deterministic tests. */
  readonly languageService?: FspLanguageService;
  /** Deterministic analysis controls applied to open and full-document changes. */
  readonly analysisOptions?: AnalysisOptions;
  /** Cooperative scheduling seam; hosts/tests may yield to their transport's next macrotask. */
  readonly requestYield?: () => Promise<void>;
  /** Notification errors cannot have JSON-RPC responses; hosts may report them here. */
  readonly onError?: (error: unknown) => void;
  /** Called after exit has disposed the language state. */
  readonly onExit?: (shutdownReceived: boolean) => void;
}

interface DocumentParams {
  readonly textDocument: { readonly uri: string };
}

interface ErrorDetails {
  readonly reason: string;
  readonly code?: string;
  readonly method?: string;
  readonly uri?: string;
  readonly version?: number;
  readonly incarnation?: number;
  readonly status?: DiagnosticReport['status'];
}

function failure(code: number, message: string, reason: string, details: Partial<ErrorDetails> = {}): ResponseError<ErrorDetails> {
  return new ResponseError<ErrorDetails>(code, message, { reason, ...details });
}

function invalidParams(message: string, code = 'invalid-params'): ResponseError<ErrorDetails> {
  return failure(ErrorCodes.InvalidParams, message, 'invalid-params', { code });
}

function documentUri(params: DocumentParams): string {
  if (!params || typeof params !== 'object' || !params.textDocument || typeof params.textDocument !== 'object') {
    throw invalidParams('Expected a textDocument parameter');
  }
  const uri = (params.textDocument as { uri?: unknown }).uri;
  if (typeof uri !== 'string' || uri.length === 0) throw invalidParams('Expected a nonempty textDocument.uri', 'invalid-uri');
  return uri;
}

function sameDocument(left: VersionedTextDocumentIdentifier & { incarnation?: number }, right: { uri: string; version: number; incarnation: number }): boolean {
  return left.uri === right.uri && left.version === right.version
    && (left.incarnation === undefined || left.incarnation === right.incarnation);
}

function completionKind(kind: FspCompletionItem['kind']): CompletionItemKind {
  switch (kind) {
    case 'keyword': return CompletionItemKind.Keyword;
    case 'action': return CompletionItemKind.Event;
    case 'process': case 'composite': case 'assertion': case 'constraint': return CompletionItemKind.Function;
    case 'import': return CompletionItemKind.Module;
    case 'menu': return CompletionItemKind.Enum;
    case 'animation': return CompletionItemKind.Class;
    case 'state': return CompletionItemKind.Method;
    case 'constant': return CompletionItemKind.Constant;
    case 'range': return CompletionItemKind.Value;
    case 'set': return CompletionItemKind.Value;
    case 'progress': return CompletionItemKind.Event;
    case 'fluent': return CompletionItemKind.Property;
    case 'parameter': case 'variable': return CompletionItemKind.Variable;
  }
}

function symbolKind(kind: FspDocumentSymbol['kind']): SymbolKind {
  switch (kind) {
    case 'process': case 'assertion': case 'constraint': return SymbolKind.Function;
    case 'composite': case 'animation': return SymbolKind.Class;
    case 'import': return SymbolKind.Module;
    case 'menu': return SymbolKind.Enum;
    case 'state': return SymbolKind.Method;
    case 'constant': return SymbolKind.Constant;
    case 'range': return SymbolKind.Number;
    case 'set': return SymbolKind.Array;
    case 'progress': return SymbolKind.Event;
    case 'fluent': return SymbolKind.Property;
    case 'parameter': return SymbolKind.TypeParameter;
    case 'variable': return SymbolKind.Variable;
  }
}

function completions(items: readonly FspCompletionItem[]): CompletionItem[] {
  return items.map(item => ({
    label: item.label,
    kind: completionKind(item.kind),
    detail: item.detail,
    documentation: item.documentation,
    insertTextFormat: item.insertTextFormat,
    insertText: item.insertText,
  }));
}

function documentSymbols(items: readonly FspDocumentSymbol[]): DocumentSymbol[] {
  return items.map(item => ({
    name: item.name,
    kind: symbolKind(item.kind),
    detail: item.detail,
    range: item.range,
    selectionRange: item.selectionRange,
    ...(item.children ? { children: documentSymbols(item.children) } : {}),
  }));
}

function locations(items: readonly Location[]): Location[] {
  return items.map(item => ({ uri: item.uri, range: item.range }));
}

function workspaceEdit(value: import('../language/index.js').WorkspaceEdit): WorkspaceEdit {
  return {
    changes: Object.fromEntries(Object.entries(value.changes).map(([uri, edits]) => [uri, edits.map(edit => ({
      range: edit.range, newText: edit.newText,
    }))])),
  };
}

function signatureHelp(value: import('../language/index.js').SignatureHelp | null): SignatureHelp | null {
  if (!value) return null;
  return {
    signatures: value.signatures.map(signature => ({
      label: signature.label,
      documentation: signature.documentation,
      parameters: signature.parameters.map(parameter => ({ label: parameter.label, documentation: parameter.documentation })),
    })),
    activeSignature: value.activeSignature,
    activeParameter: value.activeParameter,
  };
}

function workspaceSymbols(items: readonly FspWorkspaceSymbol[]): WorkspaceSymbol[] {
  return items.map(item => ({
    name: item.name,
    kind: symbolKind(item.kind),
    location: item.location,
    ...(item.containerName ? { containerName: item.containerName } : {}),
  }));
}

/**
 * Environment-neutral FSP protocol service. It owns document lifecycle and staleness rules;
 * the supplied connection owns JSON-RPC framing, cancellation delivery, and response writes.
 */
export class FspLanguageServer {
  readonly language: FspLanguageService;
  private readonly connection: Connection;
  private readonly options: FspLanguageServerOptions;
  private readonly registrations: Disposable[] = [];
  private phase: FspLspPhase = 'created';
  private initializedNotification = false;

  constructor(connection: Connection, options: FspLanguageServerOptions = {}) {
    this.connection = connection;
    this.options = options;
    this.language = options.languageService ?? new FspLanguageService();
    this.registrations.push(
      connection.onInitialize(params => this.initialize(params)),
      connection.onInitialized(() => this.notification(() => this.initialized())),
      connection.onShutdown(() => this.shutdown()),
      connection.onExit(() => this.notification(() => this.exit())),
      connection.onDidOpenTextDocument(params => this.notification(() => this.didOpen(params))),
      connection.onDidChangeTextDocument(params => this.notification(() => this.didChange(params))),
      connection.onDidCloseTextDocument(params => this.notification(() => this.didClose(params))),
      connection.onCompletion((params, token) => this.completion(params, token)),
      connection.onHover((params, token) => this.hover(params, token)),
      connection.onDefinition((params, token) => this.definition(params, token)),
      connection.onReferences((params, token) => this.references(params, token)),
      connection.onDocumentSymbol((params, token) => this.documentSymbol(params, token)),
      connection.onSignatureHelp((params, token) => this.signatureHelp(params, token)),
      connection.onPrepareRename((params, token) => this.prepareRename(params, token)),
      connection.onRenameRequest((params, token) => this.rename(params, token)),
      connection.onDocumentFormatting((params, token) => this.formatting(params, token)),
      connection.onDocumentRangeFormatting((params, token) => this.rangeFormatting(params, token)),
      connection.onCodeAction((params, token) => this.codeAction(params, token)),
      connection.onWorkspaceSymbol((params, token) => this.workspaceSymbol(params, token)),
      connection.languages.semanticTokens.on((params, token) => this.semanticTokens(params, token)),
      connection.onRequest(INVALID_REQUEST_METHOD, params => {
        const detail = params && typeof params === 'object' && 'reason' in params ? String(params.reason) : 'malformed request';
        throw failure(ErrorCodes.InvalidRequest, `Invalid JSON-RPC request: ${detail}`, 'invalid-request');
      }),
      connection.onRequest((method: string) => {
        this.ensureReady();
        throw failure(ErrorCodes.MethodNotFound, `Unhandled method ${method}`, 'method-not-found', { method });
      }),
    );
  }

  get currentPhase(): FspLspPhase {
    return this.phase;
  }

  get receivedInitialized(): boolean {
    return this.initializedNotification;
  }

  listen(): void {
    this.connection.listen();
  }

  initialize(params: InitializeParams): InitializeResult {
    if (this.phase !== 'created') {
      throw failure(ErrorCodes.InvalidRequest, 'The server has already been initialized', 'already-initialized');
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)
      || !params.capabilities || typeof params.capabilities !== 'object' || Array.isArray(params.capabilities)) {
      throw invalidParams('Initialize requires a capabilities object');
    }
    this.phase = 'ready';
    return {
      capabilities: {
        positionEncoding: PositionEncodingKind.UTF16,
        textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental },
        completionProvider: { triggerCharacters: ['.', '[', '{'] },
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentSymbolProvider: true,
        signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [','] },
        renameProvider: { prepareProvider: true },
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        codeActionProvider: { codeActionKinds: ['quickfix', 'source.fixAll.fsp'] },
        workspaceSymbolProvider: true,
        semanticTokensProvider: {
          legend: { tokenTypes: [...semanticTokensLegend.tokenTypes], tokenModifiers: [...semanticTokensLegend.tokenModifiers] },
          full: true,
          range: false,
        },
      },
      serverInfo: { name: 'ltsa-fsp-language-server', version: '0.1.0' },
    };
  }

  initialized(): void {
    this.ensureReady();
    this.initializedNotification = true;
  }

  shutdown(): void {
    this.ensureReady();
    this.phase = 'shutdown';
    this.language.dispose();
  }

  exit(): void {
    if (this.phase === 'exited' || this.phase === 'disposed') return;
    const shutdownReceived = this.phase === 'shutdown';
    this.phase = 'exited';
    this.language.dispose();
    this.options.onExit?.(shutdownReceived);
  }

  didOpen(params: DidOpenTextDocumentParams): Promise<void> {
    this.ensureReady();
    if (!params || typeof params !== 'object' || !params.textDocument || typeof params.textDocument !== 'object') {
      throw invalidParams('didOpen requires a textDocument');
    }
    const { uri, text, version } = params.textDocument;
    const result = this.language.open(uri, text, version, this.options.analysisOptions);
    return this.publishDiagnostics(result);
  }

  didChange(params: DidChangeTextDocumentParams): Promise<void> {
    this.ensureReady();
    const uri = documentUri(params);
    if (!Array.isArray(params.contentChanges) || params.contentChanges.length === 0) {
      throw invalidParams('Incremental sync requires at least one content change');
    }
    const result = this.language.applyChanges(uri, params.contentChanges, params.textDocument.version, this.options.analysisOptions);
    return this.publishDiagnostics(result);
  }

  didClose(params: DidCloseTextDocumentParams): Promise<void> {
    this.ensureReady();
    const result = this.language.close(documentUri(params));
    return this.publishDiagnostics(result);
  }

  completion(params: CompletionParams, token: CancellationToken): Promise<CompletionItem[]> {
    return this.query(params, token, (uri, options) => this.language.completion(uri, params.position, options), completions);
  }

  hover(params: HoverParams, token: CancellationToken): Promise<Hover | null> {
    return this.query(params, token, (uri, options) => this.language.hover(uri, params.position, options), value => value);
  }

  definition(params: DefinitionParams, token: CancellationToken): Promise<Location[]> {
    return this.query(params, token, (uri, options) => this.language.definition(uri, params.position, options), locations);
  }

  references(params: ReferenceParams, token: CancellationToken): Promise<Location[]> {
    return this.query(params, token, (uri, options) => {
      if (typeof params.context?.includeDeclaration !== 'boolean') {
        throw new LanguageError('invalid-options', 'references requires context.includeDeclaration');
      }
      return this.language.references(uri, params.position, params.context.includeDeclaration, options);
    }, locations);
  }

  documentSymbol(params: DocumentSymbolParams, token: CancellationToken): Promise<DocumentSymbol[]> {
    return this.query(params, token, (uri, options) => this.language.documentSymbols(uri, options), documentSymbols);
  }

  signatureHelp(params: SignatureHelpParams, token: CancellationToken): Promise<SignatureHelp | null> {
    return this.query(params, token, (uri, options) => this.language.signatureHelp(uri, params.position, options), signatureHelp);
  }

  prepareRename(params: PrepareRenameParams, token: CancellationToken): Promise<{ range: import('../language/index.js').Range; placeholder: string } | null> {
    return this.query(params, token, (uri, options) => this.language.prepareRename(uri, params.position, options), value => value);
  }

  rename(params: RenameParams, token: CancellationToken): Promise<WorkspaceEdit> {
    return this.query(params, token, (uri, options) => this.language.rename(uri, params.position, params.newName, options), workspaceEdit);
  }

  formatting(params: DocumentFormattingParams, token: CancellationToken): Promise<TextEdit[]> {
    return this.query(params, token, (uri, options) => this.language.formatting(uri, params.options, options), edits => [...edits]);
  }

  rangeFormatting(params: DocumentRangeFormattingParams, token: CancellationToken): Promise<TextEdit[]> {
    return this.query(params, token, (uri, options) => this.language.rangeFormatting(uri, params.range, params.options, options), edits => [...edits]);
  }

  codeAction(params: CodeActionParams, token: CancellationToken): Promise<CodeAction[]> {
    const uri = documentUri(params);
    const snapshot = this.language.snapshot(uri);
    return this.query(params, token, (document, options) => this.language.codeActions(uri, params.range, {
      only: params.context?.only,
    }, options), (actions: readonly FspCodeAction[]) => {
      const positions = new SourcePositions(snapshot.text);
      return actions.map(action => ({
        title: action.title,
        kind: action.kind,
        diagnostics: action.diagnostics.map(diagnostic => ({
          range: diagnostic.span ? positions.range(diagnostic.span) : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
          severity: diagnostic.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          code: diagnostic.code,
          source: 'fsp',
          message: diagnostic.message,
        })),
        edit: workspaceEdit(action.edit),
        ...(action.isPreferred ? { isPreferred: true } : {}),
      }));
    });
  }

  semanticTokens(params: SemanticTokensParams, token: CancellationToken): Promise<SemanticTokens> {
    return this.query(params, token, (uri, options) => this.language.semanticTokens(uri, options), value => ({
      data: [...value.data], resultId: value.resultId,
    }));
  }

  async workspaceSymbol(params: WorkspaceSymbolParams, token: CancellationToken): Promise<WorkspaceSymbol[]> {
    this.ensureReady();
    if (!params || typeof params.query !== 'string') throw invalidParams('workspace/symbol requires a string query');
    await (this.options.requestYield?.() ?? Promise.resolve());
    if (token.isCancellationRequested) {
      throw failure(LSPErrorCodes.RequestCancelled, 'Workspace symbol request was cancelled', 'request-cancelled');
    }
    this.ensureReady();
    let result: WorkspaceLanguageResult<readonly FspWorkspaceSymbol[]>;
    try {
      result = this.language.workspaceSymbols(params.query, { shouldCancel: () => token.isCancellationRequested });
    } catch (error) {
      if (error instanceof LanguageError && error.code === 'cancelled') {
        throw failure(LSPErrorCodes.RequestCancelled, error.message, 'request-cancelled');
      }
      if (error instanceof LanguageError && error.code === 'analysis-unavailable') {
        throw failure(LSPErrorCodes.RequestFailed, error.message, 'analysis-unavailable', { code: error.code, status: 'unavailable' });
      }
      if (error instanceof LanguageError) throw invalidParams(error.message, error.code);
      throw error;
    }
    await (this.options.requestYield?.() ?? Promise.resolve());
    if (token.isCancellationRequested) {
      throw failure(LSPErrorCodes.RequestCancelled, 'Workspace symbol request was cancelled', 'request-cancelled');
    }
    this.ensureReady();
    if (!this.language.isCurrent(result)) {
      throw failure(LSPErrorCodes.ContentModified, 'The workspace changed during the symbol request', 'content-modified', { code: 'content-modified' });
    }
    return workspaceSymbols(result.value);
  }

  /** Dispose registrations and language state without assuming a process or Worker global. */
  dispose(): void {
    if (this.phase === 'disposed') return;
    this.phase = 'disposed';
    this.language.dispose();
    for (const registration of this.registrations.splice(0)) registration.dispose();
  }

  private ensureReady(): void {
    if (this.phase === 'created') {
      throw failure(ErrorCodes.ServerNotInitialized, 'The server is not initialized', 'server-not-initialized');
    }
    if (this.phase !== 'ready') {
      throw failure(ErrorCodes.InvalidRequest, `The server is ${this.phase}`, `server-${this.phase}`);
    }
  }

  private notification(action: () => void | Promise<void>): void | Promise<void> {
    try {
      const result = action();
      if (result instanceof Promise) return result.catch(error => this.options.onError?.(error));
      return result;
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private cancelled(uri: string, version: number): ResponseError<ErrorDetails> {
    return failure(LSPErrorCodes.RequestCancelled, `Request for '${uri}' was cancelled`, 'request-cancelled', { uri, version });
  }

  private contentModified(snapshot: { uri: string; version: number; incarnation: number }): ResponseError<ErrorDetails> {
    return failure(LSPErrorCodes.ContentModified, `Document '${snapshot.uri}' changed during the request`, 'content-modified', {
      uri: snapshot.uri, version: snapshot.version, incarnation: snapshot.incarnation, code: 'content-modified',
    });
  }

  private languageFailure(error: unknown, snapshot: { uri: string; version: number; incarnation: number }): unknown {
    if (error instanceof ResponseError) return error;
    if (!(error instanceof LanguageError)) return error;
    if (error.code === 'cancelled') return this.cancelled(snapshot.uri, snapshot.version);
    if (error.code === 'document-not-open') return this.contentModified(snapshot);
    if (error.code === 'analysis-unavailable') {
      return failure(LSPErrorCodes.RequestFailed, error.message, 'analysis-unavailable', {
        code: error.code, uri: snapshot.uri, version: snapshot.version, status: 'unavailable',
      });
    }
    if (error.code === 'disposed' && this.phase !== 'ready') {
      return failure(ErrorCodes.InvalidRequest, `The server is ${this.phase}`, `server-${this.phase}`);
    }
    return invalidParams(error.message, error.code);
  }

  private assertCurrent(snapshot: { uri: string; version: number; incarnation: number }): void {
    try {
      if (!sameDocument(snapshot, this.language.snapshot(snapshot.uri))) throw this.contentModified(snapshot);
    } catch (error) {
      if (error instanceof ResponseError) throw error;
      if (error instanceof LanguageError && error.code === 'document-not-open') throw this.contentModified(snapshot);
      throw error;
    }
  }

  private async query<T, R>(
    params: DocumentParams,
    token: CancellationToken,
    run: (uri: string, options: RequestOptions) => VersionedLanguageResult<T>,
    convert: (value: T) => R,
  ): Promise<R> {
    this.ensureReady();
    const uri = documentUri(params);
    let snapshot;
    try {
      snapshot = this.language.snapshot(uri);
    } catch (error) {
      if (error instanceof LanguageError && (error.code === 'invalid-uri' || error.code === 'document-not-open')) {
        throw invalidParams(error.message, error.code);
      }
      throw error;
    }

    // Observe pre-cancellation before work; a host scheduler may also let queued changes overtake it.
    await (this.options.requestYield?.() ?? Promise.resolve());
    if (token.isCancellationRequested) throw this.cancelled(uri, snapshot.version);
    this.ensureReady();
    this.assertCurrent(snapshot);

    let result: VersionedLanguageResult<T>;
    try {
      result = run(uri, { shouldCancel: () => token.isCancellationRequested });
    } catch (error) {
      throw this.languageFailure(error, snapshot);
    }

    // A second yield closes the same race for embedders that schedule connection writes in microtasks.
    await (this.options.requestYield?.() ?? Promise.resolve());
    if (token.isCancellationRequested) throw this.cancelled(uri, snapshot.version);
    this.ensureReady();
    if (result.version !== snapshot.version || result.incarnation !== snapshot.incarnation || !this.language.isCurrent(result)) {
      throw this.contentModified(snapshot);
    }
    return convert(result.value);
  }

  private async publishDiagnostics(result: VersionedLanguageResult<DiagnosticReport>): Promise<void> {
    // Coalesce direct back-to-back updates and never deliberately publish an obsolete incarnation.
    await Promise.resolve();
    if (this.phase !== 'ready' || !this.language.isCurrent(result)) return;
    let diagnostics: Diagnostic[];
    if (result.kind === 'close') {
      diagnostics = [];
    } else {
      const snapshot = this.language.snapshot(result.uri);
      if (snapshot.version !== result.version || snapshot.incarnation !== result.incarnation) return;
      const positions = new SourcePositions(snapshot.text);
      diagnostics = result.value.diagnostics.map(item => ({
        range: item.span ? positions.range(item.span) : {
          start: { line: 0, character: 0 }, end: { line: 0, character: 0 },
        },
        severity: item.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
        code: item.code,
        source: 'fsp',
        message: item.message,
        data: { status: result.value.status },
      }));
    }
    const publication: PublishDiagnosticsParams = { uri: result.uri, version: result.version, diagnostics };
    await this.connection.sendDiagnostics(publication);
  }
}

/** Register the FSP handlers on an existing browser, in-memory, or other neutral LSP connection. */
export function createFspLanguageServer(connection: Connection, options: FspLanguageServerOptions = {}): FspLanguageServer {
  return new FspLanguageServer(connection, options);
}
