# ADR 0006: Browser runtime and frontend stack

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Choose the browser runtime and frontend stack](https://github.com/davprs/ltsa.ts/issues/9)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Related decisions:** [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md), [ADR 0004](0004-standalone-typescript-engine-contract.md), [ADR 0005](0005-first-release-fsp-language-server-capabilities.md)
- **Evidence:** [Browser-based FSP language-server options](../research/browser-fsp-language-server.md), [Supplied frontend reference inventory](../research/frontend-reference-inventory.md)
- **Scope update:** [ADR 0009](0009-complete-fsp-and-editor-scope.md) adds LSP semantic tokens and advanced editor operations without changing the two-Worker architecture.

## Context

The workbench must run as a static GitHub Pages site and as a standalone offline HTML file without Java or hosted checking. It needs responsive CodeMirror/LSP editing, heavyweight engine operations, interactive graphs, local persistence, and the supplied “Crisp Lab Paper” visual identity. The current prototype proves single-file engine use but runs compilation on the main thread, uses a textarea and custom SVG, and has no LSP or Worker lifecycle.

The supplied references are static design/content mockups, not a runnable application. Their runtime Tailwind CDN and hosted fonts/icons conflict with offline operation. A targeted Chrome 158 probe established that classic Blob-backed Workers work through `file://`, while external classic/module Worker files and service-worker registration fail for the file origin.

## Decision

### 1. Two deployment artifacts from one application

The same Svelte/TypeScript source produces:

1. **Static Pages build:** homepage, introduction, and workbench with relative asset URLs and hash-based navigation. It runs beneath the `/ltsa.ts/` project base path without server rewrites.
2. **Standalone offline HTML:** the same three views through `file://`, with application code, CSS, fonts, and Worker source embedded locally.

The offline build creates classic Workers from bundled Blob source. Neither artifact requires a CDN, remote font, hosted service, Java, or service worker. A Pages service worker may be considered later for repeat-visit caching, but it is not the offline mechanism or a first-release requirement.

### 2. Svelte + TypeScript + Vite, without SvelteKit

The production frontend uses **Svelte**, **TypeScript**, and **Vite**. Svelte supplies compact component/state behavior and straightforward editor/renderer integration. Angular's broader framework and lifecycle machinery is unnecessary for three local views. Keeping the prototype's vanilla DOM approach would require hand-building those lifecycles as the application grows.

SvelteKit is not used: there is no SSR, server endpoint, or filesystem-routed deployment. A small hash-route adapter is sufficient. No additional global-state or router library is required.

Svelte stores contain serializable UI and document state. Explicit runtime controllers own Workers, generation-scoped model/session handles, cancellation, queues, and restart behavior. Live runtime objects do not become reactive framework state. Editor, graph, storage, and Worker integrations remain adapters around the standalone engine.

### 3. CodeMirror 6 and standard browser LSP

The editor is **CodeMirror 6 with `@codemirror/lsp-client`**. The language Worker runs Microsoft's standard browser LSP/JSON-RPC server. The host owns the client's string-to-object Worker bridge, URI workspace, graceful shutdown, disposal, restart, and stale-generation handling.

This matches ADR 0005's diagnostics, plain completion, definition, references, full synchronization, and cancellation needs. Basic FSP syntax highlighting uses a lightweight CodeMirror language mode rather than LSP semantic tokens.

Monaco's additional protocol breadth is unnecessary for the selected feature set, and its lack of official mobile-browser support conflicts with the responsive workbench direction. The FurqanSoftware CodeMirror connector is not selected because its references, close/cancellation, and lifecycle behavior are insufficient without a separate evidenced fork decision.

### 4. Main thread plus language and analysis Workers

Execution is separated as follows:

- **Main thread:** Svelte UI, editor, navigation, application/document state, and Cytoscape rendering.
- **Language Worker:** standard LSP and versioned language-service documents.
- **Analysis Worker:** compilation/composition, transformations, checks, exports, traversal, synchronized animation, and their `CompiledModel`/live-session ownership.

Analysis jobs carry document URI/version, target, request ID, and runtime generation. A bounded queue and explicit busy/cancelling/unavailable states prevent obsolete work from accumulating. Old request and generation results are discarded.

Language editing uses ADR 0005's cooperative lifecycle and is not routinely terminated. A synchronous engine call cannot process ordinary Worker messages until it returns, so an active unresponsive analysis job may be force-cancelled by terminating and recreating only the analysis Worker. The adapter returns a cancellation result without partial output and reconstructs required state from current source, target, and validated snapshots. A third interactive Worker is not required unless later measurements justify it.

### 5. Versioned analysis protocol and opaque handles

The language Worker uses LSP. The analysis Worker uses a separate, versioned JSON-compatible request/response protocol mapped to ADR 0004 operations rather than custom LSP methods.

Requests contain protocol version, generation, request ID, document URI/version, target, operation, and payload. Responses correlate with that identity and contain either a complete serializable result or structured diagnostics.

`CompiledModel` and live sessions remain inside the analysis Worker. The client receives opaque generation-scoped `modelId` and `sessionId` handles plus serializable metadata, graphs, results, and snapshots. Worker restart invalidates every old handle; recovery recompiles current source and explicitly restores valid snapshots.

The main-thread document is authoritative. The LSP receives editing updates, while analysis receives an explicit source snapshot for each analysis command. There is no implicitly shared mutable document between Workers.

### 6. Cytoscape.js behind a renderer adapter

The first graph renderer is **Cytoscape.js with a directed hierarchical Dagre layout**. An adapter translates the versioned engine graph document into renderer elements and applies traversal overlays separately.

The adapter supports labelled directed edges, parallel same-label alternatives, self-loops, `tau`, state kinds, pan/zoom, and bounded large-graph behavior. Layout coordinates and viewport state remain renderer-local and never affect graph identity, witnesses, or verification.

Cytoscape's data format is not another semantic graph model. AUT and DOT remain engine exports. Another renderer can replace the adapter without changing engine semantics. Exact graph/layout budgets remain with #11.

### 7. Source-centered browser persistence

Named source documents, selected targets, and user settings use a small versioned `localStorage` envelope. Source text remains the persistent source of truth. Generated graphs, internal models, automata, caches, and live Worker state are not required persistence formats.

Analysis is reconstructed after reload. Traversal/animation restoration occurs only when explicitly offered with a valid snapshot and matching identity. Storage denial, quota exhaustion, and file-origin behavior produce visible local-only status rather than false save claims. Source import/export remains available when storage is unavailable. No account, cloud sync, direct filesystem, or IndexedDB graph database is required.

### 8. Local production styling from the supplied references

The frontend uses **pinned build-time Tailwind CSS** and local design tokens, not the references' runtime CDN. It preserves the supplied light/dark colors, typography, spacing, radii, opaque surfaces, outlines, and restrained motion.

Space Grotesk, Geist, and Space Mono are self-hosted with system fallbacks. Remote Material Symbols are replaced with local inline SVG icons. The UI supports light/dark/system themes and honors `prefers-reduced-motion`.

Educational text and FSP snippets are reusable drafts only after engine validation. Missing sticker sheets and linked mockup files are not invented as evidence. Static feature claims, persistence badges, and example state counts must be verified rather than copied as facts.

### 9. Required runtime and deployment acceptance

Production artifacts pass these Chrome scenarios:

- Pages homepage, introduction, and workbench load beneath `/ltsa.ts/`, including direct hash navigation and reloads without rewrites;
- standalone HTML opens through `file://` with networking disabled and provides the same views;
- neither artifact makes external runtime requests;
- inline language and analysis Workers start offline without a service worker;
- the ADR 0005 fixture passes in CodeMirror, including stale results, cancellation, restart, Unicode, and independent documents;
- heavy analysis does not block editing, and forced analysis cancellation preserves the language session, settles requests, rejects old generations, and permits recovery;
- malformed protocol versions, unknown handles, stale document versions, and old generations are rejected atomically;
- persistence denial/quota and import/export fallback are explicit;
- Cytoscape fixtures cover loops, parallel transitions, state kinds, `tau`, overlays, pan/zoom, bounded graphs, and immutable engine inputs;
- light/dark themes, reduced motion, keyboard operation, and narrow viewports remain usable;
- production dependency inspection proves that the engine has no Svelte, CodeMirror, Cytoscape, DOM, or Worker imports.

Bundle-size, startup, layout, memory, and latency thresholds remain with [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11). Page content and learner flow remain with [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10).

## Consequences

- The prototype remains reusable behavioral evidence, but its textarea, custom SVG, synchronous main-thread compilation, and monolithic DOM controller are not the production architecture.
- The application needs separate Svelte UI state and explicit language/analysis runtime controllers with bounded queues and generation recovery.
- Vite needs a Pages configuration and a verified standalone offline packaging path with classic inline Worker bundles.
- The language Worker needs a CodeMirror string transport bridge and lifecycle host; the analysis Worker needs its own versioned protocol rather than LSP extensions.
- Engine model/session objects remain Worker-local, while graph documents, results, diagnostics, and snapshots cross the boundary as serializable values.
- Cytoscape/Dagre and Tailwind are frontend dependencies only and must not leak into the standalone engine package.
- Fonts, icons, styles, and Worker code require local packaging; service workers cannot be the `file://` solution.
- The supplied references guide visual and educational implementation, not framework selection or unverified behavioral claims.
