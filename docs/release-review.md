# Manual release review and publication

ADR 0008 makes human Dagre/Cytoscape visual review and a documented Chrome/NVDA learner-journey pass mandatory. Automated scans, accessibility-tree captures, screenshots inspected only by an AI agent, and workflow success are **not** substitutes for either review.

## 1. Freeze one candidate

Use one commit and the artifacts uploaded by its successful `Verify and publish LTSA.ts` run:

- `tested-pages-artifact`: the complete `dist-pages/` directory;
- `standalone-offline-html`: `dist-standalone/index.html`;
- `production-acceptance`: reports, screenshots, DOM, diagnostics, and benchmark provenance;
- `current-stable-acceptance`: current-Chrome results when its version differs from the pinned shell;
- `compatibility-evidence`: the strict classic-LTSA census.

Record the full commit SHA and these lowercase SHA-256 values in **both** human review records:

```sh
sha256sum dist-pages/index.html dist-standalone/index.html
```

The values must match `test-results/artifact-identity.json`, `test-results/current-stable/release-candidate.json` when the version-difference smoke is required, and `test/benchmark-manifest.json`. Do not rebuild between review and deployment. Any source, dependency, lockfile, or artifact change creates a new candidate and invalidates the reviews.

## 2. Human Dagre/Cytoscape visual review

A human reviewer must inspect the running reviewed Pages artifact, not only automated geometry assertions. Use normal and dark themes, desktop and 390×844 layouts, and reduced motion where relevant. Review the retained images in `test-results/visual-graph-quality/` and `test-results/visual-dark-theme/` as navigation aids, but also operate the corresponding live views.

Record observations for all of the following:

- long action labels, named and hidden (`tau`) self-loops, parallel edges, arrowheads, and unambiguous endpoints;
- the wide and deep fixtures, including label separation, clipping, node overlap, and narrow-screen legibility;
- ordinary, `END`, and `ERROR` state kinds without relying on color alone;
- selection, traversal, witness, and component-participant overlays, including their textual equivalents;
- replay and overlay changes retaining semantic coordinates without an automatic Dagre relayout;
- the 200-state/1,000-transition drawing and larger-graph textual fallback, with no semantic truncation;
- full-screen entry/exit and fitting without a Dagre relayout, plus the initially collapsed transition accordion opened to inspect every paginated row;
- always-visible, enabled **Hide code**/**Show code** before compilation and in every Inspector view, plus component-animation session and layout preservation, readable right-hand actions on wide screens, and non-overflowing narrow reflow;
- keyboard focus, zoom/reflow, dark-theme contrast, and readable fallback/table content.

For each item record `pass` or `fail`, the live fixture/view used, and a concrete observation. Attach reviewer-captured evidence for any failure or ambiguous result. An overall pass requires every applicable item to pass; `not reviewed` is not a pass.

Suggested record (copy into the release issue or review document and complete it):

```text
Review: human Dagre/Cytoscape visual review
Reviewer (human name and GitHub identity):
Date and time zone:
Commit:
Pages index SHA-256:
Standalone HTML SHA-256:
Browser and exact version:
OS and display/scaling:
Live artifact location or downloaded workflow run:
Fixtures/views and observations (one pass/fail row per checklist item above):
Failures and evidence:
Overall result: PASS / FAIL
Reviewer attestation: I personally performed this review of the artifacts named above.
```

## 3. Human Chrome/NVDA learner-journey review

Use current-stable full Chrome on Windows with NVDA. Record exact Chrome, NVDA, and Windows versions. Browser headless mode, axe, accessibility-tree snapshots, and another screen reader do not satisfy this gate.

Starting at the reviewed `/ltsa.ts/` artifact, personally perform and narrate at least this journey:

1. Open the homepage, navigate by keyboard to **Learn FSP concepts**, and enter the Actions lesson.
2. Follow the guided Signal example deep link into the workbench; verify the announced page, example identity, target, and source.
3. Edit a small FSP model with CodeMirror. Confirm readable source navigation/editing, the 150 ms diagnostic behavior, diagnostic announcements, and that ordinary editing does not announce or start implicit graph analysis.
4. Use explicit Compile and Safety commands. Confirm focus management, result announcements, satisfied/violating content as applicable, and that busy/cancel/restart states are understandable.
5. Navigate the inspector tabs with arrow/Home/End keys. Use the textual graph and eligible-action controls as equivalents to the drawing; traverse and replay without losing the virtual cursor or keyboard focus.
6. Open export controls and confirm meaningful names, descriptions, and download feedback.
7. Reload the guided deep link and verify source/target recovery and usable focus. Exercise a dialog and confirm focus returns to its trigger when it closes.
8. Repeat critical views at 200% zoom and with reduced motion. Check visible focus, reading order, announcements, and that no information depends only on color, position, or animation.

Record exact keystrokes or NVDA commands where they matter, expected versus observed speech, and every failure. An overall pass requires the complete primary journey and equivalent textual operations to succeed.

Suggested record:

```text
Review: manual Chrome/NVDA primary learner journey
Reviewer (human name and GitHub identity):
Date and time zone:
Commit:
Pages index SHA-256:
Standalone HTML SHA-256:
Chrome exact version:
NVDA exact version:
Windows exact version/build:
Live artifact location or downloaded workflow run:
Journey steps, NVDA commands, expected speech, observed speech (pass/fail for each step):
Keyboard/focus/200%-zoom/reduced-motion observations:
Failures and reviewer-captured evidence:
Overall result: PASS / FAIL
Reviewer attestation: I personally performed this review with Chrome and NVDA on the artifacts named above.
```

## 4. Protect and dispatch deployment

The `github-pages` environment must have a required reviewer who is a person responsible for checking both completed records. The reviewer must reject deployment if either record is missing, failed, or names different bytes. Branch restrictions alone are not a review gate.

Push and pull-request workflow runs verify only; their `deploy` and `deployed-smoke` jobs are skipped. After both reviews pass:

1. Open **Actions → Verify and publish LTSA.ts → Run workflow** on the reviewed commit.
2. Enter the exact reviewed `dist-pages/index.html` and `dist-standalone/index.html` SHA-256 values. Dispatching is not itself review evidence.
3. Let all automated gates rerun. At the `github-pages` deployment gate, the required reviewer rechecks the two human records and artifact identities before approving.
4. The deployment job downloads the tested artifacts and fails if either hash differs from the reviewed inputs. It never rebuilds them.
5. Require `deployed-smoke` to pass against `https://davprs.github.io/ltsa.ts/`. It compares every public response byte with the tested Pages directory before exercising deep links, real Workers, compilation, Safety, traversal, persistence, and exports.

Retain the completed human records and the `deployment-artifact-identity` and `deployed-acceptance` workflow artifacts with the release report. A failed public smoke is a failed release, not a successful deployment with a follow-up test.
