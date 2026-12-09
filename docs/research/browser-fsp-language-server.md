# Browser-based FSP language-server options

- **Research for:** [ltsa.ts#3](https://github.com/davprs/ltsa.ts/issues/3)
- **Parent map:** [ltsa.ts#1](https://github.com/davprs/ltsa.ts/issues/1)
- **Evidence snapshot:** 2026-12-08
- **Status:** Survey complete. The recommendations below inform [#8](https://github.com/davprs/ltsa.ts/issues/8) and [#9](https://github.com/davprs/ltsa.ts/issues/9); they are not decisions about the first-release capability set, editor, frontend framework, or implementation architecture.

The survey compares Monaco + TypeFox `monaco-languageclient`, CodeMirror 6's native editor APIs and its first-party and FurqanSoftware LSP integrations, and Microsoft's browser LSP/JSON-RPC Worker transport. Editor integration and server transport are separate choices. The findings are based on official documentation and source inspection; no FSP prototype or bundle benchmarks were run. Complexity ratings are engineering estimates for the integration work, assuming a browser-compatible FSP language service.

## Executive conclusion

### Verified facts

- GitHub Pages serves static HTML, CSS, and JavaScript. A project site is normally published below `/<repositoryname>/`. It can serve an editor and Worker bundles, but static hosting does not supply a persistent language-server process or WebSocket service. Hosted compilation and checking are also explicitly outside map #1. ([GitHub Pages][pages])
- Microsoft provides browser LSP/JSON-RPC entry points. `BrowserMessageReader` and `BrowserMessageWriter` accept a `MessagePort`, `Worker`, or `DedicatedWorkerGlobalScope` and pass message objects with `postMessage`. The browser `LanguageClient` accepts a `Worker` or asynchronously supplied `Worker | MessageTransports`; the browser server exposes `createConnection(reader, writer)`. ([browser JSON-RPC][ms-jsonrpc-browser], [browser client][ms-client-browser], [browser server][ms-server-browser])
- A Worker runs separately from the UI thread and cannot directly manipulate the DOM. Editor UI therefore stays on the main thread even when parsing and language analysis run in a Worker. Worker messages are copied or transferred rather than implicitly sharing object instances. ([MDN Workers][mdn-workers])
- `monaco-languageclient` has maintained examples for both a browser-Worker language server and server-backed WebSocket connections. Its examples that need no backend are deployed on GitHub Pages. ([integration overview][mlc-readme])
- CodeMirror 6 has asynchronous lint and completion primitives and a separate first-party `@codemirror/lsp-client` package. The first-party client includes references, negotiated change synchronization, and completion cancellation forwarding. FurqanSoftware's `codemirror-languageserver` is a different package with different feature coverage. ([CodeMirror reference][cm-ref], [first-party extensions][cm-lsp-index], [first-party client][cm-lsp-client], [completion][cm-lsp-completion], [Furqan connector][cmls-readme])

### Recommendations, not decisions

1. **Use a dedicated Worker as the baseline for the local LSP server.** Keep the editor on the main thread, use stable document URIs, and provide a browser workspace for any project files the server needs. This meets the static-hosting constraint while keeping language analysis off the UI thread.
2. **Compare Monaco + `monaco-languageclient` with CodeMirror 6 + `@codemirror/lsp-client` using the capabilities selected in #8.** Monaco supplies broader protocol behavior at the cost of more dependency and build setup. The first-party CodeMirror client supplies basic language features and leaves transport, workspace and teardown work to the host. Keep FurqanSoftware's connector as a narrower comparison point; consider it if its completion behavior is valuable enough to justify hardening synchronization and lifecycle.
3. **Use direct Worker messaging first; add `MessagePort` only when a demonstrated routing need justifies it.** A port does not make one LSP server safely shareable by independent tools. Treat WebSocket transport as an optional external-backend deployment, not an acceptance path for this static first release. Keep stdio/IPC for desktop processes.
4. **Share FSP analysis and LSP feature handlers with desktop integrations, not editor UI or a live server process.** Use separate browser and Node entry points and separate storage/process adapters. Whether independent desktop-editor use is required remains a question for #8.
5. **Reserve a custom client or private Worker protocol for a demonstrated requirement.** Either adds lifecycle, range conversion and stale-result responsibilities. A private protocol also needs a separate LSP adapter for desktop use.
6. **Keep graph generation and model analysis outside the language-editing request path by default.** A Worker isolates computation from the DOM but does not make unbounded analysis cheap or cancellable. The number and ownership of runtime Workers belong to #9; practical graph limits remain open in #1.

## 1. Editor integration options

The rows separate what the sources demonstrate from the project recommendation inferred from them.

| Option | Demonstrated support | What it requires | Limitations and what it rules out | Relative complexity / fit |
|---|---|---|---|---|
| **Monaco + `monaco-languageclient`** | Worker and WebSocket examples; inherited LSP providers for diagnostics, completion and navigation; URI-keyed editor models. ([TypeFox examples][mlc-readme], [Monaco concepts][monaco-readme]) | Aligned dependency versions, VS Code-compatible service initialization, Monaco's editor Worker packaging, and workspace/model loading. ([client dependencies][mlc-package], [Monaco ESM][monaco-esm]) | Monaco officially does not support mobile browsers or arbitrary VS Code extensions. Provider support alone does not open an unknown workspace URI. No frontend framework is required. ([Monaco FAQ][monaco-readme], [TypeFox client][mlc-client-readme]) | **Medium.** Broad built-in protocol coverage with the most version alignment and build setup. |
| **CodeMirror 6 + first-party `@codemirror/lsp-client`** | Push diagnostics, completion, definitions, references and document synchronization. ([reference][cm-ref], [extensions][cm-lsp-index]) | String-to-object Worker bridge, a workspace for cross-file opening, and client/Worker lifecycle glue. ([client][cm-lsp-client], [workspace][cm-lsp-workspace]) | No built-in graceful shutdown; no completion resolve or additional completion edits in the reviewed source. | **Medium.** Less protocol work than a native adapter; more host lifecycle work than Monaco. |
| **CodeMirror 6 + FurqanSoftware `codemirror-languageserver`** | Push diagnostics, completion/resolve, same-file jumps, caller-configured full or incremental changes. ([features][cmls-readme], [implementation][cmls-plugin]) | Custom string-based Worker transport and project-owned workspace behavior; synchronization and lifecycle hardening. ([transport contract][cmls-jsonrpc], [Worker demo][cmls-worker-demo]) | No references or cross-file opening in the shipped commands. Missing document close, request cancellation and graceful shutdown. | **Low–medium for a single-document demo; high for reliable multi-file sessions.** |
| **CodeMirror 6 native APIs + custom adapter** | Asynchronous [lint][cm-lint] and [completion][cm-complete] sources, selection/scroll commands, and edit observation through [`ViewUpdate`][cm-view-update] and [`ChangeSet`][cm-change-set]. | Implement result mapping, URI/workspace behavior, synchronization, timeouts, cancellation and teardown. Use Microsoft JSON-RPC and protocol types if retaining LSP. ([browser JSON-RPC][ms-jsonrpc-browser]) | Native APIs alone provide no LSP interoperability. A private Worker protocol needs a separate desktop LSP adapter even if both share the FSP engine. | **High for full LSP coverage.** Lower initial cost with a deliberately small private protocol, at the cost of maintaining two contracts if desktop LSP follows. |

### Monaco: what comes from the LSP client

- **Features:** TypeFox's `MonacoLanguageClient` is a thin transport subclass of Microsoft's `BaseLanguageClient`. Microsoft's 10.1.2 feature implementations register completion and resolve, definitions and references, and the base client handles push diagnostics through diagnostic collections. The position-based providers forward cancellation tokens. Cross-file navigation still requires usable model URIs and a way to open the target, and project-wide references require a server index. ([TypeFox client][mlc-source], [Microsoft client version][ms-client-package], [TypeFox dependencies][mlc-package], [completion][ms-completion], [definition][ms-definition], [references][ms-references], [diagnostics][ms-client-common])
- **Synchronization and lifetime:** The client supports open/change/save/close and both sync modes, subject to the document selector and server capabilities. The client attempts graceful protocol shutdown; TypeFox's Worker wrapper terminates its Worker on disposal by default and the client wrapper defaults to `DoNotRestart` on close. Pin the aligned TypeFox 11.0.3 / Monaco 0.57.0 / `@codingame/monaco-vscode-*` 37.6.0 stack or test any replacement set. ([sync][ms-text-sync], [client stop][ms-client-common], [TypeFox lifecycle][mlc-lcwrapper], [Worker ownership][mlc-lcworker], [compatibility][mlc-readme])

**Emerging Microsoft alternative, not a surveyed baseline:** The same Monaco repository revision contains `@vscode/monaco-lsp-client` 0.1.0. Its entry point exports Worker, iframe and WebSocket transport helpers, but its README explicitly labels the package alpha and warns that it may contain many bugs. This survey does not infer maturity or feature parity from that source presence; #9 would need a separate pinned-source feature/lifecycle audit before treating it as an alternative to TypeFox. ([package][monaco-lsp-package], [README][monaco-lsp-readme], [entry point][monaco-lsp-index])

### CodeMirror: two different LSP clients

**First-party `@codemirror/lsp-client` (version 6.2.2 in the reviewed source).** The diagnostics extension renders server push diagnostics and filters versioned notifications against the last synchronized version. The completion source supports snippets and forwards aborts as LSP cancellation while a request is in flight; the implementation does not handle `completionItem/resolve`, `additionalTextEdits`, or re-query based on `isIncomplete`. Definition uses the first result and calls `Workspace.displayFile` for another URI; the default workspace only returns an already-open view. Find References provides a results panel. ([version][cm-lsp-package], [diagnostics][cm-lsp-diagnostics], [completion][cm-lsp-completion], [definition][cm-lsp-definition], [references][cm-lsp-references], [workspace][cm-lsp-workspace])

The first-party client reads `textDocumentSync.change` from server capabilities and has versioned open/change/close handling. Even when incremental synchronization is negotiated, `contentChangesFor` sends the whole document when its CodeMirror `Text.length` is below 1024; larger documents receive ranged changes. Incremental negotiation therefore does not guarantee incremental payloads for small FSP files. The string transport exposes send and subscription methods. `disconnect()` unsubscribes and resets initialization state without an LSP `shutdown`/`exit` exchange or Worker termination; the host must implement and test teardown and reconnect. Server-to-client requests receive `MethodNotFound`, so workspace features that require them need another implementation. ([client, synchronization and transport][cm-lsp-client], [document tracking][cm-lsp-workspace])

**FurqanSoftware `codemirror-languageserver` (1.24.0).** It maps push diagnostics to lint state and supports completion text edits, additional edits and documentation resolve. It advertises no snippet support and does not forward completion aborts as LSP cancellation. Its definition/declaration/type-definition requests do not amount to workspace navigation: the shipped commands use the first result and only jump within the current document. It has no references request. ([version][cmls-package], [completion][cmls-completion], [requests and diagnostics][cmls-plugin], [definition commands][cmls-definition])

Furqan defaults to full sync and takes the sync mode from configuration rather than server capabilities. It sends `didOpen` and `didChange`, with no close/save notifications. In the inspected source, `didOpen` starts at version `0` and the first `didChange` uses `documentVersion++`, also sending `0`. Edits before readiness can be omitted from the initial snapshot because setup captures the text before initialization and drops changes while waiting. The adapter uses UTF-16 offsets. Timeouts and transport closure settle local requests without canceling server work or performing graceful LSP shutdown. The repository demonstrates a Worker transport under `docs/`; it is not a package export. ([sync and lifecycle][cmls-plugin], [LSP version ordering][lsp-didchange], [positions][cmls-pos], [JSON-RPC transport][cmls-jsonrpc], [Worker demo][cmls-worker-demo], [exports][cmls-index])

### Orthogonal alternative: Langium

Langium is a TypeScript language-engineering framework with built-in LSP support, not an editor or transport. The Worker examples above use it and show that a Langium server can run with an empty filesystem in a browser. That proves deployment feasibility, **not** classic Java LTSA/FSP compatibility. Adopting it would be a separate parser/language-service architecture decision and must not be inferred from the editor examples. ([Langium overview][langium], [Worker example][mlc-langium-server])

Likewise, the repository's clangd-over-Wasm prototype shows that some non-JavaScript servers can be ported to a Worker, but it is explicitly marked as evolving. It is not evidence that the classic Java LTSA process can run unchanged on GitHub Pages. The planned TypeScript FSP server must be browser-runnable JavaScript/TypeScript (or deliberately ported to Wasm). ([example inventory][mlc-readme])

## 2. Transport options

| Transport | Verified behavior | Project consequence |
|---|---|---|
| **Dedicated Worker** | `vscode-jsonrpc/browser` readers/writers support `Worker` and `DedicatedWorkerGlobalScope`; `vscode-languageserver/browser` builds a server connection from the reader and writer. ([reader/writer][ms-jsonrpc-browser], [server][ms-server-browser]) | **Medium integration; recommended baseline.** Supplies JSON-RPC message plumbing. The project still provides a browser-compatible engine, Worker entry point, ownership and restart logic, and an editor client. A Node process bootstrap cannot run unchanged in the Worker. |
| **`MessageChannel` / `MessagePort`** | The same Microsoft reader/writer accepts `MessagePort`. `monaco-languageclient` includes an example transferring one port into a Worker while LSP uses that channel. ([reader/writer][ms-jsonrpc-browser], [MessagePort client example][mlc-port-client], [MessagePort server example][mlc-port-server]) | **Optional local variant, not a requirement.** Useful when the application must route or transfer a channel. It adds lifecycle/routing complexity and does not by itself authorize multiple independent LSP clients to edit one server workspace. LSP 3.18 says the protocol currently assumes one server serves one tool. ([LSP implementation considerations][lsp-base]) |
| **WebSocket** | `monaco-languageclient`/`vscode-ws-jsonrpc` and `codemirror-languageserver` support WebSocket. The Monaco repository's JSON, Python, Groovy, and Java examples require separately run server applications; its no-backend examples use browser-side language servers instead. ([Monaco examples][mlc-readme], [CodeMirror transport][cmls-jsonrpc]) | Technically viable only with a language-server endpoint outside GitHub Pages. A public hosted endpoint conflicts with map #1's no-hosted-checking scope; a user-run localhost endpoint adds a separate installation and is not a standalone static-workbench acceptance path. Keep as a future/deployment option only. |
| **stdio, pipes, native sockets, Node IPC** | LSP describes these process communication channels, and Microsoft provides a separate Node server entry point. ([LSP implementation considerations][lsp-base], [Node server][ms-server-node]) | **Desktop/Node only.** A browser Worker cannot spawn a native process or inherit stdio. These are appropriate for a desktop adapter reusing the same FSP language services, not for GitHub Pages. |
| **Main-thread/in-page language service** | The Monaco integration retains a legacy browser example, while describing the Worker option as easing client-side implementation and separation. ([example inventory][mlc-readme]) | Possible for small synchronous operations, but it gives up Worker isolation and can make editing compete with parsing/checking on the UI thread. Not the recommended baseline for compiler or model-analysis workloads. |

### Framing is transport-specific

The LSP base specification describes `Content-Length`-framed JSON-RPC messages for stream transport. Microsoft's browser reader/writer receives `event.data` and calls `postMessage(msg)` with message objects. Both surveyed CodeMirror clients send and receive JSON **strings**, so the Worker adapter must parse outgoing strings and stringify incoming message objects when paired with the Microsoft browser server. No stdio header parser is needed on the Worker connection. ([LSP base protocol][lsp-base], [Microsoft browser transport][ms-jsonrpc-browser], [first-party CodeMirror transport][cm-lsp-client], [Furqan transport][cmls-jsonrpc])

## 3. Diagnostics, completion, navigation, and update obligations

LSP standardizes the requests and state ownership, not the editor's visual presentation. Whichever editor is chosen must satisfy the following contract for the capabilities that #8 selects.

| Area | Verified protocol behavior | Integration obligation / unresolved choice |
|---|---|---|
| **Diagnostics** | `textDocument/publishDiagnostics` replaces the previous set for a URI. An empty array clears it; the optional version allows a capable client to identify which document state was checked. ([publishDiagnostics][lsp-diagnostics]) | Prefer push diagnostics as the common path. Display and clear markers for the correct URI and avoid applying obsolete results. Define which diagnostics, if any, survive document close. |
| **Completion** | `textDocument/completion` supplies suggestions; `completionItem/resolve` can defer expensive details when supported. The client must ensure the server has synchronized document state before requesting completion. ([completion][lsp-completion], [didChange][lsp-didchange]) | Test trigger context, insertion ranges, and response handling during edits. Include snippets, additional edits or resolve in the fixture only where #8 requires them; support differs between clients. |
| **Navigation** | Definition returns `Location`, `Location[]`, `LocationLink[]`, or null depending on capabilities/result. References returns locations for the symbol at a document position. Positions are zero-based, with UTF-16 the default negotiated encoding. ([definition][lsp-definition], [references][lsp-references], [position][lsp-position]) | Resolve returned URIs through the workspace, open/select the target, and map ranges with the negotiated encoding. Test currently open and unopened target files if cross-file navigation is required. |
| **Document updates** | A client claims content ownership with `didOpen` before `didChange`. Changes carry document versions. LSP supports full and incremental synchronization, and the client must synchronize before position-based requests. ([didOpen][lsp-didopen], [didChange][lsp-didchange]) | Use one authoritative document owner and monotonically ordered updates. Full sync is conformant and simpler; incremental sync reduces repeated text transfer but requires correct range/encoding conversion. Choose from measured FSP workloads and #8 acceptance criteria, not because incremental is inherently required. Test close/reopen, reset, multiple views, and storage restoration. |
| **Capabilities, cancellation, and stale results** | Client/server capabilities are negotiated at initialization. LSP provides `$/cancelRequest`; canceled requests still require responses. Its implementation guidance tells clients to cancel and ignore invalidated results or transform still-useful results. ([LSP capabilities/cancellation/guidance][lsp-base], [initialize][lsp-initialize]) | Advertise only implemented features and honor the negotiated result shapes. Exercise typing during diagnostics/completion/navigation, worker restart, timeout, disposal, and crash handling. A synchronous computation in a Worker cannot service a cancellation message until it yields, so expensive FSP analysis needs explicit chunking/cooperative cancellation if responsive cancellation is required. Neither transport selection nor an async TypeScript signature alone proves this behavior. |

### Lifecycle and cancellation are separate from feature support

- **Verified protocol sequence:** `initialize` is the first request and is sent only once on a connection. The client sends `shutdown`, waits for its response, and then sends `exit`; after `shutdown`, no request or notification other than `exit` is allowed. A restarted Worker therefore needs a new connection, initialization, and document/workspace resynchronization. ([initialize][lsp-initialize], [shutdown][lsp-shutdown], [exit][lsp-exit])
- **Verified cancellation contract:** `$/cancelRequest` identifies a request by ID, but a canceled request must still receive a response. LSP explicitly notes that a synchronous single-threaded server may be unable to react to that notification. Making a handler return a Promise does not interrupt a synchronous parse or graph traversal. ([LSP `$` messages and cancellation][lsp-base])
- **Verified implementation boundary:** Microsoft's browser server watchdog has a no-op `exit`, whereas the Node watchdog ends its connection and calls `process.exit`. LSP `exit` is consequently not proof that a browser Worker was destroyed; the context that created the Worker must own disposal and termination. ([browser server][ms-server-browser], [Node server][ms-server-node])
- **Verified Worker behavior:** `Worker.terminate()` stops the Worker immediately without letting it finish its operations. It is appropriate for abandonment or forced recovery, not as a substitute for graceful LSP shutdown. Outstanding requests and state reconstruction remain application responsibilities. ([MDN `terminate()`][mdn-terminate])

**Complexity consequence:** cancellation between asynchronous parse phases is low-to-moderate work; fine-grained cancellation inside an existing synchronous parser/analyzer is moderate-to-high and may require invasive engine changes. Assuming that posting `$/cancelRequest` interrupts active CPU work is ruled out. Routine Worker replacement is also ruled out as graceful cancellation because it discards the whole server state. The implementation should yield at meaningful boundaries, check cancellation during expensive work, reject or ignore stale document versions, and still settle every request.

The server should own semantic correctness while the client owns presentation and editor state. In particular, graph generation/model checking should not be disguised as completion or diagnostics requests merely to reuse the transport.

## 4. Static hosting and Worker constraints

### GitHub Pages

- **Fact:** Pages is static hosting and publishes project sites below `http(s)://<owner>.github.io/<repositoryname>/` by default. ([Pages documentation][pages])
- **Inference:** It can host all first-release language tooling only when that tooling is shipped as browser assets and executes locally. It cannot by itself provide the external process required by the WebSocket examples. This is a hosting/scope limitation, not a limitation of LSP or WebSocket in general.
- **Requirement:** Build the editor, language server, and every Worker as deployable assets. Resolve Worker URLs through the bundler (`new URL(..., import.meta.url)` in the examples), and test beneath the `/ltsa.ts/` project path rather than only at a development-server root. ([MDN Worker construction][mdn-worker-constructor], [Langium client setup][mlc-langium-config])
- **Non-goal:** Do not represent a remote checking service as part of GitHub Pages. Map #1 explicitly excludes hosted compilation/checking, accounts, and cloud-synchronized projects.
- **Operational limits:** GitHub documents a 1 GB published-site limit, a 10-minute deployment timeout, soft bandwidth of 100 GB/month and a soft 10 builds/hour limit (the build-rate limit does not apply to custom Actions workflows). Pages supports HTTPS enforcement. A local Worker needs no runtime server operations, but bundle size and browser startup still need measurement. ([Pages limits][pages-limits], [Pages HTTPS][pages-https])

### Worker runtime

- Workers run in a different global context, have no direct DOM access, and communicate through copied/transferred messages. The language server can own parser/workspace state there, but the main thread must render diagnostics, completion lists, and navigation. ([MDN Workers][mdn-workers])
- A Worker loaded from an HTTP(S) URL needs a same-origin entry script. Module imports use CORS; deploy the entry and chunks on the Pages origin and verify a JavaScript MIME type for each. ([Worker construction][mdn-worker-constructor])
- A Worker is not a Node compatibility layer. Node filesystem/process calls and native/Java executables need replacement or a separate desktop entry point. Browser document storage must expose a consistent URI workspace to both editor and server; an LSP `file:` URI in an in-memory workspace does not imply direct access to the user's disk.
- Moving work off the UI thread does not remove CPU/memory costs or guarantee timely cancellation. Large state/graph results also cross a messaging boundary. Benchmark realistic FSP models and keep the language server responsive while heavier analysis runs; #9 should decide whether that requires separate Workers.
- A dedicated Worker has one creating context. `MessagePort` enables explicit routing, but LSP's one-server/one-tool assumption remains. Multiple views of one client-managed workspace are different from multiple independent tools concurrently editing the same server. ([MDN dedicated/shared Workers][mdn-workers], [LSP implementation considerations][lsp-base])

## 5. What can be shared with desktop-editor integrations

Microsoft's Node and browser entry points export the common server API, including feature handlers and `TextDocuments`. `TextDocuments.listen` sets the incremental synchronization default; the companion `vscode-languageserver-textdocument` implementation applies ranged or whole-document updates and provides UTF-16 position conversion. Both transports can use this machinery. The open-document manager does not load unopened files, which need a separate workspace adapter. ([Node entry point][ms-server-node], [browser entry point][ms-server-browser], [document manager][ms-text-documents], [text-document implementation][ms-text-document])

| Share between browser and desktop | Keep environment-specific |
|---|---|
| FSP lexer/parser, semantic model, validation, symbol/index and analysis services | Browser Worker construction, module/asset loading, and main-thread editor integration |
| LSP request handlers for the capabilities selected by #8 | Node stdio/IPC/socket connection setup and process shutdown |
| Document/workspace semantics, URI normalization rules, position/edit algorithms, cancellation propagation | Browser storage/in-memory filesystem versus desktop filesystem and file watching |
| Protocol fixtures and compatibility tests against the standalone TypeScript engine | Monaco/CodeMirror UI, desktop extension commands/views, persistence, and packaging |

Two boundaries are important:

1. **Share implementations, not one live server.** Browser and desktop clients start separate server instances around the same FSP services. LSP does not supply multi-tool concurrent document ownership for sharing one server instance. ([LSP implementation considerations][lsp-base])
2. **Do not equate Monaco with VS Code extension compatibility.** Monaco's own FAQ says an arbitrary VS Code extension will not work in Monaco, while noting that a JavaScript LSP-based server may be portable. Desktop UI and extension APIs therefore remain outside the shared core. ([Monaco FAQ][monaco-readme])

This separation preserves a desktop option without making desktop support a first-release acceptance criterion. #8 must make that criterion explicitly.

## 6. Exclusions and conditional choices

- **Exclude a required remote WebSocket language server from the static first-release baseline.** It needs infrastructure that Pages does not provide and conflicts with the map's no-hosted-checking scope. This does not ban a future opt-in remote integration.
- **Exclude direct use of Node stdio/IPC or the classic Java LTSA executable in a browser Worker.** Reuse the TypeScript engine or make a separate, evidenced Wasm/porting decision; do not assume process portability.
- **Exclude arbitrary VS Code extension reuse as a Monaco benefit.** Only the language-service/protocol layer has a demonstrated portability path.
- **Unmodified FurqanSoftware is insufficient if #8 requires references, cross-file opening or graceful session teardown.** Compare the cost of adding required behavior with the first-party CodeMirror client before taking ownership of a fork.
- **Do not select Monaco solely for breadth.** Its VS Code API compatibility dependencies, version alignment, Worker packaging, and lack of mobile-browser support are real costs. ([Monaco FAQ][monaco-readme], [compatibility/dependencies][mlc-package])
- **Do not adopt Langium or a frontend framework as a side effect of this survey.** The examples demonstrate an integration pattern; they do not resolve FSP parsing compatibility or #9's Angular/Svelte/other-framework comparison.
- **A private editor RPC remains a fallback, not the preferred baseline.** It is reasonable only if #8 deliberately excludes standard LSP/desktop reuse or maintained adapters fail the agreed tests.

## 7. Handoff to decision tickets

No new ticket is necessary: the remaining choices already belong to #8 and #9.

### For #8 — first-release language capabilities

- Select required diagnostics, completion/resolve, hover, navigation/references, formatting/rename, multi-file behavior, and independent desktop-editor acceptance.
- Specify expected latency and stale-result behavior during continuous edits, plus close/reopen and worker-restart behavior.
- Decide full versus incremental synchronization from correctness tests and representative FSP files; define the required position encoding.
- Test both editors against the same FSP fixture: diagnostics appear and clear; delayed diagnostics do not overwrite current ones; completion uses synchronized text; and definition selects the expected range. Include rapid edits, edits during initialization, close/reopen, CRLF and non-BMP Unicode. Add cross-file targets, references and desktop parity if #8 requires them.

### For #9 — browser runtime and frontend stack

- Compare editor candidates using the same #8 fixture and measure integration/bundle/setup cost, accessibility needs, URI/workspace behavior, and framework-host integration.
- Validate the production build at the Pages project base path. Check all editor and language-server Worker assets, graceful shutdown and Worker disposal, and initialization plus document resynchronization after forced restart. Verify separately that a stale request is canceled or its result ignored and that long-running analysis does not block newer edits.
- Decide whether language tooling and heavier compilation/model analysis share a Worker or have separate jobs, using cancellation and responsiveness measurements.
- Choose Angular, Svelte, or another frontend independently of the LSP transport; neither editor candidate forces that choice.

A single-document FSP spike using the same server and Worker transport for both editors would expose the differences in setup, completion behavior, integration with the workbench, and teardown before an editor decision.

## 8. Local-file Worker probe

A targeted Chrome probe on 2026-12-08 tested the deployment constraint left open by the general Worker documentation. The probe used the repository's Puppeteer installation with **Chrome/158.0.8127.91** and opened a local HTML file through `file://`; it did not contact a server.

The essential operations were:

```js
const blobUrl = URL.createObjectURL(new Blob(
  ['postMessage("blob-ok")'],
  { type: 'text/javascript' },
));
new Worker(blobUrl);
new Worker('worker.js');
new Worker('module-worker.js', { type: 'module' });
await navigator.serviceWorker.register('sw.js');
```

Each Worker was observed until it posted a message, raised an error, threw during construction, or exceeded 1.5 seconds. The service-worker registration was caught separately.

| Operation | Observed result |
|---|---|
| Classic Worker from an inline Blob URL | Posted `blob-ok` successfully. |
| External classic `worker.js` from the same file directory | Threw `SecurityError`: the file script could not be accessed from origin `null`. |
| External module `module-worker.js` from the same file directory | Threw the same `SecurityError`. |
| Service-worker registration | Threw `TypeError`: the current origin's `null` URL protocol is unsupported. |

The page reported `isSecureContext === true`, origin `file://`, and `serviceWorker in navigator === true`. Property presence therefore did not imply that registration would work.

This probe establishes that the standalone `file://` artifact can use an inline classic Blob Worker, but cannot rely on external Worker files or service-worker caching. It does not by itself prove a complete LSP bundle or every framework-specific inline-worker plugin; the selected production artifacts must pass that end-to-end acceptance test. These observations inform [ADR 0006](../adr/0006-browser-runtime-and-frontend-stack.md).

## Sources

Repository permalinks identify the source revisions reviewed. Live documentation links point to the relevant official sections.

[pages]: https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages
[pages-limits]: https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
[pages-https]: https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https
[mdn-workers]: https://github.com/mdn/content/blob/05f910ac58a0d451899e6cd083cce702b10f598d/files/en-us/web/api/web_workers_api/using_web_workers/index.md
[mdn-worker-constructor]: https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker
[mdn-terminate]: https://github.com/mdn/content/blob/05f910ac58a0d451899e6cd083cce702b10f598d/files/en-us/web/api/worker/terminate/index.md
[lsp-base]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/specification.md
[lsp-initialize]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/general/initialize.md
[lsp-shutdown]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_includes/messages/3.18/shutdown.md
[lsp-exit]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_includes/messages/3.18/exit.md
[lsp-position]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/types/position.md
[lsp-didopen]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/textDocument/didOpen.md
[lsp-didchange]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/textDocument/didChange.md
[lsp-diagnostics]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/language/publishDiagnostics.md
[lsp-completion]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/language/completion.md
[lsp-definition]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/language/definition.md
[lsp-references]: https://github.com/microsoft/language-server-protocol/blob/463ba9c83cb581819e4f8619d2d6f6c41627598e/_specifications/lsp/3.18/language/references.md
[ms-jsonrpc-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/jsonrpc/src/browser/main.ts
[ms-client-package]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/package.json
[ms-client-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/browser/main.ts
[ms-server-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/server/src/browser/main.ts
[ms-server-node]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/server/src/node/main.ts
[ms-text-documents]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/server/src/common/textDocuments.ts
[ms-text-document]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/textDocument/src/main.ts
[ms-completion]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/common/completion.ts
[ms-definition]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/common/definition.ts
[ms-references]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/common/reference.ts
[ms-client-common]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/common/client.ts
[ms-text-sync]: https://github.com/microsoft/vscode-languageserver-node/blob/4cd3a5a875858ad09810ef7d558561f68103fd0d/client/src/common/textSynchronization.ts
[monaco-readme]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/README.md
[monaco-esm]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/docs/integrate-esm.md
[monaco-lsp-package]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/monaco-lsp-client/package.json
[monaco-lsp-readme]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/monaco-lsp-client/README.md
[monaco-lsp-index]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/monaco-lsp-client/src/index.ts
[mlc-readme]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/README.md
[mlc-client-readme]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/README.md
[mlc-package]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/package.json
[mlc-source]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/src/index.ts
[mlc-lcwrapper]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/src/wrapper/lcwrapper.ts
[mlc-lcworker]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/src/wrapper/lcc/lcWorker.ts
[mlc-langium-config]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/langium-dsl/config/langiumDslConfig.ts
[mlc-langium-server]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/langium-dsl/worker/langium-server.ts
[mlc-port-client]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/statemachine/main.ts
[mlc-port-server]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/statemachine/worker/statemachine-server-port.ts
[cm-ref]: https://codemirror.net/docs/ref/#lsp-client
[cm-lint]: https://codemirror.net/docs/ref/#lint.linter
[cm-complete]: https://codemirror.net/docs/ref/#autocomplete.CompletionSource
[cm-view-update]: https://codemirror.net/docs/ref/#view.ViewUpdate
[cm-change-set]: https://codemirror.net/docs/ref/#state.ChangeSet
[cm-lsp-package]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/package.json
[cm-lsp-client]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/client.ts
[cm-lsp-index]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/index.ts
[cm-lsp-completion]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/completion.ts
[cm-lsp-diagnostics]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/diagnostics.ts
[cm-lsp-definition]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/definition.ts
[cm-lsp-references]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/references.ts
[cm-lsp-workspace]: https://github.com/codemirror/lsp-client/blob/97bb453eb772a6a1dbd70ccd3b68fd2b89de28cd/src/workspace.ts
[cmls-package]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/package.json
[cmls-readme]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/README.md
[cmls-jsonrpc]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/jsonrpc.ts
[cmls-plugin]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/plugin.ts
[cmls-pos]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/pos.ts
[cmls-completion]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/completion.ts
[cmls-definition]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/definition.ts
[cmls-index]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/index.ts
[cmls-worker-demo]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/docs/worker-transport.js
[langium]: https://github.com/eclipse-langium/langium/blob/dc0cf2be7698ee6ad3e5c6f80c74886c212687ac/README.md
