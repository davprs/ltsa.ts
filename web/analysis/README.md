# Production analysis Worker adapter

This directory implements ADR 0006's analysis-Worker boundary over the public engine API in `src/index.ts`.
It has no Svelte, CodeMirror, renderer, language-Worker, DOM, filesystem, or network dependency in the protocol/runtime.

## Entry points

- `protocol.ts` — `ltsa.analysis` version `1` request/response identity, semantic result, and explicit graph-wire types.
- `graph-transfer.ts` — versioned typed-column encoding and bounded asynchronous graph decode/validation.
- `runtime.ts` — `AnalysisRuntime` and `installAnalysisWorker`; owns `CompiledModel`, graph registries, and live sessions.
- `worker.ts` — dedicated Worker bundle entry point. Bundle this file for the classic Blob-backed offline Worker as well as the Pages Worker.
- `client.ts` — main-thread `AnalysisClient`, `AnalysisClientError`, Worker-like transport interface, and structured lifecycle status.
- `index.ts` — public adapter exports (it does not install a Worker as an import side effect).

Every request and response carries protocol/version, runtime generation, request ID, document URI/version, target, and operation. A compile target of `""` selects the engine default. Returned `modelId` and `sessionId` strings are opaque and generation-scoped. Graph IDs remain the engine's deterministic content identities and are resolved only within their owning model/document.

## Graph transport

`AnalysisRuntime.handleMessage()` continues to return semantic `AnalysisResponse` values containing complete ordinary `Lts` object rows. Immediately before `postMessage`, `installAnalysisWorker()` converts every graph in compile/model and graph-operation responses to `ltsa.graph-columns` version `1`. IDs/endpoints use `Float64Array`, kinds use `Uint8Array`, and action indexes use `Uint32Array`; the action dictionary preserves `tau`, Unicode, and labels outside the visible alphabet. The `states` and `transitions` columns retain their complete lengths for raw transport observers.

Each outgoing column is freshly allocated and its buffer is transferred. Engine-owned graphs remain attached in the Worker registry for transformations, checks, traversal, animation, and byte-equivalent AUT/DOT/JSON exports. The typed representation is a wire contract, not an `Lts` JSON document and not a truncated graph summary.

`AnalysisClient` removes graph columns from the response shell before generic JSON validation, then validates and materializes each graph privately in row/time-bounded batches. It yields between batches and publishes only a complete graph. Active decoding retains the sequential request slot; stale documents, cancellation, restart, disposal, malformed columns, and duplicate responses cannot expose partial output or settle a later request.

## Operations

| Group | Operations | Result |
| --- | --- | --- |
| Compilation | `compile`, `model.get`, `model.dispose` | Model metadata, components, explicit composition outcome, completed original graph or `null` |
| Graphs | `graph.original`, `graph.document`, `graph.minimize`, `graph.determinize` | Complete versioned graph document |
| Checks | `check.safety`, `check.progress`, `check.assertion` | Engine satisfied/violation/inconclusive result |
| Derived inspections | `inspect.internalActionCycle`, `inspect.actionAvoidance` | Engine inspection result and optional witness |
| Witnesses | `witness.validate` | Independently validated graph-bound certificate |
| Exports | `export.aut`, `export.dot`, `export.json` | `{ format, graphId, text }`; JSON is serialized graph-document text |
| Traversal | `traversal.create`, `.restore`, `.snapshot`, `.eligible`, `.step`, `.back`, `.forward`, `.reset`, `.loadWitness` | Opaque session handle, transitions, or traversal snapshot |
| Synchronized animation | `animation.create`, `.restore`, `.snapshot`, `.eligible`, `.step`, `.back`, `.forward`, `.reset`, `.loadWitness` | Opaque session handle, alternatives, or animation snapshot |
| Session cleanup | `session.dispose` | Explicit disposal acknowledgement |

Graph-taking operations accept `modelId` and optional `graphId` (default: completed original). Transformed graphs become available for subsequent checks, exports, witnesses, and traversal through their returned graph ID. Progress and assertion options select transformed graphs with the same `graphId`; witnesses are never mapped to a different graph.

ADR 0008's browser profile is explicit in the adapter defaults: 100,000 generated/component/tableau states and a separate 10,000,000-work-step defensive ceiling (the ADR's independent transition ceiling is 500,000). Operation options can deliberately override those ceilings (`ANALYSIS_DEFAULT_MAX_STATES`, `ANALYSIS_DEFAULT_MAX_TRANSITIONS`, and `ANALYSIS_DEFAULT_MAX_STEPS` export the defaults); the request payload records the selected values and engine diagnostics report actual limit outcomes.

## Client use

```ts
const client = new AnalysisClient(() => new Worker(analysisWorkerUrl), { maxPending: 32 });
const identity = { document: { uri: 'file:///model.fsp', version: 7 }, target: 'SYSTEM' };
const compiled = await client.request('compile', identity, { source });
if (compiled.original) {
  const safety = await client.request('check.safety', identity, { modelId: compiled.model.modelId });
  // A violation or inconclusive check is a completed result, not a transport failure.
}
```

Operation failures reject with `AnalysisClientError`, which exposes `code`, engine/protocol `diagnostics`, and complete request identity. The client has one in-flight request and a bounded active-plus-queued queue. A newer document version rejects older queued requests before they reach the Worker. Responses with stale identity/document versions reject the matching request; duplicate or unsolicited responses are ignored and cannot settle a later request.

`status` reports `ready`, `busy`, `cancelling`, `unavailable`, or `disposed`, plus generation, active request, pending/queued counts, and detail. Worker failure rejects all affected requests and enters `unavailable`; `restart()` creates a fresh generation. `cancel()` and `restart()` terminate and recreate only the Worker supplied by this client's factory. `dispose()` is terminal.

## Recovery and honest limits

- Engine calls are synchronous. An active call cannot consume a normal Worker cancellation message. `cancel()` therefore rejects active and queued requests, terminates the Worker, and creates a new generation without partial output. It does not touch the language Worker.
- Restart invalidates every old model/session handle. Recovery intentionally recompiles authoritative source and then uses `traversal.restore` or `animation.restore` with an explicitly retained, validated snapshot. No automatic hidden restoration is claimed.
- Component-only and inconclusive compilation preserve reusable components and synchronized manual animation, but have `original: null`. Operations requiring an original graph return `graph-unavailable`; Progress/assertions preserve the engine's inconclusive result where applicable.
- The public engine requires a completed original graph for **animation witness loading**. That operation returns an engine diagnostic on component-only/inconclusive models; the adapter does not substitute an unverified component trace. Manual animation remains available. Generic traversal witness loading works against any selected completed graph.
- Automatic uncontrolled animation **Run**, AUT import, and other operations absent from the public engine API are not exposed or simulated.

Run the focused checks without changing package scripts:

```sh
PATH=/tmp/opencode/node24/bin:$PATH ./node_modules/.bin/tsc -p web/analysis/tsconfig.json
PATH=/tmp/opencode/node24/bin:$PATH node --test test/analysis-runtime.test.mjs
```
