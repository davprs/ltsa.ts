import type { SourceSpan } from './diagnostics.js';
import { TAU } from './graph.js';
import type { Lts, State, Transition } from './graph.js';
import { DEFAULT_MAX_STATES, DEFAULT_MAX_TRANSITIONS, ResourceFailure, WorkBudget } from './resources.js';
import { FspError } from './syntax.js';
import type { ImportDefinition, Program, Token } from './syntax.js';

export interface ImportResolutionContext {
  readonly process: string;
  readonly filename: string;
  readonly span: SourceSpan;
}

/** Host-neutral, synchronous AUT lookup. Returning undefined diagnoses a missing file. */
export type AutResolver = (filename: string, context: ImportResolutionContext) => string | Uint8Array | undefined;

export class AutSyntaxError extends Error {
  constructor(message: string, readonly line: number) {
    super(`AUT line ${line}: ${message}`);
  }
}

function unescape(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character !== '\\') {
      result += character;
      continue;
    }
    if (++index >= value.length) {
      result += '\\';
      break;
    }
    const escaped = value[index];
    result += escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped === 't' ? '\t'
      : escaped === 'b' ? '\b' : escaped === 'f' ? '\f' : escaped;
  }
  return result;
}

export function stringLiteral(token: Token): string {
  return token.kind === 'string' && token.text.length >= 2 ? unescape(token.text.slice(1, -1)) : token.text;
}

function integer(value: string, line: number, description: string, minimum = 0): number {
  if (!/^\d+$/.test(value)) throw new AutSyntaxError(`Expected ${description}`, line);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new AutSyntaxError(`Invalid ${description} '${value}'`, line);
  return parsed;
}

/** Parse the Aldebaran interchange accepted by classic AutCompactState, with strict validation. */
export function parseAUT(
  source: string,
  name = 'IMPORT',
  control = new WorkBudget('AUT import'),
  maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Lts {
  const lines = source.split(/\r\n|\n|\r/);
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length || !lines[0].trim()) throw new AutSyntaxError('File is empty', 1);
  const header = /^\s*des\s*\(\s*([^,()]+)\s*,\s*([^,()]+)\s*,\s*([^,()]+)\s*\)\s*$/.exec(lines[0]);
  if (!header) throw new AutSyntaxError("Expected 'des(initial,transitions,states)'", 1);
  const initial = integer(header[1].trim(), 1, 'a nonnegative initial state');
  const expectedTransitions = integer(header[2].trim(), 1, 'a nonnegative transition count');
  const stateCount = integer(header[3].trim(), 1, 'a positive state count', 1);
  if (initial >= stateCount) throw new AutSyntaxError(`Initial state ${initial} is outside 0..${stateCount - 1}`, 1);
  if (lines.length - 1 !== expectedTransitions) {
    throw new AutSyntaxError(`Transition count ${lines.length - 1} differs from header count ${expectedTransitions}`, 1);
  }
  control.ensureStates(stateCount, maxStates, `AUT import exceeds the ${maxStates}-state limit`);
  control.ensureTransitions(
    expectedTransitions, maxTransitions, `AUT import exceeds the ${maxTransitions}-transition limit`,
  );
  const states: State[] = Array.from({ length: stateCount }, (_, id) => ({ id, kind: 'normal' }));
  const transitions: Transition[] = [];
  const alphabet = new Set<string>();
  const seen = new Set<string>();
  const transition = /^\s*\(\s*([^,()]+)\s*,\s*(?:"((?:[^"\\]|\\.)*)"|([^,()]+?))\s*,\s*([^,()]+?)\s*\)\s*$/;
  for (let index = 1; index < lines.length; index++) {
    const line = index + 1;
    control.step();
    const match = transition.exec(lines[index]);
    if (!match) throw new AutSyntaxError('Expected (from,"action",to)', line);
    const from = integer(match[1].trim(), line, 'a source state');
    const to = integer(match[4].trim(), line, 'a destination state');
    if (from >= stateCount || to >= stateCount) {
      throw new AutSyntaxError(`Transition ${from} -> ${to} is outside 0..${stateCount - 1}`, line);
    }
    const action = match[2] === undefined ? match[3].trim() : unescape(match[2]);
    if (!action) throw new AutSyntaxError('Action labels must be nonempty', line);
    if (action !== TAU) alphabet.add(action);
    const key = JSON.stringify([from, action, to]);
    if (seen.has(key)) continue;
    seen.add(key);
    control.ensureTransitions(
      transitions.length + 1, maxTransitions, `AUT import exceeds the ${maxTransitions}-transition limit`,
    );
    transitions.push({ from, action, to });
  }
  // Classic AutCompactState reads the header's initial field only syntactically and starts at zero.
  return { name, initial: 0, states, transitions, alphabet: [...alphabet].sort() };
}

/** Resolve every import independently; no filesystem, cwd, or ambient host state is consulted. */
export function resolveImports(
  program: Program,
  resolver: AutResolver | undefined,
  control = new WorkBudget('AUT import'),
  maxStates = DEFAULT_MAX_STATES,
  maxTransitions = DEFAULT_MAX_TRANSITIONS,
): Program {
  const imports = program.imports;
  if (!imports?.size) return program;
  const definitions = new Map(program.definitions);
  const resolved = new Map(imports);
  const contentsByFilename = new Map<string, string | Uint8Array>();
  for (const declaration of imports.values()) {
    const filename = stringLiteral(declaration.import.filename);
    const location = { offset: declaration.import.filename.offset, length: declaration.import.filename.text.length };
    if (!resolver) throw new FspError(`AUT import '${declaration.name.text}' requires an explicit resolver`, declaration.import.filename);
    let contents: string | Uint8Array | undefined;
    if (contentsByFilename.has(filename)) {
      contents = contentsByFilename.get(filename)!;
    } else {
      try {
        contents = resolver(filename, { process: declaration.name.text, filename, span: location });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new FspError(`Unable to resolve AUT import '${declaration.name.text}' from '${filename}': ${message}`, declaration.import.filename);
      }
      if (contents === undefined) throw new FspError(`AUT import '${filename}' was not found`, declaration.import.filename);
      contentsByFilename.set(filename, contents);
    }
    let text: string;
    try {
      text = typeof contents === 'string' ? contents : new TextDecoder('utf-8', { fatal: true }).decode(contents);
    } catch (error) {
      throw new FspError(`AUT import '${filename}' is not valid UTF-8: ${error instanceof Error ? error.message : String(error)}`, declaration.import.filename);
    }
    try {
      const graph = parseAUT(text, declaration.name.text, control, maxStates, maxTransitions);
      const value: ImportDefinition = { ...declaration, import: { ...declaration.import, graph } };
      definitions.set(declaration.name.text, value);
      resolved.set(declaration.name.text, value);
    } catch (error) {
      if (error instanceof ResourceFailure) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new FspError(`Invalid AUT import '${filename}': ${message}`, declaration.import.filename);
    }
  }
  return { ...program, definitions, imports: resolved };
}
