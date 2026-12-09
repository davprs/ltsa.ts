<script module lang="ts">
  import type { Lts } from '../../src/graph-document.js';
  import {
    describeState,
    OVERLAY_MARKERS,
    stateOverlayKinds,
  } from './adapter.js';
  import type { NormalizedGraphOverlays, StateSelectHandler } from './adapter.js';

  // A full text page has 1,200 of these buttons; snippets avoid an instance per button.
  export { stateButton };
</script>

<script lang="ts">
  export let state: Lts['states'][number];
  export let initial = false;
  export let overlays: NormalizedGraphOverlays;
  export let onSelect: StateSelectHandler | undefined = undefined;
</script>

{@render stateButton(state, initial, overlays, onSelect)}

{#snippet stateButton(
  state: Lts['states'][number],
  initial: boolean,
  overlays: NormalizedGraphOverlays,
  onSelect: StateSelectHandler | undefined,
)}
  {@const marks = stateOverlayKinds(overlays, state.id)}
  {@const description = describeState(state, initial, marks)}
  {@const visibleKindLabel = state.kind === 'end' ? ' END' : state.kind === 'error' ? ' ERROR' : ''}
  {@const visibleOverlayLabel = marks.length ? ` ${marks.map(mark => OVERLAY_MARKERS[mark]).join('')}` : ''}
  {@const visibleLabel = `${initial ? '▶ ' : ''}${state.id}${visibleKindLabel}${visibleOverlayLabel}`}
  <button
    type="button"
    class="state-button kind-{state.kind}"
    data-state-id={state.id}
    data-overlays={marks.join(' ')}
    title={description}
    aria-label={`${visibleLabel} Select ${description}`}
    disabled={!onSelect}
    onclick={() => onSelect?.(state.id)}
  >
    {#if initial || state.kind !== 'normal'}<span class="state-id">{#if initial}<span aria-hidden="true">▶ </span>{/if}{state.id}</span>{:else}{state.id}{/if}
    {#if state.kind === 'end'}<span class="kind-label">END</span>{/if}
    {#if state.kind === 'error'}<span class="kind-label">ERROR</span>{/if}
    {#each marks as mark}
      <span class="overlay-badge overlay-{mark}" title={mark} aria-hidden="true">{OVERLAY_MARKERS[mark]}</span>
    {/each}
  </button>
{/snippet}

<style>
  .state-button {
    min-height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 3px 7px;
    border: 1px solid var(--line-strong, #6e7977);
    border-radius: 4px;
    background: var(--surface, #fff);
    color: var(--ink, #1e1b17);
    font: 700 11px/1.25 var(--mono, monospace);
    white-space: nowrap;
  }
  .state-button:hover:not(:disabled) { border-color: var(--teal, #005c55); }
  .state-button.kind-end { border-style: double; border-width: 3px; }
  .state-button.kind-error { border-style: dotted; border-width: 2px; }
  .state-id { font-weight: 700; }
  .kind-label { font-size: 8px; font-weight: 700; }
  .overlay-badge {
    min-width: 15px;
    padding: 1px 2px;
    border: 1px solid currentColor;
    border-radius: 2px;
    font-size: 8px;
    font-weight: 700;
    text-align: center;
  }
  .overlay-current { border-style: double; border-width: 3px; }
  .overlay-trace { border-style: dashed; }
  .overlay-witness { border-style: dotted; }
  .overlay-participant { border-radius: 50%; }
</style>
