import { Compiler } from './compiler.js';
import type { ProgressProperty } from './checks.js';
import type { Assertion } from './ltl.js';
import type { Diagnostic } from './diagnostics.js';
import { createGraphDocument } from './graph-document.js';
import type { Lts } from './graph-document.js';
import { FspError, parse } from './syntax.js';
import { determinize as determinizeGraph, minimize as minimizeGraph } from './transform.js';

export type { Diagnostic, DiagnosticSeverity, OperationResult, SourceSpan } from './diagnostics.js';
export { exportAUT, exportDOT } from './graph-export.js';
export { TAU } from './graph.js';
export type { State, StateKind } from './graph.js';
export { GRAPH_SCHEMA, GRAPH_VERSION } from './graph-document.js';
export type { GraphProvenance, Lts, Transition } from './graph-document.js';
export { checkLivelock, checkProgress, checkSafety, checkStarvation } from './checks.js';
export type { CycleWitness, ProgressProperty, ProgressViolation, SafetyResult } from './checks.js';
export { checkAssertion } from './ltl.js';
export type { Assertion, AssertionOptions, AssertionResult } from './ltl.js';

export function minimize(graph: Lts): Lts {
  return createGraphDocument(minimizeGraph(graph), { kind: 'minimized', source: graph.id });
}

export function determinize(graph: Lts): Lts {
  return createGraphDocument(determinizeGraph(graph), { kind: 'determinized', source: graph.id });
}

export type CompileResult =
  | {
    readonly ok: true;
    readonly lts: Lts;
    readonly targets: readonly string[];
    readonly warnings: readonly Diagnostic[];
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
      return {
        ok: false,
        diagnostics: [{
          code: selected ? 'unknown-target' : 'no-definitions',
          severity: 'error',
          message: selected ? `Unknown target '${selected}'` : 'No process definitions',
          span: selected ? null : { offset: 0, length: 0 },
        }],
      };
    }
    const compiler = new Compiler(program);
    return {
      ok: true,
      lts: createGraphDocument(compiler.compile(selected), { kind: 'original', target: selected }),
      targets,
      warnings: compiler.warnings,
      progress: compiler.progress(),
      assertions: compiler.assertions(),
    };
  } catch (error) {
    if (!(error instanceof FspError)) throw error;
    return {
      ok: false,
      diagnostics: [{
        code: 'invalid-source',
        severity: 'error',
        message: error.message,
        span: { offset: error.token.offset, length: error.token.text.length },
      }],
    };
  }
}
