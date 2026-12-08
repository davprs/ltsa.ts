# LTSA TypeScript engine

`ltsa.ts` compiles Finite State Processes (FSP) into labelled transition systems (LTSs). The engine is an ES module with TypeScript declarations and no runtime dependencies. It can run in Node.js or a browser without Java.

```ts
import { checkSafety, compile, minimize } from 'ltsa.ts';

const result = compile(`
  SWITCH = (on -> off -> SWITCH).
  ||SWITCHES = forall [i:1..2] switch[i]:SWITCH.
`, 'SWITCHES');

if (result.ok) {
  const graphForDisplay = minimize(result.lts);
  const safety = checkSafety(result.lts);
} else {
  console.log(result.diagnostics);
}
```

`compile` accepts an optional target name. Without one it selects the first composition in source order, or the first process if there is no composition. An LTS has a visible action alphabet, an initial state, states, and labelled edges. Internal actions appear as `tau` on edges. `STOP` is a state with no outgoing transitions; `END` marks successful termination. Source diagnostics use zero-based UTF-16 offsets. Both successful and unsuccessful results expose `diagnostics`; a successful result can include non-fatal warnings. Like Java LTSA, the compiler can report a warning and route to `ERROR` when a local state reference is undefined.

Transformations return new graphs. Keep `result.lts` if you need to restore the original view after minimizing. Classic LTSA has no separate graph-maximization command. Check the original LTS when internal cycles or unminimized traces matter.

| Operation | Result |
| --- | --- |
| `minimize(lts)` | A smaller graph using LTSA-style observation equivalence |
| `determinize(lts)` | A deterministic graph over visible actions |
| `checkSafety(lts)` | The shortest reachable trace to either deadlock or `ERROR`, or `safe` |
| `checkProgress(lts, result.progress)` | Violated progress obligations and cycle witnesses under LTSA's fair-choice assumption |
| `checkLivelock(lts)` | A reachable cycle of internal actions, if any |
| `checkStarvation(lts, actions)` | A reachable infinite run avoiding the requested actions, without assuming fairness |
| `checkAssertion(lts, result.assertions.NAME)` | An FLTL verdict and, for a violation, a counterexample prefix and cycle; fair choice is on by default and can be disabled with `{ fairChoice: false }` |

## Compatibility tests

```sh
npm ci
npm test
npm run test:compat
```

`npm test` runs the TypeScript build and JS regression tests. `npm run test:compat` also needs Git, `curl`, and a Java 8 JDK. Set `LTSA_DOCKER=1` to use the `eclipse-temurin:8-jdk` Docker image instead of a local JDK. Java is used only as a test oracle.

The comparison uses the [standalone LTSA V3.0 distribution](https://www.doc.ic.ac.uk/~jnm/book/ltsa/download.html), pinned to its [byte-matching preserved archive](https://github.com/yylonly/LTSA/tree/67aa3f3c0bb9c287282a81c9fc829ef16abe6918). Set `LTSA_REFERENCE_DIR` to an extracted `ltsatool` directory containing `ltsa.jar` and `Chapter_examples` to use a local copy. The runner checks the JAR's SHA-256 and downloads five hash-pinned classic FSP fixtures from [the MTSA test tree](https://github.com/tei-lab-univ/MTSA/tree/12bdb75f3b312573c9aa5a8ec447e72a3185410a/maven-root/mtsa/src/test/resources). The original binaries and examples are not included in this repository. No original automated classic LTSA suite was located.

The runner compares reachable state and transition counts, alphabets, and strong bisimulation independently of state numbering, plus selected minimization, determinization, safety, progress, and FLTL results. `npm run test:compat -- chapter7` runs a named subset; `LTSA_REFERENCE_TARGET` can narrow it to an exact target. Cases that exceed the Java oracle's test budget are printed separately from passes and failures. Set `LTSA_STRICT=1` to make any such case fail the run. `LTSA_REFERENCE_STATE_LIMIT`, `LTSA_REFERENCE_TRANSITION_LIMIT`, and `LTSA_REFERENCE_JAVA_HEAP` control the oracle's budget.
