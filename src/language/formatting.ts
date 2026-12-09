import type { Token } from '../syntax.js';
import type { ReadySourceAnalysis } from './analysis.js';
import { LanguageError } from './types.js';
import type { FormattingOptions, Range, TextEdit } from './types.js';

const keywords = new Set([
  'const', 'range', 'set', 'progress', 'menu', 'animation', 'fluent', 'assert', 'constraint', 'import',
  'if', 'then', 'else', 'when', 'forall', 'exists', 'compose', 'minimal', 'deterministic', 'property', 'initially',
]);
const opening = new Set(['(', '[', '{']);
const closing = new Set([')', ']', '}']);

function validate(options: FormattingOptions): void {
  if (!options || !Number.isSafeInteger(options.tabSize) || options.tabSize < 1 || options.tabSize > 64
    || typeof options.insertSpaces !== 'boolean'
    || [options.trimTrailingWhitespace, options.insertFinalNewline, options.trimFinalNewlines]
      .some(value => value !== undefined && typeof value !== 'boolean')) {
    throw new LanguageError('invalid-options', 'Formatting requires tabSize (1..64), insertSpaces, and Boolean optional flags');
  }
}

function fluentAngles(analysis: ReadySourceAnalysis): ReadonlySet<number> {
  const result = new Set<number>();
  for (const declaration of analysis.program.declarations) {
    if (declaration.kind !== 'fluent') continue;
    let started = false;
    for (const token of analysis.tokens) {
      if (token.offset < declaration.start.offset) continue;
      if (token.offset > declaration.end.offset) break;
      if (!started && token.text === '<') {
        result.add(token.offset);
        started = true;
      } else if (started && token.text === '>') {
        result.add(token.offset);
        break;
      }
    }
  }
  return result;
}

function compositionMarkers(tokens: readonly Token[]): ReadonlySet<number> {
  const result = new Set<number>();
  for (let index = 0; index < tokens.length - 2; index++) {
    if (tokens[index].text !== '||' || tokens[index + 1].kind !== 'identifier' || !/^[A-Z]/.test(tokens[index + 1].text)) continue;
    let cursor = index + 2;
    if (tokens[cursor]?.text === '(') {
      let depth = 1;
      cursor++;
      while (cursor < tokens.length && depth) {
        if (tokens[cursor].text === '(') depth++;
        else if (tokens[cursor].text === ')') depth--;
        cursor++;
      }
    }
    if (tokens[cursor]?.text === '=') result.add(tokens[index].offset);
  }
  return result;
}

function unary(tokens: readonly Token[], index: number): boolean {
  const text = tokens[index].text;
  if (['!', '~', '#', '[]', '<>'].includes(text)) return true;
  if (text !== '+' && text !== '-') return false;
  const previous = tokens[index - 1];
  return !previous || opening.has(previous.text)
    || ['=', ',', ';', '->', '..', '+', '-', '*', '/', '%', '&&', '||', '|', '<', '<=', '>', '>=', '==', '!=', 'when', 'then', 'else', 'initially'].includes(previous.text);
}

interface Context {
  readonly tokens: readonly Token[];
  readonly angles: ReadonlySet<number>;
  readonly markers: ReadonlySet<number>;
  readonly curlyDepth: readonly number[];
}

function separator(context: Context, index: number): string {
  const { tokens, angles, markers, curlyDepth } = context;
  const previous = tokens[index - 1];
  const current = tokens[index];
  if (!previous) return '';
  if ([',', ';', '.', ')', ']', '}'].includes(current.text)) return '';
  if (['(', '[', '.', '..', ':', '::'].includes(previous.text)) return '';
  if (['..', ':', '::'].includes(current.text)) return '';
  if (current.text === '(' && (previous.text === '@' || previous.kind === 'identifier' && !keywords.has(previous.text))) return '';
  if (current.text === '[' && (previous.kind === 'identifier' && previous.text !== 'forall' || previous.text === ']')) return '';
  if (previous.text === '{') return '';
  if (angles.has(current.offset) && current.text === '>') return '';
  if (angles.has(previous.offset) && previous.text === '<') return '';
  if (markers.has(previous.offset)) return '';
  if (unary(tokens, index - 1)) return '';
  if (curlyDepth[index] > 0 && (previous.text === '/' || current.text === '/')) return '';
  return ' ';
}

function formatSource(analysis: ReadySourceAnalysis, options: FormattingOptions): string {
  const { source, tokens } = analysis;
  const angles = fluentAngles(analysis);
  const markers = compositionMarkers(tokens);
  const curlyDepth: number[] = [];
  let curly = 0;
  let depth = 0;
  for (const token of tokens) {
    curlyDepth.push(curly);
    if (token.text === '{') curly++;
    else if (token.text === '}') curly = Math.max(0, curly - 1);
  }
  const context: Context = { tokens, angles, markers, curlyDepth };
  const indentation = (level: number) => options.insertSpaces ? ' '.repeat(options.tabSize * level) : '\t'.repeat(level);
  let output = '';
  let previousEnd = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'eof') break;
    const gap = source.slice(previousEnd, token.offset);
    if (/[\r\n]/.test(gap) && !/\/\/|\/\*/.test(gap)) {
      if (options.trimTrailingWhitespace === false) {
        const lastNewline = Math.max(gap.lastIndexOf('\n'), gap.lastIndexOf('\r'));
        output += gap.slice(0, lastNewline + 1);
      } else {
        output += gap.replace(/[^\r\n]/g, '');
      }
      const currentDepth = closing.has(token.text) ? Math.max(0, depth - 1) : depth;
      output += indentation(currentDepth);
    } else if (!/\/\/|\/\*/.test(gap)) {
      output += separator(context, index);
    } else {
      output += gap;
    }
    output += token.text;
    if (opening.has(token.text)) depth++;
    else if (closing.has(token.text)) depth = Math.max(0, depth - 1);
    previousEnd = token.offset + token.text.length;
  }
  output += source.slice(previousEnd);
  if (options.trimTrailingWhitespace !== false) output = output.replace(/[ \t]+(?=\r?$)/gm, '');
  if (options.trimFinalNewlines) output = output.replace(/(?:[ \t]*(?:\r\n|\n|\r))+[ \t]*$/, '');
  if (options.insertFinalNewline && output && !/[\r\n]$/.test(output)) output += source.includes('\r\n') ? '\r\n' : '\n';
  return output;
}

function allEdit(analysis: ReadySourceAnalysis, newText: string): readonly TextEdit[] {
  if (newText === analysis.source) return Object.freeze([]);
  return Object.freeze([Object.freeze({
    range: analysis.positions.range({ offset: 0, length: analysis.source.length }),
    newText,
  })]);
}

export function formatting(
  analysis: ReadySourceAnalysis,
  options: FormattingOptions,
  shouldCancel?: () => boolean,
): readonly TextEdit[] {
  validate(options);
  if (!analysis.syntaxValid) return Object.freeze([]);
  if (shouldCancel?.()) throw new LanguageError('cancelled', 'Formatting request was cancelled');
  return allEdit(analysis, formatSource(analysis, options));
}

function lineStart(source: string, line: number): number {
  let offset = 0;
  for (let index = 0; index < line; index++) offset = source.indexOf('\n', offset) + 1;
  return offset;
}

function lineEnd(source: string, line: number): number {
  const start = lineStart(source, line);
  const newline = source.indexOf('\n', start);
  let end = newline < 0 ? source.length : newline;
  if (end > start && source[end - 1] === '\r') end--;
  return end;
}

export function rangeFormatting(
  analysis: ReadySourceAnalysis,
  range: Range,
  options: FormattingOptions,
  shouldCancel?: () => boolean,
): readonly TextEdit[] {
  validate(options);
  const offsets = analysis.positions.offsetRange(range);
  if (!analysis.syntaxValid) return Object.freeze([]);
  if (shouldCancel?.()) throw new LanguageError('cancelled', 'Range formatting request was cancelled');
  const formatted = formatSource(analysis, { ...options, insertFinalNewline: false, trimFinalNewlines: false });
  const originalLines = analysis.source.split('\n');
  const formattedLines = formatted.split('\n');
  if (originalLines.length !== formattedLines.length) return Object.freeze([]);
  const startLine = range.start.line;
  const endLine = range.end.character === 0 && range.end.line > startLine ? range.end.line - 1 : range.end.line;
  const start = lineStart(analysis.source, startLine);
  const end = lineEnd(analysis.source, endLine);
  let newText = formattedLines[startLine].replace(/\r$/, '');
  for (let line = startLine; line < endLine; line++) {
    newText += analysis.source.slice(lineEnd(analysis.source, line), lineStart(analysis.source, line + 1));
    newText += formattedLines[line + 1].replace(/\r$/, '');
  }
  if (analysis.source.slice(start, end) === newText) return Object.freeze([]);
  return Object.freeze([Object.freeze({ range: analysis.positions.range({ offset: start, length: end - start }), newText })]);
}
