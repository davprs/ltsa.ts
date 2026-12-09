# ADR 0001: First-release FSP language coverage and classic V3.0 parity roadmap

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Choose the first-release FSP language coverage](https://github.com/davprs/ltsa.ts/issues/4)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Compatibility evidence:** [Classic Java LTSA reference baseline](../research/classic-java-ltsa-reference-baseline.md)
- **Scope update:** [ADR 0009](0009-complete-fsp-and-editor-scope.md) supersedes this decision's deferral-only statements for `menu`, `animation`, `constraint`, and AUT `import`.

## Context

The first release needs a precise promise about which existing FSP sources compile unchanged. The recovered TypeScript engine already implements much of the classic finite-state language and has representative differential evidence, but current parser support is not a release contract. In particular, accepting a declaration while discarding its meaning would create false compatibility.

The compatibility oracle is the hash-pinned standalone classic LTSA V3.0 distribution identified in the reference baseline. Its 98 distributed models are broad evidence, not a complete grammar or an upstream regression suite. Redistribution rights for those models have not been verified, so repository-owned fixtures must be independently authored unless permission is established.

## Decision

### 1. Compatibility destination

**Full support** means the complete documented standalone classic V3.0 FSP language and its source-level semantics. Reaching that destination requires more than passing all 98 distributed examples: grammar and behavior not exercised by the corpus also need targeted oracle probes.

Full source-level support does not require pixel-identical user interfaces, SceneBeans itself, later LTSA variants, plugins, or timed extensions. The first release has the smaller mandatory boundary below; full V3.0 language support is the explicit longer-term destination.

Compatibility is semantic, not bug-for-bug. For supported constructs, match V3.0's observable finite expression and graph behavior. Replace Java crashes, hangs, arbitrary fallback behavior, and host-dependent UI behavior with deterministic diagnostics or documented limits rather than reproducing implementation defects.

### 2. Mandatory first-release language

The first release must accept and implement the following constructs unchanged on finite models:

- Reusable multi-state process definitions, parameters and defaults, local states, action prefix, choice, recursion, `STOP`, `ERROR`, and sequential `END`.
- `const`, `range`, and `set` declarations; arithmetic and Boolean expressions; indexed actions, states, and process arguments; action-set cardinality and selection.
- `if then else`, `when` guards, and `forall` replication.
- Parallel composition and shared-action synchronization; process labels and access sharing with `:` and `::`.
- Alphabet extension `+`, relabelling `/`, hiding `\`, interface `@`, and high/low priority `<<` and `>>`.
- Safety `property` processes; parameterized and conditional `progress` declarations.
- `fluent` declarations and `assert` formulas using the implemented FLTL operators, action and fluent propositions, quantifiers, and named assertion references.
- The classic compile-time directives `minimal`, `deterministic`, and `compose`, with their observable graph semantics.

These are release requirements, not best-effort parser features. Exact graph-operation and verification-witness contracts remain decisions for [Define first-release LTS graph operations](https://github.com/davprs/ltsa.ts/issues/5) and [Define first-release verification checks and witnesses](https://github.com/davprs/ltsa.ts/issues/6).

The first release defers `menu`, `animation` and SceneBeans mappings, `constraint`, multi-file `import`, Supertrace, and timed/plugin extensions. They remain on the full-parity roadmap. No deferred construct may be accepted as a no-op; the current parse-and-discard handling of `menu` is therefore non-compliant and must change before the language contract is claimed.

### 3. Files and target selection

- `.fsp` and historical `.lts` files use the same grammar. The suffix never changes language semantics.
- New `.fsp` source is UTF-8. Historical `.lts` imports accept UTF-8 and fall back to ISO-8859-1, matching the existing Java differential runner. Invalid or ambiguous input produces a file-level diagnostic instead of silently replacing source characters.
- First-release files are self-contained; external `import` resolution is deferred.
- Callers may select a target explicitly. Without a target, compilation selects the first composition in source order, or the first process when no composition exists. An explicitly requested unknown target is an error; do not reproduce classic arbitrary fallback behavior.
- Compatibility fixtures record the exact target and relevant options as part of their identity.

### 4. Valid-but-unsupported FSP

Every recognized classic construct outside the active support boundary produces a deterministic error diagnostic with:

- stable code `unsupported-construct`;
- the construct name;
- a source range;
- no partial LTS, target list, properties, or assertions.

This category is distinct from malformed source and from semantic errors such as duplicate definitions. Unknown non-classic syntax is not automatically classified as valid-but-unsupported. A deferred construct anywhere in a self-contained file prevents compilation even when it appears unrelated to the selected target; declarations must never be silently skipped to obtain a compatibility pass.

### 5. Representative compatibility manifest

Maintain a versioned manifest with four layers:

1. **Independently authored microfixtures** for every supported grammar rule and semantic boundary. Cover parameters/defaults, expression precedence and overflow, guards, indexing, set operations, sequential composition, synchronization, relabelling, hiding, priority, properties, FLTL, malformed input, and every deferred construct's unsupported diagnostic.
2. **The unchanged, hash-pinned 98-model V3.0 corpus.** Record source hash, exact target, options, and observed Java result. Classify every discovered target as a semantic match, an expected unsupported construct, or an explicit resource/reference limit. Never silently skip a target.
3. **Deep semantic comparisons on named representative models.** Include the currently exercised process, composition, safety, progress, priority, fluent, and assertion examples from the reference baseline, and add sequential-composition coverage using `DatabaseRing.lts`.
4. **A full-parity expansion section** for deferred V3.0 constructs. `menu`, `constraint`, `import`, and animation support require corresponding oracle-backed fixtures before they can be called implemented.

A resource/reference limit is not a semantic pass. Expected unsupported behavior is not a compatibility failure, but it also is not evidence that the construct is supported. Exact release thresholds belong to [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11).

## Consequences

- The broad classic core already present in the engine becomes mandatory and must retain differential coverage.
- Structured unsupported-construct diagnostics and honest handling of `menu` are required; parser acceptance alone is insufficient.
- The existing 193 successful Java comparisons remain useful representative evidence, but do not prove first-release completeness or full V3.0 support.
- Official corpus files remain external, hash-checked oracle inputs unless redistribution permission is established. Repository-owned regression fixtures are independently authored.
- The compatibility manifest distinguishes unsupported-by-policy, semantic mismatch, and resource/reference limits so these outcomes cannot be collapsed into a single pass count.
- Subsequent map tickets must use this language boundary without implicitly deciding graph operations, check semantics, editor capabilities, runtime architecture, or release thresholds.
