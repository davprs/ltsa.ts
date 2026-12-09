import assert from 'node:assert/strict';
import test from 'node:test';
import { FspLanguageService, LanguageError, semanticTokensLegend } from '../dist/language/index.js';

const uri = 'file:///workspace/main.fsp';

function positionOf(source, needle, occurrence = 1) {
  let offset = -1;
  for (let index = 0; index < occurrence; index++) {
    offset = source.indexOf(needle, offset + 1);
    assert.notEqual(offset, -1, `Missing occurrence ${occurrence} of ${needle}`);
  }
  return {
    line: source.slice(0, offset).split('\n').length - 1,
    character: offset - source.lastIndexOf('\n', offset - 1) - 1,
  };
}

function languageError(run, code) {
  assert.throws(run, error => error instanceof LanguageError && error.code === code);
}

function applyEdits(source, edits) {
  const offsetAt = position => {
    const lines = source.split('\n');
    let offset = 0;
    for (let line = 0; line < position.line; line++) offset += lines[line].length + 1;
    return offset + position.character;
  };
  return [...edits].sort((left, right) => offsetAt(right.range.start) - offsetAt(left.range.start))
    .reduce((text, edit) => {
      const start = offsetAt(edit.range.start);
      const end = offsetAt(edit.range.end);
      return text.slice(0, start) + edit.newText + text.slice(end);
    }, source);
}

test('prepareRename and rename use semantic occurrences, including the shared initial state', () => {
  const source = 'P(X=1)=S,\nS=(a->S|b->STOP).\n||SYS=(P(2)).';
  const language = new FspLanguageService();
  language.open(uri, source, 1);

  const prepared = language.prepareRename(uri, positionOf(source, 'S,')).value;
  assert.deepEqual(prepared, {
    range: { start: { line: 0, character: 7 }, end: { line: 0, character: 8 } },
    placeholder: 'S',
  });
  const renamed = language.rename(uri, positionOf(source, 'S,'), 'READY').value;
  const edits = renamed.changes[uri];
  assert.equal(edits.length, 3);
  assert.equal(applyEdits(source, edits), 'P(X=1)=READY,\nREADY=(a->READY|b->STOP).\n||SYS=(P(2)).');

  const process = language.rename(uri, positionOf(source, 'P(X=1)'), 'MODEL').value;
  assert.equal(applyEdits(source, process.changes[uri]), 'MODEL(X=1)=S,\nS=(a->S|b->STOP).\n||SYS=(MODEL(2)).');
  assert.equal(language.rename(uri, positionOf(source, 'a->'), 'not-a-symbol').value.changes[uri].length, 0);
});

test('incremental changes apply sequentially with UTF-16 ranges and atomic validation', () => {
  const source = '// 😀\r\nP = (old -> P).\r\nQ = STOP.\r\n';
  const language = new FspLanguageService();
  language.open(uri, source, 4);
  const old = positionOf(source, 'old');
  const first = language.applyChanges(uri, [{
    range: { start: old, end: { line: old.line, character: old.character + 3 } },
    rangeLength: 3,
    text: 'new',
  }], 5);
  assert.equal(first.version, 5);
  assert.match(language.snapshot(uri).text, /new ->/);
  assert.doesNotMatch(language.snapshot(uri).text, /old ->/);

  const beforeSecond = language.snapshot(uri).text;
  const inserted = '// inserted\n';
  const afterInsert = inserted + beforeSecond;
  const q = positionOf(afterInsert, 'Q =');
  const second = language.applyChanges(uri, [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, rangeLength: 0, text: inserted },
    { range: { start: q, end: { line: q.line, character: q.character + 1 } }, text: 'PROCESS' },
  ], 6);
  assert.equal(second.value.status, 'ready');
  assert.equal(language.snapshot(uri).text, afterInsert.replace('Q =', 'PROCESS ='));

  const beforeInvalid = language.snapshot(uri);
  languageError(() => language.applyChanges(uri, [{
    text: 'valid first',
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  }, {
    text: 'bad second',
    range: { start: { line: 99, character: 0 }, end: { line: 99, character: 1 } },
  }], 7), 'invalid-position');
  assert.deepEqual(language.snapshot(uri), beforeInvalid);
  languageError(() => language.applyChanges(uri, [{
    text: 'x',
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    rangeLength: 99,
  }], 7), 'invalid-change');

  const full = language.applyChanges(uri, [{ text: 'P = STOP.' }], 7);
  assert.equal(full.kind, 'change');
  assert.equal(language.snapshot(uri).text, 'P = STOP.');
});

test('signatureHelp resolves process parameters and the active argument, including incomplete calls', () => {
  const source = 'P(X=1,Y=X+1)=STOP.\n||SYS=(P(2, 3)).';
  const language = new FspLanguageService();
  language.open(uri, source);
  const help = language.signatureHelp(uri, positionOf(source, '3)).')).value;
  assert.deepEqual(help, {
    signatures: [{
      label: 'P(X = 1, Y = X+1)',
      documentation: 'A sequential FSP process declaration.',
      parameters: [
        { label: 'X = 1', documentation: 'Parameter X = 1 of P.' },
        { label: 'Y = X+1', documentation: 'Parameter Y = X+1 of P.' },
      ],
    }],
    activeSignature: 0,
    activeParameter: 1,
  });
  assert.equal(language.signatureHelp(uri, positionOf(source, 'X=1')).value, null);

  const incomplete = 'P(X=1,Y=2)=STOP.\n||SYS=(P(2,';
  language.change(uri, incomplete, 1);
  const duringTyping = language.signatureHelp(uri, {
    line: 1,
    character: incomplete.split('\n')[1].length,
  }).value;
  assert.equal(duringTyping.signatures[0].label, 'P(X = 1, Y = 2)');
  assert.equal(duringTyping.activeParameter, 1);
  assert.equal(language.signatureHelp(uri, positionOf(incomplete, '||SYS')).value, null);
});

test('workspaceSymbols spans independent open documents and has workspace-wide freshness', () => {
  const otherUri = 'file:///workspace/other.fsp';
  const language = new FspLanguageService();
  language.open(uri, 'SHARED = LOCAL, LOCAL = (a -> LOCAL).');
  language.open(otherUri, 'SHARED = (b -> SHARED).\nOTHER = STOP.', 3);
  const result = language.workspaceSymbols('shared');
  assert.equal(result.kind, 'workspace-query');
  assert.deepEqual(result.value.map(symbol => [symbol.name, symbol.location.uri]), [
    ['SHARED', uri], ['SHARED', otherUri],
  ]);
  assert.equal(language.isCurrent(result), true);

  const local = language.workspaceSymbols('LOCAL').value;
  assert.deepEqual(local.map(symbol => [symbol.name, symbol.containerName]), [
    ['LOCAL', 'SHARED'],
  ]);
  const thirdUri = 'file:///workspace/third.fsp';
  language.open(thirdUri, 'THIRD = STOP.');
  assert.equal(language.isCurrent(result), false);
  language.close(thirdUri);
  assert.equal(language.isCurrent(result), false, 'staleness must be permanent, even if the document set later resembles the old one');
  languageError(() => language.workspaceSymbols('x', { shouldCancel: () => true }), 'cancelled');
});

test('AUT import strings resolve deterministically to open workspace documents without enabling module semantics', () => {
  const otherUri = 'file:///workspace/other.fsp';
  const source = 'import LIB = "./other.fsp"\nP = STOP.';
  const language = new FspLanguageService();
  language.open(uri, source);
  language.open(otherUri, 'Q = STOP.');
  assert.deepEqual(language.definition(uri, positionOf(source, 'other.fsp')).value, [{
    uri: otherUri,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  }]);
  assert.deepEqual(language.references(uri, positionOf(source, 'other.fsp'), true).value, []);
  const missing = 'import LIB = "./missing.fsp"\nP = STOP.';
  language.change(uri, missing, 1);
  assert.deepEqual(language.definition(uri, positionOf(missing, 'missing.fsp')).value, []);
});

function decodeSemanticTokens(data) {
  const decoded = [];
  let line = 0;
  let character = 0;
  for (let index = 0; index < data.length; index += 5) {
    const [deltaLine, deltaCharacter, length, type, modifiers] = data.slice(index, index + 5);
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaCharacter : deltaCharacter;
    decoded.push({ line, character, length, type: semanticTokensLegend.tokenTypes[type], modifiers });
  }
  return decoded;
}

test('AUT import filenames share canonical escaped URI identities across Unicode and reserved characters', () => {
  const cases = [
    ['other file.aut', 'other%20file.aut'],
    ['lib#1?.aut', 'lib%231%3F.aut'],
    ['literal%20name.aut', 'literal%2520name.aut'],
    ['münchen-😀.aut', 'm%C3%BCnchen-%F0%9F%98%80.aut'],
    ['say\\"hi.aut', 'say%22hi.aut'],
  ];
  for (const [filename, encoded] of cases) {
    const source = `import LIB = "./${filename}"\nP = STOP.`;
    const importedUri = `file:///workspace/${encoded}`;
    const language = new FspLanguageService();
    language.open(uri, source);
    language.open(importedUri, 'EXTERNAL = STOP.');
    const filenameOffset = source.indexOf(filename) + 1;
    assert.deepEqual(language.definition(uri, positionOf(source, source.slice(filenameOffset, filenameOffset + 2))).value, [{
      uri: importedUri,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    }], filename);
  }
});

test('semanticTokens full uses the standard legend and UTF-16-safe single-line ranges', () => {
  const source = 'const N = 1\n// 😀\nP(X=N) = (go -> STOP).\n/* 😀\nend */\nQ = STOP.';
  const language = new FspLanguageService();
  language.open(uri, source, 8);
  const result = language.semanticTokens(uri).value;
  assert.equal(result.data.length % 5, 0);
  assert.ok(result.resultId.includes('8'));
  const tokens = decodeSemanticTokens(result.data);
  const at = (line, character) => tokens.find(token => token.line === line && token.character === character);
  const declarationBit = 1 << semanticTokensLegend.tokenModifiers.indexOf('declaration');
  const readonlyBit = 1 << semanticTokensLegend.tokenModifiers.indexOf('readonly');
  const defaultLibraryBit = 1 << semanticTokensLegend.tokenModifiers.indexOf('defaultLibrary');

  assert.deepEqual(at(0, 0), { line: 0, character: 0, length: 5, type: 'keyword', modifiers: 0 });
  assert.deepEqual(at(0, 6), { line: 0, character: 6, length: 1, type: 'variable', modifiers: declarationBit | readonlyBit });
  assert.deepEqual(at(1, 0), { line: 1, character: 0, length: 5, type: 'comment', modifiers: 0 });
  assert.deepEqual(at(2, 0), { line: 2, character: 0, length: 1, type: 'function', modifiers: declarationBit });
  assert.deepEqual(at(2, 2), { line: 2, character: 2, length: 1, type: 'parameter', modifiers: declarationBit });
  assert.deepEqual(at(2, 4), { line: 2, character: 4, length: 1, type: 'variable', modifiers: readonlyBit });
  assert.deepEqual(at(2, 10), { line: 2, character: 10, length: 2, type: 'event', modifiers: 0 });
  assert.deepEqual(at(2, 16), { line: 2, character: 16, length: 4, type: 'enumMember', modifiers: defaultLibraryBit | readonlyBit });
  assert.deepEqual(at(3, 0), { line: 3, character: 0, length: 5, type: 'comment', modifiers: 0 });
  assert.deepEqual(at(4, 0), { line: 4, character: 0, length: 6, type: 'comment', modifiers: 0 });
  assert.deepEqual(at(5, 0), { line: 5, character: 0, length: 1, type: 'function', modifiers: declarationBit });
  for (const token of tokens) assert.ok(token.length > 0);
  for (let index = 1; index < tokens.length; index++) {
    const previous = tokens[index - 1];
    const current = tokens[index];
    assert.ok(previous.line < current.line || previous.line === current.line && previous.character + previous.length <= current.character);
  }
});

test('document and range formatting return precise non-overlapping edits and safe no-ops', () => {
  const source = 'const   N=1\nP(X=N)=(a->P|b->STOP).';
  const language = new FspLanguageService();
  language.open(uri, source, 1);
  const formatted = language.formatting(uri, {
    tabSize: 2, insertSpaces: true, trimTrailingWhitespace: true, insertFinalNewline: true,
  }).value;
  assert.equal(formatted.length, 1);
  assert.deepEqual(formatted[0].range, {
    start: { line: 0, character: 0 }, end: { line: 1, character: source.split('\n')[1].length },
  });
  const expected = 'const N = 1\nP(X = N) = (a -> P | b -> STOP).\n';
  assert.equal(applyEdits(source, formatted), expected);
  language.change(uri, expected, 2);
  assert.deepEqual(language.formatting(uri, {
    tabSize: 2, insertSpaces: true, trimTrailingWhitespace: true, insertFinalNewline: true,
  }).value, []);

  const rangedSource = 'const   N=1\nQ=STOP.';
  language.change(uri, rangedSource, 3);
  const rangeEdits = language.rangeFormatting(uri, {
    start: { line: 0, character: 0 }, end: { line: 0, character: rangedSource.split('\n')[0].length },
  }, { tabSize: 2, insertSpaces: true }).value;
  assert.equal(applyEdits(rangedSource, rangeEdits), 'const N = 1\nQ=STOP.');

  const malformed = 'P = (a -> ).';
  language.change(uri, malformed, 4);
  assert.deepEqual(language.formatting(uri, { tabSize: 2, insertSpaces: true }).value, []);
  languageError(() => language.formatting(uri, { tabSize: 0, insertSpaces: true }), 'invalid-options');
});

test('codeActions offers only diagnostic-backed, first-declaration-preserving quick fixes', () => {
  const source = 'P = (a -> P).\nP = (b -> P).\nQ = (c -> UNKNOWN).';
  const language = new FspLanguageService();
  const opened = language.open(uri, source, 1);
  const duplicate = opened.value.diagnostics.find(diagnostic => /Duplicate definition/.test(diagnostic.message));
  assert.ok(duplicate);
  const second = positionOf(source, 'P =', 2);
  const actions = language.codeActions(uri, {
    start: second, end: { line: second.line, character: second.character + 1 },
  }, { diagnostics: [duplicate], only: ['quickfix'] }).value;
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, 'quickfix');
  assert.equal(actions[0].title, "Remove duplicate declaration 'P'");
  assert.deepEqual(actions[0].diagnostics, [duplicate]);
  const fixed = applyEdits(source, actions[0].edit.changes[uri]);
  assert.equal(fixed, 'P = (a -> P).\nQ = (c -> UNKNOWN).');

  const q = positionOf(source, 'Q =');
  assert.deepEqual(language.codeActions(uri, {
    start: q, end: { line: q.line, character: q.character + 1 },
  }, { only: ['quickfix'] }).value, []);
  assert.deepEqual(language.codeActions(uri, {
    start: second, end: { line: second.line, character: second.character + 1 },
  }, { only: ['refactor'] }).value, []);
  language.change(uri, fixed, 2);
  assert.ok(language.diagnostics(uri).value.diagnostics.every(diagnostic => !/Duplicate definition/.test(diagnostic.message)));
});

test('supported AUT imports retain navigation and never offer destructive unsupported-declaration fixes', () => {
  const source = 'P = STOP.\nimport LIB = "./lib.fsp"\nQ = STOP.';
  const importedUri = 'file:///workspace/lib.fsp';
  const language = new FspLanguageService();
  const opened = language.open(uri, source);
  language.open(importedUri, 'EXTERNAL = STOP.');
  assert.deepEqual(opened.value.diagnostics, []);
  const imported = positionOf(source, 'import');
  assert.deepEqual(language.codeActions(uri, {
    start: imported, end: { line: imported.line, character: imported.character + 6 },
  }, { only: ['quickfix'] }).value, []);
  const filename = positionOf(source, 'lib.fsp');
  assert.deepEqual(language.definition(uri, filename).value, [{
    uri: importedUri,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  }]);
});

test('implicit ERROR quick fixes use real undefined-state diagnostics and fix-all drops overlapping edits', () => {
  const source = 'P = STOP.\nP = (a -> MISSING).\nQ = (b -> UNKNOWN).';
  const language = new FspLanguageService();
  language.open(uri, source);
  const unknown = positionOf(source, 'UNKNOWN');
  const actions = language.codeActions(uri, {
    start: unknown, end: { line: unknown.line, character: unknown.character + 7 },
  }, {}).value;
  const quickfix = actions.find(action => action.kind === 'quickfix');
  assert.equal(quickfix.title, 'Make the implicit ERROR state explicit');
  assert.equal(quickfix.isPreferred, true);
  assert.equal(quickfix.diagnostics[0].code, 'undefined-state');
  assert.equal(applyEdits(source, quickfix.edit.changes[uri]), 'P = STOP.\nP = (a -> MISSING).\nQ = (b -> ERROR).');
  const fixAll = actions.find(action => action.kind === 'source.fixAll.fsp');
  assert.ok(fixAll);
  assert.deepEqual(fixAll.diagnostics.map(diagnostic => diagnostic.code), ['invalid-source', 'undefined-state']);
  assert.equal(applyEdits(source, fixAll.edit.changes[uri]), 'P = STOP.\nQ = (b -> ERROR).');
});

test('source.fixAll.fsp combines only non-overlapping diagnostic-backed declaration removals', () => {
  const source = 'P = STOP.\nP = (a -> P).\nQ = STOP.\nQ = (b -> Q).\nR = (c -> R).';
  const language = new FspLanguageService();
  language.open(uri, source);
  const actions = language.codeActions(uri, {
    start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
  }, { only: ['source.fixAll.fsp'] }).value;
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, 'source.fixAll.fsp');
  assert.equal(actions[0].diagnostics.length, 2);
  assert.equal(applyEdits(source, actions[0].edit.changes[uri]), 'P = STOP.\nQ = STOP.\nR = (c -> R).');
});

test('rename is Unicode-safe, rejects malformed or colliding edits, and never crosses documents', () => {
  const otherUri = 'file:///workspace/other-rename.fsp';
  const source = '// 😀\nP = (a -> P).\n||SYS = (P).';
  const language = new FspLanguageService();
  language.open(uri, source, 1);
  language.open(otherUri, source, 1);
  const recursive = positionOf(source, 'P).');
  const renamed = language.rename(uri, recursive, 'MODEL').value;
  assert.deepEqual(Object.keys(renamed.changes), [uri]);
  assert.equal(applyEdits(source, renamed.changes[uri]), '// 😀\nMODEL = (a -> MODEL).\n||SYS = (MODEL).');
  assert.equal(applyEdits(source, language.rename(uri, recursive, 'P').value.changes[uri]), source);
  languageError(() => language.rename(uri, recursive, 'not valid'), 'invalid-options');

  const collision = 'P = STOP.\nQ = STOP.';
  language.change(uri, collision, 2);
  languageError(() => language.rename(uri, positionOf(collision, 'P ='), 'Q'), 'invalid-options');
  const malformed = 'P = (a -> ).';
  language.change(uri, malformed, 3);
  assert.equal(language.prepareRename(uri, positionOf(malformed, 'P =')).value, null);
  assert.deepEqual(language.rename(uri, positionOf(malformed, 'P ='), 'Q').value.changes[uri], []);
});

test('incremental edits count UTF-16 code units and empty updates remain versioned', () => {
  const language = new FspLanguageService();
  language.open(uri, '// 😀\nP = STOP.', 1);
  const result = language.applyChanges(uri, [{
    range: { start: { line: 0, character: 3 }, end: { line: 0, character: 5 } },
    rangeLength: 2,
    text: '🚀',
  }], 2);
  assert.equal(result.value.status, 'ready');
  assert.equal(language.snapshot(uri).text, '// 🚀\nP = STOP.');
  const empty = language.applyChanges(uri, [], 3);
  assert.equal(empty.version, 3);
  assert.equal(language.snapshot(uri).text, '// 🚀\nP = STOP.');
  languageError(() => language.applyChanges(uri, [{ range: null, text: 'bad' }], 4), 'invalid-change');
  assert.equal(language.snapshot(uri).version, 3);
});

test('signatureHelp ignores commas nested inside labels while tracking the active process argument', () => {
  const source = 'P(X=1,Y=2,Z=3)=STOP.\n||SYS=(P(#{a,b},2,3)).';
  const language = new FspLanguageService();
  language.open(uri, source);
  const help = language.signatureHelp(uri, positionOf(source, '2,3')).value;
  assert.equal(help.activeParameter, 1);
  assert.deepEqual(help.signatures[0].parameters.map(parameter => parameter.label), ['X = 1', 'Y = 2', 'Z = 3']);
});

test('new editor requests honor cancellation and stale-document protection', () => {
  const source = 'P(X=1)=S, S=(a->S).\n||SYS=(P(1)).';
  const language = new FspLanguageService();
  language.open(uri, source, 1);
  const cancel = { shouldCancel: () => true };
  const position = positionOf(source, 'S,');
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
  for (const request of [
    () => language.prepareRename(uri, position, cancel),
    () => language.rename(uri, position, 'T', cancel),
    () => language.formatting(uri, { tabSize: 2, insertSpaces: true }, cancel),
    () => language.rangeFormatting(uri, range, { tabSize: 2, insertSpaces: true }, cancel),
    () => language.codeActions(uri, range, {}, cancel),
    () => language.signatureHelp(uri, positionOf(source, '1)).'), cancel),
    () => language.semanticTokens(uri, cancel),
  ]) languageError(request, 'cancelled');

  let changed = false;
  languageError(() => language.semanticTokens(uri, {
    shouldCancel: () => {
      if (!changed) {
        changed = true;
        language.change(uri, 'NEW = STOP.', 2);
      }
      return false;
    },
  }), 'cancelled');
  assert.equal(language.snapshot(uri).text, 'NEW = STOP.');
  assert.equal(language.snapshot(uri).version, 2);
});

test('semantic tokens and formatting remain bounded and valid on malformed Unicode-containing input', () => {
  const source = 'P = (a -> ).\n/* 😀\nend */';
  const language = new FspLanguageService();
  language.open(uri, source);
  const tokens = language.semanticTokens(uri).value;
  assert.equal(tokens.data.length % 5, 0);
  assert.ok(decodeSemanticTokens(tokens.data).some(token => token.type === 'comment' && token.length === 5));
  assert.deepEqual(language.formatting(uri, { tabSize: 4, insertSpaces: false }).value, []);
  languageError(() => language.semanticTokens(uri, { shouldCancel: () => true }), 'cancelled');
});
