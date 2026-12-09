# Graph renderer integration

## Svelte component

```svelte
<script lang="ts">
  import type { Lts } from '../../src/graph-document.js';
  import GraphView from './graph/GraphView.svelte';
  import type { GraphOverlays } from './graph/adapter.js';

  export let graph: Lts;
  export let overlays: GraphOverlays = {};
</script>

<GraphView
  {graph}
  {overlays}
  onStateSelect={stateId => {
    // Select/replay/inspect this public graph state id.
  }}
/>
```

The complete component API is:

| Prop | Type | Default | Meaning |
| --- | --- | --- | --- |
| `graph` | `Lts` from `src/graph-document.ts` | required | Validated `ltsa.lts` version 1 document. Replace it rather than mutating it. |
| `overlays` | `GraphOverlays` | `{}` | Public numeric state/transition ids for current replay, trace, witness, and participant highlighting, plus optional participant component names. |
| `onStateSelect` | `((stateId: number) => void) \| undefined` | `undefined` | Receives canvas taps and equivalent text-button selections. Buttons are disabled when omitted. |

`GraphOverlays` accepts `currentStates`, `traceStates`, `traceTransitions`, `witnessStates`, `witnessTransitions`, `participantStates`, and `participantNames`. Arrays are copied and never mutated. For an animation snapshot, pass the component's current state in `currentStates`; put its last transition id in `traceTransitions`; add that state to `participantStates` when its component index is in `snapshot.overlay.participatingComponents`. Witness prefix/cycle transition ids and their endpoint states map directly to the witness fields.

Current, trace, witness, and participant overlays have visible **C/T/W/P** labels as well as double/dashed/dotted/underlay styling. Initial, end, error, and tau relations also have text/shape cues. The live overlay summary, legend, state buttons, and transition table provide non-canvas equivalents. The “Directed labelled transitions…” summary is a native disclosure in both rendering modes and starts collapsed; in canvas mode it is nested inside “Text graph and state actions.” The table retains its screen-reader caption when opened.

The component runs Dagre only at or below **200 states and 1,000 transitions**. Larger graphs create no Cytoscape instance and display **400 transition rows per page** inside the disclosure. Every transition page has source/target state actions. State actions are also bounded to 400 per state page, so isolated states in oversized documents remain selectable. Small graphs have the same controls inside a “Text graph and state actions” disclosure.

Viewport controls support zoom, fit, reset, pointer pan/zoom, keyboard pan/zoom, and native full-screen entry/exit. Fullscreen resizing fits the existing viewport without running Dagre again. Updating only `overlays` changes element data/classes in place: it does not run Dagre, recreate Cytoscape, refit, or reset pan/zoom. Reusing a graph content id likewise preserves layout. Component destruction disposes Cytoscape and all observers/listeners.

## Imperative class

```ts
import { GraphRenderer } from './graph/GraphRenderer.js';

const renderer = new GraphRenderer({
  container, // dedicated HTMLElement with a nonzero height
  graph,
  overlays,
  onStateSelect,
});

renderer.update({ graph: nextGraph, overlays: nextOverlays, onStateSelect });
renderer.zoomIn();
renderer.zoomOut();
renderer.panBy(40, 0);
renderer.fit();
renderer.resetViewport();
renderer.refreshTheme();
console.log(renderer.renderMode, renderer.layoutRevision, renderer.getViewport());
renderer.dispose();
```

`renderMode` is `dagre | text`; the class deliberately creates no canvas for oversized graphs. In application code, prefer `GraphView`, which supplies the corresponding textual fallback. `layoutRevision` increments only for actual Dagre runs and is useful for integration assertions. All interaction methods are safe no-ops in text mode. Calling update/interaction methods after `dispose()` throws; `dispose()` itself is idempotent.

`adapter.ts` exports the DOM-independent `translateGraph`, `getGraphRenderMode`, `canUseAutomaticLayout`, `getTransitionPage`, overlay normalization/description helpers, and limit constants for hosts and tests.

## Verification

From the repository root (Node 24):

```sh
node --test test/graph-adapter.test.mjs
LTSA_GRAPH_BROWSER=1 node --test test/graph-adapter.test.mjs
npx svelte-check --tsconfig ./web/graph/tsconfig.json
```

The first command runs DOM-independent translation/bounds/immutability tests and skips Chromium. The opt-in browser run builds the single-file fixture with Vite, then checks no-relayout replay, zoom, equivalent selection actions, 400-row transition and state pagination, mobile overflow, disposal, zero browser/network errors, and axe scans of both rendering modes. No package-script change is needed.
