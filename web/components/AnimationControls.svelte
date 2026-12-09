<script lang="ts">
  import Icon from './Icon.svelte';
  import type { AnimationSnapshot } from '../../src/index';

  export let snapshot: AnimationSnapshot | null = null;
  export let disabled = false;
  export let onStep: (id: string) => void;
  export let onBack: () => void;
  export let onForward: () => void;
  export let onReset: () => void;

  let actionPage = 0;
  $: eligible = snapshot?.eligibleAlternatives ?? [];
  $: pageCount = Math.max(1, Math.ceil(eligible.length / 80));
  $: if (actionPage >= pageCount) actionPage = pageCount - 1;
  $: visible = eligible.slice(actionPage * 80, actionPage * 80 + 80);
</script>

{#if snapshot}
  <section class="trace-controls animation-controls" aria-label="Synchronized component animation">
    <div class="component-states">
      {#each snapshot.componentStates as state, index}
        <div class:participant={snapshot.overlay.participatingComponents.includes(index)}><span>Component {index + 1}</span><code>{snapshot.components[index]}</code><strong>State {state}</strong></div>
      {/each}
    </div>
    <div class="trace-summary"><span>Step <strong>{snapshot.cursor}</strong> / {snapshot.history.length}</span>{#if snapshot.overlay.lastAction}<span>Last action <code>{snapshot.overlay.lastAction}</code></span>{/if}</div>
    <div class="trace-buttons">
      <button class="button button-small" disabled={disabled || snapshot.cursor === 0} on:click={onBack}>← Back</button>
      <button class="button button-small" disabled={disabled || snapshot.cursor >= snapshot.history.length} on:click={onForward}>Forward →</button>
      <button class="button button-small button-quiet" disabled={disabled || snapshot.history.length === 0} on:click={onReset}><Icon name="refresh" size={13} /> Reset</button>
    </div>
    <h3>Synchronized alternatives <span class="count">{eligible.length}</span></h3>
    {#if eligible.length}
      <div class="action-list">
        {#each visible as alternative}
          <button disabled={disabled} on:click={() => onStep(alternative.id)}>
            <code>{alternative.action}</code><span>{alternative.participants.length ? `${alternative.participants.length} participant${alternative.participants.length === 1 ? '' : 's'}` : 'Internal step'} · {alternative.resultingStates.join(', ')}</span>
          </button>
        {/each}
      </div>
      {#if pageCount > 1}<div class="pagination"><button class="button button-small" disabled={actionPage === 0} on:click={() => actionPage--}>Previous</button><span>{actionPage + 1} / {pageCount}</span><button class="button button-small" disabled={actionPage >= pageCount - 1} on:click={() => actionPage++}>Next</button></div>{/if}
    {:else}<p class="empty-note">No synchronized alternative is eligible in this component-state tuple.</p>{/if}
    {#if snapshot.history.length}<details class="trace-history"><summary>Animation history <span>{snapshot.history.length} steps</span></summary><ol>{#each snapshot.history.slice(Math.max(0, snapshot.cursor - 80), Math.max(0, snapshot.cursor - 80) + 160) as step}<li><code>{step.action}</code><small>Components {step.participants.map(index => index + 1).join(', ') || '—'}</small></li>{/each}</ol></details>{/if}
  </section>
{:else}
  <p class="empty-note">Start component animation after compilation. Exhaustive composition is not required.</p>
{/if}
