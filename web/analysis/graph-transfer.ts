import type { GraphProvenance, Lts } from '../../src/index.js';
import {
  ANALYSIS_GRAPH_TRANSFER,
  ANALYSIS_GRAPH_TRANSFER_VERSION,
  isRecord,
} from './protocol.js';
import type {
  AnalysisResponse,
  AnalysisSuccessResponse,
  AnalysisWireResponse,
  GraphTransfer,
  ModelAnalysisResult,
} from './protocol.js';

const STATE_KINDS = ['normal', 'end', 'error'] as const;
const DECODE_BATCH_ROWS = 2_048;
const DECODE_TIME_BUDGET_MS = 4;

type GraphState = Lts['states'][number];
type GraphTransition = Lts['transitions'][number];

export class GraphTransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphTransferError';
  }
}

function invalid(message: string): never {
  throw new GraphTransferError(`Invalid graph transfer: ${message}`);
}

function bufferOf(view: ArrayBufferView): ArrayBuffer {
  return view.buffer as ArrayBuffer;
}

function encodeGraph(graph: Lts, transfer: ArrayBuffer[]): GraphTransfer {
  const actionLabels: string[] = [];
  const actionIndexes = new Map<string, number>();
  const actionIndex = (action: string): number => {
    if (!action) throw new GraphTransferError('Cannot encode an empty graph action');
    let index = actionIndexes.get(action);
    if (index === undefined) {
      index = actionIndexes.size;
      if (index > 0xffffffff) throw new GraphTransferError('Graph action dictionary exceeds the column format');
      actionIndexes.set(action, index);
      actionLabels.push(action);
    }
    return index;
  };
  for (const action of graph.alphabet) actionIndex(action);

  // Every column is freshly allocated. Transferring one can never detach engine-owned graph storage.
  const states = new Float64Array(graph.states.length);
  const stateKinds = new Uint8Array(graph.states.length);
  const transitions = new Float64Array(graph.transitions.length);
  const from = new Float64Array(graph.transitions.length);
  const actions = new Uint32Array(graph.transitions.length);
  const to = new Float64Array(graph.transitions.length);
  for (let index = 0; index < graph.states.length; index++) {
    const state = graph.states[index];
    const kind = STATE_KINDS.indexOf(state.kind);
    if (kind === -1) throw new GraphTransferError(`Cannot encode state kind '${String(state.kind)}'`);
    states[index] = state.id;
    stateKinds[index] = kind;
  }
  for (let index = 0; index < graph.transitions.length; index++) {
    const edge = graph.transitions[index];
    transitions[index] = edge.id;
    from[index] = edge.from;
    actions[index] = actionIndex(edge.action);
    to[index] = edge.to;
  }
  const columns = [states, stateKinds, transitions, from, actions, to];
  for (const column of columns) transfer.push(bufferOf(column));
  return {
    transfer: ANALYSIS_GRAPH_TRANSFER,
    transferVersion: ANALYSIS_GRAPH_TRANSFER_VERSION,
    schema: graph.schema,
    version: graph.version,
    id: graph.id,
    name: graph.name,
    provenance: { ...graph.provenance },
    initial: graph.initial,
    alphabet: [...graph.alphabet],
    actionLabels,
    states,
    stateKinds,
    transitions,
    from,
    actions,
    to,
  };
}

function encodeModelResult(result: ModelAnalysisResult, transfer: ArrayBuffer[]) {
  return {
    ...result,
    model: {
      ...result.model,
      components: result.model.components.map(graph => encodeGraph(graph, transfer)),
    },
    original: result.original ? encodeGraph(result.original, transfer) : null,
  };
}

export interface EncodedAnalysisResponse {
  readonly message: AnalysisWireResponse;
  readonly transfer: ArrayBuffer[];
}

/** Encode only at postMessage time; AnalysisRuntime's semantic responses and registries stay unchanged. */
export function encodeAnalysisResponse(response: AnalysisResponse): EncodedAnalysisResponse {
  if (!response.ok) return { message: response, transfer: [] };
  const transfer: ArrayBuffer[] = [];
  switch (response.operation) {
    case 'compile':
    case 'model.get':
      return {
        message: { ...response, result: encodeModelResult(response.result, transfer) },
        transfer,
      };
    case 'graph.original':
    case 'graph.document':
    case 'graph.minimize':
    case 'graph.determinize':
      return {
        message: { ...response, result: { graph: encodeGraph(response.result.graph, transfer) } },
        transfer,
      };
    default:
      return { message: response as AnalysisWireResponse, transfer };
  }
}

export interface GraphTransferSlot {
  readonly transfer: GraphTransfer;
  readonly assign: (graph: Lts) => void;
}

export interface PreparedAnalysisResponse {
  readonly response: AnalysisSuccessResponse;
  readonly graphs: readonly GraphTransferSlot[];
}

function hasTransferMarker(value: unknown): value is GraphTransfer {
  return isRecord(value) && value.transfer === ANALYSIS_GRAPH_TRANSFER;
}

/**
 * Replace transferred graphs with JSON null placeholders in a private response shell. The remaining
 * response can use ordinary JSON validation without recursively visiting any graph rows or columns.
 */
export function prepareAnalysisResponse(response: AnalysisSuccessResponse): PreparedAnalysisResponse {
  const graphs: GraphTransferSlot[] = [];
  let result: unknown = response.result;
  if (response.operation === 'compile' || response.operation === 'model.get') {
    if (isRecord(result)) {
      const resultCopy: Record<string, unknown> = { ...result };
      if (isRecord(resultCopy.model)) {
        const model: Record<string, unknown> = { ...resultCopy.model };
        if (Array.isArray(model.components)) {
          const components: unknown[] = [...model.components];
          for (let index = 0; index < components.length; index++) {
            const candidate = components[index];
            if (!hasTransferMarker(candidate)) continue;
            components[index] = null;
            graphs.push({ transfer: candidate, assign: graph => { components[index] = graph; } });
          }
          model.components = components;
        }
        resultCopy.model = model;
      }
      if (hasTransferMarker(resultCopy.original)) {
        const candidate = resultCopy.original;
        resultCopy.original = null;
        graphs.push({ transfer: candidate, assign: graph => { resultCopy.original = graph; } });
      }
      result = resultCopy;
    }
  } else if (response.operation === 'graph.original' || response.operation === 'graph.document'
    || response.operation === 'graph.minimize' || response.operation === 'graph.determinize') {
    if (isRecord(result) && hasTransferMarker(result.graph)) {
      const resultCopy: Record<string, unknown> = { ...result, graph: null };
      const candidate = result.graph;
      graphs.push({ transfer: candidate, assign: graph => { resultCopy.graph = graph; } });
      result = resultCopy;
    }
  }
  return {
    response: { ...response, result } as AnalysisSuccessResponse,
    graphs,
  };
}

function provenance(value: unknown): GraphProvenance {
  if (!isRecord(value)) return invalid('provenance must be an object');
  if (value.kind === 'original' && typeof value.target === 'string') {
    return { kind: 'original', target: value.target };
  }
  if ((value.kind === 'minimized' || value.kind === 'determinized') && typeof value.source === 'string') {
    return { kind: value.kind, source: value.source };
  }
  return invalid('provenance is malformed');
}

function checkView(view: ArrayBufferView, name: string): void {
  const expected = view.byteLength;
  if (view.buffer.byteLength < view.byteOffset + expected) invalid(`${name} has a detached or truncated buffer`);
}

function integer(value: number, description: string): number {
  if (!Number.isInteger(value) || value < 0) invalid(`${description} must be a nonnegative integer`);
  return value;
}

class DecodeBudget {
  private rows = 0;
  private started = Date.now();

  constructor(private readonly yieldBatch: () => Promise<void>) {}

  row(): Promise<void> | null {
    this.rows++;
    if (this.rows < DECODE_BATCH_ROWS
      && (this.rows % 128 !== 0 || Date.now() - this.started < DECODE_TIME_BUDGET_MS)) return null;
    const pending = this.yieldBatch();
    this.rows = 0;
    // Timer sleep is cooperative waiting, not decode work. Restart the budget only on resumption.
    return pending.finally(() => { this.started = Date.now(); });
  }
}

/** Decode and validate in private bounded batches; no partial Lts is exposed to the caller. */
export async function decodeGraphTransfer(
  transfer: GraphTransfer,
  yieldBatch: () => Promise<void>,
): Promise<Lts> {
  if (!isRecord(transfer) || transfer.transfer !== ANALYSIS_GRAPH_TRANSFER
    || transfer.transferVersion !== ANALYSIS_GRAPH_TRANSFER_VERSION) {
    return invalid('unsupported format or version');
  }
  if (transfer.schema !== 'ltsa.lts' || transfer.version !== 1) invalid('unsupported graph schema or version');
  if (typeof transfer.id !== 'string' || !transfer.id || typeof transfer.name !== 'string') {
    invalid('graph identity and name are malformed');
  }
  const graphProvenance = provenance(transfer.provenance);
  integer(transfer.initial, 'initial state');
  if (!Array.isArray(transfer.alphabet) || !Array.isArray(transfer.actionLabels)) {
    invalid('alphabet and actionLabels must be arrays');
  }
  if (!(transfer.states instanceof Float64Array) || !(transfer.stateKinds instanceof Uint8Array)
    || !(transfer.transitions instanceof Float64Array) || !(transfer.from instanceof Float64Array)
    || !(transfer.actions instanceof Uint32Array) || !(transfer.to instanceof Float64Array)) {
    invalid('graph columns have incorrect typed-array representations');
  }
  const stateIds = transfer.states;
  const stateKinds = transfer.stateKinds;
  const transitionIds = transfer.transitions;
  const from = transfer.from;
  const actions = transfer.actions;
  const to = transfer.to;
  const columns: readonly [ArrayBufferView, string][] = [
    [stateIds, 'states'], [stateKinds, 'stateKinds'], [transitionIds, 'transitions'],
    [from, 'from'], [actions, 'actions'], [to, 'to'],
  ];
  for (const [view, name] of columns) checkView(view, name);
  if (stateIds.length === 0 || stateIds.length !== stateKinds.length) invalid('state column lengths differ or are empty');
  if (transitionIds.length !== from.length || transitionIds.length !== actions.length
    || transitionIds.length !== to.length) invalid('transition column lengths differ');

  const budget = new DecodeBudget(yieldBatch);
  const dictionary = new Set<string>();
  for (let index = 0; index < transfer.actionLabels.length; index++) {
    const action = transfer.actionLabels[index];
    if (typeof action !== 'string' || !action) invalid(`actionLabels[${index}] must be a nonempty string`);
    if (dictionary.has(action)) invalid(`duplicate actionLabels entry '${action}'`);
    dictionary.add(action);
    const pending = budget.row();
    if (pending) await pending;
  }
  const alphabet: string[] = new Array(transfer.alphabet.length);
  const visible = new Set<string>();
  for (let index = 0; index < transfer.alphabet.length; index++) {
    const action = transfer.alphabet[index];
    if (typeof action !== 'string' || !action) invalid(`alphabet[${index}] must be a nonempty string`);
    if (visible.has(action)) invalid(`duplicate alphabet entry '${action}'`);
    if (!dictionary.has(action)) invalid(`alphabet entry '${action}' is absent from actionLabels`);
    visible.add(action);
    alphabet[index] = action;
    const pending = budget.row();
    if (pending) await pending;
  }

  const states: GraphState[] = new Array(stateIds.length);
  const knownStates = new Set<number>();
  for (let index = 0; index < stateIds.length; index++) {
    const id = integer(stateIds[index], `states[${index}]`);
    const kind = STATE_KINDS[stateKinds[index]];
    if (kind === undefined) invalid(`stateKinds[${index}] has an unknown kind code`);
    if (knownStates.has(id)) invalid(`duplicate state id '${id}'`);
    knownStates.add(id);
    states[index] = { id, kind };
    const pending = budget.row();
    if (pending) await pending;
  }
  if (!knownStates.has(transfer.initial)) invalid(`initial state '${transfer.initial}' does not exist`);

  const transitions: GraphTransition[] = new Array(transitionIds.length);
  const knownTransitions = new Set<number>();
  for (let index = 0; index < transitionIds.length; index++) {
    const id = integer(transitionIds[index], `transitions[${index}]`);
    const source = integer(from[index], `from[${index}]`);
    const target = integer(to[index], `to[${index}]`);
    if (knownTransitions.has(id)) invalid(`duplicate transition id '${id}'`);
    if (!knownStates.has(source) || !knownStates.has(target)) invalid(`transition '${id}' references an unknown state`);
    const action = transfer.actionLabels[actions[index]];
    if (action === undefined) invalid(`actions[${index}] references an unknown action`);
    knownTransitions.add(id);
    transitions[index] = { id, from: source, action, to: target };
    const pending = budget.row();
    if (pending) await pending;
  }

  return {
    schema: 'ltsa.lts',
    version: 1,
    id: transfer.id,
    name: transfer.name,
    provenance: graphProvenance,
    initial: transfer.initial,
    alphabet,
    states,
    transitions,
  };
}
