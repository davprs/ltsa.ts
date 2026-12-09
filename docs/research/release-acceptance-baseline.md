# First-release acceptance evidence baseline

- **Research for:** [ltsa.ts#11](https://github.com/davprs/ltsa.ts/issues/11)
- **Parent map:** [ltsa.ts#1](https://github.com/davprs/ltsa.ts/issues/1)
- **Evidence snapshot:** 2026-12-08, commit `81f124d2d3c3ad0efcd5f99c4bb391bc38453a14`
- **Status:** Read-only inventory complete. No build, generated-output test, browser test, or compatibility run was performed by this inventory.

## Current evidence is a vertical slice

The repository has useful engine, prototype-browser, and Java differential evidence, but its current green commands do not establish the accepted ADR 0001–0007 production contracts.

| Existing command or evidence | Observed proof | Important boundary |
|---|---|---|
| `npm test` | Builds and runs 12 engine tests plus two package-name public-entry tests. | It does not install an `npm pack` tarball, compile an isolated TypeScript consumer, or run a Chrome Worker consumer. |
| `npm run test:web` | Builds the prototype and runs nine Puppeteer workflows through `file://`. | It tests the vanilla main-thread prototype, not Svelte, CodeMirror/LSP, two Workers, Cytoscape, or the Pages base path. |
| `npm run test:compat` | Compares graphs and selected Safety, Progress, and LTL behavior with classic V3.0. | It is not a strict-by-default release job and lacks the complete manifest, expected-unsupported accounting, independent certificate validation, and fresh-JVM-per-fixture isolation. |
| PR #12 historical report | 14/14 unit/public tests, 9/9 browser tests, and 193 semantic passes with four over budget and zero reference errors among 197 comparisons. | This is historical rather than fresh release evidence; limited comparisons are not semantic passes. |

The two current public-entry tests import through the repository's own `exports` mapping and existing `dist`. They do not prove that the packed payload is sufficient for external consumers.

## Compatibility census and oracle gaps

The unchanged classic distribution contains 98 `.lts` models. The historical unfiltered runner structure reconciles to:

- 178 classic-discovered target entries;
- seven MTSA target entries from five hash-pinned files;
- 12 deep operations: one minimization, three Safety, three Progress, and five LTL operations;
- 197 total comparisons, of which 193 passed semantically and four exceeded reference budgets.

The 178 count is derived from the historical total and the static runner structure, not a fresh corpus discovery. Every source/target must therefore be enumerated and hashed by the release manifest rather than inferred from this arithmetic.

The comparator currently checks graph counts, sorted visible alphabet, initial-state correspondence, and strong bisimulation independently of state numbering. Safety compares verdict/kind, shortest length, and replayable transitions. Progress and LTL comparisons and witness checks are useful but do not yet independently prove every terminal-SCC, closed-walk, fluent-valuation, terminal-stuttering, graph-identity, or assumption requirement.

The runner currently:

- discovers targets with a regular expression rather than a checked-in audited manifest;
- batches ten requests into one Java process with a 120-second batch timeout;
- initializes the classic symbol table once per process rather than following the research recommendation of a fresh JVM per fixture;
- hashes the JAR and MTSA sources but not every classic source at run time;
- has no `expectedUnsupported` outcome;
- treats limited cases as failures only when `LTSA_STRICT=1`.

The mutable `eclipse-temurin:8-jdk` tag also needs a digest-pinned release identity. Captured reference observations used Temurin `1.8.0_514-b01`.

## Existing numerical bounds are not capacity evidence

| Area | Observed current bound |
|---|---|
| General graph expansion, composition, determinization, and FLTL tableau | 500,000 states in separate implementation paths; no general demonstrated memory/time capacity. |
| Recursive instantiation | Active depth/size 256. |
| Range expansion | Rejects `end - start > 1,000,000`; inclusive iteration means this is a numeric-span check, not exactly one million generated values. |
| Java reference | 100,000 states, 500,000 transitions, 1 GiB heap, and 120 seconds per ten-case batch. Status and final-graph checks also differ on inclusive boundary comparisons. |
| Prototype import | 2 MiB. |
| Prototype saved library | 50 models; names up to 80 characters. Excess models are silently sliced, which is unacceptable production eviction behavior. |
| Prototype SVG | 80 states, 280 transitions, at most 14 layers and ten states per layer before textual fallback. |
| Prototype text/trace/actions | 400 textual transitions per page, 160 visible trace steps, and 80 outgoing-action chips. |
| Prototype Progress display | 12 detailed violations with a count of remaining results. |

Safety and Progress currently have no independent cancellation/search-limit result. General transition, memory, wall-clock, and cancellation options are absent from the current root API. A configured state ceiling therefore cannot be interpreted as a guarantee that the browser can compile, clone, serialize, or draw that graph.

There is no tracked benchmark script or performance command. Existing browser timeouts of 30 and 15 seconds are test timeouts, not measured latency budgets. The only pre-existing responsiveness targets are ADR 0005's editing values.

## Browser and deployment evidence gaps

The current nine browser tests cover basic navigation, all ten examples compiling, drawing/minimization/simulation, stale diagnostics, selected checks and witnesses, named save/import/export, a 390×844 viewport, and bounded rendering for an 1100-range model.

They do not establish:

- the production Pages build beneath `/ltsa.ts/` or a post-deployment smoke test;
- the Svelte/CodeMirror/LSP/two-Worker/Cytoscape architecture;
- all external request schemes, launched-browser version assertions, real downloaded bytes, or ISO-8859-1 fallback;
- active-draft recovery, storage denial/quota, multi-tab conflicts, or semantic graph/witness exports;
- keyboard-only completion, compact mobile navigation, focus management, announcements, touch targets, reduced motion, accessibility scans, or assistive-technology review;
- Dagre geometry, label legibility, replay stability, layout latency, or memory behavior.

The Pages workflow currently runs `npm test && npm run test:web` and deploys the prototype. Compatibility, packed-package, production-Worker, benchmark, accessibility, and complete ADR-conformance jobs are not deployment gates.

## Accepted-contract implementation gaps

The current source still has the explicit gaps recorded by the ADRs, including:

- discarded `menu`, incomplete stable diagnostics/unsupported handling, and no complete compatibility manifest;
- minimization's tau-removal prepass, no public versioned graph/export/session API, and no synchronized component animation;
- per-action default Progress, skipped empty terminals, incomplete certificates, and overstated generic Livelock/Starvation naming;
- coupled compile/LTS success, accidental internal exports, and missing model/session/limit/cancellation/snapshot contracts;
- no recovering language service or browser LSP;
- no production frontend, two-Worker runtime, or deployment artifacts;
- incomplete guided deep links, transformations, component animation, recovery, accessibility, and visual-quality evidence.

These are required implementation work, not failures of the existing prototype tests and not optional release polish.

## Benchmark fixtures and environment evidence

The initial reference environment can use the repository's Node 24 and Chrome `158.0.8127.91` evidence, with exact release patches recorded. The designated Linux x64 benchmark environment must pin and report its actual CPU/memory profile rather than relying on a floating CI label; no hardware capacity is inferred from the current evidence.

Useful benchmark fixtures are:

- all ten current examples plus the versioned ADR 0005 language fixture for ordinary behavior;
- a 16-KiB/1,000-line ordinary document and a 256-KiB/10,000-line large document;
- `DiningPhilosophers.lts`, whose captured classic graph has 7,774 states and 34,240 transitions;
- a designated 100,000-state/500,000-transition Safety graph;
- a 200-state/1,000-transition visual fixture and the existing 1100-range textual-fallback model.

The resulting thresholds and release decision rule are recorded in [ADR 0008](../adr/0008-first-release-acceptance-gates.md). They are accepted targets for the production implementation, not claims about current capability.
