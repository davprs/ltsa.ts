import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';

const outputDirectory = await mkdtemp(join(tmpdir(), 'ltsa-analysis-runtime-'));
const outputFile = join(outputDirectory, 'analysis.mjs');
await build({
  entryPoints: [new URL('../web/analysis/index.ts', import.meta.url).pathname],
  outfile: outputFile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  logLevel: 'silent',
});
const {
  ANALYSIS_GRAPH_TRANSFER,
  ANALYSIS_GRAPH_TRANSFER_VERSION,
  ANALYSIS_PROTOCOL,
  ANALYSIS_PROTOCOL_VERSION,
  AnalysisClient,
  AnalysisRuntime,
  installAnalysisWorker,
} = await import(pathToFileURL(outputFile).href);
after(async () => rm(outputDirectory, { recursive: true, force: true }));

let requestCounter = 0;
const clone = value => JSON.parse(JSON.stringify(value));

function request(runtime, operation, payload = {}, overrides = {}) {
  return {
    protocol: ANALYSIS_PROTOCOL,
    version: ANALYSIS_PROTOCOL_VERSION,
    generation: runtime.generation ?? 1,
    requestId: `test-${++requestCounter}`,
    document: { uri: 'file:///fixture.fsp', version: 1 },
    target: 'P',
    operation,
    payload,
    ...overrides,
    ...(overrides.document ? { document: { ...overrides.document } } : {}),
  };
}

function call(runtime, operation, payload = {}, overrides = {}) {
  const response = runtime.handleMessage(request(runtime, operation, payload, overrides));
  assert.doesNotThrow(() => JSON.stringify(response), `${operation} response must be JSON serializable`);
  return response;
}

function value(response) {
  assert.equal(response.ok, true, JSON.stringify(response));
  return response.result;
}

function diagnostic(response, code) {
  assert.equal(response.ok, false, JSON.stringify(response));
  assert.equal(response.diagnostics[0].code, code, JSON.stringify(response));
  return response;
}

function compile(runtime, source, options = {}, overrides = {}) {
  return value(call(runtime, 'compile', { source, ...(Object.keys(options).length ? { options } : {}) }, overrides));
}

test('protocol rejects malformed versions, operations, generations, handles, and stale documents atomically', () => {
  const runtime = new AnalysisRuntime(4);
  diagnostic(runtime.handleMessage(null), 'malformed-request');
  diagnostic(call(runtime, 'compile', { source: 'P = STOP.' }, { version: 99 }), 'unsupported-protocol');
  diagnostic(call(runtime, 'not.an.operation'), 'unknown-operation');
  diagnostic(call(runtime, 'compile', { source: 'P = STOP.' }, { generation: 3 }), 'stale-generation');
  assert.equal(runtime.modelCount, 0);
  assert.equal(runtime.sessionCount, 0);

  const compiled = compile(runtime, 'P = (go -> P).');
  const modelId = compiled.model.modelId;
  assert.match(modelId, /^m4:/);
  assert.equal(compiled.composition.kind, 'completed');
  assert.equal(compiled.original.schema, 'ltsa.lts');
  diagnostic(call(runtime, 'graph.original', { modelId: 'm4:missing' }), 'unknown-model');
  diagnostic(call(runtime, 'graph.original', { modelId }, { document: { uri: 'file:///fixture.fsp', version: 2 } }), 'stale-document');
  diagnostic(call(runtime, 'graph.original', { modelId }, { target: 'OTHER' }), 'target-mismatch');
  assert.equal(value(call(runtime, 'graph.original', { modelId })).graph.id, compiled.original.id);

  const current = compile(runtime, 'P = (go -> P).', {}, {
    requestId: 'current-document', document: { uri: 'file:///fixture.fsp', version: 2 },
  });
  assert.equal(current.model.modelId !== modelId, true);
  diagnostic(call(runtime, 'graph.original', { modelId }), 'stale-document');
  diagnostic(call(runtime, 'compile', { source: 'THIS IS NOT FSP' }, {
    document: { uri: 'file:///fixture.fsp', version: 1 },
  }), 'stale-document');
  diagnostic(call(runtime, 'graph.original', { modelId: current.model.modelId }, { generation: 5 }), 'stale-generation');
  diagnostic(call(runtime, 'graph.original', { modelId: current.model.modelId }, {
    document: { uri: 'file:///fixture.fsp', version: 2 }, payload: { modelId: current.model.modelId, options: null },
  }), 'invalid-request');
  assert.equal(runtime.modelCount, 2);
  diagnostic(call(runtime, 'compile', { source: 'THIS IS NOT FSP' }, {
    document: { uri: 'file:///fixture.fsp', version: 3 },
  }), 'invalid-source');
  assert.equal(runtime.modelCount, 2, 'failed source compilation must not retain a partial model');
  diagnostic(call(runtime, 'graph.original', { modelId: current.model.modelId }, {
    document: { uri: 'file:///fixture.fsp', version: 2 },
  }), 'stale-document');

  const fresh = new AnalysisRuntime();
  diagnostic(call(fresh, 'unknown.operation', {}, { generation: 99 }), 'unknown-operation');
  compile(fresh, 'P = STOP.', {}, { generation: 7 });
  assert.equal(fresh.generation, 7, 'a malformed/unknown first request must not claim a fresh runtime');
});

test('graph transformations, every check family, witnesses, and AUT/DOT/JSON exports use exact graph identity', () => {
  const runtime = new AnalysisRuntime(1);
  const source = String.raw`
    P = (a -> Q | a -> R | spin -> P), Q = (b -> Q), R = (b -> STOP) \ {spin}.
    progress B = {b}
    assert A = <>a
  `;
  const compiled = compile(runtime, source);
  const modelId = compiled.model.modelId;
  const graph = compiled.original;
  const original = value(call(runtime, 'graph.original', { modelId })).graph;
  assert.deepEqual(original, graph);

  const minimized = value(call(runtime, 'graph.minimize', { modelId })).graph;
  const determinized = value(call(runtime, 'graph.determinize', { modelId })).graph;
  assert.equal(minimized.provenance.kind, 'minimized');
  assert.equal(minimized.provenance.source, graph.id);
  assert.equal(determinized.provenance.kind, 'determinized');
  assert.equal(determinized.provenance.source, graph.id);
  assert.deepEqual(value(call(runtime, 'graph.document', { modelId, graphId: minimized.id })).graph, minimized);
  diagnostic(call(runtime, 'graph.document', { modelId, graphId: 'g:not-present' }), 'unknown-graph');

  const safety = value(call(runtime, 'check.safety', { modelId }));
  assert.equal(safety.kind, 'violation');
  assert.equal(safety.graph, graph.id);
  const progress = value(call(runtime, 'check.progress', { modelId, graphId: minimized.id }));
  assert.equal(progress.kind, 'violation');
  assert.equal(progress.graph, minimized.id);
  const assertion = value(call(runtime, 'check.assertion', {
    modelId, assertion: 'A', options: { fairChoice: false },
  }));
  assert.equal(assertion.kind, 'violation');
  assert.equal(assertion.graph, graph.id);
  const internal = value(call(runtime, 'inspect.internalActionCycle', { modelId }));
  assert.equal(internal.kind, 'violation');
  assert.equal(internal.witness.graph, graph.id);
  const avoidance = value(call(runtime, 'inspect.actionAvoidance', { modelId, actions: ['a'] }));
  assert.equal(avoidance.kind, 'violation');
  assert.equal(avoidance.witness.graph, graph.id);

  const witness = value(call(runtime, 'witness.validate', { modelId, witness: clone(safety.witness) })).witness;
  assert.deepEqual(witness, safety.witness);
  diagnostic(call(runtime, 'witness.validate', {
    modelId, graphId: minimized.id, witness: clone(safety.witness),
  }), 'invalid-witness');

  const aut = value(call(runtime, 'export.aut', { modelId }));
  const dot = value(call(runtime, 'export.dot', { modelId }));
  const json = value(call(runtime, 'export.json', { modelId, graphId: determinized.id }));
  assert.equal(aut.format, 'aut');
  assert.ok(aut.text.startsWith(`des(${graph.initial},`));
  assert.equal(dot.format, 'dot');
  assert.ok(dot.text.includes('digraph'));
  assert.equal(json.format, 'json');
  assert.deepEqual(JSON.parse(json.text), determinized);
  assert.deepEqual(clone(minimized), minimized, 'graph results must survive a JSON round trip');
});

test('component-only and inconclusive composition retain honest graph outcomes and synchronized animation', () => {
  const source = `
    A = (ready -> work -> A | local -> A).
    B = (ready -> first -> B | ready -> second -> B).
    ||SYSTEM = (A || B).
  `;
  for (const [options, expected] of [[{ componentOnly: true }, 'component-only'], [{ maxCompositionStates: 1 }, 'inconclusive']]) {
    const runtime = new AnalysisRuntime(2);
    const compiled = compile(runtime, source, options, { target: 'SYSTEM' });
    const modelId = compiled.model.modelId;
    assert.equal(compiled.composition.kind, expected, JSON.stringify(compiled));
    assert.equal(compiled.original, null);
    assert.equal(compiled.model.components.length, 2);
    diagnostic(call(runtime, 'graph.original', { modelId }, { target: 'SYSTEM' }), 'graph-unavailable');
    const unavailable = value(call(runtime, 'check.progress', { modelId }, { target: 'SYSTEM' }));
    assert.equal(unavailable.kind, 'inconclusive');
    assert.equal(unavailable.diagnostics[0].code, 'graph-unavailable');

    const created = value(call(runtime, 'animation.create', { modelId }, { target: 'SYSTEM' }));
    assert.equal(created.kind, 'animation');
    assert.match(created.sessionId, /^s2:/);
    const eligible = value(call(runtime, 'animation.eligible', { sessionId: created.sessionId }, { target: 'SYSTEM' }));
    assert.ok(eligible.alternatives.length > 0);
    const ready = eligible.alternatives.find(alternative => alternative.action === 'ready');
    assert.ok(ready);
    const stepped = value(call(runtime, 'animation.step', {
      sessionId: created.sessionId, alternativeId: ready.id,
    }, { target: 'SYSTEM' }));
    assert.deepEqual(stepped.componentStates, ready.resultingStates);
    const backed = value(call(runtime, 'animation.back', { sessionId: created.sessionId }, { target: 'SYSTEM' }));
    assert.equal(backed.cursor, 0);
    const forwarded = value(call(runtime, 'animation.forward', { sessionId: created.sessionId }, { target: 'SYSTEM' }));
    assert.equal(forwarded.cursor, 1);

    const restored = value(call(runtime, 'animation.restore', {
      modelId, snapshot: clone(forwarded),
    }, { target: 'SYSTEM' }));
    assert.deepEqual(restored.snapshot, forwarded);
    assert.notEqual(restored.sessionId, created.sessionId);
    const originalAfterBack = value(call(runtime, 'animation.back', { sessionId: created.sessionId }, { target: 'SYSTEM' }));
    assert.equal(originalAfterBack.cursor, 0);
    assert.equal(value(call(runtime, 'animation.snapshot', { sessionId: restored.sessionId }, { target: 'SYSTEM' })).cursor, 1);

    const count = runtime.sessionCount;
    diagnostic(call(runtime, 'animation.restore', {
      modelId, snapshot: { ...clone(forwarded), componentStates: [999, 999] },
    }, { target: 'SYSTEM' }), 'invalid-snapshot');
    assert.equal(runtime.sessionCount, count, 'invalid restore must not allocate a session');
    assert.deepEqual(value(call(runtime, 'animation.reset', { sessionId: restored.sessionId }, { target: 'SYSTEM' })).history, []);
  }
});

test('traversal and animation witness loading and snapshot restoration are validated and atomic', () => {
  const runtime = new AnalysisRuntime(3);
  const compiled = compile(runtime, 'P = (long -> Q | bad -> ERROR), Q = (bad -> ERROR).');
  const modelId = compiled.model.modelId;
  const safety = value(call(runtime, 'check.safety', { modelId }));
  const created = value(call(runtime, 'traversal.create', { modelId }));
  const eligible = value(call(runtime, 'traversal.eligible', { sessionId: created.sessionId }));
  assert.deepEqual(eligible.transitions.map(edge => edge.action), ['long', 'bad']);
  diagnostic(call(runtime, 'traversal.step', { sessionId: created.sessionId, transitionId: 999999 }), 'invalid-session-step');
  assert.deepEqual(value(call(runtime, 'traversal.snapshot', { sessionId: created.sessionId })), created.snapshot);

  const loaded = value(call(runtime, 'traversal.loadWitness', {
    sessionId: created.sessionId, witness: clone(safety.witness),
  }));
  assert.deepEqual(loaded.history, safety.witness.prefix.map(edge => edge.id));
  const rejectedWitness = clone(safety.witness);
  rejectedWitness.prefix[0].to = 999999;
  diagnostic(call(runtime, 'traversal.loadWitness', {
    sessionId: created.sessionId, witness: rejectedWitness,
  }), 'invalid-witness');
  assert.deepEqual(value(call(runtime, 'traversal.snapshot', { sessionId: created.sessionId })), loaded);

  const restored = value(call(runtime, 'traversal.restore', { modelId, snapshot: clone(loaded) }));
  assert.deepEqual(restored.snapshot, loaded);
  assert.deepEqual(value(call(runtime, 'traversal.back', { sessionId: restored.sessionId })).cursor, loaded.cursor - 1);
  assert.deepEqual(value(call(runtime, 'traversal.forward', { sessionId: restored.sessionId })), loaded);
  assert.deepEqual(value(call(runtime, 'traversal.reset', { sessionId: restored.sessionId })).history, []);
  const first = value(call(runtime, 'traversal.eligible', { sessionId: restored.sessionId })).transitions[0];
  const stepped = value(call(runtime, 'traversal.step', {
    sessionId: restored.sessionId, transitionId: first.id,
  }));
  assert.equal(stepped.history.length, 1);

  diagnostic(call(runtime, 'traversal.snapshot', { sessionId: 's3:missing' }), 'unknown-session');
  value(call(runtime, 'session.dispose', { sessionId: restored.sessionId }));
  diagnostic(call(runtime, 'traversal.snapshot', { sessionId: restored.sessionId }), 'unknown-session');

  const animated = value(call(runtime, 'animation.create', { modelId }));
  const animationLoaded = value(call(runtime, 'animation.loadWitness', {
    sessionId: animated.sessionId, witness: clone(safety.witness),
  }));
  assert.deepEqual(animationLoaded.history.map(step => step.action), safety.witness.prefix.map(edge => edge.action));
  const beforeInvalid = value(call(runtime, 'animation.snapshot', { sessionId: animated.sessionId }));
  diagnostic(call(runtime, 'animation.loadWitness', {
    sessionId: animated.sessionId, witness: rejectedWitness,
  }), 'invalid-witness');
  assert.deepEqual(value(call(runtime, 'animation.snapshot', { sessionId: animated.sessionId })), beforeInvalid);
  const animationRestored = value(call(runtime, 'animation.restore', {
    modelId, snapshot: clone(beforeInvalid),
  }));
  assert.deepEqual(animationRestored.snapshot, beforeInvalid);
  value(call(runtime, 'model.dispose', { modelId }));
  assert.equal(runtime.sessionCount, 0, 'model disposal must dispose its owned sessions');
  diagnostic(call(runtime, 'animation.snapshot', { sessionId: animated.sessionId }), 'unknown-session');
});

test('compile uses only explicit immutable AUT snapshots and preserves menu metadata', () => {
  const runtime = new AnalysisRuntime();
  const source = [
    'menu RUN = {tick}',
    'animation SCENE = "scene.xml" target SYS actions {press/tick} controls {halt/tick}',
    'import I = "./imports/lib.aut"',
    '||SYS = I.',
  ].join('\n');
  const document = { uri: 'file:///workspace/main.fsp', version: 1 };
  const imports = [{ uri: 'file:///workspace/imports/lib.aut', source: 'des(0,1,1)\n(0,"tick",0)\n' }];
  const compiled = value(call(runtime, 'compile', { source, imports }, { document, target: 'SYS' }));
  assert.deepEqual(compiled.original.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'tick', to: 0 },
  ]);
  assert.deepEqual(compiled.model.menus.map(menu => menu.name), ['RUN', 'SCENE']);
  assert.equal(compiled.model.menus[1].enabled, true);
  assert.deepEqual(compiled.model.menus[1].actions, [{ from: 'press', to: 'tick' }]);
  assert.deepEqual(compiled.model.menus[1].controls, [{ from: 'halt', to: 'tick' }]);

  diagnostic(call(runtime, 'compile', { source, imports: [] }, {
    requestId: 'missing-import', document, target: 'SYS',
  }), 'invalid-source');
  diagnostic(call(runtime, 'compile', { source }, {
    requestId: 'absent-resolver', document, target: 'SYS',
  }), 'invalid-source');
  diagnostic(call(runtime, 'compile', {
    source, imports: [{ uri: imports[0].uri, source: 'not AUT' }],
  }, { requestId: 'malformed-import', document, target: 'SYS' }), 'invalid-source');
  assert.equal(runtime.modelCount, 1, 'failed imports must not retain partial models');
});

test('compile resolves canonical encoded AUT filenames without treating percent escapes as filenames', () => {
  const runtime = new AnalysisRuntime();
  const document = { uri: 'file:///workspace/main.fsp', version: 1 };
  const source = [
    'import SPACE = "./other file.aut"',
    'import RESERVED = "./lib#1?.aut"',
    'import PERCENT = "./literal%20name.aut"',
    '||SYS = (SPACE || RESERVED || PERCENT).',
  ].join('\n');
  const imports = [
    ['file:///workspace/other%20file.aut', 'space'],
    ['file:///workspace/lib%231%3F.aut', 'reserved'],
    ['file:///workspace/literal%2520name.aut', 'percent'],
  ].map(([uri, action]) => ({ uri, source: `des(0,1,1)\n(0,"${action}",0)\n` }));
  const compiled = value(call(runtime, 'compile', { source, imports }, { document, target: 'SYS' }));
  assert.deepEqual(compiled.original.alphabet, ['percent', 'reserved', 'space']);
  assert.equal(compiled.original.transitions.length, 3);
  assert.equal(runtime.modelCount, 1);
});

test('compile validates AUT snapshot containers, duplicates, and the 2 MiB boundary atomically', () => {
  const runtime = new AnalysisRuntime();
  const source = 'import I = "lib.aut"\n||SYS = I.';
  const document = { uri: 'file:///workspace/main.fsp', version: 1 };
  const valid = 'des(0,0,1)\n';
  diagnostic(call(runtime, 'compile', { source, imports: {} }, { document, target: 'SYS' }), 'invalid-request');
  diagnostic(call(runtime, 'compile', { source, imports: [{ uri: '', source: valid }] }, { document, target: 'SYS' }), 'invalid-request');
  diagnostic(call(runtime, 'compile', {
    source,
    imports: [
      { uri: 'file:///workspace/lib.aut', source: valid },
      { uri: 'file:///workspace/lib.aut', source: valid },
    ],
  }, { document, target: 'SYS' }), 'invalid-request');
  diagnostic(call(runtime, 'compile', {
    source, imports: [{ uri: 'file:///workspace/lib.aut', source: ' '.repeat(2 * 1024 * 1024 + 1) }],
  }, { document, target: 'SYS' }), 'invalid-request');
  assert.equal(runtime.modelCount, 0);

  const atBoundary = value(call(runtime, 'compile', {
    source: 'P = STOP.',
    imports: [{ uri: 'file:///workspace/unused.aut', source: 'x'.repeat(2 * 1024 * 1024) }],
  }));
  assert.equal(atBoundary.model.target, 'P');
  assert.equal(runtime.modelCount, 1);
});

class FakeWorker {
  constructor(manual = true) {
    this.runtime = new AnalysisRuntime();
    this.manual = manual;
    this.inbox = [];
    this.sent = [];
    this.terminated = false;
    this.terminateCalls = 0;
    this.onmessage = null;
    this.onerror = null;
    this.onmessageerror = null;
    this.responseTransform = null;
    this.lastResponse = null;
    this.scope = {
      onmessage: null,
      postMessage: response => {
        const transformed = this.responseTransform ? this.responseTransform(response) : response;
        this.lastResponse = transformed;
        this.onmessage?.({ data: transformed });
      },
    };
    installAnalysisWorker(this.scope, this.runtime);
  }

  postMessage(message) {
    if (this.terminated) throw new Error('Worker is terminated');
    const copied = clone(message);
    this.sent.push(copied);
    if (this.manual) this.inbox.push(copied);
    else queueMicrotask(() => this.respondNext());
  }

  respondNext(transform = response => response) {
    const message = this.inbox.shift();
    assert.ok(message, 'Fake Worker has a pending request');
    this.responseTransform = transform;
    try {
      this.scope.onmessage({ data: message });
    } finally {
      this.responseTransform = null;
    }
    return this.lastResponse;
  }

  emit(response) {
    if (!this.terminated) this.onmessage?.({ data: structuredClone(response) });
  }

  emitError(message = 'boom') {
    this.onerror?.({ message, preventDefault() {} });
  }

  terminate() {
    this.terminated = true;
    this.terminateCalls++;
  }
}

function fakeFactory(manual = true) {
  const workers = [];
  return {
    workers,
    factory() {
      const worker = new FakeWorker(manual);
      workers.push(worker);
      return worker;
    },
  };
}

const identity = (version = 1) => ({ document: { uri: 'file:///client.fsp', version }, target: 'P' });
const sourcePayload = { source: 'P = (go -> P).' };

test('AnalysisClient bounds pending work and settles cancellation exactly once while replacing only its Worker', async () => {
  const host = fakeFactory();
  const statuses = [];
  const client = new AnalysisClient(host.factory, { maxPending: 2, onStatus: status => statuses.push(status) });
  const first = client.request('compile', identity(), sourcePayload);
  const second = client.request('compile', identity(), sourcePayload);
  const full = client.request('compile', identity(), sourcePayload);
  await assert.rejects(full, error => error.code === 'queue-full');
  assert.equal(client.status.pending, 2);
  assert.equal(client.status.queued, 1);

  let firstSettlements = 0;
  let secondSettlements = 0;
  first.then(() => { firstSettlements++; }, () => { firstSettlements++; });
  second.then(() => { secondSettlements++; }, () => { secondSettlements++; });
  const firstRejected = assert.rejects(first, error => error.code === 'cancelled');
  const secondRejected = assert.rejects(second, error => error.code === 'cancelled');
  const oldWorker = host.workers[0];
  const status = client.cancel('test forced cancellation');
  await Promise.all([firstRejected, secondRejected]);
  await Promise.resolve();
  assert.equal(firstSettlements, 1);
  assert.equal(secondSettlements, 1);
  assert.equal(oldWorker.terminateCalls, 1);
  assert.equal(host.workers.length, 2);
  assert.equal(host.workers[1].terminated, false);
  assert.equal(client.generation, 2);
  assert.equal(status.state, 'ready');
  assert.equal(status.pending, 0);
  assert.ok(statuses.some(item => item.state === 'cancelling' && item.generation === 1));

  const recovery = client.request('compile', identity(), sourcePayload);
  host.workers[1].respondNext();
  const recovered = await recovery;
  assert.match(recovered.model.modelId, /^m2:/);
  const graph = client.request('graph.original', identity(), { modelId: recovered.model.modelId });
  host.workers[1].respondNext();
  assert.equal((await graph).graph.id, recovered.original.id);
  const withOptionalFields = client.request('compile', identity(2), {
    source: 'P = (spin -> P | serve -> END).\nprogress SERVE = {serve}',
  });
  host.workers[1].respondNext();
  const optionalResult = await withOptionalFields;
  assert.equal(optionalResult.model.progress[0].condition, undefined);
  assert.equal(client.status.state, 'ready');
  client.dispose();
  assert.equal(host.workers[1].terminateCalls, 1);
  assert.equal(client.status.state, 'disposed');
});

test('AnalysisClient rejects stale responses, ignores duplicates, and drops superseded queued edits', async () => {
  const host = fakeFactory();
  const client = new AnalysisClient(host.factory, { maxPending: 4 });
  const worker = host.workers[0];

  const staleGeneration = client.request('compile', identity(), sourcePayload);
  const next = client.request('compile', identity(), sourcePayload);
  worker.respondNext(response => ({ ...response, generation: response.generation - 1 }));
  await assert.rejects(staleGeneration, error => error.code === 'stale-response');
  assert.equal(worker.inbox.length, 1, 'the next request is dispatched only after the stale response settles');
  const duplicate = worker.respondNext();
  const compiled = await next;
  assert.equal(compiled.model.target, 'P');
  worker.emit(duplicate);
  await Promise.resolve();
  assert.equal(client.status.pending, 0, 'a duplicate response must not settle or enqueue work');

  const oldActive = client.request('compile', identity(2), sourcePayload);
  const superseded = client.request('compile', identity(2), sourcePayload);
  const supersededAssertion = assert.rejects(superseded, error => error.code === 'stale-document');
  const current = client.request('compile', identity(3), sourcePayload);
  await supersededAssertion;
  const oldActiveAssertion = assert.rejects(oldActive, error => error.code === 'stale-response');
  worker.respondNext();
  await oldActiveAssertion;
  worker.respondNext();
  await current;
  await assert.rejects(client.request('compile', identity(2), sourcePayload), error => error.code === 'stale-document');

  const malformed = client.request('compile', identity(3), sourcePayload);
  worker.respondNext(response => ({ ...response, version: 999 }));
  await assert.rejects(malformed, error => error.code === 'protocol-response');
  client.dispose();
});

test('AnalysisRuntime permits only resource cleanup across newer document versions', () => {
  const runtime = new AnalysisRuntime(1);
  const original = compile(runtime, 'P = (go -> P).');
  const traversal = value(call(runtime, 'traversal.create', { modelId: original.model.modelId }));
  const current = compile(runtime, 'P = (go -> P).', {}, {
    document: { uri: 'file:///fixture.fsp', version: 2 },
  });

  diagnostic(call(runtime, 'graph.original', { modelId: original.model.modelId }), 'stale-document');
  assert.equal(runtime.modelCount, 2);
  assert.equal(runtime.sessionCount, 1);

  value(call(runtime, 'session.dispose', { sessionId: traversal.sessionId }));
  assert.equal(runtime.sessionCount, 0, 'old-session cleanup must survive a later compile');
  value(call(runtime, 'model.dispose', { modelId: original.model.modelId }));
  assert.equal(runtime.modelCount, 1, 'old-model cleanup must survive a later compile');
  value(call(runtime, 'model.dispose', { modelId: current.model.modelId }, {
    document: { uri: 'file:///fixture.fsp', version: 3 },
  }));
  assert.equal(runtime.modelCount, 0, 'a newer document revision may release its older owned model');
});

test('AnalysisClient preserves disposal cleanup across newer document versions', async () => {
  const host = fakeFactory();
  const client = new AnalysisClient(host.factory, { maxPending: 4 });
  const worker = host.workers[0];
  const firstCompile = client.request('compile', identity(), sourcePayload);
  worker.respondNext();
  const first = await firstCompile;
  const secondCompile = client.request('compile', identity(), sourcePayload);
  worker.respondNext();
  const second = await secondCompile;
  assert.equal(worker.runtime.modelCount, 2);

  const firstDisposal = client.request('model.dispose', identity(), { modelId: first.model.modelId });
  const secondDisposal = client.request('model.dispose', identity(), { modelId: second.model.modelId });
  const current = client.request('compile', identity(2), sourcePayload);
  assert.equal(client.status.pending, 3, 'a newer edit must not prune queued resource cleanup');
  worker.respondNext();
  await firstDisposal;
  worker.respondNext();
  await secondDisposal;
  assert.equal(worker.runtime.modelCount, 0);
  worker.respondNext();
  const currentResult = await current;
  assert.equal(worker.runtime.modelCount, 1);
  const latestCompile = client.request('compile', identity(3), sourcePayload);
  worker.respondNext();
  const latest = await latestCompile;
  const lateDisposal = client.request('model.dispose', identity(2), { modelId: currentResult.model.modelId });
  worker.respondNext();
  await lateDisposal;
  assert.equal(worker.runtime.modelCount, 1, 'an already-newer client revision must not reject delayed cleanup');
  const latestDisposal = client.request('model.dispose', identity(3), { modelId: latest.model.modelId });
  worker.respondNext();
  await latestDisposal;
  assert.equal(worker.runtime.modelCount, 0);
  client.dispose();
});

test('AnalysisClient reports unavailable Worker failures and restart permits source-based recovery', async () => {
  const host = fakeFactory();
  const client = new AnalysisClient(host.factory, { maxPending: 2 });
  const active = client.request('compile', identity(), sourcePayload);
  const queued = client.request('compile', identity(), sourcePayload);
  const activeAssertion = assert.rejects(active, error => error.code === 'worker-error');
  const queuedAssertion = assert.rejects(queued, error => error.code === 'worker-error');
  host.workers[0].emitError('simulated failure');
  await Promise.all([activeAssertion, queuedAssertion]);
  assert.equal(client.status.state, 'unavailable');
  assert.equal(host.workers[0].terminateCalls, 1);
  await assert.rejects(client.request('compile', identity(), sourcePayload), error => error.code === 'worker-unavailable');

  client.restart('recover after failure');
  assert.equal(client.generation, 2);
  assert.equal(host.workers.length, 2);
  const recovered = client.request('compile', identity(), sourcePayload);
  host.workers[1].respondNext();
  assert.equal((await recovered).composition.kind, 'completed');
  client.dispose();
});

const graphSource = `
  P = (a -> Q | silent -> R | serve -> P),
  Q = (b -> END),
  R = (bad -> ERROR) \\ {silent}.
`;

function wireGraphs(response) {
  if (response.operation === 'compile' || response.operation === 'model.get') {
    return [
      ...response.result.model.components,
      ...(response.result.original ? [response.result.original] : []),
    ];
  }
  return [response.result.graph];
}

test('installAnalysisWorker posts versioned transferable columns without detaching registry graphs or changing exports', () => {
  const runtime = new AnalysisRuntime(9);
  const compiled = compile(runtime, graphSource);
  const modelId = compiled.model.modelId;
  const exportRequests = [
    ['export.aut', { modelId }],
    ['export.dot', { modelId }],
    ['export.json', { modelId }],
  ];
  const exportsBefore = exportRequests.map(([operation, payload]) => value(call(runtime, operation, payload)));
  const frames = [];
  const scope = {
    onmessage: null,
    postMessage(message, transfer) {
      frames.push({ message: structuredClone(message, { transfer }), transferCount: transfer.length });
    },
  };
  installAnalysisWorker(scope, runtime);

  const operations = [
    ['compile', { source: graphSource }],
    ['compile', { source: 'P = STOP.' }],
    ['model.get', { modelId }],
    ['graph.original', { modelId }],
    ['graph.document', { modelId, graphId: compiled.original.id }],
    ['graph.minimize', { modelId }],
    ['graph.determinize', { modelId }],
  ];
  for (const [operation, payload] of operations) {
    scope.onmessage({ data: request(runtime, operation, payload) });
    const frame = frames.at(-1);
    assert.equal(frame.message.ok, true, JSON.stringify(frame.message));
    const graphs = wireGraphs(frame.message);
    assert.ok(graphs.length > 0, `${operation} must retain its complete graph payload`);
    assert.equal(frame.transferCount, graphs.length * 6, `${operation} must transfer six fresh columns per graph`);
    for (const graph of graphs) {
      assert.equal(graph.transfer, ANALYSIS_GRAPH_TRANSFER);
      assert.equal(graph.transferVersion, ANALYSIS_GRAPH_TRANSFER_VERSION);
      assert.equal(graph.schema, 'ltsa.lts');
      assert.equal(graph.version, 1);
      assert.ok(graph.states instanceof Float64Array);
      assert.ok(graph.stateKinds instanceof Uint8Array);
      assert.ok(graph.transitions instanceof Float64Array);
      assert.ok(graph.from instanceof Float64Array);
      assert.ok(graph.actions instanceof Uint32Array);
      assert.ok(graph.to instanceof Float64Array);
      assert.equal(graph.states.length, graph.stateKinds.length);
      assert.equal(graph.transitions.length, graph.from.length);
      assert.equal(graph.transitions.length, graph.actions.length);
      assert.equal(graph.transitions.length, graph.to.length);
    }
  }
  assert.ok(wireGraphs(frames[1].message).every(graph => graph.transitions.length === 0),
    'zero-transition graphs must retain transferable zero-length columns');

  const exportsAfter = exportRequests.map(([operation, payload]) => value(call(runtime, operation, payload)));
  assert.deepEqual(exportsAfter, exportsBefore, 'outgoing buffer transfer must not detach or mutate Worker-owned graphs');
  assert.deepEqual(value(call(runtime, 'graph.original', { modelId })).graph, compiled.original);
});

test('AnalysisClient materializes exact full graphs, identities, pages, components, transformations, and exports from wire responses', async () => {
  const host = fakeFactory();
  const client = new AnalysisClient(host.factory);
  const worker = host.workers[0];
  const execute = async (operation, payload = {}) => {
    const pending = client.request(operation, identity(), payload);
    worker.respondNext();
    return pending;
  };
  const direct = (operation, payload = {}) => value(call(worker.runtime, operation, payload, {
    document: identity().document,
  }));

  const compiled = await execute('compile', { source: graphSource });
  const modelId = compiled.model.modelId;
  assert.ok(compiled.model.components.length > 0, 'the compile regression must exercise component graph columns');
  assert.deepEqual(compiled, direct('model.get', { modelId }), 'the complete semantic compile result must round trip');
  assert.deepEqual(await execute('model.get', { modelId }), direct('model.get', { modelId }));
  const expected = direct('graph.original', { modelId }).graph;
  const middle = Math.floor(expected.transitions.length / 2);
  assert.deepEqual(compiled.original.transitions.slice(0, 1), expected.transitions.slice(0, 1));
  assert.deepEqual(compiled.original.transitions.slice(middle, middle + 1), expected.transitions.slice(middle, middle + 1));
  assert.deepEqual(compiled.original.transitions.slice(-1), expected.transitions.slice(-1));
  assert.ok(compiled.original.transitions.some(edge => edge.action === 'tau'), 'hidden actions must survive as tau');
  assert.equal(compiled.original.alphabet.includes('tau'), false, 'tau need not be invented in the visible alphabet');

  for (const operation of ['graph.original', 'graph.minimize', 'graph.determinize']) {
    const result = await execute(operation, { modelId });
    const expectedGraph = direct('graph.document', { modelId, graphId: result.graph.id, provenance: result.graph.provenance }).graph;
    assert.deepEqual(result.graph, expectedGraph, `${operation} must preserve every semantic row and its identity/provenance`);
    const documented = await execute('graph.document', {
      modelId, graphId: result.graph.id, provenance: result.graph.provenance,
    });
    assert.deepEqual(documented.graph, result.graph);
  }

  for (const operation of ['export.aut', 'export.dot', 'export.json']) {
    const result = await execute(operation, { modelId });
    assert.deepEqual(result, direct(operation, { modelId }), `${operation} must remain byte-equivalent to the registry export`);
  }
  client.dispose();
});

test('public Worker/client graph transfer preserves sparse safe IDs, state kinds, tau, Unicode, and alphabet-only actions', async () => {
  const graph = {
    schema: 'ltsa.lts',
    version: 1,
    id: 'g:sparse-fixture',
    name: '稀疏🚀',
    provenance: { kind: 'original', target: 'P' },
    initial: Number.MAX_SAFE_INTEGER,
    alphabet: ['雪☃', 'alphabet-only'],
    states: [
      { id: 0, kind: 'normal' },
      { id: 2 ** 32, kind: 'end' },
      { id: Number.MAX_SAFE_INTEGER, kind: 'error' },
    ],
    transitions: [
      { id: 7, from: Number.MAX_SAFE_INTEGER, action: 'tau', to: 0 },
      { id: 2 ** 32 + 101, from: 0, action: '雪☃', to: 2 ** 32 },
    ],
  };
  const before = structuredClone(graph);
  const fakeRuntime = {
    handleMessage(message) {
      return {
        protocol: message.protocol,
        version: message.version,
        generation: message.generation,
        requestId: message.requestId,
        document: message.document,
        target: message.target,
        operation: message.operation,
        ok: true,
        result: { graph },
      };
    },
  };
  const worker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message) { scope.onmessage({ data: structuredClone(message) }); },
    terminate() {},
  };
  let outgoingGraph;
  const scope = {
    onmessage: null,
    postMessage(message, transfer) {
      outgoingGraph = structuredClone(message.result.graph);
      worker.onmessage?.({ data: structuredClone(message, { transfer }) });
    },
  };
  installAnalysisWorker(scope, fakeRuntime);
  const client = new AnalysisClient(() => worker);
  const result = await client.request('graph.original', identity(), { modelId: 'scripted' });
  assert.equal(outgoingGraph.transfer, ANALYSIS_GRAPH_TRANSFER);
  assert.equal(outgoingGraph.transferVersion, ANALYSIS_GRAPH_TRANSFER_VERSION);
  assert.ok(outgoingGraph.states instanceof Float64Array);
  assert.deepEqual(result.graph, before);
  assert.deepEqual(graph, before, 'wire encoding must be read-only even when its outgoing buffers detach');
  client.dispose();
});

const yieldingSource = `const LAST = 4095
range N = 0..LAST
P = S[0],
S[i:N] = (step -> S[i] | when i < LAST next -> S[i+1]).`;

test('AnalysisClient ignores duplicate responses across yields and dispatches queued work only after complete decoding', async () => {
  const host = fakeFactory();
  let yields = 0;
  const client = new AnalysisClient(host.factory, {
    yieldControl: async () => {
      yields++;
      await new Promise(resolve => setTimeout(resolve, 5));
    },
  });
  const worker = host.workers[0];
  const first = client.request('compile', identity(), { source: yieldingSource });
  const queued = client.request('compile', identity(), sourcePayload);
  const wire = worker.respondNext();
  assert.ok(yields > 0, 'a graph larger than one decode batch must yield');
  assert.equal(worker.inbox.length, 0, 'the queued request must wait for the active decode');
  worker.emit(wire);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.status.pending, 2, 'a duplicate response must not settle decoding or dispatch queued work');
  const compiled = await first;
  assert.ok(yields <= 14, `timer waiting must not count as decode work (${yields} yields)`);
  assert.equal(compiled.original.states.length, 4096);
  assert.equal(compiled.original.transitions.length, 8191);
  assert.equal(worker.inbox.length, 1, 'settling the completed decode dispatches exactly one queued request');
  worker.respondNext();
  await queued;
  assert.equal(client.status.pending, 0);
  client.dispose();
});

test('AnalysisClient rejects a newly stale document after a decode yield and then settles the current revision', async () => {
  const host = fakeFactory();
  let releaseFirstYield;
  let yields = 0;
  const client = new AnalysisClient(host.factory, {
    yieldControl: () => {
      yields++;
      if (yields === 1) return new Promise(resolve => { releaseFirstYield = resolve; });
      return new Promise(resolve => setImmediate(resolve));
    },
  });
  const worker = host.workers[0];
  const old = client.request('compile', identity(1), { source: yieldingSource });
  worker.respondNext();
  assert.ok(releaseFirstYield, 'the old response must be suspended in incremental decoding');
  const current = client.request('compile', identity(2), sourcePayload);
  assert.equal(worker.inbox.length, 0);
  releaseFirstYield();
  await assert.rejects(old, error => error.code === 'stale-response');
  assert.equal(worker.inbox.length, 1, 'the current revision starts only after the stale active request settles');
  worker.respondNext();
  const result = await current;
  assert.equal(result.original.states.length, 1);
  assert.equal(client.status.pending, 0);
  client.dispose();
});

test('AnalysisClient cancellation, restart, and disposal invalidate yielded decodes without late settlement', async t => {
  for (const [action, code] of [
    ['cancel', 'cancelled'],
    ['restart', 'worker-restarted'],
    ['dispose', 'client-disposed'],
  ]) {
    await t.test(action, async () => {
      const host = fakeFactory();
      const yields = [];
      const client = new AnalysisClient(host.factory, {
        yieldControl: () => new Promise(resolve => yields.push(resolve)),
      });
      const worker = host.workers[0];
      const active = client.request('compile', identity(), { source: yieldingSource });
      const queued = client.request('compile', identity(), sourcePayload);
      let settlements = 0;
      active.then(() => { settlements++; }, () => { settlements++; });
      queued.then(() => { settlements++; }, () => { settlements++; });
      const wire = worker.respondNext();
      assert.ok(yields.length > 0);
      worker.emit(wire);
      assert.equal(worker.inbox.length, 0, 'a duplicate during decoding must not release the queue');
      const activeAssertion = assert.rejects(active, error => error.code === code);
      const queuedAssertion = assert.rejects(queued, error => error.code === code);
      client[action]('invalidate an active graph decode');
      await Promise.all([activeAssertion, queuedAssertion]);
      for (const release of yields.splice(0)) release();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(settlements, 2, 'late decode continuations must not settle either request again');
      assert.equal(client.status.pending, 0);
      assert.equal(host.workers[0].terminateCalls, 1);
      if (action !== 'dispose') client.dispose();
    });
  }
});

test('AnalysisClient rejects malformed, inconsistent, invalid, and detached graph columns without partial graphs', async t => {
  const cases = [
    ['unsupported transfer version', graph => { graph.transferVersion++; }],
    ['mismatched state columns', graph => { graph.stateKinds = new Uint8Array(0); }],
    ['mismatched transition columns', graph => { graph.from = new Float64Array(0); }],
    ['invalid state kind', graph => { graph.stateKinds[0] = 255; }],
    ['non-finite state id', graph => { graph.states[0] = Number.NaN; }],
    ['duplicate state id', graph => { graph.states[1] = graph.states[0]; }],
    ['duplicate transition id', graph => { graph.transitions[1] = graph.transitions[0]; }],
    ['invalid transition endpoint', graph => { graph.to[0] = 999999; }],
    ['invalid action index', graph => { graph.actions[0] = 0xffffffff; }],
    ['duplicate action dictionary entries', graph => { graph.actionLabels = [graph.actionLabels[0], graph.actionLabels[0]]; }],
    ['detached state buffer', graph => {
      structuredClone(graph.states.buffer, { transfer: [graph.states.buffer] });
    }],
  ];
  for (const [name, corrupt] of cases) {
    await t.test(name, async () => {
      const host = fakeFactory();
      const client = new AnalysisClient(host.factory);
      const pending = client.request('compile', identity(), { source: graphSource });
      host.workers[0].respondNext(response => {
        corrupt(response.result.original);
        return response;
      });
      await assert.rejects(pending, error => error.code === 'protocol-response');
      assert.equal(client.status.state, 'ready');
      assert.equal(client.status.pending, 0);
      client.dispose();
    });
  }
});
