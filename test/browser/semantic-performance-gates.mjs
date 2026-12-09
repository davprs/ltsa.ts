import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import {
  ADR_GATES,
  assertRealWorkers,
  benchmarkReportProvenance,
  clickControl,
  compileModel,
  measureWithMemory,
  requestAnalysis,
  runCheck,
  setSource,
  summarize,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

const execFileAsync = promisify(execFile);
const MEDIUM_FIXTURE = 'Chapter_examples/chapter6_lts/DiningPhilosophers.lts';
const MEDIUM_SHA256 = '8a3324d7803d1211f7f718e0a78a798385dee3aafbc8312d78fc64a3297cf7e1';
const MEDIUM_PROVENANCE = 'https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter6_lts/DiningPhilosophers.lts';
const MEDIUM_RAW_URL = 'https://raw.githubusercontent.com/yylonly/LTSA/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter6_lts/DiningPhilosophers.lts';
const MEDIUM_SOURCE_REVISION = /\/blob\/([0-9a-f]{40})\//.exec(MEDIUM_PROVENANCE)?.[1];
assert.ok(MEDIUM_SOURCE_REVISION, 'the pinned medium fixture provenance must name its exact source revision');
// Keep report metadata aligned with ANALYSIS_DEFAULT_MAX_STEPS in web/analysis/protocol.ts.
const BROWSER_DEFAULT_MAX_STEPS = 10_000_000;
const HEAVY_SETUP_MAX_STEPS = 10_000_000;

export async function loadMediumFixture() {
  const fixturePath = resolve(process.env.LTSA_REFERENCE_DIR ?? '.cache/classic-ltsa', MEDIUM_FIXTURE);
  let bytes;
  let downloadedDuringSetup = false;
  try {
    bytes = await readFile(fixturePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(dirname(fixturePath), { recursive: true });
    const temporaryPath = `${fixturePath}.download-${process.pid}-${Date.now()}`;
    try {
      await execFileAsync('curl', [
        '--fail', '--silent', '--show-error', '--location', '--max-time', '30',
        '--output', temporaryPath, MEDIUM_RAW_URL,
      ]);
      bytes = await readFile(temporaryPath);
      const downloadedSha256 = createHash('sha256').update(bytes).digest('hex');
      assert.equal(downloadedSha256, MEDIUM_SHA256, 'the downloaded DiningPhilosophers.lts bytes do not match the pinned SHA-256');
      await rename(temporaryPath, fixturePath);
      downloadedDuringSetup = true;
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, MEDIUM_SHA256, 'the cached DiningPhilosophers.lts fixture is altered');
  return { fixturePath, fixtureBytes: bytes, fixtureSha256: sha256, downloadedDuringSetup };
}

const HEAVY_SOURCE = `const LAST = 99998
range N = 0..LAST
P = S[0],
S[i:N] = (a -> S[i]
  |b -> S[i]
  |c -> S[i]
  |d -> S[i]
  |when i < 5 extra -> S[i]
  |when i < LAST next -> S[i+1]
  |when i == LAST next -> END).`;

async function measureConcurrentEditing(page, session, analysis, generation) {
  await page.evaluate(() => {
    const state = { armed: false, result: null, samples: [], longTasks: [] };
    window.__acceptanceConcurrentEditing = state;
    document.addEventListener('keydown', event => {
      if (!state.armed || event.key !== 'x' && event.key !== 'Backspace') return;
      if (!(event.target instanceof Element) || !event.target.closest('.cm-content')) return;
      state.armed = false;
      const startedAt = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const result = { startedAt, completedAt: performance.now() };
        result.durationMs = result.completedAt - startedAt;
        state.result = result;
        state.samples.push(result);
      }));
    }, true);
    state.observer = new PerformanceObserver(list => {
      state.longTasks.push(...list.getEntries().map(entry => ({ startTime: entry.startTime, duration: entry.duration })));
    });
    state.observer.observe({ type: 'longtask', buffered: true });
  });
  const request = {
    protocol: 'ltsa.analysis',
    version: 1,
    generation,
    requestId: 'heavy-concurrent-editing-setup',
    document: { uri: 'file:///workspace/heavy-concurrent-editing.fsp', version: 1 },
    target: 'P',
    operation: 'compile',
    payload: { source: HEAVY_SOURCE, options: { maxSteps: 10_000_000 } },
  };
  const compilation = requestAnalysis(session, analysis.id, request, { timeout: 45_000 });
  await page.waitForFunction(workerId => {
    const worker = window.__acceptanceWorkers?.find(record => record.id === workerId);
    return worker?.operationLog.some(operation => operation.requestId === 'heavy-concurrent-editing-setup');
  }, {}, analysis.id);
  for (let index = 0; index < 35; index++) {
    await page.focus('.cm-content');
    await page.keyboard.down('Control');
    await page.keyboard.press('End');
    await page.keyboard.up('Control');
    await page.evaluate(() => {
      window.__acceptanceConcurrentEditing.armed = true;
      window.__acceptanceConcurrentEditing.result = null;
    });
    if (index % 2 === 0) await page.keyboard.press('KeyX');
    else await page.keyboard.press('Backspace');
    await page.waitForFunction(() => Boolean(window.__acceptanceConcurrentEditing.result));
  }
  const setup = await compilation;
  assert.ok(setup.ok, `concurrent heavy compilation failed: ${JSON.stringify(setup.diagnostics)}`);
  const evidence = await page.evaluate(() => {
    const state = window.__acceptanceConcurrentEditing;
    state.observer.disconnect();
    return { samples: state.samples, longTasks: state.longTasks };
  });
  const workers = await session.workerRecords();
  const operation = workers.find(worker => worker.id === analysis.id)?.operationLog
    .find(candidate => candidate.requestId === 'heavy-concurrent-editing-setup');
  assert.ok(operation?.responseAt, 'the heavy compile must settle while editing evidence is retained');
  const measured = evidence.samples.slice(5);
  assert.equal(measured.length, 30);
  assert.ok(measured.every(sample => sample.startedAt >= operation.at && sample.startedAt < operation.responseAt),
    'all 30 measured edits must begin while the real heavy analysis is in flight');
  const overlappingLongTasks = evidence.longTasks.filter(task => task.startTime + task.duration >= operation.at
    && task.startTime <= operation.responseAt);
  const disposed = await requestAnalysis(session, analysis.id, {
    protocol: 'ltsa.analysis', version: 1, generation,
    requestId: 'heavy-concurrent-editing-dispose',
    document: { uri: 'file:///workspace/heavy-concurrent-editing.fsp', version: 1 },
    target: 'P', operation: 'model.dispose', payload: { modelId: setup.result.model.modelId },
  });
  assert.ok(disposed.ok && disposed.result?.disposed);
  return { setup, operation, inputToPaint: summarize(measured.map(sample => sample.durationMs)), samples: measured, longTasks: overlappingLongTasks };
}

export function registerSemanticPerformanceGates({ browser: getBrowser, baseUrl: getBaseUrl, artifactSha256: getArtifactSha256 }) {
  test('editing during real heavy analysis meets input-to-paint and main-thread long-task gates', { timeout: 120_000 }, async t => {
    await withPage(t, getBrowser(), 'performance-concurrent-editing', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const workers = await assertRealWorkers(session);
      const analysis = workers.find(worker => worker.active && worker.kind !== 'language');
      const generation = Number((await page.$eval('.runtime-badges', badges => badges.textContent)).match(/Generation\s+(\d+)/)?.[1]);
      const result = await measureConcurrentEditing(page, session, analysis, generation);
      const excessiveTasks = result.longTasks.filter(task => task.duration > ADR_GATES.analysisLongTaskThresholdMs);
      const provenance = await benchmarkReportProvenance(getBrowser());
      const fixtureSha256 = createHash('sha256').update(HEAVY_SOURCE).digest('hex');
      assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.concurrentEditing.sha256,
        'the concurrent-editing fixture differs from the checked-in benchmark manifest');
      await writeArtifact('performance-concurrent-editing/report.json', {
        ...provenance,
        fixture: {
          name: 'inline heavy chain used only for concurrent-editing analysis',
          sha256: fixtureSha256,
          cacheState: 'generated inline; no fixture cache is reused',
        },
        protocol: 'five warm-up edits then 30 measured real CodeMirror keydown-to-two-painted-frame samples during one real heavy Worker compile; all main-thread long tasks overlapping analysis are retained conservatively',
        compileOptions: { maxSteps: HEAVY_SETUP_MAX_STEPS },
        effectiveLimits: { compile: { maxSteps: HEAVY_SETUP_MAX_STEPS, source: 'explicit request override' } },
        artifactSha256: getArtifactSha256(),
        chrome: await getBrowser().version(),
        node: process.version,
        inputToPaint: { gateP95Ms: ADR_GATES.editingInputToPaintP95Ms, ...result.inputToPaint },
        analysisOperation: result.operation,
        longTasks: result.longTasks,
        longTaskGate: { thresholdMs: ADR_GATES.analysisLongTaskThresholdMs, permittedOverThreshold: 0 },
        excessiveTasks,
        samples: result.samples,
      });
      assert.ok(result.inputToPaint.p95 <= ADR_GATES.editingInputToPaintP95Ms,
        `editing input-to-paint p95 ${result.inputToPaint.p95.toFixed(1)} ms exceeds ${ADR_GATES.editingInputToPaintP95Ms} ms`);
      assert.deepEqual(excessiveTasks, [], `analysis produced main-thread tasks over ${ADR_GATES.analysisLongTaskThresholdMs} ms during concurrent editing`);
    });
  });

  test('medium DiningPhilosophers compile + Safety meets the Chrome time and memory gates', { timeout: 180_000 }, async t => {
    const { fixturePath, fixtureBytes, fixtureSha256, downloadedDuringSetup } = await loadMediumFixture();
    const source = fixtureBytes.toString('latin1');
    await withPage(t, getBrowser(), 'performance-medium-safety', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      // Discover the controlled target options before the measured trials.
      await compileModel(page, { source, states: 7_774, transitions: 34_240, target: 'DINERS', timeout: 30_000 });
      await page.select('[data-testid="target-input"]', 'DINERS');
      const trials = [];
      for (let index = 0; index < 10; index++) {
        if (index > 0) {
          await clickControl(page, /^Restart analysis$/);
          await page.waitForFunction(generation => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
            && document.querySelector('.runtime-badges')?.textContent.includes(`Generation ${generation}`), {}, index + 1);
        }
        const measured = await measureWithMemory(session, async () => {
          const graph = await compileModel(page, { states: 7_774, transitions: 34_240, target: 'DINERS', timeout: 30_000 });
          const safety = await runCheck(page, 'safety');
          assert.equal(safety.kind, 'violation');
          assert.match(safety.text, /deadlock/i);
          assert.match(safety.text, /10 prefix transitions · 0 cycle transitions/);
          return { graphId: graph.id, mode: graph.mode, safety: safety.kind };
        });
        trials.push({ trial: index + 1, ...measured.result, elapsedMs: measured.elapsedMs, memory: measured.memory });
      }
      const timing = summarize(trials.map(trial => trial.elapsedMs));
      const peakMemoryBytes = Math.max(...trials.map(trial => trial.memory.peakUsedBytes));
      const provenance = await benchmarkReportProvenance(getBrowser());
      assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.medium.sha256,
        'the medium fixture differs from the checked-in benchmark manifest');
      const report = {
        ...provenance,
        fixture: {
          name: 'DiningPhilosophers.lts',
          path: fixturePath,
          provenance: MEDIUM_PROVENANCE,
          sourceRevision: MEDIUM_SOURCE_REVISION,
          cacheState: downloadedDuringSetup ? 'downloaded and hash-verified during setup' : 'reused local cache after hash verification',
          downloadedDuringSetup,
          target: 'DINERS',
          states: 7_774,
          transitions: 34_240,
          sha256: fixtureSha256,
        },
        protocol: '10 independent compile+Safety trials; analysis restarted between trials to dispose prior models; forced GC only before each baseline; no editor debounce in the timed operation',
        effectiveLimits: {
          compile: { maxSteps: BROWSER_DEFAULT_MAX_STEPS, source: 'browser AnalysisRuntime default; no request override' },
          safety: { maxSteps: BROWSER_DEFAULT_MAX_STEPS, source: 'browser AnalysisRuntime default; no request override' },
        },
        artifactSha256: getArtifactSha256(),
        chrome: await getBrowser().version(),
        node: process.version,
        timing: { gateP95Ms: ADR_GATES.mediumCompileSafetyChromeP95Ms, ...timing },
        memory: { gatePeakBytes: ADR_GATES.mediumCompileSafetyMemoryBytes, peakUsedBytes: peakMemoryBytes, boundary: trials[0].memory.boundary },
        trials,
      };
      await writeArtifact('performance-medium-safety/report.json', report);
      assert.ok(timing.p95 <= ADR_GATES.mediumCompileSafetyChromeP95Ms, `medium compile+Safety p95 ${timing.p95.toFixed(1)} ms exceeds ${ADR_GATES.mediumCompileSafetyChromeP95Ms} ms`);
      assert.ok(peakMemoryBytes <= ADR_GATES.mediumCompileSafetyMemoryBytes, `medium compile+Safety peak V8 heap ${peakMemoryBytes} bytes exceeds ${ADR_GATES.mediumCompileSafetyMemoryBytes}`);
    });
  });

  test('heavy 100,000-state/500,000-transition Safety graph meets its time and memory gates', { timeout: 240_000 }, async t => {
    await withPage(t, getBrowser(), 'performance-heavy-safety', { url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
      const workers = await assertRealWorkers(session);
      const analysis = workers.find(worker => worker.active && worker.kind !== 'language');
      assert.ok(analysis, 'the heavy Safety benchmark requires a real analysis Worker');
      const generation = Number((await page.$eval('.runtime-badges', badges => badges.textContent)).match(/Generation\s+(\d+)/)?.[1]);
      assert.ok(Number.isSafeInteger(generation) && generation >= 0);
      const trials = [];
      for (let index = 0; index < 5; index++) {
        const identity = {
          protocol: 'ltsa.analysis',
          version: 1,
          generation,
          document: { uri: 'file:///workspace/heavy-safety.fsp', version: index + 1 },
          target: 'P',
        };
        const setup = await requestAnalysis(session, analysis.id, {
          ...identity,
          requestId: `heavy-setup-${index + 1}`,
          operation: 'compile',
          payload: {
            source: HEAVY_SOURCE,
            // Fixture construction is outside the Safety measurement. ADR 0008 permits
            // deliberate, reported overrides; Safety below retains its default budget.
            options: { maxSteps: 10_000_000 },
          },
        }, { timeout: 45_000 });
        assert.ok(setup.ok, `heavy fixture compilation failed: ${JSON.stringify(setup.diagnostics)}`);
        assert.equal(setup.result.original.states, 100_000);
        assert.equal(setup.result.original.transitions, 500_000);
        const modelId = setup.result.model.modelId;
        let measured;
        try {
          measured = await measureWithMemory(session, () => requestAnalysis(session, analysis.id, {
            ...identity,
            requestId: `heavy-safety-${index + 1}`,
            operation: 'check.safety',
            payload: { modelId },
          }, { timeout: 30_000 }), { intervalMs: 50 });
          assert.ok(measured.result.ok, `heavy Safety failed: ${JSON.stringify(measured.result.diagnostics)}`);
          assert.equal(measured.result.result.kind, 'satisfied');
          assert.deepEqual(measured.result.result.statistics, { visitedStates: 100_000, searchSteps: 500_000 });
        } finally {
          const disposed = await requestAnalysis(session, analysis.id, {
            ...identity,
            requestId: `heavy-dispose-${index + 1}`,
            operation: 'model.dispose',
            payload: { modelId },
          });
          assert.ok(disposed.ok && disposed.result?.disposed, 'each heavy model must be disposed after its trial');
        }
        trials.push({
          trial: index + 1,
          graphId: setup.result.original.id,
          elapsedMs: measured.elapsedMs,
          statistics: measured.result.result.statistics,
          memory: measured.memory,
        });
      }
      const timing = summarize(trials.map(trial => trial.elapsedMs));
      const peakMemoryBytes = Math.max(...trials.map(trial => trial.memory.peakUsedBytes));
      const provenance = await benchmarkReportProvenance(getBrowser());
      const fixtureSha256 = createHash('sha256').update(HEAVY_SOURCE).digest('hex');
      assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.heavy.sha256,
        'the heavy fixture differs from the checked-in benchmark manifest');
      const report = {
        ...provenance,
        fixture: {
          name: 'designated compact heavy chain: 99,999 ordinary states plus END, four self-loops per ordinary state, 99,998 inter-state links, one END link, and five extra self-loops',
          target: 'P', states: 100_000, transitions: 500_000,
          sha256: fixtureSha256,
          cacheState: 'generated inline; no fixture cache is reused',
        },
        protocol: '5 independent real analysis-Worker Safety trials; compile is fixture setup outside the timed operation with explicit maxSteps=10000000; model disposed between trials; Safety uses the runtime default maxSteps=10000000',
        setupOverrides: { compile: { maxSteps: HEAVY_SETUP_MAX_STEPS }, safety: null },
        effectiveLimits: {
          compile: { maxSteps: HEAVY_SETUP_MAX_STEPS, source: 'explicit request override' },
          safety: { maxSteps: BROWSER_DEFAULT_MAX_STEPS, source: 'browser AnalysisRuntime default; no request override' },
        },
        artifactSha256: getArtifactSha256(),
        chrome: await getBrowser().version(),
        node: process.version,
        timing: { gateP95Ms: ADR_GATES.heavySafetyP95Ms, ...timing },
        memory: { gatePeakBytes: ADR_GATES.heavySafetyMemoryBytes, peakUsedBytes: peakMemoryBytes, boundary: trials[0].memory.boundary },
        trials,
      };
      await writeArtifact('performance-heavy-safety/report.json', report);
      assert.ok(timing.p95 <= ADR_GATES.heavySafetyP95Ms, `heavy Safety p95 ${timing.p95.toFixed(1)} ms exceeds ${ADR_GATES.heavySafetyP95Ms} ms`);
      assert.ok(peakMemoryBytes <= ADR_GATES.heavySafetyMemoryBytes, `heavy Safety peak V8 heap ${peakMemoryBytes} bytes exceeds ${ADR_GATES.heavySafetyMemoryBytes}`);
    });
  });
}
