# ADR 0008: First-release acceptance gates

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Related decisions:** [ADR 0001](0001-first-release-fsp-language-coverage.md), [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md), [ADR 0003](0003-verification-checks-and-witnesses.md), [ADR 0004](0004-standalone-typescript-engine-contract.md), [ADR 0005](0005-first-release-fsp-language-server-capabilities.md), [ADR 0006](0006-browser-runtime-and-frontend-stack.md), [ADR 0007](0007-example-to-workbench-journey.md), [ADR 0009](0009-complete-fsp-and-editor-scope.md)
- **Evidence:** [First-release acceptance evidence baseline](../research/release-acceptance-baseline.md)

## Context

The current engine tests, nine prototype-browser workflows, and historical 193 successful Java comparisons establish a useful vertical slice. They do not prove the accepted production engine, LSP, two-Worker, deployment, learning, witness, accessibility, or visual-quality contracts. Four historical comparisons exceeded reference budgets, and no production performance baseline exists.

Release readiness therefore requires new requirement-linked evidence. Current prototype success and implementation constants are not release achievements, and performance cannot compensate for a semantic or public-contract failure.

## Decision

### 1. One immutable release candidate

A release candidate is one pinned commit and the artifacts produced from a clean checkout using the lockfile. Every mandatory gate refers to that commit and those artifacts. The release report records commit and artifact hashes, lockfile/dependency identity, fixture-manifest revision, commands, OS/hardware, Node, TypeScript, Chrome, Java/oracle versions, browser flags, limits, and results.

Known accepted-ADR gaps block release unless the scope is explicitly revised through the decision process. There are no informal waivers, hidden skips, disabled assertions, manual patches, or substitutions of development source for production artifacts. Expected diagnostics and deliberate semantic differences require explicit fixtures; crashes, unexpected unsupported results, stale publications, and partial success do not.

### 2. Complete, strict compatibility accounting

The versioned manifest classifies **98/98 classic files and 100% of discovered targets**. The historical **197 comparisons** are a non-shrinking baseline: 178 classic targets, seven MTSA targets, and 12 deep operations. Guided examples and all new ADR conformance fixtures are added. The current guided-fixture manifest contributes 21 graph comparisons, making the complete discovered census **218 comparisons**. Removing or relocating a baseline entry requires a documented manifest rationale and cannot be used to filter difficult cases to green.

Every entry has exactly one observed outcome: semantic match, expected unsupported, expected extended resource limit, source-hashed deliberate semantic difference, semantic mismatch, unexpected unsupported, reference error, or unclassified failure. A deliberate difference is limited to an explicitly documented oracle/ADR conflict, is excluded from the semantic-match numerator, and fails closed if its pinned source or observed graph counts change. The release requires:

- zero semantic mismatches, reference errors, unexpected unsupported results, unclassified entries, and silently skipped targets;
- zero resource limits in the release-core corpus;
- only predeclared, separately reported resource limits in the extended corpus, never included in the semantic-pass numerator;
- exact `unsupported-construct`, construct name, and source range for every deferred-but-valid construct, with no partial model, target list, graph, properties, or assertions;
- complete semantic graph, verdict, and independently validated witness comparisons under recorded options and assumptions.

The four historical over-budget cases must be named and freshly classified. They cannot be moved to the extended corpus merely to obtain a green release. Release-core membership includes all required independent grammar/semantic fixtures, guided examples, deep operations, and the agreed representative supported classic/MTSA targets; extended membership is an explicit scope decision.

All source files and targets are hashed. The Java image is digest-pinned, each fixture receives a fresh JVM, and the 120-second timeout applies per case rather than per batch. Strict accounting is the default release behavior.

### 3. Packed standalone-engine acceptance

The actual `npm pack` tarball is installed into isolated consumers. With zero failures, it must pass:

- TypeScript compilation against published root declarations;
- Node ESM compilation/model reuse, separate composition outcomes, transformations, checks, exports, traversal, synchronized animation, snapshots, limits, and cancellation;
- Chrome Worker execution with serializable values and no Java, DOM, network, or website dependency;
- public-root inspection showing that compiler internals and accidental exports are absent;
- inspection showing zero runtime dependencies and no Svelte, CodeMirror, Cytoscape, Node-only, or Worker-only engine requirement;
- deterministic identities, input immutability, atomic failures, stale-handle rejection, witness validation, JSON round trips, malformed/version rejection, and source/snapshot recovery;
- component-only animation when composition is inconclusive.

Repository-source imports and prototype behavior are not substitutes for packed-package evidence.

### 4. Production Pages and offline artifacts

The same release commit produces both production artifacts. The Pages suite serves the build beneath `/ltsa.ts/` and tests direct homepage, guide, example, and workbench deep links and reloads without rewrites. The offline suite opens the standalone HTML through `file://` with networking disabled and starts both classic Blob-backed Workers without a service worker or Java.

Both suites exercise the critical learner/analysis journeys and require zero uncaught browser exceptions, hosted-analysis calls, external runtime requests, missing assets, or external Worker dependencies. They cover source recovery, `.fsp`/`.lts` import and encoding fallback, real UTF-8 source downloads, provenance-checked JSON/AUT/DOT/witness exports, storage failure, and round trips. A successful development server or the current prototype is insufficient.

### 5. Requirement-linked functional and lifecycle evidence

Every ADR 0001–0007 requirement maps to automated evidence or an explicitly recorded manual gate. Code-coverage percentages are informational only. Current test counts are retained as baselines, not completeness targets.

Adversarial browser workflows cover rapid edits during pending operations, cancellation and analysis-Worker replacement, stale versions/generations, duplicate responses, malformed protocol messages, unknown handles, corrupted snapshots/witnesses, bounded queues, repeated navigation/reload/graph switching/branching/replay, storage failures, pathological input, and repeated reconstruction.

Every request settles exactly once, obsolete output is ignored, no unhandled rejection or partial success escapes, cancellation preserves inputs/sessions as specified, and recovery remains usable. Semantic limits produce structured failure or inconclusive results; valid violations already found remain conclusive, and unfinished obligations remain independently inconclusive.

### 6. Accessibility and graph-quality gates

The homepage, introduction, and workbench target **WCAG 2.2 AA** with no known A/AA failures in tested journeys. Automated scans have zero unresolved violations across primary and error/dialog/limit states. Manual and browser checks cover keyboard-only completion, compact navigation, editor Tab escape, focus visibility/order/management, names/announcements, contrast, 200% zoom/reflow, the 390×844 viewport, touch targets, reduced motion, and equivalent textual graph/trace operations.

Chrome accessibility-tree assertions and a documented manual Chrome/NVDA pass through the primary learner journey are mandatory. Automated scanning alone is insufficient.

Dagre/Cytoscape acceptance combines geometry/interaction assertions with human visual review. Fixtures require no unintended node overlaps, clipped/colliding labels, ambiguous parallel edges or loops, or unclear endpoints. State kinds and selection/traversal/witness/participant overlays remain distinguishable without color alone. Long labels, dense/wide/deep graphs, `tau`, desktop/narrow layouts, and renderer fallback are reviewed for legibility. Replay and overlay changes never invoke Dagre; semantic coordinates remain stable except for an explicit required reflow. Pixel-identical screenshots across Chrome versions are not required.

### 7. Measurement protocol and runtime envelope

Performance tests use production artifacts on a designated reference environment. The checked-in benchmark manifest records actual hardware, OS, power state, CPU/memory constraints, runtime patches, browser flags, artifact hash, fixture, cache state, and limits. Cold and warm results are separate.

Short interactive operations use at least 30 measured samples; warm operations use five warm-ups; cold startup uses at least ten separate runs. Reports include median, nearest-rank p95, maximum, and peak memory. Long operations use enough repetitions to expose variance. Test timeouts are not benchmark results.

Diagnostic processing excludes the fixed 150 ms debounce, which is also reported separately. Cached and cold language operations are distinguished. Editing responsiveness is measured during real concurrent analysis with input-to-paint and main-thread long-task observations.

The complete deterministic browser suite runs on the repository-pinned Chrome. If current stable Chrome differs, it also passes the critical smoke journeys. Packed-package functional suites run on the current and previous Node LTS releases; absolute Node performance gates use current LTS. Only Chrome is required for browser acceptance, while responsive Chrome viewports remain mandatory. Java is pinned for oracle execution only.

### 8. Compatibility and resource boundaries

Every numerical limit has below/at/above tests, with at-limit acceptance and above-limit structured behavior. Ordinary tests use small configured limits; default-boundary tests are included where practical. Inclusive semantics are explicit. Presentation preferences never change engine semantics, and engine-limit overrides are deliberate and recorded.

Initial release bounds are:

| Area | Required bound |
|---|---|
| Standalone engine defaults | 500,000 generated states, 500,000 transitions, and 500,000 tableau states per operation, with an independent 10,000,000-work-step defensive ceiling. These are defensive ceilings, not measured capacity promises. |
| Browser analysis profile | Displayed/default 100,000 states and 500,000 transitions per graph operation, including tableau exploration, plus the same independent 10,000,000-work-step ceiling. Transition and work limits are not derived from one another. Overrides are explicit and included in result provenance. |
| Recursive instantiation | Active depth/size 256, then a structured diagnostic. |
| Range expansion | At most 1,000,000 generated values, defined by `end - start + 1`; the current inclusive-span ambiguity is corrected. |
| Java oracle | At most 100,000 states/500,000 transitions, 1 GiB heap, and 120 seconds per case with consistent inclusive boundaries. |
| Automatic Dagre drawing | Up to 200 states/1,000 transitions. Larger current graphs retain bounded Text, traversal, checks, applicable animation, and exports. |
| Text/actions | 400 transition rows and 80 eligible-action entries per page; pagination never hides semantic alternatives. |
| Trace | 160 visible steps windowed around the cursor without discarding semantic history. |
| Traversal/witness history | 500,000 transitions per session; reaching the bound is explicit and never silently drops earlier history. |
| Progress presentation | 12 detailed certificate cards with total/remaining counts and complete results remaining exportable. |
| Source import | 2 MiB per file, visibly rejected above the bound without destroying current work. |
| Named models | 50 named models and 80-character names. The 51st new name is rejected explicitly; existing-model saves remain possible and no automatic eviction occurs. |
| Aggregate persistence | The browser's actual quota is the aggregate bound. Tests simulate quota−1/quota/quota+1 and require atomic failure, previous-save preservation, current-source retention, and export fallback. |

The standalone and browser profiles intentionally differ. Neither environment may describe its configured ceiling as a guaranteed responsive capacity.

### 9. Numerical production performance gates

The ordinary language fixture is at most 16 KiB/1,000 lines; the large fixture is 256 KiB/10,000 lines. The medium semantic fixture is `DiningPhilosophers.lts`, with 7,774 captured classic states and 34,240 transitions. The heavy Safety fixture is a designated valid 100,000-state/500,000-transition graph. The visual fixture has 200 states/1,000 transitions; textual fallback uses the existing 1100-range model.

| Measurement | Required gate |
|---|---|
| Ordinary completion/hover/definition | p95 ≤100 ms |
| Ordinary references | p95 ≤250 ms |
| Ordinary diagnostics | p95 ≤300 ms after the 150 ms debounce |
| Large completion/hover/definition | p95 ≤250 ms |
| Large references | p95 ≤750 ms |
| Large diagnostics | p95 ≤1,000 ms after debounce |
| Medium compile + Safety | p95 ≤2 seconds on current-LTS Node and ≤4 seconds in Chrome; peak memory ≤256 MiB |
| Heavy Safety graph | p95 ≤10 seconds; peak memory ≤512 MiB |
| Editing during heavy analysis | p95 input-to-paint ≤100 ms and zero analysis-attributable main-thread tasks over 100 ms |
| Forced analysis-Worker replacement | All affected requests settled and replacement ready within 1 second; language session intact |
| Cold desktop startup | p95 ≤2 seconds to usable selected-view shell |
| 4× CPU-throttled startup | p95 ≤4 seconds, reported as emulation rather than physical-device evidence |
| Initial Pages assets | ≤1 MiB gzip for JS/CSS/fonts required by the selected view |
| Standalone HTML | ≤5 MiB uncompressed, including fonts and Worker source |
| Full Dagre layout | p95 ≤500 ms for the 200-state/1,000-transition fixture |
| Traversal/replay overlay | p95 ≤50 ms and zero automatic re-layouts |
| 1100-range textual fallback | Visible within 1 second with no semantic truncation |
| Lifecycle soak | After warm-up, 100 edit/analyze/cancel/restart cycles, and forced GC: retained-heap growth ≤16 MiB or 10% of post-warm-up baseline, whichever is larger; no surplus live Workers |

These are accepted production targets, not claims about the current implementation. A missed gate requires optimization or an explicit evidence-backed decision revision; deleting the measurement is not a remedy.

### 10. Learning and local round-trip gates

Every homepage/guide/example link is exercised through its real deep link and asserts example identity, target, and validated advertised outcome. All curated lesson metadata, witness families, graph transformations, independent sessions, component participants, keyboard/mobile interactions, and corrected Progress examples are covered.

Round trips assert exact source bytes for UTF-8 `.fsp`, UTF-8 `.lts`, and ISO-8859-1 `.lts` fallback, including non-BMP text and invalid/uncompiled source export. Real downloads are inspected. Named-model and active-draft recovery preserve the required target/provenance; storage denial/quota and multi-tab conflicts never silently lose current source. Graph and witness exports require matching current identities and assumptions.

### 11. Release workflow and report

Pull requests retain fast engine, package, language, and production-browser checks. A release-candidate workflow runs the complete strict compatibility census, both Node LTS package suites, pinned-Chrome production suites, current-Chrome smoke, lifecycle soak, accessibility scans, benchmarks, and artifact inspection. Externally sourced classic inputs remain external unless redistribution rights are established; missing or altered hashes fail the job.

GitHub Pages is not a successful release until all mandatory pre-deployment gates pass and the deployed `/ltsa.ts/` URL passes post-deployment smoke. A failed post-deployment gate marks the release failed and requires correction or rollback. Manual Dagre and Chrome/NVDA reviews identify the same artifact hashes.

The retained machine-readable report distinguishes semantic matches, expected unsupported cases, extended resource limits, mismatches, and reference errors. It publishes support/limitations, benchmark data, reproduction instructions, and all manual evidence without describing the longer-term complete-V3.0 destination as already achieved.

## Consequences

- Existing prototype and compatibility evidence remains useful but is not a release-ready result.
- Compatibility needs an audited manifest, strict outcome accounting, complete certificate validation, per-source hashes, fresh-JVM isolation, and release-core/extended scope that cannot be manipulated for a pass count.
- The packed engine, production frontend, language/analysis Workers, learning journeys, accessibility, and visual quality all require new acceptance suites.
- Every accepted ADR requirement needs traceable evidence; known semantic gaps must be implemented or explicitly decided out of scope.
- Resource ceilings and browser profiles need boundary tests and honest incomplete outcomes rather than implied capacity guarantees.
- Benchmark infrastructure must establish actual production measurements against the accepted numerical targets on a recorded environment.
- Named-model overflow and storage-quota behavior require explicit non-evicting UX and atomic persistence.
- Strict mandatory gates, deployed-site smoke, and retained reports become part of the release workflow, not optional follow-up checks.

## Evidence update: standalone-engine vertical slice (2026-12-08)

Fresh development evidence was collected at code revision `732c54c8d74b2d9be1379182a3f513bae35b7f10`. This is incremental evidence for the standalone-engine and compatibility work, **not an immutable release-candidate report or release approval**.

| Command | Fresh result | Evidence boundary |
|---|---|---|
| `npm test` | 44/44 engine and public-interface tests passed. | Includes resource outcomes, exact graph-bound certificates, and sparse/permuted opaque state and transition IDs across transformations, checks, exports, and witness/session replay. |
| `npm run test:package` | The actual tarball passed isolated strict TypeScript and Node ESM consumers under current LTS **Node 24.23.0** and previous LTS **Node 22.23.5**, plus an offline `file://` Chrome Blob Worker consumer in each run. | Verifies root declarations, rejected internal imports, deterministic model reuse, all check families, independently validated witnesses, synchronized animation after component-only/composition-limited compilation, snapshots, exports, limits, cancellation, and atomicity. The Worker has no DOM or Java and runs with network/dynamic-script APIs disabled; its bundle contains the installed package and consumer adapter, not repository `src` or prototype code. This is one engine Worker acceptance fixture, not the production two-Worker architecture. |
| `npm run test:web` | 9/9 Chrome workflows passed. | Remains main-thread prototype evidence only; it does not satisfy the production Pages, Svelte/LSP, accessibility, rendering-quality, or lifecycle gates. |
| `LTSA_DOCKER=1 npm run test:compat` | **149 semantic matches, 44 expected unsupported, 4 reference-budget limits, 0 mismatches, and 0 reference errors across 197 comparisons.** | Expected unsupported entries remain explicit deferred valid-`menu` cases and are not semantic passes. The four limits are `chapter11_lts/AbstractPrimes.lts:APRIMES` (graph), `chapter13_lts/readwritepriorimpl.lts:RWPRIORMON` (graph), `chapter9_lts/GolfClubBounded.lts:GOLFCLUB` (graph), and `chapter9_lts/GolfClubBounded.lts:ProgressCheck` (graph); they are excluded from the match numerator and are not release-core waivers. The current runner still does not by itself establish every fresh-JVM, per-source-hash, and strict-release-manifest requirement above. |

Subsequent strict-accounting work merged the 21 formerly separate deferred/guided cases into the same pinned-Docker, fresh-JVM, 120-second-per-case JSON census. A focused guided-only smoke produced 21 semantic matches with all 218 identities discovered and `completeCensus: false`; it is not a refreshed full-census result. The remaining full command and report requirements are recorded in [strict compatibility accounting](../research/compatibility-strict-accounting.md).

The engine deliberately minimizes by weak bisimulation while retaining exact `normal`/`end`/`error` state-kind observations. It does not reproduce classic's documented lossy minimization behavior; the independent branching discrepancy remains recorded in the [classic Java reference baseline](../research/classic-java-ltsa-reference-baseline.md). Aggregate zero-mismatch accounting must not hide either that semantic difference or the explicitly unsupported and resource-limited entries.

Production frontend/Pages artifacts, LSP and two-Worker lifecycle evidence, accessibility and visual review, complete numerical resource boundaries, benchmarks, and deployed smoke remain mandatory open gates.
