import type { Diagnostic } from '../diagnostics.js';

/** Zero-based UTF-16 position, compatible with the LSP default encoding. */
export interface Position {
  readonly line: number;
  readonly character: number;
}

export interface Range {
  readonly start: Position;
  readonly end: Position;
}

export interface Location {
  readonly uri: string;
  readonly range: Range;
}

export type LanguageSymbolKind =
  | 'process' | 'composite' | 'state' | 'constant' | 'range' | 'set'
  | 'progress' | 'fluent' | 'assertion' | 'parameter' | 'variable'
  | 'menu' | 'animation' | 'constraint' | 'import';

export interface CompletionItem {
  readonly label: string;
  readonly kind: 'keyword' | 'action' | LanguageSymbolKind;
  readonly detail: string;
  readonly documentation: string;
  /** LSP InsertTextFormat.PlainText. */
  readonly insertTextFormat: 1;
  readonly insertText: string;
}

export interface Hover {
  readonly range: Range;
  readonly contents: {
    readonly kind: 'markdown';
    readonly value: string;
  };
}

export interface DocumentSymbol {
  readonly name: string;
  readonly kind: LanguageSymbolKind;
  readonly detail: string;
  readonly range: Range;
  readonly selectionRange: Range;
  readonly children?: readonly DocumentSymbol[];
}

export interface DiagnosticReport {
  /** Unavailable analysis is never represented as a successful empty diagnostic set. */
  readonly status: 'ready' | 'unavailable';
  readonly diagnostics: readonly Diagnostic[];
}

export interface TextEdit {
  readonly range: Range;
  readonly newText: string;
}

/** LSP-compatible changes keyed by document URI; edits use the request document's original snapshot. */
export interface WorkspaceEdit {
  readonly changes: Readonly<Record<string, readonly TextEdit[]>>;
}

export interface PrepareRenameResult {
  readonly range: Range;
  readonly placeholder: string;
}

export interface FormattingOptions {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
  readonly trimTrailingWhitespace?: boolean;
  readonly insertFinalNewline?: boolean;
  readonly trimFinalNewlines?: boolean;
}

export interface CodeActionContext {
  readonly diagnostics?: readonly Diagnostic[];
  readonly only?: readonly string[];
}

export interface CodeAction {
  readonly title: string;
  readonly kind: 'quickfix' | 'source.fixAll.fsp';
  readonly diagnostics: readonly Diagnostic[];
  readonly edit: WorkspaceEdit;
  readonly isPreferred?: boolean;
}

export interface ParameterInformation {
  /** The exact parameter substring in the containing signature label. */
  readonly label: string;
  readonly documentation: string;
}

export interface SignatureInformation {
  readonly label: string;
  readonly documentation: string;
  readonly parameters: readonly ParameterInformation[];
}

export interface SignatureHelp {
  readonly signatures: readonly SignatureInformation[];
  readonly activeSignature: number;
  readonly activeParameter: number;
}

export interface WorkspaceSymbol {
  readonly name: string;
  readonly kind: LanguageSymbolKind;
  readonly detail: string;
  readonly location: Location;
  readonly containerName?: string;
}

export interface SemanticTokens {
  /** Delta-encoded LSP semantic token quintuples using semanticTokensLegend and UTF-16 lengths. */
  readonly data: readonly number[];
  readonly resultId: string;
}

export interface SemanticTokensLegend {
  readonly tokenTypes: readonly string[];
  readonly tokenModifiers: readonly string[];
}

/** A full-document change omits range; an incremental change supplies a UTF-16 range. */
export interface TextDocumentContentChange {
  readonly text: string;
  readonly range?: Range;
  readonly rangeLength?: number;
}

export interface DocumentIdentity {
  readonly uri: string;
  readonly version: number;
  readonly incarnation: number;
}

export interface WorkspaceLanguageResult<T> {
  readonly generation: number;
  readonly kind: 'workspace-query';
  /** Monotonically changes on every open, change, and close; stale responses never become current again. */
  readonly revision: number;
  /** Identities of every open document used by this workspace response. */
  readonly documents: readonly DocumentIdentity[];
  readonly value: T;
}

export interface VersionedLanguageResult<T> {
  readonly uri: string;
  readonly version: number;
  /** Unique document lifecycle within this language-service generation. */
  readonly incarnation: number;
  /** Unique language-service instance; restarts never reuse an old generation. */
  readonly generation: number;
  readonly kind: 'open' | 'change' | 'diagnostics' | 'close' | 'query';
  readonly value: T;
}

export interface AnalysisOptions {
  /** Maximum deterministic scanner/parser/binder work units. */
  readonly maxSteps?: number;
  readonly shouldCancel?: () => boolean;
}

export interface RequestOptions {
  readonly shouldCancel?: () => boolean;
}

export interface TextDocumentSnapshot {
  readonly uri: string;
  readonly text: string;
  readonly version: number;
  readonly incarnation: number;
  readonly generation: number;
}

export type LanguageErrorCode =
  | 'invalid-options' | 'invalid-uri' | 'invalid-version' | 'invalid-position' | 'invalid-change'
  | 'document-already-open' | 'document-not-open' | 'analysis-unavailable'
  | 'cancelled' | 'disposed';

export class LanguageError extends Error {
  constructor(readonly code: LanguageErrorCode, message: string) {
    super(message);
    this.name = 'LanguageError';
  }
}
