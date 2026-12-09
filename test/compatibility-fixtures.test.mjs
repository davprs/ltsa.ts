import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { baseline, deliberateDifferences, expectedReferenceLimits, guidedEntries } from './reference/compatibility.mjs';

const expectedNames = [
  'never-and-wildcard',
  'next-and-wildcard',
  'standalone-next',
  'initial-action',
  'weak-until',
  'tautology',
  'parameter-default',
  'parameter-override',
  'quantifier',
  'rigid-true',
  'rigid-false',
  'fluent',
  'fluent-initially',
  'unconstrained-peer-action',
  'prefix-disables-wildcard',
  'relabel-collision',
  'menu-and-animation-do-not-change-graph',
  'aut-state-zero-and-tau',
  'reject-response-as-non-safety',
  'reject-eventually-as-non-safety',
  'reject-uppercase-true',
];

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

test('guided fixtures join the non-shrinking census with unique source and target identities', () => {
  const entries = guidedEntries('/virtual-guided-fixtures');
  assert.deepEqual(entries.map(entry => entry.name), expectedNames.map(name => `guided/${name}.fsp`));
  assert.equal(baseline.classicFiles, 98);
  assert.equal(baseline.classicTargets, 178);
  assert.equal(baseline.mtsaTargets, 7);
  assert.equal(baseline.deepOperations, 12);
  assert.equal(baseline.guidedFiles, 21);
  assert.equal(baseline.guidedTargets, 21);
  assert.equal(baseline.comparisons, 197 + 21);
  assert.equal(new Set(entries.map(entry => entry.targetSha256)).size, entries.length);

  for (const entry of entries) {
    assert.equal(entry.corpus, 'guided');
    assert.equal(entry.target, 'SYS');
    assert.equal(entry.operation, 'graph');
    assert.equal(entry.path, join('/virtual-guided-fixtures', entry.fixture.name, 'model.fsp'));
    assert.equal(entry.sourceSha256, sha256(entry.source));
    assert.equal(entry.targetSha256, sha256(JSON.stringify([
      'ltsa-target-v1', 'guided', entry.name, 'SYS', 'graph', entry.sourceSha256,
    ])));
  }
});

test('guided rejection and AUT auxiliary-source declarations remain explicit', () => {
  const entries = guidedEntries('/virtual-guided-fixtures');
  assert.deepEqual(entries.filter(entry => entry.fixture.expectedReferenceError).map(entry => entry.fixture.name), [
    'reject-response-as-non-safety',
    'reject-eventually-as-non-safety',
    'reject-uppercase-true',
  ]);
  const aut = entries.find(entry => entry.fixture.name === 'aut-state-zero-and-tau');
  assert.deepEqual(Object.keys(aut.fixture.files), ['simple.aut']);
  assert.match(aut.fixture.files['simple.aut'], /^des\(2,3,3\)/);
});

test('extended limits and the Eqivalent deliberate difference remain separate from semantic passes', () => {
  assert.deepEqual(expectedReferenceLimits.map(({ name, target, operation, scope }) => ({ name, target, operation, scope })), [
    { name: 'chapter11_lts/AbstractPrimes.lts', target: 'APRIMES', operation: 'graph', scope: 'extended' },
    { name: 'chapter13_lts/readwritepriorimpl.lts', target: 'RWPRIORMON', operation: 'graph', scope: 'extended' },
    { name: 'chapter9_lts/GolfClubBounded.lts', target: 'GOLFCLUB', operation: 'graph', scope: 'extended' },
    { name: 'chapter9_lts/GolfClubBounded.lts', target: 'ProgressCheck', operation: 'graph', scope: 'extended' },
  ]);
  assert.ok(expectedReferenceLimits.every(declaration => /^[0-9a-f]{64}$/.test(declaration.sourceSha256)
    && /^[0-9a-f]{64}$/.test(declaration.targetSha256)));
  assert.equal(deliberateDifferences.length, 1);
  assert.deepEqual(deliberateDifferences[0], {
    name: 'chapter13_lts/bufferimpl.lts', target: 'Eqivalent', operation: 'graph',
    sourceSha256: '0188bc0417d93a593f97a8c380021cbdcaedb8684e7487338012303e8c38dc6e',
    targetSha256: '53f6eab3e59d86485ac9e1a521e35d6ad9cfcfba049ab46ac7d547373f4d04c0',
    javaStates: 22, javaTransitions: 130, typeScriptStates: 65, typeScriptTransitions: 144,
    reason: 'classic Minimise loses weak-branching behavior; TypeScript preserves observation equivalence',
  });
});

test('the legacy deferred entry point cannot execute a duplicate Java or TypeScript census', () => {
  const legacy = readFileSync(new URL('./reference/deferred-compatibility.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(legacy, /spawnSync|execFile|lts\.Reference|compile\s*\(/);
  assert.match(legacy, /not executing a duplicate deferred census/);
});
