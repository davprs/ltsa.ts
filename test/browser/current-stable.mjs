import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import puppeteer from 'puppeteer';
import {
  assertNoRequestsDuring,
  assertRealWorkers,
  clickAction,
  clickControl,
  compileModel,
  downloadControl,
  independentGraphIdentity,
  inspectBuildArtifacts,
  launchBrowser,
  loadBenchmarkManifest,
  runCheck,
  saveNow,
  selectInspector,
  sourceText,
  startPagesServer,
  waitForWorkbench,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

const stableExecutable = process.env.LTSA_STABLE_CHROME_PATH;
const stableBuild = process.env.LTSA_STABLE_CHROME_VERSION;
const pinnedShellBuild = process.env.LTSA_PINNED_CHROME_VERSION;
assert.ok(stableExecutable, 'LTSA_STABLE_CHROME_PATH must identify the installed current-stable full Chrome binary');
assert.ok(stableBuild, 'LTSA_STABLE_CHROME_VERSION must record the resolved current-stable Chrome build');
assert.ok(pinnedShellBuild, 'LTSA_PINNED_CHROME_VERSION must record the pinned chrome-headless-shell build');
assert.notEqual(stableBuild, pinnedShellBuild, 'the current-stable smoke is conditional on a version difference');

const pagesDirectory = resolve('dist-pages');
const standaloneFile = resolve('dist-standalone/index.html');
const standaloneUrl = pathToFileURL(standaloneFile).href;
const MINIMAL_SOURCE = `CHOICE = (left -> LEFT
         |right -> RIGHT),
LEFT = (pulse -> CHOICE),
RIGHT = (pulse -> CHOICE).`;

let artifacts;
let browser;
let server;

test.before(async () => {
  // These are the immutable artifacts uploaded by the pinned production job.
  // This gate deliberately has no build step.
  artifacts = await inspectBuildArtifacts(pagesDirectory, standaloneFile);
  const fixtureManifest = await loadBenchmarkManifest();
  const expected = fixtureManifest.manifest.artifacts;
  assert.equal(artifacts.pages.find(file => file.file === expected.pagesIndex.file)?.sha256,
    expected.pagesIndex.sha256, 'the current-stable Pages artifact differs from the checked-in benchmark manifest');
  assert.equal(artifacts.standalone.file, expected.standaloneHtml.file);
  assert.equal(artifacts.standalone.sha256, expected.standaloneHtml.sha256,
    'the current-stable standalone artifact differs from the checked-in benchmark manifest');
  server = await startPagesServer(pagesDirectory);
  browser = await launchBrowser(puppeteer, {
    executablePath: stableExecutable,
    fullChrome: true,
  });

  const child = browser.process();
  assert.ok(child, 'the stable gate must launch a real browser process');
  assert.equal(child.spawnfile, stableExecutable, 'Puppeteer must launch the explicit stable executable');
  assert.ok(child.spawnargs.includes('--headless=new'), 'full stable Chrome must use new headless mode');
  assert.ok(!child.spawnargs.includes('--headless'), 'the stable gate must not fall back to chrome-headless-shell');
  const observedVersion = await browser.version();
  assert.ok(observedVersion.includes(stableBuild), `expected stable ${stableBuild}, launched ${observedVersion}`);

  await writeArtifact('current-stable/release-candidate.json', {
    commit: process.env.GITHUB_SHA ?? null,
    artifactSource: 'tested-pages-artifact and standalone-offline-html downloaded from the pinned browser job; no rebuild',
    pinnedChromeHeadlessShell: pinnedShellBuild,
    currentStableChrome: stableBuild,
    observedBrowser: observedVersion,
    executablePath: stableExecutable,
    headlessArguments: child.spawnargs.filter(argument => argument.startsWith('--headless')),
    node: process.version,
    pages: artifacts.pages,
    standalone: artifacts.standalone,
    lockfile: artifacts.lockfile,
    fixtureManifest,
  });
});

test.after(async () => {
  await browser?.close();
  await server?.close();
});

test('current stable Chrome passes the Pages learner and analysis critical journey', { timeout: 120_000 }, async t => {
  await withPage(t, browser, 'current-stable/pages-smoke', {
    url: `${server.baseUrl}#/`,
    allowedBasePath: '/ltsa.ts/',
  }, async (page, session) => {
    assert.match(await page.title(), /LTSA\.ts/);
    assert.match(await page.$eval('h1', heading => heading.innerText), /Write the process/);
    await clickControl(page, /^Learn FSP concepts$/);
    await page.waitForSelector('.guide-page');
    assert.equal(await page.$$eval('.guide-lesson', lessons => lessons.length), 9);

    await page.click('#lesson-actions a[href="#/workbench?example=signal&lesson=actions"]');
    await waitForWorkbench(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(new URL(page.url()).hash, '#/workbench?example=signal&lesson=actions');
    assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), 'signal');
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.match(await sourceText(page), /LATCH\s*=/);
    await assertRealWorkers(session);

    await page.$eval('.model-name input', input => {
      input.value = 'Current stable smoke';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await assertNoRequestsDuring(session, async () => {
      const graph = await compileModel(page, { states: 3, transitions: 3, target: 'LATCH' });
      await assertRealWorkers(session, { requireAnalysisActivity: true });
      const safety = await runCheck(page, 'safety');
      assert.equal(safety.kind, 'satisfied');
      await selectInspector(page, 'graph');
      await clickAction(page, 'close');
      assert.match(await page.$eval('.trace-summary', summary => summary.innerText), /Step\s*1\s*\/\s*1/);
      await selectInspector(page, 'exports');
      const bytes = await downloadControl(session, /^Graph JSON$/, 'Current-stable-smoke-original.json');
      const exported = JSON.parse(bytes.toString('utf8'));
      assert.equal(exported.id, graph.id);
      assert.equal(exported.id, independentGraphIdentity(exported));
      assert.deepEqual(exported.provenance, { kind: 'original', target: 'LATCH' });
      assert.equal(exported.states.length, 3);
      assert.equal(exported.transitions.length, 3);
    });

    await saveNow(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.match(await sourceText(page), /LATCH\s*=/);
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.equal(await page.$('.graph-renderer'), null, 'reload must recover source rather than a stale graph');
    await assertRealWorkers(session);
    await writeArtifact('current-stable/pages-smoke/report.json', {
      verified: [
        'homepage, guide, and reloaded guided-example deep link',
        'real language and analysis Workers',
        'compilation, Safety, traversal, and semantic JSON export without analysis HTTP requests',
        'local source recovery after reload',
      ],
    });
  });
});

test('current stable Chrome passes the standalone offline analysis critical journey', { timeout: 90_000 }, async t => {
  await withPage(t, browser, 'current-stable/standalone-smoke', {
    url: `${standaloneUrl}#/workbench`,
    offline: true,
    allowedOrigin: 'null',
  }, async (page, session) => {
    assert.equal(new URL(page.url()).protocol, 'file:');
    await assertRealWorkers(session);
    await page.$eval('.model-name input', input => {
      input.value = 'Offline stable';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const graph = await compileModel(page, { source: MINIMAL_SOURCE, states: 3, transitions: 4, target: 'CHOICE' });
    await assertNoRequestsDuring(session, async () => {
      const safety = await runCheck(page, 'safety');
      assert.equal(safety.kind, 'satisfied');
      await selectInspector(page, 'graph');
      await clickAction(page, 'left');
    });
    await selectInspector(page, 'exports');
    const bytes = await downloadControl(session, /^Graph JSON$/, 'Offline-stable-original.json');
    const exported = JSON.parse(bytes.toString('utf8'));
    assert.equal(exported.id, graph.id);
    assert.equal(exported.id, independentGraphIdentity(exported));
    await saveNow(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(await sourceText(page), MINIMAL_SOURCE);
    await assertRealWorkers(session);
    await writeArtifact('current-stable/standalone-smoke/report.json', {
      verified: [
        'offline file:// startup with two real Blob Workers',
        'compilation, Safety, traversal, and semantic JSON export',
        'local source recovery after reload',
      ],
    });
  });
});
