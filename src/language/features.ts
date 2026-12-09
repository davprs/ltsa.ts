import type { SourceSpan } from '../diagnostics.js';
import type { Token } from '../syntax.js';
import { keywordDocumentation } from './analysis.js';
import type { ReadySourceAnalysis, SemanticSymbol } from './analysis.js';
import type { CompletionItem, DocumentSymbol, Hover, Location, Position, Range } from './types.js';

function tokenSpan(token: Token): SourceSpan {
  return { offset: token.offset, length: token.text.length };
}

export function tokenAt(analysis: ReadySourceAnalysis, offset: number, includeEnd = false): Token | undefined {
  let low = 0;
  let high = analysis.tokens.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (analysis.tokens[middle].offset <= offset) low = middle;
    else high = middle;
  }
  const token = analysis.tokens[low];
  if (!token || token.kind === 'eof' || offset < token.offset) return undefined;
  return offset < token.offset + token.text.length || includeEnd && offset === token.offset + token.text.length ? token : undefined;
}

export function symbolsAt(analysis: ReadySourceAnalysis, position: Position): readonly SemanticSymbol[] {
  const offset = analysis.positions.offsetAt(position);
  const token = tokenAt(analysis, offset, true);
  if (!token) return [];
  const occurrences = analysis.occurrences.get(`${token.offset}:${token.text.length}`) ?? [];
  // The initial local state shares its name token with the top-level process. At that dual declaration,
  // ordinary navigation selects the top-level declaration; a recursive-state occurrence selects the state.
  const topLevel = occurrences.find(occurrence => occurrence.symbol.kind === 'process' || occurrence.symbol.kind === 'composite');
  const candidates = topLevel ? [topLevel] : occurrences;
  return [...new Map(candidates.map(occurrence => [occurrence.symbol.id, occurrence.symbol])).values()];
}

function symbolAt(analysis: ReadySourceAnalysis, position: Position): SemanticSymbol | undefined {
  return symbolsAt(analysis, position)[0];
}

function location(uri: string, range: Range): Location {
  return Object.freeze({ uri, range });
}

function symbolLocation(analysis: ReadySourceAnalysis, uri: string, symbol: SemanticSymbol): Location {
  return location(uri, analysis.positions.range(tokenSpan(symbol.token)));
}

function markdown(detail: string, documentation: string): Hover['contents'] {
  return { kind: 'markdown', value: `\`\`\`fsp\n${detail}\n\`\`\`\n\n${documentation}` };
}

export function hover(analysis: ReadySourceAnalysis, position: Position): Hover | null {
  const offset = analysis.positions.offsetAt(position);
  const token = tokenAt(analysis, offset, true);
  const symbol = symbolAt(analysis, position);
  if (token && symbol) {
    return Object.freeze({
      range: analysis.positions.range(tokenSpan(token)),
      contents: markdown(symbol.detail, symbol.documentation),
    });
  }
  if (token) {
    const documentation = keywordDocumentation[token.text];
    if (documentation) {
      return Object.freeze({
        range: analysis.positions.range(tokenSpan(token)),
        contents: markdown(documentation.detail, documentation.documentation),
      });
    }
  }
  return null;
}

export function definition(analysis: ReadySourceAnalysis, uri: string, position: Position): readonly Location[] {
  const locations = symbolsAt(analysis, position).map(symbol => symbolLocation(analysis, uri, symbol));
  locations.sort((left, right) => left.range.start.line - right.range.start.line
    || left.range.start.character - right.range.start.character);
  return Object.freeze(locations);
}

export function references(
  analysis: ReadySourceAnalysis,
  uri: string,
  position: Position,
  includeDeclaration: boolean,
): readonly Location[] {
  const symbols = symbolsAt(analysis, position);
  if (symbols.length === 0) return Object.freeze([]);
  const seen = new Set<string>();
  const locations: Location[] = [];
  for (const symbol of symbols) {
    for (const occurrence of symbol.occurrences) {
      if (!includeDeclaration && occurrence.declaration) continue;
      const identity = `${occurrence.token.offset}:${occurrence.token.text.length}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      locations.push(location(uri, analysis.positions.range(tokenSpan(occurrence.token))));
    }
  }
  locations.sort((left, right) => left.range.start.line - right.range.start.line
    || left.range.start.character - right.range.start.character);
  return Object.freeze(locations);
}

function documentSymbol(analysis: ReadySourceAnalysis, symbol: SemanticSymbol): DocumentSymbol {
  const children = analysis.symbols.filter(candidate => candidate.parent === symbol && candidate.kind === 'state')
    .sort((left, right) => left.token.offset - right.token.offset || left.id - right.id)
    .map(child => documentSymbol(analysis, child));
  const range = (span: SourceSpan | Token) => analysis.positions.range('length' in span ? span : tokenSpan(span));
  return Object.freeze({
    name: symbol.name,
    kind: symbol.kind,
    detail: symbol.detail,
    range: range(symbol.fullSpan),
    selectionRange: range(symbol.token),
    ...(children.length ? { children: Object.freeze(children) } : {}),
  });
}

export function documentSymbols(analysis: ReadySourceAnalysis): readonly DocumentSymbol[] {
  return Object.freeze(analysis.topLevelSymbols.map(symbol => documentSymbol(analysis, symbol)));
}

export function inTrivia(source: string, offset: number): boolean {
  let state: 'code' | 'line' | 'block' | 'string' = 'code';
  for (let index = 0; index < offset; index++) {
    const current = source[index];
    const next = source[index + 1];
    if (state === 'line') {
      if (current === '\n' || current === '\r') state = 'code';
    } else if (state === 'block') {
      if (current === '*' && next === '/') {
        state = 'code';
        index++;
      }
    } else if (state === 'string') {
      if (current === '\n' || current === '\r') state = 'code';
      else if (current === '\\' && next !== '\n' && next !== '\r') index++;
      else if (current === '"') state = 'code';
    } else if (current === '/' && next === '/') {
      state = 'line';
      index++;
    } else if (current === '/' && next === '*') {
      state = 'block';
      index++;
    } else if (current === '"') {
      state = 'string';
    }
  }
  return state !== 'code';
}

function item(label: string, kind: CompletionItem['kind'], detail: string, documentation: string): CompletionItem {
  return Object.freeze({ label, kind, detail, documentation, insertTextFormat: 1 as const, insertText: label });
}

function keyword(label: string): CompletionItem {
  const documentation = keywordDocumentation[label] ?? { detail: 'FSP syntax', documentation: `Supported FSP keyword \`${label}\`.` };
  return item(label, 'keyword', documentation.detail, documentation.documentation);
}

function symbolItem(symbol: SemanticSymbol): CompletionItem {
  return item(symbol.name, symbol.kind, symbol.detail, symbol.documentation);
}

function unique(items: Iterable<CompletionItem>): readonly CompletionItem[] {
  const labels = new Map<string, CompletionItem>();
  for (const item of items) if (item.label !== 'tau' && !labels.has(item.label)) labels.set(item.label, item);
  return Object.freeze([...labels.values()].sort((left, right) => left.label.localeCompare(right.label)));
}

function visibleSymbols(analysis: ReadySourceAnalysis, offset: number): readonly SemanticSymbol[] {
  const scopes = analysis.completionScopes.filter(scope => offset >= scope.start && offset <= scope.end && scope.end > scope.start)
    .sort((left, right) => (left.end - left.start) - (right.end - right.start));
  return scopes[0]?.symbols ?? analysis.topLevelSymbols;
}

function unmatchedTokensBefore(analysis: ReadySourceAnalysis, offset: number, text: string): number[] {
  const stack: number[] = [];
  const closing = text === '[' ? ']' : text === '{' ? '}' : ')';
  for (const [index, token] of analysis.tokens.entries()) {
    if (token.offset >= offset) break;
    if (token.text === text) stack.push(index);
    else if (token.text === closing) stack.pop();
  }
  return stack;
}

function unmatchedTokenBefore(analysis: ReadySourceAnalysis, offset: number, text: string): number {
  return unmatchedTokensBefore(analysis, offset, text).at(-1) ?? -1;
}

function unmatchedBefore(analysis: ReadySourceAnalysis, offset: number, text: string): boolean {
  return unmatchedTokenBefore(analysis, offset, text) >= 0;
}

function inferredCompositeDeclaration(source: string, offset: number): boolean {
  const lines = source.slice(0, offset).split('\n');
  const flags = String.raw`(?:(?:minimal|deterministic|property|compose)\s+)*`;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (new RegExp(`^\\s*${flags}\\|\\|`).test(line)) return true;
    if (new RegExp(`^\\s*(?:${flags}(?:const|range|set|progress|fluent|assert)\\b|${flags}[A-Z][A-Za-z0-9_]*\\s*(?:\\([^)]*\\))?\\s*=)`).test(line)) return false;
  }
  return false;
}

function inStaticCondition(tokens: readonly Token[]): boolean {
  for (let index = tokens.length - 1; index >= 0; index--) {
    const text = tokens[index].text;
    if (text === 'if') return true;
    if (['then', 'else', '=', '->', ';', '.', '['].includes(text)) return false;
  }
  return false;
}

export function completion(analysis: ReadySourceAnalysis, position: Position): readonly CompletionItem[] {
  const offset = analysis.positions.offsetAt(position);
  if (inTrivia(analysis.source, offset)) return Object.freeze([]);
  const current = tokenAt(analysis, offset, true);
  const partialIdentifier = current && offset > current.offset && ['identifier', 'number', 'quoted'].includes(current.kind);
  const before = partialIdentifier ? current.offset : offset;
  const previousTokens = analysis.tokens.filter(token => token.offset < before && token.kind !== 'eof');
  const previous = previousTokens.at(-1);
  const containing = analysis.topLevelSymbols.find(symbol => {
    const end = symbol.fullSpan.offset + symbol.fullSpan.length;
    return offset >= symbol.fullSpan.offset && offset <= end;
  });
  const symbols = visibleSymbols(analysis, offset);
  const expressionSymbols = symbols.filter(symbol => ['constant', 'parameter', 'variable'].includes(symbol.kind));
  const states = symbols.filter(symbol => ['state', 'process', 'composite', 'constraint', 'import'].includes(symbol.kind));
  const definitions = symbols.filter(symbol => ['process', 'composite', 'constraint', 'import'].includes(symbol.kind));
  const sets = symbols.filter(symbol => symbol.kind === 'set');
  const ranges = symbols.filter(symbol => symbol.kind === 'range');
  const actions = [...analysis.actions].map(label => item(label, 'action', 'Action label', 'A statically known action label in this document.'));

  const lineStart = analysis.source.lastIndexOf('\n', offset - 1) + 1;
  const linePrefix = analysis.source.slice(lineStart, offset);
  const declaration = containing?.declaration && 'start' in containing.declaration ? containing.declaration : undefined;
  const introducer = /^\s*(const|range|set|progress|fluent|assert)\b/.exec(linePrefix)?.[1];
  const declarationKind = (introducer === 'const' ? 'constant' : introducer === 'assert' ? 'assertion' : introducer)
    ?? (declaration?.kind === 'unsupported' ? declaration.construct : declaration?.kind);
  const argumentContext = unmatchedTokensBefore(analysis, offset, '(').some(parenthesis => parenthesis > 0
    && analysis.tokens[parenthesis - 1].kind === 'identifier' && /^[A-Z]/.test(analysis.tokens[parenthesis - 1].text));
  const compositeContext = containing?.kind === 'composite' || !containing && inferredCompositeDeclaration(analysis.source, offset);
  const staticCondition = inStaticCondition(previousTokens);
  if (declarationKind === 'constant' || declarationKind === 'range') {
    return unique(expressionSymbols.map(symbolItem));
  }
  if (declarationKind === 'assertion' || declarationKind === 'constraint') {
    return unique([
      ...symbols.filter(symbol => symbol.kind === 'fluent' || symbol.kind === 'assertion' || symbol.kind === 'variable').map(symbolItem),
      ...actions, ...['TRUE', 'FALSE', 'forall', 'exists'].map(keyword),
    ]);
  }

  const bracket = unmatchedTokenBefore(analysis, offset, '[');
  if (bracket >= 0) {
    const name = analysis.tokens[bracket - 1];
    const beforeName = analysis.tokens[bracket - 2];
    const localStateIndex = !argumentContext && name?.kind === 'identifier' && /^[A-Z]/.test(name.text)
      && beforeName && ![',', '@', 'minimal', 'deterministic', 'property', 'compose'].includes(beforeName.text)
      && declarationKind !== 'progress' && declarationKind !== 'fluent';
    if (argumentContext || localStateIndex) return unique(expressionSymbols.map(symbolItem));
    return unique([...expressionSymbols.map(symbolItem), ...ranges.map(symbolItem), ...sets.map(symbolItem), ...actions]);
  }
  if (unmatchedBefore(analysis, offset, '{') || previous?.text === '{' || declarationKind === 'set' || declarationKind === 'menu') {
    return unique([...actions, ...sets.map(symbolItem)]);
  }
  if (compositeContext && !argumentContext && previous && ['=', '||'].includes(previous.text) && !staticCondition) {
    return unique(definitions.map(symbolItem));
  }
  if (previous && ['=', '..', '+', '-', '*', '/', '%', '&&', '||', '<', '<=', '>', '>=', '==', '!=', 'when', 'then', 'initially'].includes(previous.text)) {
    if (previous.text === '=' || previous.text === 'when') {
      return unique([
        ...expressionSymbols.map(symbolItem),
        ...(previous.text === '=' ? [...states.map(symbolItem), ...['STOP', 'END', 'ERROR'].map(keyword)] : []),
      ]);
    }
    return unique(expressionSymbols.map(symbolItem));
  }
  if (previous?.text === '->') {
    return unique([...states.map(symbolItem), ...['STOP', 'END', 'ERROR'].map(keyword)]);
  }
  if (previous?.text === '(' && (argumentContext || staticCondition)) return unique(expressionSymbols.map(symbolItem));
  if (previous?.text === '(' && compositeContext) return unique(definitions.map(symbolItem));
  if (previous?.text === '(' || previous?.text === '|') {
    return unique([...actions, ...sets.map(symbolItem), keyword('when')]);
  }
  if (previous?.text === ':' || previous?.text === '::') {
    return unique(definitions.map(symbolItem));
  }
  if (declarationKind === 'progress' || declarationKind === 'fluent') {
    return unique([...actions, ...sets.map(symbolItem), ...expressionSymbols.map(symbolItem)]);
  }
  const emptyLine = /^[\t ]*$/.test(analysis.source.slice(lineStart, offset));
  if (!containing && !unmatchedBefore(analysis, offset, '(') && !unmatchedBefore(analysis, offset, '{')
    && (!previous || previous.text === '.' || emptyLine)) {
    return unique([
      ...['const', 'range', 'set', 'progress', 'fluent', 'assert', 'menu', 'animation', 'constraint', 'import', 'minimal', 'deterministic', 'property', 'compose'].map(keyword),
      item('||', 'keyword', 'Parallel composition', 'Introduces a parallel composition declaration.'),
    ]);
  }
  return unique([
    ...actions, ...sets.map(symbolItem), ...states.map(symbolItem), ...expressionSymbols.map(symbolItem),
    ...['STOP', 'END', 'ERROR', 'if', 'forall'].map(keyword),
  ]);
}
