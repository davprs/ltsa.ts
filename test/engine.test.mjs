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
  const reduced = minimize(lts);
  assert.equal(reduced.states.length, 2);
  const initial = reduced.transitions.filter(edge => edge.from === reduced.initial);
  assert.deepEqual(initial.map(edge => edge.action), ['left', 'right']);
  assert.equal(initial[0].to, initial[1].to);
  assert.equal(lts.states.length, 3);
});

test('minimization cannot confuse a user action with successful termination', () => {
  const action = '\0END';
  const reduced = minimize({
    name: 'COLLISION', initial: 0, alphabet: ['left', 'right', action],
    states: [{ id: 0, kind: 'normal' }, { id: 1, kind: 'normal' }, { id: 2, kind: 'normal' }, { id: 3, kind: 'end' }],
    transitions: [
      { from: 0, action: 'left', to: 1 }, { from: 0, action: 'right', to: 2 },
      { from: 1, action: 'tau', to: 3 }, { from: 2, action: 'tau', to: 3 }, { from: 2, action, to: 3 },
    ],
  });
  const initial = reduced.transitions.filter(edge => edge.from === reduced.initial);
  assert.equal(initial.length, 2);
  assert.notEqual(initial[0].to, initial[1].to);
  assert.ok(reduced.transitions.some(edge => edge.action === action));
});

test('determinization merges nondeterministic successors into subset states', () => {
  const { lts } = compile('P = (start -> LEFT | start -> RIGHT), LEFT = (left -> P), RIGHT = (right -> P).');
  const deterministic = determinize(lts);
  assert.equal(deterministic.states.length, 2);
  assert.equal(deterministic.transitions.length, 3);
  assert.deepEqual(new Set(deterministic.transitions.map(edge => edge.action)), new Set(['start', 'left', 'right']));
  const successors = deterministic.transitions.filter(edge => edge.from === deterministic.initial);
  assert.equal(successors.length, 1);
  assert.equal(successors[0].action, 'start');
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
  assert.deepEqual(result.lts.transitions, [
    { from: 0, action: 'up.0', to: 1 },
    { from: 1, action: 'up.1', to: 2 },
    { from: 1, action: 'down.1', to: 0 },
    { from: 2, action: 'down.2', to: 1 },
  ]);
});

test('progress, starvation, and livelock distinguish fairness and silence', () => {
  const result = compile(`
    P = (spin -> P | serve -> END) \\ {spin}.
    progress SERVICE = {serve}
  `);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(checkProgress(result.lts, result.progress), []);
  const starvation = checkStarvation(result.lts, ['serve']);
  assert.deepEqual(starvation.cycle, [{ from: 0, action: 'tau', to: 0 }]);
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

test('malformed input produces a source diagnostic instead of a graph', () => {
  const source = 'P = (go -> ).';
  const result = compile(source);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].offset, source.indexOf(')'));
});

test('successful compilation exposes non-fatal diagnostics in the same result field', () => {
  const result = compile('P = (go -> MISSING).');
  assert.equal(result.ok, true);
  assert.match(result.diagnostics[0].message, /Undefined state 'MISSING'/);
  assert.equal(result.lts.states.at(-1).kind, 'error');
});
