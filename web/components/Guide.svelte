<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  export let lesson: string | undefined;

  const lessons = [
    { id: 'actions', number: '01', title: 'Actions and recursion', syntax: 'P = (a -> P).', text: 'An action prefix describes one transition. A process name on the right-hand side continues from that definition, so this model can take a forever.', example: 'signal', experiment: 'Compile the latch, then step through close and open. Follow retire to successful END.' },
    { id: 'choice', number: '02', title: 'Choice and terminal states', syntax: 'P = (a -> STOP | b -> END).', text: 'A vertical bar introduces alternatives. STOP has no outgoing actions; END also terminates, but records successful termination rather than an ordinary deadlocked state.', example: 'signal', experiment: 'Compare STOP and ERROR in your own copy, then run Safety on each.' },
    { id: 'parameters', number: '03', title: 'Parameters, ranges, and guards', syntax: 'P[i:0..2] = (when i < 2 up -> P[i+1]).', text: 'Constants and finite ranges expand into concrete states. A when guard includes an alternative only when its integer condition is nonzero.', example: 'constant', experiment: 'Change MAX from 2 to 3, compile again, and compare the graph.' },
    { id: 'composition', number: '04', title: 'Independent and synchronized composition', syntax: '||SYS = (left:P || right:P).', text: 'Parallel processes share actions with the same visible label. Independent actions can interleave; shared actions happen together.', example: 'crew', experiment: 'Explore the composed graph, then choose Component animation under Graph & trace to see participants move.' },
    { id: 'safety', number: '05', title: 'Safety and shortest witnesses', syntax: 'property SAFE = (...).\n||SYS = (RESOURCE || SAFE).', text: 'Safety checks reachable ERROR and ordinary deadlock states. A violation includes a shortest trace to the observed outcome.', example: 'deadlock', experiment: 'Run Safety and replay the claim witness. The original graph remains the semantic basis for every primary check.' },
    { id: 'progress', number: '06', title: 'Progress and Fair Choice', syntax: 'progress ANSWER = {answer}', text: 'Progress asks whether fair infinite executions eventually take an obligated action. Without declarations, the whole alphabet forms one aggregate obligation.', example: 'progress', experiment: 'Run Progress, inspect the terminal-cycle certificate, and distinguish its prefix from its repeated cycle.' },
    { id: 'transformations', number: '07', title: 'Three views of behavior', syntax: 'Original · Minimized · Determinized', text: 'Minimization uses observation equivalence while retaining state-kind observations. Determinization uses visible-language subset construction. Neither rewrites your source.', example: 'minimal', experiment: 'Switch views and compare their independent traversal sessions. Replay never rearranges a graph.' },
    { id: 'assertions', number: '08', title: 'Fluents and FLTL', syntax: 'fluent OPEN = <open, close>\nassert SAFE = [](request -> <>response)', text: 'Fluents track propositions derived from actions. FLTL assertions describe paths; a counterexample can include a lasso or terminal stuttering and fluent valuations.', example: 'assertion', experiment: 'Run the named assertion and inspect fairness and fluent values while replaying its counterexample.' },
    { id: 'animation', number: '09', title: 'Explore components when composition is limited', syntax: '||SYS = (a:A || b:B || shared:C).', text: 'Synchronized component animation does not require the full composed graph. It remains available when exhaustive composition is inconclusive.', example: 'crew', experiment: 'Choose an independent action and then a shared action. Compare the participant lists and component states. Use Hide code to expand the Inspector and place the actions beside the graphs.' },
  ] as const;

  onMount(async () => {
    if (lesson) {
      await tick();
      document.getElementById(`lesson-${lesson}`)?.scrollIntoView({ block: 'start' });
    }
  });
</script>

<div class="page guide-page">
  <header class="guide-intro">
    <p class="eyebrow">The LTSA.ts field guide</p>
    <h1>Learn the notation by<br><em>watching it behave.</em></h1>
    <p class="lede">Nine short lessons connect the core FSP language to graphs, executions, and verification. Every experiment opens real source in the workbench.</p>
  </header>
  <div class="guide-layout">
    <aside class="guide-index"><strong>Learning path</strong><nav aria-label="Lessons">{#each lessons as item}<a href={`#/guide?lesson=${item.id}`} aria-current={lesson === item.id ? 'location' : undefined}><span>{item.number}</span>{item.title}</a>{/each}</nav></aside>
    <div class="guide-lessons">
      {#each lessons as item}
        <article class="guide-lesson" id={`lesson-${item.id}`}>
          <div class="lesson-number">{item.number}</div>
          <div class="lesson-content"><h2>{item.title}</h2><pre><code>{item.syntax}</code></pre><p>{item.text}</p><div class="experiment"><strong>Try it</strong><p>{item.experiment}</p><a class="button" href={`#/workbench?example=${item.example}&lesson=${item.id}`}>Open {item.example} in workbench <Icon name="arrow" size={15} /></a></div></div>
        </article>
      {/each}
    </div>
  </div>
</div>
