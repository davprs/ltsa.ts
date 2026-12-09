import cytoscape from 'cytoscape';
import cytoscapeDagre from 'cytoscape-dagre';
import type { Lts } from '../../src/graph-document.js';
import {
  canUseAutomaticLayout,
  getGraphRenderMode,
  normalizeOverlays,
  sameOverlays,
  translateGraph,
} from './adapter.js';
import type {
  GraphOverlays,
  GraphRenderMode,
  NormalizedGraphOverlays,
  StateSelectHandler,
} from './adapter.js';

let dagreRegistered = false;

function registerDagre(): void {
  if (dagreRegistered) return;
  cytoscape.use(cytoscapeDagre);
  dagreRegistered = true;
}

export interface GraphRendererOptions {
  /** A dedicated, empty element with a nonzero height. The renderer owns its children. */
  readonly container: HTMLElement;
  readonly graph: Lts;
  readonly overlays?: GraphOverlays;
  readonly onStateSelect?: StateSelectHandler;
}

export interface GraphViewport {
  readonly zoom: number;
  readonly pan: { readonly x: number; readonly y: number };
}

interface GraphTheme {
  readonly ink: string;
  readonly muted: string;
  readonly surface: string;
  readonly teal: string;
  readonly amber: string;
  readonly amberSoft: string;
  readonly red: string;
  readonly redSoft: string;
  readonly line: string;
  readonly lineStrong: string;
}

const FALLBACK_THEME: GraphTheme = {
  ink: '#1e1b17',
  muted: '#485351',
  surface: '#ffffff',
  teal: '#005c55',
  amber: '#854800',
  amberSoft: '#fef3c7',
  red: '#a91414',
  redSoft: '#ffdad6',
  line: '#bdc9c6',
  lineStrong: '#6e7977',
};

function graphStyles(theme: GraphTheme): cytoscape.StylesheetJsonBlock[] {
  return [
    {
      selector: 'node',
      style: {
        width: 84,
        height: 58,
        shape: 'ellipse',
        'background-color': theme.surface,
        'border-color': theme.lineStrong,
        'border-style': 'solid',
        'border-width': 2,
        color: theme.ink,
        label: 'data(displayLabel)',
        'font-family': 'Space Mono, SFMono-Regular, Consolas, monospace',
        'font-size': 10,
        'font-weight': 600,
        'line-height': 1.2,
        'text-halign': 'center',
        'text-valign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': '78px',
        'overlay-opacity': 0,
        'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.initial',
      style: { 'border-color': theme.teal, 'border-width': 3 },
    },
    {
      selector: 'node.kind-end',
      style: { shape: 'round-rectangle', 'border-color': theme.teal, 'border-width': 3 },
    },
    {
      selector: 'node.kind-error',
      style: {
        shape: 'diamond',
        'background-color': theme.redSoft,
        'border-color': theme.red,
        'border-width': 3,
      },
    },
    {
      selector: 'node.overlay-current',
      style: {
        'background-color': theme.amberSoft,
        'border-color': theme.amber,
        'border-style': 'double',
        'border-width': 6,
      },
    },
    {
      selector: 'node.overlay-trace',
      style: { 'border-color': theme.teal, 'border-style': 'dashed', 'border-width': 4 },
    },
    {
      selector: 'node.overlay-witness',
      style: {
        'background-color': theme.redSoft,
        'border-color': theme.red,
        'border-style': 'dotted',
        'border-width': 4,
      },
    },
    {
      selector: 'node.overlay-participant',
      style: {
        'underlay-color': theme.amber,
        'underlay-opacity': 0.28,
        'underlay-padding': 6,
        'underlay-shape': 'ellipse',
      },
    },
    {
      selector: 'node:selected',
      style: { 'border-color': theme.ink, 'border-width': 5 },
    },
    {
      selector: 'edge',
      style: {
        width: 2,
        'line-color': theme.lineStrong,
        'line-style': 'solid',
        'curve-style': 'bezier',
        // Cytoscape separates parallel bezier edges deterministically by this step.
        'control-point-step-size': 42,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': theme.lineStrong,
        'arrow-scale': 1.15,
        label: 'data(displayLabel)',
        color: theme.ink,
        'font-family': 'Space Mono, SFMono-Regular, Consolas, monospace',
        'font-size': 10,
        'font-weight': 400,
        'text-background-color': theme.surface,
        'text-background-opacity': 1,
        'text-background-padding': '3px',
        'text-rotation': 'autorotate',
        'loop-direction': (edge: cytoscape.EdgeSingular) => edge.data('loopDirection') as string,
        'loop-sweep': (edge: cytoscape.EdgeSingular) => edge.data('loopSweep') as string,
      },
    },
    {
      selector: 'edge.self-loop',
      style: { 'control-point-step-size': 52 },
    },
    {
      selector: 'edge.tau',
      style: { 'line-color': theme.muted, 'target-arrow-color': theme.muted, 'line-style': 'dashed' },
    },
    {
      selector: 'edge.overlay-trace',
      style: {
        width: 3.5,
        'line-color': theme.teal,
        'target-arrow-color': theme.teal,
        'line-style': 'dashed',
        'line-dash-pattern': [8, 4],
      },
    },
    {
      selector: 'edge.overlay-witness',
      style: {
        width: 4,
        'line-color': theme.red,
        'target-arrow-color': theme.red,
        'source-arrow-shape': 'circle',
        'source-arrow-color': theme.red,
        'line-style': 'dotted',
        'line-dash-pattern': [2, 3],
      },
    },
  ];
}

function copyGraph(graph: Lts): Lts {
  return {
    ...graph,
    provenance: { ...graph.provenance },
    alphabet: [...graph.alphabet],
    states: graph.states.map(state => ({ ...state })),
    transitions: graph.transitions.map(edge => ({ ...edge })),
  };
}

/**
 * Owns one Cytoscape instance and its observers. Overlay updates only change data,
 * classes, and style: they never invoke Dagre or recreate the graph/viewport.
 */
export class GraphRenderer {
  private readonly container: HTMLElement;
  private graph?: Lts;
  private overlays: NormalizedGraphOverlays = normalizeOverlays();
  private onStateSelect?: StateSelectHandler;
  private cy?: cytoscape.Core;
  private resizeObserver?: ResizeObserver;
  private themeObserver?: MutationObserver;
  private mode: GraphRenderMode = 'text';
  private revision = 0;
  private destroyed = false;

  constructor(options: GraphRendererOptions) {
    this.container = options.container;
    this.onStateSelect = options.onStateSelect;
    this.overlays = normalizeOverlays(options.overlays);
    this.setGraph(options.graph);
  }

  get renderMode(): GraphRenderMode {
    return this.mode;
  }

  /** Monotonically increasing count of actual Dagre runs for this adapter. */
  get layoutRevision(): number {
    return this.revision;
  }

  get disposed(): boolean {
    return this.destroyed;
  }

  update(options: Omit<GraphRendererOptions, 'container'>): void {
    this.assertActive();
    this.onStateSelect = options.onStateSelect;
    if (this.graph?.id !== options.graph.id) this.setGraph(options.graph);
    this.setOverlays(options.overlays);
  }

  setGraph(graph: Lts): void {
    this.assertActive();
    if (this.graph?.id === graph.id) {
      // Graph ids are content identities. A fresh object for the same graph during
      // replay must not reset positions or zoom.
      this.graph = copyGraph(graph);
      return;
    }
    this.graph = copyGraph(graph);
    this.mode = getGraphRenderMode(graph);
    this.container.dataset.renderMode = this.mode;
    this.destroyVisual();
    if (!canUseAutomaticLayout(graph)) return;
    this.createVisual();
  }

  setOverlays(input: GraphOverlays = {}): void {
    this.assertActive();
    const overlays = normalizeOverlays(input);
    if (sameOverlays(this.overlays, overlays)) return;
    this.overlays = overlays;
    if (!this.cy || !this.graph) return;
    const elements = translateGraph(this.graph, input);
    // Deliberately update existing elements in place. In particular, do not call
    // cy.json({ elements }), layout(), or fit() on this replay-only path.
    for (const definition of elements) {
      const element = this.cy.getElementById(definition.data.id);
      if (!element.length) continue;
      element.data(definition.data);
      element.classes(definition.classes);
    }
  }

  setStateSelectHandler(handler?: StateSelectHandler): void {
    this.assertActive();
    this.onStateSelect = handler;
  }

  zoomIn(): void {
    this.zoomBy(1.25);
  }

  zoomOut(): void {
    this.zoomBy(0.8);
  }

  panBy(x: number, y: number): void {
    this.assertActive();
    if (!this.cy) return;
    const pan = this.cy.pan();
    this.cy.pan({ x: pan.x + x, y: pan.y + y });
  }

  fit(): void {
    this.assertActive();
    this.cy?.fit(undefined, 28);
  }

  resetViewport(): void {
    this.assertActive();
    if (!this.cy) return;
    this.cy.reset();
    this.cy.fit(undefined, 28);
  }

  getViewport(): GraphViewport | undefined {
    if (!this.cy) return undefined;
    const pan = this.cy.pan();
    return { zoom: this.cy.zoom(), pan: { x: pan.x, y: pan.y } };
  }

  /** Re-read global CSS tokens after a theme change without running layout. */
  refreshTheme(): void {
    if (this.destroyed || !this.cy) return;
    const computed = getComputedStyle(this.container);
    const token = (name: string, fallback: string): string => computed.getPropertyValue(name).trim() || fallback;
    const theme: GraphTheme = {
      ink: token('--ink', FALLBACK_THEME.ink),
      muted: token('--muted', FALLBACK_THEME.muted),
      surface: token('--surface', FALLBACK_THEME.surface),
      teal: token('--teal', FALLBACK_THEME.teal),
      amber: token('--amber', FALLBACK_THEME.amber),
      amberSoft: token('--amber-soft', FALLBACK_THEME.amberSoft),
      red: token('--red', FALLBACK_THEME.red),
      redSoft: token('--red-soft', FALLBACK_THEME.redSoft),
      line: token('--line', FALLBACK_THEME.line),
      lineStrong: token('--line-strong', FALLBACK_THEME.lineStrong),
    };
    this.cy.style().fromJson(graphStyles(theme)).update();
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.destroyVisual();
    this.graph = undefined;
    this.onStateSelect = undefined;
    delete this.container.dataset.renderMode;
    delete this.container.dataset.layoutRevision;
  }

  private createVisual(): void {
    if (!this.graph || this.destroyed) return;
    registerDagre();
    const elements = translateGraph(this.graph, this.toGraphOverlays());
    this.cy = cytoscape({
      container: this.container,
      elements: elements as unknown as cytoscape.ElementDefinition[],
      style: graphStyles(FALLBACK_THEME),
      minZoom: 0.1,
      maxZoom: 4,
      wheelSensitivity: 0.2,
      userPanningEnabled: true,
      userZoomingEnabled: true,
      boxSelectionEnabled: false,
      autounselectify: false,
    });
    this.cy.on('tap', 'node', event => {
      const stateId = event.target.data('stateId') as number;
      this.onStateSelect?.(stateId);
    });
    this.refreshTheme();
    this.revision += 1;
    this.container.dataset.layoutRevision = String(this.revision);
    const layout: cytoscapeDagre.DagreLayoutOptions = {
      name: 'dagre',
      rankDir: 'LR',
      ranker: 'network-simplex',
      nodeSep: 42,
      edgeSep: 18,
      rankSep: 76,
      nodeDimensionsIncludeLabels: false,
      fit: true,
      padding: 28,
      animate: false,
      sort: (left: cytoscape.SingularElementArgument, right: cytoscape.SingularElementArgument) =>
        Number(left.data('order')) - Number(right.data('order')),
    };
    // Extension layout names cannot be added to Cytoscape's closed LayoutOptions
    // union without global augmentation, so keep the Dagre type local to this call.
    this.cy.layout(layout as unknown as cytoscape.LayoutOptions).run();
    this.observeSize();
    this.observeTheme();
  }

  private destroyVisual(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.themeObserver?.disconnect();
    this.themeObserver = undefined;
    this.cy?.destroy();
    this.cy = undefined;
    this.container.replaceChildren();
  }

  private observeSize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    let previousWidth = this.container.clientWidth;
    let previousHeight = this.container.clientHeight;
    this.resizeObserver = new ResizeObserver(entries => {
      if (!this.cy || this.destroyed) return;
      const rect = entries[0]?.contentRect;
      const width = rect?.width ?? this.container.clientWidth;
      const height = rect?.height ?? this.container.clientHeight;
      if (width === previousWidth && height === previousHeight) return;
      this.cy.resize();
      // Recover from an initially hidden/zero-sized host without disturbing a
      // user's pan/zoom after ordinary resizes.
      if ((previousWidth === 0 && width > 0) || (previousHeight === 0 && height > 0)) {
        this.cy.fit(undefined, 28);
      }
      previousWidth = width;
      previousHeight = height;
    });
    this.resizeObserver.observe(this.container);
  }

  private observeTheme(): void {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    this.themeObserver = new MutationObserver(() => this.refreshTheme());
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  }

  private zoomBy(factor: number): void {
    this.assertActive();
    if (!this.cy) return;
    const level = Math.max(this.cy.minZoom(), Math.min(this.cy.maxZoom(), this.cy.zoom() * factor));
    this.cy.zoom({
      level,
      renderedPosition: { x: this.container.clientWidth / 2, y: this.container.clientHeight / 2 },
    });
  }

  private toGraphOverlays(): GraphOverlays {
    return {
      currentStates: [...this.overlays.currentStates],
      traceStates: [...this.overlays.traceStates],
      traceTransitions: [...this.overlays.traceTransitions],
      witnessStates: [...this.overlays.witnessStates],
      witnessTransitions: [...this.overlays.witnessTransitions],
      participantStates: [...this.overlays.participantStates],
      participantNames: [...this.overlays.participantNames],
    };
  }

  private assertActive(): void {
    if (this.destroyed) throw new Error('GraphRenderer has been disposed');
  }
}
