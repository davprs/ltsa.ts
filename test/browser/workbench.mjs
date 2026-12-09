import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import puppeteer from 'puppeteer';

const applicationUrl = pathToFileURL(resolve('prototype/workbench.html')).href;
const artifacts = resolve('test-results');
let browser;

async function openPage(t, route = 'workbench') {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('error', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
  });
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.goto(`${applicationUrl}#${route}`);
  await page.waitForSelector('#main-content');
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], 'the workbench must not throw browser exceptions');
    assert.deepEqual(remoteRequests, [], 'the single-file workbench must not require network resources');
  });
  return page;
}

async function clickControl(page, pattern) {
  const result = await page.evaluate((source, flags) => {
    const expression = new RegExp(source, flags);
    const controls = [...document.querySelectorAll('button, a, summary')];
    const labels = controls.map(control => control.textContent.replace(/\s+/g, ' ').trim());
    const index = labels.findIndex(label => expression.test(label));
    if (index < 0) return { labels };
    const label = labels[index];
    controls[index].click();
    return { label };
  }, pattern.source, pattern.flags);
  if ('label' in result) return;
  assert.fail(`No control matched ${pattern}. Available controls: ${JSON.stringify(result.labels)}`);
}

async function setSource(page, source) {
  await page.waitForSelector('textarea.source-editor');
  await page.$eval('textarea.source-editor', (editor, value) => {
    editor.value = value;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }, source);
}

async function compileSource(page, source) {
  await setSource(page, source);
  await clickControl(page, /compile/i);
}

async function bodyText(page) {
  return page.$eval('body', body => body.innerText.replace(/\s+/g, ' '));
}

test.before(async () => {
  await mkdir(artifacts, { recursive: true });
  browser = await puppeteer.launch({
    headless: 'shell',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
});

test.after(async () => {
  await browser?.close();
});

test('homepage and FSP guide render locally and runnable examples open in the workbench', async t => {
  const page = await openPage(t, 'home');
  const home = await bodyText(page);
  assert.match(home, /LTSA/i);
  assert.match(home, /Finite State Process|FSP/i);
  assert.match(home, /browser|local/i);
  await page.screenshot({ path: resolve(artifacts, 'homepage.png'), fullPage: true });

  await page.goto(`${applicationUrl}#guide`);
  await page.waitForSelector('.guide-section');
  const guide = await bodyText(page);
  for (const concept of ['action prefix', 'when', 'const', 'range', 'forall']) {
    assert.match(guide, new RegExp(concept, 'i'), `guide must explain ${concept}`);
  }

  await clickControl(page, /open.*workbench|run.*workbench|try.*workbench/i);
  await page.waitForSelector('textarea.source-editor');
  assert.match(await page.$eval('textarea.source-editor', editor => editor.value), /=/);
});

test('all ten bundled examples compile through the workbench', { timeout: 30_000 }, async t => {
  const page = await openPage(t);
  const names = await page.$$eval('.library .model-button', buttons => buttons.map(button => button.textContent.replace(/\s+/g, ' ').trim()));
  assert.equal(names.length, 10);
  for (let index = 0; index < names.length; index++) {
    await page.$$eval('.library .model-button', (buttons, selected) => {
      const button = buttons[selected];
      if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing example button ${selected}`);
      button.click();
    }, index);
    await clickControl(page, /compile/i);
    await page.waitForFunction(() => /\d+ states?/.test(document.querySelector('.graph-meta')?.textContent ?? ''));
    assert.equal(await page.$$eval('.diagnostics .diagnostic', diagnostics => diagnostics.length), 0, `${names[index]} should compile without diagnostics`);
  }
});

test('compilation draws labelled states, minimization is reversible, and actions can be simulated', async t => {
  const page = await openPage(t);
  await compileSource(page, 'P = (left -> P | right -> END).');
  await page.waitForSelector('.graph-canvas svg .graph-node');
  assert.equal(await page.$$eval('.graph-canvas svg .graph-node', nodes => nodes.length), 2);
  const graphText = await page.$eval('.graph-canvas', graph => graph.textContent);
  assert.match(graphText, /left/);
  assert.match(graphText, /right/);

  await clickControl(page, /^minimi[sz]ed$/i);
  await page.waitForSelector('.graph-canvas svg .graph-node');
  await clickControl(page, /^original$/i);
  await page.waitForSelector('.graph-canvas svg .graph-node');

  await clickControl(page, /^left\b/i);
  await page.waitForSelector('.trace-step');
  assert.match(await page.$eval('.trace-panel', panel => panel.textContent), /left/);
  await clickControl(page, /^reset$/i);
  await page.screenshot({ path: resolve(artifacts, 'workbench.png'), fullPage: true });
});

test('editing marks results stale and malformed FSP produces accessible source diagnostics', async t => {
  const page = await openPage(t);
  await compileSource(page, 'P = (go -> P).');
  await page.waitForSelector('.graph-canvas svg .graph-node');
  await setSource(page, 'P = (go -> ).');
  await page.waitForSelector('.stale-banner:not(.hidden)');

  await clickControl(page, /compile/i);
  await page.waitForSelector('.diagnostics .diagnostic');
  assert.equal(await page.$eval('textarea.source-editor', editor => editor.getAttribute('aria-invalid')), 'true');
  assert.match(await page.$eval('.diagnostics', diagnostics => diagnostics.textContent), /expected|unexpected|process|action|token/i);
});

test('safety and progress checks expose inspectable witnesses', async t => {
  const page = await openPage(t);
  await compileSource(page, 'P = (start -> STOP).');
  await clickControl(page, /run check|check safety|analy[sz]e/i);
  await page.waitForFunction(() => /deadlock/i.test(document.querySelector('.analysis-body')?.textContent ?? ''));
  assert.match(await page.$eval('.analysis-body', analysis => analysis.textContent), /start/);
  await clickControl(page, /replay|show.*trace|witness|restart.*trace/i);
  await page.waitForSelector('.trace-step');

  await compileSource(page, `
    P = (spin -> P | serve -> DONE),
    DONE = (spin -> DONE).
    progress SERVICE = {serve}
  `);
  const check = await page.$('.check-select');
  if (check) {
    const values = await page.$$eval('.check-select option', options => options.map(option => option.value));
    const progress = values.find(value => /progress/i.test(value));
    if (progress) await page.select('.check-select', progress);
  }
  await clickControl(page, /run check|check progress|analy[sz]e/i);
  await page.waitForFunction(() => /progress|SERVICE|violation/i.test(document.querySelector('.analysis-body')?.textContent ?? ''));
  assert.match(await page.$eval('.analysis-body', analysis => analysis.textContent), /SERVICE|violation/i);
});

test('internal-cycle and fluent assertion checks render violations with replayable witnesses', async t => {
  const page = await openPage(t);
  await compileSource(page, String.raw`P = (spin -> P) \ {spin}.`);
  await page.select('.check-select', 'internal-cycle');
  await clickControl(page, /run check/i);
  await page.waitForFunction(() => /Potential internal-action cycle/.test(document.querySelector('.analysis-body')?.textContent ?? ''));
  assert.match(await page.$eval('.analysis-body', analysis => analysis.textContent), /tau-only cycle/);
  await clickControl(page, /replay tau cycle/i);
  await page.waitForSelector('.trace-step');

  await clickControl(page, /Outstanding request/i);
  await clickControl(page, /compile/i);
  await page.select('.check-select', 'assert:COMPLETES');
  await clickControl(page, /run check/i);
  await page.waitForFunction(() => /COMPLETES violated/.test(document.querySelector('.analysis-body')?.textContent ?? ''));
  assert.match(await page.$eval('.analysis-body', analysis => analysis.textContent), /Counterexample/);
  await clickControl(page, /restart counterexample/i);
  await page.waitForSelector('.trace-step');
});

test('named models survive reload and FSP files round-trip through import and export', { timeout: 15_000 }, async t => {
  const page = await openPage(t);
  const source = 'SAVED = (open -> close -> SAVED).';
  await page.$eval('.file-identity input', input => {
    input.value = 'Browser acceptance';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await setSource(page, source);
  await clickControl(page, /^save\b/i);
  await page.reload();
  await page.waitForSelector('textarea.source-editor');
  await clickControl(page, /Browser acceptance/i);
  await page.waitForFunction(expected => document.querySelector('textarea.source-editor')?.value === expected, {}, source);

  const imported = resolve(artifacts, 'imported.fsp');
  await writeFile(imported, 'IMPORTED = (read -> write -> IMPORTED).');
  const input = await page.$('#file-input');
  await input.uploadFile(imported);
  await page.waitForFunction(() => document.querySelector('textarea.source-editor')?.value.includes('IMPORTED'));

  await page.evaluate(() => {
    const createObjectURL = URL.createObjectURL.bind(URL);
    const anchorClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = blob => {
      window.__fspExport = blob;
      return createObjectURL(blob);
    };
    HTMLAnchorElement.prototype.click = function (...args) {
      if (this.download) {
        window.__fspExportName = this.download;
        return;
      }
      return anchorClick.apply(this, args);
    };
  });
  await clickControl(page, /export/i);
  await page.waitForFunction(() => window.__fspExport instanceof Blob);
  assert.match(await page.evaluate(() => window.__fspExport.text()), /IMPORTED/);
  assert.match(await page.evaluate(() => window.__fspExportName), /\.fsp$/);
});

test('the workbench remains usable at a narrow mobile viewport', async t => {
  const page = await openPage(t);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.reload();
  await page.waitForSelector('textarea.source-editor');
  await compileSource(page, 'MOBILE = (next -> MOBILE).');
  await page.waitForSelector('.graph-canvas svg .graph-node');
  const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, content: document.documentElement.scrollWidth }));
  assert.ok(dimensions.content <= dimensions.viewport + 1, `mobile page overflows horizontally: ${JSON.stringify(dimensions)}`);
  await page.screenshot({ path: resolve(artifacts, 'mobile-workbench.png'), fullPage: true });
});

test('large models use a bounded representation instead of creating thousands of SVG nodes', async t => {
  const page = await openPage(t);
  await compileSource(page, `
    const LIMIT = 1100
    range N = 0..LIMIT
    P = COUNT[0],
    COUNT[i:N] = (when i < LIMIT next[i] -> COUNT[i+1]).
  `);
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.graph-canvas');
    return canvas && /large|transition|1100|1,102|1102/i.test(canvas.textContent);
  });
  const nodes = await page.$$eval('.graph-canvas .graph-node', elements => elements.length);
  assert.ok(nodes < 500, `expected bounded graph rendering, received ${nodes} SVG nodes`);
  assert.match(await page.$eval('.graph-canvas', canvas => canvas.textContent), /transition|state|large/i);
});
