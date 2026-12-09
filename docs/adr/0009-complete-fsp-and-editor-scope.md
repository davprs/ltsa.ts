# ADR 0009: Complete FSP and editor scope

- **Status:** Accepted
- **Date:** 2026-12-09
- **Supersedes:** The deferral-only scope statements in [ADR 0001](0001-first-release-fsp-language-coverage.md) and [ADR 0005](0005-first-release-fsp-language-server-capabilities.md)
- **Related decisions:** [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md), [ADR 0003](0003-verification-checks-and-witnesses.md), [ADR 0004](0004-standalone-typescript-engine-contract.md), [ADR 0006](0006-browser-runtime-and-frontend-stack.md), [ADR 0007](0007-example-to-workbench-journey.md), [ADR 0008](0008-first-release-acceptance-gates.md)

## Context

The initial release map deferred classic `menu`, `animation`, `constraint`, and multi-file `import` declarations, as well as rename, formatting, code actions, signature help, workspace symbols, semantic tokens, and incremental synchronization. The release objective subsequently expanded to include those capabilities. Accepting the declarations while discarding their meaning, or relabelling the old unsupported fixtures as passes, would violate the semantic and compatibility contracts.

The original decisions also required full-document synchronization. Incremental synchronization is now required, but only with the same UTF-16 correctness, versioning, atomicity, and stale-result protection.

## Decision

### 1. Classic declarations have real semantics

`menu`, `animation`, `constraint`, and AUT `import` are supported source language, not accepted no-ops.

- Menus and SceneBeans relation mappings are preserved as renderer-neutral compiled metadata, including composition, relabelling, parts, actions, controls, and target enablement. They do not silently alter the LTS. A SceneBeans player itself remains outside the engine contract.
- Constraints compile to deterministic safety-property monitors and participate in composition. Invalid and non-safety formulas fail atomically with source-located diagnostics.
- AUT imports use an explicit synchronous host resolver and immutable input snapshots. Neither the engine nor language service performs ambient filesystem or network I/O. Imported AUT execution starts at state `0`, matching classic behavior.
- Every recognized declaration is validated even when unused. Unsupported AST node names retained internally for compatibility do not imply that valid source remains unsupported.

### 2. Cross-file tooling is explicit and bounded

The language workspace can hold independently versioned background documents. AUT filename definition navigation uses one canonical URI resolver shared with file-picker snapshots and the analysis compiler. File names are decoded FSP strings, not pre-escaped URI paths; spaces, `%`, `?`, `#`, escapes, and Unicode therefore retain their literal identity.

This is AUT inclusion, not a new FSP module system. Process references, rename, and references do not silently cross documents. Opening, closing, switching, or restarting documents must preserve or reconstruct the complete virtual workspace without duplicate `didOpen` notifications. Analysis remains usable from its explicit snapshots when language tooling is unavailable.

### 3. Advanced editor operations are supported

The environment-neutral service and browser LSP support semantic prepare-rename/rename, document and range formatting, diagnostic-backed code actions, signature help, workspace symbols, and full semantic tokens in addition to the original diagnostics, completion, hover, definition, references, and document symbols.

The server advertises incremental UTF-16 text synchronization. Changes are validated and applied atomically in order; every result remains scoped to document version, incarnation, and service generation. CodeMirror uses the semantic-token capability, while lightweight syntax highlighting remains available independently.

The 150 ms diagnostic debounce remains authoritative even when an edit triggers an implicit completion, hover, signature-help, or semantic-token request. Such a request waits for the pending synchronization window and then runs against current text; it does not force an early `didChange`. Explicit editor commands may deliberately call `syncNow()` to flush current text immediately. Request coordination also inspects CodeMirror's actual unsynced `ChangeSet`, because an LSP view plugin can run before the controller's edit listener.

### 4. Compatibility accounting remains strict

The pinned classic corpus and targeted oracle fixtures exercise the newly supported behavior. There are no unsupported-case waivers for these constructs. The compatibility report must continue to distinguish semantic matches, extended Java-oracle resource limits, reference errors, mismatches, and the source-hashed deliberate weak-bisimulation difference required by ADR 0002.

All numerical, accessibility, visual, lifecycle, packed-package, production-artifact, and deployed-site gates in ADR 0008 remain unchanged.

## Consequences

- The engine root exposes AUT parsing, resolver-based compilation, and menu inspection without a second compiler implementation.
- Editor and analysis lifecycles share canonical import identities but not mutable source state.
- Compatibility evidence can claim zero unsupported cases only because the corresponding semantics and differential tests exist.
- Older paragraphs describing these capabilities as deferred are historical scope statements and must be read with this amendment.
