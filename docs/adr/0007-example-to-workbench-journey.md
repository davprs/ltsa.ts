# ADR 0007: Example-to-workbench journey

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Related decisions:** [ADR 0001](0001-first-release-fsp-language-coverage.md), [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md), [ADR 0003](0003-verification-checks-and-witnesses.md), [ADR 0005](0005-first-release-fsp-language-server-capabilities.md), [ADR 0006](0006-browser-runtime-and-frontend-stack.md)
- **Prototype evidence:** [Example-to-workbench prototype inventory](../research/example-workbench-journey-prototype.md), [Supplied frontend reference inventory](../research/frontend-reference-inventory.md)

## Context

The recovered prototype already supports the basic example → edit → compile → inspect → replay → save journey through one offline HTML file. It also reveals missing deep links and active-draft recovery, incomplete transformation/animation journeys, unverified content claims, and accessibility gaps. Production should preserve its useful interactions while adopting the accepted engine and runtime contracts.

Graphs are a primary teaching surface, not a debug afterthought. Their layout, labels, loops, parallel alternatives, state kinds, and overlays must remain attractive and readable, and replay must preserve the learner's mental map.

## Decision

### 1. Three surfaces and a curated learning path

The **homepage** offers a concise local/offline explanation, a primary Start with a guided example action, and secondary Learn FSP concepts and Open workbench actions. The **introduction** connects concept explanations to runnable examples. The **workbench** contains the complete editing and analysis environment.

Guide links carry bundled example, target, and optional lesson context. Shared links never contain private local source. Accounts and mandatory tutorials are absent.

The curated path is:

1. actions, recursion, and graph traversal;
2. choice, nondeterminism, `STOP`, `END`, and deadlock;
3. constants, parameters, ranges, and guards;
4. independent and synchronized composition;
5. Safety and shortest witnesses;
6. Progress, terminal SCCs, and Fair Choice;
7. Original, Minimized, and Determinized transformations;
8. fluents and FLTL witnesses;
9. component animation when composition is inconclusive.

The first six form the core introduction; later topics are advanced. Every example declares its goal, prerequisites, target, suggested experiment, validated expected result, and next step. The complete library remains available for free exploration.

### 2. Immutable examples and automatic source recovery

Bundled examples are immutable. Editing creates a learner-owned draft with example ID/revision provenance and a visible Modified from label. Learners can Save as a named model, Save as copy, Open pristine, or Reset with confirmation. When a draft exists, example entry offers Resume modified draft and Start fresh rather than silently choosing.

Example drafts, unnamed models, and named models automatically persist after a short debounce. Status is Saving, Saved locally, or Local save unavailable; **Save now** and Ctrl+S synchronize the current editor and flush pending storage. A successful explicit save announces **Saved locally in this browser**, including when autosave had already persisted the same bytes, so the control never appears inert; storage failures and conflicts retain their existing error behavior. Naming organizes durable work but is not a prerequisite for recovery.

Reloading restores the active document's source, target, example/library provenance, and name, but not generated analysis. It presents Compile to analyze rather than unexpectedly composing. A bundled-example deep link still follows its explicit Resume/Start fresh choice. Example updates never overwrite learner work.

Deletion/reset requires confirmation. Storage failure preserves source and promotes export. Revision checks prevent silent multi-tab last-write-wins replacement; conflicts require reloading the other version or saving the current version as a copy.

### 3. Explicit compilation and outdated results

Target is a controlled option list rather than free text. Guided/restored explicit targets remain available; otherwise **Automatic** initially selects the last composition, falling back to the first process when no composition exists. Automatic compilation discovers the valid target options without converting the persisted **Automatic** choice into a hard-coded target, and subsequent Worker operations use the resolved model target. Changing source clears stale discovered options until the next compile.

Opening a bundled example automatically compiles it to provide a working graph. Subsequent source/target changes require explicit Compile or Ctrl+Enter. Language diagnostics continue independently.

On source/target change, old requests are cancelled or rejected, the previous graph may remain viewable with a prominent Outdated—compile to update treatment, and current verdicts, witnesses, sessions, transformations, and semantic exports are cleared or disabled. The outdated graph can be panned but cannot be mistaken for current analysis.

Failed/unsupported compilation preserves source and diagnostics and creates no partial model or graph. Successful compilation replaces outdated output and enables analysis. Composition-inconclusive success retains component animation without an original LTS. Import opens source and diagnostics without unexpectedly starting exhaustive composition.

### 4. Dagre visual-quality contract

The Cytoscape/Dagre adapter provides a deliberately tuned left-to-right hierarchy with spacing adapted to state/action density. Action labels have readable positioning and subtle backgrounds. Parallel alternatives receive separated curved edges, and self-loops receive deliberate noncolliding routes.

Initial, normal, successful-`END`, `ERROR`, and deadlocked states use distinct shape/border treatments reinforced by text or icons rather than color alone. Styling follows the supplied design system rather than default graph-library appearance.

Fit to view, zoom, and pan do not hijack ordinary page scrolling. Traversal, replay, and overlay changes never trigger re-layout. Layout occurs when another graph is loaded or explicitly requested, with restrained transitions disabled under reduced motion. Screenshot/interaction fixtures cover dense branching, long labels, parallel edges, loops, `tau`, wide/deep graphs, and replay stability. Renderer bounds never masquerade as semantic-analysis failures.

### 5. Inspection, transformations, and execution modes

Original, Minimized, and Determinized views share the graph and textual equivalents. Text exposes states, transitions, state kinds, and bounded pagination. The **Directed labelled transitions…** explanation is an openable, initially collapsed native accordion in both canvas and text-only modes. Graph visualization can enter and leave native full screen without rerunning Dagre.

Selecting a node inspects its identity, kind, and incoming/outgoing transitions without moving traversal. Selecting an edge inspects its identity, action, endpoints, and alternatives. Selected node, current traversal state, and last transition have distinct overlays.

Each graph has an independent traversal session; switching graphs never transfers state IDs. Returning may restore that graph's own session. Minimization is described as observation equivalence and determinization as visible-language subset construction. No Maximise control exists. Primary checks always identify and run on Original.

The workbench distinguishes:

- **Explore graph:** eligible actions, explicit same-label alternatives and `tau`, Step/Back/Forward/Reset, direct history-position selection, and a visible branch-truncation notice.
- **Graph & trace → Component animation:** component states, eligible synchronized actions, participants, and resulting changes for independent and multiway shared actions, including when composition is inconclusive. **Hide code**/**Show code** remains visible and enabled before compilation and in every Inspector view. Hiding code expands the existing Inspector without remounting graphs or resetting animation, and places animation actions in a right-hand rail on wide screens; **Show code** restores the editor. Narrow layouts retain a stacked, non-overflowing presentation.

Play/Pause traverses existing history or a loaded witness only; it never selects unexplored alternatives. Automatic Run remains deferred. Playback speed is adjustable and does not re-layout the graph.

### 6. Verification and witness inspection

An explicit source-current Run check action produces Safety, per-obligation Progress, and named-assertion results with verdict, Original graph identity, fairness, and exploration/limit metadata.

- Safety shows safe/deadlock/error and a shortest violation trace.
- Progress identifies each obligation, terminal-SCC states/actions, shortest prefix, closed walk, and explicit empty-cycle terminal marker. Bounded certificate lists state how many are shown.
- Assertions show formula, fairness, relevant fluent definitions/valuations, and lasso or terminal-stuttering evidence.
- Inconclusive results state the reason without claiming safety or presenting a partial prefix as a counterexample. Other obligations retain independent verdicts.
- Derived tau-cycle/action-avoidance inspections remain separately labelled advanced diagnostics.

Replay validates the certificate, selects Original → Explore graph, and loads the trace without changing source or verdict. Prefix, cycle start/closure/repetition, terminal stuttering, and SCC membership have distinct overlays; assertion steps expose fluent values. Repeat cycle returns to the cycle start rather than generating unexplored steps. Invalid or graph-mismatched certificates are rejected atomically with the session preserved.

### 7. Source, graph, and witness interchange

Import FSP source accepts `.fsp` as UTF-8 and `.lts` using UTF-8 with ADR 0001's ISO-8859-1 fallback. The UI explicitly distinguishes `.lts` FSP source from AUT graph import. Import creates a new file-named document without overwriting current work; invalid source remains editable and compilation is explicit.

Export source downloads current editor text as UTF-8 `.fsp`, including invalid/uncompiled text. It contains no target/UI metadata, so reimport uses automatic target selection; named-model restore preserves target.

Export graph offers JSON, AUT, and DOT for the selected current successful graph view. Export witness offers the current JSON certificate and assumptions. Semantic exports are disabled for outdated, failed, incomplete, or mismatched results. AUT import and standalone witness/session import are deferred.

### 8. Correct, accessible learning content

The homepage latch is labelled simplified or replaced with the complete validated example. Abandoned resource uses `STOP / ||`, not `property / ||`. Progress explains the aggregate default before execution. Fair Choice, successful-`END` empty-terminal behavior, assertion fairness, and inconclusive results are introduced where encountered.

All example links are real deep links with tested identity/target/outcome. Content badges, counts, verdicts, and witness lengths are derived from validated expectations.

Narrow layouts retain an accessible compact navigation menu. Route/example/error/result transitions manage focus. Tab and Shift+Tab leave the editor by default; dedicated indentation commands and an optional documented indent-with-Tab mode remain available. Text graph/trace alternatives, keyboard controls, status announcements, adequate touch targets, and reduced motion are acceptance requirements.

### 9. Empty, limit, cancellation, and recovery states

The workbench distinguishes no document, uncompiled source, invalid/unsupported source, composition-inconclusive, check-inconclusive/cancelled, renderer-bounded, Worker failure, storage failure, and satisfied-without-witness states.

Composition-inconclusive retains **Graph & trace → Component animation** but disables original graphs/checks/exports. Check limits never report safe and preserve independently conclusive violations. Renderer limits retain Text, traversal, checks, and exports under **Text-only graph**. Worker recovery preserves source where possible and invalidates affected handles. Large traces are windowed visually without truncating session history.

### 10. Concrete examples and journey evidence

The validated path uses:

| Lesson | Example and evidence |
|---|---|
| Actions/recursion and choice | Two-phase latch, including `close/open` and `retire -> END`; a new same-label nondeterminism fixture. |
| Parameters | Constant-step accumulator with `MAX` changed from 2 to 3; Conditional channels, Guarded gauge, and Ranged lift as supporting examples. |
| Composition | Replicated task crew for independent actions; a new two/three-party rendezvous fixture. |
| Safety | Abandoned resource and its shortest `claim` deadlock witness. |
| Progress | Revised Unanswered poller with `answer -> DECIDE`, prefix `ask, ignore`, and cycle `retry`; an advanced `serve -> END` empty-terminal example. |
| Transformations | Equivalent branches plus new tau/nondeterminism/determinization and lossy-reduction fixtures. |
| Assertions | Outstanding request with prefix `request, discard`, cycle `defer`, and fluent valuations. |
| Resource-aware exploration | A new large-component model that exceeds exhaustive-composition budget while animation still steps. |

New fixtures are independently authored and join compatibility evidence. Production Chrome workflows cover every real guide link, draft/reset/copy behavior, stale/invalid compilation, graph transformations and independent sessions, synchronized participants, all witness families, limits/recovery, automatic persistence and conflicts, encoding/export provenance, keyboard/mobile completion, and Dagre screenshot legibility/stability.

Graph review uses legibility and mental-map criteria rather than pixel-identical images across Chrome versions. Exact performance and rendering thresholds remain with [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11).

## Consequences

- Existing examples are reusable, but their metadata and claimed outcomes need validation; Unanswered poller requires the accepted introductory-source revision.
- New rendezvous, nondeterminism/tau, determinization, and large-component fixtures are required rather than inferred from existing examples.
- Production needs stable example/guide deep links, automatic source recovery, multi-tab revision handling, and explicit outdated-result provenance.
- Original/Minimized/Determinized and **Composed graph → Explore graph** / **Component animation** are separate session and presentation contexts.
- Dagre layout and Cytoscape styling need dedicated visual-quality and replay-stability fixtures, not only semantic graph tests.
- Verification UI must support per-obligation outcomes, SCC/lasso/terminal overlays, fluent valuations, and atomic witness validation.
- Source import/export, named recovery, semantic graph export, and witness export are distinct operations with different provenance guarantees.
- Mobile navigation, focus management, editor Tab escape, textual alternatives, and reduced motion are required journey work, not optional polish.
- The current prototype remains primary evidence but is not promoted as the production architecture.
