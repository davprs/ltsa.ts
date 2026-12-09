import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { ADR_GATES, benchmarkReportProvenance, inspectDirectoryArtifact } from './browser/acceptance-helpers.mjs';
import { loadMediumFixture, MEDIUM_PROVENANCE } from './reference/medium-fixture.mjs';

const MEDIUM_SOURCE_REVISION = /\/blob\/([0-9a-f]{40})\//.exec(MEDIUM_PROVENANCE)?.[1];
assert.ok(MEDIUM_SOURCE_REVISION, 'the pinned medium fixture provenance must name its exact source revision');

function summarize(values) {
  const ordered = [...values].sort((left, right) => left - right);
  return {
    samples: values.length,
    median: ordered[Math.floor((ordered.length - 1) / 2)],
    p95: ordered[Math.max(0, Math.ceil(ordered.length * 0.95) - 1)],
    maximum: ordered.at(-1),
    values,
  };
}

assert.equal(process.versions.node.split('.')[0], '24', 'the absolute Node performance gate must run on current-LTS Node 24');
assert.equal(typeof globalThis.gc, 'function', 'run with node --expose-gc so retained-memory baselines are deterministic');

const fixture = await loadMediumFixture();
const source = fixture.fixtureBytes.toString('latin1');
const artifactPath = resolve('dist/index.js');
const artifactBytes = await readFile(artifactPath);
const artifactSha256 = createHash('sha256').update(artifactBytes).digest('hex');
const distArtifact = await inspectDirectoryArtifact('dist');
const lockfileBytes = await readFile(resolve('package-lock.json'));

function trial(index, phase) {
  globalThis.gc();
  const heapBeforeBytes = getHeapStatistics().heapUsed;
  const startedAt = performance.now();
  const compiled = compile(source, 'DINERS');
  assert.ok(compiled.ok, `compile failed: ${JSON.stringify(compiled.diagnostics)}`);
  assert.ok(compiled.lts, 'DINERS must produce a completed original graph');
  assert.equal(compiled.lts.states.length, 7_774);
  assert.equal(compiled.lts.transitions.length, 34_240);
  const safety = checkSafety(compiled.lts);
  assert.equal(safety.kind, 'violation');
  assert.match(safety.witness?.prefix.map(edge => edge.action).join(',') ?? '', /./);
  assert.equal(safety.witness?.prefix.length, 10);
  assert.equal(safety.witness?.cycle.length, 0);
  const elapsedMs = performance.now() - startedAt;
  const heapAfterBytes = getHeapStatistics().heapUsed;
  const resource = process.resourceUsage();
  return {
    trial: index + 1,
    phase,
    elapsedMs,
    graphId: compiled.lts.id,
    heapBeforeBytes,
    heapAfterBytes,
    maxRssBytes: resource.maxRSS * 1024,
  };
}

const benchmarkProvenance = await benchmarkReportProvenance();
const expectedManifest = benchmarkProvenance.fixtureManifest.manifest;
assert.equal(fixture.fixtureSha256, expectedManifest.fixtures.medium.sha256,
  'the medium fixture differs from the checked-in benchmark manifest');
assert.equal(artifactSha256, expectedManifest.artifacts.nodeDistIndex.sha256,
  'dist/index.js differs from the checked-in benchmark manifest');
assert.equal(distArtifact.algorithm, expectedManifest.artifacts.nodeDistTree.algorithm);
assert.equal(distArtifact.directory, expectedManifest.artifacts.nodeDistTree.directory);
assert.equal(distArtifact.fileCount, expectedManifest.artifacts.nodeDistTree.fileCount,
  'the dist file count differs from the checked-in benchmark manifest');
assert.equal(distArtifact.sha256, expectedManifest.artifacts.nodeDistTree.sha256,
  'the complete dist tree differs from the checked-in benchmark manifest');

// Execute the runtime closure only after its complete tree identity has passed.
const { checkSafety, compile } = await import('../dist/index.js');
const { DEFAULT_MAX_STEPS } = await import('../dist/resources.js');
const cold = trial(0, 'cold');
const warmUps = Array.from({ length: 4 }, (_, index) => trial(index + 1, 'warm-up'));
const measured = Array.from({ length: 30 }, (_, index) => trial(index + 5, 'measured'));
const timing = summarize(measured.map(entry => entry.elapsedMs));
const allTrials = [cold, ...warmUps, ...measured];
const peakMemoryBytes = Math.max(...allTrials.map(entry => entry.maxRssBytes));
const report = {
  ...benchmarkProvenance,
  schema: 'ltsa-node-performance-v1',
  adr: '0008',
  commit: process.env.GITHUB_SHA ?? null,
  fixture: {
    name: 'DiningPhilosophers.lts',
    path: fixture.fixturePath,
    provenance: MEDIUM_PROVENANCE,
    sourceRevision: MEDIUM_SOURCE_REVISION,
    cacheState: fixture.downloadedDuringSetup ? 'downloaded and hash-verified during setup' : 'reused local cache after hash verification',
    target: 'DINERS',
    states: 7_774,
    transitions: 34_240,
    sha256: fixture.fixtureSha256,
    downloadedDuringSetup: fixture.downloadedDuringSetup,
  },
  protocol: 'one cold trial, four additional warm-ups, then 30 measured compile+Safety trials on the production dist build; forced GC before each trial; timing excludes fixture loading and GC',
  effectiveLimits: {
    compile: { maxSteps: DEFAULT_MAX_STEPS, source: 'production dist/resources.js default; no call override' },
    safety: { maxSteps: DEFAULT_MAX_STEPS, source: 'production dist/resources.js default; no call override' },
  },
  artifacts: {
    dist: distArtifact,
    distIndex: { file: 'dist/index.js', bytes: artifactBytes.byteLength, sha256: artifactSha256 },
    lockfile: { file: 'package-lock.json', bytes: lockfileBytes.byteLength, sha256: createHash('sha256').update(lockfileBytes).digest('hex') },
  },
  timing: { gateP95Ms: ADR_GATES.mediumCompileSafetyNodeP95Ms, ...timing },
  memory: {
    gatePeakBytes: ADR_GATES.mediumCompileSafetyMemoryBytes,
    measure: 'process.resourceUsage().maxRSS high-water mark, including warm-ups; conservative whole-process RSS rather than V8 heap only',
    peakMemoryBytes,
  },
  cold,
  warmUps,
  trials: measured,
};
const destination = resolve('test-results/performance-node-medium-safety/report.json');
await mkdir(dirname(destination), { recursive: true });
await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);

assert.ok(timing.p95 <= ADR_GATES.mediumCompileSafetyNodeP95Ms,
  `Node medium compile+Safety p95 ${timing.p95.toFixed(1)} ms exceeds ${ADR_GATES.mediumCompileSafetyNodeP95Ms} ms: ${JSON.stringify(timing)}`);
assert.ok(peakMemoryBytes <= ADR_GATES.mediumCompileSafetyMemoryBytes,
  `Node medium compile+Safety peak RSS ${peakMemoryBytes} bytes exceeds ${ADR_GATES.mediumCompileSafetyMemoryBytes}: ${destination}`);
console.log(`Node medium compile+Safety: p95 ${timing.p95.toFixed(1)} ms; peak RSS ${(peakMemoryBytes / 1024 / 1024).toFixed(1)} MiB; report ${destination}`);
