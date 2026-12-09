import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAssertion, checkProgress, checkSafety, compile, determinize, inspectActionAvoidance, inspectInternalActionCycle, minimize } from '../dist/index.js';

test('automatic target policy preserves the API default and supports the workbench last-composition preference', () => {
  const source = `
    P = (go -> P).
    ||FIRST = (P).
    ||LAST = (P || P).
  `;
  const apiDefault = compile(source);
  assert.equal(apiDefault.ok, true, JSON.stringify(apiDefault));
  assert.equal(apiDefault.model.target, 'FIRST');

  const workbenchDefault = compile(source, undefined, { automaticTarget: 'last' });
  assert.equal(workbenchDefault.ok, true, JSON.stringify(workbenchDefault));
  assert.equal(workbenchDefault.model.target, 'LAST');
  assert.equal(compile(source, 'FIRST', { automaticTarget: 'last' }).model.target, 'FIRST', 'an explicit target always wins');
  assert.equal(compile('P = (go -> P).\nQ = (go -> Q).', undefined, { automaticTarget: 'last' }).model.target, 'P',
    'the process-only fallback remains the first process');
  assert.equal(compile(source, undefined, { automaticTarget: 'newest' }).diagnostics[0].code, 'invalid-options');
});

test('action prefix and recursion produce a cycle; STOP and END are distinct', () => {
  const result = compile('P = (tick -> P | stop -> STOP | finish -> END).');
  assert.equal(result.ok, true, JSON.stringify(result));
  const { lts } = result;
  assert.equal(lts.states.length, 3);
  const outgoing = lts.transitions.filter(({ from }) => from === lts.initial);
  const targets = Object.fromEntries(outgoing.map(({ action, to }) => [action, to]));
  assert.equal(targets.tick, lts.initial);
  assert.equal(lts.states[targets.stop].kind, 'normal');
  assert.equal(lts.states[targets.finish].kind, 'end');
});

test('safety finds the shortest reachable error but lets an END terminate successfully', () => {
  const { lts } = compile('P = (succeed -> END | fail -> ERROR | work -> extra -> STOP).');
  const result = checkSafety(lts);
  assert.equal(result.kind, 'violation');
  assert.equal(result.failure, 'error');
  assert.deepEqual(result.witness.prefix.map(edge => edge.action), ['fail']);
  assert.equal(checkSafety(compile('P = (finish -> END).').lts).kind, 'satisfied');
  const deadlock = checkSafety(compile('P = (stall -> STOP).').lts);
  assert.equal(deadlock.kind, 'violation');
  assert.equal(deadlock.failure, 'deadlock');
});

test('observation minimization merges equivalent states and retains the original graph', () => {
  const { lts } = compile('P = (left -> L | right -> R), L = (tick -> P), R = (tick -> P).');
  assert.equal(lts.states.length, 3);
  const minimized = minimize(lts);
  assert.equal(minimized.ok, true, JSON.stringify(minimized));
  const reduced = minimized.value;
  assert.equal(reduced.states.length, 2);
  const initial = reduced.transitions.filter(edge => edge.from === reduced.initial);
  assert.deepEqual(initial.map(edge => edge.action), ['left', 'right']);
  assert.equal(initial[0].to, initial[1].to);
  assert.equal(lts.states.length, 3);
});

test('minimization preserves internal nondeterministic branching without a lossy tau prepass', () => {
  const source = `
    P = (a -> A | b -> P),
    A = (a -> B),
    B = (back -> P | again -> A) \\ {back, again}.
  `;
  const original = compile(source);
  const flaggedProcess = compile(`minimal ${source}`);
  const flaggedComposition = compile(`${source}\nminimal ||SYSTEM = (P).`);
  assert.equal(original.ok, true, JSON.stringify(original));
  assert.equal(flaggedProcess.ok, true, JSON.stringify(flaggedProcess));
  assert.equal(flaggedComposition.ok, true, JSON.stringify(flaggedComposition));
  const minimized = minimize(original.lts);
  assert.equal(minimized.ok, true, JSON.stringify(minimized));

  for (const graph of [minimized.value, flaggedProcess.lts, flaggedComposition.lts]) {
    assert.equal(graph.states.length, 3);
    assert.ok(graph.states.every(state => state.kind === 'normal'));
    assert.deepEqual(new Set(graph.transitions.map(({ from, action, to }) => `${from}:${action}:${to}`)), new Set([
      '0:a:1',
      '0:b:0',
      '1:a:2',
      '2:tau:0',
      '2:tau:1',
    ]));
  }
});

test('minimization preserves successful termination as an exact state-kind observation', () => {
  const source = 'P = (hide -> END) \\ {hide}.';
  const original = compile(source);
  const flagged = compile(`minimal ${source}`);
  assert.equal(original.ok, true, JSON.stringify(original));
  assert.equal(flagged.ok, true, JSON.stringify(flagged));
  const minimized = minimize(original.lts);
  assert.equal(minimized.ok, true, JSON.stringify(minimized));

  for (const graph of [minimized.value, flagged.lts]) {
    assert.equal(graph.states.length, 2);
    assert.equal(graph.states[graph.initial].kind, 'normal');
    assert.deepEqual(graph.transitions.map(({ from, action, to }) => ({ from, action, to })), [
      { from: graph.initial, action: 'tau', to: graph.states.find(state => state.kind === 'end').id },
    ]);
  }
});

test('a bounded indexed process enables only the guarded actions at each state', () => {
  const result = compile(`
    const LIMIT = 2
    range Level = 0..LIMIT
    CONTROL = LEVEL[0],
    LEVEL[i:Level] = (when i < LIMIT up[i] -> LEVEL[i+1]
                    | when i > 0 down[i] -> LEVEL[i-1]).
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.lts.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'up.0', to: 1 },
    { from: 1, action: 'up.1', to: 2 },
    { from: 1, action: 'down.1', to: 0 },
    { from: 2, action: 'down.2', to: 1 },
  ]);
});

test('named ranges retain their declaration scope when parameters shadow global constants', () => {
  const result = compile(`
    const N = 1
    range R = 0..N
    P(N = 3) = (a[i:R] -> STOP).
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.lts.alphabet, ['a.0', 'a.1']);
  assert.deepEqual(result.lts.transitions.map(edge => edge.action), ['a.0', 'a.1']);
});

test('default Progress uses one aggregate whole-alphabet obligation', () => {
  const result = compile('P = (spin -> P) + {ghost}.');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.lts.alphabet, ['ghost', 'spin']);
  const satisfied = checkProgress(result.model);
  assert.equal(satisfied.kind, 'satisfied');
  assert.equal(satisfied.obligations.length, 1);
  assert.equal(satisfied.obligations[0].property, 'DEFAULT');

  const ending = compile('P = (spin -> P | serve -> END).');
  assert.equal(ending.ok, true, JSON.stringify(ending));
  const progress = checkProgress(ending.model);
  assert.equal(progress.kind, 'violation');
  assert.equal(progress.obligations.length, 1, JSON.stringify(progress));
  const violation = progress.obligations[0].witnesses[0];
  assert.equal(violation.property, 'DEFAULT');
  assert.deepEqual(violation.prefix.map(edge => edge.action), ['serve']);
  assert.deepEqual(violation.cycle, []);
  assert.deepEqual(violation.terminal.actions, []);
  assert.equal(violation.terminal.state.kind, 'end');
});

test('Progress reports successful END as an empty terminal-set violation without calling it deadlock', () => {
  const result = compile(`
    P = (spin -> P | serve -> END).
    progress SERVE = {serve}
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const progress = checkProgress(result.model);
  assert.equal(progress.kind, 'violation');
  assert.equal(progress.obligations[0].witnesses.length, 1, JSON.stringify(progress));
  const violation = progress.obligations[0].witnesses[0];
  const terminal = result.lts.states.find(state => state.kind === 'end');
  assert.equal(violation.property, 'SERVE');
  assert.deepEqual(violation.prefix.map(edge => edge.action), ['serve']);
  assert.deepEqual(violation.cycle, []);
  assert.deepEqual(violation.terminal.states, [terminal.id]);
  assert.deepEqual(violation.terminal.actions, []);
  assert.deepEqual(violation.terminal.state, { id: terminal.id, kind: 'end' });
  assert.equal(checkSafety(result.lts).kind, 'satisfied');
});

test('Progress certificates cover every transition in a nonempty terminal SCC', () => {
  const result = compile(`
    P = (a -> Q | b -> P),
    Q = (c -> P | d -> Q).
    progress NEVER = {never}
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const progress = checkProgress(result.model);
  assert.equal(progress.kind, 'violation');
  assert.equal(progress.obligations[0].witnesses.length, 1, JSON.stringify(progress));
  const witness = progress.obligations[0].witnesses[0];
  assert.deepEqual(witness.prefix, []);
  assert.deepEqual(witness.terminal.states, [0, 1]);
  assert.deepEqual(witness.terminal.actions, ['a', 'b', 'c', 'd']);
  assert.equal(witness.terminal.state, undefined);
  assert.equal(witness.cycle.at(-1).to, witness.cycle[0].from);

  const covered = new Set(witness.cycle.map(({ from, action, to }) => `${from}:${action}:${to}`));
  for (const edge of result.lts.transitions) {
    assert.ok(covered.has(`${edge.from}:${edge.action}:${edge.to}`), `missing ${edge.action} from Fair Choice walk`);
  }
});

test('Progress preserves initial STOP and END terminal kinds with empty prefixes and cycles', () => {
  for (const [body, kind] of [['STOP', 'normal'], ['END', 'end']]) {
    const result = compile(`P = ${body}.\nprogress SERVE = {serve}`);
    assert.equal(result.ok, true, JSON.stringify(result));
    const progress = checkProgress(result.model);
    const violations = progress.obligations[0].witnesses;
    assert.equal(violations.length, 1, `${body}: ${JSON.stringify(progress)}`);
    assert.deepEqual(violations[0].prefix, []);
    assert.deepEqual(violations[0].cycle, []);
    assert.deepEqual(violations[0].terminal.states, [result.lts.initial]);
    assert.deepEqual(violations[0].terminal.actions, []);
    assert.deepEqual(violations[0].terminal.state, { id: result.lts.initial, kind });
  }
});

test('derived cycle inspections distinguish action avoidance and internal silence', () => {
  const result = compile('P = (spin -> P | serve -> END) \\ {spin}.');
  assert.equal(result.ok, true, JSON.stringify(result));
  const avoidance = inspectActionAvoidance(result.lts, ['serve']);
  assert.equal(avoidance.kind, 'violation');
  assert.deepEqual(avoidance.witness.cycle.map(({ from, action, to }) => ({ from, action, to })), [{ from: 0, action: 'tau', to: 0 }]);
  assert.deepEqual(avoidance.witness.assumptions, { fairChoice: null });
  const internal = inspectInternalActionCycle(result.lts);
  assert.equal(internal.kind, 'violation');
  assert.deepEqual(internal.witness.cycle, avoidance.witness.cycle);
  assert.deepEqual(internal.witness.visibleExits.map(edge => edge.action), ['serve']);
});

test('fluent LTL checks report a lasso when a request is never granted', () => {
  const result = compile(`
    P = (request -> BUSY), BUSY = (wait -> BUSY).
    fluent Owed = <request, grant>
    assert CLEARS = [](Owed -> <> !Owed)
    assert REQUESTED = <> request
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const failure = checkAssertion(result.model, 'CLEARS');
  assert.equal(failure.kind, 'violation');
  assert.equal(failure.witness.prefix[0].action, 'request');
  assert.equal(failure.witness.prefix.at(-1).to, failure.witness.cycle[0].from);
  assert.ok(failure.witness.cycle.length && failure.witness.cycle.every(edge => edge.action === 'wait'));
  assert.equal(failure.witness.cycle.at(-1).to, failure.witness.cycle[0].from);
  assert.equal(checkAssertion(result.model, 'REQUESTED').kind, 'satisfied');
});

test('FLTL fair choice excludes an infinite run that forever ignores an enabled edge', () => {
  const result = compile(`
    P = (retry -> P | grant -> DONE), DONE = (idle -> DONE).
    assert GRANTED = <> grant
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(checkAssertion(result.model, 'GRANTED').kind, 'satisfied');
  const unfair = checkAssertion(result.model, 'GRANTED', { fairChoice: false });
  assert.equal(unfair.kind, 'violation');
  assert.ok(unfair.witness.cycle.length && unfair.witness.cycle.every(edge => edge.action === 'retry'));
  assert.deepEqual(unfair.witness.assumptions, { fairChoice: false });
});

test('a parallel process cannot terminate on behalf of an independently deadlocked peer', () => {
  const result = compile(`
    P = (finish -> END).
    Q = (work -> STOP).
    ||SYSTEM = (P || Q).
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const failure = checkSafety(result.lts);
  assert.equal(failure.kind, 'violation');
  assert.equal(failure.failure, 'deadlock');
  assert.equal(failure.witness.prefix.length, 2);
});

test('determinization preserves a deadlock when an END branch masks a STOP branch', () => {
  const source = `
    P = (a -> A | a -> B),
    A = (x -> END),
    B = (x -> STOP).
  `;
  const original = compile(source);
  assert.equal(original.ok, true, JSON.stringify(original));
  const determinized = determinize(original.lts);
  assert.equal(determinized.ok, true, JSON.stringify(determinized));
  const flaggedResult = compile(`deterministic ${source}`);
  assert.equal(flaggedResult.ok, true, JSON.stringify(flaggedResult));

  for (const graph of [determinized.value, flaggedResult.lts]) {
    const result = checkSafety(graph);
    assert.equal(result.kind, 'violation');
    assert.equal(result.failure, 'deadlock');
    assert.deepEqual(result.witness.prefix.map(edge => edge.action), ['a', 'x']);
  }
});

test('duplicate index variables are diagnosed instead of shadowing outer bindings', () => {
  const sources = [
    'P = (go -> P). ||S = forall [i:1..1][i:2..2] p[i]:P.',
    'P = (a[i:1..1][i:2..2] -> STOP).',
  ];
  for (const source of sources) {
    const result = compile(source);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.diagnostics[0].message, /duplicate variable 'i'/i);
    const first = source.indexOf('i');
    assert.equal(result.diagnostics[0].span.offset, source.indexOf('i', first + 1));
  }
});

test('menu declarations expose their control alphabet without changing process semantics', () => {
  const source = 'P = (go -> P).\nmenu RUN = {go, stop}';
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.lts.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'go', to: 0 },
  ]);
  assert.deepEqual(result.model.menus, [{
    kind: 'menu', name: 'RUN', alphabet: ['go', 'stop'], actions: null, controls: null, enabled: true,
    span: { offset: source.indexOf('menu'), length: 'menu RUN = {go, stop}'.length },
    nameSpan: { offset: source.indexOf('RUN'), length: 'RUN'.length },
  }]);

  const malformed = compile('menu RUN {go}');
  assert.equal(malformed.ok, false);
  assert.deepEqual(Object.keys(malformed).sort(), ['diagnostics', 'ok']);
  assert.equal(malformed.diagnostics[0].code, 'invalid-source');
  assert.equal(malformed.diagnostics[0].construct, undefined);
});

test('animation, constraint, and AUT declarations integrate with composition instead of being discarded', () => {
  const source = `
    P = (go -> P).
    import I = "I.aut"
    constraint C = []!stop + {go,tick,stop}
    animation A = "scene.xml" target SYS actions {press/go} controls {halt/tick}
    ||SYS = (P || I || C).
  `;
  const result = compile(source, 'SYS', { autResolver: () => 'des(0,1,1)\n(0,"tick",0)\n' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(new Set(result.lts.transitions.map(({ from, action, to }) => `${from}:${action}:${to}`)), new Set([
    '0:go:0', '0:tick:0',
  ]));
  assert.deepEqual(result.model.targets, ['P', 'I', 'C', 'SYS']);
  assert.equal(result.model.menus.length, 1);
  assert.equal(result.model.menus[0].kind, 'animation');
  assert.equal(result.model.menus[0].enabled, true);
  assert.deepEqual(result.model.menus[0].actions, [{ from: 'press', to: 'go' }]);
  assert.deepEqual(result.model.menus[0].controls, [{ from: 'halt', to: 'tick' }]);
});

test('malformed supported declarations remain invalid source even after a valid declaration prefix', () => {
  const sources = [
    'menu M = {}',
    'menu M = {go}.',
    'animation A = scene.xml',
    'animation A = "scene.xml" compose {}',
    'animation A = "scene.xml" actions {}',
    'animation A = "scene.xml" controls {c/d} actions {a/b}',
    'constraint C() = []a',
    'constraint C = []a + a',
    'constraint C = []a + {}',
    'constraint C = forall []a',
    'constraint C = a && b',
    'import p = "P.aut"',
    "import P = 'P.aut",
    'import P = "P.aut".',
    'import P = "P.aut"\nP = (go -> ).',
  ];
  for (const source of sources) {
    const result = compile(source);
    assert.equal(result.ok, false, source);
    assert.equal(result.diagnostics[0].code, 'invalid-source', `${source}: ${JSON.stringify(result)}`);
    assert.equal(result.diagnostics[0].construct, undefined, source);
  }
});

test('source, composition, and transformation transition limits are inclusive and structured', () => {
  const source = 'P = (a -> Q | b -> R), Q = STOP, R = STOP.';
  const atSourceLimit = compile(source, undefined, { maxTransitions: 2 });
  assert.equal(atSourceLimit.ok, true, JSON.stringify(atSourceLimit));
  assert.equal(atSourceLimit.lts.transitions.length, 2);
  const aboveSourceLimit = compile(source, undefined, { maxTransitions: 1 });
  assert.equal(aboveSourceLimit.ok, false, JSON.stringify(aboveSourceLimit));
  assert.deepEqual(Object.keys(aboveSourceLimit).sort(), ['diagnostics', 'ok']);
  assert.equal(aboveSourceLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveSourceLimit.diagnostics[0].operation, 'compile');

  const compositionSource = 'A = (a -> A | x -> A). B = (b -> B | y -> B). ||SYS = (A || B).';
  const atCompositionLimit = compile(compositionSource, 'SYS', { maxTransitions: 4 });
  assert.equal(atCompositionLimit.ok, true, JSON.stringify(atCompositionLimit));
  assert.equal(atCompositionLimit.composition.kind, 'completed');
  assert.equal(atCompositionLimit.lts.transitions.length, 4);
  const aboveCompositionLimit = compile(compositionSource, 'SYS', { maxTransitions: 3 });
  assert.equal(aboveCompositionLimit.ok, true, JSON.stringify(aboveCompositionLimit));
  assert.equal(aboveCompositionLimit.lts, undefined);
  assert.equal(aboveCompositionLimit.composition.kind, 'inconclusive');
  assert.equal(aboveCompositionLimit.composition.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveCompositionLimit.model.components.every(graph => graph.transitions.length <= 3), true);

  const transformSource = 'P = (a -> Q | b -> R), Q = (q -> Q), R = (r -> R).';
  const original = compile(transformSource);
  assert.equal(original.ok, true, JSON.stringify(original));
  assert.equal(original.lts.transitions.length, 4);
  for (const transform of [minimize, determinize]) {
    const atLimit = transform(original.lts, { maxTransitions: 4 });
    assert.equal(atLimit.ok, true, JSON.stringify(atLimit));
    assert.equal(atLimit.value.transitions.length, 4);
    const aboveLimit = transform(original.lts, { maxTransitions: 3 });
    assert.equal(aboveLimit.ok, false, JSON.stringify(aboveLimit));
    assert.deepEqual(Object.keys(aboveLimit).sort(), ['diagnostics', 'ok']);
    assert.equal(aboveLimit.diagnostics[0].code, 'transition-limit');
    assert.equal(aboveLimit.diagnostics[0].graph, original.lts.id);
  }

  for (const invalid of [{ maxTransitions: -1 }, { maxTransitions: 1.5 }, { maxTransitions: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(compile(source, undefined, invalid).diagnostics[0].code, 'invalid-options');
    assert.equal(minimize(original.lts, invalid).diagnostics[0].code, 'invalid-options');
    assert.equal(determinize(original.lts, invalid).diagnostics[0].code, 'invalid-options');
  }
});

test('constraint generation and assertion tableau transition limits are inclusive', () => {
  const constraint = 'constraint C = []!stop + {go,stop}\n||SYS = C.';
  const atConstraintLimit = compile(constraint, 'SYS', { maxTransitions: 3 });
  assert.equal(atConstraintLimit.ok, true, JSON.stringify(atConstraintLimit));
  assert.equal(atConstraintLimit.composition.kind, 'completed');
  const aboveConstraintLimit = compile(constraint, 'SYS', { maxTransitions: 2 });
  assert.equal(aboveConstraintLimit.ok, false, JSON.stringify(aboveConstraintLimit));
  assert.equal(aboveConstraintLimit.diagnostics[0].code, 'transition-limit');
  assert.match(aboveConstraintLimit.diagnostics[0].message, /tableau/);

  const asserted = compile('P = (a -> Q), Q = (a -> P).\nassert A = []!stop');
  assert.equal(asserted.ok, true, JSON.stringify(asserted));
  const atAssertionLimit = checkAssertion(asserted.model, 'A', { fairChoice: false, maxTransitions: 3 });
  assert.equal(atAssertionLimit.kind, 'satisfied', JSON.stringify(atAssertionLimit));
  assert.equal(atAssertionLimit.statistics.searchSteps, 3);
  const aboveAssertionLimit = checkAssertion(asserted.model, 'A', { fairChoice: false, maxTransitions: 2 });
  assert.equal(aboveAssertionLimit.kind, 'inconclusive', JSON.stringify(aboveAssertionLimit));
  assert.equal(aboveAssertionLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveAssertionLimit.statistics.searchSteps, 2);
  assert.equal(checkAssertion(asserted.model, 'A', { maxTransitions: -1 }).diagnostics[0].code, 'invalid-options');
});

test('malformed input produces a structured source diagnostic instead of a graph', () => {
  const source = 'P = (go -> ).';
  const result = compile(source);
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics, [{
    code: 'invalid-source',
    severity: 'error',
    message: result.diagnostics[0].message,
    span: { offset: source.indexOf(')'), length: 1 },
  }]);
  assert.match(result.diagnostics[0].message, /expected|unexpected|process|action|token/i);
});
