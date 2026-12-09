# Glossary

## Classic LTSA V3.0

The hash-pinned standalone Java LTSA V3.0 distribution used as the compatibility oracle. Later mirrors, extensions, plugins, and timed variants are not implicitly part of this reference. See [Classic Java LTSA reference baseline](docs/research/classic-java-ltsa-reference-baseline.md).

## FSP

Finite State Processes, the source language compiled into labelled transition systems. `.fsp` and historical `.lts` suffixes select the same grammar; the suffix is not a semantic dialect marker.

## LTS

A labelled transition system generated from FSP. Its observable compatibility surface includes the initial state, state kinds, alphabet, and action-labelled transition relation—not browser layout or classic window coordinates.

## Target

The named process or composition selected for compilation. Fixture identity includes the target and relevant oracle options. Without an explicit target, the first release selects the first composition in source order, or the first process if no composition exists.

## `STOP`, `ERROR`, and `END`

`STOP` is a state with no outgoing transitions, `ERROR` is an explicit error state, and sequential `END` marks successful termination. They are distinct language behaviors and must not be collapsed into a generic terminal state.

## `tau`

The internal action produced by hiding and other internal behavior. It is not an ordinary visible action and does not participate in shared-action synchronization as a visible label.

## First-release language core

The mandatory finite-state subset defined in [ADR 0001](docs/adr/0001-first-release-fsp-language-coverage.md): the classic process/expression/composition core, verification declarations, and the `minimal`, `deterministic`, and `compose` directives. It is broader than the constructs used by the introductory lessons.

## Full V3.0 language support

The long-term destination of implementing the complete documented standalone V3.0 FSP language and source-level semantics. Passing the 98 distributed models is necessary evidence but not sufficient proof. Pixel-identical UI, SceneBeans itself, later variants, plugins, and timed extensions are outside this term.

## Supported construct

A classic source construct whose accepted syntax and observable behavior are inside the active support boundary and covered by compatibility evidence. Parser recognition alone does not make a construct supported.

## Valid-but-unsupported FSP

Source that is valid classic FSP but uses a construct outside the active support boundary. It must produce an `unsupported-construct` diagnostic, not a generic syntax error, a partial result, or a silently ignored declaration.

## `unsupported-construct` diagnostic

A deterministic error containing the stable code `unsupported-construct`, the deferred construct's name, and a source range. Compilation returns no partial LTS, targets, properties, or assertions.

## Semantic parity

Agreement with classic V3.0 on defined source-level behavior: finite expression evaluation, alphabets, transition relations, state distinctions, verdicts, and valid witnesses as applicable. Arbitrary state numbering, presentation, and one particular witness among equivalent alternatives are not inherently parity requirements.

## Bug-for-bug parity

Reproduction of a reference implementation's crashes, hangs, arbitrary fallback behavior, or host-dependent UI behavior. This is explicitly excluded from the compatibility goal; such cases receive deterministic diagnostics or documented limits.

## Self-contained source file

An FSP input that requires no external `import` resolution. This is the first-release file boundary. Both `.fsp` and `.lts` files can be self-contained.

## Compatibility fixture manifest

The versioned inventory connecting exact source bytes, target, options, oracle observations, and compatibility outcomes. It combines independently authored microfixtures, the external 98-model corpus, deep representative comparisons, and the full-parity expansion inventory.

## Semantic match

A manifest outcome in which the TypeScript result agrees with the classic oracle on the required observable behavior for an in-scope fixture.

## Expected unsupported

A manifest outcome in which classic V3.0 accepts a deferred construct and the TypeScript implementation reports the expected `unsupported-construct` diagnostic. This validates honest boundary handling but is not evidence of construct support.

## Resource/reference limit

A manifest outcome in which exploration or the Java oracle exceeds an explicit state, transition, memory, or time budget. It is neither a semantic pass nor a semantic mismatch and must remain visible in compatibility reporting.

## Release-core and extended corpus

The **release-core corpus** is the required representative semantic evidence and must complete without resource limits. The **extended corpus** retains the complete census and predeclared stress cases; its limits remain visible and never count as semantic passes. Moving a baseline entry between them requires an explicit scope rationale.

## Release candidate

One immutable commit and its clean-checkout production artifacts undergoing the complete acceptance matrix. Every mandatory result and manual review identifies the same candidate; later changes require new evidence.

## Strict compatibility accounting

The requirement that every manifest entry has exactly one classified observed outcome, with no silent target discovery omissions, skipped cases, or limited results included in the semantic-pass count.

## Reference environment

The designated, recorded hardware and runtime configuration on which absolute performance gates are evaluated. Measurements from another environment remain evidence but cannot silently waive a reference-environment failure.

## Original LTS

The immutable, reachable graph produced directly by compilation and composition before an explicit Minimise or determinization transformation. **Original** restores this retained value; it does not invert another transformation.

## Observation equivalence

Milner's weak-bisimulation equivalence, accounting for internal `tau` behavior and nondeterministic observable futures. It is the required equivalence for Minimise. A smaller transition count alone does not demonstrate observation equivalence. See [ADR 0002](docs/adr/0002-lts-graph-operations-traversal-and-visualization.md).

## Lossy reduction

A graph reduction, such as classic tau-chain reduction, that does not preserve observation equivalence. It must be named and documented separately and must never run invisibly inside Minimise.

## Determinization

Subset construction over visible actions with `tau` treated as epsilon. The result has at most one successor per state and visible action while preserving visible-action language and explicit error, deadlock, and termination behavior. Determinization is not Minimise.

## Maximise

No classic V3.0 graph operation by this name exists. Restoring an **Original LTS** is view selection over a retained immutable value, not an inverse transformation called Maximise.

## Atomic graph operation

An operation that either returns a complete valid output graph or reports an explicit diagnostic/limit error. It never mutates its input and never returns a partial graph as a successful result.

## Graph traversal

An engine session over one LTS that exposes current and initial states, enabled transitions, visited states, last transition, and a history cursor. It supports reset, transition-specific stepping, back, forward, branching, and validated witness loading. The workbench calls this interaction **Explore graph**.

## Synchronized component animation

Classic-style interactive execution over the component LTSs of a composition, without requiring exhaustive construction of the composed LTS. Shared actions update all required participants; independent actions update only their participants. The workbench exposes this interaction as **Graph & trace → Component animation**; it is distinct from **Composed graph → Explore graph**, which steps through an already-composed graph.

## Automatic Run

Automatic selection and execution of uncontrolled animation actions. It is distinct from manual stepping and from playback of an existing witness. Automatic Run is deferred until its reproducible selection policy and `menu` interaction are defined.

## Renderer-neutral graph document

The versioned JSON-compatible graph representation containing semantic nodes, edges, initial state, state kinds, alphabet, and name. It has no required coordinates or renderer objects and can be adapted to different visualization libraries.

## Traversal overlay

Presentation-independent animation state layered over a graph document: current state or component states, visited states, last transition, and participating components. The overlay changes during traversal without mutating the underlying graph.

## AUT

The Aldebaran graph interchange format used for classic-compatible export. AUT export preserves semantic graph information; arbitrary whitespace and state renumbering are not compatibility requirements.

## DOT

A presentation-oriented graph diagram interchange format. DOT export may feed Graphviz or another renderer, but DOT layout and textual formatting are not the LTS semantic oracle.

## Satisfied, violation, and inconclusive

The three verification verdicts. **Satisfied** requires exhaustive checking under the recorded assumptions; **violation** requires a valid counterexample certificate; **inconclusive** means a limit, cancellation, unsupported mode, or incomplete search prevented a conclusive result. Incomplete exploration is never reported as safe. See [ADR 0003](docs/adr/0003-verification-checks-and-witnesses.md).

## Safety

A breadth-first check for a shortest reachable trace to an explicit `ERROR` or a normal deadlocked state. Successful `END` is not a Safety deadlock.

## Progress obligation

A named set of actions, at least one of which must occur in a fair infinite execution. Parameterized declarations expand into distinct obligations. Without declarations, classic V3.0 uses one default obligation containing the whole target alphabet.

## Fair Choice

The classic fairness assumption: if a choice over a set of transitions is executed infinitely often, every transition in that set is executed infinitely often. Progress always uses Fair Choice; LTL records whether it is enabled; derived cycle inspections make no such assumption by default.

## Terminal strongly connected component

A strongly connected component with no transition leaving it. Classic Progress examines these terminal SCCs rather than treating every reachable cycle as a fair-progress violation. Singleton `STOP`, deadlock, and successful-`END` states are included.

## Terminal-set witness

A Progress certificate identifying a terminal SCC, its states and actions, a shortest prefix, and a closed walk. A nonempty closed walk covers every SCC transition to demonstrate Fair Choice. A zero-edge terminal state has an explicitly empty cycle.

## Lasso

An infinite-execution counterexample represented by a finite prefix followed by a nonempty repeatable cycle. LTL witnesses may use a lasso or an explicit terminal-stuttering representation.

## Terminal stuttering

An assertion counterexample that remains in a terminal state and repeats its final valuation indefinitely. It is distinct from a Progress empty-terminal witness, although both require explicit handling rather than a fabricated transition.

## Witness certificate

A JSON-compatible, independently replayable witness containing graph identity, assumptions, contiguous model transitions, witness kind, and any SCC or valuation evidence required by its check. Certificates are validated before traversal or animation loads them.

## Witness provenance

The exact graph and analysis options to which a witness belongs. Minimized or determinized witnesses use their input graph's state IDs and are not automatically replayed against the original LTS.

## Potential internal-action cycle

A derived diagnostic consisting of a reachable tau-only closed walk with no default fairness assumption. It records visible exits and is not automatically a fair-choice livelock.

## Action-avoiding execution

A derived diagnostic consisting of a reachable closed walk that avoids a requested action set. Alone it does not prove Fair Choice, infinite enablement, or model-level starvation.

## Standalone engine

The dependency-free typed ES module that compiles FSP and provides graph operations, checks, witnesses, traversal, and animation in Node.js or Chrome without Java, the workbench, DOM, filesystem, or network. Workers, language tooling, and visualization are adapters to this module. See [ADR 0004](docs/adr/0004-standalone-typescript-engine-contract.md).

## CompiledModel

The immutable, reusable result of successful source and component compilation. It retains source and target identity, available targets, component LTSs, source-bound progress and assertion declarations, warnings, and the metadata required for synchronized component animation. It is a runtime value, not a JSON persistence format.

## Composition outcome

The explicit result of attempting to generate a CompiledModel's original composed LTS. It distinguishes completed generation, deliberate component-only compilation, and inconclusive generation caused by a limit, cancellation, or incomplete exploration. Successful source compilation can therefore coexist with an unavailable original LTS, but never with a partial LTS presented as complete.

## Operation result

A discriminated engine result containing either a complete value or structured diagnostics. Transformations and exports use operation results for expected failures and limits. Verification instead uses satisfied, violation, and inconclusive because a property violation is a completed analysis, not an operation failure.

## Structured diagnostic

A JSON-compatible diagnostic with a stable code, severity, message, and source-span field. Source spans use zero-based UTF-16 offsets and lengths; operation-level failures use an explicit null span. Expected compatibility and resource outcomes are diagnostics rather than arbitrary exceptions.

## Session snapshot

A versioned JSON-compatible representation of traversal or synchronized-animation state, including semantic graph/component/transition identities, history cursor, and overlay data. It is validated before restoration. A snapshot is distinct from the live independent session object that produces it.

## Document schema version

The explicit identifier and integer version of a persisted graph, witness, snapshot, or related public document. Readers reject unsupported versions and malformed references. Compatible additive changes retain the version; breaking changes require a new one.

## Graph identity

A deterministic content-derived identifier for the behaviorally relevant graph payload, used by results, witnesses, and snapshots. Display names and provenance remain separate. State and transition identifiers are deterministic integers local to a graph and are treated as opaque references by consumers.

## Cooperative cancellation

Host-neutral cancellation through a `shouldCancel()` callback polled at safe engine checkpoints. Cancellation cannot produce a partial graph or witness. Timers, `AbortSignal`, and Worker termination remain adapter concerns rather than core dependencies.

## Language service

The environment-neutral FSP parsing, validation, symbol, completion, hover, navigation, and document-update implementation shared by language-server adapters. It is distinct from the LSP transport and from exhaustive graph generation or verification. See [ADR 0005](docs/adr/0005-first-release-fsp-language-server-capabilities.md).

## Lightweight editing analysis

The language-service tier used for diagnostics and interactive editor requests. It analyzes the whole current document without exhaustive composition, graph transformation, model checking, or automatic animation. Tooling failure in this tier is not a verification verdict.

## Safe error recovery

Parser recovery at a declaration or statement boundary where further diagnostics remain trustworthy. It permits multiple independent errors without fabricated cascades; an unrecoverable incomplete construct may instead produce one precise fatal diagnostic.

## Full-document synchronization

The first-release LSP update mode in which every `didChange` sends the complete current document and a monotonically increasing version. It avoids incremental range-update ambiguity and does not imply that every request performs exhaustive analysis.

## Document version and server generation

The two identities used to reject obsolete language results. A document version identifies one state of an open URI; a server generation identifies one initialized Worker/connection lifecycle. Results from either an older version or an older generation are stale.

## Stale language result

A diagnostic or position-based response computed from text or a server lifecycle that is no longer current. It must be cancelled or ignored and can never clear, overwrite, or insert into newer editor state. Cancellation alone is not a substitute for this check.

## Diagnostic debounce

A short delay after the latest edit before publishing language diagnostics, initially 150 ms. Debouncing coalesces continuous typing and prevents an unbounded queue of obsolete analyses; it does not delay explicit compilation or verification commands.

## Language-server conformance fixture

The shared versioned FSP/LSP scenarios used by environment-neutral handler tests, editor-candidate comparison, and Chrome acceptance. It covers feature behavior, Unicode and line endings, rapid updates, stale responses, lifecycle recovery, independent documents, offline/static deployment, and proof that editing does not trigger exhaustive analysis.

## Static Pages build

The normal static deployment of the homepage, introduction, and workbench beneath the GitHub Pages project base path. It uses relative assets and hash navigation without server rewrites or hosted analysis. See [ADR 0006](docs/adr/0006-browser-runtime-and-frontend-stack.md).

## Standalone offline HTML

The self-contained `file://` distribution of the same application, with code, styles, fonts, and classic Worker bundles embedded locally. Blob-backed Workers replace external Worker files, and no service worker or network access is required.

## Runtime controller

The explicit owner of a browser Worker, its request queue, generation, cancellation, model/session handles, and recovery. Svelte stores hold serializable UI/document state; runtime controllers do not expose live Worker objects as reactive framework state.

## Language Worker and analysis Worker

The two dedicated execution contexts separated by responsibility. The **language Worker** hosts standard LSP and lightweight document analysis; the **analysis Worker** owns CompiledModels and performs composition, transformations, checks, exports, traversal, and synchronized animation. Forced cancellation may restart only the analysis Worker, preserving the language session.

## Analysis protocol

The versioned JSON-compatible request/response contract between the workbench and analysis Worker. It is distinct from LSP and carries request, generation, document, target, operation, and result/diagnostic identities. It never transports internal CompiledModel or live-session objects.

## Runtime generation and handle

A generation identifies one analysis-Worker lifecycle. A generation-scoped `modelId` or `sessionId` is an opaque reference to a runtime object retained inside that Worker. Restart invalidates all old handles, requiring source recompilation and explicit snapshot restoration.

## Renderer adapter

The translation layer from a renderer-neutral graph document and traversal overlay to Cytoscape/Dagre elements and styling. Coordinates and viewport state remain local to this adapter and never affect graph identity or verification semantics.

## Source-centered persistence

The browser-storage policy in which named source documents, targets, and settings are the durable truth. Generated graphs, internal models, caches, and live Worker state are reconstructed rather than becoming required persistence formats; import/export remains available when storage fails.

## Guided example

An immutable, versioned FSP model with a learning goal, prerequisites, target, suggested experiment, validated expected outcome, and next step. Homepage, introduction, and workbench links identify the same guided example rather than maintaining separate source copies.

## Example draft

Learner-owned source derived from a guided example while retaining its example identity and revision. Editing or resetting the draft never changes the guided example or another named model.

## Outdated analysis

A graph, verdict, witness, traversal session, or export candidate computed from source or a target other than the active document's current values. It may remain visible with explicit provenance, but it is not current semantic evidence.

## Graph view

One selected semantic graph—Original, Minimized, or Determinized—with its own graph identity and traversal session. Graph versus Text is a presentation choice within a graph view, not another semantic transformation.

## Semantic export

A JSON, AUT, DOT, or witness-certificate export whose identity and assumptions match a current successful graph or verification result. Source export is deliberately separate and remains available for invalid or uncompiled text.
