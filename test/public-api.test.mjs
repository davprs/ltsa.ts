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
  const minimized = LTSA.minimize(result.lts);
  assert.equal(minimized.ok, true, JSON.stringify(minimized));
  assert.ok(minimized.value.states.length <= stateCount);
  assert.equal(minimized.value.provenance.kind, 'minimized');
  assert.equal(minimized.value.provenance.source, result.lts.id);
  assert.equal(result.lts.states.length, stateCount, 'transformations must not mutate the input graph');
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
    'checkLivelock', 'checkStarvation', 'checkAssertion',
  ]) {
    assert.equal(typeof LTSA[operation], 'function', `missing public operation ${operation}`);
  }
});
