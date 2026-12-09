# ADR 0004: Standalone TypeScript engine contract

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Define the standalone TypeScript engine contract](https://github.com/davprs/ltsa.ts/issues/7)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Related decisions:** [ADR 0001](0001-first-release-fsp-language-coverage.md), [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md), [ADR 0003](0003-verification-checks-and-witnesses.md)

## Context

The engine must be useful independently of the browser workbench. Its public interface must hide parsing, expansion, composition, automata, caches, and search internals while exposing complete source models, semantic graphs, checks, witnesses, and interactive sessions. Browser Workers, language tooling, persistence, and visualization are adapters rather than engine prerequisites.

The current package entry point combines source compilation and exhaustive composition, exports internal assertion representations, accepts loosely related progress/assertion arguments, and returns raw graphs or throws `GraphLimitError` for transformations. Those shapes cannot express successful component animation after a composition limit and expose more implementation detail than consumers need.

## Decision

### 1. One standalone, synchronous module

The package retains one typed ES-module root with no runtime dependencies and no Java, DOM, filesystem, network, or browser-global requirement. Deterministic synchronous operations run in Node.js and Chrome. Worker messaging, language-server transport, file loading, timers, and rendering remain adapters.

The supported root operation groups are:

- **Compilation:** `compile(source, target?, options?)`.
- **Graph operations:** `minimize`, `determinize`, `validateGraphDocument`, `exportAUT`, and `exportDOT`.
- **Verification:** `checkSafety`, `checkProgress`, `checkAssertion`, `inspectInternalActionCycle`, and `inspectActionAvoidance`.
- **Interactive execution:** `createTraversalSession` and `createAnimationSession`, including validated snapshot restoration.
- **Witnesses:** `validateWitness`.
- **Shared values and types:** `TAU`, `CompiledModel`, `Lts`, diagnostics, options/results, certificates, snapshots, overlays, and identifier types.

There are no supported deep imports into `src/` or compiler internals. Parser classes, ASTs, expression environments, search stacks, internal automata/tableau nodes, and the current internal `Assertion` representation are private. Incremental language-service state is not exposed as an accidental engine interface.

### 2. Compilation produces a reusable CompiledModel

Source compilation and exhaustive composition are separate stages:

1. Parse and validate the complete source, expand the selected target, and construct the component model and source-bound declarations.
2. Unless component-only compilation was requested, attempt to generate the original composed LTS.

A failed source or required component compilation returns `{ ok: false, diagnostics }` with no model, partial targets, properties, assertions, or component LTSs. Valid-but-unsupported source follows ADR 0001 and fails atomically.

A successful source compilation returns:

```ts
{ ok: true, model, lts?, composition, warnings }
```

`model` is an immutable `CompiledModel` exposing the retained source, selected target, available targets, warnings, component LTSs, progress declarations, named assertion metadata, and composition metadata required for synchronized animation. Private bound automata and caches remain behind the module interface.

`composition` distinguishes completed generation, deliberate component-only compilation, and an inconclusive outcome caused by a limit, cancellation, or incomplete generation. `lts` is present only when original graph generation completed. Thus `ok: true` means that a complete reusable source model exists, not that exhaustive composition necessarily succeeded.

If composition exceeds a limit, source compilation can still succeed with components and an explicit inconclusive composition result. It never returns a partial composed LTS. Component animation remains available from the model. Checks that require the original graph report that it is unavailable rather than silently substituting components or performing an unrequested exhaustive composition.

The default target remains the explicitly supplied target, otherwise the first composition in source order, otherwise the first process. `CompileOptions.automaticTarget: 'last'` lets a host explicitly prefer the last composition without changing that API default; an explicit target always wins, and the no-composition fallback remains the first process. The workbench uses this opt-in preference while retaining **Automatic** as the persisted UI choice and using the resolved model target for subsequent Worker operations. There is no ambient current source or target.

### 3. Common diagnostics and discriminated results

Source and operation diagnostics share a JSON-compatible structure containing a stable code, severity, message, and source-span field. Source spans use zero-based UTF-16 `offset` and `length`; operation-level diagnostics use an explicit null span when no source location applies. Relevant diagnostics identify the construct, target, operation, graph, or schema involved.

Warnings and errors are distinct. Expected source failures, unsupported constructs, unknown targets, invalid documents, rejected session operations, cancellation, and resource limits are data results. JavaScript exceptions are reserved for implementation defects or host callback failures, not normal compatibility outcomes.

Transformations and exports use a common discriminated operation result: `{ ok: true, value }` or `{ ok: false, diagnostics }`. Consequently, successful AUT/DOT export has a string value, while invalid input or an export failure is structured data. `minimize` and `determinize` never throw an expected limit exception or return a partial graph.

Checks use the satisfied/violation/inconclusive model from ADR 0003. A violation is a completed analysis with a counterexample, not an operation failure. Invalid session steps, witnesses, and snapshots return structured rejection results and leave the session unchanged.

### 4. Public semantic graphs and hidden internals

The public `Lts` value is the versioned JSON-compatible graph document required by ADR 0002. It contains:

- schema identifier and version;
- content-derived graph ID, display name, and transformation provenance;
- initial state, states with IDs and kinds, and transitions with IDs, endpoints, and actions;
- the explicit visible alphabet, including alphabet-only actions.

It contains no required coordinates, SVG, HTML, DOM, canvas, or renderer objects. `exportAUT` and `exportDOT` produce interchange strings from this semantic value; they do not create competing internal graph representations.

`CompiledModel` is the source-bound analysis context. Assertions are checked by name through that model, and Progress declarations remain bound to it. Callers never construct or pass internal assertion automata, parser environments, or loosely related declaration arrays.

Public graph and witness validators check schema and semantic invariants before a document enters transformation, checking, export, traversal, or animation operations.

### 5. Checks bind declarations to an explicit graph

The conceptual checking interface is:

```ts
checkSafety(graph, options?)
checkProgress(compiledModel, { graph?, ...options }?)
checkAssertion(compiledModel, assertionName, { graph?, fairChoice?, ...options }?)
inspectInternalActionCycle(graph, options?)
inspectActionAvoidance(graph, actions, options?)
```

Progress and assertions default to the model's completed original LTS. A caller may explicitly supply a transformed graph. Every result records the exact graph identity and relevant options, and every witness uses that graph's state and transition IDs.

Transformed witnesses are not automatically mapped to the original graph. An unavailable original graph, an unknown assertion name, or an incompatible request produces an explicit diagnostic/inconclusive outcome rather than accidental analysis of another target or graph.

### 6. Independent traversal and animation sessions

`createTraversalSession` operates on an `Lts`; `createAnimationSession` operates on a `CompiledModel` and its component-composition metadata. Their live objects are independent and never share a mutable cursor.

A session exposes immutable snapshots, eligible transition/action alternatives, history, and overlays, and supports reset, identity-specific stepping, back, forward, branching, and validated witness loading as applicable. A new step after back navigation truncates old forward history. Internal `tau` and nondeterministic alternatives remain explicit.

Snapshots contain only semantic IDs, component states, transition IDs, history cursor, and overlay data. Restoration validates the complete snapshot before creating or changing a session. Session operations never mutate the underlying graph or model. A Worker can retain live sessions while the UI receives serializable snapshots.

### 7. Serialization, schema versions, and identity

Graph documents, diagnostics, check results, witness certificates, traversal/animation snapshots, and overlays are JSON-compatible. Each persisted document family has its own schema identifier and integer version. Validators reject unsupported versions with `unsupported-schema` and reject malformed references or certificates with validation diagnostics. Compatible additive changes remain within a version; breaking changes require a new version.

`CompiledModel` and live sessions are runtime values, not supported `JSON.stringify` or structured-clone persistence formats. A model retains its source and target for deterministic reconstruction. Only the documented public outputs and session snapshots are serialized.

Graph IDs are deterministic content-derived strings over the behaviorally relevant, versioned graph payload: initial state, state IDs/kinds, transition identities/actions/endpoints, and alphabet. Display name and provenance do not alter semantic graph identity. State and transition IDs are deterministic integers local to a graph and are treated as opaque references, not adjacency or array-position promises.

Engine-generated graph construction and array ordering are canonical across repeated runs in Node and Chrome for the same engine and schema version. Witness selection is deterministic within that contract, although another equally short or otherwise valid witness may be selected by classic Java or a later schema version.

Public values are readonly at the TypeScript level. Callers must not mutate them, and the engine never mutates caller-supplied graphs, witnesses, or snapshots. Runtime deep-freezing is optional hardening, not a required performance cost.

### 8. Reuse, limits, and cooperative cancellation

A `CompiledModel` can be reused across transformations, checks, exports, traversal, and animation without changing verdicts or witness validity. Internal weak/value-based memoization is permitted only when externally unobservable. There is no mutable global compiler session, cross-request target leakage, or shared analysis cursor.

Expensive operations accept host-neutral options with operation-specific deterministic numeric limits and an optional `shouldCancel(): boolean` callback. Limits measure work such as states, transitions, or search steps rather than elapsed time. Invalid options produce structured diagnostics.

The engine polls cancellation at safe checkpoints:

- cancellation during required source/component compilation returns no model;
- cancellation during composition can retain the complete model with an inconclusive composition result;
- cancellation during a check returns inconclusive unless a conclusive violation was already established;
- transformation cancellation returns a structured failure with no partial graph.

The core does not require `AbortSignal`, timers, or DOM types. Wall-clock deadlines, Worker termination, and asynchronous messaging belong to adapters and cannot create a partial core result.

### 9. Public-interface acceptance evidence

The contract is tested through the **packed package**, not only source-relative imports:

- a TypeScript consumer compiles against the root interface and cannot access internal representations through supported exports;
- a Node ESM consumer compiles, reuses models, transforms graphs, checks properties, exports AUT/DOT, and replays witnesses without the workbench;
- a Chrome Worker consumer runs without Java, DOM access, network access, or prototype code;
- component-only compilation and composition-limit outcomes still permit synchronized component animation;
- repeated compilation and model reuse are deterministic and isolated across targets and sessions;
- public documents survive JSON round trips, while malformed and unsupported-version inputs are rejected;
- transformations and session operations are atomic under invalid input, cancellation, and limits;
- restored sessions reproduce eligible alternatives, history, and overlays without sharing cursors;
- witnesses cannot be replayed against a mismatched graph;
- the packed `exports`, declarations, and `dist` payload are sufficient and contain no runtime dependencies.

Exact state, transition, memory, time, and rendering budgets remain with [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11). Learner presentation remains with [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10), and Worker/editor transport remains with the language-tooling decisions.

## Consequences

- The current `CompileResult` must gain a first-class `CompiledModel`, optional original `lts`, and explicit composition outcome; successful component compilation no longer implies successful exhaustive composition.
- The current exports of internal `Assertion`, `ProgressProperty`, and generic `checkLivelock`/`checkStarvation` shapes must be replaced or constrained by the accepted source-bound and derived-diagnostic interfaces.
- Transformation limit exceptions must become structured operation results.
- Public graphs need schema/version, deterministic graph and transition identities, provenance, validation, and JSON-compatible serialization.
- Progress and assertion calls must be rebound to `CompiledModel`; transformed-graph provenance and unavailable-original outcomes must be explicit.
- Traversal and animation need independent live sessions with validated serializable snapshots.
- Packed-package Node, TypeScript, and Chrome Worker consumers become required compatibility tests in addition to engine-level and browser-workbench tests.
- These are deliberate pre-1.0 interface changes; implementation should not preserve the current accidental internal exports merely for compatibility with the recovered prototype.
