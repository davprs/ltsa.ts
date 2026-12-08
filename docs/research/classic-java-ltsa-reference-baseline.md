# Classic Java LTSA reference baseline

Research for [davprs/ltsa.ts#2](https://github.com/davprs/ltsa.ts/issues/2), a child of [the first-release map #1](https://github.com/davprs/ltsa.ts/issues/1).

**Evidence date:** 2026-12-08

**Scope:** release identification, primary-source semantics, runnable reference evidence, existing-test assessment, fixture reuse, and redistribution rights. This report does not implement a TypeScript engine or port a test suite.

## Resolution at a glance

- **Compatibility oracle:** the standalone **LTSA V3.0** distribution linked by Imperial's [authors' download page](https://www.doc.ic.ac.uk/~jnm/book/ltsa/download.html). Pin [`ltsatool.zip`](https://www.doc.ic.ac.uk/~jnm/book/ltsa/ltsatool.zip) by SHA-256, not by a moving “latest” URL.
- **Language references:** the authors' [FSP Quick Reference](https://www.doc.ic.ac.uk/~jnm/book/ltsa/Appendix-A-2e.html), the V3.0 JAR's own HTML manual, the distributed models, and the authors' [lecture slides](https://www.doc.ic.ac.uk/~jnm/book/slides.html).
- **Fixture corpus:** 98 original `.lts` FSP models under `ltsatool/Chapter_examples/`. They are examples, **not an upstream automated regression suite or golden-output archive**.
- **Existing tests:** MTSA contains useful classic-looking cases, but its suite is not a drop-in classic LTSA conformance suite. Only three small alphabet inputs were selected as technically compatible candidates after running them against V3.0; their redistribution is not cleared.
- **Reuse decision:** reference the official ZIP externally when running an oracle. Do not commit its JAR, manual, slides, or examples until an applicable grant is verified. For repository-owned regression tests, prefer newly written minimal models with expectations captured from the pinned V3.0 oracle.
- **Comparison target:** alphabets, labelled transition relations, enabled-action sets, verdicts, and valid witnesses—not window layout, timing, memory use, arbitrary state numbers, or one particular witness among equivalent alternatives.

## 1. Release artifacts and provenance

The [Imperial LTSA project page](https://www.doc.ic.ac.uk/ltsa/) identifies **LTSA v3.0** as the latest stable version, “last updated June 2006.” The standalone download page says that the ZIP contains examples, LTSA, and LTL2Buchi. The ZIP and its entries have April 2006 timestamps. These are different kinds of evidence: June is the project page's release-update label; April timestamps are archive metadata, not a signed release date.

| Artifact | Identity and role | SHA-256 |
|---|---|---|
| [Imperial standalone V3.0 ZIP](https://www.doc.ic.ac.uk/~jnm/book/ltsa/ltsatool.zip) | **Primary distribution.** 548,060 bytes; includes `ltsa.jar`, `ltl2buchi.jar`, `README.txt`, and 98 external chapter models. An independent [UMass course mirror](https://www.cis.umassd.edu/~hxu/courses/cis461/CIS461Demo/LTSA3.0/ltsatool.zip) was byte-identical when checked. | `9ed894c4f2ae22e119a4f48e6e3f36b38b08f8fe85a6ac85564f4c5045fe9046` |
| `ltsatool/ltsa.jar` inside that ZIP | **Primary executable oracle.** 449,710 bytes. Its `doc/User-manual.html` says “LTSA V3.0”; its manifest has `Main-Class: HPWindow`, `Created-By: 1.5.0_01 (Sun Microsystems Inc.)`, and `Class-Path: scenebeans.jar ltl2buchi.jar`. | `de593d4a9feeb358033f3be361ab8fc802ddf205b701553bd862da92b6f32c91` |
| `ltsatool/ltl2buchi.jar` inside that ZIP | Companion used by classic LTL checking. | `64fa25390e5b2b4d7deb34412626dc6ad686ed4cf576e0d06ef3ad5ccbaf496b` |
| [GitHub preservation copy at `67aa3f3`](https://github.com/yylonly/LTSA/tree/67aa3f3c0bb9c287282a81c9fc829ef16abe6918) | Permanent text links and a disaster-recovery copy. Its [`ltsa.jar`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/ltsa.jar) and external chapter tree are byte-identical to the Imperial ZIP counterparts. The 2018 Git commit date is not the LTSA release date. | Same JAR hash |
| [Imperial loose applet JAR](https://www.doc.ic.ac.uk/~jnm/book/ltsa/ltsa.jar) | A later, byte-distinct 478,799-byte JAR listed with the applet material. **Do not substitute it for the standalone ZIP's inner JAR.** | `2068bfd818f2ea3558ceb78f33ec127a8fc0869c944ee98eacf1ab6d762347de` |
| [Imperial project-directory JAR](https://www.doc.ic.ac.uk/ltsa/ltsa.jar) | Another byte-distinct 491,661-byte artifact. Its presence is why “the V3 JAR” alone is not an adequate fixture identity. | `3a97f80286bad0c744e634b34222a8014293367545c5516349f08924337139ea` |

The contemporaneous `README.txt` requires a Java 2 runtime **1.5.0 or later** and instructs the user to open `ltsa.jar` ([preserved lines 1–6](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/README.txt#L1-L6)). The headless observations below were captured with **Temurin Java 8, `1.8.0_514-b01`**. Java 8 is the verified research environment, not a claim about the minimum supported runtime.

The modern [`asifmahmuddev/ltsa` mirror at `4d28aec`](https://github.com/asifmahmuddev/ltsa/tree/4d28aec7ff1caa7a8285398bdba15fd8ce6fdfd5) describes itself as an extended version updated for modern systems ([README lines 25–35](https://github.com/asifmahmuddev/ltsa/blob/4d28aec7ff1caa7a8285398bdba15fd8ce6fdfd5/README.md#L25-L35)). Its source is useful for diagnosing API behavior, but its modified manual and extended implementation are **not** the classic oracle.

### Citation convention for JAR documentation

Below, `ltsa.jar!/doc/checkmenu.html` means that entry inside the standalone ZIP's hash-pinned `ltsatool/ltsa.jar`; `!/` is archive-entry notation, not a browsable GitHub path. Line numbers refer to the unmodified extracted entry. This keeps manual claims tied to the actual 2006 binary rather than to a newer mirror.

## 2. Runnable corpus and exact fixture identity

### 2.1 What is distributed

“Runnable corpus” means original FSP sources intended to be opened, parsed, compiled, composed, inspected, animated, and checked in classic LTSA. The distribution provides no headless conformance runner and no expected-output files. Models use the historical **`.lts` suffix**, although their contents are FSP. Accepting these inputs must not depend on renaming them to `.fsp`.

The external `Chapter_examples/` tree and the JAR's embedded `example/` tree each contain **98 `.lts` models and 14 `contents.txt` indexes**, covering chapters 2–14:

| Chapter | Models | Representative coverage |
|---|---:|---|
| 2 | 14 | primitive processes, prefix/choice, parameters, guards, indexed actions |
| 3 | 14 | parallel composition, sharing, labels, relabelling, interfaces, animation menus |
| 4 | 5 | counters, gardens, shared variables |
| 5 | 6 | bounded buffers, semaphores, car park |
| 6 | 7 | dining philosophers, deadlock and deadlock-free variants, maze |
| 7 | 15 | safety, progress, priority, readers/writers, single-lane bridge |
| 8 | 2 | cruise control |
| 9 | 5 | allocator, golf club, master/slave |
| 10 | 7 | synchronous/asynchronous messaging, ports, rendezvous |
| 11 | 7 | primes, supervisor/worker, tuple space |
| 12 | 10 | timed models and maximal progress |
| 13 | 3 | implementation-oriented buffer and monitor models |
| 14 | 3 | fluents and LTL assertions |
| **Total** | **98** | chapters 2–14 |

The two corpus locations have the same 112 paths and only two content differences:

1. `chapter5_lts/contents.txt` uses `Carpark.lts` in the JAR and `CarPark.lts` externally; the actual model is `Carpark.lts`.
2. [`chapter9_lts/GolfClubBounded.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter9_lts/GolfClubBounded.lts#L61-L86) differs semantically. External SHA-256: `5d9501484e140e70bd748fe0eb76aa321c347b2ee46ca852dcfd51fc2c783579`; embedded SHA-256: `adb0935d50dcf497cafee0167e20c96956f1010285e8354fcbfaab6b1a73ed7c`.

Thus 97/98 models and 13/14 indexes match byte-for-byte. Neither location should silently replace the other. A fixture manifest must record the distribution hash, container (`Chapter_examples/` or `example/`), path, source hash, and selected target. The original chapter 7 index also has a case mismatch (`CongestedSinglelaneBridge.lts` versus actual `CongestedSingleLaneBridge.lts`), another reason not to equate “listed” with “successfully opened.”

### 2.2 Reuse tiers

- **External classic corpus:** use the official external chapter tree for differential runs, preserving exact bytes and target names. It is the best source of broad later coverage, but presence in the corpus does not put every advanced construct in the first-release subset.
- **Small oracle-backed fixtures:** start with the selected original and independently written cases in §6. Capture stable semantic observations, not the entire console log.
- **Recreated micro-models:** use for parser diagnostics, one isolated grammar rule, minimisation, hidden-action cycles, and animation stepping. Write these independently rather than copying an unlicensed test suite.
- **Extended examples:** chapters 8–14 and larger systems are later compatibility gates. They must not be counted as passes by silently skipping declarations or unsupported targets.

## 3. Documented FSP language

The V3.0 HTML manual is primarily a tool/UI manual, not a complete grammar. The authors' [FSP Quick Reference](https://www.doc.ic.ac.uk/~jnm/book/ltsa/Appendix-A-2e.html) defines the principal process, composition, property, and FLTL operators. The following constructs are both documented and attested by original models; this is evidence for a compatibility inventory, not a decision that every construct belongs in release one.

| Construct | Primary evidence and compatibility consequence |
|---|---|
| Prefix, choice, recursion, `STOP`, `ERROR` | Quick Reference §A.1; [`OneShot.lts` line 6](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/OneShot.lts#L6) and [`Port_recursive_overflow.lts` lines 10–11](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter10_lts/Port_recursive_overflow.lts#L10-L11). `STOP` has no outgoing transitions; do not confuse it with explicit `ERROR` or assume host-language normal termination. |
| Action sets, indexed actions, parameters | Quick Reference §A.1; [`Faulty.lts` lines 6–8](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/Faulty.lts#L6-L8) and [`Buff.lts` line 6](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/Buff.lts#L6). Compare fully expanded action identities. |
| `const`, `range`, arithmetic, `when` guards | [`Count.lts` lines 6–9](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/Count.lts#L6-L9) and [`Sum.lts` lines 6–11](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/Sum.lts#L6-L11). Guarded-off transitions must disappear; defaults and finite expression evaluation are observable. |
| Parallel composition and replication | Quick Reference §A.2; [`BoundedBuffer.lts` lines 12–15](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter5_lts/BoundedBuffer.lts#L12-L15) and [`Switches.lts` lines 6–9](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/Switches.lts#L6-L9). The selected `||` target is part of fixture identity. |
| Process labels and sharing `:` / `::` | Quick Reference §A.2; [`printer_share.lts` lines 6–9](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/printer_share.lts#L6-L9). Prefix alphabets and shared-action synchronization are both observable. |
| Relabelling `/`, hiding `\`, interface `@` | Quick Reference §A.3; [`Twobuff.lts` lines 6–14](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/Twobuff.lts#L6-L14). Hiding turns actions into non-shared `tau`; an interface hides actions outside its set. |
| Alphabet extension `+S` | Quick Reference §A.1; [`ReadersWritersFair.lts` lines 14–21](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/ReadersWritersFair.lts#L14-L21). Extension changes the alphabet without necessarily adding a reachable transition. |
| High/low priority `<<` / `>>` | Quick Reference §A.2; [`High_low.lts` lines 6–10](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/High_low.lts#L6-L10). Priority discards lower-priority transitions from a choice; compare the pruned graph. |
| Safety `property` | Quick Reference §A.4; [`Mutex_property.lts` lines 14–22](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/Mutex_property.lts#L14-L22). Property alphabets and transitions to `ERROR` matter during composition. |
| `progress` declarations | Quick Reference §A.4; [`Twocoin.lts` lines 14–16](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/Twocoin.lts#L14-L16). A named set means at least one member occurs infinitely often; parameterized declarations expand to separate obligations. |
| Animation `menu` | `ltsa.jar!/doc/checkmenu.html`, lines 45–49; [`Twobuff.lts` line 14](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/Twobuff.lts#L14). A menu restricts user controls; it is not another composition operator. |
| `fluent`, `assert`, FLTL | Quick Reference §A.5; [`SingleLaneBridge_fluent.lts` lines 43–57](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter14_lts/SingleLaneBridge_fluent.lts#L43-L57). Keep fluent state and LTL fairness options with the fixture. |
| Conditional/sequential/advanced forms | [`DatabaseRing.lts` lines 36–57](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter14_lts/DatabaseRing.lts#L36-L57) attests `if then else` and sequential composition. One example does not specify the entire grammar or evaluation order. |

The original `doc/directives.html`, lines 17–36, separately documents `minimal`, `deterministic`, `property`, `import`, `constraint`, and animation mapping declarations (`animation`, `target`, `actions`, `controls`). In particular, **`minimal` is a compile-time directive and Minimise is an operation; neither is “maximize.”** The animation mapping declarations are not the same feature as an interactive `menu`.

## 4. Documented tool operations and comparison surface

Unless otherwise linked, citations in this table are entries in the hash-pinned standalone V3.0 JAR.

| Operation | What V3.0 documents | Useful observable for TypeScript |
|---|---|---|
| **Parse** | Checks Edit Pane syntax, highlights the first error, and updates target/run choices after success (`doc/buildmenu.html`, lines 24–31, 37–40). | First diagnostic category/location and available targets; do not promise an exhaustive error list. |
| **Compile** | Produces an LTS for each primitive or composite component of the selected target (`buildmenu.html`, lines 32–38). | Component names, expanded alphabets, states, transitions, and warnings. |
| **Compose** | Generates the target LTS from its components and can encounter property violations/deadlocks (`buildmenu.html`, lines 41–45). | Reachable composite graph, synchronization, independent interleavings, and composition-time violations. |
| **Minimise** | Minimises the composed LTS according to **Milner's observation equivalence** (`buildmenu.html`, lines 46–48). | Post-minimisation graph up to state numbering, counts as supporting evidence, and preserved `ERROR`/observable behavior. |
| **Draw** | Displays constituent processes and one or multiple LTS canvases; animation highlights current state/last transition and participating processes (`doc/drawpane.html`, lines 20–39). | Labelled directed graph and highlight semantics, not classic pixel coordinates or fonts. |
| **Transitions / Alphabet** | Shows textual transitions in FSP syntax and expandable/contractable alphabets (`doc/transitionspane.html`, lines 18–23; `doc/alphabetpane.html`, lines 18–26). | Exact transition relation and alphabet, with compact versus expanded display distinguished. |
| **Safety** | Breadth-first search; a deadlock or property failure produces a **shortest** action trace (`doc/checkmenu.html`, lines 19–26). | Verdict, failure kind, replayable witness, and shortest length. Another equally short valid witness is acceptable unless exact search-order parity is explicit. |
| **Progress** | Uses connected components; checks declared properties, or defaults to every action in the target alphabet when none is declared (`checkmenu.html`, lines 27–32). | Per-obligation verdict and terminal-set/cycle witness, including which actions occur in that set. |
| **LTL Property** | Uses Giannakopoulou's LTL2Buchi translator; liveness uses depth-first connected-component search while safety-detectable properties use BFS (`checkmenu.html`, lines 33–41). | Formula/property identity, fairness options, verdict, and valid finite-prefix/cycle witness. |
| **Run / animation** | Animates **component LTSs rather than the composed LTS**, permitting exploration of systems too large to compose; `DEFAULT` exposes the target alphabet and `menu` restricts controls (`checkmenu.html`, lines 42–49). | Component states, currently eligible controls/actions, chosen transition, and resulting state after each common prefix. |
| **Supertrace** | Depth-first reachability with Holtzmann bit-state hashing; explicitly **not a complete search** (`checkmenu.html`, lines 60–64). | Depth/hash parameters, incomplete-search status, and any witness found. “No error” is not exhaustive proof. |
| **Export / save** | Exports a composition or selected transition LTS as Aldebaran `.aut`; can save alphabet/transitions as text (`doc/filemenu.html`, lines 18–33). | Parseable AUT header and transition tuples; whitespace and arbitrary state numbering need not match. |

Options are part of the oracle input. `doc/optionsmenu.html` documents undefined-state warnings versus warnings-as-errors (lines 18–25), Fair Choice for LTL (27–31), partial-order reduction (33–40), tau-chain reduction with an explicit warning that it does **not** preserve observational equivalence (44–48), Supertrace parameters (49–51), and drawing/animation presentation options (59–81). A result without these settings is not a reproducible golden.

## 5. Progress, maximal progress, livelock, and starvation

### 5.1 Definitions supplied by the authors

The authors' [chapter 7 slides](https://www.doc.ic.ac.uk/~jnm/book/pdf/ch7.pdf) (revised 2015) provide the clearest terminology:

- Slides 23–25 distinguish safety from liveness, define a progress property as an action eventually being executed, and call **starvation** the situation in which an action is never executed.
- Slide 25 defines **Fair Choice**: if a choice over a set of transitions is executed infinitely often, every transition in that set is executed infinitely often.
- Slide 26 defines `progress P = {a1,…,an}`: in an infinite execution, at least one action in the set occurs infinitely often.
- Slides 28–30 define a **terminal set** as strongly connected with no outgoing transition. Under fair choice, a progress property is violated by a terminal set containing none of its actions. A merely reachable cycle is therefore not enough.
- Slides 32–34 define priority. With `<<{a…}`, lower-priority transitions are discarded when a high-priority action is enabled. With `>>{a…}`, the listed low-priority transitions are discarded whenever another action is enabled.
- Slides 50 and 56 explicitly interpret readers/writers progress violations as writer and reader **starvation**, respectively. This supports naming the model-level interpretation, not adding a generic `Starvation` tool verdict.

The V3.0 manual's Progress operation agrees with this terminal-component treatment. Its Fair Choice for LTL option applies an analogous assumption to LTL; when off, fairness must be encoded in the property (`ltsa.jar!/doc/optionsmenu.html`, lines 27–31).

### 5.2 What “maximal progress” actually means here

The authors' [chapter 12 slides](https://www.doc.ic.ac.uk/~jnm/book/pdf/ch12.pdf), slides 6–8, make timed `tick` low priority so that other eligible actions make **maximal progress** before time advances. They separately declare `progress TIME = {tick}` so that time still progresses in an infinite execution. The distributed [`Maximal_progress.lts` lines 6–21](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter12_lts/Maximal_progress.lts#L6-L21) demonstrates the same idea with `||CHECK = PROG>>{tick}` and `progress TIME = {tick}`; `CHECK2` adds an exit from the compute loop.

Therefore:

- model maximal progress through the **priority-pruned transition relation plus explicit progress obligations**;
- do not invent a “Maximise/Maximize” operation as the counterpart of Minimise—the V3.0 manual has no such operation;
- do not confuse `minimal`, observation-equivalence minimisation, tau reduction, or low-priority scheduling.

### 5.3 Livelock and starvation are not extra tool buttons

The V3.0 HTML manual documents Safety, Progress, and LTL verdicts, not generic `Livelock` or `Starvation` commands. The inspected chapter 6/7/12 slides use deadlock, progress, terminal sets, and starvation terminology; they do not define a separate classic LTSA livelock analysis operation. A tau-only or otherwise unproductive cycle may be *interpreted* as livelock in a particular model, but the defensible compatibility output is the actual progress/LTL verdict and witness. Likewise, not every progress violation proves process/resource starvation without that model-level interpretation.

## 6. Verified Java oracle and selected fixtures

### 6.1 Reproducing the oracle

The classic distribution is a GUI, but its public `lts.*` API can be driven headlessly. This is a research probe, **not an upstream test runner**. The following minimal driver was derived from the verified scratch probes; run each fixture in a fresh JVM because compiler definitions are held in static tables.

```java
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import lts.*;
import lts.ltl.AssertDefinition;

public class Oracle {
  public static void main(String[] args) throws Exception {
    Path model = Paths.get(args[0]).toAbsolutePath();
    String source = new String(Files.readAllBytes(model), StandardCharsets.ISO_8859_1);
    LTSOutput out = new LTSOutput() {
      public void out(String s) { System.err.print(s); }
      public void outln(String s) { System.err.println(s); }
      public void clearOutput() { }
    };
    Diagnostics.init(out);
    SymbolTable.init();
    CompositeState target = new LTSCompiler(new LTSInputString(source), out,
        model.getParent().toString()).compile(args[1]);
    if (target == null) throw new IllegalArgumentException("No target compiled");
    switch (args[2]) {
      case "graph":
        target.compose(out); target.composition.printAUT(System.out); break;
      case "min":
        target.compose(out); target.minimise(out);
        target.composition.printAUT(System.out); break;
      case "safety": target.analyse(out); break;
      case "progress": target.checkProgress(out); break;
      case "ltl":
        target.checkLTL(out, AssertDefinition.compile(out, args[3])); break;
      default: throw new IllegalArgumentException(args[2]);
    }
  }
}
```

```sh
curl -fsSLO https://www.doc.ic.ac.uk/~jnm/book/ltsa/ltsatool.zip
echo '9ed894c4f2ae22e119a4f48e6e3f36b38b08f8fe85a6ac85564f4c5045fe9046  ltsatool.zip' | sha256sum -c -
unzip -q ltsatool.zip
javac -cp ltsatool/ltsa.jar Oracle.java
java -Djava.awt.headless=true -cp .:ltsatool/ltsa.jar Oracle \
  ltsatool/Chapter_examples/chapter3_lts/Twobuff.lts TWOBUF graph
java -Djava.awt.headless=true -cp .:ltsatool/ltsa.jar Oracle \
  ltsatool/Chapter_examples/chapter7_lts/Twocoin.lts RUN progress
java -Djava.awt.headless=true -cp .:ltsatool/ltsa.jar Oracle \
  ltsatool/Chapter_examples/chapter14_lts/Mutex_fluent.lts SEMADEMO ltl MUTEX
```

Use exact target and assertion names: inspected `LTSCompiler.compile(String)` behavior can fall back to another composition when a requested name is absent. Animation observations used `Analyser.initialise(null)` followed by `menuStep`; component state/eligible-action comparisons should use the same public API. Compilation observations used `CompactState.maxStates`, `ntransitions()`, and `alphabet`. No original file was modified.

### 6.2 Captured classic results

These are **new observations from the pinned V3.0 JAR**, not expected files supplied by upstream. Timing and memory text are deliberately excluded. A blank target means the compiler's `DEFAULT` target.

| Original fixture and target | Operation | Stable observation from V3.0 |
|---|---|---|
| [`chapter2_lts/OneShot.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/OneShot.lts), `DEFAULT` | Compile | `ONESHOT`: 2 states, 1 transition; raw alphabet `[tau, once]`; `once` reaches `STOP`. |
| [`chapter2_lts/Count.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter2_lts/Count.lts), `DEFAULT` | Compile | `COUNT`: 4 states, 6 transitions; raw alphabet `[tau, inc, dec]`. |
| [`chapter3_lts/Twobuff.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/Twobuff.lts), `TWOBUF` | Compose, minimise, export | 25 states/44 transitions and AUT header `des(0,44,25)`; after Minimise, 21 states/40 transitions and `des(0,40,21)`. |
| [`chapter3_lts/Switches.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter3_lts/Switches.lts), `TWO_SWITCH` | Animation | Initially enabled visible actions are `{a.on,b.on}`; after choosing `a.on`, they are `{a.off,b.on}`. |
| [`chapter6_lts/DiningPhilosophers.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter6_lts/DiningPhilosophers.lts), `DINERS` | Compose and Safety | Full composition: 7,774 states/34,240 transitions. Safety reports deadlock; the captured shortest witness is philosophers 0–4 each performing `sitdown` then `right.get`, in that order (10 actions). |
| [`chapter7_lts/Mutex_property.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/Mutex_property.lts), `CHECK` | Safety | Compiles with warning `SEMA.4 defined to be ERROR`; target exploration reaches 10 states/12 transitions and reports `No deadlocks/errors`. |
| [`chapter7_lts/Coin.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/Coin.lts), `DEFAULT` | Progress | `No progress violations detected` for declared `HEADS` and `TAILS`. |
| [`chapter7_lts/Twocoin.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/Twocoin.lts), `RUN` | Progress | `Progress violation: TAILS`; prefix `pick`; terminal cycle `toss`, `heads`; actions in terminal set `{heads,toss}`. |
| [`chapter12_lts/Maximal_progress.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter12_lts/Maximal_progress.lts), `CHECK` and `CHECK2` | Priority and Progress | `CHECK`: `Progress violation: TIME`, prefix `start`, cycle `compute`. `CHECK2`: `No progress violations detected`. |
| [`chapter7_lts/ReadersWritersPriority.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter7_lts/ReadersWritersPriority.lts), `RW_PROGRESS` | Priority and Progress | `Progress violation: READ.1 READ.2`; prefix `writer.2.requestWrite`; terminal cycle contains writer request/acquire/release actions and `tau`, with no reader acquire. This is the authors' reader-starvation scenario. |
| [`chapter14_lts/Mutex_fluent.lts`](https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter14_lts/Mutex_fluent.lts), `SEMADEMO`, assertion `MUTEX` | LTL | Reports `Trace to property violation in MUTEX`: `p.1.mutex.down`, `p.1.enter`, `p.2.mutex.down`, `p.2.enter`, making `CRITICAL.1 && CRITICAL.2` true. |

Post-baseline minimization probes exposed a classic implementation defect that must not be hidden by count-only comparison. For this independently authored model, classic returns a two-state Minimise result even though `A` has no weak `b` execution and `B` has both weak `b` behavior and a tau branch to `A`; the three weak classes `{P}`, `{A}`, and `{B}` are therefore distinct:

```fsp
P = (a -> A | b -> P),
A = (a -> B),
B = (back -> P | again -> A) \ {back, again}.
```

The classic result replaces `A --a--> B` with `A --a--> P` and `A --a--> A`, losing that internal branching behavior. The same semantic issue appears in `chapter13_lts/bufferimpl.lts:Eqivalent`: classic and TypeScript originals are strongly bisimilar at 1,378 states/3,144 transitions, while classic Minimise returns 22 states and the weak-transition partition check rejects equivalence between that result and the original. TypeScript weak minimization retains 65 states. These observations do not justify restoring a lossy prepass: ADR 0002 makes Milner observation equivalence normative. The compatibility manifest must record this classic-oracle discrepancy explicitly, and the historical zero-mismatch release gate needs an explicit decision rather than silently treating unequal minimized state counts as either proof or failure.

For exact input identity, the selected external chapter files have these SHA-256 values:

```text
103e43a0c2337b0b7ebd414093e68cb3baf1ec992dbd2682ef94bc3a0f631d4e  chapter2_lts/OneShot.lts
1a4b8f5b103191ef2939b7d9d537a3bbd7be88bdeded0589ee23b3d55ee37318  chapter2_lts/Count.lts
58763365d65a38e24f7c012b13c40b42075ae0fc930daa7df8321f80d83fcd02  chapter3_lts/Twobuff.lts
ef65ecae6aaa72e60b56221252b34b4c76c7a0dc4ec4f3eb9775bcb881eb66d7  chapter3_lts/Switches.lts
8a3324d7803d1211f7f718e0a78a798385dee3aafbc8312d78fc64a3297cf7e1  chapter6_lts/DiningPhilosophers.lts
2829846ccc94d2e551ecba7ad55052b59a5cc4cb367a1025ef85e50f2bb146a3  chapter7_lts/Coin.lts
d943d0ee0e1cfbd2cb24e781fc216b21d55644be5e118c3efb67edf2476b1b03  chapter7_lts/Mutex_property.lts
0e4eebadabbf8318e4db7d4225e64a2c8055a18fdf845114027a98052a19f743  chapter7_lts/Twocoin.lts
d915a3d811e0473c1632c47ce88b4fb0499114c7dfa3c5b10b1080ce977ab6e8  chapter7_lts/ReadersWritersPriority.lts
121ded61a317d2e5ef14460fdbd3104dd84b958b0b5990bcc4c7c441493313a1  chapter12_lts/Maximal_progress.lts
ac73a688dca602275b4c8eec21f686b095afe08901e601224aa6965e26670a4c  chapter14_lts/Mutex_fluent.lts
```

These candidates cover the requested operations without claiming that all 98 models were executed. The next implementation-owned fixtures should record the same target/options/observable fields and should be selected incrementally as syntax support lands.

### 6.3 Independently authored default-progress probes

Two additional micro-models were run through the same hash-pinned V3.0 JAR and headless bridge on 2026-12-08. They are repository-owned probe inputs, not upstream examples. Each ran in a fresh compiler session with target `P` and operation `progress`.

Without declarations:

```fsp
P = (spin -> P | serve -> END).
```

V3.0 reported `Progress violation for actions: {serve, spin}`, with prefix `serve`, an empty cycle, and actions in terminal set `{}`. This demonstrates that the no-declaration fallback is **one obligation containing the whole target alphabet**, not one independent obligation per action. It also demonstrates that a successful-`END` singleton can be reported as an empty terminal-set violation even though Safety treats `END` as successful termination.

With a declaration:

```fsp
P = (spin -> P | serve -> END).
progress SERVE = {serve}
```

V3.0 reported `Progress violation: SERVE`, again with prefix `serve`, an empty cycle, and actions in terminal set `{}`. Therefore empty terminal states are not unconditionally excluded from classic Progress. A terminal witness must distinguish this empty-cycle case from an infinite lasso and must preserve the terminal state's `END` kind rather than relabelling it as deadlock.

These observations were captured as decision evidence for [Define first-release verification checks and witnesses](https://github.com/davprs/ltsa.ts/issues/6). They expose two differences in the recovered TypeScript implementation at the time of the probe: its fallback creates one obligation per alphabet action, and its component loop skips terminal states with no outgoing transitions.

## 7. Is there an upstream classic regression suite?

**None was found in the inspected official distributions or preserved classic source trees.** This is a bounded search result, not proof that a private or unpublished suite never existed.

- The standalone V3.0 ZIP contains 98 `.lts` examples but **zero `.java` files, test paths, or license-named files**. Its JAR contains compiled classes, documentation, and embedded examples, not a JUnit suite.
- The [`yylonly/LTSA` preservation tree](https://github.com/yylonly/LTSA/tree/67aa3f3c0bb9c287282a81c9fc829ef16abe6918) supplies artifacts and examples, not a classic expected-output test suite.
- The modern [`asifmahmuddev/ltsa` tree](https://github.com/asifmahmuddev/ltsa/tree/4d28aec7ff1caa7a8285398bdba15fd8ce6fdfd5) has no `src/test` suite. Its [`ProgressTest.java`](https://github.com/asifmahmuddev/ltsa/blob/4d28aec7ff1caa7a8285398bdba15fd8ce6fdfd5/src/main/java/ic/doc/ltsa/lts/ProgressTest.java) is runtime progress-check data, not a unit test.
- [SourceForge `ltsanaliser` SVN r14](https://sourceforge.net/p/ltsanaliser/code/14/tree/trunk/ltsa/) is a later source import with learning extensions. Its [`build-miketest.xml`](https://sourceforge.net/p/ltsanaliser/code/14/tree/trunk/ltsa/build-miketest.xml?format=raw) launches learning UIs with assertions and logging, but declares no classic graph/golden-output comparisons. The similarly named [SourceForge `ltsa`](https://sourceforge.net/projects/ltsa/) is an unrelated stock analyzer; SourceForge `mtsa` is a different modal-transition-system project.
- Imperial's [Eclipse beta and samples catalog](https://www.doc.ic.ac.uk/ltsa/eclipse/) provide additional examples and plugins, not an identified standalone classic regression suite.

The practical baseline is therefore **official examples plus newly captured V3.0 observations**, not an upstream suite that can simply be copied or invoked.

## 8. MTSA tests: selective evidence, not a drop-in suite

The inspected [`darioturco/mtsa` tree at `28d1b7f`](https://github.com/darioturco/mtsa/tree/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test) identifies MTSA as an LTSA evolution and contains real tests. It also contains modal, controller-synthesis, modified-dispatcher, and extension-specific behavior. The tests were source-inspected; the MTSA runner was not used as the classic oracle.

| Pinned test evidence | Assessment for classic compatibility |
|---|---|
| [`GetAlphabetTest` lines 22–82](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/ltsa/lts/CompactStateTest/GetAlphabetTest.java#L22-L82) | Three plain-LTS alphabet cases are useful candidates and were cross-checked below. Neighboring cases exercise MTS and controlled determinization. The fork asserts sorted visible arrays; classic's raw array contains `tau` and has different order. |
| [`LTSCompilerTest` lines 11–25](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/ltsa/lts/ltsCompiler/LTSCompilerTest.java#L11-L25) | Explicitly says it “Does not check semantics.” Several inputs use extension directives such as `closure` and `abstract`; successful parsing alone is not semantic parity. |
| [`ParserTests`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/ltsa/lts/ltsCompiler/ParserTests.java) and [`CompositionRecursionTest`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/ltsa/lts/CompositionRecursionTest.java) | Exercise MTSA's compiler/dispatcher and expected extension behavior, not independent V3.0 graph or analysis results. |
| [`MTSAvsLTSATest` lines 20–62](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/FSP2MTS/ac/ic/doc/mtstools/model/impl/MTSAvsLTSATest.java#L20-L62) | Builds both paths through MTSA helpers and prints timing/memory. Despite its name, it does not invoke the V3.0 binary or assert semantic equivalence. |
| [`MTSCompileBookExamplesTest`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/FSP2MTS/ac/ic/doc/mtstools/model/impl/MTSCompileBookExamplesTest.java) | Entire file is commented out; it supplies no active book-example coverage. |
| [`TestLTSCompose`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/java/IntegrationTests/TestLTSCompose.java) | Asserts controller-synthesis expectations and broadly catches failures; it does not establish classic reachable-graph parity. |

### Three technically compatible MTSA inputs

The unchanged inputs below compiled and composed in classic V3.0. Their **canonical visible alphabets** agree with the fork's expectations after sorting and excluding internal `tau`. That confirms technical relevance only; it does not grant redistribution rights.

| Pinned input | Raw classic `CompactState.alphabet` | Canonical visible expectation | Input SHA-256 |
|---|---|---|---|
| [`lts_alphabet.lts`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/resources/Alphabet/lts_alphabet.lts), target `C` | `[tau, a, c, d, b]` | `{a,b,c,d}` | `8eddb85412d29da1b73fcc9e1ce67b82dc3f2c1fc482312e32e88c877b24887e` |
| [`lts_alphabet_expand.lts`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/resources/Alphabet/lts_alphabet_expand.lts), target `C` | `[tau, a, c, d, b, added]` | `{a,b,c,d,added}`; `added` has no reachable transition | `c6a2211faeef446607d5aabd40ba1d6013eeaefbd8743384f82bdeee84662459` |
| [`lts_alphabet_hiding.lts`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/resources/Alphabet/lts_alphabet_hiding.lts), target `C` | `[tau, a, d, b]` | `{a,b,d}`; hidden `c` transitions become `tau` | `ec068097dd073e6ee1ce5760b5d19f99da8d5ae58098c49db046e0cc33431696` |

Do **not** generalize this selection to the neighboring [`lts_alphabet_hiding_compose.lts`](https://github.com/darioturco/mtsa/blob/28d1b7f6553d5ea3f2f114824ec904c36e4185a8/maven-root/mtsa/src/test/resources/Alphabet/lts_alphabet_hiding_compose.lts): it uses `controller`, `controllerSpec`, fluents, and synthesis-specific controllability declarations. Do not copy the fork's array order as a classic requirement either; compare sets and keep `tau` handling explicit.

## 9. Redistribution and license findings

Technical accessibility is not redistribution permission.

| Material | Notice found and safe conclusion |
|---|---|
| Imperial V3.0 ZIP, JAR, manual, slides, and chapter models | The official pages offer the download, and the README explains installation. **No explicit redistribution license was found** in the ZIP, JAR text, chapter model headers, or inspected official supporting pages. The preservation copy being public does not add such a grant. |
| `yylonly/LTSA` preservation tree | No root license or upstream redistribution grant was found. Treat it as a permanent evidence link, not as relicensed source. |
| `asifmahmuddev/ltsa` | It has an [Apache-2.0 file](https://github.com/asifmahmuddev/ltsa/blob/4d28aec7ff1caa7a8285398bdba15fd8ce6fdfd5/LICENSE), whose appendix names `Copyright [2022] [Asif Mahmud]` (line 189), introduced with its initial commit. That is explicit for the mirror repository, but no evidence establishes the mirror author's authority to relicense the original Imperial/Magee/Kramer binary, manual, slides, or book models. Do not propagate Apache-2.0 to those inherited materials without verification. |
| MTSA test sources and fixtures | No repository-wide license was found at the inspected `darioturco/mtsa` commit. License files under bundled Spectra/LUFA directories do not establish rights over MTSA's test resources. The three compatible alphabet files therefore remain **uncleared for vendoring**. |
| SourceForge `ltsanaliser` | The [project summary](https://sourceforge.net/projects/ltsanaliser/) declares GPLv2 for that later project, but the inspected source import does not establish that this declaration covers the original Imperial ZIP or copied book models. |

**Recommended action:** keep oracle inputs in an external, hash-checked local directory and cite their upstream URLs. If repository-vendored fixtures are required, obtain an explicit grant covering the exact material or independently write minimal FSP models and generate their expectations with V3.0. Record attribution and provenance either way. This report does not bundle any upstream binary, manual, slide, model, or MTSA test file.

## 10. Differential-test protocol for the future implementation

1. **Freeze inputs:** distribution/JAR hash, corpus container/path, source hash, exact target/assertion, operation sequence, warnings setting, priority, fairness, POR/tau-reduction options, and Java runtime.
2. **Compare graphs semantically:** canonicalize action identities and labelled adjacency; permit state renumbering only with graph-equivalence validation. Preserve initial, `ERROR`, `STOP`/deadlock, any sequential-`END`, and `tau` distinctions.
3. **Use the right oracle per operation:**
   - compile/compose/minimise/export: alphabet, transition relation, counts, and parseable AUT;
   - draw: graph and highlight meaning, never pixel equality;
   - animation: enabled set and successor after each action in a shared prefix, not two random runs;
   - safety: verdict, failure kind, valid witness, and shortest length;
   - progress: each named obligation and a valid terminal-set/cycle witness, not an arbitrary cycle;
   - LTL: formula/options, verdict, and valid witness, with fairness made explicit.
4. **Normalize presentation only:** sorting sets and ignoring console timing/memory is safe. Dropping indices, treating `tau` as an ordinary visible action, discarding priority, or accepting any progress witness is not.
5. **Gate corpus growth:** parse/target selection → component graphs → composed graphs → analyses → drawing/animation. Unsupported advanced declarations must fail explicitly, never be ignored to obtain a pass.

## 11. Remaining uncertainties and handoff

- The search found no published classic regression suite, but cannot exclude private or unpublished tests.
- Only the selected fixtures documented above were executed; the report does not claim a clean run of all 98 models or the optional SceneBeans GUI.
- The classic HTML manual is not a complete formal grammar. The Quick Reference, original examples, and authors' slides are complementary evidence; later chapter behavior still needs targeted oracle capture.
- Official pages and archive timestamps support V3.0/June 2006 identification, but no signed release manifest was found. Hashes are the durable identity.
- Several official JARs are byte-distinct. Do not silently switch to the loose applet or project-directory JAR.
- No explicit upstream redistribution grant was verified. This remains the principal blocker to vendoring original fixtures, not a technical compatibility blocker.
- Exact classic search order may matter only if byte-identical witnesses are a separate goal. Semantic conformance should otherwise accept another valid shortest safety trace or valid progress witness.

**Handoff decision:** pin the official standalone V3.0 ZIP and inner JAR by hash; use the external chapter corpus as an external oracle inventory; start with the captured small/medium fixtures above; recreate implementation-owned micro-fixtures where redistribution is unclear; and compare semantic graphs, enabled actions, verdicts, and witnesses rather than UI presentation or MTSA-specific behavior.
