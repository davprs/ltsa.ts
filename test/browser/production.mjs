import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpus, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { registerAccessibilityVisualGates } from './accessibility-visual-gates.mjs';
import { registerRuntimeGates } from './runtime-gates.mjs';
import { registerSemanticPerformanceGates } from './semantic-performance-gates.mjs';
import {
  ADR_GATES,
  BROWSER_ARGS,
  STORAGE_KEY,
  analysisRequest,
  assertNoRequestsDuring,
  assertRealWorkers,
  benchmarkReportProvenance,
  captureAccessibilityTree,
  clickAction,
  clickControl,
  compileModel,
  diagnosticSample,
  downloadControl,
  importSource,
  independentGraphIdentity,
  initialPagesGzipBytes,
  inspectBuildArtifacts,
  languageRequest,
  launchBrowser,
  measureColdStartup,
  measureTraversalOverlays,
  runAxe,
  runCheck,
  saveNow,
  selectInspector,
  setEditorCursor,
  setSource,
  sourceText,
  startPagesServer,
  storedActiveDocument,
  summarize,
  waitForWorkbench,
  waitForTrace,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

const pagesDirectory = resolve('dist-pages');
const standaloneFile = resolve('dist-standalone/index.html');
const standaloneUrl = pathToFileURL(standaloneFile).href;
const MINIMAL_SOURCE = `CHOICE = (left -> LEFT
         |right -> RIGHT),
LEFT = (pulse -> CHOICE),
RIGHT = (pulse -> CHOICE).`;
const COFFEE_MACHINE_SOURCE = `const MAX_STEPS = 3
const NUM_BEV = 2
const MAX_SUGAR_LEVEL = 3
const COFFEE = 1
const TEA = 2

range RANGE_STEPS = 1..MAX_STEPS
range BEVERAGES = 1..NUM_BEV
range SUGAR_LEVELS = 0..MAX_SUGAR_LEVEL

COFFEE_MACHINE = IDLE[1],
IDLE[sl:SUGAR_LEVELS] =
  (when sl > 0 dec_sugar -> IDLE[sl-1]
  |when sl < MAX_SUGAR_LEVEL inc_sugar -> IDLE[sl+1]
  |read_sugar_level[sl] -> IDLE[sl]
  |coffee_button_pressed -> MAKING[COFFEE][1]
  |tea_button_pressed -> MAKING[TEA][1]
  |failure -> ERROR),
MAKING[bev:BEVERAGES][i:RANGE_STEPS] =
  (when i < MAX_STEPS step -> MAKING[bev][i+1]
  |when i == MAX_STEPS step -> RELEASE[bev]
  |failure -> ERROR),
RELEASE[bev:BEVERAGES] =
  (output[bev] -> grab -> IDLE[1]
  |failure -> ERROR).

USER_COFFEE =
  (want_coffee -> acquire -> READ_SUGAR_LEVEL),
READ_SUGAR_LEVEL =
  (read_sugar_level[sl:SUGAR_LEVELS] -> DECREASE_SUGAR[sl]),
DECREASE_SUGAR[sl:SUGAR_LEVELS] =
  (when sl > 0 dec_sugar -> READ_SUGAR_LEVEL
  |when sl == 0 coffee_button_pressed -> grab -> release -> drink -> USER_COFFEE) +{inc_sugar,tea_button_pressed,output[TEA]}.

USER_TEA =
  (want_tea -> acquire -> READ_SUGAR_LEVEL),
READ_SUGAR_LEVEL =
  (read_sugar_level[sl:SUGAR_LEVELS] -> INCREASE_SUGAR[sl]),
INCREASE_SUGAR[sl:SUGAR_LEVELS] =
  (when sl < MAX_SUGAR_LEVEL inc_sugar -> READ_SUGAR_LEVEL
  |when sl == MAX_SUGAR_LEVEL tea_button_pressed -> grab -> release -> drink -> USER_TEA) +{coffee_button_pressed,output[COFFEE]}.

LOCK = (acquire -> release -> LOCK).

||USERS = (a:USER_COFFEE || b:USER_TEA).

||COFFEE_MACHINE_AND_USERS = (USERS || {a,b}::LOCK || {a,b}::COFFEE_MACHINE)/{step/{a,b}.step}.`;

let browser;
let server;
let artifacts;

function pagesArtifactSha256() {
  const sha256 = artifacts?.pages.find(file => file.file === 'dist-pages/index.html')?.sha256;
  assert.match(sha256 ?? '', /^[0-9a-f]{64}$/, 'the Pages entry artifact SHA-256 is required for benchmark provenance');
  return sha256;
}

test.before(async () => {
  artifacts = await inspectBuildArtifacts(pagesDirectory, standaloneFile);
  server = await startPagesServer(pagesDirectory);
  browser = await launchBrowser(puppeteer);
});

test.after(async () => {
  await browser?.close();
  await server?.close();
});

test('release artifacts are self-contained, hashed, and within the ADR byte budgets', async () => {
  assert.ok(artifacts.standalone.bytes > 100_000, 'standalone HTML is unexpectedly small');
  assert.ok(
    artifacts.standalone.bytes <= ADR_GATES.standaloneUncompressedBytes,
    `standalone HTML is ${artifacts.standalone.bytes} bytes; ADR 0008 permits at most ${ADR_GATES.standaloneUncompressedBytes}`,
  );
  assert.doesNotMatch(artifacts.standaloneHtml, /<script\b[^>]*\bsrc\s*=/i, 'standalone JavaScript must be inline');
  assert.doesNotMatch(artifacts.standaloneHtml, /<(?:script|link|img)\b[^>]*(?:src|href)\s*=\s*["']https?:/i, 'standalone HTML must not depend on external runtime assets');
  assert.match(artifacts.standaloneHtml, /<script\b[^>]*type=["']module["'][^>]*>/i, 'the standalone entry module must be embedded');
  assert.match(artifacts.pagesHtml, /(?:src|href)="\.\/assets\//, 'Pages assets must be relative to /ltsa.ts/');
  assert.doesNotMatch(artifacts.pagesHtml, /(?:src|href)="\/assets\//, 'root-relative assets break the /ltsa.ts/ base path');

  const benchmarkProvenance = await benchmarkReportProvenance(browser);
  const expectedArtifacts = benchmarkProvenance.fixtureManifest.manifest.artifacts;
  assert.equal(expectedArtifacts.pagesIndex.file, 'dist-pages/index.html');
  assert.equal(expectedArtifacts.pagesIndex.sha256, pagesArtifactSha256(),
    'the Pages entry differs from the checked-in benchmark manifest');
  assert.equal(expectedArtifacts.standaloneHtml.file, 'dist-standalone/index.html');
  assert.equal(expectedArtifacts.standaloneHtml.sha256, artifacts.standalone.sha256,
    'the standalone HTML differs from the checked-in benchmark manifest');
  const report = {
    adr: '0008',
    commit: process.env.GITHUB_SHA ?? null,
    node: process.version,
    chrome: await browser.version(),
    platform: process.platform,
    architecture: process.arch,
    environment: {
      operatingSystem: `${process.platform} ${release()}`,
      hardware: {
        logicalCpus: cpus().length,
        cpuModel: cpus()[0]?.model ?? 'not exposed',
        totalMemoryBytes: totalmem(),
      },
      powerState: benchmarkProvenance.environment.powerState,
      constraints: benchmarkProvenance.environment.constraints,
      runtimePatches: {
        platform: benchmarkProvenance.environment.runtimePatches,
        acceptanceHarness: [
          'application and build sources are not patched by the acceptance suite',
          'an init script instruments real Worker traffic and layouts; only explicitly named adversarial/lifecycle journeys inject messages or analysis delay',
          'performance journeys use zero injected analysis delay and isolated browser contexts',
        ],
      },
      typescript: benchmarkProvenance.environment.typescript,
      browser: {
        headless: 'shell',
        configuredArgs: [...BROWSER_ARGS],
        observedVersion: benchmarkProvenance.environment.browserVersion,
        observedFlags: benchmarkProvenance.environment.browserFlags,
      },
      cacheState: 'new isolated context per journey; cold startup uses separate contexts; warm language gates discard five warm-ups',
      fixtures: {
        ordinary: 'generated, at most 16 KiB/1,000 lines; hash in performance-language-ordinary/report.json',
        large: 'generated, exactly 256 KiB/10,000 lines; hash in performance-language-large/report.json',
        medium: 'pinned DiningPhilosophers.lts; hash in performance-medium-safety/report.json',
        heavy: 'generated 100,000 states/500,000 transitions; hash and explicit setup override in performance-heavy-safety/report.json',
        visual: 'generated 200 states/1000 transitions; timing in performance-graph-layout/report.json',
        textualFallback: 'existing 1100-range model; evidence in textual-fallback/',
      },
    },
    fixtureManifest: benchmarkProvenance.fixtureManifest,
    invocation: benchmarkProvenance.invocation,
    gates: ADR_GATES,
    pages: artifacts.pages,
    standalone: artifacts.standalone,
    lockfile: artifacts.lockfile,
  };
  await writeArtifact('artifact-identity.json', report);
});

test('Pages homepage, guide, guided example, direct reload, local assets, and WCAG scans', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'pages-home-guide', { url: `${server.baseUrl}#/`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    assert.match(await page.title(), /LTSA\.ts/);
    assert.match(await page.$eval('h1', heading => heading.innerText), /Write the process/);
    assert.match(await page.$eval('main', main => main.innerText), /entirely in your browser/i);

    const assets = await initialPagesGzipBytes(session, pagesDirectory);
    await writeArtifact('pages-home-guide/initial-assets.json', {
      ...await benchmarkReportProvenance(browser),
      artifactSha256: pagesArtifactSha256(),
      fixture: { name: 'selected homepage view', cacheState: 'new isolated browser context with HTTP cache disabled during measurement' },
      gate: 'ADR 0008 initial Pages assets <= 1 MiB gzip',
      gateBytes: ADR_GATES.initialPagesGzipBytes,
      ...assets,
    });
    assert.ok(
      assets.totalGzipBytes <= ADR_GATES.initialPagesGzipBytes,
      `initial JS/CSS/fonts use ${assets.totalGzipBytes} gzip bytes; ADR gate is ${ADR_GATES.initialPagesGzipBytes}`,
    );
    await runAxe(session, 'homepage');
    const homeTree = await captureAccessibilityTree(session, 'homepage');
    assert.ok(homeTree.some(node => node.role === 'main'));
    assert.ok(homeTree.some(node => node.role === 'heading' && /Write the process/.test(node.name ?? '')));

    await clickControl(page, /^Learn FSP concepts$/);
    await page.waitForSelector('.guide-page');
    assert.equal(new URL(page.url()).hash, '#/guide');
    assert.equal(await page.$$eval('.guide-lesson', lessons => lessons.length), 9);
    assert.equal(await page.$$eval('.guide-index nav a', lessons => lessons.length), 9);
    await runAxe(session, 'guide');

    await page.click('#lesson-actions a[href="#/workbench?example=signal&lesson=actions"]');
    await waitForWorkbench(page);
    assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), 'signal');
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.match(await sourceText(page), /LATCH\s*=/);
    assert.match(await page.$eval('.workbench-heading', heading => heading.textContent), /Lesson actions/i);
    await assertRealWorkers(session);
    await assertNoRequestsDuring(session, () => compileModel(page, { states: 3, transitions: 3, target: 'LATCH' }));

    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), 'signal');
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.match(await sourceText(page), /close\s*->\s*open/);
    assert.equal(await page.$('.graph-renderer'), null, 'reload recovers source, not stale runtime analysis');
  });
});

test('every guide experiment deep link restores its advertised source, target, and outcome', { timeout: 120_000 }, async t => {
  const journeys = [
    { lesson: 'actions', example: 'signal', target: 'LATCH', states: 3, transitions: 3 },
    { lesson: 'choice', example: 'signal', target: 'LATCH', states: 3, transitions: 3 },
    { lesson: 'parameters', example: 'constant', target: 'ACCUMULATOR', states: 3, transitions: 4 },
    { lesson: 'composition', example: 'crew', target: 'TEAM', states: 8, transitions: 24 },
    { lesson: 'safety', example: 'deadlock', target: 'BAD_SESSION', states: 2, transitions: 1, check: 'safety' },
    { lesson: 'progress', example: 'progress', target: 'POLLER', states: 3, transitions: 4, check: 'progress' },
    { lesson: 'transformations', example: 'minimal', target: 'CHOICE', states: 3, transitions: 4 },
    { lesson: 'assertions', example: 'assertion', target: 'DESK', states: 4, transitions: 4, check: 'assertion' },
    { lesson: 'animation', example: 'crew', target: 'TEAM', states: 8, transitions: 24 },
  ];
  await withPage(t, browser, 'guide-deep-links', { url: `${server.baseUrl}#/guide`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const actualLinks = await page.$$eval('.guide-lesson', lessons => lessons.map(lesson => ({
      lesson: lesson.id.replace(/^lesson-/, ''),
      href: lesson.querySelector('.experiment a')?.getAttribute('href'),
    })));
    assert.deepEqual(actualLinks.map(link => link.lesson), journeys.map(journey => journey.lesson));
    for (const [index, journey] of journeys.entries()) {
      const expectedHref = `#/workbench?example=${journey.example}&lesson=${journey.lesson}`;
      assert.equal(actualLinks[index].href, expectedHref);
      // A real direct load is intentional: hash-only workbench-to-workbench navigation
      // must not be allowed to conceal initialization or recovery defects.
      await page.goto(`${server.baseUrl}${expectedHref}`, { waitUntil: 'load' });
      await page.reload({ waitUntil: 'load' });
      await waitForWorkbench(page);
      assert.equal(new URL(page.url()).hash, expectedHref);
      assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), journey.example);
      assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), journey.target);
      assert.ok((await sourceText(page)).includes(journey.target), `${journey.lesson} did not restore its advertised source`);
      await assertNoRequestsDuring(session, () => compileModel(page, journey));
      if (journey.check) {
        const result = await runCheck(page, journey.check);
        assert.equal(result.kind, 'violation', `${journey.lesson} must produce its advertised violation`);
        if (journey.check === 'safety') assert.match(result.text, /deadlock/i);
        if (journey.check === 'progress') assert.match(result.text, /ANSWER/);
        if (journey.check === 'assertion') assert.match(result.text, /COMPLETES.*Fair Choice on/);
      }
    }
  });
});

test('graph transformations, independent traversal, stable overlays, and semantic exports', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'graph-trace-export', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await page.$eval('.model-name input', input => {
      input.value = 'Acceptance graph';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const original = await compileModel(page, { source: MINIMAL_SOURCE, states: 3, transitions: 4, target: 'CHOICE' });
    assert.equal(original.mode, 'dagre');
    assert.ok(await page.$('.graph-canvas canvas'), 'Dagre/Cytoscape did not draw a real canvas');
    await clickControl(page, /^Full screen$/, '.graph-renderer .viewport-controls button');
    await page.waitForFunction(() => document.fullscreenElement?.classList.contains('graph-renderer'));
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), original.layoutRevision,
      'fullscreen entry must not rerun Dagre');
    await page.waitForFunction(() => [...document.querySelectorAll('.graph-renderer .viewport-controls button')]
      .some(button => button.textContent.trim() === 'Exit full screen' && button.getClientRects().length > 0));
    await clickControl(page, /^Exit full screen$/, '.graph-renderer .viewport-controls button');
    await page.waitForFunction(() => document.fullscreenElement === null);
    // Chrome clears fullscreenElement before fullscreenchange updates Svelte's control label.
    await page.waitForFunction(() => [...document.querySelectorAll('.graph-renderer .viewport-controls button')]
      .some(button => button.textContent.trim() === 'Full screen' && !button.disabled && button.getClientRects().length > 0));
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), original.layoutRevision,
      'fullscreen exit must not rerun Dagre');
    await page.$eval('.graph-renderer', graph => {
      graph.requestFullscreen = () => Promise.reject(new Error('permission denied by test'));
    });
    await clickControl(page, /^Full screen$/, '.graph-renderer .viewport-controls button');
    await page.waitForFunction(() => document.querySelector('.fullscreen-error')?.textContent.includes('permission denied by test'));
    assert.match(await page.$eval('.fullscreen-error', status => status.textContent), /^Full screen is unavailable:/);
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), original.layoutRevision,
      'rejected fullscreen entry must not rerun Dagre');
    assert.equal(await page.evaluate(() => document.fullscreenElement), null);

    await clickControl(page, /^Text graph and state actions/);
    assert.equal(await page.$eval('.transition-details', details => details.open), false, 'transition text starts collapsed');
    await clickControl(page, /^Directed labelled transitions/, '.text-equivalent summary');
    await page.waitForSelector('.transition-details[open] tbody');
    await page.waitForFunction(() => {
      const text = document.querySelector('.text-equivalent')?.innerText ?? '';
      return ['left', 'right', 'pulse'].every(action => text.includes(action))
        && document.querySelectorAll('.text-equivalent tbody tr').length >= 4;
    });
    const graphText = await page.$eval('.text-equivalent', equivalent => equivalent.innerText);
    assert.match(graphText, /left/);
    assert.match(graphText, /right/);
    assert.match(graphText, /pulse/);

    await clickAction(page, 'left');
    assert.match(await page.$eval('.trace-summary', summary => summary.innerText), /Step\s*1\s*\/\s*1/);
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id')), original.id);
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), original.layoutRevision, 'replay must not rerun Dagre');
    await clickControl(page, /^← Back$/);
    await waitForTrace(page, 0, 1);
    await clickControl(page, /^Forward →$/);
    await waitForTrace(page, 1, 1);

    await clickControl(page, /^Minimized$/, '.graph-view-tabs button');
    await page.waitForFunction(() => document.querySelector('.graph-view-tabs button[aria-pressed="true"]')?.textContent === 'Minimized'
      && /2 states · 3 transitions/.test(document.querySelector('.graph-meta')?.textContent ?? ''));
    const minimizedId = await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id'));
    assert.notEqual(minimizedId, original.id);
    await clickControl(page, /^Determinized$/, '.graph-view-tabs button');
    await page.waitForFunction(() => document.querySelector('.graph-view-tabs button[aria-pressed="true"]')?.textContent === 'Determinized'
      && /3 states · 4 transitions/.test(document.querySelector('.graph-meta')?.textContent ?? ''));
    await clickControl(page, /^Original$/, '.graph-view-tabs button');
    await page.waitForFunction(id => document.querySelector('.graph-view-tabs button[aria-pressed="true"]')?.textContent === 'Original'
      && document.querySelector('.graph-renderer')?.getAttribute('data-graph-id') === id, {}, original.id);
    assert.match(await page.$eval('.trace-summary', summary => summary.innerText), /Step\s*1\s*\/\s*1/, 'each graph owns an independent traversal session');
    const returnedLayoutRevision = await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision'));
    await clickControl(page, /^Reset$/);
    await waitForTrace(page, 0, 0);
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), returnedLayoutRevision, 'resetting replay must not relayout the selected graph');

    await selectInspector(page, 'exports');
    await page.waitForFunction(() => document.querySelector('.export-identity')?.textContent.includes('{"kind":"original","target":"CHOICE"}'));
    const jsonBytes = await downloadControl(session, /^Graph JSON$/, 'Acceptance-graph-original.json');
    const graph = JSON.parse(jsonBytes.toString('utf8'));
    assert.equal(graph.schema, 'ltsa.lts');
    assert.equal(graph.version, 1);
    assert.equal(graph.id, original.id);
    assert.equal(graph.id, independentGraphIdentity(graph), 'export identity must independently match graph content');
    assert.equal(graph.states.length, 3);
    assert.equal(graph.transitions.length, 4);
    assert.deepEqual(new Set(graph.transitions.map(edge => edge.action)), new Set(['left', 'right', 'pulse']));

    const aut = (await downloadControl(session, /^AUT$/, 'Acceptance-graph-original.aut')).toString('utf8');
    assert.match(aut, /^des\(0,4,3\)\n/);
    assert.equal(aut.trim().split('\n').length - 1, 4);
    assert.match(aut, /"left"|"right"|"pulse"/);
    const dot = (await downloadControl(session, /^DOT$/, 'Acceptance-graph-original.dot')).toString('utf8');
    assert.match(dot, /^digraph "CHOICE" \{/);
    assert.match(dot, /rankdir=LR/);
    assert.equal((dot.match(/^\s*state_\d+\s*\[/gm) ?? []).length, 3, 'DOT must declare exactly one node per state');
    const source = await downloadControl(session, /^UTF-8 source$/, 'Acceptance-graph.fsp');
    assert.deepEqual(source, Buffer.from(MINIMAL_SOURCE, 'utf8'));
    await runAxe(session, 'compiled-graph-and-exports');
    assert.deepEqual(graph.provenance, { kind: 'original', target: 'CHOICE' }, 'exporting the selected Original must preserve its own provenance after equivalent transformations');
  });
});

test('Safety and Progress expose replayable, provenance-checked witnesses', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'checks-witnesses', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await page.$eval('.model-name input', input => {
      input.value = 'Witness';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const compiled = await compileModel(page, { source: 'P = (start -> STOP).', states: 2, transitions: 1, target: 'P' });
    const sourceRevision = Number((await page.$eval('.revision', revision => revision.textContent)).match(/\d+/)?.[0]);
    assert.ok(Number.isInteger(sourceRevision));
    const safety = await runCheck(page, 'safety');
    assert.equal(safety.kind, 'violation');
    assert.match(safety.text, /Reachable deadlock in state 1/);
    assert.match(safety.text, /1 prefix transition · 0 cycle transitions/);
    await clickControl(page, /^Load witness in traversal$/);
    await page.waitForSelector('.trace-history');
    await clickControl(page, /^Trace history/);
    assert.match(await page.$eval('.trace-controls', controls => controls.innerText), /start/);
    await clickControl(page, /^Text graph and state actions/);
    await clickControl(page, /^Directed labelled transitions/, '.text-equivalent summary');
    await page.waitForSelector('.text-equivalent[open] .transition-details[open] tr[data-overlays~="witness"]', { visible: true });
    assert.ok(await page.$('.text-graph tr[data-overlays~="witness"]'), 'the witness overlay must have a visible textual equivalent');
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), compiled.layoutRevision);

    await selectInspector(page, 'exports');
    const checkBytes = await downloadControl(session, /^Check & witnesses$/, 'Witness-check.json');
    const check = JSON.parse(checkBytes.toString('utf8'));
    assert.equal(check.target, 'P');
    assert.equal(check.document.version, sourceRevision);
    assert.match(check.document.uri, /^file:\/\/\/workspace\//);
    assert.equal(check.result.kind, 'violation');
    assert.equal(check.result.failure, 'deadlock');
    assert.deepEqual(check.result.witness.prefix.map(edge => edge.action), ['start']);
    assert.deepEqual(check.result.witness.cycle, []);
    assert.ok(check.result.witness.assumptions);

    const progressSource = `POLLER = (ask -> DECIDE),
DECIDE = (ignore -> LOOP | answer -> DECIDE),
LOOP = (retry -> LOOP).
progress ANSWER = {answer}`;
    await page.select('[data-testid="target-input"]', '');
    await compileModel(page, { source: progressSource, states: 3, transitions: 4, target: 'POLLER' });
    const progress = await runCheck(page, 'progress');
    assert.equal(progress.kind, 'violation');
    assert.match(progress.text, /ANSWER/);
    assert.match(progress.text, /2 prefix transitions · 1 cycle transition/);
    await clickControl(page, /^Load witness in traversal$/);
    await waitForTrace(page, 3, 3);
    await clickControl(page, /^Trace history/);
    assert.match(await page.$eval('.trace-history', history => history.innerText), /ask[\s\S]*ignore[\s\S]*retry/, 'replay must include both the prefix and the lasso cycle');
  });
});

test('explicit edits cancel pending work, invalidate all derived state, and retain accessible errors', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'explicit-edit-invalidation', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await session.setAnalysisDelay(750);
    const initialWorkers = await session.workerRecords();
    const languageId = initialWorkers.find(worker => worker.active && worker.kind === 'language')?.id;
    assert.ok(languageId, 'the language Worker must start before analysis is cancelled');
    await setSource(page, 'P = (old -> P).');
    await clickControl(page, /^Compile$/);
    await page.waitForSelector('[data-testid="cancel-analysis"]');
    const changedAt = Date.now();
    await setSource(page, 'P = (new -> P).');
    await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
      && /Source changed/.test(document.querySelector('.analysis-notice')?.textContent ?? ''));
    assert.ok(Date.now() - changedAt <= ADR_GATES.workerReplacementReadyMs, 'edit-triggered analysis replacement missed the 1 second ADR gate');
    assert.equal(await sourceText(page), 'P = (new -> P).');
    assert.equal(await page.$('.graph-renderer'), null);
    const afterEdit = await session.workerRecords();
    assert.ok(afterEdit.find(worker => worker.id === languageId)?.active, 'editing must not replace the language Worker');
    assert.equal(afterEdit.filter(worker => worker.active).length, 2);
    assert.ok(afterEdit.some(worker => worker.kind === 'analysis' && !worker.active), 'the stale analysis Worker was not terminated');

    await session.setAnalysisDelay(0);
    await compileModel(page, { states: 1, transitions: 1, target: 'P' });
    assert.match(await page.$eval('.action-list', actions => actions.innerText), /new/);
    assert.doesNotMatch(await page.$eval('.action-list', actions => actions.innerText), /old/);

    await setSource(page, 'P = (new -> ).');
    assert.equal(await page.$('.graph-renderer'), null, 'an explicit edit must synchronously remove the old graph');
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /Source changed/);
    await selectInspector(page, 'exports');
    assert.ok(await page.$eval('.export-panel button', button => button.disabled), 'graph export must be disabled after invalidation');
    const invalid = await compileModel(page, { expect: 'error' });
    assert.match(invalid.message, /Expected|Unexpected|process|action/i);
    await page.waitForSelector('.cm-lintRange-error', { timeout: 5_000 });
    await runAxe(session, 'invalid-source-error');
  });
});

test('CodeMirror language controls use the real Worker and update the authoritative source', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'language-ui-features', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const source = 'P = (go -> P),\nQ = (back -> P).';
    await setSource(page, source);
    await session.captureWorkerResponses(true);
    const useOffset = source.lastIndexOf('P');
    const evidence = {};

    await setEditorCursor(page, useOffset);
    await page.mouse.move(0, 0);
    const hoverPoint = await page.evaluate(offset => {
      const view = document.querySelector('.cm-content')?.cmTile?.root?.view;
      const coordinates = view?.coordsAtPos(offset);
      if (!coordinates) return null;
      return { x: coordinates.left + 2, y: (coordinates.top + coordinates.bottom) / 2 };
    }, useOffset);
    assert.ok(hoverPoint, 'CodeMirror must expose real coordinates for the hovered process use');
    evidence.hover = await languageRequest(session, 'textDocument/hover', () => page.mouse.move(hoverPoint.x, hoverPoint.y));
    await page.waitForSelector('.cm-lsp-hover-tooltip');
    assert.match(await page.$eval('.cm-lsp-hover-tooltip', tooltip => tooltip.textContent), /P/);
    await page.mouse.move(0, 0);

    await setEditorCursor(page, useOffset + 1);
    evidence.completion = await languageRequest(session, 'textDocument/completion', async () => {
      await page.keyboard.down('Control');
      await page.keyboard.press('Space');
      await page.keyboard.up('Control');
    });
    await page.waitForSelector('.cm-tooltip-autocomplete');
    assert.ok(await page.$$eval('.cm-tooltip-autocomplete .cm-completionLabel', labels => labels.some(label => label.textContent === 'P')),
      'completion must offer the declared process P');
    await page.keyboard.press('Escape');

    await setEditorCursor(page, useOffset);
    evidence.definition = await languageRequest(session, 'textDocument/definition', () => page.keyboard.press('F12'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.cmTile?.root?.view?.state.selection.main.anchor === 0,
      {}, 'F12 did not select the declaration at offset zero');

    await setEditorCursor(page, useOffset);
    evidence.references = await languageRequest(session, 'textDocument/references', async () => {
      // Puppeteer does not accept the combined Shift+F12 spelling on every version.
      await page.keyboard.down('Shift');
      await page.keyboard.press('F12');
      await page.keyboard.up('Shift');
    });
    await page.waitForSelector('.cm-lsp-reference-panel[role="listbox"]');
    const referenceCount = await page.$$eval('.cm-lsp-reference-panel [role="option"]', options => options.length);
    assert.ok(referenceCount >= 3, 'references must include the declaration and both process uses');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.cm-lsp-reference-panel'));

    await setEditorCursor(page, useOffset);
    evidence.rename = await languageRequest(session, 'textDocument/rename', async () => {
      await page.keyboard.press('F2');
      await page.waitForSelector('.cm-lsp-rename-panel input[name="name"]');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.sendCharacter('RENAMED');
      await page.keyboard.press('Enter');
    });
    const renamed = 'RENAMED = (go -> RENAMED),\nQ = (back -> RENAMED).';
    await page.waitForFunction(expected => document.querySelector('.cm-content')?.innerText === expected, {}, renamed);

    const unformatted = 'RENAMED=(go->RENAMED),\nQ=(back->RENAMED).';
    // CodeMirror supplies tab size and space insertion, not insertFinalNewline.
    const formatted = 'RENAMED = (go -> RENAMED),\nQ = (back -> RENAMED).';
    await setSource(page, unformatted);
    evidence.formatting = await languageRequest(session, 'textDocument/formatting', () => clickControl(page, /^Format$/));
    await page.waitForFunction(expected => document.querySelector('.cm-content')?.innerText === expected, {}, formatted);

    evidence.outline = await languageRequest(session, 'textDocument/documentSymbol', () => clickControl(page, /^Outline$/));
    await page.waitForFunction(() => /RENAMED/.test(document.querySelector('.outline-panel')?.textContent ?? ''));
    assert.match(evidence.outline.resultPreview, /"name":"Q"/,
      'the outline Worker result must retain the local Q state even though the UI lists top-level entries');

    evidence.workspaceSymbols = await languageRequest(session, 'workspace/symbol', () => clickControl(page, /^Workspace symbols$/));
    await page.waitForFunction(() => /RENAMED/.test(document.querySelector('.symbol-results')?.textContent ?? '')
      && /Q/.test(document.querySelector('.symbol-results')?.textContent ?? ''));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));

    await compileModel(page, { states: 1, transitions: 1, target: 'RENAMED' });
    await assertRealWorkers(session, { requireAnalysisActivity: true });
    await writeArtifact('language-ui-features/report.json', {
      referenceCount,
      renamed,
      formatted,
      operations: Object.fromEntries(Object.entries(evidence).map(([name, request]) => [name, {
        method: request.method,
        durationMs: request.durationMs,
        resultCount: request.resultCount,
        resultPreview: request.resultPreview,
      }])),
    });
  });
});

test('real editor edits preserve the current document after the ADR diagnostic debounce', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'language-ui-debounce', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const source = 'P = (a -> P).';
    await setSource(page, source);
    const samples = [];
    for (const edit of ['space', false, true, false]) {
      const sample = await diagnosticSample(session, edit);
      assert.equal(sample.reconstructedSourceMatches, true);
      samples.push({ edit: edit === 'space' ? 'Space' : edit ? 'insert x' : 'Backspace', ...sample });
    }
    await writeArtifact('language-ui-debounce/report.json', {
      ...await benchmarkReportProvenance(browser),
      artifactSha256: pagesArtifactSha256(),
      contract: 'ADR 0005 §7, ADR 0009, and ADR 0008 §7: full or incremental UTF-16 didChange reconstructs the current source, and diagnostics publish only after the fixed 150 ms debounce following every latest edit; ADR 0009 changes synchronization granularity, not the debounce',
      requiredDebounceMs: 150,
      samples,
    });
    for (const sample of samples) {
      assert.ok(sample.debounceMs >= 149,
        `${sample.edit} synchronized after ${sample.debounceMs.toFixed(1)} ms (${sample.inputEvent}), before the 150 ms debounce; completion-triggered sync must not publish early diagnostics`);
    }
  });
});

test('live analysis ignores duplicates and rejects stale or malformed responses without poisoning recovery', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'analysis-adversarial-responses', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await setSource(page, 'P = (go -> P).');
    await session.captureWorkerResponses(true);
    const languageId = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'language')?.id;
    assert.ok(languageId);
    const evidence = [];

    const beginCompile = async () => {
      const previousGraphId = await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id')).catch(() => null);
      await session.setAnalysisDelay(750);
      await clickControl(page, /^Compile$/);
      await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'busy');
      const analysis = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
      const request = analysis?.operationLog.at(-1);
      assert.equal(request?.operation, 'compile');
      return { workerId: analysis.id, request, previousGraphId };
    };
    const responseFor = (request, overrides = {}) => ({
      protocol: 'ltsa.analysis',
      version: 1,
      generation: request.generation,
      requestId: request.requestId,
      document: request.document,
      target: request.target,
      operation: 'compile',
      ok: false,
      diagnostics: [{ code: 'synthetic-failure', severity: 'error', message: 'Synthetic failure', span: null, operation: 'compile' }],
      ...overrides,
    });
    const expectRejection = async (message, previousGraphId) => {
      await page.waitForFunction(expected => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
        && document.querySelector('.toast')?.textContent.includes(expected), {}, message);
      const currentGraphId = await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id')).catch(() => null);
      assert.equal(currentGraphId, previousGraphId,
        'a rejected recompile must not replace the last complete graph with partial output');
    };
    const recover = async () => {
      await session.setAnalysisDelay(0);
      const graph = await compileModel(page, { states: 1, transitions: 1, target: 'P' });
      const analysis = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
      assert.ok(analysis.fullResponses.some(response => response.requestId === analysis.operationLog.at(-1)?.requestId && response.ok));
      return graph;
    };

    const stale = await beginCompile();
    await session.emitWorkerMessage(stale.workerId, responseFor(stale.request, { generation: stale.request.generation - 1 }));
    await expectRejection('Analysis response identity or document version is stale', stale.previousGraphId);
    evidence.push({ case: 'stale generation', requestId: stale.request.requestId });
    await session.emitWorkerMessage(stale.workerId, responseFor(stale.request, { generation: stale.request.generation - 1 }));
    await recover();

    const malformed = await beginCompile();
    await session.emitWorkerMessage(malformed.workerId, { requestId: malformed.request.requestId });
    await expectRejection('Analysis Worker returned a malformed response', malformed.previousGraphId);
    evidence.push({ case: 'malformed response', requestId: malformed.request.requestId });
    await session.emitWorkerMessage(malformed.workerId, { requestId: malformed.request.requestId });
    await recover();

    const duplicateSource = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
    const previousRequest = duplicateSource.operationLog.at(-1);
    const duplicate = duplicateSource.fullResponses.find(response => response.requestId === previousRequest.requestId && response.ok);
    assert.ok(duplicate, 'a real successful response is required for the duplicate-response check');
    const current = await beginCompile();
    await session.emitWorkerMessage(current.workerId, duplicate);
    await session.setAnalysisDelay(0);
    await page.waitForFunction(() => /^Compiled P: 1 states and 1 transitions\./.test(document.querySelector('.analysis-notice')?.textContent ?? '')
      && !!document.querySelector('#inspector-panel > .trace-controls'));
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id') !== null), true);
    evidence.push({ case: 'duplicate old success during a newer request', ignoredRequestId: previousRequest.requestId, currentRequestId: current.request.requestId });

    const queueAnalysis = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
    const compilesBefore = queueAnalysis.operationLog.filter(request => request.operation === 'compile').length;
    await session.setAnalysisDelay(30_000);
    await clickControl(page, /^Compile$/);
    await page.waitForSelector('[data-testid="cancel-analysis"]');
    await page.keyboard.down('Control');
    for (let index = 0; index < 40; index++) await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
    const bounded = (await session.workerRecords()).find(worker => worker.id === queueAnalysis.id);
    assert.equal(bounded.operationLog.filter(request => request.operation === 'compile').length, compilesBefore + 1,
      'rapid compile commands must not amplify one busy operation into an unbounded obsolete queue');
    await clickControl(page, /^Cancel analysis$/);
    await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready');
    assert.ok((await session.workerRecords()).find(worker => worker.id === languageId)?.active, 'analysis cancellation must preserve the language Worker');
    evidence.push({ case: 'rapid commands and cancellation', compileRequestsAdded: 1, attempts: 40 });
    await session.setAnalysisDelay(0);
    await compileModel(page, { states: 1, transitions: 1, target: 'P' });
    await writeArtifact('analysis-adversarial-responses/report.json', evidence);
  });
});

test('real analysis Worker rejects malformed identities, stale handles, and corrupted snapshots or witnesses atomically', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'analysis-protocol-boundaries', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await session.captureWorkerResponses(true);
    await compileModel(page, { source: 'P = (go -> P).', states: 1, transitions: 1, target: 'P' });
    const analysis = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
    const compiledRequest = analysis.operationLog.find(request => request.operation === 'compile');
    const compiled = analysis.fullResponses.find(response => response.requestId === compiledRequest.requestId && response.ok);
    assert.ok(compiled?.result?.model?.modelId && compiled?.result?.original?.id);
    const modelId = compiled.result.model.modelId;
    const graphId = compiled.result.original.id;
    const traversal = analysis.fullResponses.find(response => response.operation === 'traversal.create' && response.ok);
    assert.ok(traversal?.result?.snapshot, 'the UI compilation must retain its real traversal snapshot');
    const corruptedSnapshot = { ...traversal.result.snapshot, currentState: 999999 };
    const cases = [
      { name: 'unsupported protocol', operation: 'compile', payload: { source: 'P = (go -> P).' }, overrides: { protocol: 'ltsa.other' }, code: 'unsupported-protocol' },
      { name: 'unsupported version', operation: 'compile', payload: { source: 'P = (go -> P).' }, overrides: { version: 999 }, code: 'unsupported-protocol' },
      { name: 'malformed document', operation: 'compile', payload: { source: 'P = (go -> P).' }, overrides: { document: { uri: '', version: -1 } }, code: 'malformed-request' },
      { name: 'unknown operation', operation: 'not.real', payload: {}, code: 'unknown-operation' },
      { name: 'stale generation', operation: 'graph.original', payload: { modelId }, overrides: { generation: compiledRequest.generation - 1 }, code: 'stale-generation' },
      { name: 'stale document', operation: 'graph.original', payload: { modelId }, overrides: { document: { ...compiledRequest.document, version: compiledRequest.document.version - 1 } }, code: 'stale-document' },
      { name: 'unknown model', operation: 'graph.original', payload: { modelId: 'm1:missing' }, code: 'unknown-model' },
      { name: 'unknown graph', operation: 'graph.document', payload: { modelId, graphId: 'g-missing' }, code: 'unknown-graph' },
      { name: 'unknown session', operation: 'traversal.snapshot', payload: { sessionId: 's1:missing' }, code: 'unknown-session' },
      { name: 'unsupported snapshot schema', operation: 'traversal.restore', payload: { modelId, graphId, snapshot: { schema: 'ltsa.traversal', version: 999 } }, code: 'unsupported-schema' },
      { name: 'corrupted traversal snapshot', operation: 'traversal.restore', payload: { modelId, graphId, snapshot: corruptedSnapshot }, code: 'invalid-snapshot' },
      { name: 'unsupported witness schema', operation: 'witness.validate', payload: { modelId, graphId, witness: { graph: graphId, prefix: [] } }, code: 'unsupported-schema' },
      { name: 'corrupted witness', operation: 'witness.validate', payload: { modelId, graphId, witness: {
        schema: 'ltsa.witness', version: 1, graph: graphId, kind: 'safety',
        assumptions: { fairChoice: null }, prefix: [{ id: 999999, from: 0, to: 0, action: 'go' }],
        cycle: [], failure: 'deadlock', state: 0,
      } }, code: 'invalid-witness' },
    ];
    const evidence = [];
    for (const item of cases) {
      const { request, response, full } = await analysisRequest(session, item.operation, item.payload, { overrides: item.overrides });
      assert.equal(response.ok, false, `${item.name} must fail explicitly`);
      assert.equal(full.ok, false);
      assert.equal(full.diagnostics?.[0]?.code, item.code, `${item.name} returned the wrong structured diagnostic`);
      assert.equal(full.result, undefined, `${item.name} must not return partial success`);
      evidence.push({ case: item.name, requestId: request.requestId, code: full.diagnostics[0].code, message: full.diagnostics[0].message });
    }
    const finalRecords = await session.workerRecords();
    const finalAnalysis = finalRecords.find(worker => worker.id === analysis.id);
    for (const item of evidence) {
      assert.equal(finalAnalysis.responses.filter(response => response.requestId === item.requestId && !response.synthetic).length, 1,
        `${item.case} must settle exactly once`);
    }
    await compileModel(page, { states: 1, transitions: 1, target: 'P' });
    await assertRealWorkers(session, { requireAnalysisActivity: true });
    await writeArtifact('analysis-protocol-boundaries/report.json', evidence);
  });
});

test('code visibility stays available before compilation and in every Inspector view', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'code-visibility-toggle', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const waitForToggle = async label => {
      await page.waitForFunction(expected => {
        const button = document.querySelector('[data-testid="animation-workspace-toggle"]');
        return button && button.textContent.trim() === expected && !button.disabled && button.getClientRects().length > 0;
      }, {}, label);
    };
    const cycle = async () => {
      await waitForToggle('Hide code');
      await clickControl(page, /^Hide code$/, '[data-testid="animation-workspace-toggle"]');
      await page.waitForFunction(() => document.querySelector('.workbench-grid')?.classList.contains('code-hidden')
        && document.querySelector('.source-panel')?.getClientRects().length === 0);
      await waitForToggle('Show code');
      assert.equal(await page.$eval('[data-testid="animation-workspace-toggle"]', button => button.getAttribute('aria-pressed')), 'true');
      await clickControl(page, /^Show code$/, '[data-testid="animation-workspace-toggle"]');
      await page.waitForFunction(() => !document.querySelector('.workbench-grid')?.classList.contains('code-hidden')
        && document.querySelector('.source-panel')?.getClientRects().length > 0);
      await waitForToggle('Hide code');
    };

    await cycle();
    await selectInspector(page, 'checks');
    await cycle();
    await selectInspector(page, 'exports');
    await cycle();
    await selectInspector(page, 'graph');
    await setSource(page, MINIMAL_SOURCE);
    await session.setAnalysisDelay(750);
    await clickControl(page, /^Compile$/);
    await page.waitForSelector('[data-testid="cancel-analysis"]');
    await cycle();
    await page.waitForFunction(() => /^Compiled CHOICE: 3 states and 4 transitions\./.test(document.querySelector('.analysis-notice')?.textContent ?? '')
      && document.querySelector('#inspector-panel > .trace-controls')
      && document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready');
    await session.setAnalysisDelay(0);
    await cycle();
    await runAxe(session, 'code-visibility-toggle');
  });
});

test('component animation supports an aligned, code-free workspace at an inconclusive composition limit', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'animation-limit', { url: `${server.baseUrl}#/workbench?example=animation-budget&lesson=animation`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), 'animation-budget');
    await compileModel(page, { expect: 'inconclusive' });
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /Component animation remains available/);
    await selectInspector(page, 'animation');
    assert.match(await page.$eval('.inspector-empty', empty => empty.innerText), /10 component graphs retained for MANY_CELLS/);
    await runAxe(session, 'composition-limit');
    await clickControl(page, /^Start synchronized animation$/);
    await page.waitForSelector('.animation-controls');
    assert.equal(await page.$$eval('.component-states > div', components => components.length), 10);
    assert.equal(await page.$$eval('.component-graphs .graph-renderer', graphs => graphs.length), 10);
    const layoutRevisions = await page.$$eval('.component-graphs .graph-renderer', graphs => graphs.map(graph => graph.getAttribute('data-layout-revision')));
    const ordinaryInspectorWidth = await page.$eval('.inspector-panel', panel => panel.getBoundingClientRect().width);
    assert.equal(await page.$eval('[data-testid="animation-workspace-toggle"]', button => button.getAttribute('aria-pressed')), 'false');
    await clickControl(page, /^Hide code$/, '[data-testid="animation-workspace-toggle"]');
    await page.waitForFunction(() => document.querySelector('.workbench-grid')?.classList.contains('animation-focus')
      && document.querySelector('.source-panel')?.getClientRects().length === 0);
    const focusedLayout = await page.evaluate(() => {
      const bounds = selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      return {
        graphs: bounds('.component-graphs'),
        actions: bounds('.animation-controls'),
        inspector: bounds('.inspector-panel'),
        firstGraph: bounds('.component-graphs .graph-renderer'),
        firstCanvas: bounds('.component-graphs .graph-canvas'),
        viewport: innerWidth,
        content: document.documentElement.scrollWidth,
      };
    });
    assert.ok(focusedLayout.inspector.width > ordinaryInspectorWidth, 'Hide code must give the Inspector more space');
    assert.ok(focusedLayout.actions.left >= focusedLayout.graphs.right - 1,
      `expanded actions must be right of the graphs: ${JSON.stringify(focusedLayout)}`);
    assert.ok(Math.abs(focusedLayout.actions.top - focusedLayout.graphs.top) <= 1,
      `expanded graphs and actions must share the top of the workspace: ${JSON.stringify(focusedLayout)}`);
    assert.ok(focusedLayout.firstCanvas.height >= 260 && focusedLayout.firstCanvas.bottom <= focusedLayout.firstGraph.bottom + 1,
      `expanded grid rows must not clip component canvases: ${JSON.stringify(focusedLayout)}`);
    assert.ok(focusedLayout.content <= focusedLayout.viewport + 1, `expanded animation overflows: ${JSON.stringify(focusedLayout)}`);
    assert.deepEqual(await page.$$eval('.component-graphs .graph-renderer', graphs => graphs.map(graph => graph.getAttribute('data-layout-revision'))), layoutRevisions,
      'Hide code must not rerun component Dagre layouts');
    await clickAction(page, 'cell.1.flip', '.animation-controls');
    assert.match(await page.$eval('.animation-controls .trace-summary', summary => summary.innerText), /Last action cell\.1\.flip/);
    assert.match(await page.$eval('.animation-controls .trace-summary', summary => summary.innerText), /Step\s*1\s*\/\s*1/);
    assert.equal(await page.$$eval('.component-states > div.participant', components => components.length), 1);
    assert.match(await page.$eval('.animation-controls', controls => controls.innerText), /1 participant/);
    await clickControl(page, /^← Back$/, '.animation-controls button');
    await waitForTrace(page, 0, 1, '.animation-controls');
    await clickControl(page, /^Forward →$/, '.animation-controls button');
    await waitForTrace(page, 1, 1, '.animation-controls');
    await clickControl(page, /^Reset$/, '.animation-controls button');
    await waitForTrace(page, 0, 0, '.animation-controls');
    await runAxe(session, 'synchronized-animation-focus');
    await page.screenshot({ path: resolve(session.directory, 'animation-hide-code.png') });
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await page.waitForFunction(() => {
      const graphs = document.querySelector('.component-graphs')?.getBoundingClientRect();
      const actions = document.querySelector('.animation-controls')?.getBoundingClientRect();
      return graphs && actions && actions.top >= graphs.bottom - 1;
    });
    const narrowDimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(narrowDimensions.content <= narrowDimensions.viewport + 1,
      `narrow expanded animation overflows: ${JSON.stringify(narrowDimensions)}`);
    assert.deepEqual(await page.$$eval('.component-graphs .graph-renderer', graphs => graphs.map(graph => graph.getAttribute('data-layout-revision'))), layoutRevisions,
      'responsive changes must not rerun component layouts');
    await runAxe(session, 'synchronized-animation-focus-mobile');
    await page.screenshot({ path: resolve(session.directory, 'animation-hide-code-mobile.png') });
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await clickControl(page, /^Show code$/, '[data-testid="animation-workspace-toggle"]');
    await page.waitForFunction(() => !document.querySelector('.workbench-grid')?.classList.contains('animation-focus')
      && document.querySelector('.source-panel')?.getClientRects().length > 0);
    assert.deepEqual(await page.$$eval('.component-graphs .graph-renderer', graphs => graphs.map(graph => graph.getAttribute('data-layout-revision'))), layoutRevisions,
      'Show code must not recreate component graphs');
    await waitForTrace(page, 0, 0, '.animation-controls');
    await runAxe(session, 'synchronized-animation');
  });
});

test('controlled target selection defaults to the fully synchronized last composition', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'target-discovery-synchronization', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async page => {
    const labels = scope => page.$$eval(`${scope} .action-list button code`, elements => elements.map(element => element.textContent));
    await setSource(page, COFFEE_MACHINE_SOURCE);
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.tagName), 'SELECT');
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), '', 'Automatic remains selected before discovery');

    await compileModel(page, { states: 118, transitions: 468, target: 'COFFEE_MACHINE_AND_USERS' });
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /Automatic selection picked COFFEE_MACHINE_AND_USERS with the last-composition preference/);
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), '', 'the automatic choice is not converted into an explicit target');
    assert.match(await page.$eval('#target-help', help => help.textContent), /COFFEE_MACHINE_AND_USERS/);
    const controlTops = await page.evaluate(() => [
      document.querySelector('[data-testid="example-select"]').getBoundingClientRect().top,
      document.querySelector('[data-testid="target-input"]').getBoundingClientRect().top,
      document.querySelector('.model-name input').getBoundingClientRect().top,
    ]);
    assert.ok(Math.max(...controlTops) - Math.min(...controlTops) <= 1,
      `discovered-target help must not disalign the select: ${JSON.stringify(controlTops)}`);
    const discovered = await page.$$eval('[data-testid="target-input"] option', options => options.map(option => option.value));
    assert.ok(discovered.includes('USERS'));
    assert.ok(discovered.includes('COFFEE_MACHINE_AND_USERS'));
    assert.equal(await page.$('[data-testid="target-input"][list]'), null, 'targets do not accept arbitrary free text');

    await page.select('[data-testid="target-input"]', 'USERS');
    await compileModel(page, { states: 100, transitions: 260, target: 'USERS' });
    await page.select('[data-testid="target-input"]', 'COFFEE_MACHINE_AND_USERS');
    await compileModel(page, { states: 118, transitions: 468, target: 'COFFEE_MACHINE_AND_USERS' });
    for (const [user, want] of [['a', 'a.want_coffee'], ['b', 'b.want_tea']]) {
      const other = user === 'a' ? 'b' : 'a';
      await clickAction(page, want);
      await clickAction(page, `${user}.acquire`);
      const eligible = await labels('#inspector-panel > .trace-controls');
      assert.ok(!eligible.includes(`${other}.acquire`), `${other}.acquire must wait for the held lock`);
      assert.deepEqual(eligible.filter(action => action.startsWith(`${user}.read_sugar_level.`)), [`${user}.read_sugar_level.1`]);
      await clickControl(page, /^Reset$/, '#inspector-panel > .trace-controls button');
      await waitForTrace(page, 0, 0);
    }

    await selectInspector(page, 'animation');
    assert.equal(await page.$eval('#inspector-tab-graph', tab => tab.getAttribute('aria-selected')), 'true');
    assert.equal(await page.$('#inspector-tab-animation'), null, 'animation is a visualization option, not a separate inspector');
    await clickControl(page, /^Start synchronized animation$/);
    await page.waitForSelector('.animation-controls');
    for (const [user, want] of [['a', 'a.want_coffee'], ['b', 'b.want_tea']]) {
      const other = user === 'a' ? 'b' : 'a';
      await clickAction(page, want, '.animation-controls');
      await clickAction(page, `${user}.acquire`, '.animation-controls');
      const eligible = await labels('.animation-controls');
      assert.ok(!eligible.includes(`${other}.acquire`), `${other}.acquire must wait for the held component lock`);
      assert.deepEqual(eligible.filter(action => action.startsWith(`${user}.read_sugar_level.`)), [`${user}.read_sugar_level.1`]);
      await clickControl(page, /^Reset$/, '.animation-controls button');
      await waitForTrace(page, 0, 0, '.animation-controls');
    }
  });
});

test('Save now persists the current determinization draft and confirms a successful write', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'determinization-save-now', {
    url: `${server.baseUrl}#/workbench?example=determinization&lesson=transformations`, allowedBasePath: '/ltsa.ts/',
  }, async page => {
    await compileModel(page, { states: 6, transitions: 6, target: 'P' });
    await clickControl(page, /^Determinized$/, '.graph-view-tabs button');
    await page.waitForFunction(() => [...document.querySelectorAll('.graph-view-tabs button')]
      .find(button => button.textContent.trim() === 'Determinized')?.getAttribute('aria-pressed') === 'true');
    const modifiedSource = `${await sourceText(page)}\n// Saved explicitly from the determinization example.`;
    await setSource(page, modifiedSource);
    await saveNow(page);
    assert.equal((await storedActiveDocument(page)).source, modifiedSource, 'Save now must flush the current editor source');
    assert.equal((await storedActiveDocument(page)).modifiedFromExample, true);
    assert.ok(await page.$('.toast'), 'a successful explicit save must provide visible confirmation');
    assert.match(await page.$eval('.toast', toast => toast.textContent), /Saved locally/);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    await page.waitForSelector('[role="dialog"]');
    await clickControl(page, /^Resume modified draft$/);
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    assert.equal(await sourceText(page), modifiedSource);
  });
});

test('source, target, named models, UTF-8/Latin-1 imports, and invalid drafts round-trip', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'persistence-roundtrip', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const savedSource = '// Café 😀 source survives exactly\nSAVED = (open -> close -> SAVED).';
    await setSource(page, savedSource);
    await page.$eval('.model-name input', input => {
      input.value = 'Acceptance UTF8';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await compileModel(page, { target: 'SAVED' });
    await page.select('[data-testid="target-input"]', 'SAVED');
    await saveNow(page);
    assert.deepEqual(await storedActiveDocument(page), {
      id: (await storedActiveDocument(page)).id,
      kind: 'draft',
      source: savedSource,
      target: 'SAVED',
      name: 'Acceptance UTF8',
      example: null,
      modifiedFromExample: false,
      updatedAt: (await storedActiveDocument(page)).updatedAt,
    });
    await clickControl(page, /^Models$/);
    await clickControl(page, /^Save named model$/);
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await saveNow(page);
    assert.equal((await storedActiveDocument(page)).kind, 'named');

    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await sourceText(page), savedSource);
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'SAVED');
    assert.equal((await storedActiveDocument(page)).kind, 'named');
    assert.equal(await page.$('.graph-renderer'), null);

    const utf8Source = '// UTF-8 café 😀\nIMPORTED = (read -> write -> IMPORTED).';
    await importSource(session, 'unicode-model.fsp', Buffer.from(utf8Source, 'utf8'));
    await page.waitForFunction(expected => document.querySelector('.cm-content')?.innerText === expected, {}, utf8Source);
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /unicode-model\.fsp as utf-8/);
    await saveNow(page);
    assert.equal((await storedActiveDocument(page)).source, utf8Source);
    const utf8Download = await downloadControl(session, /^Export source$/, 'unicode-model.fsp');
    assert.deepEqual(utf8Download, Buffer.from(utf8Source, 'utf8'));

    const latinSource = '// Legacy café\nLATIN = (read -> write -> LATIN).';
    await importSource(session, 'latin-model.lts', Buffer.from(latinSource, 'latin1'));
    await page.waitForFunction(expected => document.querySelector('.cm-content')?.innerText === expected, {}, latinSource);
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /latin-model\.lts as iso-8859-1/);
    const latinDownload = await downloadControl(session, /^Export source$/, 'latin-model.fsp');
    assert.deepEqual(latinDownload, Buffer.from(latinSource, 'utf8'), 'Latin-1 fallback must be re-exported as real UTF-8');

    const invalidSource = '// Uncompiled 😀 draft\nBROKEN = (go -> ).';
    await setSource(page, invalidSource);
    const invalidDownload = await downloadControl(session, /^Export source$/, 'latin-model.fsp');
    assert.deepEqual(invalidDownload, Buffer.from(invalidSource, 'utf8'), 'invalid and uncompiled source must remain exportable byte-for-byte');

    await importSource(session, 'too-large.fsp', Buffer.alloc(2 * 1024 * 1024 + 1, 32));
    await page.waitForFunction(() => /2 MiB source-import limit/.test(document.querySelector('.toast')?.textContent ?? ''));
    assert.equal(await sourceText(page), invalidSource, 'a rejected import must not destroy current work');
  });
});

test('storage denial preserves the current source and the UTF-8 export fallback', async t => {
  await withPage(t, browser, 'storage-denied', {
    url: `${server.baseUrl}#/workbench`,
    allowedBasePath: '/ltsa.ts/',
    initScript: key => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException('Acceptance-simulated quota denial', 'QuotaExceededError');
        return original.call(this, name, value);
      };
    },
    initArgs: ['ltsa.web.sources.v1'],
  }, async (page, session) => {
    const source = '// Storage may fail 😀\nRECOVER = (export -> RECOVER).';
    await setSource(page, source);
    await saveNow(page);
    assert.match(await page.$eval('[data-testid="save-status"]', status => status.textContent), /Local save unavailable/);
    assert.match(await page.$eval('.save-error', error => error.textContent), /Previous saves are unchanged; current source remains in this tab/);
    assert.equal(await sourceText(page), source);
    const downloaded = await downloadControl(session, /^Export source$/, 'Untitled-model.fsp');
    assert.deepEqual(downloaded, Buffer.from(source, 'utf8'));
  });
});

test('multi-tab conflicts preserve both sources and support copy or explicit stored-version recovery', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'storage-multi-tab-conflict', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const localSource = 'LOCAL = (local -> LOCAL).';
    const otherSource = 'OTHER = (other -> OTHER).';
    const finalSource = 'FINAL = (final -> FINAL).';
    await setSource(page, localSource);
    await saveNow(page);
    const other = await session.context.newPage();
    try {
      await other.goto(`${server.baseUrl}#/workbench`, { waitUntil: 'load' });
      await waitForWorkbench(other);
      await setSource(other, otherSource);
      await saveNow(other);
      await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent === 'Save conflict');
      assert.equal(await sourceText(page), localSource, 'a storage event must never overwrite this tab');
      assert.equal((await storedActiveDocument(page)).source, otherSource);

      await clickControl(page, /^Save this version as a copy$/);
      await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent === 'Saved locally');
      assert.equal(await sourceText(page), localSource);
      const merged = await page.evaluate(key => {
        const envelope = JSON.parse(localStorage.getItem(key));
        return {
          active: [...envelope.drafts, ...envelope.models].find(document => document.id === envelope.activeId),
          sources: [...envelope.drafts, ...envelope.models].map(document => document.source),
        };
      }, STORAGE_KEY);
      assert.equal(merged.active.kind, 'named');
      assert.equal(merged.active.source, localSource);
      assert.ok(merged.sources.includes(localSource) && merged.sources.includes(otherSource), 'copy recovery must retain both tabs');

      await other.reload({ waitUntil: 'load' });
      await waitForWorkbench(other);
      await setSource(other, finalSource);
      await saveNow(other);
      await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent === 'Save conflict');
      assert.equal(await sourceText(page), localSource);
      await clickControl(page, /^Reload stored version$/);
      await page.waitForFunction(expected => document.querySelector('.cm-content')?.innerText === expected, {}, finalSource);
      assert.equal((await storedActiveDocument(page)).source, finalSource);
      await writeArtifact('storage-multi-tab-conflict/report.json', {
        localSource, otherSource, finalSource,
        resolutions: ['save this version as a copy retained both sources', 'reload stored version adopted the explicitly selected other revision'],
      });
    } finally {
      await other.close();
    }
  });
});

test('named-model count and Unicode name limits reject new overflow without eviction and permit existing-model updates', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'storage-model-boundaries', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async page => {
    const names = Array.from({ length: 50 }, (_, index) => `Model ${String(index).padStart(2, '0')}`);
    await page.evaluate(({ key, modelNames }) => {
      const document = (id, kind, name, source) => ({
        id, kind, name, source, target: 'P', example: null, modifiedFromExample: false, updatedAt: 1,
      });
      const envelope = {
        schema: 'ltsa.web.sources', version: 1, revision: 1,
        activeId: 'draft-active',
        drafts: [document('draft-active', 'draft', 'Overflow candidate', 'P = (candidate -> P).')],
        models: modelNames.map((name, index) => document(`named-${index}`, 'named', name, 'P = (go -> P).')),
        settings: {},
      };
      localStorage.setItem(key, JSON.stringify(envelope));
    }, { key: STORAGE_KEY, modelNames: names });
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await sourceText(page), 'P = (candidate -> P).');
    await clickControl(page, /^Models$/);
    assert.equal(await page.$$eval('.model-list > li', models => models.length), 50);

    await page.$eval('.save-model input', input => {
      input.value = 'n'.repeat(81);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await clickControl(page, /^Save named model$/);
    await page.waitForFunction(() => /limited to 80 Unicode characters; no name was truncated/.test(document.querySelector('.toast')?.textContent ?? ''));
    assert.equal(await page.$$eval('.model-list > li', models => models.length), 50);

    await page.$eval('.save-model input', input => {
      input.value = 'n'.repeat(80);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await clickControl(page, /^Save named model$/);
    await page.waitForFunction(() => /At most 50 named models are stored/.test(document.querySelector('.toast')?.textContent ?? ''));
    const retainedNames = await page.$$eval('.model-list > li > button:first-child strong', elements => elements.map(element => element.textContent));
    assert.deepEqual(retainedNames, names, 'the rejected 51st model must not evict an existing name');

    await page.$$eval('.model-list > li > button:first-child', buttons => buttons[0].click());
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await setSource(page, 'P = (updated -> P).');
    await clickControl(page, /^Models$/);
    await clickControl(page, /^Save named model$/);
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await saveNow(page);
    const stored = await page.evaluate(key => {
      const envelope = JSON.parse(localStorage.getItem(key));
      return { active: envelope.models.find(document => document.id === envelope.activeId), names: envelope.models.map(model => model.name) };
    }, STORAGE_KEY);
    assert.equal(stored.active.name, 'Model 00');
    assert.equal(stored.active.source, 'P = (updated -> P).');
    assert.equal(new Set(stored.names).size, 50);
    assert.deepEqual([...stored.names].sort(), [...names].sort(), 'updating an existing model at the limit must retain exactly the same fifty names');
    await writeArtifact('storage-model-boundaries/report.json', { namedModels: stored.names.length, rejectedNewNameCodePoints: 80, rejectedOverlongNameCodePoints: 81, existingModelUpdated: true });
  });
});

test('storage payload sizes at quota−1, quota, and quota+1 preserve atomicity and source recovery', { timeout: 120_000 }, async t => {
  for (const boundary of ['below', 'at', 'above']) {
    await withPage(t, browser, `storage-quota-${boundary}`, {
      url: `${server.baseUrl}#/workbench`,
      allowedBasePath: '/ltsa.ts/',
      initScript: key => {
        const original = Storage.prototype.setItem;
        window.__acceptanceStorageQuota = null;
        window.__acceptanceLastSaveBytes = null;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) {
            const bytes = new TextEncoder().encode(value).byteLength;
            window.__acceptanceLastSaveBytes = bytes;
            const quota = window.__acceptanceStorageQuota;
            if (quota === -1 || typeof quota === 'number' && bytes > quota) {
              throw new DOMException(`Acceptance quota ${quota}, payload ${bytes}`, 'QuotaExceededError');
            }
          }
          return original.call(this, name, value);
        };
      },
      initArgs: [STORAGE_KEY],
    }, async (page, session) => {
      const baselineSource = 'P = (baseline -> P).';
      const currentSource = `P = (${boundary}Boundary -> P).`;
      await setSource(page, baselineSource);
      await saveNow(page);
      const baselineRaw = await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY);
      await setSource(page, currentSource);
      await page.evaluate(() => { window.__acceptanceStorageQuota = -1; });
      await saveNow(page);
      assert.match(await page.$eval('[data-testid="save-status"]', status => status.textContent), /Local save unavailable/);
      const payloadBytes = await page.evaluate(() => window.__acceptanceLastSaveBytes);
      assert.ok(payloadBytes > 0);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY), baselineRaw, 'calibration failure must preserve the previous save');
      assert.equal(await sourceText(page), currentSource);

      const quota = boundary === 'below' ? payloadBytes + 1 : boundary === 'at' ? payloadBytes : payloadBytes - 1;
      await page.evaluate(value => { window.__acceptanceStorageQuota = value; }, quota);
      await saveNow(page);
      const status = await page.$eval('[data-testid="save-status"]', element => element.textContent);
      if (boundary === 'above') {
        assert.match(status, /Local save unavailable/);
        assert.equal(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY), baselineRaw, 'quota+1 must fail atomically');
        assert.equal((await storedActiveDocument(page)).source, baselineSource);
      } else {
        assert.match(status, /Saved locally/);
        const raw = await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY);
        assert.equal(new TextEncoder().encode(raw).byteLength, payloadBytes, 'the accepted retry must serialize the identical payload');
        assert.equal((await storedActiveDocument(page)).source, currentSource);
      }
      assert.equal(await sourceText(page), currentSource);
      const downloaded = await downloadControl(session, /^Export source$/, 'Untitled-model.fsp');
      assert.deepEqual(downloaded, Buffer.from(currentSource, 'utf8'));
      await writeArtifact(`storage-quota-${boundary}/report.json`, { boundary, payloadBytes, quota, payloadMinusQuota: payloadBytes - quota, status });
    });
  }
});

test('manual restart and cancellation settle work within one second without replacing the language session', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'analysis-lifecycle', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const source = 'P = (go -> P).';
    await compileModel(page, { source, states: 1, transitions: 1 });
    const initial = await assertRealWorkers(session);
    const languageId = initial.find(worker => worker.active && worker.kind === 'language').id;

    let started = Date.now();
    await clickControl(page, /^Restart analysis$/);
    await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
      && /Generation 2/.test(document.querySelector('.runtime-badges')?.textContent ?? ''));
    const restartMs = Date.now() - started;
    assert.ok(restartMs <= ADR_GATES.workerReplacementReadyMs, 'manual restart missed the 1 second ADR gate');
    assert.equal(await sourceText(page), source);
    assert.equal(await page.$('.graph-renderer'), null);
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /fresh generation/);
    assert.ok((await session.workerRecords()).find(worker => worker.id === languageId)?.active);

    await compileModel(page, { states: 1, transitions: 1 });
    await session.setAnalysisDelay(2_000);
    await clickControl(page, /^Compile$/);
    await page.waitForSelector('[data-testid="cancel-analysis"]');
    started = Date.now();
    await clickControl(page, /^Cancel analysis$/);
    await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready'
      && /Generation 3/.test(document.querySelector('.runtime-badges')?.textContent ?? ''));
    const cancellationMs = Date.now() - started;
    assert.ok(cancellationMs <= ADR_GATES.workerReplacementReadyMs, 'manual cancellation missed the 1 second ADR gate');
    assert.equal(await sourceText(page), source);
    assert.equal(await page.$('.graph-renderer'), null);
    assert.match(await page.$eval('.analysis-notice', notice => notice.textContent), /Worker replaced/);
    assert.ok((await session.workerRecords()).find(worker => worker.id === languageId)?.active);
    await session.setAnalysisDelay(0);
    await compileModel(page, { states: 1, transitions: 1 });
    const finalWorkers = await assertRealWorkers(session);
    assert.equal(finalWorkers.filter(worker => worker.active && worker.kind === 'analysis').length, 1);
    assert.ok(finalWorkers.filter(worker => worker.kind === 'analysis' && !worker.active).length >= 2, 'cancelled/restarted analysis Workers were not terminated');
    const provenance = await benchmarkReportProvenance(browser);
    const fixtureSha256 = createHash('sha256').update(source).digest('hex');
    assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.workerReplacement.sha256,
      'the Worker-replacement fixture differs from the checked-in benchmark manifest');
    await writeArtifact('analysis-lifecycle/report.json', {
      ...provenance,
      artifactSha256: pagesArtifactSha256(),
      fixture: {
        source, target: 'P', states: 1, transitions: 1,
        sha256: fixtureSha256,
        cacheState: 'generated inline; no fixture cache is reused',
      },
      protocol: 'one explicit analysis restart, then a compile with 2 seconds of injected lifecycle-test delay and explicit cancellation; timings end when the replacement is ready; the language Worker must remain intact',
      restart: { elapsedMs: restartMs, gateMs: ADR_GATES.workerReplacementReadyMs },
      cancellation: { elapsedMs: cancellationMs, gateMs: ADR_GATES.workerReplacementReadyMs },
      languageWorkerPreserved: true,
      workers: finalWorkers,
    });
  });
});

test('Dagre geometry, loops, parallel edges, viewport controls, and themes preserve the graph', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'graph-geometry-theme', {
    url: `${server.baseUrl}#/workbench`,
    allowedBasePath: '/ltsa.ts/',
    colorScheme: 'light',
  }, async (page, session) => {
    const alpha = 'alpha_with_a_deliberately_long_visible_action_label';
    const beta = 'beta_with_a_different_long_visible_action_label';
    const source = `P = (hidden_loop -> P
  |spin_with_a_long_loop_label -> P
  |${alpha} -> Q
  |${beta} -> Q),
Q = (finish -> END | fail -> ERROR | return_to_start -> P) \\ {hidden_loop}.`;
    const compiled = await compileModel(page, { source, states: 4, transitions: 7, target: 'P' });
    const graphState = () => page.evaluate(() => {
      const canvas = document.querySelector('.graph-canvas');
      const cy = canvas?._cyreg?.cy;
      if (!cy) throw new Error('The real Cytoscape core is unavailable');
      const box = element => element.boundingBox({ includeLabels: true });
      const renderedBox = element => element.renderedBoundingBox({ includeLabels: true });
      return {
        zoom: cy.zoom(),
        pan: cy.pan(),
        extent: cy.extent(),
        canvas: { width: canvas.clientWidth, height: canvas.clientHeight },
        nodes: cy.nodes().map(node => ({
          id: node.id(), stateId: node.data('stateId'), position: node.position(),
          label: node.data('displayLabel'), classes: node.classes(), shape: node.style('shape'),
          background: node.style('background-color'), box: box(node), renderedBox: renderedBox(node),
        })),
        edges: cy.edges().map(edge => ({
          id: edge.id(), from: edge.data('from'), to: edge.data('to'),
          source: edge.source().data('stateId'), target: edge.target().data('stateId'),
          action: edge.data('action'), label: edge.data('displayLabel'), classes: edge.classes(),
          selfLoop: edge.data('selfLoop'), loopDirection: edge.data('loopDirection'),
          parallelIndex: edge.data('parallelIndex'), parallelCount: edge.data('parallelCount'),
          lineStyle: edge.style('line-style'), midpoint: edge.midpoint(),
          box: box(edge), renderedBox: renderedBox(edge),
          labelBox: edge.boundingBox({ includeNodes: false, includeEdges: false, includeLabels: true }),
        })),
      };
    });
    const initial = await graphState();
    const overlaps = [];
    const area = box => Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
    const intersection = (left, right) => Math.max(0, Math.min(left.x2, right.x2) - Math.max(left.x1, right.x1))
      * Math.max(0, Math.min(left.y2, right.y2) - Math.max(left.y1, right.y1));
    for (let left = 0; left < initial.nodes.length; left++) {
      for (let right = left + 1; right < initial.nodes.length; right++) {
        const overlap = intersection(initial.nodes[left].box, initial.nodes[right].box);
        if (overlap > 1) overlaps.push({ left: initial.nodes[left].id, right: initial.nodes[right].id, area: overlap });
      }
    }
    assert.deepEqual(overlaps, [], 'Dagre nodes and their labels must not overlap');
    for (const element of [...initial.nodes, ...initial.edges]) {
      assert.ok(area(element.box) > 0, `${element.id} has no visible geometry`);
      const box = element.renderedBox;
      assert.ok(box.x1 >= -2 && box.y1 >= -2 && box.x2 <= initial.canvas.width + 2 && box.y2 <= initial.canvas.height + 2,
        `${element.id} or its label is clipped by the fitted canvas: ${JSON.stringify({ box, canvas: initial.canvas })}`);
    }
    for (const edge of initial.edges) {
      assert.equal(edge.source, edge.from, `${edge.id} has an ambiguous source endpoint`);
      assert.equal(edge.target, edge.to, `${edge.id} has an ambiguous target endpoint`);
    }
    const loops = initial.edges.filter(edge => edge.selfLoop);
    assert.equal(loops.length, 2);
    assert.equal(new Set(loops.map(edge => edge.loopDirection)).size, 2, 'multiple loops must use distinct directions');
    assert.ok(loops.every(edge => edge.classes.includes('self-loop')));
    assert.equal(loops.find(edge => edge.action === 'tau')?.lineStyle, 'dashed', 'tau must remain distinguishable without color');
    const parallel = initial.edges.filter(edge => edge.parallelCount === 2 && edge.from === 0 && edge.to === 1);
    assert.equal(parallel.length, 2);
    assert.deepEqual(parallel.map(edge => edge.parallelIndex).sort(), [0, 1]);
    assert.ok(Math.hypot(parallel[0].midpoint.x - parallel[1].midpoint.x, parallel[0].midpoint.y - parallel[1].midpoint.y) > 5,
      'parallel edges must follow visibly different curves');
    assert.equal(initial.nodes.find(node => node.label.includes('END'))?.shape, 'round-rectangle');
    assert.equal(initial.nodes.find(node => node.label.includes('ERROR'))?.shape, 'diamond');

    const layoutsBeforeReplay = (await session.layoutRecords()).length;
    const positionsBeforeReplay = JSON.stringify(initial.nodes.map(node => [node.id, node.position]));
    await clickAction(page, alpha);
    await page.waitForFunction(() => document.querySelector('.graph-canvas')?._cyreg?.cy?.nodes('.overlay-current').length === 1
      && document.querySelector('.graph-canvas')?._cyreg?.cy?.nodes('.overlay-trace').length >= 2);
    const replay = await graphState();
    assert.equal(JSON.stringify(replay.nodes.map(node => [node.id, node.position])), positionsBeforeReplay);
    assert.equal((await session.layoutRecords()).length, layoutsBeforeReplay, 'replay must not run Dagre');
    assert.ok(replay.nodes.some(node => node.classes.includes('overlay-current') && /C/.test(node.label)));
    assert.ok(replay.nodes.some(node => node.classes.includes('overlay-trace') && /T/.test(node.label)));
    await clickControl(page, /^Text graph and state actions/);
    await clickControl(page, /^Directed labelled transitions/, '.text-equivalent summary');
    await page.waitForSelector('.text-equivalent[open] .transition-details[open] [data-overlays~="current"]', { visible: true });
    await page.waitForSelector('.text-equivalent[open] .transition-details[open] [data-overlays~="trace"]', { visible: true });
    assert.ok(await page.$('.text-graph [data-overlays~="current"]'));
    assert.ok(await page.$('.text-graph [data-overlays~="trace"]'));

    const zoomBefore = replay.zoom;
    await clickControl(page, /^\+ Zoom in$/, '.viewport-controls button');
    await page.waitForFunction(previous => document.querySelector('.graph-canvas')?._cyreg?.cy?.zoom() > previous, {}, zoomBefore);
    const zoomed = await graphState();
    assert.equal(JSON.stringify(zoomed.nodes.map(node => [node.id, node.position])), positionsBeforeReplay);
    assert.equal((await session.layoutRecords()).length, layoutsBeforeReplay, 'zoom must not run Dagre');
    await clickControl(page, /^Fit$/, '.viewport-controls button');
    await page.focus('.graph-canvas');
    const panBefore = await page.evaluate(() => document.querySelector('.graph-canvas')._cyreg.cy.pan());
    await page.keyboard.press('ArrowRight');
    const panned = await graphState();
    assert.notDeepEqual(panned.pan, panBefore, 'keyboard pan must move the real viewport');
    await page.keyboard.press('0');

    await clickControl(page, /^system$/, '.theme-button');
    assert.equal(await page.$eval('.theme-button', button => button.textContent.trim()), 'light');
    const lightBackground = (await graphState()).nodes[0].background;
    await clickControl(page, /^light$/, '.theme-button');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.waitForFunction(background => document.querySelector('.graph-canvas')?._cyreg?.cy?.nodes().first().style('background-color') !== background,
      {}, lightBackground);
    // The graph can refresh before button styles settle after a theme change.
    // Scan the completed dark state, not an intermediate frame.
    await page.waitForFunction(() => {
      const button = document.querySelector('.editor-commands .button');
      const panel = document.querySelector('.source-panel');
      if (!button || !panel) return false;
      const style = getComputedStyle(button);
      return button.getAnimations().length === 0
        && style.color === getComputedStyle(document.body).color
        && style.backgroundColor === getComputedStyle(panel).backgroundColor;
    });
    const dark = await graphState();
    assert.equal(await page.evaluate(() => localStorage.getItem('ltsa.theme')), 'dark');
    assert.notEqual(dark.nodes[0].background, lightBackground);
    assert.equal(JSON.stringify(dark.nodes.map(node => [node.id, node.position])), positionsBeforeReplay, 'theme refresh must preserve semantic coordinates');
    assert.equal((await session.layoutRecords()).length, layoutsBeforeReplay, 'theme refresh must not run Dagre');
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id')), compiled.id);
    assert.equal(await sourceText(page), source);
    await runAxe(session, 'dark-compiled-graph');
    await saveNow(page);

    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await page.$eval('html', html => html.dataset.theme), 'dark');
    assert.equal(await sourceText(page), source);
    assert.equal(await page.$('.graph-renderer'), null, 'theme recovery must not resurrect stale analysis');
    const recompiled = await compileModel(page, { states: 4, transitions: 7, target: 'P' });
    assert.equal(recompiled.id, compiled.id, 'theme and reload must not change graph semantics');
    await clickControl(page, /^dark$/, '.theme-button');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    assert.equal(await page.evaluate(() => localStorage.getItem('ltsa.theme')), 'system');
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-graph-id')), compiled.id);
    await writeArtifact('graph-geometry-theme/report.json', {
      fixture: { states: 4, transitions: 7, alpha, beta },
      initial,
      replay: { nodes: replay.nodes, layoutsBeforeReplay, layoutsAfterReplay: (await session.layoutRecords()).length },
      dark: { nodes: dark.nodes, zoom: dark.zoom, pan: dark.pan },
      graphId: compiled.id,
      reloadedTheme: 'dark',
      finalThemePreference: 'system',
    });
  });
});

test('200% desktop-density reflow keeps the compiled workbench and text graph operable', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'reflow-200-percent', {
    url: `${server.baseUrl}#/workbench`,
    allowedBasePath: '/ltsa.ts/',
    viewport: { width: 640, height: 900, deviceScaleFactor: 2 },
  }, async (page, session) => {
    const source = 'P = (a_very_long_action_label_that_must_wrap_or_scroll_safely -> Q | hidden_step -> P),\nQ = (return_to_the_initial_state -> P | finish -> END) \\ {hidden_step}.';
    await compileModel(page, { source, states: 3, transitions: 4, target: 'P' });
    await clickControl(page, /^Text graph and state actions/);
    await clickControl(page, /^Directed labelled transitions/);
    const dimensions = await page.evaluate(() => ({
      cssViewportWidth: innerWidth,
      cssViewportHeight: innerHeight,
      deviceScaleFactor: devicePixelRatio,
      physicalViewportWidth: innerWidth * devicePixelRatio,
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      mainWidth: document.querySelector('main')?.getBoundingClientRect().width,
      graphWidth: document.querySelector('.graph-renderer')?.getBoundingClientRect().width,
    }));
    assert.equal(dimensions.physicalViewportWidth, 1280);
    assert.ok(dimensions.documentWidth <= dimensions.cssViewportWidth + 1,
      `200% reflow requires horizontal scrolling: ${JSON.stringify(dimensions)}`);
    const clippedControls = await page.evaluate(() => [...document.querySelectorAll('main button, main input, main select, .cm-content')]
      .filter(element => element.getClientRects().length)
      .map(element => {
        const box = element.getBoundingClientRect();
        return { name: element.getAttribute('aria-label') || element.textContent.trim().slice(0, 80), left: box.left, right: box.right };
      }).filter(box => box.left < -1 || box.right > innerWidth + 1));
    assert.deepEqual(clippedControls, [], '200% reflow must not clip workbench controls');
    await clickAction(page, 'a_very_long_action_label_that_must_wrap_or_scroll_safely');
    await clickAction(page, 'finish');
    assert.match(await page.$eval('.trace-summary', summary => summary.textContent), /Step\s*2\s*\/\s*2/);
    await runAxe(session, 'reflow-640-css-pixels-at-2x');
    await writeArtifact('reflow-200-percent/report.json', {
      protocol: '1280 physical pixels at deviceScaleFactor=2, producing a 640-CSS-pixel layout viewport: the desktop 200% reflow equivalent',
      dimensions,
      clippedControls,
    });
  });
});

test('390px responsive layout, compact navigation, reduced motion, and mobile WCAG', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'mobile-layout', {
    url: `${server.baseUrl}#/workbench`,
    allowedBasePath: '/ltsa.ts/',
    viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
    reducedMotion: true,
  }, async (page, session) => {
    await clickControl(page, /^$/, 'button[aria-label="Open navigation"]');
    await page.waitForSelector('.site-header nav.open');
    await clickControl(page, /^Learn FSP$/, '.site-header nav a');
    await page.waitForSelector('.guide-page');
    assert.equal(await page.$('.site-header nav.open'), null, 'navigation must close after route selection');
    let dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(dimensions.content <= dimensions.viewport + 1, `mobile guide overflows: ${JSON.stringify(dimensions)}`);

    await page.goto(`${server.baseUrl}#/workbench`, { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    await compileModel(page, { source: 'MOBILE = (next -> MOBILE).', states: 1, transitions: 1 });
    dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(dimensions.content <= dimensions.viewport + 1, `mobile workbench overflows: ${JSON.stringify(dimensions)}`);
    const smallTargets = await page.evaluate(() => [...document.querySelectorAll('button, a, input:not(.visually-hidden), select')]
      .filter(element => element.getClientRects().length && !element.disabled)
      .map(element => {
        const box = element.getBoundingClientRect();
        return { name: element.getAttribute('aria-label') || element.textContent.trim(), width: box.width, height: box.height };
      }).filter(box => box.width < 24 || box.height < 24));
    assert.deepEqual(smallTargets, [], 'visible mobile controls must meet the WCAG 2.2 24 CSS-pixel target minimum');
    assert.equal(await page.$eval('html', html => getComputedStyle(html).scrollBehavior), 'auto');
    await runAxe(session, 'mobile-390x844');
  });
});

test('keyboard focus, dialog management, Chrome accessibility tree, and initial workbench WCAG', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'accessibility-keyboard', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await runAxe(session, 'workbench-initial');
    const tree = await captureAccessibilityTree(session, 'workbench');
    assert.ok(tree.some(node => node.role === 'main'));
    assert.ok(tree.some(node => node.role === 'textbox' && node.name === 'FSP source editor'));
    for (const name of ['Graph & trace', 'Checks', 'Exports']) {
      assert.ok(tree.some(node => node.role === 'tab' && node.name === name), `accessibility tree is missing the ${name} tab`);
    }
    assert.ok(tree.some(node => node.role === 'button' && node.name === 'Component animation'));
    assert.ok(!tree.some(node => node.role === 'tab' && node.name === 'Animate'));

    await clickControl(page, /^Models$/);
    await page.waitForSelector('[role="dialog"][aria-modal="true"]');
    assert.ok(await page.evaluate(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement)), 'dialog must receive focus');
    await runAxe(session, 'models-dialog');
    const dialogTree = await captureAccessibilityTree(session, 'models-dialog');
    assert.ok(dialogTree.some(node => node.role === 'dialog' && node.name === 'Local models'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ''), /^Models$/, 'closing a dialog must restore its trigger focus');

    await page.focus('.cm-content');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-editor'))), false, 'Tab must escape the source editor');
  });
});

test('200-state/1000-transition graphs use automatic layout at the new inclusive boundary', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'graph-layout-200-1000', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async page => {
    const source = `P = S[0],
S[n:0..199] =
  (a[n] -> S[n]
  |b[n] -> S[n]
  |c[n] -> S[n]
  |d[n] -> S[n]
  |when n == 0 extra[n] -> S[n]
  |when n < 199 next[n] -> S[n+1]).`;
    const graph = await compileModel(page, { source, states: 200, transitions: 1000, target: 'P' });
    assert.equal(graph.mode, 'dagre');
    assert.ok(await page.$('.graph-canvas canvas'));
    assert.equal(await page.$eval('.graph-renderer', element => element.getAttribute('data-layout-revision')), '1');
  });
});

test('1100-range textual fallback is complete and visible within the one-second ADR gate', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'textual-fallback', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    await page.$eval('.model-name input', input => {
      input.value = 'Fallback';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const source = `const LIMIT = 1100
range N = 0..LIMIT
P = COUNT[0],
COUNT[i:N] = (when i < LIMIT next[i] -> COUNT[i+1]).`;
    const graph = await compileModel(page, { source, states: 1101, transitions: 1100, target: 'P' });
    assert.equal(graph.mode, 'text');
    assert.ok(graph.elapsedMs <= ADR_GATES.textualFallbackVisibleMs, `textual fallback took ${graph.elapsedMs.toFixed(1)} ms; ADR gate is 1000 ms`);
    assert.equal(await page.$('.graph-canvas'), null);
    assert.match(await page.$eval('.fallback-note', note => note.innerText), /limited to 200 states and 1000 transitions/);
    await clickControl(page, /^Directed labelled transitions/);
    await page.waitForSelector('.transition-details[open] tbody tr');
    assert.match(await page.$eval('.page-status', status => status.textContent), /Showing transitions 1–400 of 1100/);
    assert.ok(await page.$eval('.text-graph tbody', body => body.querySelectorAll('tr').length) <= 400);
    await selectInspector(page, 'exports');
    const exported = JSON.parse((await downloadControl(session, /^Graph JSON$/, 'Fallback-original.json')).toString('utf8'));
    assert.equal(exported.states.length, 1101);
    assert.equal(exported.transitions.length, 1100);
    assert.equal(exported.id, independentGraphIdentity(exported));
    const provenance = await benchmarkReportProvenance(browser);
    const fixtureSha256 = createHash('sha256').update(source).digest('hex');
    assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.textualFallback.sha256,
      'the textual-fallback fixture differs from the checked-in benchmark manifest');
    await writeArtifact('textual-fallback/performance.json', {
      ...provenance,
      artifactSha256: pagesArtifactSha256(),
      fixture: { target: 'P', states: 1101, transitions: 1100, sha256: fixtureSha256, cacheState: 'generated inline; no fixture cache is reused' },
      elapsedMs: graph.elapsedMs,
      gateMs: ADR_GATES.textualFallbackVisibleMs,
    });
  });
});

test('standalone file:// starts both real Blob Workers offline and matches Pages graph identity', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'standalone-offline', {
    url: `${standaloneUrl}#/workbench`,
    offline: true,
    allowedOrigin: 'null',
  }, async (page, session) => {
    assert.equal(new URL(page.url()).protocol, 'file:');
    await assertRealWorkers(session);
    await page.$eval('.model-name input', input => {
      input.value = 'Offline';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const standaloneGraph = await compileModel(page, { source: MINIMAL_SOURCE, states: 3, transitions: 4, target: 'CHOICE' });
    await assertNoRequestsDuring(session, async () => {
      const safety = await runCheck(page, 'safety');
      assert.equal(safety.kind, 'satisfied');
      await selectInspector(page, 'graph');
      await clickAction(page, 'left');
    });
    await selectInspector(page, 'exports');
    const standaloneJson = await downloadControl(session, /^Graph JSON$/, 'Offline-original.json');
    const graph = JSON.parse(standaloneJson.toString('utf8'));
    assert.equal(graph.id, standaloneGraph.id);
    assert.equal(graph.id, independentGraphIdentity(graph));
    await saveNow(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await sourceText(page), MINIMAL_SOURCE);
    await assertRealWorkers(session);

    await withPage(t, browser, 'standalone-pages-identity', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (pagesPage, pagesSession) => {
      await pagesPage.$eval('.model-name input', input => {
        input.value = 'Offline';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const pagesGraph = await compileModel(pagesPage, { source: MINIMAL_SOURCE, states: 3, transitions: 4 });
      await selectInspector(pagesPage, 'exports');
      const pagesJson = await downloadControl(pagesSession, /^Graph JSON$/, 'Offline-original.json');
      assert.equal(pagesGraph.id, standaloneGraph.id, 'Pages and standalone must produce the same semantic artifact identity');
      assert.deepEqual(pagesJson, standaloneJson, 'Pages and standalone graph JSON exports must be byte-identical');
    });
  });
});

test('200-state/1000-transition Dagre layout and replay overlays meet their ADR p95 gates', { timeout: 300_000 }, async t => {
  await withPage(t, browser, 'performance-graph-layout', { url: `${server.baseUrl}#/workbench`, allowedBasePath: '/ltsa.ts/' }, async (page, session) => {
    const sourceFor = revision => `P = S[0],
S[n:0..199] =
  (a${revision}[n] -> S[n]
  |b${revision}[n] -> S[n]
  |c${revision}[n] -> S[n]
  |d${revision}[n] -> S[n]
  |when n == 0 extra${revision}[n] -> S[n]
  |when n < 199 next${revision}[n] -> S[n+1]).`;
    for (let revision = 0; revision < 35; revision++) {
      const previousDagre = (await session.layoutRecords()).filter(record => record.name === 'dagre').length;
      await compileModel(page, { source: sourceFor(revision), states: 200, transitions: 1000, target: 'P' });
      const dagre = (await session.layoutRecords()).filter(record => record.name === 'dagre');
      assert.equal(dagre.length, previousDagre + 1, `compile ${revision + 1} must produce exactly one full Dagre layout`);
      assert.equal(dagre.at(-1).nodes, 200);
      assert.equal(dagre.at(-1).edges, 1000);
    }
    const layouts = (await session.layoutRecords()).filter(record => record.name === 'dagre');
    const layout = summarize(layouts.slice(5).map(record => record.durationMs));
    assert.equal(layout.samples, 30, 'five warm-ups must be followed by thirty measured layouts');
    assert.ok(layout.p95 <= ADR_GATES.dagreLayoutP95Ms, `Dagre p95 ${layout.p95.toFixed(1)} ms exceeds ${ADR_GATES.dagreLayoutP95Ms} ms`);

    const layoutsBeforeReplay = (await session.layoutRecords()).length;
    const layoutRevision = await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision'));
    const overlay = await measureTraversalOverlays(page, 'a34.0');
    assert.equal((await session.layoutRecords()).length, layoutsBeforeReplay, 'replay/overlay changes must never invoke Dagre');
    assert.equal(await page.$eval('.graph-renderer', graph => graph.getAttribute('data-layout-revision')), layoutRevision);
    assert.ok(overlay.p95 <= ADR_GATES.traversalOverlayP95Ms, `overlay p95 ${overlay.p95.toFixed(1)} ms exceeds ${ADR_GATES.traversalOverlayP95Ms} ms`);
    const provenance = await benchmarkReportProvenance(browser);
    const fixtureSha256 = createHash('sha256').update(sourceFor(34)).digest('hex');
    assert.equal(fixtureSha256, provenance.fixtureManifest.manifest.fixtures.visual.sha256,
      'the visual fixture differs from the checked-in benchmark manifest');
    const report = {
      ...provenance,
      artifactSha256: pagesArtifactSha256(),
      fixture: {
        description: '200 reachable states; 801 labelled self-loops plus 199 chain transitions (1000 transitions)',
        reportedSourceRevision: 34,
        states: 200,
        transitions: 1000,
        sha256: fixtureSha256,
      },
      fixtureCacheState: 'generated inline per revision; no fixture cache is reused',
      protocol: 'five warm-up layouts and overlays, then 30 measured samples; production Pages artifact; observed duration includes Worker response and a painted frame',
      layout: { gateP95Ms: ADR_GATES.dagreLayoutP95Ms, ...layout },
      traversalOverlay: { gateP95Ms: ADR_GATES.traversalOverlayP95Ms, layoutsBeforeReplay, layoutsAfterReplay: (await session.layoutRecords()).length, ...overlay },
    };
    await writeArtifact('performance-graph-layout/report.json', report);
  });
});

test('cold desktop startup meets the ADR p95 ≤2 second gate over ten separate cold contexts', { timeout: 120_000 }, async () => {
  const result = await measureColdStartup(browser, server.baseUrl, { samples: 10 });
  await writeArtifact('performance-cold-startup.json', {
    ...await benchmarkReportProvenance(browser),
    artifactSha256: pagesArtifactSha256(),
    fixture: 'selected workbench shell, language ready, analysis ready, local fonts ready',
    protocol: '10 separate browser contexts; HTTP cache disabled; unthrottled; local strict static server',
    cpuThrottling: 1,
    gateP95Ms: ADR_GATES.coldDesktopStartupP95Ms,
    ...result,
  });
  assert.ok(result.p95 <= ADR_GATES.coldDesktopStartupP95Ms, `cold startup p95 ${result.p95.toFixed(1)} ms exceeds ${ADR_GATES.coldDesktopStartupP95Ms} ms: ${JSON.stringify(result)}`);
});

test('4× CPU-throttled startup meets the ADR p95 ≤4 second emulation gate', { timeout: 120_000 }, async () => {
  const result = await measureColdStartup(browser, server.baseUrl, { samples: 10, cpuRate: 4 });
  await writeArtifact('performance-throttled-startup.json', {
    ...await benchmarkReportProvenance(browser),
    artifactSha256: pagesArtifactSha256(),
    fixture: 'selected workbench shell, language ready, analysis ready, local fonts ready',
    protocol: '10 separate browser contexts; HTTP cache disabled; Chrome 4× CPU emulation (not physical-device evidence)',
    cpuThrottling: 4,
    gateP95Ms: ADR_GATES.throttledStartupP95Ms,
    ...result,
  });
  assert.ok(result.p95 <= ADR_GATES.throttledStartupP95Ms, `4× throttled startup p95 ${result.p95.toFixed(1)} ms exceeds ${ADR_GATES.throttledStartupP95Ms} ms: ${JSON.stringify(result)}`);
});

registerAccessibilityVisualGates({ browser: () => browser, baseUrl: () => server.baseUrl });
registerRuntimeGates({ browser: () => browser, baseUrl: () => server.baseUrl, artifactSha256: pagesArtifactSha256 });
registerSemanticPerformanceGates({
  browser: () => browser,
  baseUrl: () => server.baseUrl,
  artifactSha256: pagesArtifactSha256,
});
