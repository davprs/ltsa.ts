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
  | 'progress' | 'fluent' | 'assertion' | 'parameter' | 'variable';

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
  | 'invalid-options' | 'invalid-uri' | 'invalid-version' | 'invalid-position'
  | 'document-already-open' | 'document-not-open' | 'analysis-unavailable'
  | 'cancelled' | 'disposed';

export class LanguageError extends Error {
  constructor(readonly code: LanguageErrorCode, message: string) {
    super(message);
    this.name = 'LanguageError';
  }
}
