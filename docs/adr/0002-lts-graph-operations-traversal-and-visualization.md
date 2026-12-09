# ADR 0002: LTS graph operations, traversal, animation, and visualization boundary

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Define first-release LTS graph operations](https://github.com/davprs/ltsa.ts/issues/5)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Language boundary:** [ADR 0001: First-release FSP language coverage and classic V3.0 parity roadmap](0001-first-release-fsp-language-coverage.md)
- **Compatibility evidence:** [Classic Java LTSA reference baseline](../research/classic-java-ltsa-reference-baseline.md)

## Context

The standalone engine must define which graph-producing and graph-changing operations it guarantees. Classic V3.0 documents Minimise as Milner's observation equivalence, while its optional tau-chain reduction explicitly does not preserve observational equivalence. Classic has no separate Maximise operation. Its Run command animates component LTSs rather than the composed LTS, allowing exploration when exhaustive composition is impractical.

The recovered TypeScript engine provides graph compilation, minimization, and determinization, while the workbench steps through an already-composed graph. Those are useful foundations, but they do not by themselves prove strict observation-equivalence minimization or classic component animation. The visualization library is intentionally undecided; graph semantics must not depend on SVG, DOM, canvas, or a renderer-specific layout model.

## Decision

### 1. Required operation boundary

The first release provides these engine-level capabilities:

- compile and compose FSP into an original reachable LTS;
- minimize an existing LTS;
- determinize an existing LTS;
- traverse any LTS interactively;
- animate the component LTSs of a composition with classic synchronization semantics;
- inspect textual alphabets and transitions;
- export renderer-neutral graph data, AUT, and DOT.

Source-level composition, relabelling, hiding, interfaces, and priority remain compiler behavior; separate general-purpose graph APIs for each are not required in the first release. Browser layout and drawing are visualization concerns, not graph semantics.

### 2. Minimization means observation equivalence

`minimize(lts)` reduces modulo **Milner observation equivalence / weak bisimulation**, explicitly accounting for internal `tau` actions and nondeterminism.

It preserves the initial state's observable behavior and the distinct meanings of `ERROR`, successful `END`, deadlock, and alphabet extensions. State numbering and transition counts need not be preserved. The result is semantically minimal under the specified equivalence, not merely smaller by a syntactic heuristic.

Tau-chain reduction or any other transformation that does not preserve observation equivalence must be separately named and documented as lossy. It must never be an invisible preprocessing step inside `minimize()`. The current TypeScript tau-removal prepass is a compatibility gap until it is proven equivalent or replaced.

The `minimal` source directive and the Minimise operation share the same semantic contract but remain distinct entry points.

### 3. Determinization is a distinct transformation

`determinize(lts)` performs subset construction over visible actions, treating `tau` as epsilon. The result has at most one outgoing transition for each `(state, visible action)` pair.

Determinization preserves reachable visible-action language and explicit error, deadlock, and termination behavior. It is not observation-equivalence minimization. In particular, a subset containing both successful-termination and deadlocked alternatives must not be collapsed into successful termination. Exponential expansion ends in an explicit limit error rather than a partial graph.

### 4. Persistent graphs, Original, and no Maximise

The original compiled LTS is retained as an immutable value. Every transformation returns a new graph and never mutates its input.

There is no graph **Maximise** operation. An **Original** view restores the retained graph; it does not invert minimization or determinization. The workbench may offer Original, Minimized, and Determinized views without claiming that one is an inverse of another.

Every graph operation is atomic: it returns a complete valid graph or an explicit diagnostic/limit error, never a partial graph presented as success. Exact resource budgets remain runtime and acceptance decisions.

### 5. Generic graph traversal

Every LTS supports a traversal session exposing:

- initial and current states;
- enabled outgoing transitions;
- visited states and the last transition;
- history and its cursor.

A session supports reset, step, back, forward, and branching after moving back. A new step after back navigation truncates the old forward history. Loading a witness validates every transition and any cycle boundary before changing the session; invalid input is rejected atomically.

A step selects a transition identity, not merely an action label. When one action has several successor alternatives, callers can inspect and select each outcome. No hidden random choice is permitted. Internal `tau` alternatives remain inspectable and are recorded in history.

Witness playback is traversal of an existing trace, not automatic exploration.

### 6. Synchronized component animation

The first release also provides classic-style animation over the **component LTSs of a composition**, without requiring exhaustive construction of the composed LTS.

An animation session exposes each component's current state, eligible visible actions, participating components, the selected synchronized transition, resulting component states, shared history, and last action. Its transitions obey the same multiway synchronization, alphabets, hiding, relabelling, priority, deadlock, and termination rules as composition. Independent actions update only their participants; shared actions update every required participant.

Component animation must remain operational for a composition deliberately too large to generate exhaustively within the configured budget. A test must establish this without constructing the composed graph.

First-release animation exposes the DEFAULT target alphabet because `menu` is deferred by ADR 0001. Menu-restricted controls are added only with genuine `menu` support. Manual synchronized stepping, internal/uncontrolled single-stepping, history navigation, and witness playback are required. Classic automatic **Run** of uncontrolled actions is deferred until its selection policy and `menu` interaction are defined; any later implementation must record every chosen transition and use an explicit reproducible policy.

### 7. Renderer-neutral graph data and exports

The canonical visualization input is a versioned, JSON-compatible graph document containing the graph name, node IDs and kinds, initial node, action-labelled edges, and alphabet. It contains no required layout coordinates, SVG, HTML, DOM, or canvas objects.

The engine also provides:

- **AUT export** for classic interoperability, preserving the initial state, transition count, state count, actions, and terminal/error meaning;
- **DOT export** as presentation-oriented diagram interchange, without treating DOT layout or text as the semantic oracle;
- a separate **traversal overlay** containing current state or component states, visited states, last transition, and participating components.

Visualization adapters translate these values into Cytoscape, D3, Graphviz, or another renderer's input. Animation highlighting does not mutate the graph document. Renderer and frontend selection remains with [Choose the browser runtime and frontend stack](https://github.com/davprs/ltsa.ts/issues/9); the concrete learner journey remains with [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10).

AUT import, Supertrace, and lossy tau-chain reduction are deferred from the first-release operation set.

### 8. Required conformance evidence

The graph-operation manifest includes independently authored microfixtures and V3.0 oracle comparisons covering:

- strong-versus-weak-bisimulation distinctions, tau chains/cycles/branches, and cases where lossy reduction changes behavior;
- nondeterministic same-label transitions and branch structures that defeat simple signature merging;
- `ERROR`, deadlock, successful `END`, mixed `END`/`STOP` subsets, initial-state behavior, alphabet-only actions, unreachable states, and duplicate transitions;
- minimization and determinization idempotence, visible-language preservation, input immutability, and atomic limit behavior;
- AUT parseability and semantic round-tripping, plus DOT parseability as presentation interchange;
- classic minimization comparisons such as `Twobuff.lts`, with all reduction options recorded;
- classic `Switches.lts` animation observations, independent and multiway synchronization, repeated-action nondeterminism, internal steps, modifiers, deadlock, and termination;
- traversal reset/back/forward/branching, valid witness loading, atomic invalid-witness rejection, and current/visited/participant overlays;
- synchronized component animation on a system whose exhaustive composition exceeds the test budget.

State and transition counts alone are insufficient evidence of semantic equivalence.

## Consequences

- The current minimization implementation requires an audit and likely correction before it can claim the accepted contract.
- The current composed-graph simulator remains useful for generic traversal, but a separate component-based animation session is required for classic behavior and large-model exploration.
- Public graph, traversal, serialization, and overlay contracts must remain independent of the eventual visualization library.
- No Maximise control or inverse-minimization claim should be introduced.
- Automatic uncontrolled Run, menu-restricted animation, AUT import, Supertrace, and lossy reduction are not implied by the first-release scope.
- Exact public TypeScript interfaces belong to [Define the standalone TypeScript engine contract](https://github.com/davprs/ltsa.ts/issues/7), and exact resource thresholds belong to [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11).
