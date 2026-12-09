<script lang="ts">
  import Icon from './Icon.svelte';
  import type { ActionAvoidanceResult, AssertionResult, InternalActionCycleResult, ProgressResult, SafetyResult, WitnessCertificate } from '../../src/index';

  export let result: SafetyResult | ProgressResult | AssertionResult | InternalActionCycleResult | ActionAvoidanceResult | null = null;
  export let busy = false;
  export let onReplay: (witness: WitnessCertificate) => void;

  $: witnesses = result && 'witness' in result && result.kind === 'violation' ? [result.witness]
    : result && 'obligations' in result ? result.obligations.flatMap(obligation => obligation.kind === 'violation' ? obligation.witnesses : []) : [];
  $: visibleWitnesses = witnesses.slice(0, 12);
</script>

{#if busy}
  <div class="check-result check-pending" aria-live="polite"><span class="spinner"></span><div><strong>Checking the original graph</strong><p>The editor and language server remain available. Cancel to replace only the analysis Worker.</p></div></div>
{:else if result}
  <div class="check-result" data-kind={result.kind} aria-live="polite">
    <div class="verdict">
      <span class="verdict-icon">{result.kind === 'satisfied' ? '✓' : result.kind === 'violation' ? '!' : '?'}</span>
      <div><strong>{result.kind === 'satisfied' ? 'Satisfied' : result.kind === 'violation' ? 'Violation found' : 'Inconclusive'}</strong><p>
        {#if 'assertion' in result}Assertion {result.assertion} · Fair Choice {result.assumptions.fairChoice ? 'on' : 'off'}
        {:else if 'inspection' in result}{result.inspection === 'internal-action-cycle' ? 'Reachable tau-cycle inspection' : `Avoidance of ${result.avoidedActions.join(', ') || 'the empty action set'}`}
        {:else if 'obligations' in result}{result.obligations.length} Progress obligation{result.obligations.length === 1 ? '' : 's'}
        {:else if result.kind === 'violation'}Reachable {result.failure} in state {result.state}
        {:else}Reachable ERROR and ordinary deadlock states checked{/if}
      </p></div>
    </div>
    <small class="check-stats">{result.statistics.visitedStates.toLocaleString()} visited states · {result.statistics.searchSteps.toLocaleString()} search steps</small>
    {#if 'obligations' in result && result.obligations.length}
      <div class="obligation-list">{#each result.obligations as obligation}<div data-kind={obligation.kind}><code>{obligation.property}</code><strong>{obligation.kind === 'satisfied' ? 'Satisfied' : `${obligation.witnesses.length} certificate${obligation.witnesses.length === 1 ? '' : 's'}`}</strong></div>{/each}</div>
    {/if}
    {#if result.kind === 'inconclusive' && 'diagnostics' in result}
      <ul class="diagnostic-list">{#each result.diagnostics as diagnostic}<li><code>{diagnostic.code}</code> {diagnostic.message}</li>{/each}</ul>
    {/if}
    {#if witnesses.length}
      <div class="witness-list"><h3>Replayable certificates <span class="count">{witnesses.length}</span></h3>
        {#each visibleWitnesses as witness, index}
          <article class="witness-card"><div><strong>Witness {index + 1}</strong><code>{witness.kind}</code></div><p>{witness.prefix.length} prefix transition{witness.prefix.length === 1 ? '' : 's'} · {witness.cycle.length} cycle transition{witness.cycle.length === 1 ? '' : 's'} · Fair Choice {witness.assumptions.fairChoice === null ? 'not applicable' : witness.assumptions.fairChoice ? 'on' : 'off'}</p><button class="button button-small" on:click={() => onReplay(witness)}><Icon name="play" size={13} /> Load witness in traversal</button></article>
        {/each}
        {#if witnesses.length > 12}<p class="empty-note">Showing 12 detailed certificates. All {witnesses.length} remain available in the exported result.</p>{/if}
      </div>
    {/if}
  </div>
{:else}
  <div class="check-empty"><p>No check has run for this source revision.</p><small>Checks never run implicitly while you edit.</small></div>
{/if}
