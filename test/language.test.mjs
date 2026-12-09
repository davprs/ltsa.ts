import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '../dist/index.js';
import { FspLanguageService, LanguageError } from '../dist/language/index.js';

const uri = 'file:///fixture.fsp';

function positionOf(source, needle, occurrence = 1) {
  let offset = -1;
  for (let index = 0; index < occurrence; index++) {
    offset = source.indexOf(needle, offset + 1);
    assert.notEqual(offset, -1, `Missing occurrence ${occurrence} of ${needle}`);
  }
  const line = source.slice(0, offset).split('\n').length - 1;
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
  return { line, character: offset - lineStart };
}

function endOf(source) {
  return { line: source.split('\n').length - 1, character: source.length - source.lastIndexOf('\n') - 1 };
}

function labels(result) {
  return result.value.map(item => item.label);
}

function languageError(run, code) {
  assert.throws(run, error => error instanceof LanguageError && error.code === code);
}

const representative = `const N = 2
range R = 0..N
set Actions = {a, b}
P(X = N) = S[0],
S[i:R] = (when i < X up[i] -> S[i+1] | Actions -> STOP).
||SYS = (P(N)).
progress LIVE = {up}
fluent F = <up, down>
assert A = [](F -> <>down)`;

test('whole-document analysis accepts supported declarations without graph construction', () => {
  const language = new FspLanguageService();
  const opened = language.open(uri, representative, 1);
  assert.equal(opened.kind, 'open');
  assert.equal(opened.version, 1);
  assert.equal(opened.value.status, 'ready');
  assert.deepEqual(opened.value.diagnostics, []);
  assert.equal(language.diagnostics(uri).value.diagnostics.length, 0);
});

test('diagnostics cover unselected definitions and use stable source codes', () => {
  const source = 'P = (a -> MISSING).\n||SYS = (UNKNOWN).\nQ = (b -> Q).';
  const compiled = compile(source, 'P');
  assert.equal(compiled.ok, true, 'the engine target itself should remain independently compilable');
  const language = new FspLanguageService();
  const diagnostics = language.open(uri, source).value.diagnostics;
  assert.deepEqual(diagnostics.map(item => [item.code, item.severity]), [
    ['undefined-state', 'warning'],
    ['invalid-source', 'error'],
  ]);
  assert.match(diagnostics[0].message, /Undefined state 'MISSING'/);
  assert.match(diagnostics[1].message, /Unknown process 'UNKNOWN'/);
  assert.deepEqual(diagnostics[0].span, { offset: 10, length: 7 });
});

test('constants initialize before definitions but retain source-order dependencies', () => {
  const language = new FspLanguageService();
  for (const source of [
    'P = (when N a -> STOP).\nconst N = 1',
    'P(X=N) = (when X a -> STOP).\nconst N = 1',
  ]) {
    assert.equal(compile(source, 'P').ok, true, 'classic-compatible compilation accepts the forward constant');
    assert.deepEqual(language.open(uri, source).value.diagnostics, []);
    language.close(uri);
  }

  const invalid = 'const A = B\nconst B = 1\nP = STOP.';
  assert.equal(compile(invalid, 'P').ok, false);
  const diagnostics = language.open(uri, invalid).value.diagnostics;
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /Unknown constant or variable 'B'/);
  assert.deepEqual(diagnostics[0].span, { offset: invalid.indexOf('B\n'), length: 1 });
});

test('recursive assertions are diagnosed without running LTL verification', () => {
  const language = new FspLanguageService();
  for (const source of [
    'P=STOP.\nassert A = A',
    'P=STOP.\nassert A = B\nassert B = A',
  ]) {
    assert.equal(compile(source).ok, false, source);
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.deepEqual(diagnostics.map(item => item.message), ["Recursive assertion 'A'"], source);
    assert.deepEqual(diagnostics[0].span, { offset: source.lastIndexOf('A'), length: 1 });
    language.close(uri);
  }
});

test('assertion atoms validate expanded fluent indices', () => {
  const language = new FspLanguageService();
  for (const [source, message] of [
    ['P=STOP.\nfluent F[i:0..0] = <a[i], b[i]>\nassert A = F[1]', "Unknown fluent 'F.1'"],
    ['P=STOP.\nfluent F[i:0..0] = <a[i], b[i]>\nassert A = F[1/0]', 'Division by zero'],
    ['P=STOP.\nfluent F = <a, b>\nassert A = F[0]', "Unknown fluent 'F.0'"],
    ['P=STOP.\nfluent F[i:0..0] = <a[i], b[i]>\nassert A = F', "Unknown fluent or assertion 'F'"],
  ]) {
    assert.equal(compile(source).ok, false, source);
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.deepEqual(diagnostics.map(item => item.message), [message], source);
    language.close(uri);
  }

  const valid = 'P=STOP.\nfluent F[i:0..0] = <a[i], b[i]>\nassert A = F[0]';
  assert.deepEqual(language.open(uri, valid).value.diagnostics, []);
  assert.deepEqual(language.definition(uri, positionOf(valid, 'F[0]')).value.map(location => location.range.start), [
    positionOf(valid, 'F[i'),
  ]);
});

test('parameterized fluents check every expanded declaration', () => {
  const source = 'P=STOP.\nfluent F[i:0..0] = <a[i], a[i]>\nassert A = F[0]';
  assert.equal(compile(source).ok, false);
  const language = new FspLanguageService();
  const diagnostics = language.open(uri, source).value.diagnostics;
  assert.deepEqual(diagnostics.map(item => item.message), ["Fluent 'F.0' has overlapping start and end actions"]);
  assert.deepEqual(diagnostics[0].span, { offset: source.indexOf('F[i'), length: 1 });
});

test('domain environments retain values for value-dependent diagnostics', () => {
  const language = new FspLanguageService();
  for (const source of [
    'P = STOP.\nprogress LIVE[i:0..1] = {a[1/(i-1)]}',
    'P(X=0) = STOP.\n||SYS = (forall [i:0..1] P(1/(i-1))).',
  ]) {
    assert.equal(compile(source).ok, false, source);
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.deepEqual(diagnostics.map(item => item.message), ['Division by zero'], source);
    language.close(uri);
  }
});

test('statically disabled branches do not leak semantic diagnostics', () => {
  const language = new FspLanguageService();
  for (const [source, target] of [
    ['P=STOP.\n||SYS = if 1 then (P) else (UNKNOWN).', 'SYS'],
    ['P=STOP.\nQ(X=0)=STOP.\n||SYS = if 1 then (P) else (Q(1,2)).', 'SYS'],
    ['P = if 1 then STOP else MISSING.', 'P'],
    ['P = (when 0 a -> MISSING | b -> STOP).', 'P'],
  ]) {
    const compiled = compile(source, target);
    assert.equal(compiled.ok, true, source);
    assert.deepEqual(compiled.warnings, [], source);
    assert.deepEqual(language.open(uri, source).value.diagnostics, [], source);
    language.close(uri);
  }
});

test('Boolean contexts use strict integer truth conversion', () => {
  const language = new FspLanguageService();
  for (const source of [
    "P = if 'a then STOP else STOP.",
    "P = (when 'a a -> STOP).",
    "||SYS = if 'a then P else P.\nP = STOP.",
    "P = STOP.\nfluent F = <a, b> initially 'a\nassert A = F",
  ]) {
    assert.equal(compile(source).ok, false, source);
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.equal(diagnostics.length, 1, source);
    assert.match(diagnostics[0].message, /Expected an integer, got 'a'/, source);
    language.close(uri);
  }
});

test('duplicate declarations and independent expression errors are both retained', () => {
  const source = 'const BAD = 1 / 0\nP = (a -> P).\nP = (b -> P).';
  const language = new FspLanguageService();
  const result = language.open(uri, source);
  assert.deepEqual(result.value.diagnostics.map(item => item.code), ['invalid-source', 'invalid-source']);
  assert.ok(result.value.diagnostics.some(item => /Division by zero/.test(item.message)));
  assert.ok(result.value.diagnostics.some(item => /Duplicate definition 'P'/.test(item.message)));
  const outline = language.documentSymbols(uri).value;
  assert.deepEqual(outline.filter(symbol => symbol.name === 'P').length, 2);
});

test('recovering parsing reports independent syntax errors and preserves later declarations', () => {
  const source = 'P = (a -> ).\nQ = (b -> ).\nR = (ok -> R).';
  const language = new FspLanguageService();
  const result = language.open(uri, source);
  assert.equal(result.value.diagnostics.length, 2);
  assert.ok(result.value.diagnostics.every(item => item.code === 'invalid-source'));
  assert.deepEqual(language.documentSymbols(uri).value.map(symbol => symbol.name), ['R']);
  assert.equal(language.references(uri, positionOf(source, 'R', 2), true).value.length, 2);
});

test('incomplete declarations do not consume following definitions or invent semantics', () => {
  const source = 'const N = \nP = (a -> P).\nQ = (b -> ).\nR = (c -> R).';
  const language = new FspLanguageService();
  const result = language.open(uri, source);
  assert.equal(result.value.diagnostics.length, 2);
  assert.ok(result.value.diagnostics.every(item => item.code === 'invalid-source'));
  assert.deepEqual(language.documentSymbols(uri).value.map(symbol => symbol.name), ['P', 'R']);
  assert.equal(result.value.diagnostics.some(item => item.code === 'undefined-state'), false);
});

test('menu, animation, constraint, and import declarations expose supported editor symbols without deferred warnings', () => {
  const source = 'menu M = {a}\nanimation A = "x" target P\nconstraint C = []a\nimport I = "x.aut"\nP = (a -> P).';
  const language = new FspLanguageService();
  const diagnostics = language.open(uri, source).value.diagnostics;
  assert.deepEqual(diagnostics, []);
  const symbols = language.documentSymbols(uri).value;
  assert.deepEqual(symbols.map(symbol => [symbol.name, symbol.kind]), [
    ['M', 'menu'], ['A', 'animation'], ['C', 'constraint'], ['I', 'import'], ['P', 'process'],
  ]);
  assert.equal(language.hover(uri, positionOf(source, 'M =')).value.contents.value.includes('animation-menu actions'), true);
  const animationTarget = positionOf(source, 'P\nconstraint');
  assert.deepEqual(language.definition(uri, animationTarget).value.map(location => location.range), [{
    start: { line: 4, character: 0 }, end: { line: 4, character: 1 },
  }]);
  assert.deepEqual(language.references(uri, animationTarget, true).value.length, 2);
});

test('malformed supported syntax remains invalid-source and bad characters terminate recovery', () => {
  const language = new FspLanguageService();
  const malformed = language.open(uri, 'import I = "unterminated\nP = (a -> P).').value;
  assert.deepEqual(malformed.diagnostics.map(item => item.code), ['invalid-source']);
  assert.match(malformed.diagnostics[0].message, /Unterminated string/);

  const invalid = language.change(uri, 'menu M = {a $}\nP = (a -> P).', 1, { maxSteps: 100 }).value;
  assert.equal(invalid.status, 'ready');
  assert.deepEqual(invalid.diagnostics.map(item => item.code), ['invalid-source']);
  assert.match(invalid.diagnostics[0].message, /Unexpected character/);
});

test('definitions and references use scoped semantic identities and exact name ranges', () => {
  const language = new FspLanguageService();
  language.open(uri, representative, 1);

  const constantUse = positionOf(representative, 'N', 2);
  const constantDefinition = language.definition(uri, constantUse).value;
  assert.deepEqual(constantDefinition, [{
    uri,
    range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } },
  }]);
  assert.equal(language.references(uri, constantUse, true).value.length, 4);
  assert.equal(language.references(uri, constantUse, false).value.length, 3);

  const rangeUse = positionOf(representative, 'R]', 1);
  assert.equal(language.references(uri, rangeUse, true).value.length, 2, 'shared named-range ASTs must not duplicate references');
  const variableUse = positionOf(representative, 'i < X', 1);
  assert.equal(language.references(uri, variableUse, true).value.length, 4);
  assert.equal(language.definition(uri, variableUse).value[0].range.start.line, 4);

  const processCall = positionOf(representative, 'P(N)', 1);
  assert.equal(language.references(uri, processCall, true).value.length, 2);
  const stateReference = positionOf(representative, 'S[i+1]', 1);
  assert.equal(language.references(uri, stateReference, true).value.length, 3);
});

test('overloaded local states are valid but identical expanded state keys are diagnosed', () => {
  const language = new FspLanguageService();
  const overloaded = 'range M = 0..1\nPORT = (send[x:M] -> PORT[x]),\nPORT[h:M] = (receive[h] -> PORT).';
  const opened = language.open(uri, overloaded);
  assert.deepEqual(opened.value.diagnostics, []);
  assert.deepEqual(language.documentSymbols(uri).value.find(symbol => symbol.name === 'PORT').children.map(state => state.name), ['PORT', 'PORT']);

  const source = 'P = STOP, P[0..1] = STOP, P[1..2] = STOP.';
  const result = language.change(uri, source, 1);
  assert.deepEqual(result.value.diagnostics.map(item => item.message), ["Duplicate state 'P.1'"]);
  assert.deepEqual(result.value.diagnostics[0].span, { offset: source.indexOf('P[1..2]'), length: 1 });
});

test('local-state references use expanded keys for diagnostics and navigation', () => {
  const language = new FspLanguageService();
  for (const [source, missing] of [
    ['P = S, S[0] = (a -> STOP).', 'S'],
    ['P = S[0], S = (a -> STOP).', 'S.0'],
  ]) {
    const compiled = compile(source, 'P');
    assert.equal(compiled.ok, true);
    assert.match(compiled.warnings[0].message, new RegExp(`Undefined state '${missing.replace('.', '\\.')}'`));
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.deepEqual(diagnostics.map(item => [item.code, item.message]), [
      ['undefined-state', `Undefined state '${missing}' is treated as ERROR`],
    ]);
    language.close(uri);
  }

  const source = 'P=S[0], S[0]=(a->S[1]), S[1]=(b->STOP).';
  assert.deepEqual(language.open(uri, source).value.diagnostics, []);
  const reference = positionOf(source, 'S[1]', 1);
  const declaration = positionOf(source, 'S[1]', 2);
  assert.deepEqual(language.definition(uri, reference).value.map(location => location.range.start), [declaration]);
  assert.deepEqual(language.references(uri, reference, true).value.map(location => location.range.start), [reference, declaration]);

  const dynamic = 'P=S[0], S[0]=(a[i:0..1]->S[i]), S[1]=(b->STOP).';
  assert.deepEqual(language.change(uri, dynamic, 1).value.diagnostics, []);
  const dynamicReference = positionOf(dynamic, 'S[i]');
  const firstDeclaration = positionOf(dynamic, 'S[0]', 2);
  const secondDeclaration = positionOf(dynamic, 'S[1]');
  assert.deepEqual(language.definition(uri, dynamicReference).value.map(location => location.range.start), [
    firstDeclaration, secondDeclaration,
  ]);
  assert.equal(language.references(uri, dynamicReference, true).value.length, 4);
});

test('unguarded local-state cycles are rejected without rejecting guarded recursion', () => {
  const language = new FspLanguageService();
  for (const source of ['P = P.', 'P = Q, Q = P.']) {
    assert.equal(compile(source, 'P').ok, false, source);
    const diagnostics = language.open(uri, source).value.diagnostics;
    assert.deepEqual(diagnostics.map(item => item.message), ["Unguarded reference to 'P'"], source);
    assert.deepEqual(diagnostics[0].span, { offset: source.lastIndexOf('P'), length: 1 });
    language.close(uri);
  }

  for (const source of ['P = (a -> P).', 'P = if 0 then P else STOP.']) {
    assert.equal(compile(source, 'P').ok, true, source);
    assert.deepEqual(language.open(uri, source).value.diagnostics, [], source);
    language.close(uri);
  }
});

test('the shared process/initial-state name token keeps both identities navigable', () => {
  const source = 'P = (a -> P).';
  const language = new FspLanguageService();
  language.open(uri, source);
  const recursive = positionOf(source, 'P).', 1);
  assert.deepEqual(language.definition(uri, recursive).value[0].range, {
    start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
  });
  assert.deepEqual(language.references(uri, recursive, true).value.map(location => location.range.start.character), [0, 10]);
  assert.equal(language.references(uri, { line: 0, character: 0 }, true).value.length, 1,
    'the dual declaration defaults to the top-level process identity');
  const outline = language.documentSymbols(uri).value;
  assert.equal(outline[0].name, 'P');
  assert.deepEqual(outline[0].children.map(state => state.name), ['P']);
});

test('hover and document symbols expose declaration signatures and local states', () => {
  const language = new FspLanguageService();
  language.open(uri, representative);
  const hover = language.hover(uri, positionOf(representative, 'P(N)'), {}).value;
  assert.match(hover.contents.value, /process P\(X = N\)/);
  assert.match(hover.contents.value, /sequential FSP process/);
  assert.deepEqual(hover.range.start, { line: 5, character: 9 });

  const builtin = language.hover(uri, positionOf(representative, 'STOP')).value;
  assert.match(builtin.contents.value, /Stopped local state/);
  const indexed = language.hover(uri, positionOf(representative, 'S[i:R]')).value;
  assert.match(indexed.contents.value, /state S\[i:R\]/);
  const range = language.hover(uri, positionOf(representative, 'R =')).value;
  assert.match(range.contents.value, /range R = 0\.\.N/);
  const outline = language.documentSymbols(uri).value;
  assert.deepEqual(outline.map(symbol => symbol.kind), [
    'constant', 'range', 'set', 'process', 'composite', 'progress', 'fluent', 'assertion',
  ]);
  assert.deepEqual(outline.find(symbol => symbol.name === 'P').children.map(state => state.name), ['P', 'S']);
  assert.deepEqual(outline.find(symbol => symbol.name === 'P').selectionRange, {
    start: { line: 3, character: 0 }, end: { line: 3, character: 1 },
  });
});

test('completion is contextual, supported-only, and uses current text', () => {
  const language = new FspLanguageService();
  const source = `${representative}\nQ = (`;
  language.open(uri, source);
  const actionItems = labels(language.completion(uri, endOf(source)));
  for (const expected of ['a', 'b', 'up', 'down', 'Actions', 'when']) assert.ok(actionItems.includes(expected), expected);
  for (const excluded of ['menu', 'animation', 'constraint', 'import', 'tau', 'N']) assert.ok(!actionItems.includes(excluded), excluded);

  const stateSource = `${representative}\nQ = (a -> `;
  language.change(uri, stateSource, 1);
  const stateItems = labels(language.completion(uri, endOf(stateSource)));
  for (const expected of ['P', 'STOP', 'END', 'ERROR']) assert.ok(stateItems.includes(expected), expected);
  assert.ok(!stateItems.includes('Actions'));

  const expressionSource = `${representative}\nconst M = `;
  language.change(uri, expressionSource, 2);
  const expressionItems = labels(language.completion(uri, endOf(expressionSource)));
  assert.ok(expressionItems.includes('N'));
  assert.ok(!expressionItems.includes('STOP'));

  const commentSource = '// only a comment ';
  language.change(uri, commentSource, 3);
  assert.deepEqual(labels(language.completion(uri, endOf(commentSource))), []);

  language.change(uri, 'P = (old -> P).', 4);
  const changed = 'P = (new -> P).\nQ = (';
  language.change(uri, changed, 5);
  const changedItems = labels(language.completion(uri, endOf(changed)));
  assert.ok(changedItems.includes('new'));
  assert.ok(!changedItems.includes('old'));
});

test('completion respects process, state, and quantifier lexical scopes on incomplete lines', () => {
  const language = new FspLanguageService();
  const source = `const GLOBAL = 1
fluent F[j:0..1] = <up[j], down[j]>
P(X = GLOBAL) = S[0],
S[i:0..1] = (when X + i up[i] -> S[i]).
assert A = forall [j:0..1] [](F[j] -> <>down[j])
const M = `;
  language.open(uri, source);

  const processPosition = positionOf(source, 'when X');
  processPosition.character += 5;
  const processItems = labels(language.completion(uri, processPosition));
  for (const expected of ['GLOBAL', 'X', 'i']) assert.ok(processItems.includes(expected), expected);
  assert.ok(!processItems.includes('j'));

  const assertionItems = labels(language.completion(uri, positionOf(source, 'F[j] ->')));
  assert.ok(assertionItems.includes('j'));
  assert.ok(!assertionItems.includes('X') && !assertionItems.includes('i'));

  const topLevelItems = labels(language.completion(uri, endOf(source)));
  assert.ok(topLevelItems.includes('GLOBAL'));
  for (const excluded of ['X', 'i', 'j']) assert.ok(!topLevelItems.includes(excluded), excluded);
});

test('completion distinguishes composite, argument, and local-state index contexts', () => {
  const language = new FspLanguageService();
  const composite = 'P=STOP.\n||SYS=(';
  language.open(uri, composite);
  const compositeItems = labels(language.completion(uri, endOf(composite)));
  assert.ok(compositeItems.includes('P'));
  assert.ok(!compositeItems.includes('when'));

  const parallel = 'P=STOP.\n||SYS=(P|| ';
  language.change(uri, parallel, 1);
  const parallelItems = labels(language.completion(uri, endOf(parallel)));
  assert.ok(parallelItems.includes('P'));
  assert.ok(!parallelItems.includes('when'));

  const argument = 'const N=1\nP(X=N)=STOP.\nZ=(a->P(';
  language.change(uri, argument, 2);
  const argumentItems = labels(language.completion(uri, endOf(argument)));
  assert.ok(argumentItems.includes('N'));
  assert.ok(!argumentItems.includes('when'));

  const index = 'const N=1\nP=S[0], S[0]=(a->S[';
  language.change(uri, index, 3);
  const indexItems = labels(language.completion(uri, endOf(index)));
  assert.ok(indexItems.includes('N'));
  assert.ok(!indexItems.includes('a') && !indexItems.includes('when') && !indexItems.includes('STOP'));

  const nestedArgument = 'const N=1\nP(X=N)=STOP.\nZ=(a->P((';
  language.change(uri, nestedArgument, 4);
  const nestedArgumentItems = labels(language.completion(uri, endOf(nestedArgument)));
  assert.ok(nestedArgumentItems.includes('N'));
  assert.ok(!nestedArgumentItems.includes('when'));

  const condition = 'const N=1\nP=STOP.\n||SYS=if (';
  language.change(uri, condition, 5);
  const conditionItems = labels(language.completion(uri, endOf(condition)));
  assert.ok(conditionItems.includes('N'));
  assert.ok(!conditionItems.includes('P') && !conditionItems.includes('when'));
});

test('completion recovers at a newline after an escaped string character', () => {
  const source = 'import I = "bad\\\nP = (';
  const language = new FspLanguageService();
  language.open(uri, source);
  assert.ok(labels(language.completion(uri, endOf(source))).includes('when'));
});

test('top-level completion includes every supported declaration and excludes internal tau', () => {
  const language = new FspLanguageService();
  language.open(uri, '');
  const items = labels(language.completion(uri, { line: 0, character: 0 }));
  for (const expected of ['const', 'range', 'set', 'progress', 'fluent', 'assert', 'menu', 'animation', 'constraint', 'import']) {
    assert.ok(items.includes(expected), expected);
  }
  assert.ok(!items.includes('tau'));
});

test('UTF-16 positions handle CRLF, tabs, and non-BMP comments without clamping', () => {
  const source = '// 😀\r\n/* 😀 */ P = (\ta -> P).\r\n';
  const language = new FspLanguageService();
  language.open(uri, source);
  const definition = language.definition(uri, positionOf(source, 'P).', 1)).value[0];
  assert.deepEqual(definition.range, {
    start: { line: 1, character: 9 }, end: { line: 1, character: 10 },
  });
  const hover = language.hover(uri, { line: 1, character: 9 }).value;
  assert.match(hover.contents.value, /process P/);
  for (const position of [
    { line: -1, character: 0 }, { line: 0, character: -1 }, { line: 99, character: 0 },
    { line: 1, character: 999 }, { line: 0.5, character: 0 },
  ]) {
    languageError(() => language.hover(uri, position), 'invalid-position');
  }
  language.change(uri, 'P = (a -> P).\n', 1);
  assert.ok(Array.isArray(labels(language.completion(uri, { line: 1, character: 0 }))));
});

test('versions, close/reopen incarnations, and generations reject stale publications', () => {
  const language = new FspLanguageService();
  const old = language.open(uri, 'P = (a -> MISSING).', 1);
  assert.equal(language.isCurrent(old), true);
  const current = language.change(uri, 'P = (a -> P).', 2);
  assert.deepEqual(current.value.diagnostics, []);
  assert.equal(language.isCurrent(old), false);
  assert.equal(language.isCurrent(current), true);
  languageError(() => language.change(uri, 'P = (b -> P).', 2), 'invalid-version');
  languageError(() => language.change(uri, 'P = (b -> P).', 1), 'invalid-version');

  const closed = language.close(uri);
  assert.deepEqual(closed.value.diagnostics, []);
  assert.equal(language.isCurrent(closed), true);
  assert.equal(language.isCurrent(current), false);
  languageError(() => language.diagnostics(uri), 'document-not-open');
  const reopened = language.open(uri, 'P = (a -> P).', 1);
  assert.notEqual(reopened.incarnation, current.incarnation);
  assert.equal(language.isCurrent(closed), false);
  assert.equal(language.isCurrent(reopened), true);

  const other = new FspLanguageService();
  assert.equal(other.isCurrent(reopened), false);
  other.open(uri, 'P = (a -> P).', 1);
  assert.notEqual(other.generation, language.generation);
  language.dispose();
  assert.equal(language.isCurrent(reopened), false);
  languageError(() => language.diagnostics(uri), 'disposed');
});

test('two documents with identical names have independent diagnostics and symbols', () => {
  const language = new FspLanguageService();
  const otherUri = 'file:///other.fsp';
  language.open(uri, 'P = (a -> P).');
  const other = language.open(otherUri, 'P = (b -> MISSING).');
  assert.equal(other.value.diagnostics.length, 1);
  assert.deepEqual(language.diagnostics(uri).value.diagnostics, []);
  assert.deepEqual(language.references(uri, { line: 0, character: 10 }, true).value.map(location => location.uri), [uri, uri]);
  language.close(otherUri);
  assert.deepEqual(language.diagnostics(uri).value.diagnostics, []);
  languageError(() => language.diagnostics(otherUri), 'document-not-open');
});

test('close and disposal during analysis cannot be overwritten by a late update', () => {
  const language = new FspLanguageService();
  language.open(uri, 'P = STOP.', 0);
  let closed;
  languageError(() => language.change(uri, 'P = P.', 1, {
    shouldCancel: () => {
      closed ??= language.close(uri);
      return false;
    },
  }), 'cancelled');
  assert.equal(language.isCurrent(closed), true);
  languageError(() => language.diagnostics(uri), 'document-not-open');

  const disposed = new FspLanguageService();
  languageError(() => disposed.open(uri, 'P = STOP.', 0, {
    shouldCancel: () => {
      disposed.dispose();
      return false;
    },
  }), 'disposed');
  languageError(() => disposed.diagnostics(uri), 'disposed');
});

test('recovery consumes budget and deep syntax never escapes as a JavaScript exception', () => {
  const language = new FspLanguageService();
  const malformed = 'P = ) ' + 'a '.repeat(100);
  const recovered = language.open(uri, malformed, 0, { maxSteps: 250 }).value;
  assert.equal(recovered.status, 'unavailable');
  assert.equal(recovered.diagnostics[0].code, 'search-limit');

  const deep = 'P = (' + 'a -> '.repeat(3000) + 'STOP).';
  const result = language.change(uri, deep, 1).value;
  assert.equal(result.status, 'unavailable');
  assert.equal(result.diagnostics[0].code, 'search-limit');
});

test('resource exhaustion and cancellation produce visible tooling status, never false success', () => {
  const limitedService = new FspLanguageService();
  const limited = limitedService.open(uri, 'P = (a -> P).', 0, { maxSteps: 0 });
  assert.equal(limited.value.status, 'unavailable');
  assert.equal(limited.value.diagnostics[0].code, 'search-limit');
  languageError(() => limitedService.completion(uri, { line: 0, character: 0 }), 'analysis-unavailable');

  const invalidService = new FspLanguageService();
  const invalid = invalidService.open(uri, '$$$$', 0, { maxSteps: 2 });
  assert.equal(invalid.value.status, 'unavailable', 'invalid characters must consume the deterministic lexing budget');
  assert.equal(invalid.value.diagnostics[0].code, 'search-limit');

  const cancelledService = new FspLanguageService();
  const cancelled = cancelledService.open(uri, 'P = (a -> P).', 0, { shouldCancel: () => true });
  assert.equal(cancelled.value.status, 'unavailable');
  assert.equal(cancelled.value.diagnostics[0].code, 'cancelled');

  const language = new FspLanguageService();
  language.open(uri, 'P = (a -> P).');
  languageError(() => language.hover(uri, { line: 0, character: 0 }, { shouldCancel: () => true }), 'cancelled');
  languageError(() => new FspLanguageService().open(uri, 'P = STOP.', 0, { maxSteps: -1 }), 'invalid-options');
});
