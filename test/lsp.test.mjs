import assert from 'node:assert/strict';
import test from 'node:test';
import { createConnection } from 'vscode-languageserver/node';
import {
  createFspLanguageServer, createInMemoryMessageTransport, fspConnectionOptions,
} from '../dist/lsp/index.js';

const ErrorCodes = {
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  ServerNotInitialized: -32002,
  RequestFailed: -32803,
  ContentModified: -32801,
  RequestCancelled: -32800,
};

function turn() {
  return new Promise(resolve => setImmediate(resolve));
}

class Harness {
  constructor(options = {}) {
    this.transport = createInMemoryMessageTransport();
    this.errors = [];
    this.exits = [];
    this.connection = createConnection(this.transport.reader, this.transport.writer, fspConnectionOptions);
    this.server = createFspLanguageServer(this.connection, {
      ...options,
      onError: error => {
        this.errors.push(error);
        options.onError?.(error);
      },
      onExit: shutdown => {
        this.exits.push(shutdown);
        options.onExit?.(shutdown);
      },
    });
    this.server.listen();
    this.nextId = 1;
  }

  get messages() {
    return this.transport.messages;
  }

  receive(message) {
    this.transport.receive({ jsonrpc: '2.0', ...message });
  }

  sendRequest(method, params, id = this.nextId++) {
    this.receive({ id, method, ...(arguments.length > 1 ? { params } : {}) });
    return id;
  }

  notify(method, params) {
    this.receive({ method, ...(arguments.length > 1 ? { params } : {}) });
  }

  async settle(turns = 5) {
    for (let index = 0; index < turns; index++) await turn();
  }

  async waitFor(find, description) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const found = find();
      if (found) return found;
      await turn();
    }
    assert.fail(`Timed out waiting for ${description}; messages: ${JSON.stringify(this.messages)}`);
  }

  response(id) {
    return this.waitFor(
      () => this.messages.find(message => message.id === id && ('result' in message || 'error' in message)),
      `response ${id}`,
    );
  }

  async request(method, params) {
    const id = this.sendRequest(method, params, this.nextId++);
    return this.response(id);
  }

  publication(uri, version) {
    return this.waitFor(() => this.messages.find(message =>
      message.method === 'textDocument/publishDiagnostics'
      && message.params.uri === uri && message.params.version === version),
    `diagnostics for ${uri}@${version}`);
  }

  async initialize() {
    const response = await this.request('initialize', { processId: null, rootUri: null, capabilities: {} });
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    this.notify('initialized', {});
    await this.settle();
    this.transport.clear();
    return response.result;
  }

  async open(uri, text, version = 1) {
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'fsp', version, text } });
    return this.publication(uri, version);
  }

  async change(uri, text, version) {
    this.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
    return this.publication(uri, version);
  }

  dispose() {
    this.server.dispose();
    this.connection.dispose();
  }
}

function document(uri = 'file:///fixture.fsp') {
  return { textDocument: { uri } };
}

function at(line, character) {
  return { line, character };
}

function positionIn(source, needle) {
  const offset = source.indexOf(needle);
  assert.notEqual(offset, -1, `Missing ${needle}`);
  return at(source.slice(0, offset).split('\n').length - 1, offset - source.lastIndexOf('\n', offset - 1) - 1);
}

test('lifecycle gates requests and capabilities advertise only implemented features', async t => {
  const harness = new Harness();
  t.after(() => harness.dispose());
  const uri = 'file:///early.fsp';

  const early = await harness.request('textDocument/hover', { ...document(uri), position: at(0, 0) });
  assert.equal(early.error.code, ErrorCodes.ServerNotInitialized);
  assert.equal(early.error.data.reason, 'server-not-initialized');

  const earlyShutdown = await harness.request('shutdown');
  assert.equal(earlyShutdown.error.code, ErrorCodes.ServerNotInitialized);

  harness.notify('initialized', {});
  await harness.settle();
  assert.equal(harness.server.receivedInitialized, false);

  const initialized = await harness.initialize();
  assert.deepEqual(initialized.capabilities, {
    positionEncoding: 'utf-16',
    textDocumentSync: { openClose: true, change: 2 },
    completionProvider: { triggerCharacters: ['.', '[', '{'] },
    hoverProvider: true,
    definitionProvider: true,
    referencesProvider: true,
    documentSymbolProvider: true,
    signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [','] },
    renameProvider: { prepareProvider: true },
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    codeActionProvider: { codeActionKinds: ['quickfix', 'source.fixAll.fsp'] },
    workspaceSymbolProvider: true,
    semanticTokensProvider: {
      legend: {
        tokenTypes: ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator'],
        tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'],
      },
      full: true,
      range: false,
    },
  });
  assert.equal(harness.server.receivedInitialized, true);

  const duplicate = await harness.request('initialize', { processId: null, capabilities: {} });
  assert.equal(duplicate.error.code, ErrorCodes.InvalidRequest);
  assert.equal(duplicate.error.data.reason, 'already-initialized');

  const unsupported = await harness.request('textDocument/declaration', { ...document(uri), position: at(0, 0) });
  assert.equal(unsupported.error.code, ErrorCodes.MethodNotFound);
  assert.equal(unsupported.error.data.method, 'textDocument/declaration');

  harness.receive({ id: 900, method: 42, params: {} });
  const malformed = await harness.response(900);
  assert.equal(malformed.error.code, ErrorCodes.InvalidRequest);
  assert.equal(malformed.error.data.reason, 'invalid-request');

  harness.receive({ id: 901, params: {} });
  const missingMethod = await harness.response(901);
  assert.equal(missingMethod.error.code, ErrorCodes.InvalidRequest);

  // Invalid notifications are ignored, not executed and not given a response.
  harness.receive({
    jsonrpc: '1.0', method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'fsp', version: 1, text: 'P = STOP.' } },
  });
  harness.receive({ jsonrpc: '1.0', method: 'exit' });
  await harness.settle();
  assert.equal(harness.server.currentPhase, 'ready');
  const ignoredOpen = await harness.request('textDocument/documentSymbol', document(uri));
  assert.equal(ignoredOpen.error.data.code, 'document-not-open');

  const missingParamsId = harness.sendRequest('textDocument/hover');
  const missingParams = await harness.response(missingParamsId);
  assert.equal(missingParams.error.code, ErrorCodes.InvalidParams);

  const invalidParams = await harness.request('textDocument/documentSymbol', {});
  assert.equal(invalidParams.error.code, ErrorCodes.InvalidParams);
  assert.equal(invalidParams.error.data.reason, 'invalid-params');

  const shutdown = await harness.request('shutdown');
  assert.equal(shutdown.result, null);
  const afterShutdown = await harness.request('textDocument/documentSymbol', document(uri));
  assert.equal(afterShutdown.error.code, ErrorCodes.InvalidRequest);
  assert.equal(afterShutdown.error.data.reason, 'server-shutdown');
  const secondShutdown = await harness.request('shutdown');
  assert.equal(secondShutdown.error.code, ErrorCodes.InvalidRequest);
});

test('full and incremental sync keep independent versions, UTF-16 ranges, navigation, and close/reopen incarnations', async t => {
  const harness = new Harness();
  t.after(() => harness.dispose());
  await harness.initialize();
  const first = 'file:///first.fsp';
  const second = 'file:///second.fsp';
  const source = '// 😀\r\nP = (a -> MISSING).\nQ = (b -> Q).\r\n';

  const opened = await harness.open(first, source, 7);
  assert.equal(opened.params.version, 7);
  assert.equal(opened.params.diagnostics.length, 1);
  assert.deepEqual(opened.params.diagnostics[0].range, {
    start: at(1, 10), end: at(1, 17),
  });
  assert.equal(opened.params.diagnostics[0].severity, 2);
  assert.equal(opened.params.diagnostics[0].source, 'fsp');
  assert.deepEqual(opened.params.diagnostics[0].data, { status: 'ready' });

  const otherOpened = await harness.open(second, 'P = (other -> P).', 3);
  assert.deepEqual(otherOpened.params.diagnostics, []);

  const definition = await harness.request('textDocument/definition', {
    textDocument: { uri: first }, position: at(2, 10),
  });
  assert.deepEqual(definition.result, [{
    uri: first, range: { start: at(2, 0), end: at(2, 1) },
  }]);

  const hover = await harness.request('textDocument/hover', {
    textDocument: { uri: first }, position: at(2, 10),
  });
  assert.match(hover.result.contents.value, /state Q/);
  assert.deepEqual(hover.result.range, { start: at(2, 10), end: at(2, 11) });

  const references = await harness.request('textDocument/references', {
    textDocument: { uri: first }, position: at(2, 10), context: { includeDeclaration: true },
  });
  assert.equal(references.result.length, 2);
  const withoutDeclaration = await harness.request('textDocument/references', {
    textDocument: { uri: first }, position: at(2, 10), context: { includeDeclaration: false },
  });
  assert.equal(withoutDeclaration.result.length, 1);

  const symbols = await harness.request('textDocument/documentSymbol', document(first));
  assert.deepEqual(symbols.result.map(symbol => symbol.name), ['P', 'Q']);
  assert.ok(symbols.result.every(symbol => typeof symbol.kind === 'number'));

  // A range-bearing incremental edit is applied atomically using UTF-16 coordinates.
  harness.notify('textDocument/didChange', {
    textDocument: { uri: first, version: 8 },
    contentChanges: [{ range: { start: at(0, 0), end: at(0, 1) }, rangeLength: 1, text: 'P' }],
  });
  await harness.publication(first, 8);
  assert.equal(harness.server.language.snapshot(first).version, 8);
  assert.match(harness.server.language.snapshot(first).text, /^P\/ 😀/);

  // Invalid ranges never consume a version or partially change either document.
  harness.notify('textDocument/didChange', {
    textDocument: { uri: first, version: 9 },
    contentChanges: [{ range: { start: at(99, 0), end: at(99, 1) }, text: 'bad' }],
  });
  await harness.settle();
  assert.equal(harness.server.language.snapshot(first).version, 8);
  assert.equal(harness.errors.at(-1).code, 'invalid-position');

  // Document B has its own lower version sequence.
  const changed = await harness.change(first, source.replace('MISSING', 'UNKNOWN'), 9);
  assert.match(changed.params.diagnostics[0].message, /UNKNOWN/);
  const otherChanged = await harness.change(second, 'P = (newName -> P).', 4);
  assert.equal(otherChanged.params.version, 4);
  assert.deepEqual(otherChanged.params.diagnostics, []);

  harness.notify('textDocument/didClose', { textDocument: { uri: second } });
  const closed = await harness.publication(second, 4);
  assert.deepEqual(closed.params.diagnostics, []);
  const closedHover = await harness.request('textDocument/hover', {
    textDocument: { uri: second }, position: at(0, 0),
  });
  assert.equal(closedHover.error.code, ErrorCodes.InvalidParams);
  assert.equal(closedHover.error.data.code, 'document-not-open');

  // Reopening may restart the client version sequence but is a new language incarnation.
  const reopened = await harness.open(second, 'P = (reopened -> P).', 0);
  assert.equal(reopened.params.version, 0);
  assert.deepEqual(reopened.params.diagnostics, []);
  assert.notEqual(
    harness.server.language.snapshot(first).incarnation,
    harness.server.language.snapshot(second).incarnation,
  );
});

test('completion, hover, definition, references, and document symbols map to LSP values', async t => {
  const harness = new Harness();
  t.after(() => harness.dispose());
  await harness.initialize();
  const uri = 'file:///features.fsp';
  const source = 'const N = 1\nP = (a -> P).\n||SYS = (P).\nQ = (b -> Q).';
  await harness.open(uri, source, 1);

  const hover = await harness.request('textDocument/hover', {
    textDocument: { uri }, position: at(2, 9),
  });
  assert.equal(hover.result.contents.kind, 'markdown');
  assert.match(hover.result.contents.value, /process P/);

  const definition = await harness.request('textDocument/definition', {
    textDocument: { uri }, position: at(2, 9),
  });
  assert.deepEqual(definition.result.map(location => location.range.start), [at(1, 0)]);

  const references = await harness.request('textDocument/references', {
    textDocument: { uri }, position: at(2, 9), context: { includeDeclaration: true },
  });
  assert.equal(references.result.length, 2);
  assert.ok(references.result.every(location => location.uri === uri));

  const symbols = await harness.request('textDocument/documentSymbol', document(uri));
  assert.deepEqual(symbols.result.map(symbol => symbol.name), ['N', 'P', 'SYS', 'Q']);
  assert.equal(symbols.result[0].kind, 14);
  assert.ok(symbols.result[1].range && symbols.result[1].selectionRange);

  await harness.change(uri, `${source}\nR = (`, 2);
  const completion = await harness.request('textDocument/completion', {
    textDocument: { uri }, position: at(4, 5),
  });
  const labels = completion.result.map(item => item.label);
  for (const expected of ['when', 'a', 'b']) assert.ok(labels.includes(expected), expected);
  assert.ok(completion.result.every(item => item.insertTextFormat === 1));
  assert.ok(completion.result.every(item => typeof item.kind === 'number'));
});

test('advanced editing, symbols, signatures, semantic tokens, and code actions use versioned LSP results', async t => {
  const harness = new Harness();
  t.after(() => harness.dispose());
  await harness.initialize();
  const uri = 'file:///advanced.fsp';
  const other = 'file:///advanced-other.fsp';
  const source = 'const   N=1\nP(X=N,Y=2)=S,\nS=(a->S|b->STOP).\n||SYS=(P(2, 3)).\nQ=(c->MISSING).';
  await harness.open(uri, source, 4);
  await harness.open(other, 'SHARED = (other -> SHARED).', 2);

  const signature = await harness.request('textDocument/signatureHelp', {
    textDocument: { uri }, position: positionIn(source, '3)).'),
  });
  assert.equal(signature.error, undefined, JSON.stringify(signature.error));
  assert.equal(signature.result.signatures[0].label, 'P(X = N, Y = 2)');
  assert.equal(signature.result.activeParameter, 1);

  const prepared = await harness.request('textDocument/prepareRename', {
    textDocument: { uri }, position: positionIn(source, 'S,'),
  });
  assert.equal(prepared.result.placeholder, 'S');
  const renamed = await harness.request('textDocument/rename', {
    textDocument: { uri }, position: positionIn(source, 'S,'), newName: 'READY',
  });
  assert.equal(renamed.result.changes[uri].length, 3);

  const formatted = await harness.request('textDocument/formatting', {
    textDocument: { uri }, options: { tabSize: 2, insertSpaces: true, insertFinalNewline: true },
  });
  assert.equal(formatted.result.length, 1);
  assert.match(formatted.result[0].newText, /^const N = 1\nP\(X = N, Y = 2\) = S,/);
  const rangeFormatted = await harness.request('textDocument/rangeFormatting', {
    textDocument: { uri },
    range: { start: at(0, 0), end: at(0, source.split('\n')[0].length) },
    options: { tabSize: 4, insertSpaces: false },
  });
  assert.equal(rangeFormatted.result[0].newText, 'const N = 1');

  const symbols = await harness.request('workspace/symbol', { query: 'shared' });
  assert.deepEqual(symbols.result.map(symbol => [symbol.name, symbol.location.uri]), [['SHARED', other]]);
  const tokens = await harness.request('textDocument/semanticTokens/full', document(uri));
  assert.ok(tokens.result.data.length > 0);
  assert.equal(tokens.result.data.length % 5, 0);
  assert.match(tokens.result.resultId, /:4$/);

  const actions = await harness.request('textDocument/codeAction', {
    textDocument: { uri },
    range: { start: positionIn(source, 'MISSING'), end: positionIn(source, 'MISSING') },
    context: { diagnostics: [], triggerKind: 1 },
  });
  assert.equal(actions.error, undefined, JSON.stringify(actions.error));
  const quickfix = actions.result.find(action => action.kind === 'quickfix');
  assert.equal(quickfix.title, 'Make the implicit ERROR state explicit');
  assert.equal(quickfix.edit.changes[uri][0].newText, 'ERROR');
  assert.equal(quickfix.diagnostics[0].code, 'undefined-state');
  assert.ok(actions.result.some(action => action.kind === 'source.fixAll.fsp'));

  // Multiple incremental edits are interpreted sequentially against the same original version.
  harness.notify('textDocument/didChange', {
    textDocument: { uri, version: 5 },
    contentChanges: [
      { range: { start: at(0, 0), end: at(0, 0) }, rangeLength: 0, text: '// 😀\n' },
      { range: { start: at(5, 0), end: at(5, 1) }, rangeLength: 1, text: 'PROCESS' },
    ],
  });
  await harness.publication(uri, 5);
  assert.match(harness.server.language.snapshot(uri).text, /^\/\/ 😀\n/);
  assert.match(harness.server.language.snapshot(uri).text, /\nPROCESS=/);
});

test('unavailable analysis is published with version and status and fails feature requests explicitly', async t => {
  const harness = new Harness({ analysisOptions: { maxSteps: 0 } });
  t.after(() => harness.dispose());
  await harness.initialize();
  const uri = 'file:///limited.fsp';
  const publication = await harness.open(uri, 'P = (a -> P).', 11);
  assert.equal(publication.params.version, 11);
  assert.equal(publication.params.diagnostics.length, 1);
  assert.equal(publication.params.diagnostics[0].code, 'search-limit');
  assert.deepEqual(publication.params.diagnostics[0].data, { status: 'unavailable' });

  const hover = await harness.request('textDocument/hover', {
    textDocument: { uri }, position: at(0, 0),
  });
  assert.equal(hover.error.code, ErrorCodes.RequestFailed);
  assert.equal(hover.error.data.reason, 'analysis-unavailable');
  assert.equal(hover.error.data.status, 'unavailable');
  assert.equal(hover.error.data.version, 11);
});

test('cancellation produces exactly one response and does not poison later requests', async t => {
  const harness = new Harness();
  t.after(() => harness.dispose());
  await harness.initialize();
  const uri = 'file:///cancel.fsp';
  await harness.open(uri, 'P = (a -> P).', 1);

  const id = harness.sendRequest('textDocument/hover', {
    textDocument: { uri }, position: at(0, 10),
  });
  harness.notify('$/cancelRequest', { id });
  const cancelled = await harness.response(id);
  assert.equal(cancelled.error.code, ErrorCodes.RequestCancelled);
  assert.equal(cancelled.error.data.reason, 'request-cancelled');
  await harness.settle(10);
  assert.equal(harness.messages.filter(message => message.id === id).length, 1);

  const later = await harness.request('textDocument/hover', {
    textDocument: { uri }, position: at(0, 10),
  });
  assert.match(later.result.contents.value, /state P/);
});

test('stale queries and publications are suppressed without cross-document interference', async t => {
  // A macrotask seam lets queued transport changes overtake a request, as a real host scheduler may.
  const harness = new Harness({ requestYield: () => turn() });
  t.after(() => harness.dispose());
  await harness.initialize();
  const first = 'file:///stale-a.fsp';
  const second = 'file:///stale-b.fsp';
  await harness.open(first, 'P = (a -> P).', 1);
  await harness.open(second, 'P = (b -> P).', 1);
  harness.transport.clear();

  // Changing B must not invalidate a query for A.
  const independentId = harness.sendRequest('textDocument/hover', {
    textDocument: { uri: first }, position: at(0, 10),
  });
  harness.notify('textDocument/didChange', {
    textDocument: { uri: second, version: 2 }, contentChanges: [{ text: 'P = (changed -> P).' }],
  });
  const independent = await harness.response(independentId);
  assert.equal(independent.error, undefined, JSON.stringify(independent.error));
  assert.match(independent.result.contents.value, /state P/);
  await harness.publication(second, 2);

  const staleId = harness.sendRequest('textDocument/hover', {
    textDocument: { uri: first }, position: at(0, 10),
  });
  harness.notify('textDocument/didChange', {
    textDocument: { uri: first, version: 2 }, contentChanges: [{ text: 'P = (current -> P).' }],
  });
  const stale = await harness.response(staleId);
  assert.equal(stale.error.code, ErrorCodes.ContentModified);
  assert.equal(stale.error.data.version, 1);
  assert.equal(stale.error.data.uri, first);
  await harness.publication(first, 2);
  await harness.settle(10);
  assert.equal(harness.messages.filter(message => message.id === staleId).length, 1);

  // Direct handler access models same-turn host updates: only the current version may publish.
  const coalesced = 'file:///coalesced.fsp';
  const opened = harness.server.didOpen({
    textDocument: { uri: coalesced, languageId: 'fsp', version: 1, text: 'P = (old -> MISSING).' },
  });
  const changed = harness.server.didChange({
    textDocument: { uri: coalesced, version: 2 }, contentChanges: [{ text: 'P = (new -> P).' }],
  });
  await Promise.all([opened, changed]);
  const publications = harness.messages.filter(message =>
    message.method === 'textDocument/publishDiagnostics' && message.params.uri === coalesced);
  assert.equal(publications.length, 1);
  assert.equal(publications[0].params.version, 2);
  assert.deepEqual(publications[0].params.diagnostics, []);
});

test('exit records shutdown ordering and disposes language state', async t => {
  const withoutShutdown = new Harness();
  t.after(() => withoutShutdown.dispose());
  await withoutShutdown.initialize();
  const originalExit = process.exit;
  process.exit = () => {};
  try {
    withoutShutdown.notify('exit');
    await withoutShutdown.settle();
  } finally {
    process.exit = originalExit;
  }
  assert.deepEqual(withoutShutdown.exits, [false]);
  assert.equal(withoutShutdown.server.currentPhase, 'exited');
  assert.throws(
    () => withoutShutdown.server.initialize({ processId: null, capabilities: {} }),
    error => error.code === ErrorCodes.InvalidRequest && error.data.reason === 'already-initialized',
  );

  const withShutdown = new Harness();
  t.after(() => withShutdown.dispose());
  await withShutdown.initialize();
  const shutdown = await withShutdown.request('shutdown');
  assert.equal(shutdown.result, null);
  process.exit = () => {};
  try {
    withShutdown.notify('exit');
    await withShutdown.settle();
  } finally {
    process.exit = originalExit;
  }
  assert.deepEqual(withShutdown.exits, [true]);
  assert.equal(withShutdown.server.currentPhase, 'exited');
});
