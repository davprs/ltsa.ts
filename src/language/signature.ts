import type { Token } from '../syntax.js';
import type { ReadySourceAnalysis, SemanticSymbol } from './analysis.js';
import { inTrivia } from './features.js';
import type { ParameterInformation, Position, SignatureHelp, SignatureInformation } from './types.js';

interface OpenParenthesis {
  readonly name?: Token;
  commas: number;
  brackets: number;
  braces: number;
}

function tokenIdentity(token: Token): string {
  return `${token.offset}:${token.text.length}`;
}

function activeCall(analysis: ReadySourceAnalysis, position: Position): { readonly name: Token; readonly commas: number } | null {
  const offset = analysis.positions.offsetAt(position);
  if (inTrivia(analysis.source, offset)) return null;
  const stack: OpenParenthesis[] = [];
  for (const [tokenIndex, token] of analysis.tokens.entries()) {
    if (token.offset >= offset || token.kind === 'eof') break;
    if (token.text === '(') {
      const previous = analysis.tokens[tokenIndex - 1];
      stack.push({
        name: previous?.kind === 'identifier' && /^[A-Z]/.test(previous.text) ? previous : undefined,
        commas: 0, brackets: 0, braces: 0,
      });
    } else if (token.text === ')') {
      stack.pop();
    } else if (token.text === '[' && stack.length) {
      stack[stack.length - 1].brackets++;
    } else if (token.text === ']' && stack.length) {
      stack[stack.length - 1].brackets = Math.max(0, stack[stack.length - 1].brackets - 1);
    } else if (token.text === '{' && stack.length) {
      stack[stack.length - 1].braces++;
    } else if (token.text === '}' && stack.length) {
      stack[stack.length - 1].braces = Math.max(0, stack[stack.length - 1].braces - 1);
    } else if (token.text === ',' && stack.length) {
      const open = stack[stack.length - 1];
      if (open.brackets === 0 && open.braces === 0) open.commas++;
    }
  }
  for (let index = stack.length - 1; index >= 0; index--) {
    const open = stack[index];
    if (open.name) return { name: open.name, commas: open.commas };
  }
  return null;
}

function definitionSymbol(analysis: ReadySourceAnalysis, name: Token): SemanticSymbol | undefined {
  if (analysis.topLevelSymbols.some(symbol => symbol.token === name)) return undefined;
  const occurrences = analysis.occurrences.get(tokenIdentity(name)) ?? [];
  const definitions = [...new Map(occurrences
    .filter(occurrence => ['process', 'composite', 'constraint', 'import'].includes(occurrence.symbol.kind))
    .map(occurrence => [occurrence.symbol.id, occurrence.symbol])).values()];
  if (definitions.length === 1) return definitions[0];
  if (occurrences.length || definitions.length > 1) return undefined;
  const candidates = analysis.topLevelSymbols.filter(symbol =>
    ['process', 'composite', 'constraint', 'import'].includes(symbol.kind) && symbol.name === name.text);
  return candidates.length === 1 ? candidates[0] : undefined;
}

function parameterLabels(signature: string): readonly string[] {
  const start = signature.indexOf('(');
  const end = signature.lastIndexOf(')');
  if (start < 0 || end <= start) return Object.freeze([]);
  const body = signature.slice(start + 1, end);
  const labels: string[] = [];
  let depth = 0;
  let startOfParameter = 0;
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (character === '(' || character === '[' || character === '{') depth++;
    else if (character === ')' || character === ']' || character === '}') depth--;
    else if (character === ',' && depth === 0) {
      labels.push(body.slice(startOfParameter, index).trim());
      startOfParameter = index + 1;
    }
  }
  labels.push(body.slice(startOfParameter).trim());
  return labels.filter(Boolean);
}

function information(symbol: SemanticSymbol): SignatureInformation {
  const label = symbol.detail.replace(/^(?:process|composition) /, '');
  const parameters: ParameterInformation[] = parameterLabels(label).map(parameter => Object.freeze({
    label: parameter,
    documentation: `Parameter ${parameter} of ${symbol.name}.`,
  }));
  return Object.freeze({ label, documentation: symbol.documentation, parameters: Object.freeze(parameters) });
}

export function signatureHelp(analysis: ReadySourceAnalysis, position: Position): SignatureHelp | null {
  const call = activeCall(analysis, position);
  if (!call) return null;
  const symbol = definitionSymbol(analysis, call.name);
  if (!symbol) return null;
  const signature = information(symbol);
  const activeParameter = Math.min(call.commas, Math.max(0, signature.parameters.length - 1));
  return Object.freeze({
    signatures: Object.freeze([signature]),
    activeSignature: 0,
    activeParameter,
  });
}
