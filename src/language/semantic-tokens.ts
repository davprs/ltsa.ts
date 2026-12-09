import type { Token } from '../syntax.js';
import type { ReadySourceAnalysis, Occurrence, SemanticSymbol } from './analysis.js';
import { LanguageError } from './types.js';
import type { SemanticTokens, SemanticTokensLegend } from './types.js';

export const semanticTokensLegend: SemanticTokensLegend = Object.freeze({
  tokenTypes: Object.freeze([
    'namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable',
    'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string',
    'number', 'regexp', 'operator', 'decorator',
  ]),
  tokenModifiers: Object.freeze([
    'declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification',
    'documentation', 'defaultLibrary',
  ]),
});

const tokenType = new Map(semanticTokensLegend.tokenTypes.map((name, index) => [name, index]));
const tokenModifier = new Map(semanticTokensLegend.tokenModifiers.map((name, index) => [name, index]));
const modifier = (name: string): number => 1 << tokenModifier.get(name)!;
const declarationMask = modifier('declaration');
const readonlyMask = modifier('readonly');
const defaultLibraryMask = modifier('defaultLibrary');

const keywords = new Set([
  'const', 'range', 'set', 'progress', 'menu', 'animation', 'fluent', 'assert', 'constraint', 'import',
  'if', 'then', 'else', 'when', 'forall', 'exists', 'compose', 'minimal', 'deterministic', 'property', 'initially',
  'U', 'W', 'R', 'X',
]);
const builtins = new Set(['STOP', 'END', 'ERROR', 'TRUE', 'FALSE']);
const punctuation = new Set(['(', ')', '[', ']', '{', '}', ',', ';', '.', ':', '::']);

interface EncodedToken {
  readonly offset: number;
  readonly length: number;
  readonly type: number;
  readonly modifiers: number;
}

function symbolType(symbol: SemanticSymbol): number {
  const name = symbol.kind === 'process' ? 'function'
    : symbol.kind === 'composite' ? 'class'
    : symbol.kind === 'state' ? 'method'
    : symbol.kind === 'constant' ? 'variable'
    : symbol.kind === 'range' ? 'type'
    : symbol.kind === 'set' ? 'enum'
    : symbol.kind === 'progress' || symbol.kind === 'fluent' || symbol.kind === 'assertion' ? 'property'
    : symbol.kind === 'menu' ? 'enum'
    : symbol.kind === 'animation' ? 'class'
    : symbol.kind === 'constraint' ? 'function'
    : symbol.kind === 'import' ? 'namespace'
    : symbol.kind;
  return tokenType.get(name)!;
}

function occurrenceToken(occurrence: Occurrence): EncodedToken {
  const symbol = occurrence.symbol;
  let modifiers = occurrence.declaration ? declarationMask : 0;
  if (symbol.kind === 'constant' || symbol.kind === 'range' || symbol.kind === 'set') modifiers |= readonlyMask;
  return {
    offset: occurrence.token.offset,
    length: occurrence.token.text.length,
    type: symbolType(symbol),
    modifiers,
  };
}

function lexicalToken(token: Token): EncodedToken | undefined {
  if (token.kind === 'eof' || token.text.length === 0) return undefined;
  let type: string | undefined;
  let modifiers = 0;
  if (builtins.has(token.text)) {
    type = 'enumMember';
    modifiers = defaultLibraryMask | readonlyMask;
  } else if (keywords.has(token.text)) type = 'keyword';
  else if (token.kind === 'number') type = 'number';
  else if (token.kind === 'quoted' || token.kind === 'string') type = 'string';
  else if (token.kind === 'identifier' && /^[a-z_]/.test(token.text)) type = 'event';
  else if (token.kind === 'symbol' && !punctuation.has(token.text)) type = 'operator';
  return type === undefined ? undefined : {
    offset: token.offset, length: token.text.length, type: tokenType.get(type)!, modifiers,
  };
}

function commentSpan(output: EncodedToken[], source: string, start: number, end: number): void {
  let lineStart = start;
  for (let index = start; index <= end; index++) {
    if (index !== end && source.charCodeAt(index) !== 10) continue;
    let lineEnd = index;
    if (index !== end && lineEnd > lineStart && source.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    if (lineEnd > lineStart) {
      output.push({ offset: lineStart, length: lineEnd - lineStart, type: tokenType.get('comment')!, modifiers: 0 });
    }
    lineStart = index + 1;
  }
}

function commentsInGap(output: EncodedToken[], source: string, start: number, end: number): void {
  const gap = source.slice(start, end);
  const pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
  for (const match of gap.matchAll(pattern)) {
    const commentStart = start + match.index;
    commentSpan(output, source, commentStart, commentStart + match[0].length);
  }
}

function sourceTokens(analysis: ReadySourceAnalysis): EncodedToken[] {
  const result = new Map<string, EncodedToken>();
  const add = (token: EncodedToken | undefined) => {
    if (token && token.length > 0) {
      const identity = `${token.offset}:${token.length}`;
      if (!result.has(identity)) result.set(identity, token);
    }
  };
  for (const occurrences of analysis.occurrences.values()) {
    if (occurrences.length) add(occurrenceToken(occurrences[0]));
  }
  let previousEnd = 0;
  for (const token of analysis.tokens) {
    const comments: EncodedToken[] = [];
    commentsInGap(comments, analysis.source, previousEnd, token.offset);
    for (const comment of comments) add(comment);
    add(lexicalToken(token));
    previousEnd = token.offset + token.text.length;
  }
  return [...result.values()].sort((left, right) => left.offset - right.offset || left.length - right.length);
}

export function semanticTokens(
  analysis: ReadySourceAnalysis,
  resultId: string,
  shouldCancel?: () => boolean,
): SemanticTokens {
  const tokens = sourceTokens(analysis);
  const data: number[] = [];
  let previousLine = 0;
  let previousCharacter = 0;
  for (const [index, token] of tokens.entries()) {
    if (index % 128 === 0 && shouldCancel?.()) throw new LanguageError('cancelled', 'Semantic token request was cancelled');
    const start = analysis.positions.positionAt(token.offset);
    const end = analysis.positions.positionAt(token.offset + token.length);
    // Every emitted token is confined to one SourcePositions line. Comments are explicitly split above.
    if (end.line !== start.line) continue;
    const deltaLine = start.line - previousLine;
    const deltaCharacter = deltaLine === 0 ? start.character - previousCharacter : start.character;
    data.push(deltaLine, deltaCharacter, token.length, token.type, token.modifiers);
    previousLine = start.line;
    previousCharacter = start.character;
  }
  return Object.freeze({ data: Object.freeze(data), resultId });
}
