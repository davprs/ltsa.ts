import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, inspectMenus, parseAUT } from '../dist/index.js';

const aut = `des(2,3,3)
(0,"a",1)
(1,"b",0)
(1,"tau",2)
`;

function relations(graph) {
  return graph.transitions.map(({ from, action, to }) => ({ from, action, to }));
}

function sourceSpan(source, text, last = false) {
  const offset = last ? source.lastIndexOf(text) : source.indexOf(text);
  assert.ok(offset >= 0, `Missing ${JSON.stringify(text)} in test source`);
  return { offset, length: text.length };
}

test('standalone AUT parsing returns canonical graphs and preserves classic state-zero behavior', () => {
  const result = parseAUT(aut, 'I');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.value.schema, 'ltsa.lts');
  assert.equal(result.value.version, 1);
  assert.equal(result.value.name, 'I');
  assert.deepEqual(result.value.provenance, { kind: 'original', target: 'I' });
  assert.equal(result.value.initial, 0, 'classic AutCompactState ignores a nonzero header initial state');
  assert.deepEqual(result.value.alphabet, ['a', 'b']);
  assert.deepEqual(relations(result.value), [
    { from: 0, action: 'a', to: 1 },
    { from: 1, action: 'b', to: 0 },
    { from: 1, action: 'tau', to: 2 },
  ]);

  const escaped = parseAUT('des(0,2,2)\n(0,"a\\tlabel",1)\n(1,"a\\tlabel",0)\n', 'ESCAPED');
  assert.equal(escaped.ok, true, JSON.stringify(escaped));
  assert.deepEqual(escaped.value.alphabet, ['a\tlabel']);
});

test('AUT resolution is explicit, filename-cached per compilation, and creates independent instances', () => {
  const source = 'import A = "same.aut"\nimport B = "same.aut"\n||SYS = (A || B).';
  const calls = [];
  const options = {
    autResolver(filename, context) {
      calls.push({ filename, context });
      return new TextEncoder().encode(aut);
    },
  };
  const first = compile(source, 'SYS', options);
  const second = compile(source, 'SYS', options);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(calls.length, 2, 'a compilation resolves a repeated filename once, without a cross-compilation cache');
  for (const call of calls) {
    assert.equal(call.filename, 'same.aut');
    assert.deepEqual(call.context, {
      process: 'A', filename: 'same.aut', span: sourceSpan(source, '"same.aut"'),
    });
  }
  assert.deepEqual(first.lts, second.lts);
  assert.equal(first.model.components.length, 2);
  assert.notEqual(first.model.components[0], first.model.components[1]);
  assert.notEqual(first.model.components[0].states, first.model.components[1].states);
  assert.notEqual(first.model.components[0].transitions, first.model.components[1].transitions);
  assert.notEqual(first.model.components[0].states[0], first.model.components[1].states[0]);

  const missing = compile('P = STOP.\nimport UNUSED = "ambient.aut"', 'P');
  assert.equal(missing.ok, false, JSON.stringify(missing));
  assert.deepEqual(Object.keys(missing).sort(), ['diagnostics', 'ok']);
  assert.match(missing.diagnostics[0].message, /explicit resolver/);
});

test('AUT syntax, resolver results, UTF-8, and unused imports fail atomically at the import filename', () => {
  const invalid = [
    ['', /empty/i],
    ['des(0,0,0)', /positive state count|invalid/i],
    ['des(3,0,3)', /initial state/i],
    ['des(0,1,1)', /transition count/i],
    ['des(0,1,1)\nnot-an-edge', /expected/i],
    ['des(0,1,1)\n(0,"a",1)', /outside/i],
    ['des(0,1,1)\n(0,"",0)', /nonempty/i],
    ['des(0,2,1)\n(0,"a",0)', /transition count/i],
    ['des(0,1,2)\n(0,"a",0)\n(0,"b",1)', /transition count/i],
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
    assert.deepEqual(result.diagnostics[0].span, sourceSpan(source, '"bad.aut"'));
  }

  const source = 'import I = "bad.aut"';
  const resolvers = [
    [() => undefined, /not found/i],
    [() => { throw new Error('workspace unavailable'); }, /workspace unavailable/i],
    [() => new Uint8Array([0xff]), /UTF-8/i],
    [() => Promise.resolve(aut), /UTF-8|provided value|ArrayBuffer/i],
  ];
  for (const [autResolver, message] of resolvers) {
    const result = compile(source, 'I', { autResolver });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, 'invalid-source');
    assert.match(result.diagnostics[0].message, message);
    assert.deepEqual(result.diagnostics[0].span, sourceSpan(source, '"bad.aut"'));
  }
});

test('menus and animations expose faithful metadata without changing process graphs', () => {
  const process = 'P = (a.b -> c -> P).\n||SYS = P.\n||OTHER = P.\n';
  const declarations = `
menu RUN = {a.b,c}
animation PART = "part.xml" actions {press.start/a.b} controls {halt/c}
animation MAIN = "main.xml" target SYS compose {PART/{trigger/press}} actions {extra/c} controls {stop/c}
`;
  const plain = compile(process, 'SYS');
  const result = compile(process + declarations, 'SYS');
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.lts.id, plain.lts.id);
  assert.deepEqual(result.model.menus.map(menu => menu.name), ['RUN', 'PART', 'MAIN']);

  const [run, part, main] = result.model.menus;
  assert.deepEqual(run.alphabet, ['a.b', 'c']);
  assert.equal(run.actions, null);
  assert.equal(run.controls, null);
  assert.equal((process + declarations).slice(run.span.offset, run.span.offset + run.span.length).trim(), 'menu RUN = {a.b,c}');
  assert.deepEqual(part.actions, [{ from: 'press.start', to: 'a.b' }]);
  assert.deepEqual(new Set(main.actions.map(({ from, to }) => `${from}=${to}`)), new Set([
    'extra=c', 'press.start=a.b', 'trigger.start=a.b',
  ]), 'prefix relabelling retains the original mapping and adds the renamed mapping');
  assert.deepEqual(main.controls, [{ from: 'stop', to: 'c' }, { from: 'halt', to: 'c' }]);
  assert.deepEqual(main.parts.map(({ name }) => name), ['PART']);
  assert.equal(main.scene, 'main.xml');
  assert.equal(main.target, 'SYS');
  assert.equal(main.enabled, true);

  const other = compile(process + declarations, 'OTHER');
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.deepEqual(other.model.menus.map(({ name, enabled }) => [name, enabled]), [
    ['RUN', true], ['PART', true], ['MAIN', false],
  ]);

  const declarationsOnly = inspectMenus(declarations, 'SYS');
  assert.equal(declarationsOnly.ok, true, JSON.stringify(declarationsOnly));
  assert.deepEqual(declarationsOnly.value.menus.map(({ name }) => name), ['RUN', 'PART', 'MAIN']);
});

test('animation composition cycles and invalid parts are source-located strict failures', () => {
  const cases = [
    ['animation A = "a" compose {B}\nanimation B = "b" compose {A}', 'A', /Recursive animation composition 'A -> B -> A'/, false],
    ['animation A = "a" compose {MISSING}', 'MISSING', /Animation not found: MISSING/, true],
    ['menu M = {a}\nanimation A = "a" compose {M}', 'M', /Not an animation: M/, true],
    ['animation A = "a"\nanimation A = "b"', 'A', /Duplicate definition 'A'/, true],
  ];
  for (const [declarations, name, message, last] of cases) {
    const inspected = inspectMenus(declarations);
    assert.equal(inspected.ok, false, JSON.stringify(inspected));
    assert.equal(inspected.diagnostics.length, 1);
    assert.equal(inspected.diagnostics[0].code, 'invalid-source');
    assert.equal(inspected.diagnostics[0].operation, 'menus');
    assert.match(inspected.diagnostics[0].message, message);
    assert.deepEqual(inspected.diagnostics[0].span, sourceSpan(declarations, name, last));

    const source = `P = (go -> P).\n${declarations}`;
    const compiled = compile(source, 'P');
    assert.equal(compiled.ok, false, JSON.stringify(compiled));
    assert.deepEqual(Object.keys(compiled).sort(), ['diagnostics', 'ok']);
    assert.equal(compiled.diagnostics[0].code, 'invalid-source');
    assert.match(compiled.diagnostics[0].message, message);
  }
});

test('constraints preserve classic wildcard and quantifier behavior without leaking synthetic labels', () => {
  const source = `
    range T = 0..1
    constraint C = forall [i:T] [](a[i] -> X b[i]) + {a,b}
    P = (a[0] -> b[0] -> P | a[1] -> b[1] -> P | idle -> P).
    ||SYS = (P || C).
  `;
  const result = compile(source, 'SYS');
  assert.equal(result.ok, true, JSON.stringify(result));
  const successor = (from, action) => result.lts.transitions.find(edge => edge.from === from && edge.action === action)?.to;
  const zero = successor(result.lts.initial, 'a.0');
  const one = successor(result.lts.initial, 'a.1');
  assert.notEqual(zero, undefined);
  assert.notEqual(one, undefined);
  assert.equal(successor(zero, 'b.0'), result.lts.initial);
  assert.equal(successor(one, 'b.1'), result.lts.initial);
  assert.equal(successor(zero, 'b.1'), undefined);
  assert.equal(successor(zero, 'idle'), undefined, 'an unrelated action cannot satisfy X');
  assert.equal(successor(result.lts.initial, 'idle'), result.lts.initial);
  assert.ok(result.lts.alphabet.every(action => action !== '*' && action !== 'OTHER' && action !== '@C' && !action.includes('\0ltsa.')));
  assert.ok(relations(result.lts).every(({ action }) => action !== '*' && action !== 'OTHER' && action !== '@C' && !action.includes('\0ltsa.')));
});

test('non-safety and undeclared constraint constants are rejected even when unused', () => {
  for (const [formula, message] of [
    ['<>a', /safety/i],
    ['(a U b)', /safety/i],
    ['[]<>a', /safety/i],
    ['[](a -> <>b)', /safety/i],
    ['[]TRUE + {a,b}', /unknown fluent/i],
    ['UNKNOWN', /unknown fluent or assertion/i],
    ['[](rigid(1 / 0) -> []!a)', /division by zero/i],
  ]) {
    const source = `P = (go -> P).\nconstraint BAD = ${formula}`;
    const result = compile(source, 'P');
    assert.equal(result.ok, false, `${formula}: ${JSON.stringify(result)}`);
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1, formula);
    assert.equal(result.diagnostics[0].code, 'invalid-source', formula);
    assert.match(result.diagnostics[0].message, message, formula);
  }
});

test('AUT and menu public operations validate options and report cancellation and limits', () => {
  for (const [options, code] of [
    [{ maxSteps: 0 }, 'search-limit'],
    [{ maxStates: 2 }, 'state-limit'],
    [{ shouldCancel: () => true }, 'cancelled'],
    [{ maxSteps: -1 }, 'invalid-options'],
    [{ maxStates: -1 }, 'invalid-options'],
    [{ shouldCancel: true }, 'invalid-options'],
  ]) {
    const result = parseAUT(aut, 'I', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics[0].code, code);
    assert.equal(result.diagnostics[0].operation, 'parse-aut');
  }
  for (const options of [{ maxSteps: 0 }, { shouldCancel: () => true }, { maxSteps: -1 }, { shouldCancel: true }]) {
    const result = inspectMenus('menu M = {a,b}', undefined, options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.diagnostics[0].operation, 'menus');
  }
});

test('standalone compilation honors import, component, composition, work, and cancellation controls', () => {
  const imported = 'import I = "same.aut"';
  const limitedImport = compile(imported, 'I', { autResolver: () => aut, maxImportStates: 2 });
  assert.equal(limitedImport.ok, false, JSON.stringify(limitedImport));
  assert.equal(limitedImport.diagnostics[0].code, 'state-limit');
  assert.match(limitedImport.diagnostics[0].message, /AUT import/);

  const limitedComponent = compile(imported, 'I', {
    autResolver: () => aut, maxImportStates: 3, maxComponentStates: 2,
  });
  assert.equal(limitedComponent.ok, false, JSON.stringify(limitedComponent));
  assert.equal(limitedComponent.diagnostics[0].code, 'state-limit');

  const source = 'P = (a -> b -> P).\n||SYS = P.';
  for (const [options, code] of [
    [{ maxSteps: 0 }, 'search-limit'],
    [{ shouldCancel: () => true }, 'cancelled'],
    [{ maxComponentStates: 1 }, 'state-limit'],
  ]) {
    const result = compile(source, 'SYS', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics[0].code, code);
  }

  const inconclusive = compile(source, 'SYS', { maxCompositionStates: 1 });
  assert.equal(inconclusive.ok, true, JSON.stringify(inconclusive));
  assert.equal(inconclusive.composition.kind, 'inconclusive');
  assert.equal(inconclusive.composition.diagnostics[0].code, 'state-limit');
  assert.equal('lts' in inconclusive, false);
  assert.equal(inconclusive.model.components.length, 1);

  const components = compile(source, 'SYS', { componentOnly: true });
  assert.equal(components.ok, true, JSON.stringify(components));
  assert.deepEqual(components.composition, { kind: 'component-only' });
  assert.equal('lts' in components, false);

  for (const options of [{ maxImportStates: -1 }, { autResolver: 42 }, { maxSteps: -1 }, { shouldCancel: true }]) {
    const result = compile(imported, 'I', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.diagnostics[0].code, 'invalid-options');
  }
});

