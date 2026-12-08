import assert from 'node:assert/strict';
import test from 'node:test';
import * as LTSA from 'ltsa.ts';

test('the package entry point supports direct engine use without the workbench', () => {
  const result = LTSA.compile(`
    SWITCH = (on -> off -> SWITCH).
    ||SWITCHES = forall [i:1..2] switch[i]:SWITCH.
  `, 'SWITCHES');

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.lts.name, 'SWITCHES');
  assert.equal(LTSA.checkSafety(result.lts).kind, 'safe');

  const stateCount = result.lts.states.length;
  const reduced = LTSA.minimize(result.lts);
  assert.ok(reduced.states.length <= stateCount);
  assert.equal(result.lts.states.length, stateCount, 'transformations must not mutate the input graph');
});

test('the package entry point exposes compilation, transformations, and witness-producing checks', () => {
  for (const operation of [
    'compile', 'minimize', 'determinize', 'checkSafety', 'checkProgress',
    'checkLivelock', 'checkStarvation', 'checkAssertion',
  ]) {
    assert.equal(typeof LTSA[operation], 'function', `missing public operation ${operation}`);
  }
});
