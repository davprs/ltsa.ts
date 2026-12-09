import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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
  launchBrowser,
  loadBenchmarkManifest,
  runAxe,
  runCheck,
  saveNow,
  selectInspector,
  sourceText,
  waitForWorkbench,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

if (!process.env.DEPLOYED_URL) {
  throw new Error('DEPLOYED_URL is required, for example: DEPLOYED_URL=https://davprs.github.io/ltsa.ts/ node --test test/browser/deployed.mjs');
}
const deployed = new URL(process.env.DEPLOYED_URL);
assert.ok(deployed.protocol === 'https:' || deployed.protocol === 'http:', 'DEPLOYED_URL must be an HTTP(S) URL');
assert.ok(!deployed.search && !deployed.hash, 'DEPLOYED_URL must be the site base, without query or fragment');
if (deployed.pathname === '/ltsa.ts') deployed.pathname = '/ltsa.ts/';
assert.equal(deployed.pathname, '/ltsa.ts/', `the deployed acceptance target must use the /ltsa.ts/ base path, received ${deployed.href}`);
const baseUrl = deployed.href;
const pagesDirectory = resolve('dist-pages');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function publicFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await publicFiles(directory, name));
    else if (entry.isFile() && (name === 'index.html' || name.startsWith('assets/'))) files.push(name);
  }
  return files.sort();
}

async function verifyDeployedArtifact() {
  const files = await publicFiles(pagesDirectory);
  assert.ok(files.includes('index.html') && files.some(name => name.startsWith('assets/')),
    'the locally tested dist-pages artifact is required; no rebuild is performed by deployed smoke');
  const fixtureManifest = await loadBenchmarkManifest();
  const expectedIndex = fixtureManifest.manifest.artifacts.pagesIndex;
  assert.equal(expectedIndex.file, 'dist-pages/index.html');
  const expectedBytes = await readFile(join(pagesDirectory, 'index.html'));
  assert.equal(sha256(expectedBytes), expectedIndex.sha256,
    'the deployed-smoke source artifact differs from the checked-in benchmark manifest');
  const comparisons = await Promise.all(files.map(async name => {
    const expected = await readFile(join(pagesDirectory, name));
    const url = name === 'index.html' ? baseUrl : new URL(name, baseUrl).href;
    const response = await fetch(url, { cache: 'no-store', redirect: 'error' });
    assert.ok(response.ok, `${url} returned HTTP ${response.status} while verifying the immutable deployed artifact`);
    const actual = Buffer.from(await response.arrayBuffer());
    assert.equal(actual.length, expected.length, `${url} byte count differs from the tested artifact`);
    assert.equal(sha256(actual), sha256(expected), `${url} content differs from the tested artifact`);
    return { file: name, url, bytes: expected.length, sha256: sha256(expected) };
  }));
  return writeArtifact('deployed-smoke/artifact-identity.json', {
    source: 'tested dist-pages directory; deployed smoke performs no build',
    commit: process.env.GITHUB_SHA ?? null,
    fixtureManifest,
    comparisons,
  });
}

let browser;

test.before(async () => {
  await verifyDeployedArtifact();
  browser = await launchBrowser(puppeteer);
});

test.after(async () => {
  await browser?.close();
});

test('deployed /ltsa.ts/ assets, deep links, real Workers, learner journey, and local exports', { timeout: 120_000 }, async t => {
  await withPage(t, browser, 'deployed-smoke', {
    url: `${baseUrl}#/`,
    allowedOrigin: deployed.origin,
    allowedBasePath: '/ltsa.ts/',
    navigationTimeout: 30_000,
  }, async (page, session) => {
    assert.match(await page.title(), /LTSA\.ts/);
    assert.match(await page.$eval('h1', heading => heading.innerText), /Write the process/);
    await page.evaluate(() => document.fonts.ready);

    const assets = session.diagnostics.requests.filter(request => /^https?:/.test(request.url));
    const paths = assets.map(request => new URL(request.url).pathname);
    assert.ok(paths.some(path => /^\/ltsa\.ts\/assets\/.+\.js$/.test(path)), `no base-path JavaScript asset loaded: ${JSON.stringify(paths)}`);
    assert.ok(paths.some(path => /^\/ltsa\.ts\/assets\/.+\.css$/.test(path)), `no base-path stylesheet loaded: ${JSON.stringify(paths)}`);
    assert.ok(paths.some(path => /^\/ltsa\.ts\/assets\/.+\.woff2?$/.test(path)), `no base-path font loaded: ${JSON.stringify(paths)}`);
    assert.ok(paths.every(path => path === '/ltsa.ts/' || path.startsWith('/ltsa.ts/assets/')), `unexpected deployed URL outside the artifact: ${JSON.stringify(paths)}`);
    assert.ok(paths.every(path => !path.startsWith('/assets/')), 'deployed HTML must not request root-relative assets');
    await runAxe(session, 'deployed-homepage');

    await clickControl(page, /^Learn FSP$/, '.site-header nav a');
    await page.waitForSelector('.guide-page');
    assert.equal(new URL(page.url()).hash, '#/guide');
    assert.equal(await page.$$eval('.guide-lesson', lessons => lessons.length), 9);
    await page.goto(`${baseUrl}#/guide?lesson=actions`, { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#lesson-actions.guide-lesson');
    assert.equal(await page.$eval('.guide-index a[aria-current="location"]', link => link.getAttribute('href')), '#/guide?lesson=actions');

    const deepLink = '#/workbench?example=signal&lesson=actions';
    await page.click('#lesson-actions a[href="#/workbench?example=signal&lesson=actions"]');
    await waitForWorkbench(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.equal(new URL(page.url()).hash, deepLink);
    assert.equal(await page.$eval('[data-testid="example-select"]', select => select.value), 'signal');
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.match(await sourceText(page), /LATCH\s*=/);
    const workers = await assertRealWorkers(session);
    assert.equal(workers.filter(worker => worker.active && worker.kind === 'language').length, 1);
    assert.equal(workers.filter(worker => worker.active && worker.kind !== 'language').length, 1, 'a separate live analysis Worker must exist before compilation');

    await page.$eval('.model-name input', input => {
      input.value = 'Deployed smoke';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => document.fonts.ready);
    await assertNoRequestsDuring(session, async () => {
      const graph = await compileModel(page, { states: 3, transitions: 3, target: 'LATCH' });
      await assertRealWorkers(session, { requireAnalysisActivity: true });
      assert.equal(graph.mode, 'dagre');
      const safety = await runCheck(page, 'safety');
      assert.equal(safety.kind, 'satisfied');
      await selectInspector(page, 'graph');
      await clickAction(page, 'close');
      assert.match(await page.$eval('.trace-summary', summary => summary.innerText), /Step\s*1\s*\/\s*1/);
      await selectInspector(page, 'exports');
      const bytes = await downloadControl(session, /^Graph JSON$/, 'Deployed-smoke-original.json');
      const exported = JSON.parse(bytes.toString('utf8'));
      assert.equal(exported.id, graph.id);
      assert.equal(exported.id, independentGraphIdentity(exported));
      assert.deepEqual(exported.provenance, { kind: 'original', target: 'LATCH' });
      assert.equal(exported.states.length, 3);
      assert.equal(exported.transitions.length, 3);
      assert.deepEqual(new Set(exported.transitions.map(edge => edge.action)), new Set(['close', 'open', 'retire']));
    });

    await saveNow(page);
    await page.reload({ waitUntil: 'load' });
    await waitForWorkbench(page);
    assert.match(await sourceText(page), /LATCH\s*=/);
    assert.equal(await page.$eval('[data-testid="target-input"]', input => input.value), 'LATCH');
    assert.equal(await page.$('.graph-renderer'), null, 'deployed reload must recover source rather than a stale graph');
    await assertRealWorkers(session);

    await writeArtifact('deployed-smoke/deployment.json', {
      url: baseUrl,
      chrome: await browser.version(),
      node: process.version,
      verified: [
        'byte-for-byte equality for the tested index and every public asset',
        'base-path JavaScript, CSS, and font responses',
        'homepage and guide navigation',
        'direct guide and workbench deep-link reloads',
        'one real language Worker and one real analysis Worker',
        'production compilation, Safety, graph traversal, and semantic JSON export',
        'local source recovery after reload',
        'zero hosted-analysis requests and zero service Workers',
      ],
      assets: assets.map(request => request.url),
      workers: await session.workerRecords(),
    });
  });
});
