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

An engine session over one LTS that exposes current and initial states, enabled transitions, visited states, last transition, and a history cursor. It supports reset, transition-specific stepping, back, forward, branching, and validated witness loading.

## Synchronized component animation

Classic-style interactive execution over the component LTSs of a composition, without requiring exhaustive construction of the composed LTS. Shared actions update all required participants; independent actions update only their participants. This is distinct from stepping through an already-composed graph.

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
