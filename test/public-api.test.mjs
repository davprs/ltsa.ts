import assert from 'node:assert/strict';
import test from 'node:test';
import * as LTSA from 'ltsa.ts';

function identifyGraph(graph) {
  const payload = JSON.stringify({
    schema: graph.schema,
    version: graph.version,
    initial: graph.initial,
    states: graph.states.map(({ id, kind }) => ({ id, kind })).sort((left, right) => left.id - right.id),
    transitions: graph.transitions.map(({ id, from, action, to }) => ({ from, action, to, id }))
      .sort((left, right) => left.id - right.id),
    alphabet: [...graph.alphabet].sort(),
  });
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < payload.length; index++) {
    hash ^= BigInt(payload.charCodeAt(index));
    hash = hash * 0x100000001b3n & 0xffffffffffffffffn;
  }
  return `g${hash.toString(16).padStart(16, '0')}`;
}

function withOpaqueIds(graph) {
  const states = new Map(graph.states.map((state, index) => [state.id, 41 + index * 53]));
  const transitions = new Map(graph.transitions.map((edge, index) => [edge.id, 701 + index * 29]));
  const mapped = {
    ...graph,
    initial: states.get(graph.initial),
    states: graph.states.map(state => ({ ...state, id: states.get(state.id) })).reverse(),
    transitions: graph.transitions.map(edge => ({
      ...edge, id: transitions.get(edge.id), from: states.get(edge.from), to: states.get(edge.to),
    })).reverse(),
  };
  return { ...mapped, id: identifyGraph(mapped) };
}

test('the package entry point supports direct engine use without the workbench', () => {
  const result = LTSA.compile(`
    SWITCH = (on -> off -> SWITCH).
    ||SWITCHES = forall [i:1..2] switch[i]:SWITCH.
  `, 'SWITCHES');

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.lts.name, 'SWITCHES');
  assert.equal(LTSA.checkSafety(result.lts).kind, 'satisfied');

  const stateCount = result.lts.states.length;
  const minimized = LTSA.minimize(result.lts);
  assert.equal(minimized.ok, true, JSON.stringify(minimized));
  assert.ok(minimized.value.states.length <= stateCount);
  assert.equal(minimized.value.provenance.kind, 'minimized');
  assert.equal(minimized.value.provenance.source, result.lts.id);
  assert.equal(result.lts.states.length, stateCount, 'transformations must not mutate the input graph');
});

test('Safety returns graph-bound verdicts and shortest witness certificates', () => {
  const safe = LTSA.checkSafety(LTSA.compile('P = (finish -> END).').lts);
  assert.equal(safe.kind, 'satisfied');
  assert.equal(safe.witness, undefined);
  assert.equal(safe.statistics.visitedStates, 2);

  const compiled = LTSA.compile('P = (long -> Q | bad -> ERROR), Q = (bad -> ERROR).');
  const violation = LTSA.checkSafety(compiled.lts);
  assert.equal(violation.kind, 'violation');
  assert.equal(violation.failure, 'error');
  assert.equal(violation.witness.schema, 'ltsa.witness');
  assert.equal(violation.witness.version, 1);
  assert.equal(violation.witness.kind, 'safety');
  assert.equal(violation.witness.graph, compiled.lts.id);
  assert.deepEqual(violation.witness.prefix.map(edge => edge.action), ['bad']);
  assert.deepEqual(violation.witness.cycle, []);

  const limited = LTSA.checkSafety(compiled.lts, { maxSteps: 0 });
  assert.equal(limited.kind, 'inconclusive');
  assert.equal(limited.diagnostics[0].code, 'search-limit');
  const cancelled = LTSA.checkSafety(compiled.lts, { shouldCancel: () => true });
  assert.equal(cancelled.kind, 'inconclusive');
  assert.equal(cancelled.diagnostics[0].code, 'cancelled');
});

test('Safety witnesses validate independently and load atomically into traversal', () => {
  const compiled = LTSA.compile('P = (long -> Q | bad -> ERROR), Q = (bad -> ERROR).');
  const verdict = LTSA.checkSafety(compiled.lts);
  assert.equal(verdict.kind, 'violation');
  const witness = JSON.parse(JSON.stringify(verdict.witness));
  const valid = LTSA.validateWitness(compiled.lts, witness);
  assert.deepEqual(valid, { ok: true, value: witness });

  const other = LTSA.compile('OTHER = (other -> OTHER).');
  assert.equal(LTSA.validateWitness(other.lts, witness).diagnostics[0].code, 'invalid-witness');
  const altered = LTSA.validateWitness(compiled.lts, {
    ...witness, prefix: [{ ...witness.prefix[0], action: 'long' }],
  });
  assert.equal(altered.ok, false);
  assert.equal(altered.diagnostics[0].code, 'invalid-witness');

  const long = compiled.lts.transitions.find(edge => edge.from === compiled.lts.initial && edge.action === 'long');
  const longBad = compiled.lts.transitions.find(edge => edge.from === long.to && edge.action === 'bad');
  const nonshortest = LTSA.validateWitness(compiled.lts, { ...witness, prefix: [long, longBad] });
  assert.equal(nonshortest.ok, false);
  assert.match(nonshortest.diagnostics[0].message, /shortest/i);

  const created = LTSA.createTraversalSession(compiled.lts);
  assert.equal(created.ok, true);
  const session = created.value;
  const loaded = session.loadWitness(witness);
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.deepEqual(session.snapshot().history, witness.prefix.map(edge => edge.id));
  const before = session.snapshot();
  const rejected = session.loadWitness({ ...witness, prefix: [{ ...witness.prefix[0], to: 999 }] });
  assert.equal(rejected.ok, false);
  assert.deepEqual(session.snapshot(), before);
});

test('Progress binds obligations and certificates to a model and exact graph', () => {
  const compiled = LTSA.compile('P = (spin -> P | serve -> END).\nprogress SERVE = {serve}');
  const verdict = LTSA.checkProgress(compiled.model);
  assert.equal(verdict.kind, 'violation');
  assert.equal(verdict.graph, compiled.lts.id);
  assert.equal(verdict.obligations.length, 1);
  assert.equal(verdict.obligations[0].property, 'SERVE');
  assert.equal(verdict.obligations[0].kind, 'violation');
  const witness = verdict.obligations[0].witnesses[0];
  assert.equal(witness.kind, 'progress');
  assert.equal(witness.graph, compiled.lts.id);
  assert.deepEqual(witness.assumptions, { fairChoice: true });
  assert.deepEqual(witness.prefix.map(edge => edge.action), ['serve']);
  assert.deepEqual(witness.cycle, []);
  assert.equal(witness.terminal.state.kind, 'end');

  const transformed = LTSA.minimize(compiled.lts);
  assert.equal(transformed.ok, true);
  const transformedVerdict = LTSA.checkProgress(compiled.model, { graph: transformed.value });
  assert.equal(transformedVerdict.obligations[0].witnesses[0].graph, transformed.value.id);

  const components = LTSA.compile('P = (spin -> P).', undefined, { componentOnly: true });
  const unavailable = LTSA.checkProgress(components.model);
  assert.equal(unavailable.kind, 'inconclusive');
  assert.equal(unavailable.diagnostics[0].code, 'graph-unavailable');
});

test('Progress witness validation checks terminal SCCs and complete Fair Choice walks', () => {
  const compiled = LTSA.compile(`
    P = (a -> Q | b -> P),
    Q = (c -> P | d -> Q).
    progress NEVER = {never}
  `);
  const verdict = LTSA.checkProgress(compiled.model);
  const witness = JSON.parse(JSON.stringify(verdict.obligations[0].witnesses[0]));
  assert.deepEqual(LTSA.validateWitness(compiled.lts, witness), { ok: true, value: witness });
  for (const candidate of [
    { ...witness, cycle: witness.cycle.slice(1) },
    { ...witness, terminal: { ...witness.terminal, states: [0] } },
    { ...witness, obligation: { actions: ['a'] } },
  ]) {
    const invalid = LTSA.validateWitness(compiled.lts, candidate);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.diagnostics[0].code, 'invalid-witness');
  }

  const ending = LTSA.compile('P = (serve -> END).\nprogress SERVE = {serve}');
  const terminal = LTSA.checkProgress(ending.model).obligations[0].witnesses[0];
  assert.equal(LTSA.validateWitness(ending.lts, terminal).ok, true);
  const fabricatedLoop = LTSA.validateWitness(ending.lts, { ...terminal, cycle: terminal.prefix });
  assert.equal(fabricatedLoop.ok, false);
});

test('assertion certificates validate formulas, valuations, fairness, and terminal stuttering', () => {
  const compiled = LTSA.compile(`
    P = (request -> BUSY), BUSY = (wait -> BUSY).
    fluent Owed = <request, grant>
    assert CLEARS = [](Owed -> <> !Owed)
  `);
  const verdict = LTSA.checkAssertion(compiled.model, 'CLEARS');
  assert.equal(verdict.kind, 'violation');
  assert.equal(verdict.assertion, 'CLEARS');
  assert.deepEqual(verdict.assumptions, { fairChoice: true });
  const witness = JSON.parse(JSON.stringify(verdict.witness));
  assert.deepEqual(LTSA.validateWitness(compiled.lts, witness), { ok: true, value: witness });
  assert.equal(LTSA.validateWitness(compiled.lts, {
    ...witness, valuations: witness.valuations.map(() => ['not-a-proposition']),
  }).ok, false);
  assert.equal(LTSA.validateWitness(compiled.lts, { ...witness, formula: { ...witness.formula, root: 0 } }).ok, false);
  assert.equal(LTSA.validateWitness(compiled.lts, { ...witness, cycle: witness.cycle.slice(1) }).ok, false);

  const terminal = LTSA.compile('P = (go -> END).\nassert QUIET = []!go');
  const terminalVerdict = LTSA.checkAssertion(terminal.model, 'QUIET');
  assert.equal(terminalVerdict.kind, 'violation');
  assert.deepEqual(terminalVerdict.witness.cycle, []);
  assert.equal(terminalVerdict.witness.terminal.stuttering, true);
  assert.equal(LTSA.validateWitness(terminal.lts, terminalVerdict.witness).ok, true);
  const { terminal: marker, ...withoutMarker } = terminalVerdict.witness;
  assert.equal(LTSA.validateWitness(terminal.lts, withoutMarker).ok, false);

  const fair = LTSA.compile('P = (retry -> P | grant -> DONE), DONE = (idle -> DONE).\nassert GRANTED = <>grant');
  assert.equal(LTSA.checkAssertion(fair.model, 'GRANTED').kind, 'satisfied');
  const unfair = LTSA.checkAssertion(fair.model, 'GRANTED', { fairChoice: false });
  assert.equal(unfair.kind, 'violation');
  assert.equal(LTSA.validateWitness(fair.lts, unfair.witness).ok, true);
  assert.equal(LTSA.validateWitness(fair.lts, {
    ...unfair.witness, assumptions: { fairChoice: true },
  }).ok, false);

  const unknown = LTSA.checkAssertion(compiled.model, 'MISSING');
  assert.equal(unknown.kind, 'inconclusive');
  assert.equal(unknown.diagnostics[0].code, 'unknown-assertion');
});

test('derived inspection witnesses record limited claims and validate independently', () => {
  const compiled = LTSA.compile('P = (spin -> P | leave -> END) \\ {spin}.');
  const internal = LTSA.inspectInternalActionCycle(compiled.lts);
  assert.equal(internal.kind, 'violation');
  assert.equal(internal.witness.kind, 'internal-action-cycle');
  assert.deepEqual(internal.witness.assumptions, { fairChoice: null });
  assert.deepEqual(internal.witness.visibleExits.map(edge => edge.action), ['leave']);
  const serialized = JSON.parse(JSON.stringify(internal.witness));
  assert.deepEqual(LTSA.validateWitness(compiled.lts, serialized), { ok: true, value: serialized });
  assert.equal(LTSA.validateWitness(compiled.lts, { ...serialized, visibleExits: [] }).ok, false);
  assert.equal(LTSA.validateWitness(compiled.lts, {
    ...serialized, assumptions: { fairChoice: true },
  }).ok, false);

  const avoidance = LTSA.inspectActionAvoidance(compiled.lts, ['leave', 'leave']);
  assert.equal(avoidance.kind, 'violation');
  assert.deepEqual(avoidance.witness.avoidedActions, ['leave']);
  assert.equal(LTSA.validateWitness(compiled.lts, avoidance.witness).ok, true);
  assert.equal(LTSA.validateWitness(compiled.lts, {
    ...avoidance.witness, avoidedActions: ['tau'],
  }).ok, false);
  const session = LTSA.createTraversalSession(compiled.lts).value;
  assert.equal(session.loadWitness(avoidance.witness).ok, true);
});

test('opaque sparse state and transition IDs survive every graph operation and witness replay', () => {
  const compiled = LTSA.compile(`
    P = (a -> Q | a -> R | spin -> P), Q = (b -> Q), R = (b -> STOP) \\ {spin}.
    progress B = {b}
    assert A = <>a
  `);
  const graph = withOpaqueIds(compiled.lts);
  const before = JSON.stringify(graph);
  assert.equal(LTSA.validateGraphDocument(graph).ok, true);
  assert.notEqual(graph.initial, 0);
  assert.equal(graph.states.some((state, index) => state.id === index), false);

  for (const operation of [LTSA.minimize, LTSA.determinize]) {
    const transformed = operation(graph);
    assert.equal(transformed.ok, true, `${operation.name}: ${JSON.stringify(transformed)}`);
    assert.equal(transformed.value.provenance.source, graph.id);
    assert.equal(LTSA.validateGraphDocument(transformed.value).ok, true);
  }

  const safety = LTSA.checkSafety(graph);
  assert.equal(safety.kind, 'violation', JSON.stringify(safety));
  assert.equal(safety.graph, graph.id);
  assert.ok(graph.states.some(state => state.id === safety.state));
  assert.equal(LTSA.validateWitness(graph, safety.witness).ok, true);

  const progress = LTSA.checkProgress(compiled.model, { graph });
  assert.equal(progress.kind, 'violation', JSON.stringify(progress));
  for (const obligation of progress.obligations) {
    if (obligation.kind !== 'violation') continue;
    for (const witness of obligation.witnesses) {
      assert.equal(witness.graph, graph.id);
      assert.deepEqual(witness.terminal.states, [...witness.terminal.states].sort((left, right) => left - right));
      assert.ok(witness.terminal.states.every(id => graph.states.some(state => state.id === id)));
      assert.equal(LTSA.validateWitness(graph, witness).ok, true, JSON.stringify(witness));
    }
  }

  const assertion = LTSA.checkAssertion(compiled.model, 'A', { graph, fairChoice: false });
  assert.equal(assertion.kind, 'violation', JSON.stringify(assertion));
  assert.equal(LTSA.validateWitness(graph, assertion.witness).ok, true);
  const internal = LTSA.inspectInternalActionCycle(graph);
  assert.equal(internal.kind, 'violation', JSON.stringify(internal));
  assert.equal(LTSA.validateWitness(graph, internal.witness).ok, true);
  const avoidance = LTSA.inspectActionAvoidance(graph, ['a']);
  assert.equal(avoidance.kind, 'violation', JSON.stringify(avoidance));
  assert.equal(LTSA.validateWitness(graph, avoidance.witness).ok, true);

  const created = LTSA.createTraversalSession(graph);
  assert.equal(created.ok, true, JSON.stringify(created));
  const session = created.value;
  const selected = session.eligibleTransitions()[0];
  assert.equal(session.step(selected.id).ok, true);
  const snapshot = JSON.parse(JSON.stringify(session.snapshot()));
  assert.equal(snapshot.currentState, selected.to);
  const restored = LTSA.createTraversalSession(graph, snapshot);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.deepEqual(restored.value.snapshot(), snapshot);
  assert.ok(LTSA.exportAUT(graph).value.startsWith(`des(${graph.initial},`));
  assert.ok(LTSA.exportDOT(graph).value.includes(`state_${graph.initial}`));
  assert.equal(JSON.stringify(graph), before, 'operations must not normalize or mutate the caller document');
});

test('all check families honor deterministic limits and cooperative cancellation', () => {
  const compiled = LTSA.compile(`
    P = (a -> Q | a -> R), Q = (b -> Q), R = (b -> STOP).
    progress B = {b}
    assert A = <>a
  `);
  const internal = LTSA.compile('P = (spin -> P | leave -> END) \\ {spin}.');
  const limited = [
    LTSA.checkSafety(compiled.lts, { maxSteps: 0 }),
    LTSA.checkProgress(compiled.model, { maxSteps: 0 }),
    LTSA.checkAssertion(compiled.model, 'A', { maxSteps: 0 }),
    LTSA.inspectInternalActionCycle(internal.lts, { maxSteps: 0 }),
    LTSA.inspectActionAvoidance(compiled.lts, ['a'], { maxSteps: 0 }),
  ];
  for (const result of limited) {
    assert.equal(result.kind, 'inconclusive', JSON.stringify(result));
    assert.ok([compiled.lts.id, internal.lts.id].includes(result.graph));
    assert.equal(result.diagnostics[0].code, 'search-limit');
  }
  const cancelled = [
    LTSA.checkSafety(compiled.lts, { shouldCancel: () => true }),
    LTSA.checkProgress(compiled.model, { shouldCancel: () => true }),
    LTSA.checkAssertion(compiled.model, 'A', { shouldCancel: () => true }),
    LTSA.inspectInternalActionCycle(internal.lts, { shouldCancel: () => true }),
    LTSA.inspectActionAvoidance(compiled.lts, ['a'], { shouldCancel: () => true }),
  ];
  for (const result of cancelled) {
    assert.equal(result.kind, 'inconclusive', JSON.stringify(result));
    assert.equal(result.diagnostics[0].code, 'cancelled');
  }
  const states = LTSA.checkAssertion(compiled.model, 'A', { maxStates: 0 });
  assert.equal(states.kind, 'inconclusive');
  assert.equal(states.diagnostics[0].code, 'state-limit');
  const tautology = LTSA.compile('P = STOP.\nassert TAUTOLOGY = TRUE');
  assert.equal(LTSA.checkAssertion(tautology.model, 'TAUTOLOGY', { maxStates: 0 }).diagnostics[0].code, 'state-limit');
  assert.equal(LTSA.checkProgress(compiled.model, { maxSteps: -1 }).diagnostics[0].code, 'invalid-options');
});

test('component-only compilation returns a reusable source-bound model without a composed graph', () => {
  const source = `
    A = (ready -> work -> A).
    B = (ready -> done -> B).
    ||SYSTEM = (A || B).
  `;
  const result = LTSA.compile(source, 'SYSTEM', { componentOnly: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.lts, undefined);
  assert.deepEqual(Object.keys(result).sort(), ['composition', 'model', 'ok', 'warnings']);
  assert.deepEqual(result.composition, { kind: 'component-only' });
  assert.equal(result.model.source, source);
  assert.equal(result.model.target, 'SYSTEM');
  assert.deepEqual(result.model.targets, ['A', 'B', 'SYSTEM']);
  assert.equal(result.model.components.length, 2);
  assert.deepEqual(result.model.components.map(graph => graph.name), ['A', 'B']);
  assert.deepEqual(result.model.progress, []);
  assert.deepEqual(result.model.assertions, []);
  assert.equal(result.model.warnings, result.warnings);
});

test('compilation limits and cancellation distinguish required components from final composition', () => {
  const source = `
    P = (a -> P | x -> STOP).
    Q = (b -> Q | y -> STOP).
    ||S = (P || Q).
  `;
  const components = LTSA.compile(source, 'S', { componentOnly: true });
  const limited = LTSA.compile(source, 'S', { maxCompositionStates: 3 });
  assert.equal(limited.ok, true, JSON.stringify(limited));
  assert.equal(limited.lts, undefined);
  assert.equal(limited.composition.kind, 'inconclusive');
  assert.equal(limited.composition.diagnostics[0].code, 'state-limit');
  assert.equal(limited.composition.diagnostics[0].operation, 'compile');
  assert.equal(limited.composition.diagnostics[0].target, 'S');
  assert.deepEqual(limited.model.components, components.model.components);
  const animation = LTSA.createAnimationSession(limited.model);
  assert.equal(animation.ok, true);
  assert.ok(animation.value.eligibleAlternatives().length > 0);
  assert.equal(LTSA.checkProgress(limited.model).diagnostics[0].code, 'graph-unavailable');

  const componentFailure = LTSA.compile(source, 'S', { maxComponentStates: 1 });
  assert.equal(componentFailure.ok, false);
  assert.deepEqual(Object.keys(componentFailure).sort(), ['diagnostics', 'ok']);
  assert.equal(componentFailure.diagnostics[0].code, 'state-limit');
  const workFailure = LTSA.compile(source, 'S', { maxSteps: 0 });
  assert.equal(workFailure.ok, false);
  assert.equal(workFailure.diagnostics[0].code, 'search-limit');
  const cancelled = LTSA.compile(source, 'S', { shouldCancel: () => true });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.diagnostics[0].code, 'cancelled');

  let cancelledComposition;
  // Do not couple this phase-boundary check to a magic callback count: added
  // component semantics may need more work without changing cancellation behavior.
  for (let threshold = 1; threshold <= 500 && !cancelledComposition; threshold++) {
    let calls = 0;
    const candidate = LTSA.compile(source, 'S', { shouldCancel: () => ++calls > threshold });
    if (!candidate.ok) {
      assert.equal(candidate.diagnostics[0].code, 'cancelled', JSON.stringify(candidate));
      continue;
    }
    cancelledComposition = candidate;
  }
  assert.ok(cancelledComposition, 'compilation must reach a cancellable composition phase');
  assert.equal(cancelledComposition.composition.kind, 'inconclusive', JSON.stringify(cancelledComposition));
  assert.equal(cancelledComposition.composition.diagnostics[0].code, 'cancelled');
  assert.deepEqual(cancelledComposition.model.components, components.model.components);
  assert.equal(LTSA.compile(source, 'S', { maxSteps: -1 }).diagnostics[0].code, 'invalid-options');
});

test('traversal sessions expose identity-specific alternatives and branch without mutating graphs', () => {
  const compiled = LTSA.compile('P = (a -> A | a -> B | b -> P), A = (end -> END), B = (back -> P).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const before = JSON.stringify(compiled.lts);
  const created = LTSA.createTraversalSession(compiled.lts);
  assert.equal(created.ok, true, JSON.stringify(created));
  const session = created.value;
  assert.equal(session.snapshot().currentState, compiled.lts.initial);
  assert.deepEqual(session.eligibleTransitions().map(edge => edge.action), ['a', 'a', 'b']);

  const toA = session.eligibleTransitions().find(edge => edge.action === 'a'
    && compiled.lts.transitions.some(next => next.from === edge.to && next.action === 'end'));
  const toB = session.eligibleTransitions().find(edge => edge.action === 'a' && edge !== toA);
  assert.ok(toA && toB);
  assert.equal(session.step(toA.id).ok, true);
  assert.equal(session.back().ok, true);
  assert.equal(session.snapshot().currentState, compiled.lts.initial);
  assert.equal(session.forward().ok, true);
  assert.equal(session.back().ok, true);
  const branched = session.step(toB.id);
  assert.equal(branched.ok, true, JSON.stringify(branched));
  assert.deepEqual(session.snapshot().history, [toB.id]);
  assert.equal(session.forward().ok, false);
  assert.equal(session.forward().diagnostics[0].code, 'invalid-session-step');
  assert.equal(session.reset().currentState, compiled.lts.initial);
  assert.deepEqual(session.snapshot().history, []);
  assert.equal(JSON.stringify(compiled.lts), before);
});

test('traversal snapshots restore validated history without sharing live cursors', () => {
  const compiled = LTSA.compile('P = (a -> Q | b -> P), Q = (c -> P).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const first = LTSA.createTraversalSession(compiled.lts);
  assert.equal(first.ok, true);
  const session = first.value;
  const a = session.eligibleTransitions().find(edge => edge.action === 'a');
  session.step(a.id);
  session.step(session.eligibleTransitions()[0].id);
  session.back();
  const snapshot = JSON.parse(JSON.stringify(session.snapshot()));
  assert.equal(snapshot.currentState, a.to);
  assert.equal(snapshot.cursor, 1);
  assert.equal(snapshot.history.length, 2);

  const restoredResult = LTSA.createTraversalSession(compiled.lts, snapshot);
  assert.equal(restoredResult.ok, true, JSON.stringify(restoredResult));
  const restored = restoredResult.value;
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(restored.eligibleTransitions(), session.eligibleTransitions());
  assert.equal(session.forward().ok, true);
  assert.equal(restored.snapshot().cursor, 1, 'restoring must not share a cursor');

  for (const candidate of [
    { ...snapshot, currentState: 999 },
    { ...snapshot, overlay: { ...snapshot.overlay, lastTransition: 999 } },
    { ...snapshot, graph: 'wrong-graph' },
  ]) {
    const invalid = LTSA.createTraversalSession(compiled.lts, candidate);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.diagnostics[0].code, 'invalid-snapshot');
  }
  const unsupported = LTSA.createTraversalSession(compiled.lts, { ...snapshot, version: 2 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.diagnostics[0].code, 'unsupported-schema');
});

test('component animation synchronizes shared actions without exhaustive composition', () => {
  const compiled = LTSA.compile(`
    A = (ready -> work -> A | local -> A).
    B = (ready -> first -> B | ready -> second -> B).
    ||SYSTEM = (A || B).
  `, 'SYSTEM', { componentOnly: true });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  assert.equal(compiled.lts, undefined);
  const created = LTSA.createAnimationSession(compiled.model);
  assert.equal(created.ok, true, JSON.stringify(created));
  const session = created.value;
  const eligible = session.eligibleAlternatives();
  const local = eligible.find(alternative => alternative.action === 'local');
  const ready = eligible.filter(alternative => alternative.action === 'ready');
  assert.ok(local);
  assert.equal(ready.length, 2, 'both synchronized nondeterministic outcomes must be explicit');
  assert.deepEqual(local.participants, [0]);
  assert.deepEqual(local.resultingStates, [0, 0]);
  for (const alternative of ready) assert.deepEqual(alternative.participants, [0, 1]);

  assert.equal(session.step(local.id).ok, true);
  assert.deepEqual(session.snapshot().componentStates, [0, 0]);
  assert.deepEqual(session.snapshot().overlay.participatingComponents, [0]);
  const stepped = session.step(ready[0].id);
  assert.equal(stepped.ok, true, JSON.stringify(stepped));
  assert.deepEqual(session.snapshot().componentStates, ready[0].resultingStates);
  assert.deepEqual(session.snapshot().overlay.participatingComponents, [0, 1]);
  assert.equal(session.back().ok, true);
  assert.deepEqual(session.snapshot().componentStates, [0, 0]);
  assert.equal(session.forward().ok, true);
  assert.deepEqual(session.snapshot().componentStates, ready[0].resultingStates);

  session.back();
  const snapshot = JSON.parse(JSON.stringify(session.snapshot()));
  const restoredResult = LTSA.createAnimationSession(compiled.model, snapshot);
  assert.equal(restoredResult.ok, true, JSON.stringify(restoredResult));
  const restored = restoredResult.value;
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.equal(session.forward().ok, true);
  assert.equal(restored.snapshot().cursor, snapshot.cursor, 'animation cursors must be independent');
  const invalid = LTSA.createAnimationSession(compiled.model, {
    ...snapshot, componentStates: [999, 999],
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.diagnostics[0].code, 'invalid-snapshot');
  const unsupported = LTSA.createAnimationSession(compiled.model, { ...snapshot, version: 2 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.diagnostics[0].code, 'unsupported-schema');
});

test('animation witness loading is validated, unique, and atomic', () => {
  const compiled = LTSA.compile('P = (go -> STOP).');
  const verdict = LTSA.checkSafety(compiled.lts);
  assert.equal(verdict.kind, 'violation');
  const created = LTSA.createAnimationSession(compiled.model);
  const session = created.value;
  const loaded = session.loadWitness(verdict.witness);
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.deepEqual(session.snapshot().history.map(step => step.action), ['go']);
  const before = session.snapshot();
  const rejected = session.loadWitness({
    ...verdict.witness, prefix: [{ ...verdict.witness.prefix[0], to: 999 }],
  });
  assert.equal(rejected.ok, false);
  assert.deepEqual(session.snapshot(), before);

  const components = LTSA.compile('P = (go -> STOP).', undefined, { componentOnly: true });
  const componentSession = LTSA.createAnimationSession(components.model).value;
  const unavailable = componentSession.loadWitness(verdict.witness);
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.diagnostics[0].code, 'graph-unavailable');

  const ambiguous = LTSA.compile('P = (a -> Q | a -> R), Q = (b -> Q), R = (b -> STOP).');
  const deadlock = LTSA.checkSafety(ambiguous.lts);
  const ambiguousSession = LTSA.createAnimationSession(ambiguous.model).value;
  const initial = ambiguousSession.snapshot();
  const rejectedAmbiguity = ambiguousSession.loadWitness(deadlock.witness);
  assert.equal(rejectedAmbiguity.ok, false);
  assert.equal(rejectedAmbiguity.diagnostics[0].code, 'ambiguous-witness');
  assert.deepEqual(ambiguousSession.snapshot(), initial);
});

test('compiled graphs have deterministic versioned identities independent of display names', () => {
  const first = LTSA.compile('P = (go -> P).');
  const second = LTSA.compile('Q = (go -> Q).');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));

  assert.equal(first.lts.schema, 'ltsa.lts');
  assert.equal(first.lts.version, 1);
  assert.equal(first.lts.id, second.lts.id);
  assert.deepEqual(first.lts.provenance, { kind: 'original', target: 'P' });
  assert.deepEqual(second.lts.provenance, { kind: 'original', target: 'Q' });
  assert.notEqual(first.lts.name, second.lts.name);
  assert.equal(new Set(first.lts.transitions.map(edge => edge.id)).size, first.lts.transitions.length);
  for (const edge of first.lts.transitions) assert.ok(Number.isInteger(edge.id));
  assert.equal(JSON.parse(JSON.stringify(first.lts)).id, first.lts.id);
});

test('graph validation accepts JSON round trips and rejects unsupported schemas atomically', () => {
  const compiled = LTSA.compile('P = (go -> END).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const restored = JSON.parse(JSON.stringify(compiled.lts));
  assert.deepEqual(LTSA.validateGraphDocument(restored), { ok: true, value: restored });

  const unsupported = LTSA.validateGraphDocument({ ...restored, version: 2 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.diagnostics.length, 1);
  assert.equal(unsupported.diagnostics[0].code, 'unsupported-schema');
  assert.equal(unsupported.diagnostics[0].span, null);
  assert.equal('value' in unsupported, false);
});

test('graph validation rejects broken references, duplicate identities, and tampered content IDs', () => {
  const compiled = LTSA.compile('P = (go -> END | again -> P).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const graph = JSON.parse(JSON.stringify(compiled.lts));
  const invalidDocuments = [
    { ...graph, initial: 99 },
    { ...graph, transitions: graph.transitions.map((edge, index) => index === 0 ? { ...edge, to: 99 } : edge) },
    { ...graph, states: [...graph.states, graph.states[0]] },
    { ...graph, transitions: graph.transitions.map(edge => ({ ...edge, id: 0 })) },
    { ...graph, id: 'tampered' },
  ];

  for (const document of invalidDocuments) {
    const result = LTSA.validateGraphDocument(document);
    assert.equal(result.ok, false, JSON.stringify(document));
    assert.equal(result.diagnostics[0].code, 'invalid-graph');
    assert.equal(result.diagnostics[0].span, null);
    assert.equal('value' in result, false);
  }
});

test('graph operations reject invalid documents before producing output', () => {
  const compiled = LTSA.compile('P = (go -> END).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const invalid = { ...compiled.lts, id: 'tampered' };

  for (const operation of [LTSA.minimize, LTSA.determinize, LTSA.exportAUT, LTSA.exportDOT]) {
    const result = operation(invalid);
    assert.equal(result.ok, false, operation.name);
    assert.equal(result.diagnostics[0].code, 'invalid-graph', operation.name);
    assert.equal('value' in result, false, operation.name);
  }
});

test('transformation cancellation and limits are structured and atomic', () => {
  const compiled = LTSA.compile('P = (a -> Q | a -> R), Q = (b -> Q), R = (b -> STOP).');
  const before = JSON.stringify(compiled.lts);
  const limitedWork = LTSA.minimize(compiled.lts, { maxSteps: 0 });
  assert.equal(limitedWork.ok, false);
  assert.equal(limitedWork.diagnostics[0].code, 'search-limit');
  assert.equal(limitedWork.diagnostics[0].operation, 'minimize');
  const limitedStates = LTSA.determinize(compiled.lts, { maxStates: 0 });
  assert.equal(limitedStates.ok, false);
  assert.equal(limitedStates.diagnostics[0].code, 'state-limit');
  const deterministic = LTSA.compile('P = (go -> P).');
  assert.equal(LTSA.determinize(deterministic.lts, { maxStates: 0 }).diagnostics[0].code, 'state-limit');
  const cancelled = LTSA.minimize(compiled.lts, { shouldCancel: () => true });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.diagnostics[0].code, 'cancelled');
  assert.equal(LTSA.minimize(compiled.lts, { maxStates: -1 }).diagnostics[0].code, 'invalid-options');
  assert.equal(JSON.stringify(compiled.lts), before);
});

test('DOT export returns structured renderer-neutral graph interchange', () => {
  const compiled = LTSA.compile('P = (start -> finish -> END).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));

  const result = LTSA.exportDOT(compiled.lts);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.value, /^digraph "P" \{/);
  assert.match(result.value, /rankdir=LR/);
  assert.match(result.value, /label="start"/);
  assert.match(result.value, /label="finish"/);
  assert.match(result.value, /shape=doublecircle/);
});

test('AUT export preserves classic header counts and transition tuples', () => {
  const compiled = LTSA.compile('P = (start -> finish -> END).');
  assert.equal(compiled.ok, true, JSON.stringify(compiled));

  const result = LTSA.exportAUT(compiled.lts);
  assert.equal(result.ok, true, JSON.stringify(result));
  const lines = result.value.trim().split('\n');
  assert.equal(lines[0], 'des(0,2,3)');
  assert.deepEqual(new Set(lines.slice(1)), new Set([
    '(0,"start",1)',
    '(1,"finish",2)',
  ]));
});

test('the package entry point exposes compilation, transformations, and witness-producing checks', () => {
  for (const operation of [
    'compile', 'minimize', 'determinize', 'checkSafety', 'checkProgress',
    'inspectInternalActionCycle', 'inspectActionAvoidance', 'checkAssertion',
  ]) {
    assert.equal(typeof LTSA[operation], 'function', `missing public operation ${operation}`);
  }
});
