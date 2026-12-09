<script lang="ts">
  import { onMount } from 'svelte';
  import type { Lts } from '../../src/graph-document.js';
  import {
    canUseAutomaticLayout,
    MAX_AUTOMATIC_STATES,
    MAX_AUTOMATIC_TRANSITIONS,
    normalizeOverlays,
    summarizeOverlays,
  } from './adapter.js';
  import type { GraphOverlays, StateSelectHandler } from './adapter.js';
  import { GraphRenderer } from './GraphRenderer.js';
  import StateButton from './StateButton.svelte';
  import TextGraph from './TextGraph.svelte';

  /** A validated ltsa.lts/v1 document. Treat it as immutable and replace it for a new graph. */
  export let graph: Lts;
  /** Replay/trace/witness/participant state and transition ids. Updates do not run layout. */
  export let overlays: GraphOverlays = {};
  /** Called for both canvas node taps and equivalent textual state buttons. */
  export let onStateSelect: StateSelectHandler | undefined = undefined;

  let canvas: HTMLDivElement;
  let root: HTMLElement;
  let renderer: GraphRenderer | undefined;
  let mounted = false;
  let layoutRevision = 0;
  let fullscreen = false;
  let fullscreenError = '';
  let fullscreenFrame: number | undefined;

  $: automatic = canUseAutomaticLayout(graph);
  $: normalized = normalizeOverlays(overlays);
  $: initialState = graph.states.find(state => state.id === graph.initial)!;
  $: if (mounted) synchronize(graph, overlays, onStateSelect, automatic);

  onMount(() => {
    mounted = true;
    synchronize(graph, overlays, onStateSelect, automatic);
    return () => {
      mounted = false;
      if (fullscreenFrame !== undefined) cancelAnimationFrame(fullscreenFrame);
      renderer?.dispose();
      renderer = undefined;
    };
  });

  function synchronize(
    nextGraph: Lts,
    nextOverlays: GraphOverlays,
    select: StateSelectHandler | undefined,
    useGraph: boolean,
  ): void {
    if (!useGraph) {
      if (renderer) {
        renderer.dispose();
        renderer = undefined;
        layoutRevision = 0;
      }
      return;
    }
    if (!renderer) {
      renderer = new GraphRenderer({
        container: canvas,
        graph: nextGraph,
        overlays: nextOverlays,
        onStateSelect: select,
      });
    } else {
      renderer.update({ graph: nextGraph, overlays: nextOverlays, onStateSelect: select });
    }
    layoutRevision = renderer.layoutRevision;
  }

  async function toggleFullscreen(): Promise<void> {
    fullscreenError = '';
    try {
      const wasFullscreen = document.fullscreenElement === root;
      if (document.fullscreenElement) await document.exitFullscreen();
      if (!wasFullscreen) await root.requestFullscreen();
    } catch (error) {
      fullscreenError = `Full screen is unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  function fullscreenChanged(): void {
    fullscreen = document.fullscreenElement === root;
    if (fullscreenFrame !== undefined) cancelAnimationFrame(fullscreenFrame);
    // Fullscreen changes the viewport, not graph content: fit after resizing
    // without invoking Dagre or replacing the Cytoscape instance.
    fullscreenFrame = requestAnimationFrame(() => {
      fullscreenFrame = undefined;
      if (mounted) renderer?.fit();
    });
  }

  function handleCanvasKeydown(event: KeyboardEvent): void {
    if (!renderer) return;
    const distance = event.shiftKey ? 100 : 40;
    if (event.key === 'ArrowLeft') renderer.panBy(distance, 0);
    else if (event.key === 'ArrowRight') renderer.panBy(-distance, 0);
    else if (event.key === 'ArrowUp') renderer.panBy(0, distance);
    else if (event.key === 'ArrowDown') renderer.panBy(0, -distance);
    else if (event.key === '+' || event.key === '=') renderer.zoomIn();
    else if (event.key === '-' || event.key === '_') renderer.zoomOut();
    else if (event.key === '0') renderer.fit();
    else return;
    event.preventDefault();
  }
</script>

<section
  bind:this={root}
  class="graph-renderer"
  aria-label={`${graph.name || 'LTS'} labelled transition system`}
  on:fullscreenchange={fullscreenChanged}
  data-graph-id={graph.id}
  data-render-mode={automatic ? 'dagre' : 'text'}
  data-layout-revision={layoutRevision}
>
  <header class="graph-header">
    <div>
      <p class="graph-eyebrow">Labelled transition system</p>
      <h2>{graph.name || 'Untitled LTS'}</h2>
      <p class="graph-meta">{graph.states.length} states · {graph.transitions.length} transitions</p>
    </div>
    <div class="viewport-controls" aria-label="Graph viewport controls">
      {#if automatic}
        <button type="button" on:click={() => renderer?.zoomIn()} aria-label="+ Zoom in">+ Zoom in</button>
        <button type="button" on:click={() => renderer?.zoomOut()} aria-label="− Zoom out">− Zoom out</button>
        <button type="button" on:click={() => renderer?.fit()}>Fit</button>
        <button type="button" on:click={() => renderer?.resetViewport()}>Reset view</button>
      {/if}
      <button type="button" aria-pressed={fullscreen} on:click={toggleFullscreen}>{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
    </div>
  </header>
  {#if fullscreenError}<p class="fullscreen-error" role="status">{fullscreenError}</p>{/if}

  <div class="graph-status">
    <span class="initial-state">Initial <StateButton state={initialState} initial overlays={normalized} onSelect={onStateSelect} /></span>
    <span class="mode-label">{automatic ? 'Automatic Dagre layout' : 'Paginated text layout'}</span>
  </div>

  <p class="overlay-summary" aria-live="polite">{summarizeOverlays(overlays)}</p>

  <ul class="graph-legend" aria-label="Graph notation legend">
    <li><span class="legend-symbol">▶</span> Initial</li>
    <li><span class="legend-symbol shape-end">END</span> Successful end</li>
    <li><span class="legend-symbol shape-error">ERROR</span> Error state</li>
    <li><span class="legend-symbol overlay-current">C</span> Current (double)</li>
    <li><span class="legend-symbol overlay-trace">T</span> Trace (dashed)</li>
    <li><span class="legend-symbol overlay-witness">W</span> Witness (dotted)</li>
    <li><span class="legend-symbol overlay-participant">P</span> Participant</li>
    <li><code>tau</code> Internal action</li>
  </ul>

  {#if automatic}
    <div class="canvas-frame">
      <!-- This ARIA application intentionally owns keyboard pan/zoom; equivalent buttons follow. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions -->
      <div
        bind:this={canvas}
        class="graph-canvas"
        role="application"
        aria-roledescription="interactive transition graph"
        aria-label={`${graph.name || 'LTS'} canvas. Drag to pan, scroll to zoom, or use viewport buttons. Arrow keys pan; plus and minus zoom; zero fits. Equivalent state actions follow.`}
        tabindex="0"
        on:keydown={handleCanvasKeydown}
      ></div>
      <p class="canvas-help">Drag to pan · Scroll to zoom · Select a state below or tap its node · Arrow keys pan · +/− zoom · 0 fits</p>
    </div>
    <details class="text-equivalent">
      <summary>Text graph and state actions ({graph.transitions.length} transitions)</summary>
      <div class="equivalent-body">
        <TextGraph {graph} {overlays} {onStateSelect} listStates />
      </div>
    </details>
  {:else}
    <div class="fallback-note" role="status">
      <strong>Text-only graph.</strong>
      Automatic Dagre layout is limited to {MAX_AUTOMATIC_STATES} states and {MAX_AUTOMATIC_TRANSITIONS} transitions.
      This graph remains fully inspectable below without creating a canvas.
    </div>
    <TextGraph {graph} {overlays} {onStateSelect} listStates />
  {/if}
</section>

<style>
  .graph-renderer {
    min-width: 0;
    overflow: hidden;
    border: 1px solid var(--line, #bdc9c6);
    border-radius: var(--radius, 6px);
    background: var(--surface, #fff);
    color: var(--ink, #1e1b17);
  }
  .graph-renderer:fullscreen { width: 100vw; height: 100vh; overflow: auto; border: 0; border-radius: 0; }
  .graph-renderer:fullscreen .graph-canvas { height: calc(100vh - 270px); min-height: 320px; }
  .graph-header { display: flex; align-items: start; justify-content: space-between; gap: 16px; padding: 14px 16px; border-bottom: 1px solid var(--line, #bdc9c6); }
  .graph-eyebrow { margin: 0 0 3px; color: var(--teal, #005c55); font: 700 9px/1.4 var(--mono, monospace); letter-spacing: .08em; text-transform: uppercase; }
  .graph-header h2 { margin: 0; overflow-wrap: anywhere; font-size: 18px; }
  .graph-meta { margin: 3px 0 0; color: var(--muted, #485351); font: 10px/1.5 var(--mono, monospace); }
  .fullscreen-error { margin: 0; padding: 8px 16px; border-bottom: 1px solid var(--line, #bdc9c6); color: var(--red, #a91414); font-size: 11px; }
  .viewport-controls { display: flex; flex-wrap: wrap; justify-content: end; gap: 5px; }
  .viewport-controls button { min-height: 32px; padding: 4px 8px; border: 1px solid var(--line, #bdc9c6); border-radius: 4px; background: var(--surface, #fff); color: var(--ink, #1e1b17); font-size: 10px; }
  .viewport-controls button:hover { border-color: var(--teal, #005c55); }
  .graph-status { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 16px; background: var(--paper-low, #faf2eb); }
  .initial-state { display: inline-flex; align-items: center; gap: 7px; color: var(--muted, #485351); font-size: 10px; }
  .mode-label { color: var(--muted, #485351); font: 9px/1.4 var(--mono, monospace); text-transform: uppercase; }
  .overlay-summary { margin: 0; padding: 8px 16px; border-top: 1px solid var(--line, #bdc9c6); color: var(--muted, #485351); font-size: 10px; overflow-wrap: anywhere; }
  .graph-legend { display: flex; flex-wrap: wrap; gap: 6px 13px; margin: 0; padding: 9px 16px; border-top: 1px solid var(--line, #bdc9c6); border-bottom: 1px solid var(--line, #bdc9c6); color: var(--muted, #485351); font-size: 9px; list-style: none; }
  .graph-legend li { display: inline-flex; align-items: center; gap: 4px; }
  .legend-symbol { min-width: 20px; padding: 1px 3px; border: 1px solid currentColor; border-radius: 2px; color: var(--ink, #1e1b17); font: 700 8px/1.3 var(--mono, monospace); text-align: center; }
  .shape-end { border-style: double; border-width: 3px; }
  .shape-error { border-style: dotted; border-width: 2px; }
  .overlay-current { border-style: double; border-width: 3px; }
  .overlay-trace { border-style: dashed; }
  .overlay-witness { border-style: dotted; }
  .overlay-participant { border-radius: 50%; }
  .canvas-frame { padding: 12px 12px 8px; background: var(--paper-low, #faf2eb); }
  .graph-canvas { width: 100%; height: clamp(360px, 52vh, 600px); min-height: 360px; border: 1px solid var(--line, #bdc9c6); border-radius: 4px; background-color: var(--surface, #fff); background-image: radial-gradient(var(--line, #bdc9c6) .7px, transparent .7px); background-size: 18px 18px; }
  .graph-canvas:focus-visible { outline-offset: 2px; }
  .canvas-help { margin: 7px 0 0; color: var(--muted, #485351); font-size: 9px; }
  .text-equivalent { border-top: 1px solid var(--line, #bdc9c6); }
  .text-equivalent summary { min-height: 40px; padding: 11px 16px; color: var(--teal, #005c55); cursor: pointer; font-size: 11px; font-weight: 600; }
  .equivalent-body { padding: 0 16px 16px; }
  .fallback-note { margin: 14px 16px; padding: 11px 13px; border-left: 3px solid var(--amber, #854800); background: var(--amber-soft, #fef3c7); color: var(--ink, #1e1b17); font-size: 11px; }
  .graph-renderer > :global(.text-graph) { margin: 0 16px 16px; }
  @media (max-width: 700px) {
    .graph-header { align-items: stretch; flex-direction: column; }
    .viewport-controls { justify-content: start; }
    .graph-canvas { height: 390px; min-height: 390px; }
    .graph-legend { gap: 6px 9px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .graph-renderer { scroll-behavior: auto; }
  }
</style>
