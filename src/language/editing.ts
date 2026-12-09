import type { Token } from '../syntax.js';
import type { ReadySourceAnalysis, SemanticSymbol } from './analysis.js';
import { symbolsAt, tokenAt } from './features.js';
import { LanguageError } from './types.js';
import type { Position, PrepareRenameResult, TextEdit, WorkspaceEdit } from './types.js';

const upperName = /^[A-Z][A-Za-z0-9_]*$/;
const variableName = /^[a-z_][A-Za-z0-9_]*$/;
const reserved = new Set([
  'STOP', 'END', 'ERROR', 'TRUE', 'FALSE', 'const', 'range', 'set', 'progress', 'fluent', 'assert',
  'menu', 'animation', 'constraint', 'import',
  'if', 'then', 'else', 'when', 'forall', 'exists', 'compose', 'minimal', 'deterministic', 'property', 'initially',
]);

interface RenameTarget {
  readonly token: Token;
  readonly symbols: readonly SemanticSymbol[];
}

function identity(token: Token): string {
  return `${token.offset}:${token.text.length}`;
}

function renameTarget(analysis: ReadySourceAnalysis, position: Position): RenameTarget | undefined {
  const offset = analysis.positions.offsetAt(position);
  const token = tokenAt(analysis, offset, true);
  if (!token || !analysis.syntaxValid) return undefined;
  const initial = symbolsAt(analysis, position);
  if (initial.length === 0) return undefined;

  const symbols = new Map<number, SemanticSymbol>();
  const add = (symbol: SemanticSymbol) => symbols.set(symbol.id, symbol);
  const addSharedDeclaration = (symbol: SemanticSymbol) => {
    const occurrences = analysis.occurrences.get(identity(symbol.token)) ?? [];
    for (const occurrence of occurrences) if (occurrence.declaration) add(occurrence.symbol);
  };
  for (const symbol of initial) {
    add(symbol);
    // A process name and its initial local state are one source token. Renaming either must retain
    // both sides of that declaration and every reference to both semantic identities.
    addSharedDeclaration(symbol);
    if (symbol.kind === 'state') {
      // Overloaded state declarations share a textual base name, and dynamic references can resolve
      // to more than one overload. Rename the complete base-name family rather than changing only
      // a statically convenient subset of its occurrences.
      for (const candidate of analysis.symbols) {
        if (candidate.kind === 'state' && candidate.parent === symbol.parent && candidate.name === symbol.name) {
          add(candidate);
          addSharedDeclaration(candidate);
        }
      }
    }
  }
  return { token, symbols: [...symbols.values()].sort((left, right) => left.id - right.id) };
}

function namespace(symbol: SemanticSymbol): string {
  if (['process', 'composite', 'constraint', 'import'].includes(symbol.kind)) return 'definition';
  if (symbol.kind === 'menu' || symbol.kind === 'animation') return 'menu';
  if (symbol.kind === 'parameter' || symbol.kind === 'variable') return 'variable';
  return symbol.kind;
}

function validNewName(target: RenameTarget, newName: string): boolean {
  return target.symbols.every(symbol => {
    const valid = symbol.kind === 'variable' ? variableName.test(newName) : upperName.test(newName);
    return valid && (!reserved.has(newName) || newName === symbol.name);
  });
}

function ensureNoCollisions(analysis: ReadySourceAnalysis, target: RenameTarget, newName: string): void {
  const targets = new Set(target.symbols.map(symbol => symbol.id));
  for (const symbol of target.symbols) {
    for (const candidate of analysis.symbols) {
      if (targets.has(candidate.id) || candidate.name !== newName) continue;
      if (candidate.parent === symbol.parent && namespace(candidate) === namespace(symbol)) {
        throw new LanguageError('invalid-options', `Rename to '${newName}' would collide with another ${namespace(symbol)}`);
      }
    }
  }
}

export function prepareRename(analysis: ReadySourceAnalysis, position: Position): PrepareRenameResult | null {
  const target = renameTarget(analysis, position);
  if (!target) return null;
  return Object.freeze({
    range: analysis.positions.range({ offset: target.token.offset, length: target.token.text.length }),
    placeholder: target.token.text,
  });
}

export function rename(
  analysis: ReadySourceAnalysis,
  uri: string,
  position: Position,
  newName: string,
): WorkspaceEdit {
  if (typeof newName !== 'string') throw new LanguageError('invalid-options', 'The rename name must be a string');
  const target = renameTarget(analysis, position);
  if (!target) return Object.freeze({ changes: Object.freeze({ [uri]: Object.freeze([]) }) });
  if (!validNewName(target, newName)) {
    throw new LanguageError('invalid-options', `Invalid FSP identifier '${newName}' for this symbol`);
  }
  ensureNoCollisions(analysis, target, newName);

  const occurrences = new Map<string, Token>();
  for (const symbol of target.symbols) {
    for (const occurrence of symbol.occurrences) occurrences.set(identity(occurrence.token), occurrence.token);
  }
  const edits: TextEdit[] = [];
  if (newName !== target.token.text) {
    for (const token of [...occurrences.values()].sort((left, right) => left.offset - right.offset)) {
      edits.push(Object.freeze({
        range: analysis.positions.range({ offset: token.offset, length: token.text.length }),
        newText: newName,
      }));
    }
  }
  return Object.freeze({ changes: Object.freeze({ [uri]: Object.freeze(edits) }) });
}
