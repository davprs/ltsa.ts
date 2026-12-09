<script lang="ts">
  import Icon from './Icon.svelte';
  import type { Transition, TraversalSnapshot } from '../../src/index';

  export let snapshot: TraversalSnapshot | null = null;
  export let transitions: readonly Transition[] = [];
  export let disabled = false;
  export let onStep: (id: number) => void;
  export let onBack: () => void;
  export let onForward: () => void;
  export let onReset: () => void;

  let actionPage = 0;
  $: byId = new Map(transitions.map(edge => [edge.id, edge]));
  $: eligible = snapshot?.eligibleTransitions.map(id => byId.get(id)).filter((edge): edge is Transition => !!edge) ?? [];
  $: pageCount = Math.max(1, Math.ceil(eligible.length / 80));
  $: if (actionPage >= pageCount) actionPage = pageCount - 1;
  $: visibleActions = eligible.slice(actionPage * 80, actionPage * 80 + 80);
  $: historyStart = snapshot ? Math.max(0, Math.min(snapshot.cursor - 80, snapshot.history.length - 160)) : 0;
  $: visibleHistory = snapshot?.history.slice(historyStart, historyStart + 160) ?? [];
</script>

{#if snapshot}
  <section class="trace-controls" aria-label="Graph traversal">
    <div class="trace-summary"><span>Current state <strong>{snapshot.currentState}</strong></span><span>Step <strong>{snapshot.cursor}</strong> / {snapshot.history.length}</span></div>
    <div class="trace-buttons">
      <button class="button button-small" disabled={disabled || snapshot.cursor === 0} on:click={onBack} aria-label="Back one transition">← Back</button>
      <button class="button button-small" disabled={disabled || snapshot.cursor >= snapshot.history.length} on:click={onForward} aria-label="Forward one transition">Forward →</button>
      <button class="button button-small button-quiet" disabled={disabled || snapshot.cursor === 0 && snapshot.history.length === 0} on:click={onReset}><Icon name="refresh" size={13} /> Reset</button>
    </div>
    <h3>Eligible actions <span class="count">{eligible.length}</span></h3>
    {#if eligible.length}
      <div class="action-list">
        {#each visibleActions as edge}
          <button disabled={disabled} on:click={() => onStep(edge.id)} title={`Transition ${edge.id}: state ${edge.from} to ${edge.to}`}>
            <code>{edge.action}</code><span>{edge.from} → {edge.to}</span>
          </button>
        {/each}
      </div>
      {#if pageCount > 1}<div class="pagination"><button class="button button-small" disabled={actionPage === 0} on:click={() => actionPage--}>Previous</button><span>Actions {actionPage * 80 + 1}–{Math.min((actionPage + 1) * 80, eligible.length)} of {eligible.length}</span><button class="button button-small" disabled={actionPage >= pageCount - 1} on:click={() => actionPage++}>Next</button></div>{/if}
    {:else}<p class="empty-note">No outgoing actions. This is a terminal state.</p>{/if}
    {#if snapshot.history.length}
      <details class="trace-history">
        <summary>Trace history <span>{snapshot.history.length} transitions</span></summary>
        <ol start={historyStart + 1}>
          {#each visibleHistory as id, index}
            <li class:current={historyStart + index === snapshot.cursor - 1}><span>{historyStart + index + 1}</span><code>{byId.get(id)?.action ?? `Transition ${id}`}</code><small>{byId.get(id)?.from ?? '?'} → {byId.get(id)?.to ?? '?'}</small></li>
          {/each}
        </ol>
        {#if snapshot.history.length > 160}<p class="empty-note">Showing 160 steps around the cursor. Semantic history is retained.</p>{/if}
      </details>
    {/if}
  </section>
{:else}
  <p class="empty-note">Compile a graph to begin an independent traversal session.</p>
{/if}
