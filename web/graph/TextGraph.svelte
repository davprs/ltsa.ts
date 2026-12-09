<script lang="ts">
  import { onMount } from 'svelte';
  import type { Lts } from '../../src/graph-document.js';
  import {
    describeTransition,
    getTransitionPage,
    normalizeOverlays,
    OVERLAY_MARKERS,
    transitionOverlayKinds,
  } from './adapter.js';
  import type { GraphOverlays, StateSelectHandler } from './adapter.js';
  import { stateButton } from './StateButton.svelte';

  export let graph: Lts;
  export let overlays: GraphOverlays = {};
  export let onStateSelect: StateSelectHandler | undefined = undefined;
  export let listStates = false;

  const STATE_PAGE_SIZE = 400;
  let requestedPage = 0;
  let requestedStatePage = 0;
  let graphId = graph.id;
  let mounted = false;
  let stateActionsReady = false;
  let stateActionsFrame: number | undefined;

  onMount(() => {
    mounted = true;
    mountStateActions();
    return () => {
      mounted = false;
      if (stateActionsFrame !== undefined) cancelAnimationFrame(stateActionsFrame);
    };
  });

  function mountStateActions(): void {
    stateActionsReady = false;
    if (!mounted) return;
    if (stateActionsFrame !== undefined) cancelAnimationFrame(stateActionsFrame);
    // Paint the 400 transition rows before adding another 400 state buttons.
    stateActionsFrame = requestAnimationFrame(() => {
      stateActionsFrame = requestAnimationFrame(() => {
        stateActionsFrame = undefined;
        stateActionsReady = true;
      });
    });
  }

  $: if (graph.id !== graphId) {
    graphId = graph.id;
    requestedPage = 0;
    requestedStatePage = 0;
    mountStateActions();
  }
  $: page = getTransitionPage(graph, requestedPage);
  $: normalized = normalizeOverlays(overlays);
  $: states = [...graph.states].sort((left, right) => left.id - right.id);
  $: stateById = new Map(states.map(state => [state.id, state] as const));
  $: statePageCount = Math.max(1, Math.ceil(states.length / STATE_PAGE_SIZE));
  $: statePage = Math.min(statePageCount - 1, Math.max(0, requestedStatePage));
  $: stateOffset = statePage * STATE_PAGE_SIZE;
  $: visibleStates = states.slice(stateOffset, stateOffset + STATE_PAGE_SIZE);

  function jumpToPage(value: string): void {
    const requested = Number(value);
    requestedPage = Number.isFinite(requested) ? Math.trunc(requested) - 1 : 0;
  }
</script>

<div class="text-graph" data-page={page.page + 1} data-page-size={page.pageSize}>
  {#if listStates}
    <section class="state-actions" aria-label="State selection actions">
      <h3>States</h3>
      <ul
        data-state-page={statePage + 1}
        data-state-page-size={STATE_PAGE_SIZE}
        aria-busy={!stateActionsReady}
      >
        {#if stateActionsReady}
          {#each visibleStates as state (state.id)}
            <li>
              {@render stateButton(state, state.id === graph.initial, normalized, onStateSelect)}
            </li>
          {/each}
        {/if}
      </ul>
      {#if statePageCount > 1}
        <nav class="pagination state-pages" aria-label="State pages">
          <button type="button" aria-label="Previous state page" disabled={statePage === 0} on:click={() => requestedStatePage = statePage - 1}>Previous</button>
          <span>State page <strong>{statePage + 1}</strong> of {statePageCount} · {states.length} states</span>
          <button type="button" aria-label="Next state page" disabled={statePage >= statePageCount - 1} on:click={() => requestedStatePage = statePage + 1}>Next</button>
        </nav>
      {/if}
    </section>
  {/if}

  <details class="transition-details">
    <summary>Directed labelled transitions, page {page.page + 1} of {page.pageCount}. State names are buttons equivalent to selecting states on the graph.</summary>
    <div class="transition-body">
  <div class="page-status" aria-live="polite">
    {#if page.total}
      Showing transitions {page.firstRow}–{page.lastRow} of {page.total}; at most {page.pageSize} rows per page.
    {:else}
      This graph has no transitions.
    {/if}
  </div>

  <nav class="pagination" aria-label="Transition pages">
    <button
      type="button"
      aria-label="Previous transition page"
      disabled={page.page === 0}
      on:click={() => requestedPage = page.page - 1}
    >Previous</button>
    <span>Page <strong>{page.page + 1}</strong> of {page.pageCount}</span>
    <button
      type="button"
      aria-label="Next transition page"
      disabled={page.page >= page.pageCount - 1}
      on:click={() => requestedPage = page.page + 1}
    >Next</button>
    {#if page.pageCount > 1}
      <label>
        Go to page
        <input
          type="number"
          min="1"
          max={page.pageCount}
          step="1"
          value={page.page + 1}
          aria-label="Transition page number"
          on:change={event => jumpToPage(event.currentTarget.value)}
        />
      </label>
    {/if}
  </nav>

  <div class="table-scroll" role="region" aria-label="Scrollable transition table">
    <table>
      <caption class="sr-only">Directed labelled transitions, page {page.page + 1} of {page.pageCount}.</caption>
      <thead>
        <tr><th scope="col">ID</th><th scope="col">From</th><th scope="col">Action</th><th scope="col">To</th><th scope="col">Overlays</th></tr>
      </thead>
      <tbody>
        {#each page.rows as edge (edge.id)}
          {@const marks = transitionOverlayKinds(normalized, edge.id)}
          <tr data-transition-id={edge.id} data-overlays={marks.join(' ')}>
            <td>#{edge.id}</td>
            <td>
              {@render stateButton(stateById.get(edge.from)!, edge.from === graph.initial, normalized, onStateSelect)}
            </td>
            <td class="action-cell">
              <code>{edge.action}</code>{#if edge.action === 'tau'}<span class="internal">internal</span>{/if}
              <span class="sr-only">{describeTransition(edge, marks)}</span>
            </td>
            <td>
              {@render stateButton(stateById.get(edge.to)!, edge.to === graph.initial, normalized, onStateSelect)}
            </td>
            <td class="edge-overlays">
              {#if marks.length}
                {#each marks as mark}
                  <span class="overlay-badge overlay-{mark}">{OVERLAY_MARKERS[mark]} {mark}</span>
                {/each}
              {:else}
                <span aria-label="No transition overlays">—</span>
              {/if}
            </td>
          </tr>
        {:else}
          <tr><td colspan="5" class="empty">No transitions.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
    </div>
  </details>
</div>

<style>
  .text-graph { min-width: 0; }
  .state-actions h3 { margin: 0 0 8px; font: 600 11px/1.4 var(--mono, monospace); text-transform: uppercase; }
  .state-actions ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 16px; padding: 0; list-style: none; }
  .transition-details > summary { padding: 9px 0; color: var(--teal, #005c55); cursor: pointer; font-size: 11px; font-weight: 600; }
  .transition-body { padding-top: 4px; }
  .page-status { margin-bottom: 8px; color: var(--muted, #485351); font-size: 11px; }
  .pagination { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 11px; }
  .pagination button {
    min-height: 32px;
    padding: 4px 9px;
    border: 1px solid var(--line, #bdc9c6);
    border-radius: 4px;
    background: var(--surface, #fff);
    color: var(--ink, #1e1b17);
  }
  .pagination label { display: inline-flex; align-items: center; gap: 5px; color: var(--muted, #485351); }
  .pagination input { width: 70px; min-height: 32px; border: 1px solid var(--line, #bdc9c6); border-radius: 4px; background: var(--surface, #fff); color: var(--ink, #1e1b17); }
  .table-scroll { max-width: 100%; overflow: auto; border: 1px solid var(--line, #bdc9c6); border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; text-align: left; }
  caption { padding: 9px 11px; color: var(--muted, #485351); text-align: left; }
  th { color: var(--muted, #485351); font: 600 9px/1.4 var(--mono, monospace); letter-spacing: .05em; text-transform: uppercase; }
  th, td { padding: 7px 9px; border-top: 1px solid var(--line, #bdc9c6); vertical-align: middle; }
  thead th { border-top: 0; background: var(--paper-mid, #f4ede6); }
  tbody tr:nth-child(even) { background: var(--paper-low, #faf2eb); }
  /* Cells support containment even though table rows do not; offscreen rows stay in the DOM. */
  tbody td { content-visibility: auto; contain-intrinsic-size: auto 30px; }
  .action-cell code { color: var(--teal, #005c55); overflow-wrap: anywhere; }
  .internal { display: block; color: var(--muted, #485351); font-size: 9px; }
  .edge-overlays { min-width: 90px; }
  .overlay-badge { display: inline-flex; margin: 1px 3px 1px 0; padding: 2px 4px; border: 1px solid currentColor; border-radius: 3px; font: 8px/1.3 var(--mono, monospace); text-transform: uppercase; }
  .overlay-trace { border-style: dashed; }
  .overlay-witness { border-style: dotted; }
  .empty { padding: 20px; color: var(--muted, #485351); text-align: center; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  @media (max-width: 600px) {
    th, td { padding: 6px; }
    .edge-overlays { min-width: 70px; }
  }
</style>
