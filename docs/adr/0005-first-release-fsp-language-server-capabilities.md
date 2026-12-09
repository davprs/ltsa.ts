# ADR 0005: First-release FSP language-server capabilities

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Decide the first-release FSP language server capabilities](https://github.com/davprs/ltsa.ts/issues/8)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Research:** [Browser-based FSP language-server options](../research/browser-fsp-language-server.md)
- **Related decisions:** [ADR 0001](0001-first-release-fsp-language-coverage.md), [ADR 0004](0004-standalone-typescript-engine-contract.md)
- **Scope update:** [ADR 0009](0009-complete-fsp-and-editor-scope.md) adds the previously deferred editor features and replaces full-only synchronization with validated incremental UTF-16 synchronization.

## Context

The workbench needs responsive editing assistance without a hosted service. The browser-LSP survey establishes that a local Worker can run standard LSP, but protocol transport alone does not provide FSP diagnostics, symbol semantics, freshness, cancellation, or lifecycle correctness. It also warns that synchronous computation in a Worker cannot necessarily react immediately to cancellation messages.

The current FSP parser is fail-fast and oriented toward compilation. It has no recovering language-service parse, symbol index, editor completion/navigation handlers, versioned document store, or stale-result protection. Simply wrapping `compile()` in LSP handlers would hide target-independent analysis, couple typing to expensive graph construction, and expose neither the required editor features nor correct continuous-edit behavior.

## Decision

### 1. Browser-local LSP, with desktop reuse rather than desktop acceptance

The first release provides a **standard LSP server running locally in a browser Worker**. The main-thread editor and Worker communicate through the browser runtime selected by [Choose the browser runtime and frontend stack](https://github.com/davprs/ltsa.ts/issues/9); direct Worker messaging versus `MessagePort` remains open there.

A hosted language server, required WebSocket endpoint, Node stdio server, VS Code extension, desktop filesystem integration, and independent desktop-editor workflow are not first-release acceptance criteria. The environment-neutral language services, feature handlers, document semantics, and protocol fixtures must nevertheless run without browser APIs so a future desktop adapter can reuse them. Browser and desktop integrations share implementations, not a live server process or editor UI.

### 2. Lightweight, whole-document diagnostics

Routine language analysis covers the **whole current document**, independently of the workbench's selected compilation target. It uses the same scanner/parser/binder and language rules as the standalone engine, without forking the grammar or exposing parser internals through ADR 0004's public engine root.

Required diagnostics include:

- lexical and syntax errors;
- duplicate declarations, unknown symbols, invalid parameters/arguments, expression/domain errors, and statically knowable semantic errors;
- classic-compatible warnings, including undefined states routed to `ERROR`;
- `unsupported-construct` errors identifying deferred constructs and their exact ranges.

Diagnostics use stable ADR 0004 codes, severities, and zero-based UTF-16 source spans. The recovering parser reports multiple independent problems when it can recover safely at declaration or statement boundaries. Where recovery would invent cascades, one precise fatal error is acceptable. Incomplete text must not generate fabricated semantic conclusions.

Diagnostics, completion, hover, and navigation do **not** invoke exhaustive composition, minimization, determinization, Safety, Progress, LTL checking, or automatic animation. Those remain explicit workbench operations with separate limits, cancellation, and result channels. Tooling failure or resource exhaustion produces visible tooling status, never a false “no problems” result or verification verdict.

### 3. Context-aware completion

Completion offers only constructs supported by the engine, where syntactically appropriate:

- supported FSP keywords and `STOP`, `END`, and `ERROR`;
- process, composite, local-state, constant, range, set, progress, fluent, and assertion names;
- in-scope parameters and `forall`/quantifier variables;
- statically known action labels and action-set members.

Completion items carry concise detail/documentation in their initial response and use plain-text insertion. Snippets, automatic imports, `additionalTextEdits`, and `completionItem/resolve` are deferred. Deferred constructs such as `menu`, `constraint`, and `import` are not offered as ordinary supported completions. Reserved internal `tau` is not suggested as a user-written action label.

### 4. Hover, navigation, and document outline

The first release requires:

- **Hover** for supported keywords and declared symbols, with kind, declaration signature, relevant parameters/domains, and concise documentation;
- **Definition** for declared symbols, selecting the declaration name range;
- **References** for semantic occurrences, honoring `includeDeclaration` and scoped identity rather than raw text matching;
- **Document symbols** for top-level declarations and local process states, enabling an editor outline.

Definition and references cover declared symbols and scoped variables. Unbound action-label text is not treated as a symbol declaration. Rename, formatting, code actions/refactorings, signature help, workspace-wide symbol search, and LSP semantic tokens are deferred. Basic syntax highlighting is an editor-integration concern and does not require semantic tokens.

### 5. Independent single-document workspaces

Language features operate within one self-contained FSP document at a time. Several named documents may be open, but their symbols and diagnostics do not cross document boundaries. Each has a stable URI, independent versioned state, and independent close/restart behavior.

No background disk scan or filesystem access is implied by an in-memory `file:` URI. Cross-file navigation and project-wide references are added only if multi-file `import` is genuinely implemented under ADR 0001. Closing one document never clears another document's diagnostics or symbols.

### 6. Full synchronization and UTF-16 positions

The server advertises **full-document synchronization** and **UTF-16 position encoding**. Every `didChange` contains the complete current text and a monotonically increasing version within that open-document lifecycle. Incremental synchronization may be introduced later only after correctness and performance evidence justifies it.

Position conversion handles CRLF, tabs, empty/incomplete lines, and non-BMP characters elsewhere in the document. Invalid positions produce protocol errors rather than clamped or silently incorrect results. Server capabilities advertise only implemented behavior.

### 7. Freshness and responsiveness

Every language result is associated with its input document version and server-session generation:

- diagnostics carry their document version, and stale results are discarded before publication;
- an empty current diagnostic set clears old markers, while an older result cannot clear or overwrite newer markers;
- position-based requests use synchronized text, and their responses are cancelled or ignored if the document changes before application;
- new edits supersede older diagnostics and position-based requests;
- every cancelled request still receives exactly one protocol response;
- closing a document clears its markers and server state, and reopening creates fresh state;
- disposed or restarted server generations cannot publish into the current editor session.

The initial diagnostic debounce is **150 ms** after the latest edit. On the representative FSP fixture, the initial responsiveness targets are approximately:

| Operation | Target |
|---|---:|
| Completion, hover, and definition with current analysis available | 100 ms |
| References | 250 ms |
| Diagnostics after the debounce for ordinary examples | 300 ms |

Continuous typing may postpone diagnostics but must not create an unbounded queue of obsolete analyses. These are editing targets, not authorization for graph analysis in the editing path. [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11) defines the final corpus, hardware, percentile, warm-up, and large-document thresholds.

### 8. Cancellation and lifecycle

Language requests use cooperative cancellation between parsing/analysis phases and ADR 0004's callback inside expensive shared services. Worker termination is recovery or disposal, not routine cancellation.

The lifecycle contract requires:

- edits arriving before initialization completes are retained in order, with the latest authoritative text used for later analysis;
- LSP `shutdown`/`exit` ordering, while the host owns actual Worker disposal;
- outstanding requests settle during disposal or forced recovery;
- restart creates a new connection, initialization, session generation, and full document/workspace resynchronization;
- no duplicate handlers or obsolete document versions after restart;
- visible tooling-unavailable status after repeated failure rather than an empty successful diagnostic set;
- `MethodNotFound` or the appropriate protocol error for unsupported methods that are not advertised.

Exact Worker ownership, restart supervision, and editor integration remain with #9.

### 9. Shared conformance evidence

One versioned FSP/LSP fixture drives environment-neutral handler tests, the editor comparison in #9, and first-release acceptance in the selected Chrome editor. It covers:

- diagnostic appearance/clearing, codes/ranges, safe multi-error recovery, warnings, unsupported constructs, and errors in unselected definitions;
- delayed and out-of-order results that cannot overwrite newer text;
- current-text completion, supported-only suggestions, and rejection of stale insertions;
- hover, exact definitions, semantic references, scoped variables, and document symbols;
- CRLF, tabs, incomplete lines, and non-BMP Unicode in comments before relevant source ranges;
- rapid edits, edits during initialization and active requests, cancellation, close/reopen, disposal, and forced restart;
- two documents with identical symbol names but independent state;
- full-sync versions, graceful shutdown, and rejection of old-generation responses;
- instrumentation proving that editing requests do not invoke exhaustive composition or verification;
- the responsiveness measurements above.

The selected browser integration passes the functional fixture through `file://` and beneath the GitHub Pages project base path without a hosted service. Environment-neutral handler tests also run outside a browser, but no desktop endpoint or editor is required for release acceptance.

## Consequences

- The current fail-fast parser must gain a recovering, editor-oriented front end and symbol model while remaining semantically aligned with compilation.
- Compile-only diagnostics must become coded, severity-aware, whole-document language diagnostics; valid-but-unsupported constructs cannot be silently discarded.
- Language-service analysis must be a lightweight tier separate from `CompiledModel` composition and verification operations.
- A versioned document store, URI/scoped-symbol index, request cancellation, stale-result filtering, and server-generation lifecycle are required.
- Completion, hover, definition, references, and document symbols are first-release features; rename, formatting, semantic tokens, and cross-file semantics are not implied.
- Full synchronization and UTF-16 conversion need explicit correctness tests even though they avoid incremental-update complexity.
- Monaco/CodeMirror selection, Worker ownership, and frontend architecture remain with #9; learner-facing wording and presentation remain with [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10); measurable performance gates remain with #11.
- Desktop portability is preserved through shared services and tests, not through a required first-release desktop product.
