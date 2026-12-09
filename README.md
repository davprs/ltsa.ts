# LTSA.ts — TypeScript engine and browser workbench

**[Open the production workbench on GitHub Pages](https://davprs.github.io/ltsa.ts/)**

`ltsa.ts` compiles Finite State Processes (FSP) into labelled transition systems (LTSs). The standalone engine is an ES module with TypeScript declarations and no runtime dependencies. It runs in Node.js or a browser Worker without Java, a DOM, or a hosted analysis service. The production website adds a nine-lesson guide, a CodeMirror/LSP editor, local graph and verification tools, and source-only persistence.

```ts
import { checkSafety, compile, minimize } from 'ltsa.ts';

const result = compile(`
  SWITCH = (on -> off -> SWITCH).
  ||SWITCHES = forall [i:1..2] switch[i]:SWITCH.
`, 'SWITCHES');

if (result.ok && result.lts) {
  const transformed = minimize(result.lts);
  if (transformed.ok) console.log(transformed.value.states.length);
  const safety = checkSafety(result.lts);
  console.log(safety.kind);
} else if (!result.ok) {
  console.log(result.diagnostics);
} else {
  console.log(result.composition); // component-only or inconclusive
}
```

`compile` accepts an optional target name. Without one it selects the first composition in source order, or the first process if there is no composition. A host can opt into the last composition with `{ automaticTarget: 'last' }`; an explicit target still takes precedence. The production workbench uses that opt-in last-composition preference for **Automatic**, while its controlled Target selector lists only explicitly restored or discovered targets. An LTS has a visible action alphabet, an initial state, states, and labelled edges. Internal actions appear as `tau` on edges. `STOP` is a state with no outgoing transitions; `END` marks successful termination. Source diagnostics use zero-based UTF-16 offsets. Like Java LTSA, the compiler can report a warning and route to `ERROR` when a local state reference is undefined.

Transformations return new graphs. Keep `result.lts` if you need to restore the original view after minimizing. Classic LTSA has no separate graph-maximization command. Check the original LTS when internal cycles or unminimized traces matter.

| Operation | Result |
| --- | --- |
| `minimize(lts)` | An operation result containing a graph reduced modulo weak bisimulation |
| `determinize(lts)` | An operation result containing a deterministic graph over visible actions |
| `checkSafety(lts)` | A satisfied verdict or the shortest reachable deadlock/`ERROR` witness |
| `checkProgress(result.model)` | Progress verdicts and terminal-set witnesses under Fair Choice |
| `inspectInternalActionCycle(lts)` | A reachable internal-action cycle, with its limited diagnostic claim made explicit |
| `inspectActionAvoidance(lts, actions)` | A reachable closed walk avoiding the requested actions, without assuming fairness |
| `checkAssertion(result.model, 'NAME')` | An FLTL verdict and, for a violation, a graph-bound counterexample; Fair Choice can be disabled with `{ fairChoice: false }` |

## FSP language services

The environment-neutral editor core is available separately from the engine root:

```ts
import { FspLanguageService } from 'ltsa.ts/language';

const language = new FspLanguageService();
const opened = language.open('file:///example.fsp', 'P = (a -> P).', 1);
console.log(opened.value.diagnostics);

const hover = language.hover('file:///example.fsp', { line: 0, character: 10 });
const changed = language.change('file:///example.fsp', 'P = (b -> P).', 2);
console.log(language.isCurrent(opened), language.isCurrent(changed)); // false, true
```

`FspLanguageService` keeps named documents independent and provides recovering diagnostics, supported-only completion, hover, definition, references, rename, formatting, diagnostic-backed code actions, signature help, document/workspace symbols, semantic tokens, and AUT-import navigation. Positions are zero-based UTF-16. Full and incremental changes carry explicit versions, and every result carries its document incarnation and service generation for stale-result rejection. Close removed documents and dispose the service when its lifecycle ends.

Language analysis uses the shared FSP parser and static expression semantics; it never implicitly composes a graph or runs verification. The production workbench connects this reusable core to CodeMirror through a real JSON-RPC/LSP Worker. Ordinary edits publish diagnostics after a 150 ms debounce. Implicit completion, hover, and similar requests wait for that pending synchronization instead of publishing diagnostics early; explicit editor commands may flush current text immediately.

## Production browser workbench and offline HTML

Build both production artifacts with Node.js 24:

```sh
npm ci
npm run build:pages
npm run build:standalone
```

- `dist-pages/` is the relative-asset site deployed beneath `/ltsa.ts/`, with hash-based homepage, guide, example, and workbench deep links.
- `dist-standalone/index.html` is the portable offline application. Open it directly with `file://`; its local inline classic Blob bundles start independent language and analysis Workers without a server, service worker, Java, or network access.

The workbench includes explicit compile/check journeys, original/minimized/determinized views, and **Graph & trace** visualization choices for composed graphs and component animation. Graphs support full-screen viewing and collapsed transition-table accordions. The Inspector always shows an enabled **Hide code**/**Show code** toggle, including before compilation and in every Inspector view. Hiding code expands the existing Inspector without resetting its session; during component animation, synchronized actions move beside the graphs on wide screens, while **Show code** restores the editor. Automatic drawing accepts up to 200 states/1,000 transitions; larger graphs retain bounded textual, checking, traversal, animation, and export operations instead of forcing an unmanageable drawing. The workbench also provides provenance-checked exports, cross-file AUT snapshots, menus and animation mappings, and source-only persistence with explicit Save now confirmation. Editing alone never starts composition, transformation, verification, or animation.

Install the pinned headless browser and run production acceptance, including Pages deep links, offline `file://` operation, real Worker lifecycle, accessibility scans, round trips, and numerical performance gates:

```sh
npx puppeteer browsers install chrome-headless-shell
npm run test:production
DEPLOYED_URL=https://davprs.github.io/ltsa.ts/ npm run test:deployed
```

Screenshots and machine-readable reports are written to `test-results/`. `.github/workflows/release.yml` runs the engine, packed-package, compatibility, and production gates, uploads the exact tested `dist-pages/` directory, and makes `dist-standalone/index.html` available as the **standalone-offline-html** workflow artifact. Push and pull-request runs never deploy. After the mandatory human Dagre and Chrome/NVDA reviews, a manual workflow dispatch must supply both reviewed artifact hashes; deployment verifies those hashes and reuses the tested directory rather than rebuilding it. Public-site smoke then compares the deployed index and every public asset byte-for-byte with the same tested directory before exercising deep links, Workers, analysis, persistence, and exports. See [the manual release-review procedure](docs/release-review.md).

## Compatibility tests

```sh
npm ci
npm test
npm run test:compat
```

`npm test` runs the TypeScript build and JS regression tests. `npm run test:compat` also needs Git and `curl`; set `LTSA_DOCKER=1` to use the digest-pinned Java 8 Docker oracle required for release evidence. A local Java 8 JDK remains available for development comparisons, but its report is explicitly not pinned-Docker release evidence. Java is used only as a test oracle.

The comparison uses the [standalone LTSA V3.0 distribution](https://www.doc.ic.ac.uk/~jnm/book/ltsa/download.html), pinned to its [byte-matching preserved archive](https://github.com/yylonly/LTSA/tree/67aa3f3c0bb9c287282a81c9fc829ef16abe6918). Set `LTSA_REFERENCE_DIR` to an extracted `ltsatool` directory containing `ltsa.jar` and `Chapter_examples` to use a local copy. The runner checks the JAR's SHA-256 and downloads five hash-pinned classic FSP fixtures from [the MTSA test tree](https://github.com/tei-lab-univ/MTSA/tree/12bdb75f3b312573c9aa5a8ec447e72a3185410a/maven-root/mtsa/src/test/resources). It also discovers 21 repository-owned guided/ADR conformance fixtures from `test/reference/fixtures.mjs` in the same census. The original binaries and examples are not included in this repository. No original automated classic LTSA suite was located.

The runner compares reachable state and transition counts, alphabets, and strong bisimulation independently of state numbering, plus selected minimization, safety, progress, and FLTL results. After `npm run build`, `node test/reference/compatibility.mjs chapter7` runs a named historical-corpus subset and `node test/reference/compatibility.mjs guided/` selects the 21 guided cases; `LTSA_REFERENCE_TARGET` can narrow either to an exact target. Every filter is applied only after the complete 218-comparison census is discovered and validated. Filtered reports are marked `completeCensus: false` and cannot substitute for the full release census. Every case receives a fresh JVM and an independent 120-second timeout. Strict outcome accounting is always enabled: only the four predeclared, source- and target-hashed extended Java budget limits are accepted, and they are not semantic passes. `Eqivalent` remains a separate source-hashed deliberate semantic difference, also excluded from semantic passes. The former deferred runner is a non-executing compatibility shim, so the existing package command cannot run guided cases twice. `LTSA_REFERENCE_STATE_LIMIT`, `LTSA_REFERENCE_TRANSITION_LIMIT`, and `LTSA_REFERENCE_JAVA_HEAP` deliberately control the oracle's budget; changing an observed limit outside its declaration fails closed. See [strict compatibility accounting](docs/research/compatibility-strict-accounting.md) for the report schema and evidence boundaries.
