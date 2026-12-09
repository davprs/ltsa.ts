import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';

const outputDirectory = await mkdtemp(join(tmpdir(), 'ltsa-analysis-resources-'));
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
  ANALYSIS_DEFAULT_MAX_STATES,
  ANALYSIS_DEFAULT_MAX_STEPS,
  ANALYSIS_DEFAULT_MAX_TRANSITIONS,
  ANALYSIS_PROTOCOL,
  ANALYSIS_PROTOCOL_VERSION,
  AnalysisRuntime,
} = await import(pathToFileURL(outputFile).href);
after(async () => rm(outputDirectory, { recursive: true, force: true }));

function compile(runtime, source, version, options) {
  return runtime.handleMessage({
    protocol: ANALYSIS_PROTOCOL,
    version: ANALYSIS_PROTOCOL_VERSION,
    generation: 1,
    requestId: `resource-${version}`,
    document: { uri: 'file:///workspace/resources.fsp', version },
    target: 'P',
    operation: 'compile',
    payload: { source, ...(options ? { options } : {}) },
  });
}

function source(transitions) {
  return `range N = 0..${transitions - 1}\nP = (a[i:N] -> STOP).`;
}

test('browser defaults distinguish 500,000 transitions from the independent 10,000,000-step ceiling', { timeout: 120_000 }, () => {
  assert.equal(ANALYSIS_DEFAULT_MAX_STATES, 100_000);
  assert.equal(ANALYSIS_DEFAULT_MAX_TRANSITIONS, 500_000);
  assert.equal(ANALYSIS_DEFAULT_MAX_STEPS, 10_000_000);

  const runtime = new AnalysisRuntime(1);
  const atLimit = compile(runtime, source(100_000), 1, { maxTransitions: 100_000 });
  assert.equal(atLimit.ok, true, atLimit.ok ? undefined : JSON.stringify(atLimit.diagnostics));
  assert.equal(atLimit.result.original.transitions.length, 100_000);

  const aboveLimit = compile(runtime, source(100_001), 2, { maxTransitions: 100_000 });
  assert.equal(aboveLimit.ok, false, JSON.stringify(aboveLimit));
  assert.equal(aboveLimit.diagnostics[0].code, 'transition-limit');
  assert.equal(aboveLimit.result, undefined);

  const byDefault = compile(runtime, source(100_001), 3);
  assert.equal(byDefault.ok, true, byDefault.ok ? undefined : JSON.stringify(byDefault.diagnostics));
  assert.equal(byDefault.result.original.transitions.length, 100_001,
    'the browser default must not inherit the smaller 100,000-state ceiling');
});
