export type DiagnosticSeverity = 'error' | 'warning';

/** Zero-based UTF-16 source span. */
export interface SourceSpan {
  readonly offset: number;
  readonly length: number;
}

export interface Diagnostic {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  /** Null for operation-level diagnostics with no applicable source location. */
  readonly span: SourceSpan | null;
  readonly operation?: string;
  readonly graph?: string;
  readonly target?: string;
  readonly construct?: string;
}

export type OperationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };
