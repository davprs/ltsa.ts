# ADR 0003: Verification checks, verdicts, and witness certificates

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision ticket:** [Define first-release verification checks and witnesses](https://github.com/davprs/ltsa.ts/issues/6)
- **Parent map:** [Define the first release of LTSA for the web](https://github.com/davprs/ltsa.ts/issues/1)
- **Related decisions:** [ADR 0001](0001-first-release-fsp-language-coverage.md), [ADR 0002](0002-lts-graph-operations-traversal-and-visualization.md)
- **Compatibility evidence:** [Classic Java LTSA reference baseline](../research/classic-java-ltsa-reference-baseline.md)

## Context

The first release must distinguish actual proofs and counterexamples from incomplete exploration and illustrative paths. Classic V3.0 documents Safety, Progress, and LTL checks; it does not document generic Livelock or Starvation verdict buttons. Its Progress operation uses Fair Choice and terminal strongly connected components. Safety uses breadth-first search and returns a shortest failure trace.

The recovered engine implements all three classic check families plus generic tau-cycle and action-avoidance searches. New targeted V3.0 probes established two differences in the current TypeScript behavior: classic creates one aggregate default progress obligation when no declarations exist, and it can report a singleton successful-`END` state as an empty terminal-set violation. The current engine instead checks one default obligation per action and skips terminal states without outgoing transitions.

## Decision

### 1. Required check families and derived diagnostics

The first release provides:

- classic **Safety**;
- classic **Progress**, including declared, parameterized, conditional, and default obligations;
- **fluent/FLTL assertion checking**, with explicit fairness options;
- separately named derived inspections for **potential internal-action cycles** and **action-avoiding executions**.

Supertrace remains deferred. Derived inspections are not presented as classic Livelock or Starvation verdicts. A model-level starvation interpretation refers to a specific progress/LTL obligation and its fairness assumptions rather than merely to an arbitrary action-avoiding cycle.

### 2. Verdicts and completeness

Every check distinguishes:

- **satisfied:** exhaustive checking found no violation under the recorded graph and assumptions;
- **violation:** a valid counterexample certificate was found;
- **inconclusive:** no conclusive verdict is available because of a state/transition limit, cancellation, unsupported mode, or incomplete search.

Results identify the graph, options, completeness, and relevant exploration counts. A valid violation remains conclusive even when later exploration stops. A satisfied result requires exhaustive coverage. An inconclusive result may include search statistics or a partial diagnostic prefix, but never labels that prefix as a counterexample or reports “safe.”

Progress produces one result per expanded obligation. Each obligation has its own verdict and terminal-SCC certificates, or an explicitly marked bounded subset of certificates. Parameterized obligations remain distinct when they share an SCC. One obligation may be conclusively violated while another remains inconclusive.

### 3. Safety

Safety performs breadth-first search and returns a shortest reachable trace to:

- an `ERROR` state, reported as an error/property violation; or
- a normal state with no outgoing transitions, reported as deadlock.

Successful `END` is not deadlock. The result identifies the offending state and failure kind and contains a replayable shortest trace, including an empty trace for an initial violation. Another equally short valid witness is acceptable; arbitrary classic tie-breaking is not a parity requirement.

### 4. Progress and Fair Choice

Progress uses classic **Fair Choice** and examines every reachable **terminal strongly connected component**: a strongly connected component with no transition leaving it. A declared obligation is violated by a terminal SCC containing none of its required actions. For a conditional declaration, the condition must occur in that terminal set.

With no declarations, the engine creates **one default obligation containing the entire target alphabet**. It does not create one default obligation per action.

Every reachable terminal SCC is considered, including singleton `STOP`, deadlock, and successful-`END` states. Consequently, an empty terminal action set can violate an obligation even when Safety regards the same `END` state as successful termination. This preserves the targeted V3.0 observation. The result identifies the terminal state kind and never relabels `END` as deadlock.

A terminal-SCC certificate contains the SCC's states and actions, a shortest prefix to it, and a closed walk. A nonempty closed walk covers every transition in the SCC, so repeating it demonstrates the required Fair Choice behavior. A zero-edge terminal state produces a finite terminal witness with an explicitly empty cycle, not a fabricated self-loop.

### 5. Fluent and FLTL assertions

Each assertion result records the assertion identity, formula/options, Fair Choice setting, and the fluent definitions or initial values needed to interpret the result.

LTL checking defaults to Fair Choice enabled, consistent with the current engine and compatibility runner. An explicit unfair mode is supported and recorded. Progress always uses Fair Choice; derived inspections default to no fairness assumption.

An assertion violation contains a finite prefix and either:

- a nonempty repeatable cycle with projected model transitions and the proposition/fluent valuations needed for independent validation; or
- an explicit terminal-stuttering marker when the counterexample remains in a terminal state.

Internal tableau states are not the public witness model. A satisfied fair-choice result must not silently depend on unfair executions, and an unfair result must not be presented as a fair-choice verdict.

### 6. Derived internal-cycle and action-avoidance inspections

A **potential internal-action cycle** is a reachable closed walk consisting only of `tau`. Its result uses `fairness: "none"` and reports whether visible exits are enabled. It must not be called a fair-choice livelock when a visible exit is available.

An **action-avoiding execution** is a reachable closed walk avoiding a requested action set. It does not by itself prove Fair Choice, that an action was enabled infinitely often, or process/resource starvation.

These diagnostics can support teaching and exploration, but their names, assumptions, and witnesses must not overstate what they prove.

### 7. Witness certificates and graph provenance

Every witness is a JSON-compatible, independently replayable certificate containing its graph identity, assumptions, contiguous model transitions, and witness kind. A public validator checks it before traversal or animation loads it.

Validation requires:

- a prefix beginning at the identified graph's initial state, with every transition present and contiguous;
- a nonempty cycle returning to its starting state;
- an empty cycle only with an explicit terminal-state marker;
- the required shortest length for Safety;
- the terminal-SCC identity, action avoidance, condition, and full closed-walk coverage for Progress;
- projected model steps and relevant valuations for LTL;
- explicit absence of Fair Choice claims for derived inspections.

Each check operates on the exact graph passed to it, and witnesses use that graph's state IDs. Primary workbench analysis runs on the original LTS. Checking a minimized or determinized graph is separately labelled. The first release does not automatically map transformed witnesses back to the original graph and never replays transformed state IDs against it as though they were equivalent.

### 8. Required conformance evidence

The verification manifest includes:

- **Safety:** initial `ERROR`, initial `STOP`, successful `END`, competing paths with shortest-length assertions, mixed composite termination/deadlock, `DiningPhilosophers.lts`, and `Mutex_property.lts`.
- **Progress:** `Coin.lts`, `Twocoin.lts`, conditional and parameterized obligations, `ReadersWritersPriority.lts`, `Maximal_progress.lts`, the independently authored default-alphabet and `serve -> END` probes, nonterminal SCCs that are not fair-progress violations, and multiple obligations sharing an SCC.
- **LTL:** `Mutex_fluent.lts`, fair and unfair `SingleLaneBridge_fluent.lts` cases, fluent initialization/start/end behavior, action propositions, terminal stuttering, quantifiers, named assertions, and independently validated lassos.
- **Derived inspections:** tau cycles with and without visible exits and action-avoiding cycles that cannot be labelled fair starvation.
- **Limits:** exhaustion before a violation is inconclusive; exhaustion after a valid violation preserves that violation while unfinished obligations remain inconclusive.
- **Replay:** every certificate passes the public validator and traversal loader; altered transitions, disconnected prefixes, broken cycles, and mismatched graph identities are rejected.

Where practical, witness validation uses an independent checker rather than only rerunning the search implementation that produced the result. Exact resource thresholds remain with [Agree on first-release acceptance gates](https://github.com/davprs/ltsa.ts/issues/11).

## Consequences

- The current per-action default Progress fallback must change to one aggregate alphabet obligation.
- The current Progress checker must consider empty terminal SCCs, including successful `END`, and represent empty-cycle terminal witnesses explicitly.
- Progress results need per-obligation verdicts, terminal-SCC metadata, and Fair Choice closed-walk certificates rather than arbitrary illustrative cycles.
- Safety and Progress need explicit incomplete/limit results; LTL's existing inconclusive result must be aligned with the common result model.
- Generic `checkLivelock` and `checkStarvation` names and presentation overstate their current evidence and must be renamed or constrained to the derived-diagnostic semantics above.
- Public witness validation and exact graph provenance are required before witness replay.
- Exact TypeScript interfaces belong to [Define the standalone TypeScript engine contract](https://github.com/davprs/ltsa.ts/issues/7); learner presentation belongs to [Shape the example-to-workbench journey](https://github.com/davprs/ltsa.ts/issues/10).
