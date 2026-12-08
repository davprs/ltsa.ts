import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.LTSA = await import('../dist/index.js');
await import('../prototype/workbench.js');
const { EXAMPLES, WALKTHROUGHS, initialState, reduce, analysisWitness } = globalThis.LTSAWorkflow;

function openExample(id) {
  return reduce(initialState(), { type: 'OPEN_EXAMPLE', id });
}

test('every bundled prototype example compiles with the expected safety result', () => {
  const expected = new Map([
    ['switch', [3, 3, 'safe']],
    ['buffer', [3, 4, 'safe']],
    ['workers', [1, 2, 'safe']],
    ['dining', [12, 16, 'deadlock']],
  ]);
  for (const example of EXAMPLES) {
    const result = LTSA.compile(example.source, example.target);
    assert.equal(result.ok, true, JSON.stringify(result.ok ? {} : result.diagnostics));
    const safety = LTSA.checkSafety(result.lts);
    assert.deepEqual([result.lts.states.length, result.lts.transitions.length, safety.kind], expected.get(example.id));
  }
});

test('editing marks a graph stale and failed compilation clears it', () => {
  let state = openExample('switch');
  state = reduce(state, { type: 'EDIT_SOURCE', source: 'SWITCH = (on -> ).\n' });
  assert.equal(state.stale, true);
  assert.ok(state.graph);
  state = reduce(state, { type: 'COMPILE' });
  assert.equal(state.stale, false);
  assert.equal(state.graph, undefined);
  assert.equal(state.diagnostics.length, 1);
  assert.equal(state.origin.edited, true);
});

test('transformed views preserve the original graph used for analysis and witnesses', () => {
  let state = openExample('dining');
  const original = state.original;
  state = reduce(state, { type: 'SET_GRAPH_MODE', mode: 'minimal' });
  assert.equal(state.graphMode, 'minimal');
  assert.equal(state.original, original);
  state = reduce(state, { type: 'RUN_ANALYSIS' });
  assert.equal(state.analysis.result.kind, 'deadlock');
  state = reduce(state, { type: 'SHOW_WITNESS' });
  assert.equal(state.graph, original);
  assert.equal(state.trace.edges.length, 2);
  state = reduce(state, { type: 'TRACE_NEXT' });
  state = reduce(state, { type: 'TRACE_NEXT' });
  assert.equal(state.trace.edges.at(-1).to, state.analysis.result.state);
  state = reduce(state, { type: 'SET_GRAPH_MODE', mode: 'deterministic' });
  assert.equal(state.graphMode, 'deterministic');
  assert.equal(state.original, original);
});

test('all guided journeys dispatch to completion without closing their controls', () => {
  for (const scenario of WALKTHROUGHS) {
    let state = reduce(initialState(), scenario.reset);
    state = reduce(state, { type: 'TOGGLE_WALKTHROUGH' });
    state = reduce(state, { type: 'SELECT_WALKTHROUGH', id: scenario.id });
    for (const step of scenario.steps) {
      state = reduce(state, step.action);
      if (step.then) state = reduce(state, step.then);
      state = reduce(state, { type: 'ADVANCE_WALKTHROUGH' });
    }
    assert.equal(state.walkthrough.index, scenario.steps.length);
    assert.equal(state.walkthroughOpen, true);
    if (scenario.id === 'deadlock') assert.equal(analysisWitness(state.analysis).prefix.length, 2);
    if (scenario.id === 'invalid') {
      assert.deepEqual(state.diagnostics, []);
      assert.ok(state.graph);
    }
    if (scenario.id === 'local') {
      assert.equal(state.origin.kind, 'local');
      assert.match(state.source, /My local variation/);
      assert.equal(state.localModels.length, 1);
    }
  }
});

test('saving, reopening, importing, and restoring preserve model ownership', () => {
  const bundled = EXAMPLES.find(example => example.id === 'buffer');
  let state = openExample('buffer');
  state = reduce(state, { type: 'EDIT_SOURCE', append: '\n// Personal variation\n' });
  state = reduce(state, { type: 'SAVE_MODEL', id: 'personal', savedAt: 0 });
  assert.equal(bundled.source.includes('Personal variation'), false);
  assert.equal(state.origin.kind, 'local');
  state = reduce(state, { type: 'OPEN_EXAMPLE', id: 'switch' });
  state = reduce(state, { type: 'OPEN_LOCAL', id: 'personal' });
  assert.match(state.source, /Personal variation/);
  const restored = initialState({
    source: state.source, fileName: state.fileName, origin: state.origin, localModels: state.localModels,
  });
  assert.equal(restored.origin.kind, 'local');
  assert.match(restored.source, /Personal variation/);
  const imported = reduce(restored, { type: 'IMPORT_FILE', source: 'IMPORTED = (go -> IMPORTED).\n', fileName: 'imported.fsp' });
  assert.equal(imported.origin.kind, 'draft');
  assert.equal(imported.graph.name, 'IMPORTED');
});
