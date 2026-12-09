import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, parseAUT } from '../dist/index.js';

const aut = `des(0,3,3)
(0,"a",1)
(1,"b",0)
(1,"tau",2)
`;

test('parseAUT returns a canonical public graph and preserves the V3.0 initial-state quirk', () => {
  const parsed = parseAUT(aut, 'I');
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.value.schema, 'ltsa.lts');
  assert.equal(parsed.value.version, 1);
  assert.equal(parsed.value.name, 'I');
  assert.deepEqual(parsed.value.provenance, { kind: 'original', target: 'I' });
  assert.equal(parsed.value.initial, 0);
  assert.deepEqual(parsed.value.alphabet, ['a', 'b']);
  assert.deepEqual(parsed.value.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'a', to: 1 },
    { from: 1, action: 'b', to: 0 },
    { from: 1, action: 'tau', to: 2 },
  ]);

  const nonzeroHeader = parseAUT('des(2,0,3)', 'HEADER');
  assert.equal(nonzeroHeader.ok, true, JSON.stringify(nonzeroHeader));
  assert.equal(nonzeroHeader.value.initial, 0, 'AutCompactState reads the field but starts at zero');
  assert.equal(nonzeroHeader.value.states.length, 3);
});

test('AUT imports compile through an explicit resolver with classic graph behavior', () => {
  const calls = [];
  const result = compile('import I = "simple.aut"\n||SYS = I.', 'SYS', {
    autResolver(filename, context) {
      calls.push({ filename, context });
      return new TextEncoder().encode(aut);
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(calls, [{
    filename: 'simple.aut',
    context: {
      process: 'I', filename: 'simple.aut',
      span: { offset: 'import I = '.length, length: '"simple.aut"'.length },
    },
  }]);
  assert.equal(result.lts.initial, 0, 'V3.0 AutCompactState starts at state zero');
  assert.deepEqual(result.lts.alphabet, ['a', 'b']);
  assert.deepEqual(result.lts.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'a', to: 1 },
    { from: 1, action: 'b', to: 0 },
    { from: 1, action: 'tau', to: 2 },
  ]);
  assert.ok(result.lts.states.every(state => state.kind === 'normal'));
});

test('missing resolvers and unused imports fail atomically instead of using ambient I/O', () => {
  for (const source of [
    'import I = "simple.aut"',
    'P = (go -> P).\nimport UNUSED = "simple.aut"',
  ]) {
    const result = compile(source, source.startsWith('P') ? 'P' : undefined);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, 'invalid-source');
    assert.match(result.diagnostics[0].message, /explicit resolver/);
    assert.equal(result.diagnostics[0].span.offset, source.indexOf('"simple.aut"'));
  }
});

test('resolution is source-order deterministic, cached by filename, and state bounded', () => {
  const files = new Map([['same.aut', aut]]);
  const calls = [];
  const options = {
    autResolver(filename, context) {
      calls.push([filename, context.process]);
      return files.get(filename);
    },
  };
  const source = 'import A = "same.aut"\nimport B = "same.aut"\n||SYS = (A || B).';
  const first = compile(source, 'SYS', options);
  const second = compile(source, 'SYS', options);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(calls, [['same.aut', 'A'], ['same.aut', 'A']]);
  assert.deepEqual(first.lts, second.lts);
  assert.notEqual(first.model.components[0], first.model.components[1]);

  const limited = compile('import I = "same.aut"', undefined, { ...options, maxImportStates: 2 });
  assert.equal(limited.ok, false, JSON.stringify(limited));
  assert.deepEqual(Object.keys(limited).sort(), ['diagnostics', 'ok']);
  assert.equal(limited.diagnostics[0].code, 'state-limit');
  assert.match(limited.diagnostics[0].message, /AUT import/);

  const componentLimited = compile('import I = "same.aut"', undefined, {
    ...options, maxImportStates: 3, maxComponentStates: 2,
  });
  assert.equal(componentLimited.ok, false, JSON.stringify(componentLimited));
  assert.deepEqual(Object.keys(componentLimited).sort(), ['diagnostics', 'ok']);
  assert.equal(componentLimited.diagnostics[0].code, 'state-limit');
  assert.match(componentLimited.diagnostics[0].message, /component|process|import/i);
});

test('AUT syntax, resolver, UTF-8, and unused-import failures are atomic and source located', () => {
  const invalid = [
    ['', /empty/i],
    ['des(0,0,0)', /positive state count|invalid/i],
    ['des(3,0,3)', /initial state/i],
    ['des(0,1,1)', /transition count/i],
    ['des(0,1,1)\nnot-an-edge', /expected/i],
    ['des(0,1,1)\n(0,"a",1)', /outside/i],
    ['des(0,1,1)\n(0,"",0)', /nonempty/i],
    ['des(0,2,1)\n(0,"a",0)', /transition count/i],
  ];
  for (const [contents, message] of invalid) {
    const direct = parseAUT(contents);
    assert.equal(direct.ok, false, JSON.stringify(direct));
    assert.deepEqual(Object.keys(direct).sort(), ['diagnostics', 'ok']);
    assert.equal(direct.diagnostics.length, 1);
    assert.equal(direct.diagnostics[0].code, 'invalid-source');
    assert.equal(direct.diagnostics[0].operation, 'parse-aut');
    assert.match(direct.diagnostics[0].message, message);

    const source = 'P = STOP.\nimport UNUSED = "bad.aut"';
    const result = compile(source, 'P', { autResolver: () => contents });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, 'invalid-source');
    assert.deepEqual(result.diagnostics[0].span, {
      offset: source.indexOf('"bad.aut"'), length: '"bad.aut"'.length,
    });
  }

  const source = 'import I = "bad.aut"';
  for (const options of [
    { autResolver: () => undefined },
    { autResolver: () => { throw new Error('workspace unavailable'); } },
    { autResolver: () => new Uint8Array([0xff]) },
    { autResolver: () => ({ then: () => aut }) },
  ]) {
    const result = compile(source, 'I', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, 'invalid-source');
    assert.deepEqual(result.diagnostics[0].span, { offset: source.indexOf('"bad.aut"'), length: '"bad.aut"'.length });
  }
});

test('AUT transition limits are inclusive for direct parsing and source compilation', () => {
  const atLimit = parseAUT(aut, 'I', { maxTransitions: 3 });
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit));
  assert.equal(atLimit.value.transitions.length, 3);
  const aboveLimit = parseAUT(aut, 'I', { maxTransitions: 2 });
  assert.equal(aboveLimit.ok, false, JSON.stringify(aboveLimit));
  assert.deepEqual(Object.keys(aboveLimit).sort(), ['diagnostics', 'ok']);
  assert.equal(aboveLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveLimit.diagnostics[0].operation, 'parse-aut');

  const source = 'import I = "same.aut"';
  const resolver = () => aut;
  const compiledAtLimit = compile(source, 'I', { autResolver: resolver, maxTransitions: 3 });
  assert.equal(compiledAtLimit.ok, true, JSON.stringify(compiledAtLimit));
  assert.equal(compiledAtLimit.lts.transitions.length, 3);
  const compiledAboveLimit = compile(source, 'I', { autResolver: resolver, maxTransitions: 2 });
  assert.equal(compiledAboveLimit.ok, false, JSON.stringify(compiledAboveLimit));
  assert.equal(compiledAboveLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(compiledAboveLimit.diagnostics[0].operation, 'compile');
});

test('AUT parsing and resolution honor deterministic work and cancellation controls', () => {
  for (const [options, code] of [
    [{ maxSteps: 0 }, 'search-limit'],
    [{ maxStates: 2 }, 'state-limit'],
    [{ shouldCancel: () => true }, 'cancelled'],
  ]) {
    const result = parseAUT(aut, 'I', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics[0].code, code);
    assert.equal(result.diagnostics[0].operation, 'parse-aut');
  }

  let resolved = false;
  const cancelled = compile('import I = "same.aut"', 'I', {
    autResolver: () => { resolved = true; return aut; },
    shouldCancel: () => resolved,
  });
  assert.equal(cancelled.ok, false, JSON.stringify(cancelled));
  assert.deepEqual(Object.keys(cancelled).sort(), ['diagnostics', 'ok']);
  assert.equal(cancelled.diagnostics[0].code, 'cancelled');

  for (const options of [{ maxImportStates: -1 }, { maxTransitions: -1 }, { autResolver: 42 }]) {
    const result = compile('import I = "same.aut"', 'I', options);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0].code, 'invalid-options');
  }
  for (const options of [{ maxSteps: -1 }, { maxStates: -1 }, { maxTransitions: -1 }, { shouldCancel: true }]) {
    assert.equal(parseAUT(aut, 'I', options).diagnostics[0].code, 'invalid-options');
  }
});;
