import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  captureAccessibilityTree,
  compileModel,
  runAxe,
  sourceText,
  waitForTrace,
  withPage,
  writeArtifact,
} from './acceptance-helpers.mjs';

function rectanglesIntersect(left, right) {
  return left.x1 < right.x2 - 1 && left.x2 > right.x1 + 1
    && left.y1 < right.y2 - 1 && left.y2 > right.y1 + 1;
}

async function graphGeometry(page) {
  return page.evaluate(() => [...document.querySelectorAll('.graph-canvas')].map((container, containerIndex) => {
    const cy = container._cyreg?.cy;
    if (!cy) throw new Error('A Dagre canvas has no Cytoscape instance');
    const width = container.clientWidth;
    const height = container.clientHeight;
    const box = element => {
      const bounds = element.renderedBoundingBox({ includeLabels: true });
      return { x1: bounds.x1, y1: bounds.y1, x2: bounds.x2, y2: bounds.y2 };
    };
    return {
      containerIndex,
      width,
      height,
      nodes: cy.nodes().map(node => ({
        id: node.id(),
        body: box(node),
        bodyOnly: (() => {
          const bounds = node.renderedBoundingBox({ includeLabels: false });
          return { x1: bounds.x1, y1: bounds.y1, x2: bounds.x2, y2: bounds.y2 };
        })(),
      })),
      edges: cy.edges().map(edge => ({
        id: edge.id(),
        source: edge.source().id(),
        target: edge.target().id(),
        action: edge.data('action'),
        selfLoop: Boolean(edge.data('selfLoop')),
        parallelCount: edge.data('parallelCount'),
        bounds: box(edge),
      })),
    };
  }));
}

function assertGraphGeometry(geometries) {
  assert.ok(geometries.length > 0, 'the visual fixture must contain a Dagre graph');
  for (const geometry of geometries) {
    assert.ok(geometry.width > 0 && geometry.height > 0);
    for (let left = 0; left < geometry.nodes.length; left++) {
      const node = geometry.nodes[left];
      for (const value of Object.values(node.body)) assert.ok(Number.isFinite(value));
      for (let right = left + 1; right < geometry.nodes.length; right++) {
        assert.ok(!rectanglesIntersect(node.bodyOnly, geometry.nodes[right].bodyOnly),
          `nodes ${node.id} and ${geometry.nodes[right].id} overlap: ${JSON.stringify(geometry)}`);
      }
    }
    const clipped = [
      ...geometry.nodes.map(node => ({ id: node.id, ...node.body })),
      ...geometry.edges.map(edge => ({ id: edge.id, ...edge.bounds })),
    ].filter(bounds => bounds.x1 < -1 || bounds.y1 < -1
      || bounds.x2 > geometry.width + 1 || bounds.y2 > geometry.height + 1);
    assert.deepEqual(clipped, [], `graph labels or endpoints are clipped: ${JSON.stringify(geometry)}`);
    const stateIds = new Set(geometry.nodes.map(node => node.id));
    for (const edge of geometry.edges) {
      assert.ok(stateIds.has(edge.source) && stateIds.has(edge.target), `edge ${edge.id} has an unclear endpoint`);
    }
  }
}

export function registerAccessibilityVisualGates({ browser: getBrowser, baseUrl: getBaseUrl }) {
  test('dark production Pages views retain WCAG and graph legibility', { timeout: 90_000 }, async t => {
    await withPage(t, getBrowser(), 'visual-dark-theme', {
      url: `${getBaseUrl()}#/workbench`,
      allowedBasePath: '/ltsa.ts/',
      colorScheme: 'dark',
      initScript: () => { try { localStorage.setItem('ltsa.theme', 'dark'); } catch { /* normal storage */ } },
    }, async (page, session) => {
      assert.equal(await page.$eval('html', element => element.dataset.theme), 'dark');
      await compileModel(page, { source: 'DARK = (go -> DARK).', states: 1, transitions: 1, target: 'DARK' });
      await page.evaluate(() => document.fonts.ready);
      await runAxe(session, 'workbench-dark');
      await page.screenshot({ path: resolve(session.directory, 'workbench-dark.png') });
      const tree = await captureAccessibilityTree(session, 'workbench-dark');
      assert.ok(tree.some(node => /Compiled DARK/.test(node.name ?? '')));

      await page.goto(`${getBaseUrl()}#/guide`, { waitUntil: 'load' });
      await page.waitForSelector('.guide-page');
      await runAxe(session, 'guide-dark');
      await page.screenshot({ path: resolve(session.directory, 'guide-dark.png') });

      await page.goto(`${getBaseUrl()}#/`, { waitUntil: 'load' });
      await page.waitForSelector('.hero');
      await runAxe(session, 'homepage-dark');
      await page.screenshot({ path: resolve(session.directory, 'homepage-dark.png') });
    });
  });

  test('keyboard-only learner operations, inspector tabs, and 200% reflow remain usable', { timeout: 90_000 }, async t => {
    await withPage(t, getBrowser(), 'accessibility-keyboard-reflow', {
      url: `${getBaseUrl()}#/workbench`,
      allowedBasePath: '/ltsa.ts/',
      viewport: { width: 720, height: 500, deviceScaleFactor: 2 },
      reducedMotion: true,
    }, async (page, session) => {
      await page.focus('.cm-content');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.type('KEYBOARD = (go -> KEYBOARD).');
      assert.match(await sourceText(page), /KEYBOARD/);
      await page.focus('[data-testid="target-input"]');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.type('KEYBOARD');
      await page.focus('[data-testid="compile"]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.graph-renderer[data-render-mode="dagre"]');
      await page.waitForFunction(() => document.querySelector('.analysis-notice')?.textContent.includes('Compiled KEYBOARD'));
      await page.waitForSelector('.trace-controls .action-list button code');
      assert.equal(await page.$eval('[data-testid="compile"]', button => button.disabled), false);
      await page.evaluate(() => {
        const action = [...document.querySelectorAll('.trace-controls .action-list button')]
          .find(button => button.querySelector('code')?.textContent === 'go' && !button.disabled);
        if (!(action instanceof HTMLButtonElement)) throw new Error('The eligible go action is not a native button');
        action.focus();
      });
      await page.keyboard.press('Enter');
      await waitForTrace(page, 1, 1);

      await page.focus('#inspector-tab-graph');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.$eval('#inspector-tab-checks', tab => tab.getAttribute('aria-selected')), 'true');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'inspector-tab-checks');
      await page.keyboard.press('End');
      assert.equal(await page.$eval('#inspector-tab-exports', tab => tab.getAttribute('aria-selected')), 'true');
      await page.keyboard.press('Home');
      assert.equal(await page.$eval('#inspector-tab-graph', tab => tab.getAttribute('aria-selected')), 'true');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.$eval('#inspector-tab-exports', tab => tab.getAttribute('aria-selected')), 'true');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.$eval('#inspector-tab-animation', tab => tab.getAttribute('aria-selected')), 'true');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.$eval('#inspector-tab-checks', tab => tab.getAttribute('aria-selected')), 'true');
      await page.waitForSelector('[data-testid="run-check"]');
      await page.focus('[data-testid="run-check"]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.check-result[data-kind="satisfied"]');

      const dimensions = await page.evaluate(() => ({
        viewport: innerWidth,
        content: document.documentElement.scrollWidth,
        devicePixelRatio,
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      }));
      assert.equal(dimensions.devicePixelRatio, 2);
      assert.ok(dimensions.content <= dimensions.viewport + 1, `200% reflow overflows: ${JSON.stringify(dimensions)}`);
      assert.equal(dimensions.scrollBehavior, 'auto');
      await runAxe(session, 'workbench-200-percent-reflow');
      await page.screenshot({ path: resolve(session.directory, 'workbench-200-percent.png') });
      await writeArtifact('accessibility-keyboard-reflow/report.json', {
        protocol: 'keyboard-only source entry, target entry, compile, traversal, tab navigation, and Safety; 720 CSS px at deviceScaleFactor=2 represents a 1440px desktop at 200% zoom',
        dimensions,
        completed: ['source editing', 'compile', 'graph traversal', 'Safety', 'Left/Right/Home/End inspector tab navigation'],
      });
    });
  });

  test('long labels, loops, parallel edges, tau, wide and deep graphs pass geometry and retain review images', { timeout: 120_000 }, async t => {
    await withPage(t, getBrowser(), 'visual-graph-quality', {
      url: `${getBaseUrl()}#/workbench`, allowedBasePath: '/ltsa.ts/', viewport: { width: 1440, height: 1000, deviceScaleFactor: 1 },
    }, async (page, session) => {
      const fixtures = [
        {
          name: 'long-loops-parallel',
          target: 'VISUAL',
          states: 3,
          transitions: 5,
          source: `VISUAL = (an_exceptionally_long_action_label_that_must_remain_legible -> NEXT
  |a_second_parallel_action_with_a_long_label -> NEXT
  |internal_step -> VISUAL
  |a_named_self_loop -> VISUAL),
NEXT = (finish -> END) \\ {internal_step}.`,
        },
        {
          name: 'wide',
          target: 'WIDE',
          states: 22,
          transitions: 40,
          source: `WIDE = ROOT,
ROOT = (choice[i:1..20] -> LEAF[i]),
LEAF[i:1..20] = (finish[i] -> END).`,
        },
        {
          name: 'deep',
          target: 'DEEP',
          states: 41,
          transitions: 40,
          source: `DEEP = S[0],
S[i:0..39] = (when i < 39 step[i] -> S[i+1]
  |when i == 39 done -> END).`,
        },
      ];
      const reports = [];
      for (const fixture of fixtures) {
        await page.focus('[data-testid="target-input"]');
        await page.keyboard.down('Control');
        await page.keyboard.press('KeyA');
        await page.keyboard.up('Control');
        await page.keyboard.type(fixture.target);
        await compileModel(page, {
          source: fixture.source, target: fixture.target, states: fixture.states, transitions: fixture.transitions,
        });
        await page.evaluate(() => document.fonts.ready);
        const geometry = await graphGeometry(page);
        assertGraphGeometry(geometry);
        if (fixture.name === 'long-loops-parallel') {
          const edges = geometry[0].edges;
          assert.equal(edges.filter(edge => edge.selfLoop).length, 2);
          assert.ok(edges.some(edge => edge.action === 'tau'));
          assert.ok(edges.some(edge => edge.parallelCount === 2));
        }
        await page.screenshot({ path: resolve(session.directory, `${fixture.name}.png`) });
        reports.push({ fixture: fixture.name, geometry });
      }
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      const mobileDimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
      assert.ok(mobileDimensions.content <= mobileDimensions.viewport + 1, `narrow graph view overflows: ${JSON.stringify(mobileDimensions)}`);
      await page.screenshot({ path: resolve(session.directory, 'deep-mobile.png') });
      await writeArtifact('visual-graph-quality/report.json', {
        automatedAssertions: 'finite nonoverlapping node bodies; unclipped node/edge bounds; resolved endpoints; loop, tau, and parallel-edge identities; narrow-page reflow',
        manualReviewRequired: ['edge-label separation', 'arrowhead clarity', 'overlay/state-kind distinguishability', 'desktop and narrow legibility'],
        mobileDimensions,
        fixtures: reports,
      });
    });
  });
}
