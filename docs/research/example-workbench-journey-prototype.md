# Example-to-workbench prototype inventory

- **Research for:** [ltsa.ts#10](https://github.com/davprs/ltsa.ts/issues/10)
- **Parent map:** [ltsa.ts#1](https://github.com/davprs/ltsa.ts/issues/1)
- **Evidence snapshot:** 2026-12-08
- **Primary source:** `prototype/workbench.js`, `prototype/workbench.template.html`, and `test/browser/workbench.mjs`, consolidated through PR [#12](https://github.com/davprs/ltsa.ts/pull/12) from implementation commit `e70ec54`.
- **Status:** Read-only inventory complete. No files or generated browser artifacts were produced by this inventory.

## Existing journey

The prototype is a self-contained `file://` HTML application with hash routes for home, guide, and workbench. Home presents four examples; the guide presents all ten with source and Run buttons; the workbench automatically compiles an opened example. Editing marks results stale, compilation failures expose source diagnostics, and verification witnesses load into graph traversal.

The workbench includes Original and Minimized views, a textual graph, state selection, action stepping, trace history/playback, Safety/Progress/assertion checks, explicit named local saves, FSP source import/export, and bounded large-graph/trace presentation. It does not yet implement the accepted production Worker, LSP, Determinized view, or synchronized component-animation architecture.

## Example inventory

All current examples are independently written, self-contained sources in `prototype/workbench.js` lines 15–74.

| ID | Title | Current teaching role |
|---|---|---|
| `signal` | Two-phase latch | Prefix, recursion, choice, and clean `END`. |
| `conditional` | Conditional channels | Parameters and `if`/`then`/`else` before composition. |
| `guards` | Guarded gauge | Guards that remove transitions outside a bounded domain. |
| `constant` | Constant-step accumulator | A named constant controlling indices and guards. |
| `range` | Ranged lift | Reusable finite domains and indexed actions. |
| `crew` | Replicated task crew | Three independently interleaved `forall` replicas. |
| `deadlock` | Abandoned resource | Shared `claim` followed by `STOP` and a shortest Safety witness. |
| `progress` | Unanswered poller | A closed retry cycle avoiding an explicit `answer` obligation. |
| `assertion` | Outstanding request | Fluent evolution and an FLTL prefix/cycle counterexample. |
| `minimal` | Equivalent branches | Observation-equivalence minimization of equivalent continuations. |

The current Outstanding request source starts `Outstanding` with `request`, clears it with `fulfil`, and permits a closed `defer` cycle after `discard`. It is a suitable assertion lesson. Its expected counterexample prefix is `request, discard`, followed by `defer`.

## Important content and semantic findings

1. The homepage hero's two-state/two-transition latch is a simplified source without the full example's `retire -> END` branch. The two representations must not share unqualified counts.
2. The Abandoned resource token says `property / ||`, but its source has no `property` declaration. Its lesson is implicit deadlock through `STOP` and composition.
3. The current Unanswered poller uses `answer -> END`. Under ADR 0003, both the retry cycle and the successful-`END` singleton are candidate terminal-SCC violations. That adds an advanced distinction to what is presented as a simple retry-cycle lesson.
4. The current prototype's default Progress fallback is one obligation per action, conflicting with ADR 0003's single aggregate alphabet obligation. Production content must describe the accepted aggregate behavior before execution.
5. The current generic Livelock control presents a tau-only cycle without the ADR 0003 derived-diagnostic qualification. It has no guide lesson.
6. Determinization and synchronized component animation have no current workbench journey. Primary checks run on Original, which is consistent with ADR 0003.
7. Example-specific badges and claims are not all asserted by the browser suite. In particular, the crew's eight-state claim, built-in deadlock/progress outcomes, and Equivalent branches' semantic reduction need explicit fixtures.
8. The guide acceptance control can select a generic Open workbench link instead of an actual guide example, leaving example deep-link behavior unverified.

For the introductory Progress lesson, the accepted revision is:

```fsp
POLLER = (ask -> DECIDE),
DECIDE = (ignore -> LOOP
         |answer -> DECIDE),
LOOP = (retry -> LOOP).

progress ANSWER = {answer}
```

This leaves the retry loop as the clear terminal-SCC violation, with prefix `ask, ignore` and cycle `retry`. Successful-`END` empty-terminal behavior belongs in a separate advanced example.

## Navigation and persistence findings

- Canonical routes are `#/`, `#/guide`, and `#/workbench`, but there is no example, target, or guide-section deep link. A fresh workbench always starts Two-phase latch.
- Homepage/guide example actions replace the current source immediately and automatically compile. Route changes retain in-memory state but do not save it.
- Only explicit Save locally persists name, source, target, and timestamp. Reloading does not restore the active draft; the learner must select a named saved model.
- Source export contains editor text only. Import accepts source text and resets target/results; it does not import AUT or a workbench session.
- Another tab can refresh the saved library, but there is no same-document conflict/revision workflow.

## Interaction and presentation findings

- Editing dims the old graph and labels graph/trace/verification as stale. This is useful continuity, but production must disable all current-result actions until successful recompilation.
- Selecting a state does not move the traversal cursor, a distinction worth preserving.
- Switching graph views currently clears the trace. ADR 0007 instead gives each graph an independent session so identities can never be replayed across graphs.
- Play advances existing trace history. Production must keep this distinct from automatic exploration, which remains deferred.
- Large graphs fall back to paged text and retain traversal/witness operations. This is the correct semantic distinction between rendering and analysis limits.
- The current renderer is custom layered SVG. Production replaces it with the accepted Dagre/Cytoscape adapter and stronger visual-legibility requirements.

## Accessibility findings

The prototype has a skip link, labelled controls, diagnostic associations, live status regions, textual state/trace readouts, and narrow-viewport stacking. It also has these gaps:

- primary navigation disappears at narrow widths without a compact replacement;
- route changes do not consistently move focus to the new main content;
- the editor captures every Tab/Shift+Tab without a documented keyboard escape;
- interactive SVG semantics and screen-reader discoverability are not validated;
- mobile navigation, keyboard-only completion, focus order, announcements, and reduced motion lack end-to-end coverage.

## Decision handoff

The accepted learning path, example revisions and new fixtures, source recovery, graph interaction and visual contract, verification presentation, and end-to-end scenarios are recorded in [ADR 0007](../adr/0007-example-to-workbench-journey.md). The existing prototype remains primary behavioral evidence; this inventory identifies which claims must not be copied uncritically.
