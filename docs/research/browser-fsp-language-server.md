# Browser-based FSP language-server options

- **Research for:** [ltsa.ts#3](https://github.com/davprs/ltsa.ts/issues/3)
- **Parent map:** [ltsa.ts#1](https://github.com/davprs/ltsa.ts/issues/1)
- **Evidence snapshot:** 2026-12-08
- **Status:** Survey complete. The recommendations below inform [#8](https://github.com/davprs/ltsa.ts/issues/8) and [#9](https://github.com/davprs/ltsa.ts/issues/9); they are not decisions about the first-release capability set, editor, frontend framework, or implementation architecture.

The survey covers Monaco + TypeFox `monaco-languageclient`, CodeMirror 6 native APIs, CodeMirror 6 + FurqanSoftware `codemirror-languageserver`, and Microsoft's browser LSP/JSON-RPC Worker transport. Editor integration and server transport are separate choices. Statements labeled as facts or demonstrated behavior are tied to official documentation or first-party source; limitations distinguish source evidence from untested behavior. Complexity ratings and recommendations are engineering judgments, not upstream claims. No frontend framework is selected and no application implementation is included.

## Executive conclusion

### Verified facts

- GitHub Pages serves static HTML, CSS, and JavaScript. A project site is normally published below `/<repositoryname>/`. It can serve an editor and Worker bundles, but static hosting does not supply a persistent language-server process or WebSocket service. Hosted compilation and checking are also explicitly outside map #1. ([GitHub Pages][pages])
- Microsoft provides browser LSP/JSON-RPC entry points. `BrowserMessageReader` and `BrowserMessageWriter` accept a `MessagePort`, `Worker`, or `DedicatedWorkerGlobalScope` and pass message objects with `postMessage`. The browser `LanguageClient` accepts a `Worker` or asynchronously supplied `Worker | MessageTransports`; the browser server exposes `createConnection(reader, writer)`. ([browser JSON-RPC][ms-jsonrpc-browser], [browser client][ms-client-browser], [browser server][ms-server-browser])
- A Worker runs separately from the UI thread and cannot directly manipulate the DOM. Editor UI therefore stays on the main thread even when parsing and language analysis run in a Worker. Worker messages are copied or transferred rather than implicitly sharing object instances. ([MDN Workers][mdn-workers])
- `monaco-languageclient` has maintained examples for both a browser-Worker language server and server-backed WebSocket connections. Its examples that need no backend are deployed on GitHub Pages. ([integration overview][mlc-readme])
- CodeMirror 6 has first-party asynchronous lint and completion primitives, but the LSP connector surveyed here is the community `codemirror-languageserver` package. That connector documents diagnostics, completion and resolve, hover, definition/declaration/type definition, highlights, formatting, and rename. ([CodeMirror lint][cm-lint], [CodeMirror autocomplete][cm-complete], [connector features][cmls-readme])

### Recommendations, not decisions

1. **Use a browser-local, dedicated-Worker LSP as the baseline candidate for the static workbench.** Keep the editor and DOM on the main thread, give documents stable URIs, and use a browser workspace/filesystem adapter. This is the only surveyed LSP deployment that meets the static-site and no-hosted-checking constraints without another service.
2. **Carry Monaco + `monaco-languageclient` and CodeMirror 6 + `codemirror-languageserver` forward as the two editor candidates.** Monaco is the leading candidate when broad standard-client behavior and lower protocol-adapter risk matter more than dependency and setup weight. CodeMirror is credible when its narrower, modular feature surface is sufficient and its Worker/lifecycle adapters pass the acceptance tests. Do not choose between them until #8 defines the required features.
3. **Use direct Worker messaging first; add `MessagePort` only when a demonstrated routing need justifies it.** A port does not make one LSP server safely shareable by independent tools. Treat WebSocket transport as an optional external-backend deployment, not an acceptance path for this static first release. Keep stdio/IPC for desktop processes.
4. **Share FSP analysis and LSP feature handlers with desktop integrations, not editor UI or a live server process.** Use separate browser and Node entry points and separate storage/process adapters. Whether independent desktop-editor use is required remains a question for #8.
5. **Do not build an editor-specific private protocol merely to avoid LSP.** It could support a deliberately minimal editor, but it would duplicate document lifecycle, position/range conversion, cancellation, diagnostics, and desktop-client integration. A custom CodeMirror LSP adapter is similarly a fallback if the community connector fails an evidenced requirement, not the starting point.
6. **Keep graph generation and model analysis outside the language-editing request path by default.** A Worker isolates computation from the DOM but does not make unbounded analysis cheap or cancellable. The number and ownership of runtime Workers belong to #9; practical graph limits remain open in #1.

## 1. Editor integration options

The rows separate what the sources demonstrate from the project recommendation inferred from them.

| Option | Demonstrated support | What it requires | Limitations and what it rules out | Relative complexity / fit |
|---|---|---|---|---|
| **Monaco + `monaco-languageclient` + Microsoft browser LSP libraries** | The integration connects Monaco to language servers in a browser Worker or through WebSocket. Its Langium example constructs a module Worker with `new URL(..., import.meta.url)` and starts a server using `BrowserMessageReader`, `BrowserMessageWriter`, and `createConnection`. The repository publishes examples without a backend to GitHub Pages. Monaco models are URI-keyed, and Monaco providers supply smart editor features that often map to LSP. ([overview][mlc-readme], [client setup][mlc-langium-config], [Worker server][mlc-langium-server], [Monaco concepts][monaco-readme]) | Monaco's ESM/Worker packaging; a compatible `monaco-editor`, `@codingame/monaco-vscode-api`, and `monaco-languageclient` version set; one-time VS Code API initialization; language-client startup/disposal; consistent model/workspace URIs; and an in-memory or browser-backed workspace. The surveyed release is `monaco-languageclient` 11.0.3, aligned with Monaco 0.57.0 and a specific VS Code API release. ([package compatibility][mlc-readme], [client dependencies][mlc-package], [Monaco ESM][monaco-esm]) | This is more than the standalone Monaco text editor: the current client depends on the VS Code API compatibility packages. Arbitrary VS Code extensions do **not** run in Monaco merely because an LSP can; Monaco also explicitly says mobile browsers are unsupported. No React wrapper or frontend framework is required by the underlying integration. ([Monaco FAQ][monaco-readme], [client dependencies][mlc-package]) | **Medium integration / high dependency and packaging weight; lowest custom LSP-to-editor mapping of the surveyed options.** Leading candidate if #8 needs a broad LSP surface. A spike must still prove the exact required features rather than assume every LSP method or VS Code UI feature works. |
| **CodeMirror 6 + community `codemirror-languageserver`** | Version 1.24.0 documents diagnostics, completion/resolve, hover, three navigation requests, highlights, formatting, and rename. It supports full or incremental synchronization, a client shared by editor instances, WebSocket, and a custom string-based `Transport`. ([version][cmls-package], [features/options][cmls-readme], [transport contract][cmls-jsonrpc], [implementation][cmls-plugin]) | CodeMirror extensions plus the community package; a custom Worker transport for the static baseline; URI/document ownership; FSP syntax highlighting separately if desired; and acceptance tests for every required request, update, and lifecycle path. Microsoft's object-based browser readers/writers cannot simply be substituted for the connector's string transport without serialization adaptation. | The built-in navigation command updates the selection only when the returned URI is the current document; cross-document navigation needs host workspace handling. The source's notification surface includes `didOpen` and `didChange`, but not `didClose`/`didSave`, and it answers server-to-client requests with `null`. Its advertised capabilities are therefore not evidence of full LSP coverage. Position conversion adds LSP `character` directly to a CodeMirror offset, so the integration should constrain the server to the default UTF-16 encoding or add explicit conversion. ([navigation/lifecycle/requests][cmls-plugin], [positions][cmls-pos], [LSP positions][lsp-position]) | **Medium initial integration, rising to high if #8 requires broad workspace behavior.** Attractive modular editor candidate, but the connector must be pinned and audited. A documented feature name alone does not establish multi-file correctness, cancellation, or stale-result handling. |
| **Custom LSP adapter for CodeMirror or Monaco, using Microsoft browser JSON-RPC/LSP transport** | The Microsoft libraries supply message connections and protocol types; Monaco and CodeMirror separately supply provider/extension primitives. ([browser JSON-RPC][ms-jsonrpc-browser], [Monaco concepts][monaco-readme], [CodeMirror lint][cm-lint]) | Implement and test editor registration, LSP capability negotiation, open/change/close ownership, diagnostic stores, completion/resolve, navigation across URIs, positions/edits, cancellation, stale responses, errors, restart, and disposal. A full `vscode-languageclient` host also needs the VS Code API services it expects; the Worker constructor alone is not an editor adapter. ([browser client][ms-client-browser], [Monaco VS Code API usage][mlc-client-readme]) | Avoids the surveyed connector's limitations but takes ownership of precisely the protocol behavior mature adapters exist to provide. It does not remove the need for an editor UI integration. | **High and easy to underestimate.** Justified only by a demonstrated mismatch in both maintained integrations or a deliberately tiny, explicitly bounded protocol surface. |
| **Editor-native providers/extensions with private Worker RPC, no browser LSP** | Monaco providers and CodeMirror lint/completion sources can call arbitrary asynchronous language services. ([Monaco concepts][monaco-readme], [CodeMirror lint][cm-lint], [CodeMirror autocomplete][cm-complete]) | A second document-sync and request protocol plus all result mappings and lifecycle handling. Desktop interoperability needs a separate LSP wrapper around the same analyzer. | Rules out directly reusing LSP feature handlers and standard desktop clients in the browser path. It can reduce initial surface for a minimal editor, but it increases the number of contracts to test. | **Medium for a deliberately tiny feature set; high over the full lifecycle.** Not recommended as the default when LSP is already a project goal. |

### Orthogonal alternative: Langium

Langium is a TypeScript language-engineering framework with built-in LSP support, not an editor or transport. The Worker examples above use it and show that a Langium server can run with an empty filesystem in a browser. That proves deployment feasibility, **not** classic Java LTSA/FSP compatibility. Adopting it would be a separate parser/language-service architecture decision and must not be inferred from the editor examples. ([Langium overview][langium], [Worker example][mlc-langium-server])

Likewise, the repository's clangd-over-Wasm prototype shows that some non-JavaScript servers can be ported to a Worker, but it is explicitly marked as evolving. It is not evidence that the classic Java LTSA process can run unchanged on GitHub Pages. The planned TypeScript FSP server must be browser-runnable JavaScript/TypeScript (or deliberately ported to Wasm). ([example inventory][mlc-readme])

## 2. Transport options

| Transport | Verified behavior | Project consequence |
|---|---|---|
| **Dedicated Worker** | Microsoft browser readers/writers support `Worker` and `DedicatedWorkerGlobalScope`; `vscode-languageclient/browser` accepts a Worker directly. ([reader/writer][ms-jsonrpc-browser], [client][ms-client-browser]) | **Recommended baseline.** Runs locally on the user's device and needs no language-server backend. The server must not depend on DOM, Node process APIs, or unrestricted native filesystem access. Use bundler-resolved Worker URLs and test the deployed project-site base path. |
| **`MessageChannel` / `MessagePort`** | The same Microsoft reader/writer accepts `MessagePort`. `monaco-languageclient` includes an example transferring one port into a Worker while LSP uses that channel. ([reader/writer][ms-jsonrpc-browser], [MessagePort client example][mlc-port-client], [MessagePort server example][mlc-port-server]) | **Optional local variant, not a requirement.** Useful when the application must route or transfer a channel. It adds lifecycle/routing complexity and does not by itself authorize multiple independent LSP clients to edit one server workspace. LSP 3.18 says the protocol currently assumes one server serves one tool. ([LSP implementation considerations][lsp-base]) |
| **WebSocket** | `monaco-languageclient`/`vscode-ws-jsonrpc` and `codemirror-languageserver` support WebSocket. The Monaco repository's JSON, Python, Groovy, and Java examples require separately run server applications; its no-backend examples use browser-side language servers instead. ([Monaco examples][mlc-readme], [CodeMirror transport][cmls-jsonrpc]) | Technically viable only with a language-server endpoint outside GitHub Pages. A public hosted endpoint conflicts with map #1's no-hosted-checking scope; a user-run localhost endpoint adds a separate installation and is not a standalone static-workbench acceptance path. Keep as a future/deployment option only. |
| **stdio, pipes, native sockets, Node IPC** | LSP describes these process communication channels, and Microsoft provides a separate Node server entry point. ([LSP implementation considerations][lsp-base], [Node server][ms-server-node]) | **Desktop/Node only.** A browser Worker cannot spawn a native process or inherit stdio. These are appropriate for a desktop adapter reusing the same FSP language services, not for GitHub Pages. |
| **Main-thread/in-page language service** | The Monaco integration retains a legacy browser example, while describing the Worker option as easing client-side implementation and separation. ([example inventory][mlc-readme]) | Possible for small synchronous operations, but it gives up Worker isolation and can make editing compete with parsing/checking on the UI thread. Not the recommended baseline for compiler or model-analysis workloads. |

### Framing is transport-specific

The LSP base specification describes `Content-Length`-framed JSON-RPC messages for its stream protocol. Microsoft's **browser** reader/writer instead receives `event.data` and calls `postMessage(msg)` with message objects; no stdio header parser belongs between those classes and a Worker. By contrast, `codemirror-languageserver`'s custom `Transport` sends and receives **strings**. A Worker adapter for that package must bridge the two representations deliberately. Do not combine the APIs on the assumption that all LSP transports have identical wire framing. ([LSP base protocol][lsp-base], [Microsoft browser transport][ms-jsonrpc-browser], [CodeMirror transport][cmls-jsonrpc])

## 3. Diagnostics, completion, navigation, and update obligations

LSP standardizes the requests and state ownership, not the editor's visual presentation. Whichever editor is chosen must satisfy the following contract for the capabilities that #8 selects.

| Area | Verified protocol behavior | Integration obligation / unresolved choice |
|---|---|---|
| **Diagnostics** | `textDocument/publishDiagnostics` is server-to-client. Diagnostics are owned by the server; it recomputes them after changes and clears them when appropriate, including sending an empty set. ([publishDiagnostics][lsp-diagnostics]) | Map URI/range/severity/message to the correct editor document, display and clear markers, and avoid applying results for an obsolete document state. For multiple documents, define close behavior and which diagnostics survive it. The CodeMirror connector handles current-document notifications; broader lifecycle behavior needs work. |
| **Completion** | The client sends `textDocument/completion`; `completionItem/resolve` can defer expensive details/documentation when supported. Before requesting information, the client must synchronize document state. ([completion][lsp-completion], [didChange][lsp-didchange]) | Translate trigger context, text edits/additional edits, documentation, and resolve support; cancel or ignore obsolete requests; and test rapid typing. The CodeMirror package explicitly advertises no snippet support in its client capabilities, so snippets must not be a hidden first-release assumption. ([connector capabilities][cmls-plugin]) |
| **Navigation** | Definition returns `Location`, `Location[]`, `LocationLink[]`, or null depending on capabilities/result. Positions are zero-based line/character pairs, with character encoding negotiated during initialization and UTF-16 as the default. ([definition][lsp-definition], [position][lsp-position]) | Resolve returned URIs through the workspace, open/select the target model/document, and map ranges with the negotiated encoding. Same-file navigation alone is not multi-file navigation. #8 must decide whether references, declaration, type definition, or cross-file targets are required; the CodeMirror connector does not list references among its implemented requests. |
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
- **Requirement:** Build the editor, language server, and every Worker as deployable assets. Resolve Worker URLs through the bundler (`new URL(..., import.meta.url)` in the examples), and test beneath the actual `/ltsa.ts/` project path rather than only at a development-server root. ([MDN Worker construction][mdn-workers], [Langium client setup][mlc-langium-config])
- **Non-goal:** Do not represent a remote checking service as part of GitHub Pages. Map #1 explicitly excludes hosted compilation/checking, accounts, and cloud-synchronized projects.

### Worker runtime

- Workers run in a different global context, have no direct DOM access, and communicate through copied/transferred messages. The language server can own parser/workspace state there, but the main thread must render diagnostics, completion lists, and navigation. ([MDN Workers][mdn-workers])
- A Worker is not a Node compatibility layer. Node filesystem/process calls and native/Java executables need replacement or a separate desktop entry point. Browser document storage must expose a consistent URI workspace to both editor and server; an LSP `file:` URI in an in-memory workspace does not imply direct access to the user's disk.
- Moving work off the UI thread does not remove CPU/memory costs or guarantee timely cancellation. Large state/graph results also cross a messaging boundary. Benchmark realistic FSP models and keep the language server responsive while heavier analysis runs; #9 should decide whether that requires separate Workers.
- A dedicated Worker has one creating context. `MessagePort` enables explicit routing, but LSP's one-server/one-tool assumption remains. Multiple views of one client-managed workspace are different from multiple independent tools concurrently editing the same server. ([MDN dedicated/shared Workers][mdn-workers], [LSP implementation considerations][lsp-base])

## 5. What can be shared with desktop-editor integrations

Microsoft's Node and browser packages share common LSP server concepts but have different connection entry points. The Node entry point exposes process transports; the browser entry point accepts browser readers/writers. This supports reuse at the language-service boundary, not identical bootstrapping code. ([Node entry point][ms-server-node], [browser entry point][ms-server-browser])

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
- **Do not select `codemirror-languageserver` on its README feature list alone.** Cross-document navigation, close/save lifecycle, server-to-client requests, encoding, cancellation, and stale-result behavior are explicit audit gates.
- **Do not select Monaco solely for breadth.** Its VS Code API compatibility dependencies, version alignment, Worker packaging, and lack of mobile-browser support are real costs. ([Monaco FAQ][monaco-readme], [compatibility/dependencies][mlc-package])
- **Do not adopt Langium or a frontend framework as a side effect of this survey.** The examples demonstrate an integration pattern; they do not resolve FSP parsing compatibility or #9's Angular/Svelte/other-framework comparison.
- **A private editor RPC remains a fallback, not the preferred baseline.** It is reasonable only if #8 deliberately excludes standard LSP/desktop reuse or maintained adapters fail the agreed tests.

## 7. Handoff to decision tickets

No new ticket is necessary: the remaining choices already belong to #8 and #9.

### For #8 — first-release language capabilities

- Select required diagnostics, completion/resolve, hover, navigation/references, formatting/rename, multi-file behavior, and independent desktop-editor acceptance.
- Specify expected latency and stale-result behavior during continuous edits, plus close/reopen and worker-restart behavior.
- Decide full versus incremental synchronization from correctness tests and representative FSP files; define the required position encoding.
- If CodeMirror remains a candidate, make the connector limitations in section 1 explicit pass/fail tests. If Monaco remains a candidate, test the same contract rather than assuming breadth.

### For #9 — browser runtime and frontend stack

- Compare editor candidates using the same #8 fixture and measure integration/bundle/setup cost, accessibility needs, URI/workspace behavior, and framework-host integration.
- Validate a production build at the GitHub Pages project base path, including module Worker loading and restart/disposal.
- Decide whether language tooling and heavier compilation/model analysis share a Worker or have separate jobs, using cancellation and responsiveness measurements.
- Choose Angular, Svelte, or another frontend independently of the LSP transport; neither editor candidate forces that choice.

A thin vertical spike is the appropriate next engineering evidence: one FSP document, diagnostics that clear, completion during edits, definition navigation, update versioning, and Worker shutdown/restart. Add cross-document and desktop cases only if #8 makes them requirements. This research branch intentionally contains no application implementation.

## Sources

All repository permalinks below identify the exact source revision reviewed. Live GitHub documentation is linked to its specific official page.

[pages]: https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages
[mdn-workers]: https://github.com/mdn/content/blob/05f910ac58a0d451899e6cd083cce702b10f598d/files/en-us/web/api/web_workers_api/using_web_workers/index.md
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
[ms-jsonrpc-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/jsonrpc/src/browser/main.ts
[ms-client-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/client/src/browser/main.ts
[ms-server-browser]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/server/src/browser/main.ts
[ms-server-node]: https://github.com/microsoft/vscode-languageserver-node/blob/927db667a164b4d9db60d56ed51eab1271e6d819/server/src/node/main.ts
[monaco-readme]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/README.md
[monaco-esm]: https://github.com/microsoft/monaco-editor/blob/e9e9150579fa9c3681559eb8370e8df10d9f01b3/docs/integrate-esm.md
[mlc-readme]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/README.md
[mlc-client-readme]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/README.md
[mlc-package]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/client/package.json
[mlc-langium-config]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/langium-dsl/config/langiumDslConfig.ts
[mlc-langium-server]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/langium-dsl/worker/langium-server.ts
[mlc-port-client]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/statemachine/main.ts
[mlc-port-server]: https://github.com/TypeFox/monaco-languageclient/blob/661fa992fa968921653900032577e35ab7dd87d3/packages/examples/src/langium/statemachine/worker/statemachine-server-port.ts
[cm-lint]: https://github.com/codemirror/lint/blob/a73629893c436da6e39fe9813ad2e2a5f7c98601/src/lint.ts
[cm-complete]: https://github.com/codemirror/autocomplete/blob/9a01794def6f9f12468805dce2d687b7548ff469/src/completion.ts
[cmls-package]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/package.json
[cmls-readme]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/README.md
[cmls-jsonrpc]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/jsonrpc.ts
[cmls-plugin]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/plugin.ts
[cmls-pos]: https://github.com/FurqanSoftware/codemirror-languageserver/blob/5103fc11e60966117769e844cfb894cca9ad4051/src/pos.ts
[langium]: https://github.com/eclipse-langium/langium/blob/dc0cf2be7698ee6ad3e5c6f80c74886c212687ac/README.md
