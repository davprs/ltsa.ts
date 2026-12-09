import type { Lts, Transition } from '../../src/graph-document.js';

export const MAX_AUTOMATIC_STATES = 200;
export const MAX_AUTOMATIC_TRANSITIONS = 1000;
export const TRANSITION_PAGE_SIZE = 400;

export type GraphRenderMode = 'dagre' | 'text';
export type StateKind = Lts['states'][number]['kind'];
export type OverlayKind = 'current' | 'trace' | 'witness' | 'participant';
export type TransitionOverlayKind = Exclude<OverlayKind, 'current' | 'participant'>;

/**
 * Overlay values are public graph state/transition ids, not Cytoscape element ids.
 * All fields are optional; omitted and empty overlays are equivalent.
 */
export interface GraphOverlays {
  /** The state(s) at the current replay cursor. Rendered with a C marker and double border. */
  readonly currentStates?: readonly number[];
  /** States visited by the displayed trace. Rendered with a T marker and dashed border. */
  readonly traceStates?: readonly number[];
  /** Transition ids used by the displayed trace. Rendered with a T marker and dashed line. */
  readonly traceTransitions?: readonly number[];
  /** States in the witness prefix, cycle, or terminal set. Rendered with a W marker and dotted border. */
  readonly witnessStates?: readonly number[];
  /** Transition ids in the witness prefix/cycle. Rendered with a W marker and dotted line. */
  readonly witnessTransitions?: readonly number[];
  /** Component states participating in the last synchronized action. Rendered with a P marker. */
  readonly participantStates?: readonly number[];
  /** Optional component names for the textual participant summary. */
  readonly participantNames?: readonly string[];
}

export type StateSelectHandler = (stateId: number) => void;

export interface NormalizedGraphOverlays {
  readonly currentStates: ReadonlySet<number>;
  readonly traceStates: ReadonlySet<number>;
  readonly traceTransitions: ReadonlySet<number>;
  readonly witnessStates: ReadonlySet<number>;
  readonly witnessTransitions: ReadonlySet<number>;
  readonly participantStates: ReadonlySet<number>;
  readonly participantNames: readonly string[];
}

export interface GraphNodeData {
  readonly id: string;
  readonly stateId: number;
  readonly order: number;
  readonly kind: StateKind;
  readonly initial: boolean;
  readonly label: string;
  readonly displayLabel: string;
  readonly description: string;
  readonly overlays: readonly OverlayKind[];
}

export interface GraphEdgeData {
  readonly id: string;
  readonly transitionId: number;
  readonly order: number;
  readonly source: string;
  readonly target: string;
  readonly from: number;
  readonly to: number;
  readonly action: string;
  readonly label: string;
  readonly displayLabel: string;
  readonly description: string;
  readonly selfLoop: boolean;
  readonly tau: boolean;
  readonly parallelIndex: number;
  readonly parallelCount: number;
  readonly loopIndex: number;
  readonly loopDirection: string;
  readonly loopSweep: string;
  readonly overlays: readonly TransitionOverlayKind[];
}

export interface GraphNodeElement {
  readonly group: 'nodes';
  readonly data: GraphNodeData;
  readonly classes: string;
}

export interface GraphEdgeElement {
  readonly group: 'edges';
  readonly data: GraphEdgeData;
  readonly classes: string;
}

export type GraphElement = GraphNodeElement | GraphEdgeElement;

export interface TransitionPage {
  /** Zero-based, clamped page index. */
  readonly page: number;
  readonly pageCount: number;
  readonly pageSize: typeof TRANSITION_PAGE_SIZE;
  readonly total: number;
  /** One-based first row number, or zero for an empty graph. */
  readonly firstRow: number;
  /** One-based last row number, or zero for an empty graph. */
  readonly lastRow: number;
  /** Clones of the source transitions; mutating a row cannot mutate the graph. */
  readonly rows: readonly Transition[];
}

export const OVERLAY_MARKERS: Readonly<Record<OverlayKind, string>> = Object.freeze({
  current: 'C',
  trace: 'T',
  witness: 'W',
  participant: 'P',
});

const EMPTY_OVERLAYS: NormalizedGraphOverlays = Object.freeze({
  currentStates: new Set<number>(),
  traceStates: new Set<number>(),
  traceTransitions: new Set<number>(),
  witnessStates: new Set<number>(),
  witnessTransitions: new Set<number>(),
  participantStates: new Set<number>(),
  participantNames: Object.freeze([]) as readonly string[],
});

function numbers(values: readonly number[] | undefined): ReadonlySet<number> {
  return new Set(values ?? []);
}

/** Copy overlay arrays into sets. Neither this function nor rendering mutates the inputs. */
export function normalizeOverlays(overlays: GraphOverlays = {}): NormalizedGraphOverlays {
  if (!overlays.currentStates && !overlays.traceStates && !overlays.traceTransitions
    && !overlays.witnessStates && !overlays.witnessTransitions && !overlays.participantStates
    && !overlays.participantNames) return EMPTY_OVERLAYS;
  return {
    currentStates: numbers(overlays.currentStates),
    traceStates: numbers(overlays.traceStates),
    traceTransitions: numbers(overlays.traceTransitions),
    witnessStates: numbers(overlays.witnessStates),
    witnessTransitions: numbers(overlays.witnessTransitions),
    participantStates: numbers(overlays.participantStates),
    participantNames: [...new Set(overlays.participantNames ?? [])],
  };
}

export function sameOverlays(left: NormalizedGraphOverlays, right: NormalizedGraphOverlays): boolean {
  const keys = ['currentStates', 'traceStates', 'traceTransitions', 'witnessStates',
    'witnessTransitions', 'participantStates'] as const;
  return keys.every(key => left[key].size === right[key].size && [...left[key]].every(value => right[key].has(value)))
    && left.participantNames.length === right.participantNames.length
    && left.participantNames.every((name, index) => name === right.participantNames[index]);
}

export function getGraphRenderMode(graph: Pick<Lts, 'states' | 'transitions'>): GraphRenderMode {
  return graph.states.length <= MAX_AUTOMATIC_STATES && graph.transitions.length <= MAX_AUTOMATIC_TRANSITIONS
    ? 'dagre' : 'text';
}

export function canUseAutomaticLayout(graph: Pick<Lts, 'states' | 'transitions'>): boolean {
  return getGraphRenderMode(graph) === 'dagre';
}

export function stateElementId(stateId: number): string {
  return `state:${stateId}`;
}

export function transitionElementId(transitionId: number): string {
  return `transition:${transitionId}`;
}

export function stateOverlayKinds(overlays: NormalizedGraphOverlays, stateId: number): OverlayKind[] {
  const result: OverlayKind[] = [];
  if (overlays.currentStates.has(stateId)) result.push('current');
  if (overlays.traceStates.has(stateId)) result.push('trace');
  if (overlays.witnessStates.has(stateId)) result.push('witness');
  if (overlays.participantStates.has(stateId)) result.push('participant');
  return result;
}

export function transitionOverlayKinds(overlays: NormalizedGraphOverlays, transitionId: number): TransitionOverlayKind[] {
  const result: TransitionOverlayKind[] = [];
  if (overlays.traceTransitions.has(transitionId)) result.push('trace');
  if (overlays.witnessTransitions.has(transitionId)) result.push('witness');
  return result;
}

function kindName(kind: StateKind): string {
  if (kind === 'end') return 'successful end state';
  if (kind === 'error') return 'error state';
  return 'normal state';
}

export function describeState(state: Lts['states'][number], initial: boolean,
  overlays: readonly OverlayKind[] = []): string {
  const details = [`State ${state.id}`, kindName(state.kind)];
  if (initial) details.push('initial');
  if (overlays.length) details.push(`overlays: ${overlays.join(', ')}`);
  return details.join(', ');
}

export function describeTransition(edge: Transition, overlays: readonly TransitionOverlayKind[] = []): string {
  const action = edge.action === 'tau' ? 'tau (internal action)' : `action ${edge.action}`;
  const suffix = overlays.length ? `, overlays: ${overlays.join(', ')}` : '';
  return `Transition ${edge.id}: state ${edge.from} to state ${edge.to}, ${action}${suffix}`;
}

function stateDisplayLabel(state: Lts['states'][number], initial: boolean, overlays: readonly OverlayKind[]): string {
  const lines = [`${initial ? '▶ ' : ''}${state.id}`];
  if (state.kind === 'end') lines.push('END');
  if (state.kind === 'error') lines.push('ERROR');
  if (overlays.length) lines.push(overlays.map(kind => OVERLAY_MARKERS[kind]).join(' '));
  return lines.join('\n');
}

function transitionDisplayLabel(edge: Transition, overlays: readonly TransitionOverlayKind[]): string {
  if (!overlays.length) return edge.action;
  return `${edge.action}  ${overlays.map(kind => OVERLAY_MARKERS[kind]).join(' ')}`;
}

/**
 * Translate public graph documents into deterministic Cytoscape-compatible elements.
 * The input graph and all nested state/transition objects are treated as immutable.
 */
export function translateGraph(graph: Lts, input: GraphOverlays = {}): readonly GraphElement[] {
  const overlays = normalizeOverlays(input);
  const states = [...graph.states].sort((left, right) => left.id - right.id);
  const transitions = [...graph.transitions].sort((left, right) => left.id - right.id);
  const stateById = new Map(states.map(state => [state.id, state] as const));
  const pairCounts = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  const loopSeen = new Map<number, number>();
  for (const edge of transitions) {
    const pair = `${edge.from}\u0000${edge.to}`;
    pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1);
  }

  const nodes: GraphNodeElement[] = states.map(state => {
    const marks = stateOverlayKinds(overlays, state.id);
    const initial = state.id === graph.initial;
    const classes = ['graph-node', `kind-${state.kind}`, ...(initial ? ['initial'] : []),
      ...marks.map(kind => `overlay-${kind}`)];
    return {
      group: 'nodes',
      data: {
        id: stateElementId(state.id),
        stateId: state.id,
        order: state.id,
        kind: state.kind,
        initial,
        label: String(state.id),
        displayLabel: stateDisplayLabel(state, initial, marks),
        description: describeState(state, initial, marks),
        overlays: marks,
      },
      classes: classes.join(' '),
    };
  });

  const edges: GraphEdgeElement[] = transitions.map(edge => {
    const pair = `${edge.from}\u0000${edge.to}`;
    const parallelIndex = pairSeen.get(pair) ?? 0;
    pairSeen.set(pair, parallelIndex + 1);
    const parallelCount = pairCounts.get(pair)!;
    const selfLoop = edge.from === edge.to;
    const loopIndex = selfLoop ? loopSeen.get(edge.from) ?? 0 : 0;
    if (selfLoop) loopSeen.set(edge.from, loopIndex + 1);
    const marks = transitionOverlayKinds(overlays, edge.id);
    // Endpoints are resolved here so malformed input fails at the adapter boundary,
    // rather than producing an orphan Cytoscape edge.
    if (!stateById.has(edge.from) || !stateById.has(edge.to)) {
      throw new Error(`Transition ${edge.id} references an unknown state`);
    }
    const classes = ['graph-edge', ...(selfLoop ? ['self-loop'] : []),
      ...(edge.action === 'tau' ? ['tau'] : []), ...(parallelCount > 1 ? ['parallel'] : []),
      ...marks.map(kind => `overlay-${kind}`)];
    return {
      group: 'edges',
      data: {
        id: transitionElementId(edge.id),
        transitionId: edge.id,
        order: edge.id,
        source: stateElementId(edge.from),
        target: stateElementId(edge.to),
        from: edge.from,
        to: edge.to,
        action: edge.action,
        label: edge.action,
        displayLabel: transitionDisplayLabel(edge, marks),
        description: describeTransition(edge, marks),
        selfLoop,
        tau: edge.action === 'tau',
        parallelIndex,
        parallelCount,
        loopIndex,
        loopDirection: `${-45 + loopIndex % 8 * 45}deg`,
        loopSweep: `${loopIndex % 2 === 0 ? -75 : 75}deg`,
        overlays: marks,
      },
      classes: classes.join(' '),
    };
  });
  return [...nodes, ...edges];
}

/** Return at most one page of cloned transition rows, clamping out-of-range page indexes. */
export function getTransitionPage(graph: Pick<Lts, 'transitions'>, requestedPage = 0): TransitionPage {
  const total = graph.transitions.length;
  const pageCount = Math.max(1, Math.ceil(total / TRANSITION_PAGE_SIZE));
  const numericPage = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 0;
  const page = Math.min(pageCount - 1, Math.max(0, numericPage));
  const offset = page * TRANSITION_PAGE_SIZE;
  const rows = graph.transitions.slice(offset, offset + TRANSITION_PAGE_SIZE).map(edge => ({ ...edge }));
  return {
    page,
    pageCount,
    pageSize: TRANSITION_PAGE_SIZE,
    total,
    firstRow: rows.length ? offset + 1 : 0,
    lastRow: rows.length ? offset + rows.length : 0,
    rows,
  };
}

function compactIds(values: ReadonlySet<number>): string {
  const ids = [...values].sort((left, right) => left - right);
  const visible = ids.slice(0, 12).join(', ');
  return ids.length > 12 ? `${visible}, … (+${ids.length - 12} more)` : visible;
}

function compactNames(values: readonly string[]): string {
  const visible = values.slice(0, 12).map(name => name.length > 60 ? `${name.slice(0, 57)}…` : name).join(', ');
  return values.length > 12 ? `${visible}, … (+${values.length - 12} more)` : visible;
}

/** A bounded textual live-region summary for replay and verification overlays. */
export function summarizeOverlays(input: GraphOverlays = {}): string {
  const overlays = normalizeOverlays(input);
  const sections: string[] = [];
  if (overlays.currentStates.size) sections.push(`Current states: ${compactIds(overlays.currentStates)}`);
  if (overlays.traceStates.size) sections.push(`Trace states: ${compactIds(overlays.traceStates)}`);
  if (overlays.traceTransitions.size) sections.push(`Trace transitions: ${compactIds(overlays.traceTransitions)}`);
  if (overlays.witnessStates.size) sections.push(`Witness states: ${compactIds(overlays.witnessStates)}`);
  if (overlays.witnessTransitions.size) sections.push(`Witness transitions: ${compactIds(overlays.witnessTransitions)}`);
  if (overlays.participantStates.size) sections.push(`Participant states: ${compactIds(overlays.participantStates)}`);
  if (overlays.participantNames.length) sections.push(`Participating components: ${compactNames(overlays.participantNames)}`);
  return sections.length ? sections.join('. ') : 'No replay, trace, witness, or participant overlays.';
}
