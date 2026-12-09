<script lang="ts">
  import type { Lts } from '../../../src/graph-document.js';
  import type { GraphOverlays } from '../adapter.js';
  import GraphView from '../GraphView.svelte';

  const small: Lts = {
    schema: 'ltsa.lts', version: 1, id: 'browser-small', name: 'Browser fixture',
    provenance: { kind: 'original', target: 'FIXTURE' }, initial: 0,
    alphabet: ['choose', 'reset', 'tau'],
    states: [{ id: 0, kind: 'normal' }, { id: 1, kind: 'end' }, { id: 2, kind: 'error' }],
    transitions: [
      { id: 0, from: 0, action: 'choose', to: 1 },
      { id: 1, from: 0, action: 'choose', to: 2 },
      { id: 2, from: 1, action: 'tau', to: 1 },
      { id: 3, from: 1, action: 'reset', to: 0 },
    ],
  };

  function largeGraph(): Lts {
    const states = Array.from({ length: 1000 }, (_, id) => ({ id, kind: 'normal' as const }));
    const transitions = Array.from({ length: 801 }, (_, id) => ({
      id, from: id % states.length, action: `a${id}`, to: (id + 1) % states.length,
    }));
    return {
      schema: 'ltsa.lts', version: 1, id: 'browser-large', name: 'Large browser fixture',
      provenance: { kind: 'original', target: 'LARGE' }, initial: 0,
      alphabet: transitions.map(edge => edge.action), states, transitions,
    };
  }

  let graph = small;
  let overlays: GraphOverlays = { currentStates: [0], participantNames: ['LEFT'] };
  let selected = 'none';
  let showGraph = true;
</script>

<h1>Graph renderer browser fixture</h1>
<div class="fixture-controls">
  <button id="advance" on:click={() => overlays = {
    currentStates: [1], traceStates: [0, 1], traceTransitions: [0],
    witnessStates: [2], witnessTransitions: [1], participantStates: [1],
    participantNames: ['LEFT', 'RIGHT'],
  }}>Advance replay</button>
  <button id="large" on:click={() => { graph = largeGraph(); overlays = {
    currentStates: [0], traceTransitions: [0, 400, 800], participantStates: [0],
  }; }}>Show large graph</button>
  <button id="small" on:click={() => { graph = small; overlays = { currentStates: [0] }; }}>Show small graph</button>
  <button id="unmount" on:click={() => showGraph = false}>Unmount graph</button>
  <output id="selection">Selected state: {selected}</output>
</div>

{#if showGraph}
  <GraphView {graph} {overlays} onStateSelect={id => selected = String(id)} />
{/if}
