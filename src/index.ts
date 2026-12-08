import { Compiler } from './compiler.js';
import type { ProgressProperty } from './checks.js';
import type { Assertion } from './ltl.js';
import type { Lts } from './graph.js';
import { FspError, parse } from './syntax.js';

export type { Lts, State, StateKind, Transition } from './graph.js';
export { checkLivelock, checkProgress, checkSafety, checkStarvation } from './checks.js';
export type { CycleWitness, ProgressProperty, ProgressViolation, SafetyResult } from './checks.js';
export { determinize, minimize } from './transform.js';
export { checkAssertion } from './ltl.js';
export type { Assertion, AssertionOptions, AssertionResult } from './ltl.js';

export interface Diagnostic {
  readonly message: string;
  readonly offset: number;
  readonly length: number;
}

export type CompileResult =
  | {
    readonly ok: true;
    readonly lts: Lts;
    readonly targets: readonly string[];
    /** Non-fatal diagnostics; unsuccessful compilation reports errors in the same field. */
    readonly diagnostics: readonly Diagnostic[];
    readonly progress: readonly ProgressProperty[];
    readonly assertions: Readonly<Record<string, Assertion>>;
  }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

export function compile(source: string, target?: string): CompileResult {
  try {
    const program = parse(source);
    const targets = [...program.definitions.keys()];
    const selected = target ?? [...program.definitions.values()].find(definition => definition.kind === 'composite')?.name.text ?? targets[0];
    if (selected === undefined || !program.definitions.has(selected)) {
      return { ok: false, diagnostics: [{ message: selected ? `Unknown target '${selected}'` : 'No process definitions', offset: 0, length: 0 }] };
    }
    const compiler = new Compiler(program);
    return {
      ok: true, lts: compiler.compile(selected), targets, diagnostics: compiler.warnings,
      progress: compiler.progress(), assertions: compiler.assertions(),
    };
  } catch (error) {
    if (!(error instanceof FspError)) throw error;
    return { ok: false, diagnostics: [{ message: error.message, offset: error.token.offset, length: error.token.text.length }] };
  }
}
