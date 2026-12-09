import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import {
  canUseAutomaticLayout,
  describeTransition,
  getGraphRenderMode,
  getTransitionPage,
  MAX_AUTOMATIC_STATES,
  MAX_AUTOMATIC_TRANSITIONS,
  normalizeOverlays,
  stateOverlayKinds,
  summarizeOverlays,
  TRANSITION_PAGE_SIZE,
  translateGraph,
} from '../web/graph/adapter.ts';

function fixtureGraph(stateCount = 3, transitionCount = 0) {
  const states = Array.from({ length: stateCount }, (_, id) => ({
    id,
    kind: id === stateCount - 1 && stateCount > 1 ? 'end' : 'normal',
  }));
  const transitions = Array.from({ length: transitionCount }, (_, id) => ({
    id,
    from: id % stateCount,
    action: `a${id}`,
    to: (id + 1) % stateCount,
  }));
  return {
    schema: 'ltsa.lts',
    version: 1,
    id: `fixture-${stateCount}-${transitionCount}`,
    name: 'Fixture',
    provenance: { kind: 'original', target: 'FIXTURE' },
    initial: 0,
    alphabet: transitions.map(edge => edge.action),
    states,
    transitions,
  };
}

function richGraph() {
  return {
    schema: 'ltsa.lts',
    version: 1,
    id: 'rich-fixture',
    name: 'Sparse public ids',
    provenance: { kind: 'original', target: 'P' },
    initial: 0,
    alphabet: ['choose', 'other', 'reset', 'tau'],
    states: [
      { id: 5, kind: 'error' },
      { id: 0, kind: 'normal' },
      { id: 2, kind: 'end' },
    ],
    // Deliberately out of order: element translation must be deterministic.
    transitions: [
      { id: 11, from: 2, action: 'reset', to: 0 },
      { id: 7, from: 0, action: 'choose', to: 2 },
      { id: 9, from: 2, action: 'tau', to: 2 },
      { id: 3, from: 0, action: 'choose', to: 5 },
      { id: 12, from: 2, action: 'other', to: 0 },
    ],
  };
}

function deepFreeze(value) {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function nodesOf(elements) {
  return elements.filter(element => element.group === 'nodes');
}

function edgesOf(elements) {
  return elements.filter(element => element.group === 'edges');
}

test('translation preserves directed public relations, state kinds, same-action alternatives, loops, and tau', () => {
  const graph = richGraph();
  const before = structuredClone(graph);
  const elements = translateGraph(graph);
  const nodes = nodesOf(elements);
  const edges = edgesOf(elements);

  assert.equal(nodes.length, 3);
  assert.equal(edges.length, 5);
  assert.deepEqual(nodes.map(node => node.data.stateId), [0, 2, 5], 'states are sorted by sparse public id');
  assert.deepEqual(edges.map(edge => edge.data.transitionId), [3, 7, 9, 11, 12], 'edges are sorted by public transition id');
  assert.deepEqual(graph, before, 'translation does not reorder or mutate the input');

  const initial = nodes.find(node => node.data.stateId === 0);
  const end = nodes.find(node => node.data.stateId === 2);
  const error = nodes.find(node => node.data.stateId === 5);
  assert.equal(initial.data.initial, true);
  assert.match(initial.classes, /initial/);
  assert.match(initial.data.displayLabel, /▶ 0/);
  assert.equal(end.data.kind, 'end');
  assert.match(end.data.displayLabel, /END/);
  assert.match(end.classes, /kind-end/);
  assert.equal(error.data.kind, 'error');
  assert.match(error.data.displayLabel, /ERROR/);
  assert.match(error.classes, /kind-error/);

  const alternatives = edges.filter(edge => edge.data.action === 'choose');
  assert.equal(alternatives.length, 2, 'same-label nondeterministic alternatives remain separate');
  assert.deepEqual(alternatives.map(edge => [edge.data.from, edge.data.to]), [[0, 5], [0, 2]]);
  assert.ok(alternatives.every(edge => edge.data.label === 'choose'));
  assert.ok(alternatives.every(edge => edge.data.source === 'state:0'));
  assert.equal(new Set(alternatives.map(edge => edge.data.id)).size, 2);

  const loop = edges.find(edge => edge.data.transitionId === 9);
  assert.equal(loop.data.source, 'state:2');
  assert.equal(loop.data.target, 'state:2');
  assert.equal(loop.data.selfLoop, true);
  assert.equal(loop.data.tau, true);
  assert.match(loop.classes, /self-loop/);
  assert.match(loop.classes, /tau/);
  assert.equal(loop.data.loopDirection, '-45deg');
  assert.equal(loop.data.label, 'tau');
  assert.match(describeTransition(loop.data), /tau \(internal action\)/);

  const parallel = edges.filter(edge => edge.data.from === 2 && edge.data.to === 0);
  assert.equal(parallel.length, 2);
  assert.deepEqual(parallel.map(edge => edge.data.parallelIndex), [0, 1]);
  assert.ok(parallel.every(edge => edge.data.parallelCount === 2));
});

test('overlays use textual markers and independent sets without mutating replay/witness inputs', () => {
  const graph = richGraph();
  const overlays = deepFreeze({
    currentStates: [2],
    traceStates: [0, 2],
    traceTransitions: [3],
    witnessStates: [5],
    witnessTransitions: [7],
    participantStates: [2],
    participantNames: ['LEFT', 'LEFT', 'RIGHT'],
  });
  const graphBefore = structuredClone(graph);
  const overlaysBefore = structuredClone(overlays);
  const elements = translateGraph(graph, overlays);
  const normalized = normalizeOverlays(overlays);
  const state2 = nodesOf(elements).find(node => node.data.stateId === 2);
  const state5 = nodesOf(elements).find(node => node.data.stateId === 5);
  const traceEdge = edgesOf(elements).find(edge => edge.data.transitionId === 3);
  const witnessEdge = edgesOf(elements).find(edge => edge.data.transitionId === 7);

  assert.deepEqual(stateOverlayKinds(normalized, 2), ['current', 'trace', 'participant']);
  assert.deepEqual(state2.data.overlays, ['current', 'trace', 'participant']);
  assert.match(state2.data.displayLabel, /C T P/);
  assert.match(state2.data.description, /current, trace, participant/);
  assert.match(state2.classes, /overlay-current/);
  assert.match(state2.classes, /overlay-trace/);
  assert.match(state2.classes, /overlay-participant/);
  assert.deepEqual(state5.data.overlays, ['witness']);
  assert.match(state5.data.displayLabel, /W/);
  assert.equal(traceEdge.data.displayLabel, 'choose  T');
  assert.deepEqual(traceEdge.data.overlays, ['trace']);
  assert.match(traceEdge.classes, /overlay-trace/);
  assert.equal(witnessEdge.data.displayLabel, 'choose  W');
  assert.deepEqual(witnessEdge.data.overlays, ['witness']);
  assert.match(witnessEdge.classes, /overlay-witness/);
  assert.deepEqual(normalized.participantNames, ['LEFT', 'RIGHT']);

  const summary = summarizeOverlays(overlays);
  assert.match(summary, /Current states: 2/);
  assert.match(summary, /Trace transitions: 3/);
  assert.match(summary, /Witness transitions: 7/);
  assert.match(summary, /Participating components: LEFT, RIGHT/);
  assert.deepEqual(graph, graphBefore);
  assert.deepEqual(overlays, overlaysBefore);
});

test('translated rows and elements do not alias graph state or transition objects', () => {
  const graph = richGraph();
  const before = structuredClone(graph);
  const page = getTransitionPage(graph);
  page.rows[0].action = 'consumer mutation';
  const elements = translateGraph(graph);
  edgesOf(elements)[0].data.displayLabel = 'consumer mutation';
  const fresh = translateGraph(graph);

  assert.deepEqual(graph, before);
  assert.notEqual(fresh[0].data.displayLabel, 'consumer mutation');
  assert.notEqual(getTransitionPage(graph).rows[0].action, 'consumer mutation');
  assert.equal(getTransitionPage(graph).rows[0].id, graph.transitions[0].id);
});

test('automatic Dagre is bounded at exactly 200 states and 1000 transitions', () => {
  const atBounds = fixtureGraph(MAX_AUTOMATIC_STATES, MAX_AUTOMATIC_TRANSITIONS);
  assert.equal(MAX_AUTOMATIC_STATES, 200);
  assert.equal(MAX_AUTOMATIC_TRANSITIONS, 1000);
  assert.equal(getGraphRenderMode(atBounds), 'dagre');
  assert.equal(canUseAutomaticLayout(atBounds), true);
  assert.equal(nodesOf(translateGraph(atBounds)).length, 200);
  assert.equal(edgesOf(translateGraph(atBounds)).length, 1000);

  const tooManyStates = fixtureGraph(MAX_AUTOMATIC_STATES + 1, 0);
  const tooManyTransitions = fixtureGraph(MAX_AUTOMATIC_STATES, MAX_AUTOMATIC_TRANSITIONS + 1);
  assert.equal(getGraphRenderMode(tooManyStates), 'text');
  assert.equal(canUseAutomaticLayout(tooManyStates), false);
  assert.equal(getGraphRenderMode(tooManyTransitions), 'text');
  assert.equal(canUseAutomaticLayout(tooManyTransitions), false);
});

test('large graph pagination returns exactly 400 cloned rows per full page and clamps indexes', () => {
  const graph = fixtureGraph(80, 801);
  const originalFirstAction = graph.transitions[0].action;
  const first = getTransitionPage(graph, 0);
  const second = getTransitionPage(graph, 1);
  const third = getTransitionPage(graph, 2);
  const clampedHigh = getTransitionPage(graph, 99);
  const clampedLow = getTransitionPage(graph, -10);
  const invalid = getTransitionPage(graph, Number.NaN);

  assert.equal(TRANSITION_PAGE_SIZE, 400);
  assert.equal(first.pageCount, 3);
  assert.equal(first.rows.length, 400);
  assert.equal(second.rows.length, 400);
  assert.equal(third.rows.length, 1);
  assert.equal(first.firstRow, 1);
  assert.equal(first.lastRow, 400);
  assert.equal(second.firstRow, 401);
  assert.equal(second.lastRow, 800);
  assert.equal(third.firstRow, 801);
  assert.equal(third.lastRow, 801);
  assert.equal(second.rows[0].id, 400);
  assert.equal(third.rows[0].id, 800);
  assert.equal(clampedHigh.page, 2);
  assert.deepEqual(clampedHigh.rows, third.rows);
  assert.equal(clampedLow.page, 0);
  assert.equal(invalid.page, 0);

  first.rows[0].action = 'changed by consumer';
  assert.equal(graph.transitions[0].action, originalFirstAction);
  assert.notEqual(first.rows[0], graph.transitions[0]);

  const empty = getTransitionPage(fixtureGraph(1, 0), 100);
  assert.equal(empty.page, 0);
  assert.equal(empty.pageCount, 1);
  assert.equal(empty.firstRow, 0);
  assert.equal(empty.lastRow, 0);
  assert.deepEqual(empty.rows, []);
});

test('overlay summaries are bounded for replaying very large traces', () => {
  const values = Array.from({ length: 10_000 }, (_, id) => id);
  const summary = summarizeOverlays({
    currentStates: values,
    traceTransitions: values,
    participantNames: values.map(id => `component-${id}`),
  });
  assert.ok(summary.length < 500, `summary must stay bounded, got ${summary.length} characters`);
  assert.match(summary, /\+9988 more/);
  assert.doesNotMatch(summary, /9999/);
});

// Opt in with LTSA_GRAPH_BROWSER=1. This keeps the default Node test suite independent
// of a downloaded browser while providing a no-script-change real-browser check.
test('browser: overlays preserve layout, text actions work, fallback pages, and disposal is clean', {
  skip: !process.env.LTSA_GRAPH_BROWSER,
  timeout: 45_000,
}, async t => {
  const [{ build }, { svelte }, { viteSingleFile }, { default: puppeteer }, { AxePuppeteer }] = await Promise.all([
    import('vite'),
    import('@sveltejs/vite-plugin-svelte'),
    import('vite-plugin-singlefile'),
    import('puppeteer'),
    import('@axe-core/puppeteer'),
  ]);
  const outDir = resolve('.cache/graph-adapter-browser');
  await build({
    configFile: false,
    root: resolve('.'),
    base: './',
    plugins: [svelte(), viteSingleFile()],
    logLevel: 'silent',
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: { input: resolve('web/graph/browser-fixture.html') },
    },
  });
  const fixture = resolve(outDir, 'web/graph/browser-fixture.html');
  await access(fixture);

  const browser = await puppeteer.launch({
    headless: 'shell',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('error', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
  });
  t.after(async () => {
    await context.close();
    await browser.close();
    assert.deepEqual(errors, [], 'browser renderer must not throw');
    assert.deepEqual(remoteRequests, [], 'browser fixture must remain local');
  });

  await page.setViewport({ width: 1200, height: 900 });
  await page.goto(pathToFileURL(fixture).href);
  await page.waitForSelector('.graph-renderer[data-render-mode="dagre"]');
  await page.waitForSelector('.graph-canvas canvas');
  await page.waitForFunction(() => document.querySelector('.graph-renderer')?.getAttribute('data-layout-revision') === '1');
  const initialRevision = await page.$eval('.graph-renderer', element => element.getAttribute('data-layout-revision'));
  assert.match(await page.$eval('.graph-renderer', element => element.textContent), /choose/);
  assert.match(await page.$eval('.graph-renderer', element => element.textContent), /tau/);
  assert.match(await page.$eval('.graph-renderer', element => element.textContent), /ERROR/);

  await page.click('#advance');
  await page.waitForSelector('button[data-state-id="1"][data-overlays~="current"]');
  assert.equal(
    await page.$eval('.graph-renderer', element => element.getAttribute('data-layout-revision')),
    initialRevision,
    'replay/trace/witness/participant updates must not rerun Dagre',
  );
  assert.match(await page.$eval('.overlay-summary', element => element.textContent), /Participating components: LEFT, RIGHT/);
  await page.click('[aria-label="+ Zoom in"]');
  await page.click('[aria-label="− Zoom out"]');
  assert.equal(await page.$eval('.graph-renderer', element => element.getAttribute('data-layout-revision')), initialRevision);

  await page.click('.text-equivalent summary');
  await page.waitForSelector('.text-equivalent[open] .state-actions');
  await page.waitForSelector('.state-actions button[data-state-id="2"]');
  assert.equal(
    await page.$eval('.state-actions button[data-state-id="2"]', button => button.getAttribute('aria-label')),
    '2 ERROR W Select State 2, error state, overlays: witness',
    'text state buttons retain a complete accessible name without duplicate hidden layout content',
  );
  await page.click('.state-actions button[data-state-id="2"]');
  assert.equal(await page.$eval('#selection', element => element.textContent), 'Selected state: 2');
  assert.equal(await page.$eval('.transition-details', details => details.open), false);
  await page.click('.transition-details > summary');
  await page.waitForSelector('.transition-details[open] tbody');
  await page.focus('tbody tr[data-transition-id="0"] button[data-state-id="0"]');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#selection', element => element.textContent), 'Selected state: 0');
  const smallAccessibility = await new AxePuppeteer(page).analyze();
  assert.deepEqual(
    smallAccessibility.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target) })),
    [],
    'small graph and open text equivalent must pass axe',
  );

  await page.click('#large');
  await page.waitForSelector('.graph-renderer[data-render-mode="text"]');
  assert.equal(await page.$$eval('.graph-canvas canvas', canvases => canvases.length), 0);
  await page.click('.transition-details > summary');
  await page.waitForSelector('.transition-details[open] tbody');
  assert.equal(await page.$$eval('tbody tr[data-transition-id]', rows => rows.length), 400);
  assert.match(await page.$eval('.page-status', element => element.textContent), /1–400 of 801/);
  assert.equal(
    await page.$eval('tbody tr[data-transition-id="0"] button[data-state-id="0"]', button => button.getAttribute('aria-label')),
    '▶ 0 CP Select State 0, normal state, initial, overlays: current, participant',
    'transition endpoint buttons retain state, initial, and overlay semantics',
  );
  await page.waitForFunction(() => document.querySelectorAll('.state-actions li').length === 400);
  assert.equal(await page.$eval('.state-actions ul', list => list.getAttribute('aria-busy')), 'false');
  await page.focus('tbody tr[data-transition-id="399"] button[data-state-id="399"]');
  await page.keyboard.press('Enter');
  assert.equal(
    await page.$eval('#selection', element => element.textContent),
    'Selected state: 399',
    'keyboard selection must reveal and activate a state in an initially offscreen contained cell',
  );
  const largeAccessibility = await new AxePuppeteer(page).analyze();
  assert.deepEqual(
    largeAccessibility.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target) })),
    [],
    'paginated large graph must pass axe',
  );
  await page.click('[aria-label="Next transition page"]');
  await page.waitForFunction(() => document.querySelector('.text-graph')?.getAttribute('data-page') === '2');
  assert.equal(await page.$$eval('tbody tr[data-transition-id]', rows => rows.length), 400);
  assert.equal(await page.$eval('tbody tr[data-transition-id]', row => row.getAttribute('data-transition-id')), '400');
  assert.match(await page.$eval('tbody tr[data-transition-id="400"]', row => row.getAttribute('data-overlays')), /trace/);
  await page.click('[aria-label="Next transition page"]');
  await page.waitForFunction(() => document.querySelector('.text-graph')?.getAttribute('data-page') === '3');
  assert.equal(await page.$$eval('tbody tr[data-transition-id]', rows => rows.length), 1);
  assert.equal(await page.$eval('tbody tr[data-transition-id]', row => row.getAttribute('data-transition-id')), '800');

  assert.equal(await page.$$eval('.state-actions li', rows => rows.length), 400, 'state actions must also be bounded');
  await page.click('[aria-label="Next state page"]');
  await page.waitForFunction(() => document.querySelector('.state-actions ul')?.getAttribute('data-state-page') === '2');
  assert.equal(await page.$$eval('.state-actions li', rows => rows.length), 400);
  await page.click('[aria-label="Next state page"]');
  await page.waitForFunction(() => document.querySelector('.state-actions ul')?.getAttribute('data-state-page') === '3');
  assert.equal(await page.$$eval('.state-actions li', rows => rows.length), 200, 'isolated states remain reachable on the last state page');

  await page.setViewport({ width: 390, height: 844 });
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
  assert.ok(dimensions.content <= dimensions.viewport + 1, `fallback must not overflow mobile: ${JSON.stringify(dimensions)}`);
  await page.evaluate(() => {
    document.querySelector('#small').click();
    document.querySelector('#unmount').click();
  });
  await page.waitForFunction(() => !document.querySelector('.graph-renderer'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$$eval('.state-actions li', rows => rows.length), 0, 'pending state actions must not remount after disposal');
});
