<script lang="ts">
  import Icon from './Icon.svelte';
</script>

<section class="hero">
  <div class="page hero-grid">
    <div>
      <p class="eyebrow">Process algebra, without the black box</p>
      <h1>Write the process.<br><em>See the states.</em></h1>
      <p class="lede">Learn Finite State Processes by turning concise source into interactive transition systems. Compile, explore, and verify entirely in your browser—even offline.</p>
      <div class="hero-actions">
        <a class="button button-primary button-large" href="#/workbench?example=signal&lesson=actions"><Icon name="play" /> Start with a guided example</a>
        <a class="button button-large" href="#/guide"><Icon name="book" /> Learn FSP concepts</a>
      </div>
      <a class="text-link workbench-link" href="#/workbench">Open an empty workbench <Icon name="arrow" size={15} /></a>
    </div>
    <div class="hero-specimen" aria-label="A two-state process and its transition system">
      <div class="specimen-head"><span>LATCH.fsp</span><span>LOCAL / 2 STATES</span></div>
      <div class="specimen-body">
        <pre class="specimen-code"><span>LATCH</span> = (close -> OPEN),
OPEN  = (open  -> LATCH
        |retire-> <b>END</b>).</pre>
        <div class="specimen-graph">
          <svg viewBox="0 0 260 190" role="img" aria-label="LATCH and OPEN states connected by close and open actions">
            <defs><marker id="home-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 7 3.5 0 7z" fill="currentColor" /></marker></defs>
            <path class="hero-edge" d="M62 84 C90 28 167 28 197 78" marker-end="url(#home-arrow)" />
            <path class="hero-edge" d="M197 112 C165 161 92 157 64 110" marker-end="url(#home-arrow)" />
            <text x="126" y="34" class="hero-edge-label">close</text>
            <text x="130" y="158" class="hero-edge-label">open</text>
            <circle cx="53" cy="98" r="28" class="hero-state" /><circle cx="207" cy="96" r="28" class="hero-state current" />
            <text x="53" y="101" class="hero-state-label">0</text><text x="207" y="99" class="hero-state-label">1</text>
            <text x="22" y="143" class="hero-state-name">LATCH</text><text x="188" y="140" class="hero-state-name">OPEN</text>
          </svg>
        </div>
      </div>
      <div class="specimen-caption"><span class="live-dot"></span> Source and graph stay connected as you explore.</div>
    </div>
  </div>
</section>

<section class="page principles" aria-labelledby="principles-title">
  <div class="section-heading"><div><p class="eyebrow">One continuous learning loop</p><h2 id="principles-title">From a line of FSP to a verdict you can inspect.</h2></div></div>
  <div class="principle-grid">
    <article class="principle"><code>a -&gt; P</code><h3>Describe behavior</h3><p>Use actions, choices, parameters, guards, and parallel composition in classic FSP syntax.</p></article>
    <article class="principle"><code>0 → 1 → 0</code><h3>Explore every step</h3><p>Follow transitions, backtrack through branches, and inspect the same graph from three transformations.</p></article>
    <article class="principle"><code>Safety ✓</code><h3>Ask precise questions</h3><p>Check deadlock, Progress obligations, and fluent assertions with replayable witnesses.</p></article>
    <article class="principle"><code>file://</code><h3>Keep working offline</h3><p>Save source locally, export portable files, and use the standalone HTML without Java or a service.</p></article>
  </div>
</section>

<section class="learning-path">
  <div class="page">
    <div class="section-heading"><div><p class="eyebrow">A guided path, not a blank page</p><h2>Start small. Build toward concurrent systems.</h2></div><a class="text-link" href="#/guide">View the complete guide <Icon name="arrow" size={15} /></a></div>
    <div class="lesson-strip">
      <a href="#/workbench?example=signal&lesson=actions"><span>01</span><strong>Actions & recursion</strong><small>Two-phase latch</small><Icon name="arrow" /></a>
      <a href="#/workbench?example=constant&lesson=parameters"><span>02</span><strong>Parameters & guards</strong><small>Constant-step accumulator</small><Icon name="arrow" /></a>
      <a href="#/workbench?example=crew&lesson=composition"><span>03</span><strong>Composition</strong><small>Replicated task crew</small><Icon name="arrow" /></a>
      <a href="#/workbench?example=deadlock&lesson=safety"><span>04</span><strong>Safety witnesses</strong><small>Abandoned resource</small><Icon name="arrow" /></a>
    </div>
  </div>
</section>
