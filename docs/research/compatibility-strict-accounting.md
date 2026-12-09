# Strict classic-Java compatibility accounting

- **Implements:** the compatibility-accounting part of [ADR 0008](../adr/0008-first-release-acceptance-gates.md)
- **Runner:** `test/reference/compatibility.mjs`
- **Report:** `test-results/compatibility/report.json`
- **Status:** implementation and focused smoke evidence, not a full release-candidate census

## Census is discovered before filters

Every invocation reads all classic sources and constructs the complete baseline before applying the optional positional source filter and `LTSA_REFERENCE_TARGET`. It rejects census drift rather than silently dropping difficult entries.

| Discovered identity | Required count |
|---|---:|
| Classic `.lts` files | 98 |
| Classic graph targets | 178 |
| Hash-pinned MTSA files | 5 |
| MTSA graph targets | 7 |
| Deep minimization/Safety/Progress/LTL operations | 12 |
| Guided/ADR conformance `.fsp` fixtures | 21 |
| Guided graph targets | 21 |
| Total comparisons | 218 |

The historical 197 comparisons are a non-shrinking prefix of this census; the 21 cases formerly run only by `deferred-compatibility.mjs` are now discovered in the same invocation. An unfiltered run executes and reports all 218 comparisons. A filtered run still validates the complete discovery census, but its `entries` array contains only the explicitly selected comparisons and `completeCensus` is `false`. The `sources` array always accounts for all 98 classic files, all five MTSA declarations, and all 21 guided fixture sources (124 sources total), including every discovered target hash and deep-operation identity. Thus a targeted green run is useful locally without masquerading as release census evidence.

MTSA bytes are fetched only for selected MTSA entries. Their pinned hashes are always present in the source manifest; `sourceVerified` distinguishes bytes actually read during a filtered run from declarations not materialized. All classic source bytes are read and hashed during every discovery. Guided sources and target hashes are discovered in memory before filtering; selected guided fixtures alone are materialized into an isolated temporary directory for Java. Their `sourceMaterialized` field records that step, and AUT sidecar filenames and SHA-256 hashes are retained in `relatedFiles` even for unselected guided entries.

## Source and target identity

`sourceSha256` is SHA-256 over the exact source bytes. Classic text and MTSA text are decoded as ISO-8859-1 only after hashing, so the compatibility identity does not depend on Unicode re-encoding.

`targetSha256` is SHA-256 over this JSON array, with no additional whitespace or trailing newline:

```text
["ltsa-target-v1", corpus, name, target, operation, sourceSha256]
```

`corpus` is `classic`, `mtsa`, or `guided`; classic names are relative to `Chapter_examples`, MTSA names start with `MTSA/`, guided names start with `guided/`, and ordinary graph comparisons use operation `graph`. This distinguishes deep operations from the graph comparison with the same source and target. Guided source hashes cover the exact UTF-8 `model.fsp` bytes; the current guided sources and AUT sidecar are ASCII, so those bytes are also interpreted identically by classic's ISO-8859-1 reader. Paths on the host, Java process IDs, timings, and resource budgets do not alter fixture identity; budgets and runtime details are recorded separately in the report environment.

## Pinned and isolated oracle

Docker mode uses the immutable reference:

```text
eclipse-temurin@sha256:40b8d68dd99282f58915876835551df5747893d4e4c9c371f2ba1872807057c3
```

The familiar `eclipse-temurin:8-jdk` tag is retained only as descriptive metadata. The runner inspects the selected image and requires its `RepoDigests` to contain the pinned repository digest. It also retains the existing classic revision `67aa3f3c0bb9c287282a81c9fc829ef16abe6918` and JAR SHA-256 `de593d4a9feeb358033f3be361ab8fc802ddf205b701553bd862da92b6f32c91` checks.

The bridge is compiled once, but every comparison invokes a new Java process with a newly initialized classic symbol table. No fixture shares a JVM with another fixture. Each Java invocation has its own 120,000 ms timeout; there is no ten-case batch timeout. Docker cases have unique container names so a timed-out container can be forcibly removed. The per-entry report records the invocation number, process ID, duration, exit status, timeout, reference-output hash, and observed reference summary.

Local-JDK mode remains available for development. Its report explicitly says `oracleMode: "local-jdk"` and has no Docker image identity; it is not evidence of the pinned-Docker environment.

## Exactly one outcome per selected entry

The report uses the eight ADR outcome names directly:

| Outcome | Meaning | Strict exit behavior |
|---|---|---|
| `semantic_match` | The required graph or verification comparison passed, or both implementations rejected a predeclared invalid guided fixture. | Allowed; this is the only semantic-pass numerator. |
| `expected_unsupported` | An exact predeclared identity, construct, and source range produced the declared unsupported diagnostic. | Allowed but not a semantic pass. There are currently no such declarations in this census. |
| `expected_extended_resource_limit` | Java reached a budget for one of the four exact extended declarations below. | Allowed but not a semantic pass. |
| `deliberate_semantic_difference` | The source-hashed `Eqivalent` oracle/ADR conflict reproduced its exact graph counts. | Allowed but not a semantic pass. |
| `semantic_mismatch` | Compilation, graph, verdict, witness, or a pinned deliberate-difference observation did not match. | Fails. |
| `unexpected_unsupported` | An unsupported diagnostic had no exact declaration. | Fails. |
| `reference_error` | Java reported an undeclared error, exited abnormally, timed out, or emitted an invalid protocol response. | Fails. |
| `unclassified_failure` | Any other incomplete outcome, including an undeclared Java resource limit or a changed extended-limit identity. | Fails. |

The three `reject-*` guided fixtures have source- and target-hashed `expectedReferenceErrors` declarations. For these identities only, a Java compilation `error` is an expected observation: both Java and TypeScript must reject compilation to produce `semantic_match`. Acceptance by either implementation is a `semantic_mismatch`; process failures, timeouts, and malformed protocol responses remain `reference_error`. All other Java compilation errors are also `reference_error`.

Strict behavior is always enabled; `LTSA_STRICT=1` is no longer needed to make resource limits fail closed. A limit is declared only for these four source- and target-hashed identities:

1. `chapter11_lts/AbstractPrimes.lts:APRIMES` (`graph`)
2. `chapter13_lts/readwritepriorimpl.lts:RWPRIORMON` (`graph`)
3. `chapter9_lts/GolfClubBounded.lts:GOLFCLUB` (`graph`)
4. `chapter9_lts/GolfClubBounded.lts:ProgressCheck` (`graph`)

`chapter13_lts/bufferimpl.lts:Eqivalent` (`graph`) remains a separate source-hashed deliberate semantic difference. Its declaration requires classic **22 states/130 transitions** and TypeScript **65 states/144 transitions**. A changed source hash, target hash, or any observed count becomes a failure rather than a semantic match.

## JSON report and interpretation

The runner atomically replaces `test-results/compatibility/report.json` after classification. Schema `ltsa-compatibility-v1` contains:

- `environment`: Node/OS, Java version and mode, pinned Docker metadata when applicable, classic/MTSA revisions, JAR hash, heap, state/transition budgets, per-case timeout, and fresh-JVM policy;
- `counts.discovered`: the complete census counts, independent of execution filters;
- `counts.selected`, `counts.referenceInvocations`, `counts.outcomes`, and `counts.failures`;
- `predeclared`: all extended-limit, unsupported, deliberate-difference, and expected guided-rejection declarations;
- `sources`: complete classic/MTSA/guided source, related-file, and discovered-target accounting;
- `entries`: one record per selected comparison, with source/target hashes, exactly one outcome, details, timings, and available Java/TypeScript observations. Guided records identify the `classic-public-graph` normalization used to remove classic constraint-only labels before comparison.

`ok` concerns fail-closed outcomes in the selected entries only. Release census evidence requires an unfiltered report with `completeCensus: true`, 218 selected entries, and the pinned Docker environment. It does not by itself satisfy the other ADR release gates or turn expected limits, expected unsupported results, or deliberate differences into semantic passes. In particular, extended limits and the deliberate difference are never included in the semantic-match numerator.

Missing oracle tooling, an invalid corpus census, a missing deep-operation source, or a filter with no matches aborts before per-case execution rather than inventing outcomes. Such a failed setup is not a successful compatibility report. The graph/verdict/witness comparator also retains the broader evidence boundaries documented in `release-acceptance-baseline.md`; strict accounting does not claim additional proof of terminal-SCC, fluent-valuation, or other unchecked semantic properties.

## Focused verification for this implementation

No full Docker census was run while implementing this accounting. Before the guided merger, focused checks used the pinned image and fresh per-case JVMs to cover one MTSA `C` semantic match, the `Eqivalent` deliberate difference with zero semantic matches, the `APRIMES` extended limit with zero semantic matches, and an undeclared one-state MTSA limit producing `unclassified_failure` and exit status 1. Those runs had the then-current 197-entry discovery count.

The merged implementation added these focused checks without rerunning the historical corpus:

- `node --test test/compatibility-fixtures.test.mjs`: four tests passed for all 21 identities, rejection/AUT declarations, preservation of the four extended limits and `Eqivalent`, and the non-executing legacy entry point;
- `LTSA_DOCKER=1 node test/reference/compatibility.mjs guided/`: **21 semantic matches and zero failures**, with 218 discovered identities, 21 selected/report entries, 21 fresh pinned-Docker JVM invocations, and 124 complete source manifests; `completeCensus` remained `false` because the source filter was present;
- invoking `node test/reference/deferred-compatibility.mjs` after that smoke printed the unified-census notice and left the JSON report byte-for-byte unchanged.

These are targeted runner checks, not refreshed release evidence. The remaining full evidence command is `LTSA_DOCKER=1 npm run test:compat`; it must produce an unfiltered 218-entry pinned-Docker report with `completeCensus: true` and freshly classify every historical and guided case.
