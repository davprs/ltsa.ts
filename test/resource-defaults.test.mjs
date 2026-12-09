import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '../dist/index.js';

function source(transitions) {
  return `range N = 0..${transitions - 1}\nP = (a[i:N] -> STOP).`;
}

test('standalone defaults accept 500,000 transitions and reject the next edge without conflating work steps', { timeout: 120_000 }, () => {
  const atLimit = compile(source(500_000));
  assert.equal(atLimit.ok, true, atLimit.ok ? undefined : JSON.stringify(atLimit.diagnostics));
  assert.equal(atLimit.composition.kind, 'completed');
  assert.equal(atLimit.lts.transitions.length, 500_000);

  const aboveLimit = compile(source(500_001));
  assert.equal(aboveLimit.ok, false, JSON.stringify(aboveLimit.diagnostics));
  assert.equal(aboveLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveLimit.lts, undefined);

  const workLimited = compile(source(500_000), undefined, { maxSteps: 500_000 });
  assert.equal(workLimited.ok, false, JSON.stringify(workLimited.diagnostics));
  assert.equal(workLimited.diagnostics[0].code, 'search-limit',
    'the former 500,000-step default must not be aliased to the independent transition ceiling');
});
