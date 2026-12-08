import type { OperationResult } from './diagnostics.js';
import { validateGraphDocument } from './graph-document.js';
import type { Lts } from './graph-document.js';

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
}

/** Aldebaran interchange with deterministic state identifiers and action tuples. */
export function exportAUT(graph: Lts): OperationResult<string> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  const lines = [`des(${graph.initial},${graph.transitions.length},${graph.states.length})`];
  for (const edge of graph.transitions) {
    lines.push(`(${edge.from},${quote(edge.action)},${edge.to})`);
  }
  return { ok: true, value: `${lines.join('\n')}\n` };
}

/** DOT is presentation interchange; semantic graph data remains the Lts value. */
export function exportDOT(graph: Lts): OperationResult<string> {
  const valid = validateGraphDocument(graph);
  if (!valid.ok) return valid;
  const lines = [`digraph ${quote(graph.name)} {`, '  rankdir=LR;', '  node [fontname="monospace"];'];
  lines.push('  __initial [shape=point, label=""];');
  lines.push(`  __initial -> state_${graph.initial};`);
  for (const state of graph.states) {
    const shape = state.kind === 'end' ? 'doublecircle' : state.kind === 'error' ? 'doubleoctagon' : 'circle';
    lines.push(`  state_${state.id} [label=${quote(String(state.id))}, shape=${shape}];`);
  }
  for (const edge of graph.transitions) {
    lines.push(`  state_${edge.from} -> state_${edge.to} [label=${quote(edge.action)}];`);
  }
  lines.push('}');
  return { ok: true, value: `${lines.join('\n')}\n` };
}
