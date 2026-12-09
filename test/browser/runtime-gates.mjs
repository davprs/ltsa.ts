import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  ADR_GATES,
  assertNoRequestsDuring,
  assertRealWorkers,
  benchmarkDiagnostics,
  benchmarkReportProvenance,
  clickControl,
  compileModel,
  downloadControl,
  independentGraphIdentity,
  importSource,
  runCheck,
  selectInspector,
  setSource,
  sourceText,
  summarize,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

function processFixture(processCount, requiredBytes) {
  const suffix = String(processCount - 1).padStart(4, '0');
  const body = [
    ...Array.from({ length: processCount }, (_, index) => {
      const name = `P${String(index).padStart(4, '0')}`;
      return `${name} = (a${String(index).padStart(4, '0')} -> ${name}).`;
    }),
    `||SYSTEM = (P${suffix}).`,
  ].join('\n');
  const prefix = '// 0\n';
  const padding = requiredBytes ? requiredBytes - new TextEncoder().encode(prefix + body).byteLength : 0;
  assert.ok(padding >= 0, 'the large fixture body exceeds its required byte budget');
  const source = `// 0${'x'.repeat(padding)}\n${body}`;
  const reference = `P${suffix}`;
  return {
    source,
    reference,
    position: { line: processCount + 1, character: '||SYSTEM = ('.length + 1 },
  };
}

async function measureLanguageOperations(page, fixture) {
  return page.evaluate(async config => {
    const worker = window.__acceptanceWorkerInstances.find(candidate =>
      candidate.__acceptanceRecord.active && candidate.__acceptanceRecord.kind === 'language');
    if (!worker) throw new Error('No live production language Worker');
    const uri = `file:///workspace/${config.name}-language-benchmark.fsp`;
    const prefix = `adr-language-${config.name}-${Date.now()}`;
    const pending = new Map();
    const publications = new Map();
    let nextId = 0;
    const decode = value => {
      if (typeof value !== 'string') return value;
      try { return JSON.parse(value); } catch { return null; }
    };
    const publicationKey = (documentUri, version) => `${documentUri}@${version}`;
    const timeout = (description, reject) => setTimeout(() => reject(new Error(`Timed out: ${description}`)), 30_000);
    const listener = event => {
      const message = decode(event.data);
      if (!message || typeof message !== 'object') return;
      if (typeof message.id === 'string' && message.id.startsWith(prefix) && !message.method) {
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
        else entry.resolve({ result: message.result, durationMs: performance.now() - entry.startedAt });
      }
      if (message.method === 'textDocument/publishDiagnostics') {
        const key = publicationKey(message.params?.uri, message.params?.version);
        const entry = publications.get(key);
        if (!entry) return;
        publications.delete(key);
        clearTimeout(entry.timer);
        entry.resolve({ diagnostics: message.params.diagnostics ?? [], durationMs: performance.now() - entry.startedAt });
      }
    };
    worker.addEventListener('message', listener);
    const request = (method, params) => {
      const id = `${prefix}-${++nextId}`;
      return new Promise((resolve, reject) => {
        const startedAt = performance.now();
        const timer = timeout(method, reject);
        pending.set(id, { resolve, reject, timer, startedAt });
        worker.postMessage({ jsonrpc: '2.0', id, method, params });
      });
    };
    const publish = version => new Promise((resolve, reject) => {
      const key = publicationKey(uri, version);
      const timer = timeout(`diagnostics ${key}`, reject);
      publications.set(key, { resolve, reject, timer, startedAt: performance.now() });
    });
    const notify = (method, params) => worker.postMessage({ jsonrpc: '2.0', method, params });
    const validate = (operation, result) => {
      if (operation === 'completion') {
        const items = Array.isArray(result) ? result : result?.items;
        if (!Array.isArray(items) || !items.some(item => item.label === config.reference)) {
          throw new Error(`Completion omitted ${config.reference}`);
        }
      } else if (operation === 'hover') {
        if (!result?.contents?.value?.includes(config.reference)) throw new Error('Hover did not describe the referenced process');
      } else if (operation === 'definition') {
        if (!Array.isArray(result) || result.length !== 1 || result[0].uri !== uri) throw new Error('Definition did not resolve locally');
      } else if (operation === 'references') {
        if (!Array.isArray(result) || result.length !== 2 || result.some(location => location.uri !== uri)) {
          throw new Error('References did not include exactly the declaration and use');
        }
      }
    };
    const operationParams = operation => ({
      textDocument: { uri },
      position: config.position,
      ...(operation === 'references' ? { context: { includeDeclaration: true } } : {}),
    });
    const result = { coldOpenMs: 0, cold: {}, operations: {}, diagnostics: [] };
    try {
      const opened = publish(1);
      notify('textDocument/didOpen', { textDocument: { uri, languageId: 'fsp', version: 1, text: config.source } });
      const openResult = await opened;
      if (openResult.diagnostics.length) throw new Error(`Benchmark fixture has diagnostics: ${JSON.stringify(openResult.diagnostics)}`);
      result.coldOpenMs = openResult.durationMs;
      for (const operation of ['completion', 'hover', 'definition', 'references']) {
        const method = `textDocument/${operation}`;
        const cold = await request(method, operationParams(operation));
        validate(operation, cold.result);
        result.cold[operation] = cold.durationMs;
        const durations = [];
        for (let index = 0; index < 35; index++) {
          const measured = await request(method, operationParams(operation));
          validate(operation, measured.result);
          if (index >= 5) durations.push(measured.durationMs);
        }
        result.operations[operation] = durations;
      }
      for (let index = 0; index < 35; index++) {
        const version = index + 2;
        const published = publish(version);
        notify('textDocument/didChange', {
          textDocument: { uri, version },
          contentChanges: [{ text: `${config.source.slice(0, 2)}${index % 10}${config.source.slice(3)}` }],
        });
        const measured = await published;
        if (measured.diagnostics.length) throw new Error(`Changed fixture has diagnostics: ${JSON.stringify(measured.diagnostics)}`);
        if (index >= 5) result.diagnostics.push(measured.durationMs);
      }
      const closed = publish(36);
      notify('textDocument/didClose', { textDocument: { uri } });
      await closed;
      return result;
    } finally {
      worker.removeEventListener('message', listener);
      for (const entry of pending.values()) clearTimeout(entry.timer);
      for (const entry of publications.values()) clearTimeout(entry.timer);
    }
  }, fixture);
}

function languageReport(measurement, fixture, gates, editorDiagnostics) {
  const operations = {};
  for (const [operation, durations] of Object.entries(measurement.operations)) {
    assert.equal(durations.length, 30, `${operation} must have thirty measured warm samples`);
    operations[operation] = { gateP95Ms: gates[operation], ...summarize(durations) };
  }
  assert.equal(measurement.diagnostics.length, 30);
  assert.equal(editorDiagnostics.debounce.samples, 30);
  operations.diagnostics = { gateP95Ms: gates.diagnostics, ...summarize(measurement.diagnostics) };
  const editorProcessing = { gateP95Ms: gates.diagnostics, ...editorDiagnostics.processing };
  assert.equal(editorProcessing.samples, 30);
  return {
    fixture: {
      bytes: new TextEncoder().encode(fixture.source).byteLength,
      lines: fixture.source.split('\n').length,
      sha256: createHash('sha256').update(fixture.source).digest('hex'),
      reference: fixture.reference,
    },
    protocol: 'real production language Worker requests; one cold request, five warm-ups, then 30 measured requests per operation; diagnostic processing uses 35 full-document didChange notifications on this fixture',
    debounce: {
      configuredMs: 150,
      includedInDiagnosticProcessing: false,
      fixture: `${fixture.name} editor document; Space/Backspace edits avoid completion-forced synchronization`,
      ...editorDiagnostics.debounce,
    },
    cold: { openDiagnosticsMs: measurement.coldOpenMs, firstRequestMs: measurement.cold },
    operations,
    editorDiagnostics: {
      fixture: `${fixture.name} editor document after real file import or editing`,
      synchronization: 'full or incremental UTF-16 didChange, independently reconstructed after every edit',
      processing: editorProcessing,
    },
    editorDiagnosticRecords: editorDiagnostics.records,
  };
}

function assertLanguageGates(report) {
  const measurements = [
    ...Object.entries(report.operations).map(([operation, result]) => [`Worker ${operation}`, result]),
    ['real-editor diagnostics', report.editorDiagnostics.processing],
  ];
  for (const [operation, result] of measurements) {
    assert.ok(result.p95 <= result.gateP95Ms,
      `${operation} p95 ${result.p95.toFixed(1)} ms exceeds ${result.gateP95Ms} ms: ${JSON.stringify(result)}`);
  }
}

function heapTargets(session) {
  return [
    { name: 'page', client: session.cdp },
    ...session.page.workers().map((worker, index) => ({ name: `worker-${index + 1}`, client: worker.client, url: worker.url() })),
  ];
}

async function heapUsage(session) {
  const targets = [];
  for (const target of heapTargets(session)) {
    const usage = await target.client.send('Runtime.getHeapUsage');
    targets.push({ name: target.name, ...(target.url ? { url: target.url } : {}), usedBytes: usage.usedSize, totalBytes: usage.totalSize });
  }
  return { totalBytes: targets.reduce((sum, target) => sum + target.usedBytes, 0), targets };
}

async function forceGarbageCollection(session) {
  for (const target of heapTargets(session)) {
    await target.client.send('HeapProfiler.enable');
    await target.client.send('HeapProfiler.collectGarbage');
  }
  return heapUsage(session);
}

async function waitForTwoWorkerTargets(page) {
  const deadline = Date.now() + 5_000;
  while (page.workers().length !== 2 && Date.now() < deadline) {
    await new Promise(resolveWait => setTimeout(resolveWait, 20));
  }
  assert.equal(page.workers().length, 2, 'only the live language and analysis Worker targets may remain');
}

async function lifecycleCycle(page, session, index) {
  await session.setAnalysisDelay(0);
  await compileModel(page, { source: `P = (a${index} -> P).`, states: 1, transitions: 1, target: 'P' });
  await session.setAnalysisDelay(30_000);
  await clickControl(page, /^Compile$/);
  await page.waitForSelector('[data-testid="cancel-analysis"]');
  const beforeCancel = Number((await page.$eval('.runtime-badges', badges => badges.textContent)).match(/Generation\s+(\d+)/)?.[1]);
  await clickControl(page, /^Cancel analysis$/);
  await page.waitForFunction(expected => {
    const text = document.querySelector('.runtime-badges')?.textContent ?? '';
    return document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
      && text.includes(`Generation ${expected}`);
  }, {}, beforeCancel + 1);
  await session.setAnalysisDelay(0);
  await clickControl(page, /^Restart analysis$/);
  await page.waitForFunction(expected => {
    const text = document.querySelector('.runtime-badges')?.textContent ?? '';
    return document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
      && text.includes(`Generation ${expected}`);
  }, {}, beforeCancel + 2);
  assert.equal(await page.$('.graph-renderer'), null);
}

export function registerRuntimeGates({ browser: getBrowser, baseUrl: getBaseUrl, artifactSha256: getArtifactSha256 }) {
  test('ordinary production LSP operations meet the ADR warm p95 gates', { timeout: 120_000 }, async t => {
    const fixture = { name: 'ordinary', ...processFixture(20, 0) };
    assert.ok(new TextEncoder().encode(fixture.source).byteLength <= 16 * 1024);
    assert.ok(fixture.source.split('\n').length <= 1_000);
    await withPage(t, getBrowser(), 'performance-language-ordinary', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const measurement = await assertNoRequestsDuring(session, () => measureLanguageOperations(page, fixture));
      const diagnostics = await assertNoRequestsDuring(session, async () => {
        await setSource(page, processFixture(20, 0).source);
        return benchmarkDiagnostics(session);
      });
      const provenance = await benchmarkReportProvenance(getBrowser());
      const report = {
        ...provenance,
        artifactSha256: getArtifactSha256(),
        ...languageReport(measurement, fixture, {
          completion: ADR_GATES.ordinaryCompletionP95Ms,
          hover: ADR_GATES.ordinaryCompletionP95Ms,
          definition: ADR_GATES.ordinaryCompletionP95Ms,
          references: ADR_GATES.ordinaryReferencesP95Ms,
          diagnostics: ADR_GATES.ordinaryDiagnosticsP95Ms,
        }, diagnostics),
      };
      assert.equal(report.fixture.sha256, provenance.fixtureManifest.manifest.fixtures.ordinary.sha256,
        'the ordinary language fixture differs from the checked-in benchmark manifest');
      await writeArtifact('performance-language-ordinary/report.json', report);
      assertLanguageGates(report);
    });
  });

  test('256 KiB/10,000-line production LSP operations meet the ADR warm p95 gates', { timeout: 900_000 }, async t => {
    const fixture = { name: 'large', ...processFixture(9_998, 256 * 1024) };
    assert.equal(new TextEncoder().encode(fixture.source).byteLength, 256 * 1024);
    assert.equal(fixture.source.split('\n').length, 10_000);
    await withPage(t, getBrowser(), 'performance-language-large', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const measurement = await assertNoRequestsDuring(session, () => measureLanguageOperations(page, fixture));
      const diagnostics = await assertNoRequestsDuring(session, async () => {
        await importSource(session, 'large-language-benchmark.fsp', Buffer.from(fixture.source, 'utf8'));
        await page.waitForFunction(expected => document.querySelector('.cm-content')
          ?.cmTile?.root?.view?.state.doc.toString() === expected, { timeout: 30_000 }, fixture.source);
        return benchmarkDiagnostics(session);
      });
      const provenance = await benchmarkReportProvenance(getBrowser());
      const report = {
        ...provenance,
        artifactSha256: getArtifactSha256(),
        ...languageReport(measurement, fixture, {
          completion: ADR_GATES.largeCompletionP95Ms,
          hover: ADR_GATES.largeCompletionP95Ms,
          definition: ADR_GATES.largeCompletionP95Ms,
          references: ADR_GATES.largeReferencesP95Ms,
          diagnostics: ADR_GATES.largeDiagnosticsP95Ms,
        }, diagnostics),
      };
      assert.equal(report.fixture.sha256, provenance.fixtureManifest.manifest.fixtures.large.sha256,
        'the large language fixture differs from the checked-in benchmark manifest');
      await writeArtifact('performance-language-large/report.json', report);
      assertLanguageGates(report);
    });
  });

  test('cross-file AUT imports compile and verify through the production UI without ambient I/O', { timeout: 90_000 }, async t => {
    await withPage(t, getBrowser(), 'cross-file-aut', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const source = 'import I = "simple.aut"\n||SYS = I.';
      await setSource(page, source);
      await page.$eval('[data-testid="target-input"]', input => {
        input.value = 'SYS';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const autPath = await writeArtifact('cross-file-aut/simple.aut', 'des(0,4,3)\n(0,"a",1)\n(1,"b",0)\n(1,"tau",2)\n(2,"c",2)\n');
      await clickControl(page, /^Imports \(0\)$/);
      await page.waitForSelector('[role="dialog"] .import-list');
      const input = await page.$('input[type="file"][accept=".fsp,.lts,.aut"][multiple]');
      assert.ok(input, 'cross-file import input is missing');
      await input.uploadFile(autPath);
      await page.waitForFunction(() => document.querySelector('.import-list')?.textContent.includes('simple.aut'));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      await assertNoRequestsDuring(session, async () => {
        const compiled = await compileModel(page, { states: 3, transitions: 4, target: 'SYS' });
        const safety = await runCheck(page, 'safety');
        assert.equal(safety.kind, 'satisfied');
        await selectInspector(page, 'exports');
        const bytes = await downloadControl(session, /^Graph JSON$/, 'Untitled-model-original.json');
        const graph = JSON.parse(bytes.toString('utf8'));
        assert.equal(graph.id, compiled.id);
        assert.equal(graph.id, independentGraphIdentity(graph));
        assert.deepEqual(graph.provenance, { kind: 'original', target: 'SYS' });
        assert.deepEqual(new Set(graph.transitions.map(edge => edge.action)), new Set(['a', 'b', 'tau', 'c']));
      });
      assert.equal(await sourceText(page), source);
      await assertRealWorkers(session, { requireAnalysisActivity: true });
    });
  });

  test('100 edit/analyze/cancel/restart cycles retain bounded heap and no surplus Workers', { timeout: 300_000 }, async t => {
    await withPage(t, getBrowser(), 'lifecycle-soak', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const initial = await assertRealWorkers(session);
      const languageId = initial.find(worker => worker.active && worker.kind === 'language').id;
      for (let index = 0; index < 5; index++) await lifecycleCycle(page, session, index);
      await waitForTwoWorkerTargets(page);
      const baseline = await forceGarbageCollection(session);
      for (let index = 5; index < 105; index++) {
        await lifecycleCycle(page, session, index);
        if (index % 20 === 0) await assertRealWorkers(session);
      }
      await waitForTwoWorkerTargets(page);
      const retained = await forceGarbageCollection(session);
      const growthBytes = retained.totalBytes - baseline.totalBytes;
      const gateBytes = Math.max(ADR_GATES.lifecycleRetainedHeapBytes,
        baseline.totalBytes * ADR_GATES.lifecycleRetainedHeapFraction);
      const records = await session.workerRecords();
      assert.ok(records.find(worker => worker.id === languageId)?.active, 'the language Worker was replaced during the soak');
      assert.equal(records.filter(worker => worker.active).length, 2);
      const replacedAnalysisWorkers = records.filter(worker => worker.kind !== 'language' && !worker.active).length;
      assert.ok(replacedAnalysisWorkers >= 210, 'every cancel and explicit restart must terminate its prior analysis Worker, including idle Workers with no request history');
      const report = {
        ...await benchmarkReportProvenance(getBrowser()),
        artifactSha256: getArtifactSha256(),
        protocol: 'five warm-up cycles then 100 real UI edit/analyze/cancel/restart cycles; forced GC on page and both live Workers; exactly two active Worker targets',
        memoryProtocol: 'sum of CDP Runtime.getHeapUsage.usedSize after HeapProfiler.collectGarbage on every live target',
        cycles: 100,
        baseline,
        retained,
        growthBytes,
        gateBytes,
        activeWorkers: records.filter(worker => worker.active).map(worker => ({ id: worker.id, kind: worker.kind, url: worker.url })),
        replacedAnalysisWorkers,
      };
      await writeArtifact('lifecycle-soak/report.json', report);
      assert.ok(growthBytes <= gateBytes, `retained heap grew by ${growthBytes} bytes; gate is ${gateBytes}: ${JSON.stringify(report)}`);
    });
  });
}
