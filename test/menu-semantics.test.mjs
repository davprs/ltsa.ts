import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, inspectMenus } from '../dist/index.js';

const source = `
  P = (a -> b -> P).
  ||SYS = P.
  ||OTHER = P.
  menu RUN = {a,b}
  animation B = "b.xml" actions {pressed/a,released/b} controls {freeze/b}
  animation C = "c.xml" target SYS actions {fire/b} controls {halt/a}
  animation A = "a.xml" target SYS compose {B || C/{trigger/fire,lock/halt}} actions {extra/a} controls {stop/b}
`;

test('compile exposes classic RunMenu and animation mappings without changing the LTS', () => {
  const plain = compile('P = (a -> b -> P).\n||SYS = P.', 'SYS');
  const result = compile(source, 'SYS');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.lts.id, plain.lts.id, 'declarations are animation metadata, not composition operators');
  assert.deepEqual(result.model.menus.map(menu => menu.name), ['RUN', 'B', 'C', 'A']);

  const run = result.model.menus[0];
  assert.deepEqual(run, {
    kind: 'menu', name: 'RUN', alphabet: ['a', 'b'], actions: null, controls: null,
    enabled: true, span: run.span, nameSpan: run.nameSpan,
  });
  assert.deepEqual(source.slice(run.nameSpan.offset, run.nameSpan.offset + run.nameSpan.length), 'RUN');
  assert.deepEqual(source.slice(run.span.offset, run.span.offset + run.span.length).trim(), 'menu RUN = {a,b}');

  const combined = result.model.menus[3];
  assert.equal(combined.kind, 'animation');
  assert.equal(combined.scene, 'a.xml');
  assert.equal(combined.target, 'SYS');
  assert.equal(combined.enabled, true);
  assert.deepEqual(combined.parts, [
    { name: 'B', span: combined.parts[0].span },
    { name: 'C', span: combined.parts[1].span },
  ]);
  // Captured from the pinned V3.0 RunMenu relation oracle: inversion, part inclusion and prefix relabelling.
  assert.deepEqual(new Set(combined.actions.map(({ from, to }) => `${from}=${to}`)), new Set([
    'extra=a', 'pressed=a', 'released=b', 'trigger=b',
  ]));
  assert.deepEqual(new Set(combined.controls.map(({ from, to }) => `${from}=${to}`)), new Set([
    'freeze=b', 'lock=a', 'stop=b',
  ]));
});

test('animation targets control enablement and menu-only inspection needs no process graph', () => {
  const other = compile(source, 'OTHER');
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.deepEqual(other.model.menus.map(({ name, enabled }) => [name, enabled]), [
    ['RUN', true], ['B', true], ['C', false], ['A', false],
  ]);

  const animationOnly = inspectMenus('animation ONLY = "scene.xml" actions {press/go} controls {halt/stop}');
  assert.equal(animationOnly.ok, true, JSON.stringify(animationOnly));
  assert.equal(animationOnly.value.target, undefined);
  assert.deepEqual(animationOnly.value.menus[0].actions, [{ from: 'press', to: 'go' }]);
  assert.deepEqual(animationOnly.value.menus[0].controls, [{ from: 'halt', to: 'stop' }]);
});

test('invalid animation composition and duplicate declarations fail atomically at their source names', () => {
  const cases = [
    ['animation A = "a" compose {B}\nanimation B = "b" compose {A}', 'A', /Recursive animation composition 'A -> B -> A'/],
    ['animation A = "a" compose {MISSING}', 'MISSING', /Animation not found: MISSING/],
    ['menu M = {a}\nanimation A = "a" compose {M}', 'M', /Not an animation: M/],
    ['animation A = "a"\nanimation A = "b"', 'A', /Duplicate definition 'A'/],
    ['menu A = {a}\nanimation A = "a"', 'A', /Duplicate definition 'A'/],
  ];
  for (const [source, name, message] of cases) {
    const result = inspectMenus(source);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, 'invalid-source');
    assert.equal(result.diagnostics[0].operation, 'menus');
    assert.match(result.diagnostics[0].message, message);
    const offset = message.source.startsWith('Recursive') ? source.indexOf(name) : source.lastIndexOf(name);
    assert.deepEqual(result.diagnostics[0].span, { offset, length: name.length });
  }

  const sourceWithProcess = 'P = (a -> P).\nanimation A = "a" compose {MISSING}';
  const compiled = compile(sourceWithProcess, 'P');
  assert.equal(compiled.ok, false, JSON.stringify(compiled));
  assert.deepEqual(Object.keys(compiled).sort(), ['diagnostics', 'ok']);
  assert.equal(compiled.diagnostics[0].code, 'invalid-source');
  assert.deepEqual(compiled.diagnostics[0].span, {
    offset: sourceWithProcess.indexOf('MISSING'), length: 'MISSING'.length,
  });
});

test('menu analysis validates options and reports cancellation and work limits without partial metadata', () => {
  for (const [options, code] of [
    [{ maxSteps: 0 }, 'search-limit'],
    [{ shouldCancel: () => true }, 'cancelled'],
    [{ maxSteps: -1 }, 'invalid-options'],
    [{ shouldCancel: true }, 'invalid-options'],
  ]) {
    const result = inspectMenus('menu M = {a,b}', undefined, options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, code);
    assert.equal(result.diagnostics[0].operation, 'menus');
  }
});
