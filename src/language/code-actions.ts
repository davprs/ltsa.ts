import type { Diagnostic, SourceSpan } from '../diagnostics.js';
import type { Token, TopLevelDeclaration } from '../syntax.js';
import type { ReadySourceAnalysis } from './analysis.js';
import { LanguageError } from './types.js';
import type { CodeAction, CodeActionContext, Range, TextEdit, WorkspaceEdit } from './types.js';

interface SafeFix {
  readonly diagnostic: Diagnostic;
  readonly declaration?: TopLevelDeclaration;
  readonly kind: 'duplicate' | 'unsupported' | 'implicit-error';
}

interface PositionedFix {
  readonly fix: SafeFix;
  readonly span: SourceSpan;
  readonly edit: TextEdit;
}

function declarationName(declaration: TopLevelDeclaration): Token | undefined {
  switch (declaration.kind) {
    case 'constant': case 'range': case 'set': case 'assertion': case 'unsupported': return declaration.name;
    case 'definition': return declaration.value.name;
    case 'progress': case 'fluent': return declaration.value.name;
  }
}

function declarationNamespace(declaration: TopLevelDeclaration): string {
  return declaration.kind === 'definition' ? 'definition' : declaration.kind;
}

function intersects(start: number, end: number, diagnostic: Diagnostic): boolean {
  if (!diagnostic.span) return false;
  const diagnosticStart = diagnostic.span.offset;
  const diagnosticEnd = diagnosticStart + diagnostic.span.length;
  return diagnosticStart <= end && diagnosticEnd >= start;
}

function removalSpan(analysis: ReadySourceAnalysis, declaration: TopLevelDeclaration): SourceSpan {
  let start = declaration.start.offset;
  let end = declaration.end.offset + declaration.end.text.length;
  const source = analysis.source;
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const wholeLine = /^[\t ]*$/.test(source.slice(lineStart, start));
  if (wholeLine) start = lineStart;
  let suffix = end;
  while (source[suffix] === ' ' || source[suffix] === '\t') suffix++;
  if (wholeLine && (source[suffix] === '\n' || source[suffix] === '\r')) {
    if (source[suffix] === '\r' && source[suffix + 1] === '\n') suffix++;
    end = suffix + 1;
  } else if (wholeLine) {
    end = suffix;
  }
  return { offset: start, length: end - start };
}

function edit(uri: string, edits: readonly TextEdit[]): WorkspaceEdit {
  return Object.freeze({ changes: Object.freeze({ [uri]: Object.freeze(edits) }) });
}

function declarationFix(
  declarations: readonly TopLevelDeclaration[],
  index: number,
  diagnostic: Diagnostic,
): SafeFix | undefined {
  const declaration = declarations[index];
  if (diagnostic.code === 'unsupported-construct' && declaration.kind === 'unsupported'
    && diagnostic.construct === declaration.construct && diagnostic.span
    && declaration.start.offset === diagnostic.span.offset && declaration.start.text.length === diagnostic.span.length) {
    return { diagnostic, declaration, kind: 'unsupported' };
  }
  const name = declarationName(declaration);
  if (!name || !diagnostic.span || name.offset !== diagnostic.span.offset || name.text.length !== diagnostic.span.length) return undefined;
  if (diagnostic.code !== 'invalid-source' || diagnostic.message !== `Duplicate definition '${name.text}'`) return undefined;
  const earlier = declarations.slice(0, index).some(candidate =>
    declarationNamespace(candidate) === declarationNamespace(declaration) && declarationName(candidate)?.text === name.text);
  return earlier ? { diagnostic, declaration, kind: 'duplicate' } : undefined;
}

function implicitErrorFix(analysis: ReadySourceAnalysis, diagnostic: Diagnostic): SafeFix | undefined {
  if (diagnostic.code !== 'undefined-state' || !diagnostic.span) return undefined;
  const match = /^Undefined state '([A-Z][A-Za-z0-9_]*)' is treated as ERROR$/.exec(diagnostic.message);
  const span = diagnostic.span;
  if (!match || analysis.source.slice(span.offset, span.offset + span.length) !== match[1]) return undefined;
  const tokenIndex = analysis.tokens.findIndex(token => token.offset === span.offset
    && token.kind === 'identifier' && token.text === match[1]);
  if (tokenIndex < 0) return undefined;
  // Indexed, sequenced, or otherwise decorated references need more than a token replacement.
  const next = analysis.tokens[tokenIndex + 1];
  if (next && next.kind !== 'eof' && ![')', ']', '}', ',', ';', '.', '|', '||'].includes(next.text)) return undefined;
  return { diagnostic, kind: 'implicit-error' };
}

function fixes(analysis: ReadySourceAnalysis, offsets?: { start: number; end: number }): readonly SafeFix[] {
  const result: SafeFix[] = [];
  for (const diagnostic of analysis.report.diagnostics) {
    if (offsets && !intersects(offsets.start, offsets.end, diagnostic)) continue;
    const implicit = implicitErrorFix(analysis, diagnostic);
    if (implicit) {
      result.push(implicit);
      continue;
    }
    for (const [index, declaration] of analysis.program.declarations.entries()) {
      const fix = declarationFix(analysis.program.declarations, index, diagnostic);
      if (fix) result.push(fix);
    }
  }
  return result;
}

function positioned(analysis: ReadySourceAnalysis, fix: SafeFix): PositionedFix {
  const span = fix.declaration ? removalSpan(analysis, fix.declaration) : fix.diagnostic.span!;
  return {
    fix,
    span,
    edit: Object.freeze({
      range: analysis.positions.range(span),
      newText: fix.kind === 'implicit-error' ? 'ERROR' : '',
    }),
  };
}

function title(fix: SafeFix): string {
  if (fix.kind === 'implicit-error') return 'Make the implicit ERROR state explicit';
  const name = declarationName(fix.declaration!)!;
  return fix.kind === 'duplicate'
    ? `Remove duplicate declaration '${name.text}'`
    : `Remove unsupported '${fix.declaration!.kind === 'unsupported' ? fix.declaration!.construct : ''}' declaration`;
}

function fixAllTitle(fixes: readonly PositionedFix[]): string {
  const kinds = new Set(fixes.map(item => item.fix.kind));
  if (kinds.size === 1) {
    const kind = fixes[0].fix.kind;
    if (kind === 'duplicate') return 'Remove all duplicate declarations';
    if (kind === 'unsupported') return 'Remove all unsupported declarations';
    return 'Make all implicit ERROR states explicit';
  }
  return 'Apply all safe FSP fixes';
}

export function codeActions(
  analysis: ReadySourceAnalysis,
  uri: string,
  range: Range,
  context: CodeActionContext,
): readonly CodeAction[] {
  if (!context || typeof context !== 'object' || context.only !== undefined
    && (!Array.isArray(context.only) || context.only.some(kind => typeof kind !== 'string'))
    || context.diagnostics !== undefined && !Array.isArray(context.diagnostics)) {
    throw new LanguageError('invalid-options', 'Code action context diagnostics and only must be arrays when supplied');
  }
  const offsets = analysis.positions.offsetRange(range);
  const only = context.only ?? [];
  const quickfixes = only.length === 0 || only.includes('quickfix');
  const fixAll = only.length === 0 || only.some(kind => kind === 'source' || kind === 'source.fixAll' || kind === 'source.fixAll.fsp');
  if (!analysis.syntaxValid || !quickfixes && !fixAll) return Object.freeze([]);
  const actions: CodeAction[] = [];
  if (quickfixes) {
    for (const fix of fixes(analysis, offsets)) {
      actions.push(Object.freeze({
        title: title(fix),
        kind: 'quickfix',
        diagnostics: Object.freeze([fix.diagnostic]),
        edit: edit(uri, [positioned(analysis, fix).edit]),
        ...(fix.kind === 'implicit-error' ? { isPreferred: true } : {}),
      }));
    }
  }
  if (fixAll) {
    // Prefer the earlier, wider declaration removal if a token replacement falls inside it.
    const candidates = fixes(analysis).map(fix => positioned(analysis, fix))
      .sort((left, right) => left.span.offset - right.span.offset || right.span.length - left.span.length);
    const selected: PositionedFix[] = [];
    let end = -1;
    for (const candidate of candidates) {
      if (candidate.span.offset < end) continue;
      selected.push(candidate);
      end = candidate.span.offset + candidate.span.length;
    }
    if (selected.length) {
      actions.push(Object.freeze({
        title: fixAllTitle(selected),
        kind: 'source.fixAll.fsp',
        diagnostics: Object.freeze(selected.map(item => item.fix.diagnostic)),
        edit: edit(uri, selected.map(item => item.edit)),
      }));
    }
  }
  return Object.freeze(actions);
}
