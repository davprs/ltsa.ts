import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAssertion, checkLivelock, checkProgress, checkSafety, checkStarvation, compile, determinize, minimize } from '../dist/index.js';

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
  assert.equal(result.kind, 'error');
  assert.deepEqual(result.trace.map(edge => edge.action), ['fail']);
  assert.deepEqual(checkSafety(compile('P = (finish -> END).').lts), { kind: 'safe' });
  assert.equal(checkSafety(compile('P = (stall -> STOP).').lts).kind, 'deadlock');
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

test('progress, starvation, and livelock distinguish fairness and silence', () => {
  const result = compile(`
    P = (spin -> P | serve -> END) \\ {spin}.
    progress SERVICE = {serve}
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(checkProgress(result.lts, result.progress), []);
  const starvation = checkStarvation(result.lts, ['serve']);
  assert.deepEqual(starvation.cycle.map(({ from, action, to }) => ({ from, action, to })), [{ from: 0, action: 'tau', to: 0 }]);
  assert.deepEqual(checkLivelock(result.lts), starvation);
});

test('fluent LTL checks report a lasso when a request is never granted', () => {
  const result = compile(`
    P = (request -> BUSY), BUSY = (wait -> BUSY).
    fluent Owed = <request, grant>
    assert CLEARS = [](Owed -> <> !Owed)
    assert REQUESTED = <> request
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const failure = checkAssertion(result.lts, result.assertions.CLEARS);
  assert.equal(failure.kind, 'violation');
  assert.equal(failure.prefix[0].action, 'request');
  assert.equal(failure.prefix.at(-1).to, failure.cycle[0].from);
  assert.ok(failure.cycle.length && failure.cycle.every(edge => edge.action === 'wait'));
  assert.equal(failure.cycle.at(-1).to, failure.cycle[0].from);
  assert.deepEqual(checkAssertion(result.lts, result.assertions.REQUESTED), { kind: 'satisfied' });
});

test('FLTL fair choice excludes an infinite run that forever ignores an enabled edge', () => {
  const result = compile(`
    P = (retry -> P | grant -> DONE), DONE = (idle -> DONE).
    assert GRANTED = <> grant
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(checkAssertion(result.lts, result.assertions.GRANTED), { kind: 'satisfied' });
  const unfair = checkAssertion(result.lts, result.assertions.GRANTED, { fairChoice: false });
  assert.equal(unfair.kind, 'violation');
  assert.ok(unfair.cycle.length && unfair.cycle.every(edge => edge.action === 'retry'));
});

test('a parallel process cannot terminate on behalf of an independently deadlocked peer', () => {
  const result = compile(`
    P = (finish -> END).
    Q = (work -> STOP).
    ||SYSTEM = (P || Q).
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  const failure = checkSafety(result.lts);
  assert.equal(failure.kind, 'deadlock');
  assert.equal(failure.trace.length, 2);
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
    assert.equal(result.kind, 'deadlock');
    assert.deepEqual(result.trace.map(edge => edge.action), ['a', 'x']);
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
