import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { availableParallelism, cpus, release as osRelease, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import AxePuppeteer from '@axe-core/puppeteer';

export const ARTIFACTS = resolve('test-results');
export const STORAGE_KEY = 'ltsa.web.sources.v1';
export const DEFAULT_TIMEOUT = 15_000;

/** Numerical gates copied from ADR 0008 §9; test timeouts are deliberately separate. */
export const ADR_GATES = Object.freeze({
  ordinaryCompletionP95Ms: 100,
  ordinaryReferencesP95Ms: 250,
  ordinaryDiagnosticsP95Ms: 300,
  largeCompletionP95Ms: 250,
  largeReferencesP95Ms: 750,
  largeDiagnosticsP95Ms: 1_000,
  mediumCompileSafetyChromeP95Ms: 4_000,
  mediumCompileSafetyNodeP95Ms: 2_000,
  mediumCompileSafetyMemoryBytes: 256 * 1024 * 1024,
  heavySafetyP95Ms: 10_000,
  heavySafetyMemoryBytes: 512 * 1024 * 1024,
  editingInputToPaintP95Ms: 100,
  analysisLongTaskThresholdMs: 100,
  workerReplacementReadyMs: 1_000,
  coldDesktopStartupP95Ms: 2_000,
  throttledStartupP95Ms: 4_000,
  initialPagesGzipBytes: 1024 * 1024,
  standaloneUncompressedBytes: 5 * 1024 * 1024,
  dagreLayoutP95Ms: 500,
  traversalOverlayP95Ms: 50,
  textualFallbackVisibleMs: 1_000,
  lifecycleRetainedHeapBytes: 16 * 1024 * 1024,
  lifecycleRetainedHeapFraction: 0.10,
});

const BROWSER_PROTOCOL_TIMEOUT_MS = 900_000;

const MIME = new Map(Object.entries({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}));

export function nearestRankP95(values) {
  assert.ok(values.length > 0, 'p95 requires at least one sample');
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.ceil(ordered.length * 0.95) - 1];
}

export function summarize(values) {
  const ordered = [...values].sort((left, right) => left - right);
  return {
    samples: values.length,
    median: ordered[Math.floor((ordered.length - 1) / 2)],
    p95: nearestRankP95(values),
    maximum: ordered.at(-1),
    values,
  };
}

export async function writeArtifact(name, value) {
  await mkdir(ARTIFACTS, { recursive: true });
  const destination = resolve(ARTIFACTS, name);
  await mkdir(dirname(destination), { recursive: true });
  const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(destination, text);
  return destination;
}

function probeError(error) {
  if (!(error instanceof Error)) return String(error);
  return `${'code' in error && error.code ? `${error.code}: ` : ''}${error.message}`;
}

function browserError(error) {
  if (!(error instanceof Error)) return String(error);
  const details = {};
  for (const key of new Set(['name', 'message', 'stack', ...Object.getOwnPropertyNames(error)])) {
    try { details[key] = error[key]; } catch { /* Ignore inaccessible error metadata. */ }
  }
  try { return JSON.stringify(details); } catch { return error.stack ?? error.message; }
}

function unavailable(reason, extra = {}) {
  return { availability: 'unavailable', ...extra, reason };
}

async function optionalText(path) {
  try {
    return { value: (await readFile(path, 'utf8')).trim(), error: null };
  } catch (error) {
    return { value: null, error };
  }
}

function fieldErrors(fields) {
  return Object.fromEntries(fields.filter(([, field]) => field.error)
    .map(([name, field]) => [name, probeError(field.error)]));
}

async function probePowerState() {
  const declared = process.env.LTSA_BENCHMARK_POWER_STATE?.trim();
  if (declared) {
    return {
      availability: 'available',
      observation: 'declared',
      source: 'LTSA_BENCHMARK_POWER_STATE',
      value: declared,
    };
  }
  if (process.platform !== 'linux') {
    return unavailable('Automatic power-state observation is unavailable on this OS; no power state is inferred.', {
      observation: 'unobserved', source: null, value: null,
    });
  }
  const root = '/sys/class/power_supply';
  let names;
  try {
    names = await readdir(root);
  } catch (error) {
    return unavailable(`Power-supply telemetry could not be read: ${probeError(error)}`, {
      observation: 'unobserved', source: root, value: null,
    });
  }
  if (!names.length) {
    return unavailable('The OS exposes no power-supply telemetry; AC/battery state is not inferred.', {
      observation: 'unobserved', source: root, value: null,
    });
  }
  const supplies = [];
  for (const name of names.sort()) {
    const base = `${root}/${name}`;
    const fields = {
      type: await optionalText(`${base}/type`),
      online: await optionalText(`${base}/online`),
      status: await optionalText(`${base}/status`),
    };
    supplies.push({
      name,
      type: fields.type.value,
      online: fields.online.value === '1' ? true : fields.online.value === '0' ? false : fields.online.value,
      status: fields.status.value,
      readErrors: fieldErrors(Object.entries(fields)),
    });
  }
  if (!supplies.some(supply => supply.online !== null || supply.status !== null)) {
    return unavailable('Power supplies are enumerated, but neither online nor battery status is readable.', {
      observation: 'unobserved', source: root, value: null, supplies,
    });
  }
  return { availability: 'available', observation: 'observed', source: root, supplies };
}

function parseCpuMax(raw) {
  if (raw === null) return null;
  const match = /^(max|[0-9]+)\s+([0-9]+)$/.exec(raw);
  if (!match) return unavailable(`Unrecognized cgroup cpu.max value: ${JSON.stringify(raw)}`, { raw });
  const periodUs = Number(match[2]);
  if (!Number.isSafeInteger(periodUs) || periodUs <= 0) {
    return unavailable(`Invalid cgroup CPU period in ${JSON.stringify(raw)}`, { raw });
  }
  const unlimited = match[1] === 'max';
  const quotaUs = unlimited ? null : Number(match[1]);
  if (!unlimited && !Number.isSafeInteger(quotaUs)) {
    return unavailable(`Invalid cgroup CPU quota in ${JSON.stringify(raw)}`, { raw });
  }
  return {
    availability: 'available',
    raw,
    unlimited,
    quotaUs,
    periodUs,
    limitCpus: unlimited ? null : quotaUs / periodUs,
  };
}

function parseMemoryLimit(raw) {
  if (raw === null) return null;
  if (raw === 'max') return { availability: 'available', raw, unlimited: true, bytes: null };
  if (!/^[0-9]+$/.test(raw)) return unavailable(`Unrecognized cgroup memory limit: ${JSON.stringify(raw)}`, { raw });
  const bytes = Number(raw);
  if (!Number.isSafeInteger(bytes)) return unavailable(`Cgroup memory limit is not a safe integer: ${JSON.stringify(raw)}`, { raw });
  return { availability: 'available', raw, unlimited: false, bytes };
}

async function probeConstraints() {
  const declaredCpu = process.env.LTSA_BENCHMARK_CPU_CONSTRAINT?.trim();
  const declaredMemory = process.env.LTSA_BENCHMARK_MEMORY_CONSTRAINT?.trim();
  if (process.platform !== 'linux') {
    const reason = 'Automatic cgroup constraint observation is unavailable on this OS; no limit is inferred.';
    return {
      cpu: declaredCpu
        ? { availability: 'available', observation: 'declared', source: 'LTSA_BENCHMARK_CPU_CONSTRAINT', value: declaredCpu }
        : unavailable(reason, { observation: 'unobserved', source: null }),
      memory: declaredMemory
        ? { availability: 'available', observation: 'declared', source: 'LTSA_BENCHMARK_MEMORY_CONSTRAINT', value: declaredMemory }
        : unavailable(reason, { observation: 'unobserved', source: null }),
    };
  }
  const fields = {
    cpuMax: await optionalText('/sys/fs/cgroup/cpu.max'),
    cpuset: await optionalText('/sys/fs/cgroup/cpuset.cpus.effective'),
    memoryMax: await optionalText('/sys/fs/cgroup/memory.max'),
    memoryHigh: await optionalText('/sys/fs/cgroup/memory.high'),
  };
  const errors = fieldErrors(Object.entries(fields));
  const cpuAvailable = fields.cpuMax.value !== null || fields.cpuset.value !== null;
  const memoryAvailable = fields.memoryMax.value !== null || fields.memoryHigh.value !== null;
  return {
    cpu: declaredCpu
      ? { availability: 'available', observation: 'declared', source: 'LTSA_BENCHMARK_CPU_CONSTRAINT', value: declaredCpu }
      : cpuAvailable ? {
        availability: 'available',
        observation: 'observed',
        source: '/sys/fs/cgroup (cgroup v2)',
        quota: parseCpuMax(fields.cpuMax.value),
        effectiveCpuset: fields.cpuset.value,
        readErrors: errors,
      } : unavailable(`No cgroup v2 CPU quota or effective cpuset is readable: ${JSON.stringify(errors)}`, {
        observation: 'unobserved', source: '/sys/fs/cgroup', readErrors: errors,
      }),
    memory: declaredMemory
      ? { availability: 'available', observation: 'declared', source: 'LTSA_BENCHMARK_MEMORY_CONSTRAINT', value: declaredMemory }
      : memoryAvailable ? {
        availability: 'available',
        observation: 'observed',
        source: '/sys/fs/cgroup (cgroup v2)',
        maximum: parseMemoryLimit(fields.memoryMax.value),
        high: parseMemoryLimit(fields.memoryHigh.value),
        readErrors: errors,
      } : unavailable(`No cgroup v2 memory limit is readable: ${JSON.stringify(errors)}`, {
        observation: 'unobserved', source: '/sys/fs/cgroup', readErrors: errors,
      }),
  };
}

async function probeTypeScript() {
  const path = resolve('node_modules/typescript/package.json');
  try {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    if (typeof manifest.version !== 'string' || !manifest.version) throw new Error('missing version');
    return { availability: 'available', version: manifest.version, source: 'node_modules/typescript/package.json' };
  } catch (error) {
    return unavailable(`Installed TypeScript version could not be established: ${probeError(error)}`, {
      version: null, source: path,
    });
  }
}

function probeRuntimePatches() {
  const declared = process.env.LTSA_BENCHMARK_RUNTIME_PATCHES?.trim();
  if (declared) {
    return {
      availability: 'available',
      observation: 'declared',
      source: 'LTSA_BENCHMARK_RUNTIME_PATCHES',
      description: declared,
    };
  }
  return unavailable('No runtime-patch declaration was supplied; patched or unpatched state is not inferred.', {
    observation: 'undeclared', source: null, description: null,
  });
}

async function probeBrowser(browser) {
  if (!browser) {
    const reason = 'Not applicable: this is a Node-only benchmark and launches no browser.';
    return {
      browserVersion: { availability: 'not-applicable', value: null, reason },
      browserFlags: { availability: 'not-applicable', actual: null, processArguments: null, configured: null, reason },
    };
  }
  const spawnargs = browser.process()?.spawnargs;
  const actualArguments = Array.isArray(spawnargs) ? spawnargs.slice(1) : null;
  return {
    browserVersion: { availability: 'available', value: await browser.version() },
    browserFlags: {
      availability: actualArguments ? 'available' : 'unavailable',
      source: actualArguments ? 'Puppeteer Browser.process().spawnargs' : null,
      actual: actualArguments?.filter(argument => argument.startsWith('-')) ?? null,
      processArguments: actualArguments,
      configured: [...BROWSER_ARGS],
      ...(actualArguments ? {} : { reason: 'The Puppeteer browser process arguments are unavailable; configured flags are reported separately, not as observed flags.' }),
    },
    browserHeadlessMode: 'shell',
    browserProtocolTimeoutMs: BROWSER_PROTOCOL_TIMEOUT_MS,
  };
}

/** Load the checked-in reference manifest; release benchmarks fail closed without it. */
export async function loadBenchmarkManifest() {
  const source = 'test/benchmark-manifest.json';
  const bytes = await readFile(resolve(source));
  const manifest = JSON.parse(bytes.toString('utf8'));
  assert.equal(manifest.schema, 'ltsa-benchmark-manifest-v1', `${source} has an unsupported schema`);
  assert.ok(typeof manifest.revision === 'string' && manifest.revision.length > 0, `${source} requires a revision`);
  for (const field of ['referenceEnvironment', 'lockfile', 'artifacts', 'fixtures', 'limits']) {
    assert.ok(manifest[field] && typeof manifest[field] === 'object' && !Array.isArray(manifest[field]), `${source} requires ${field}`);
  }
  assert.deepEqual(manifest.limits.performance, ADR_GATES, `${source} must preserve the accepted numerical performance gates`);
  for (const [name, artifact] of Object.entries(manifest.artifacts)) {
    const hasFile = typeof artifact.file === 'string' && artifact.file.length > 0;
    const hasDirectory = typeof artifact.directory === 'string' && artifact.directory.length > 0;
    assert.ok(hasFile !== hasDirectory, `${source} artifact ${name} requires exactly one file or directory`);
    if (hasDirectory) {
      assert.equal(artifact.algorithm, 'ltsa-directory-sha256-v1', `${source} artifact ${name} has an unsupported directory algorithm`);
      assert.ok(Number.isSafeInteger(artifact.fileCount) && artifact.fileCount > 0, `${source} artifact ${name} requires its file count`);
    }
    assert.match(artifact.sha256 ?? '', /^[0-9a-f]{64}$/, `${source} artifact ${name} requires a SHA-256`);
  }
  for (const [name, fixture] of Object.entries(manifest.fixtures)) {
    assert.ok(typeof fixture.cacheState === 'string' && fixture.cacheState.length > 0, `${source} fixture ${name} requires its cache state`);
    const hasReport = Object.hasOwn(fixture, 'report');
    const hasReports = Object.hasOwn(fixture, 'reports');
    assert.ok(hasReport !== hasReports, `${source} fixture ${name} requires exactly one report path or reports array`);
    if (hasReport) assert.ok(typeof fixture.report === 'string' && fixture.report.length > 0, `${source} fixture ${name} has an invalid report path`);
    if (hasReports) {
      assert.ok(Array.isArray(fixture.reports) && fixture.reports.length > 0
        && fixture.reports.every(report => typeof report === 'string' && report.length > 0),
      `${source} fixture ${name} has an invalid reports array`);
    }
  }
  return {
    availability: 'available',
    revision: manifest.revision,
    source,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    manifest,
  };
}

/** Environment and source identity shared by browser and Node benchmark reports. */
export async function benchmarkReportProvenance(browser = null) {
  const [powerState, constraints, typescript, browserMetadata, lockfileBytes, fixtureManifest] = await Promise.all([
    probePowerState(),
    probeConstraints(),
    probeTypeScript(),
    probeBrowser(browser),
    readFile(resolve('package-lock.json')),
    loadBenchmarkManifest(),
  ]);
  const processors = cpus();
  const logicalCpus = processors.length;
  const totalMemoryBytes = totalmem();
  const lockfileSha256 = createHash('sha256').update(lockfileBytes).digest('hex');
  assert.equal(lockfileSha256, fixtureManifest.manifest.lockfile.sha256,
    'package-lock.json differs from the checked-in benchmark manifest');
  assert.equal(fixtureManifest.manifest.lockfile.file, 'package-lock.json');
  return {
    commit: process.env.GITHUB_SHA ?? null,
    lockfile: {
      file: 'package-lock.json',
      bytes: lockfileBytes.byteLength,
      sha256: lockfileSha256,
    },
    environment: {
      schema: 'ltsa-benchmark-environment-v1',
      capturedAt: new Date().toISOString(),
      node: process.version,
      nodeVersions: { ...process.versions },
      nodeExecArgv: [...process.execArgv],
      typescript,
      platform: process.platform,
      architecture: process.arch,
      osRelease: osRelease(),
      logicalCpus,
      totalMemoryBytes,
      hardware: {
        logicalCpus,
        availableParallelism: availableParallelism(),
        models: [...new Set(processors.map(processor => processor.model))],
        totalMemoryBytes,
      },
      powerState,
      constraints,
      runtimePatches: probeRuntimePatches(),
      ...browserMetadata,
    },
    fixtureManifest,
    invocation: {
      argv: [...process.argv],
      execArgv: [...process.execArgv],
      npmLifecycleEvent: process.env.npm_lifecycle_event ?? null,
    },
  };
}

async function filesBelow(directory, prefix = '') {
  const entries = await readdir(resolve(directory, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await filesBelow(directory, name));
    else if (entry.isFile()) files.push(name);
  }
  return files.sort();
}

/** Hash every file in a directory, with an order-independent-of-filesystem, path-bound tree digest. */
export async function inspectDirectoryArtifact(directory) {
  const algorithm = 'ltsa-directory-sha256-v1';
  const files = [];
  for (const name of await filesBelow(directory)) {
    const bytes = await readFile(resolve(directory, name));
    files.push({
      file: `${directory}/${name}`,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  const tree = createHash('sha256');
  for (const identity of files) {
    tree.update(identity.file, 'utf8');
    tree.update('\0');
    tree.update(String(identity.bytes), 'utf8');
    tree.update('\0');
    tree.update(identity.sha256, 'hex');
    tree.update('\0');
  }
  return {
    algorithm,
    directory,
    fileCount: files.length,
    bytes: files.reduce((total, identity) => total + identity.bytes, 0),
    sha256: tree.digest('hex'),
    files,
  };
}

export async function inspectBuildArtifacts(pagesDirectory, standaloneFile) {
  const files = await filesBelow(pagesDirectory);
  assert.ok(files.includes('index.html'), 'dist-pages/index.html is missing');
  assert.ok(files.includes('.nojekyll'), 'the Pages artifact must retain .nojekyll');
  const identities = [];
  for (const name of files) {
    const bytes = await readFile(resolve(pagesDirectory, name));
    identities.push({
      file: `dist-pages/${name}`,
      bytes: bytes.byteLength,
      gzipBytes: gzipSync(bytes).byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  const standalone = await readFile(standaloneFile);
  const standaloneHtml = standalone.toString('utf8');
  const pagesHtml = await readFile(resolve(pagesDirectory, 'index.html'), 'utf8');
  const lockfile = await readFile(resolve('package-lock.json'));
  return {
    algorithm: 'sha256',
    pages: identities,
    standalone: {
      file: 'dist-standalone/index.html',
      bytes: standalone.byteLength,
      sha256: createHash('sha256').update(standalone).digest('hex'),
    },
    lockfile: {
      file: 'package-lock.json',
      bytes: lockfile.byteLength,
      sha256: createHash('sha256').update(lockfile).digest('hex'),
    },
    pagesHtml,
    standaloneHtml,
  };
}

/** A strict static server: no SPA fallback and no asset serving outside /ltsa.ts/. */
export async function startPagesServer(pagesDirectory) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push({ method: request.method, path: url.pathname });
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' });
        response.end('Method not allowed');
        return;
      }
      if (url.pathname === '/ltsa.ts') {
        response.writeHead(308, { Location: '/ltsa.ts/' });
        response.end();
        return;
      }
      if (!url.pathname.startsWith('/ltsa.ts/')) {
        response.writeHead(404);
        response.end('Outside the Pages base path');
        return;
      }
      const encodedRelative = url.pathname.slice('/ltsa.ts/'.length);
      const name = encodedRelative === '' ? 'index.html' : decodeURIComponent(encodedRelative);
      const root = resolve(pagesDirectory);
      const file = resolve(root, name);
      if (file !== root && !file.startsWith(`${root}${sep}`)) {
        response.writeHead(403);
        response.end('Invalid path');
        return;
      }
      const info = await stat(file);
      if (!info.isFile()) throw new Error('Not a file');
      const bytes = await readFile(file);
      response.writeHead(200, {
        'Content-Type': MIME.get(extname(file)) ?? 'application/octet-stream',
        'Content-Length': bytes.byteLength,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found (no rewrite)');
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    baseUrl: `${origin}/ltsa.ts/`,
    requests,
    close: () => new Promise((resolveClose, reject) => {
      server.close(error => error ? reject(error) : resolveClose());
    }),
  };
}

function monitorWorkers() {
  const NativeWorker = window.Worker;
  const records = [];
  const instances = [];
  window.__acceptanceWorkers = records;
  window.__acceptanceWorkerInstances = instances;
  window.__acceptanceAnalysisDelayMs = 0;
  window.__acceptanceCaptureFullResponses = false;
  window.__acceptanceLanguageRequest = 0;

  const decoded = value => {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return undefined; }
  };
  const documentIdentity = value => value && typeof value === 'object' && value.textDocument
    ? { uri: value.textDocument.uri, version: value.textDocument.version } : {};

  class AcceptanceWorker extends NativeWorker {
    constructor(...args) {
      super(...args);
      this.__acceptanceRecord = {
        id: records.length + 1,
        url: String(args[0]),
        active: true,
        kind: 'unknown',
        operations: [],
        operationLog: [],
        messages: [],
        publications: [],
        responses: [],
        fullResponses: [],
        errors: [],
        createdAt: performance.now(),
        terminatedAt: null,
      };
      records.push(this.__acceptanceRecord);
      instances.push(this);
      this.addEventListener('message', event => {
        const record = this.__acceptanceRecord;
        const message = decoded(event.data);
        if (!message || typeof message !== 'object') return;
        const at = performance.now();
        if (message.method === 'textDocument/publishDiagnostics' && message.params) {
          record.kind = 'language';
          record.publications.push({
            at,
            uri: message.params.uri,
            version: message.params.version,
            diagnostics: (message.params.diagnostics ?? []).map(item => ({
              code: item.code,
              message: item.message,
              severity: item.severity,
              range: item.range,
            })),
          });
        }
        if (message.id !== undefined && !message.method) {
          const sent = record.messages.find(candidate => candidate.id === message.id && candidate.direction === 'out');
          if (sent) {
            sent.responseAt = at;
            sent.failed = Boolean(message.error);
            sent.responseError = message.error
              ? { code: message.error.code, message: message.error.message, data: message.error.data }
              : null;
            sent.hasResult = message.result !== undefined && message.result !== null;
            sent.resultCount = Array.isArray(message.result)
              ? message.result.length
              : Array.isArray(message.result?.items)
                ? message.result.items.length
                : message.result === undefined || message.result === null ? 0 : 1;
            const previewResult = Array.isArray(message.result)
              ? message.result.slice(0, 3)
              : Array.isArray(message.result?.items)
                ? { ...message.result, items: message.result.items.slice(0, 3) }
                : message.result;
            sent.resultPreview = previewResult === undefined || previewResult === null
              ? null : JSON.stringify(previewResult).slice(0, 600);
            if (window.__acceptanceCaptureFullResponses) record.fullResponses.push(message);
          }
        }
        if (typeof message.requestId === 'string' && !message.method) {
          const sent = record.operationLog.find(candidate => candidate.requestId === message.requestId);
          if (sent) {
            sent.responseAt = at;
            sent.failed = message.ok === false;
          }
          if (window.__acceptanceCaptureFullResponses) record.fullResponses.push(message);
          record.responses.push({
            at,
            requestId: message.requestId,
            synthetic: Boolean(message.__acceptanceSynthetic),
            generation: message.generation,
            document: message.document ? { ...message.document } : undefined,
            target: message.target,
            operation: message.operation ?? sent?.operation ?? null,
            ok: message.ok,
            diagnostics: Array.isArray(message.diagnostics)
              ? message.diagnostics.map(item => ({ code: item?.code, message: item?.message }))
              : undefined,
            malformed: message.jsonrpc === '2.0' && Boolean(message.error),
          });
        }
      });
      this.addEventListener('error', event => {
        this.__acceptanceRecord.errors.push(event.message || 'Worker error');
      });
      this.addEventListener('messageerror', () => {
        this.__acceptanceRecord.errors.push('Worker message could not be deserialized');
      });
    }

    postMessage(message, ...args) {
      const record = this.__acceptanceRecord;
      const operation = message && typeof message === 'object' && typeof message.operation === 'string'
        ? message.operation : null;
      const at = performance.now();
      if (operation) {
        record.kind = 'analysis';
        record.operations.push(operation);
        record.operationLog.push({
          operation,
          at,
          requestId: message.requestId,
          generation: message.generation,
          document: { ...message.document },
          target: message.target,
        });
      } else if (message && typeof message === 'object' && typeof message.method === 'string') {
        record.kind = 'language';
        const changes = message.params?.contentChanges;
        record.messages.push({
          direction: 'out',
          at,
          id: message.id,
          method: message.method,
          ...documentIdentity(message.params),
          uri: message.params?.uri ?? message.params?.textDocument?.uri,
          version: message.params?.textDocument?.version,
          position: message.params?.position ? { ...message.params.position } : undefined,
          query: message.params?.query,
          changeCount: Array.isArray(changes) ? changes.length : undefined,
          contentChanges: Array.isArray(changes) ? changes.map(change => ({
            range: change?.range ? {
              start: { ...change.range.start },
              end: { ...change.range.end },
            } : undefined,
            text: typeof change?.text === 'string' ? change.text : '',
          })) : undefined,
          incremental: Array.isArray(changes)
            ? changes.every(change => change && typeof change === 'object' && change.range && typeof change.text === 'string')
            : undefined,
          changeTextCodeUnits: Array.isArray(changes)
            ? changes.reduce((total, change) => total + (typeof change.text === 'string' ? change.text.length : 0), 0)
            : undefined,
          responseAt: null,
        });
      }
      const delay = operation && Number(window.__acceptanceAnalysisDelayMs) > 0
        ? Number(window.__acceptanceAnalysisDelayMs) : 0;
      if (delay) {
        setTimeout(() => {
          if (record.active) super.postMessage(message, ...args);
        }, delay);
      } else {
        super.postMessage(message, ...args);
      }
    }

    terminate() {
      if (this.__acceptanceRecord.active) {
        this.__acceptanceRecord.active = false;
        this.__acceptanceRecord.terminatedAt = performance.now();
      }
      super.terminate();
    }
  }
  window.Worker = AcceptanceWorker;
}

/** Observe real Cytoscape/Dagre runs without changing renderer behavior or substituting a fake graph. */
function monitorGraphLayouts() {
  const records = [];
  window.__acceptanceLayouts = records;
  Object.defineProperty(HTMLElement.prototype, '_cyreg', {
    configurable: true,
    get() { return this.__acceptanceCyRegistration; },
    set(registration) {
      this.__acceptanceCyRegistration = registration;
      if (!registration) return;
      const container = this;
      const wrap = cy => {
        if (!cy || cy.__acceptanceLayoutWrapped) return;
        cy.__acceptanceLayoutWrapped = true;
        const layout = cy.layout.bind(cy);
        cy.layout = options => {
          const instance = layout(options);
          const run = instance.run.bind(instance);
          instance.run = (...args) => {
            const startedAt = performance.now();
            try {
              return run(...args);
            } finally {
              records.push({
                at: startedAt,
                durationMs: performance.now() - startedAt,
                name: options?.name,
                nodes: cy.nodes().length,
                edges: cy.edges().length,
                container: container.className,
              });
            }
          };
          return instance;
        };
      };
      let cy;
      Object.defineProperty(registration, 'cy', {
        configurable: true,
        get() { return cy; },
        set(value) { cy = value; wrap(value); },
      });
    },
  });
}

/** Retain the actual rejection value when a library rejects with a plain object rather than Error. */
function monitorUnhandledRejections() {
  const describe = value => {
    if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
    if (typeof value !== 'object' || value === null) return { value: String(value) };
    const details = {};
    for (const key of Object.getOwnPropertyNames(value)) {
      try {
        const property = value[key];
        if (typeof property === 'object' && property !== null) {
          try { details[key] = JSON.parse(JSON.stringify(property)); }
          catch { details[key] = String(property); }
        } else {
          details[key] = property;
        }
      } catch (error) {
        details[key] = `Unreadable: ${String(error)}`;
      }
    }
    return details;
  };
  window.__acceptanceUnhandledRejections = [];
  window.addEventListener('unhandledrejection', event => {
    window.__acceptanceUnhandledRejections.push({ at: performance.now(), reason: describe(event.reason) });
  });
}

export const BROWSER_ARGS = Object.freeze([
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-background-networking',
  '--disable-component-update',
  '--no-first-run',
]);

export async function launchBrowser(puppeteer, options = {}) {
  if (options.fullChrome) {
    assert.ok(options.executablePath, 'full Chrome requires an explicit executable path');
  }
  return puppeteer.launch({
    // Existing deterministic suites retain the pinned shell. The current-stable
    // gate opts into the full installed Chrome binary and new headless mode.
    headless: options.fullChrome ? true : 'shell',
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    // Harness ceiling only: the required 35 large-diagnostic iterations must be
    // allowed to finish even while the known multi-second editing defect is present.
    protocolTimeout: BROWSER_PROTOCOL_TIMEOUT_MS,
    args: [...BROWSER_ARGS],
  });
}

function errorWithArtifacts(error, directory) {
  if (error instanceof Error) {
    error.message += `\nAcceptance artifacts: ${directory}`;
    return error;
  }
  return new Error(`${String(error)}\nAcceptance artifacts: ${directory}`);
}

/**
 * Run one isolated browser journey, retaining diagnostics and a screenshot on both
 * success and failure. External requests are blocked *and* treated as failures.
 */
export async function withPage(t, browser, name, options, callback) {
  const directory = resolve(ARTIFACTS, name);
  await mkdir(directory, { recursive: true });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const diagnostics = {
    name,
    url: options.url,
    offline: Boolean(options.offline),
    requests: [],
    externalRequests: [],
    failedRequests: [],
    badResponses: [],
    consoleErrors: [],
    pageErrors: [],
    accessibilityViolations: [],
    workerTargets: [],
  };
  let callbackError;
  let environmentError;

  await page.setViewport(options.viewport ?? { width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  if (options.offline) await page.setOfflineMode(true);
  if (options.reducedMotion) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  if (options.colorScheme) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: options.colorScheme }]);
  await page.evaluateOnNewDocument(monitorWorkers);
  await page.evaluateOnNewDocument(monitorGraphLayouts);
  await page.evaluateOnNewDocument(monitorUnhandledRejections);
  if (options.initScript) await page.evaluateOnNewDocument(options.initScript, ...(options.initArgs ?? []));
  const downloadPath = resolve(directory, 'downloads');
  await mkdir(downloadPath, { recursive: true });
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath });
  if (options.cpuRate && options.cpuRate !== 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpuRate });
  }

  const allowedOrigin = options.allowedOrigin === undefined ? new URL(options.url).origin : options.allowedOrigin;
  const allowedBasePath = options.allowedBasePath;
  const standalonePath = options.offline ? new URL(options.url).pathname : null;
  page.on('request', request => {
    const url = request.url();
    const record = { url, method: request.method(), resourceType: request.resourceType() };
    diagnostics.requests.push(record);
    if (!/^https?:/i.test(url)) {
      if (options.offline && url.startsWith('file:')) {
        const path = new URL(url).pathname;
        if (path !== standalonePath) {
          diagnostics.externalRequests.push({ ...record, reason: 'unexpected offline file dependency' });
          void request.abort('blockedbyclient').catch(() => {});
          return;
        }
      }
      void request.continue().catch(() => {});
      return;
    }
    const parsed = new URL(url);
    const allowed = !options.offline
      && parsed.origin === allowedOrigin
      && (!allowedBasePath || parsed.pathname.startsWith(allowedBasePath));
    if (!allowed) {
      diagnostics.externalRequests.push({ ...record, reason: options.offline ? 'offline network attempt' : 'request outside the deployed artifact' });
      void request.abort('blockedbyclient').catch(() => {});
    } else {
      void request.continue().catch(() => {});
    }
  });
  page.on('requestfailed', request => {
    const url = request.url();
    if (diagnostics.externalRequests.some(entry => entry.url === url)) return;
    diagnostics.failedRequests.push({ url, error: request.failure()?.errorText ?? 'unknown failure' });
  });
  page.on('response', response => {
    if (response.status() >= 400) diagnostics.badResponses.push({ url: response.url(), status: response.status() });
  });
  page.on('pageerror', error => diagnostics.pageErrors.push(browserError(error)));
  page.on('error', error => diagnostics.pageErrors.push(browserError(error)));
  page.on('console', message => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
  });
  page.on('workercreated', worker => diagnostics.workerTargets.push({ event: 'created', url: worker.url() }));
  page.on('workerdestroyed', worker => diagnostics.workerTargets.push({ event: 'destroyed', url: worker.url() }));

  const session = {
    context,
    page,
    cdp,
    directory,
    downloadPath,
    diagnostics,
    async workerRecords() {
      return page.evaluate(() => window.__acceptanceWorkers?.map(record => ({ ...record, operations: [...record.operations], errors: [...record.errors] })) ?? []);
    },
    async layoutRecords() {
      return page.evaluate(() => [...(window.__acceptanceLayouts ?? [])]);
    },
    async setAnalysisDelay(milliseconds) {
      await page.evaluate(value => { window.__acceptanceAnalysisDelayMs = value; }, milliseconds);
    },
    async captureWorkerResponses(enabled = true) {
      await page.evaluate(value => { window.__acceptanceCaptureFullResponses = value; }, enabled);
    },
    async emitWorkerMessage(workerId, data) {
      await page.evaluate(({ id, message }) => {
        const worker = window.__acceptanceWorkerInstances?.find(instance => instance.__acceptanceRecord.id === id);
        if (!worker) throw new Error(`Worker ${id} is not available for a synthetic protocol message`);
        worker.dispatchEvent(new MessageEvent('message', {
          data: { ...message, __acceptanceSynthetic: true },
        }));
      }, { id: workerId, message: data });
    },
    async postWorkerMessage(workerId, data) {
      await page.evaluate(({ id, message }) => {
        const worker = window.__acceptanceWorkerInstances?.find(instance => instance.__acceptanceRecord.id === id);
        if (!worker) throw new Error(`Worker ${id} is not available for a direct protocol request`);
        worker.postMessage(message);
      }, { id: workerId, message: data });
    },
    httpRequestCount() {
      return diagnostics.requests.filter(request => /^https?:/.test(request.url)).length;
    },
  };

  try {
    await page.goto(options.url, { waitUntil: 'load', timeout: options.navigationTimeout ?? DEFAULT_TIMEOUT });
    if (options.waitForWorkbench !== false && /#\/workbench/.test(options.url)) await waitForWorkbench(page);
    else await page.waitForSelector('#main-content', { timeout: DEFAULT_TIMEOUT });
    await callback(page, session);
  } catch (error) {
    callbackError = error;
  }

  try {
    diagnostics.workers = await session.workerRecords();
    diagnostics.layouts = await session.layoutRecords();
    diagnostics.unhandledRejections = await page.evaluate(() => window.__acceptanceUnhandledRejections ?? []);
    diagnostics.serviceWorkers = await page.evaluate(async () => {
      if (!navigator.serviceWorker) return [];
      try {
        return (await navigator.serviceWorker.getRegistrations()).map(registration => registration.scope);
      } catch {
        return [];
      }
    });
    const body = await page.$eval('body', element => element.innerText).catch(() => '');
    diagnostics.bodyText = body.replace(/\s+/g, ' ').slice(0, 12_000);
    await writeArtifact(`${name}/dom.html`, await page.content());
    await page.screenshot({ path: resolve(directory, 'screenshot.png'), fullPage: false });
  } catch (error) {
    environmentError ??= error;
  } finally {
    await context.close().catch(error => { environmentError ??= error; });
  }

  const failures = [];
  for (const key of ['externalRequests', 'failedRequests', 'badResponses', 'consoleErrors', 'pageErrors', 'accessibilityViolations']) {
    if (diagnostics[key].length) failures.push(`${key}: ${JSON.stringify(diagnostics[key])}`);
  }
  const workerErrors = (diagnostics.workers ?? []).flatMap(worker => worker.errors);
  if (workerErrors.length) failures.push(`workerErrors: ${JSON.stringify(workerErrors)}`);
  if (diagnostics.serviceWorkers?.length) failures.push(`unexpected service Workers: ${JSON.stringify(diagnostics.serviceWorkers)}`);
  if (environmentError) failures.push(`diagnostic capture failed: ${environmentError.message}`);
  await writeArtifact(`${name}/diagnostics.json`, diagnostics);
  if (failures.length) environmentError = new Error(failures.join('\n'));

  if (callbackError && environmentError) {
    throw new AggregateError([
      errorWithArtifacts(callbackError, directory),
      errorWithArtifacts(environmentError, directory),
    ], `Acceptance journey '${name}' failed`);
  }
  if (callbackError) throw errorWithArtifacts(callbackError, directory);
  if (environmentError) throw errorWithArtifacts(environmentError, directory);
  t.diagnostic(`Evidence retained in ${directory}`);
}

export async function waitForWorkbench(page) {
  await page.waitForSelector('.production-workbench .cm-content', { timeout: DEFAULT_TIMEOUT });
  await page.waitForFunction(() => {
    const language = document.querySelector('.editor-status')?.getAttribute('data-state');
    const analysis = document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state');
    return language === 'ready' && analysis === 'ready';
  }, { timeout: DEFAULT_TIMEOUT });
}

export async function clickControl(page, pattern, selector = 'button, a, summary') {
  const handle = await page.evaluateHandle((source, flags, query) => {
    const expression = new RegExp(source, flags);
    const controls = [...document.querySelectorAll(query)].filter(control => control.getClientRects().length > 0 && !control.disabled);
    return controls.find(control => expression.test(control.textContent.replace(/\s+/g, ' ').trim())) ?? null;
  }, pattern.source, pattern.flags, selector);
  const element = handle.asElement();
  if (!element) {
    const labels = await page.$$eval(selector, controls => controls.map(control => control.textContent.replace(/\s+/g, ' ').trim()));
    await handle.dispose();
    assert.fail(`No visible enabled control matched ${pattern}. Available controls: ${JSON.stringify(labels)}`);
  }
  await element.click();
  await handle.dispose();
}

export async function selectInspector(page, name) {
  if (name === 'animation') {
    await selectInspector(page, 'graph');
    await clickControl(page, /^Component animation$/, '.visualization-tabs button');
    await page.waitForFunction(() => [...document.querySelectorAll('.visualization-tabs button')]
      .find(button => button.textContent.trim() === 'Component animation')?.getAttribute('aria-pressed') === 'true');
    return;
  }
  const labels = { graph: 'Graph & trace', checks: 'Checks', exports: 'Exports' };
  await clickControl(page, new RegExp(`^${labels[name]}$`), 'button[role="tab"]');
  await page.waitForFunction(label => document.querySelector('button[role="tab"][aria-selected="true"]')?.textContent.trim() === label, {}, labels[name]);
  if (name === 'graph' && await page.$('.visualization-tabs')) {
    await clickControl(page, /^Composed graph$/, '.visualization-tabs button');
    await page.waitForFunction(() => [...document.querySelectorAll('.visualization-tabs button')]
      .find(button => button.textContent.trim() === 'Composed graph')?.getAttribute('aria-pressed') === 'true');
  }
}

export async function setSource(page, source) {
  await page.waitForSelector('.cm-content');
  await page.focus('.cm-content');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.keyboard.sendCharacter(source);
  await page.keyboard.press('Escape'); // Dismiss completion tooltips so they cannot obscure adjacent controls.
  await page.waitForFunction(expected => {
    const content = document.querySelector('.cm-content');
    // CodeMirror virtualizes large documents, so rendered .cm-line nodes are
    // not an authoritative full-source representation. Its pinned DOM tile
    // points back to the real EditorView without requiring application hooks.
    const actual = content?.cmTile?.root?.view?.state.doc.toString()
      ?? [...content.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n');
    return actual === expected;
  }, { timeout: DEFAULT_TIMEOUT }, source);
}

export async function sourceText(page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content');
    if (!content) throw new Error('CodeMirror content is unavailable');
    return content.cmTile?.root?.view?.state.doc.toString()
      ?? [...content.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n');
  });
}

export async function storedActiveDocument(page) {
  return page.evaluate(key => {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const envelope = JSON.parse(raw);
    return [...envelope.drafts, ...envelope.models].find(document => document.id === envelope.activeId) ?? null;
  }, STORAGE_KEY);
}

export async function saveNow(page) {
  await clickControl(page, /^Save now$/);
  await page.waitForFunction(() => /Saved locally|Local save unavailable/.test(document.querySelector('[data-testid="save-status"]')?.textContent ?? ''));
}

export async function compileModel(page, options = {}) {
  if (options.source !== undefined) await setSource(page, options.source);
  const dismiss = await page.$('button[aria-label="Dismiss notification"]');
  if (dismiss) await dismiss.click();
  await clickControl(page, options.componentsOnly ? /^Components only$/ : /^Compile$/);
  const started = performance.now();
  if (options.expect === 'error') {
    await page.waitForFunction(() => {
      const status = document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state');
      return status === 'ready' && !!document.querySelector('.toast');
    }, { timeout: options.timeout ?? DEFAULT_TIMEOUT });
    const message = await page.$eval('.toast', toast => toast.innerText.replace(/\s+/g, ' ').trim());
    assert.match(message, /expected|unexpected|process|action|token|invalid|unsupported/i, `compilation should expose a useful source diagnostic, received: ${message}`);
    assert.equal(await page.$('.graph-renderer'), null, 'invalid source must not retain a partial or previous graph');
    return { message, elapsedMs: performance.now() - started };
  }

  await page.waitForFunction(expect => {
    const notice = document.querySelector('.analysis-notice')?.textContent ?? '';
    if (expect === 'inconclusive') return /Composition is inconclusive/.test(notice);
    return /^Compiled .+: \d+ states and \d+ transitions\./.test(notice);
  }, { timeout: options.timeout ?? DEFAULT_TIMEOUT }, options.expect ?? 'graph');

  if (options.expect === 'inconclusive') {
    assert.equal(await page.$('.graph-renderer'), null, 'an inconclusive product must not expose a partial graph');
    return { elapsedMs: performance.now() - started };
  }

  if (!await page.$('.graph-view-tabs')) await selectInspector(page, 'graph');
  await page.waitForSelector('#inspector-panel > .trace-controls', { timeout: DEFAULT_TIMEOUT });
  await page.waitForFunction(() => document.querySelector('.runtime-badge[data-state]')?.getAttribute('data-state') === 'ready');
  const graph = await page.$eval('.graph-renderer', element => ({
    id: element.getAttribute('data-graph-id'),
    mode: element.getAttribute('data-render-mode'),
    layoutRevision: element.getAttribute('data-layout-revision'),
    meta: element.querySelector('.graph-meta')?.textContent.trim(),
  }));
  const counts = /^(\d+) states · (\d+) transitions$/.exec(graph.meta ?? '');
  assert.ok(counts, `invalid graph metadata: ${JSON.stringify(graph)}`);
  graph.states = Number(counts[1]);
  graph.transitions = Number(counts[2]);
  if (options.states !== undefined) assert.equal(graph.states, options.states, 'compiled state count');
  if (options.transitions !== undefined) assert.equal(graph.transitions, options.transitions, 'compiled transition count');
  if (options.target) assert.match(await page.$eval('.analysis-notice', element => element.textContent), new RegExp(`^Compiled ${options.target}:`));
  return { ...graph, elapsedMs: performance.now() - started };
}

export async function runCheck(page, kind = 'safety', options = {}) {
  await selectInspector(page, 'checks');
  const values = { safety: 'safety', progress: 'progress', assertion: 'assertion', internal: 'internal', avoidance: 'avoidance' };
  await page.select('.check-controls select', values[kind]);
  await clickControl(page, /^Run check$/);
  await page.waitForSelector('.check-result[data-kind]', { timeout: options.timeout ?? DEFAULT_TIMEOUT });
  return page.$eval('.check-result[data-kind]', result => ({
    kind: result.getAttribute('data-kind'),
    text: result.innerText.replace(/\s+/g, ' ').trim(),
  }));
}

export async function waitForTrace(page, step, history, scope = '.trace-controls') {
  await page.waitForFunction((containerSelector, expectedStep, expectedHistory) => {
    const text = document.querySelector(`${containerSelector} .trace-summary`)?.innerText.replace(/\s+/g, ' ') ?? '';
    return new RegExp(`Step ${expectedStep} / ${expectedHistory}(?: |$)`).test(text);
  }, { timeout: DEFAULT_TIMEOUT }, scope, step, history);
}

export async function clickAction(page, action, scope = '.trace-controls') {
  const before = await page.$eval(`${scope} .trace-summary`, summary => summary.innerText.replace(/\s+/g, ' '));
  const handle = await page.evaluateHandle((containerSelector, expected) => {
    return [...document.querySelectorAll(`${containerSelector} .action-list button`)]
      .find(button => button.querySelector('code')?.textContent === expected && !button.disabled) ?? null;
  }, scope, action);
  const element = handle.asElement();
  if (!element) {
    const actions = await page.$$eval(`${scope} .action-list button code`, elements => elements.map(element => element.textContent));
    await handle.dispose();
    assert.fail(`Action '${action}' is not eligible. Eligible actions: ${JSON.stringify(actions)}`);
  }
  await element.click();
  await handle.dispose();
  await page.waitForFunction((containerSelector, previous) => {
    const summary = document.querySelector(`${containerSelector} .trace-summary`);
    return summary && summary.innerText.replace(/\s+/g, ' ') !== previous;
  }, { timeout: DEFAULT_TIMEOUT }, scope, before);
}

export async function downloadControl(session, pattern, filename) {
  const destination = resolve(session.downloadPath, filename);
  await rm(destination, { force: true });
  await rm(`${destination}.crdownload`, { force: true });
  await clickControl(session.page, pattern);
  const deadline = performance.now() + DEFAULT_TIMEOUT;
  let lastError;
  while (performance.now() < deadline) {
    try {
      const bytes = await readFile(destination);
      if (bytes.byteLength > 0) return bytes;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 25));
  }
  assert.fail(`Download '${filename}' did not complete in ${DEFAULT_TIMEOUT} ms: ${lastError?.message ?? 'missing file'}`);
}

export async function importSource(session, filename, bytes) {
  const imported = resolve(session.directory, filename);
  await mkdir(dirname(imported), { recursive: true });
  await writeFile(imported, bytes);
  const input = await session.page.$('input[type="file"][accept=".fsp,.lts"]:not([multiple])');
  assert.ok(input, 'source import input is missing');
  await input.uploadFile(imported);
}

export async function assertNoRequestsDuring(session, operation) {
  const before = session.httpRequestCount();
  const result = await operation();
  assert.equal(session.httpRequestCount(), before, 'analysis, rendering, persistence, and exports must not issue HTTP requests');
  return result;
}

export async function requestAnalysis(session, workerId, request, options = {}) {
  return session.page.evaluate(({ id, message, timeoutMs }) => new Promise((resolve, reject) => {
    const worker = window.__acceptanceWorkerInstances?.find(instance => instance.__acceptanceRecord.id === id);
    if (!worker) {
      reject(new Error(`Analysis Worker ${id} is not available`));
      return;
    }
    const timer = setTimeout(() => {
      worker.removeEventListener('message', listener);
      reject(new Error(`Analysis request '${message.requestId}' (${message.operation}) exceeded ${timeoutMs} ms`));
    }, timeoutMs);
    const graphSummary = graph => graph && ({
      id: graph.id,
      states: graph.states.length,
      transitions: graph.transitions.length,
      provenance: graph.provenance,
    });
    const listener = event => {
      const response = event.data;
      if (!response || response.requestId !== message.requestId) return;
      clearTimeout(timer);
      worker.removeEventListener('message', listener);
      if (!response.ok || message.operation !== 'compile' && message.operation !== 'check.safety') {
        resolve(response);
        return;
      }
      if (message.operation === 'compile') {
        resolve({
          ...response,
          result: {
            model: { modelId: response.result.model.modelId, target: response.result.model.target },
            composition: response.result.composition,
            original: graphSummary(response.result.original),
            components: response.result.model.components.map(graphSummary),
          },
        });
        return;
      }
      const result = response.result;
      resolve({
        ...response,
        result: {
          kind: result.kind,
          graph: result.graph,
          statistics: result.statistics,
          failure: result.failure,
          diagnostics: result.diagnostics,
          witness: result.witness && {
            failure: result.witness.failure,
            state: result.witness.state,
            prefix: result.witness.prefix.map(edge => edge.action),
            cycle: result.witness.cycle.map(edge => edge.action),
          },
        },
      });
    };
    worker.addEventListener('message', listener);
    worker.postMessage(message);
  }), { id: workerId, message: request, timeoutMs: options.timeout ?? DEFAULT_TIMEOUT });
}

export async function assertRealWorkers(session, options = {}) {
  const { page } = session;
  await page.waitForFunction(requireAnalysisActivity => {
    const records = window.__acceptanceWorkers ?? [];
    const active = records.filter(record => record.active);
    return active.length === 2
      && active.some(record => record.kind === 'language')
      && active.some(record => record.kind === 'analysis' || !requireAnalysisActivity && record.kind === 'unknown');
  }, { timeout: DEFAULT_TIMEOUT }, Boolean(options.requireAnalysisActivity));
  const records = await session.workerRecords();
  const active = records.filter(record => record.active);
  assert.equal(active.length, 2, `expected exactly one live language Worker and one live analysis Worker: ${JSON.stringify(records)}`);
  assert.equal(active.filter(record => record.kind === 'language').length, 1, 'exactly one language Worker must be live');
  const analysis = active.find(record => record.kind !== 'language');
  assert.ok(analysis, 'the analysis Worker must be live');
  if (options.requireAnalysisActivity) {
    assert.equal(analysis.kind, 'analysis', 'the analysis Worker must have handled a real analysis request');
    assert.ok(analysis.operations.length > 0, 'the analysis Worker request log must not be empty');
  }
  assert.ok(active.every(record => record.url.startsWith('blob:')), `production Workers must be classic Blob-backed Workers: ${JSON.stringify(active)}`);
  assert.ok(page.workers().length >= 2, 'Puppeteer must observe real browser Worker targets, not an emulator');
  return records;
}

export async function runAxe(session, state) {
  const results = await new AxePuppeteer(session.page)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  await writeArtifact(`${session.diagnostics.name}/axe-${state}.json`, results);
  const violations = results.violations.map(violation => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map(node => ({ target: node.target, failureSummary: node.failureSummary })),
  }));
  // Complete the functional journey and retain every state scan before failing the
  // enclosing acceptance test. This is aggregation, not a waiver: withPage turns
  // any recorded violation into a test failure with the same node-level detail.
  if (violations.length) session.diagnostics.accessibilityViolations.push({ state, violations });
  return results;
}

export async function captureAccessibilityTree(session, state) {
  const client = await session.page.createCDPSession();
  await client.send('Accessibility.enable');
  const tree = await client.send('Accessibility.getFullAXTree');
  await client.detach();
  await writeArtifact(`${session.diagnostics.name}/accessibility-${state}.json`, tree);
  return tree.nodes.filter(node => !node.ignored).map(node => ({
    role: node.role?.value,
    name: node.name?.value,
  }));
}

export async function initialPagesGzipBytes(session, pagesDirectory) {
  await session.page.evaluate(() => document.fonts.ready);
  const paths = [...new Set(session.diagnostics.requests
    .map(request => request.url)
    .filter(url => /\.(?:js|css|woff2?|ttf|otf)(?:$|\?)/.test(url))
    .map(url => decodeURIComponent(new URL(url).pathname.slice('/ltsa.ts/'.length))))];
  assert.ok(paths.some(path => path.endsWith('.js')), 'the Pages JavaScript entry was not loaded');
  assert.ok(paths.some(path => path.endsWith('.css')), 'the Pages stylesheet was not loaded');
  assert.ok(paths.some(path => /\.woff2?$/.test(path)), 'the selected view did not load its local fonts');
  const assets = [];
  for (const path of paths) {
    const bytes = await readFile(resolve(pagesDirectory, path));
    assets.push({ path, bytes: bytes.byteLength, gzipBytes: gzipSync(bytes).byteLength });
  }
  return { assets, totalGzipBytes: assets.reduce((total, asset) => total + asset.gzipBytes, 0) };
}

export function independentGraphIdentity(graph) {
  const payload = JSON.stringify({
    schema: graph.schema,
    version: graph.version,
    initial: graph.initial,
    states: graph.states.map(({ id, kind }) => ({ id, kind })).sort((left, right) => left.id - right.id),
    transitions: graph.transitions.map(({ id, from, action, to }) => ({ from, action, to, id })).sort((left, right) => left.id - right.id),
    alphabet: [...graph.alphabet].sort(),
  });
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < payload.length; index++) {
    hash ^= BigInt(payload.charCodeAt(index));
    hash = hash * prime & mask;
  }
  return `g${hash.toString(16).padStart(16, '0')}`;
}

export async function sampleV8Heap(session, options = {}) {
  const contexts = [
    { kind: 'page', name: session.page.url(), client: session.cdp },
    ...session.page.workers().map((worker, index) => ({
      kind: 'worker',
      name: worker.url() || `worker-${index + 1}`,
      client: worker.client,
    })),
  ];
  const measurements = [];
  for (const context of contexts) {
    if (options.forceGC) await context.client.send('HeapProfiler.collectGarbage');
    const heap = await context.client.send('Runtime.getHeapUsage');
    measurements.push({
      kind: context.kind,
      name: context.name,
      usedBytes: heap.usedSize,
      totalBytes: heap.totalSize,
      embedderHeapUsedBytes: heap.embedderHeapUsedSize ?? 0,
      backingStorageBytes: heap.backingStorageSize ?? 0,
    });
  }
  return {
    contexts: measurements,
    usedBytes: measurements.reduce((total, context) => total + context.usedBytes, 0),
    totalBytes: measurements.reduce((total, context) => total + context.totalBytes, 0),
  };
}

/** Measure an operation while sampling the real page and all live Worker heaps. */
export async function measureWithMemory(session, operation, options = {}) {
  const intervalMs = options.intervalMs ?? 25;
  const baseline = await sampleV8Heap(session, { forceGC: options.forceGCBaseline !== false });
  const startedAt = performance.now();
  const samples = [];
  let running = true;
  let peak;
  const capture = async () => {
    const heap = await sampleV8Heap(session);
    const sample = { atMs: performance.now() - startedAt, usedBytes: heap.usedBytes, totalBytes: heap.totalBytes };
    samples.push(sample);
    if (!peak || heap.usedBytes > peak.usedBytes) peak = { ...sample, contexts: heap.contexts };
  };
  const sampler = (async () => {
    await capture();
    while (running) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, intervalMs));
      if (running) await capture();
    }
  })();
  let result;
  let operationError;
  try {
    result = await operation();
  } catch (error) {
    operationError = error;
  } finally {
    running = false;
    await sampler;
    await capture();
  }
  const elapsedMs = performance.now() - startedAt;
  const memory = {
    boundary: 'combined V8 heap used by the page and its live dedicated Workers; excludes browser-process native memory',
    intervalMs,
    baselineUsedBytes: baseline.usedBytes,
    peakUsedBytes: peak.usedBytes,
    growthFromBaselineBytes: peak.usedBytes - baseline.usedBytes,
    sampleCount: samples.length,
    peak,
    samples,
  };
  if (operationError) {
    if (operationError && typeof operationError === 'object') operationError.acceptanceMeasurement = { elapsedMs, memory };
    throw operationError;
  }
  return { result, elapsedMs, memory };
}

export async function measureTraversalOverlays(page, action, options = {}) {
  const warmups = options.warmups ?? 5;
  const samples = options.samples ?? 30;
  const durations = await page.evaluate(async ({ expectedAction, warmupCount, sampleCount }) => {
    const observed = [];
    const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    for (let index = 0; index < warmupCount + sampleCount; index++) {
      const summary = document.querySelector('.trace-controls .trace-summary');
      const button = [...document.querySelectorAll('.trace-controls .action-list button')]
        .find(candidate => candidate.querySelector('code')?.textContent === expectedAction && !candidate.disabled);
      if (!summary || !button) throw new Error(`Traversal action '${expectedAction}' is not available for overlay measurement`);
      const previous = summary.textContent;
      let observer;
      const changed = new Promise(resolve => {
        observer = new MutationObserver(() => {
          if (summary.textContent !== previous) resolve();
        });
        observer.observe(summary, { childList: true, characterData: true, subtree: true });
      });
      const startedAt = performance.now();
      button.click();
      await changed;
      observer.disconnect();
      await nextPaint();
      if (index >= warmupCount) observed.push(performance.now() - startedAt);
    }
    return observed;
  }, { expectedAction: action, warmupCount: warmups, sampleCount: samples });
  assert.equal(durations.length, samples);
  return summarize(durations);
}

export async function setEditorCursor(page, offset) {
  const selected = await page.evaluate(position => {
    const content = document.querySelector('.cm-content');
    const view = content?.cmTile?.root?.view;
    if (!view) return false;
    const anchor = Math.max(0, Math.min(position, view.state.doc.length));
    view.dispatch({ selection: { anchor } });
    view.focus();
    return true;
  }, offset);
  assert.ok(selected, 'CodeMirror did not expose its real view for cursor placement');
}

/** Measure a real UI-initiated LSP request from Worker post to Worker response. */
export async function languageRequest(session, method, trigger) {
  const language = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'language');
  assert.ok(language, `cannot measure ${method} without a live language Worker`);
  const start = language.messages.length;
  await trigger();
  await session.page.waitForFunction(({ workerId, methodName, messageStart }) => {
    const worker = window.__acceptanceWorkers?.find(record => record.id === workerId && record.active);
    return worker?.messages.slice(messageStart).some(message => message.method === methodName && message.responseAt !== null);
  }, { timeout: DEFAULT_TIMEOUT }, { workerId: language.id, methodName: method, messageStart: start });
  const current = (await session.workerRecords()).find(worker => worker.id === language.id);
  const request = current?.messages.slice(start).find(message => message.method === method && message.responseAt !== null);
  assert.ok(request, `${method} did not settle on the language Worker`);
  assert.equal(request.failed, false, `${method} failed: ${JSON.stringify(request.responseError)}`);
  assert.ok(request.hasResult && request.resultCount > 0, `${method} returned no semantic result: ${JSON.stringify(request)}`);
  return { ...request, durationMs: request.responseAt - request.at };
}

export async function benchmarkLanguageOperation(session, method, trigger, options = {}) {
  const warmups = options.warmups ?? 5;
  const samples = options.samples ?? 30;
  const durations = [];
  let finalRequest;
  for (let index = 0; index < warmups + samples; index++) {
    const request = await languageRequest(session, method, () => trigger(index));
    if (index >= warmups) durations.push(request.durationMs);
    finalRequest = request;
  }
  return { method, ...summarize(durations), finalRequest };
}

function applyDocumentChanges(source, changes) {
  let reconstructed = source;
  const offsetAt = (text, position) => {
    assert.ok(Number.isInteger(position?.line) && position.line >= 0
      && Number.isInteger(position?.character) && position.character >= 0, 'invalid LSP position');
    const lines = text.split('\n');
    assert.ok(position.line < lines.length, `line ${position.line} is outside the ${lines.length}-line document`);
    let offset = 0;
    for (let line = 0; line < position.line; line++) offset += lines[line].length + 1;
    assert.ok(position.character <= lines[position.line].length, 'UTF-16 character is outside the source line');
    return offset + position.character;
  };
  for (const change of changes) {
    assert.ok(change && typeof change.text === 'string', 'each didChange content change must contain text');
    if (!change.range) {
      reconstructed = change.text;
      continue;
    }
    const from = offsetAt(reconstructed, change.range.start);
    const to = offsetAt(reconstructed, change.range.end);
    assert.ok(from <= to, 'an incremental LSP range must be ordered');
    reconstructed = reconstructed.slice(0, from) + change.text + reconstructed.slice(to);
  }
  return reconstructed;
}

/** Type one real edit and separate the fixed debounce from diagnostic processing. */
export async function diagnosticSample(session, insert = true) {
  const { page } = session;
  const language = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'language');
  assert.ok(language, 'diagnostics require a live language Worker');
  const messageStart = language.messages.length;
  const publicationStart = language.publications.length;
  await page.evaluate(() => {
    if (!window.__acceptanceDiagnosticInputMonitor) {
      window.__acceptanceDiagnosticInputMonitor = true;
      const editorEvent = event => event.target instanceof Element && event.target.closest('.cm-content');
      // Chrome does not emit beforeinput/input for every Backspace in headless
      // CodeMirror. Prefer the post-mutation input event, but retain its keydown
      // as an explicit fallback so the measured interval never invents a start.
      document.addEventListener('keydown', event => {
        if (!editorEvent(event) || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key !== 'Backspace' && event.key !== 'Delete' && event.key?.length !== 1) return;
        if (window.__acceptanceDiagnosticInputAt === null) {
          window.__acceptanceDiagnosticInputAt = performance.now();
          window.__acceptanceDiagnosticInputEvent = `keydown:${event.key}`;
        }
      }, true);
      document.addEventListener('input', event => {
        if (editorEvent(event) && window.__acceptanceDiagnosticInputAt === null) {
          window.__acceptanceDiagnosticInputAt = performance.now();
          window.__acceptanceDiagnosticInputEvent = `input:${event.inputType}`;
        }
      }, true);
    }
    window.__acceptanceDiagnosticInputAt = null;
    window.__acceptanceDiagnosticInputEvent = null;
  });
  const beforeSource = await sourceText(page);
  await page.focus('.cm-content');
  await page.keyboard.down('Control');
  await page.keyboard.press('End');
  await page.keyboard.up('Control');
  if (insert === 'space') await page.keyboard.press('Space');
  else if (insert) await page.keyboard.sendCharacter(typeof insert === 'string' ? insert : 'x');
  else await page.keyboard.press('Backspace');
  await page.waitForFunction(({ workerId, messageStart, publicationStart }) => {
    const worker = window.__acceptanceWorkers?.find(record => record.id === workerId && record.active);
    const changes = worker?.messages.slice(messageStart).filter(message => message.method === 'textDocument/didChange') ?? [];
    if (!changes.length) return false;
    const latest = changes.at(-1);
    return worker.publications.slice(publicationStart).some(publication => publication.version === latest.version);
  }, { timeout: DEFAULT_TIMEOUT }, { workerId: language.id, messageStart, publicationStart });
  const current = (await session.workerRecords()).find(worker => worker.id === language.id);
  const changes = current?.messages.slice(messageStart).filter(message => message.method === 'textDocument/didChange') ?? [];
  const change = changes.at(-1);
  const publication = current?.publications.slice(publicationStart).find(item => item.version === change?.version);
  assert.ok(change && publication, 'the edit must produce one version-matched diagnostic publication');
  assert.equal(changes.length, 1, 'each real editor edit must produce exactly one didChange notification');
  assert.equal(change.changeCount, 1, 'each real editor edit must produce exactly one LSP content change');
  const currentSource = await sourceText(page);
  const reconstructedSource = applyDocumentChanges(beforeSource, change.contentChanges ?? []);
  assert.equal(reconstructedSource, currentSource, 'full or incremental UTF-16 LSP changes must reconstruct the complete current source');
  const input = await page.evaluate(() => ({
    at: window.__acceptanceDiagnosticInputAt,
    event: window.__acceptanceDiagnosticInputEvent,
  }));
  assert.ok(typeof input.at === 'number', 'the real editor input/keydown event was not observed');
  return {
    version: change.version,
    debounceMs: change.at - input.at,
    processingMs: publication.at - change.at,
    diagnostics: publication.diagnostics.length,
    synchronization: change.incremental ? 'incremental' : 'full',
    changeTextCodeUnits: change.changeTextCodeUnits,
    reconstructedSourceMatches: reconstructedSource === currentSource,
    inputEvent: input.event,
  };
}

export async function benchmarkDiagnostics(session, options = {}) {
  const warmups = options.warmups ?? 5;
  const samples = options.samples ?? 30;
  const processing = [];
  const debounce = [];
  const records = [];
  for (let index = 0; index < warmups + samples; index++) {
    // Space and Backspace are real CodeMirror edits but do not open completion.
    // The separate language-ui-debounce journey intentionally covers the early
    // completion-triggered synchronization path; this benchmark isolates the
    // ADR's fixed post-edit diagnostic debounce and processing duration.
    const result = await diagnosticSample(session, index % 2 === 0 ? 'space' : false);
    assert.ok(result.debounceMs >= 149, `the 150 ms synchronization debounce fired early: ${result.debounceMs.toFixed(1)} ms`);
    records.push(result);
    if (index >= warmups) {
      processing.push(result.processingMs);
      debounce.push(result.debounceMs);
    }
  }
  return { processing: summarize(processing), debounce: summarize(debounce), records };
}

/** Send an unknown/corrupt operation directly to the real runtime without borrowing a live UI request ID. */
export async function analysisRequest(session, operation, payload, options = {}) {
  const analysis = (await session.workerRecords()).find(worker => worker.active && worker.kind === 'analysis');
  assert.ok(analysis, `cannot issue ${operation} without a live analysis Worker`);
  // Deliberately malformed requests remain in operationLog. Always borrow the
  // original successful UI identity so one adversarial case cannot contaminate
  // every later case with its malformed document, target, or generation.
  const previous = analysis.operationLog.find(candidate => candidate.operation === 'traversal.create'
    && candidate.responseAt !== null && !candidate.failed
    && candidate.document?.uri && Number.isSafeInteger(candidate.document.version) && candidate.document.version >= 0);
  assert.ok(previous, 'compile through the UI before issuing direct protocol boundary requests');
  const requestId = options.requestId ?? `acceptance-${operation}-${analysis.responses.length + 1}`;
  const request = {
    protocol: 'ltsa.analysis',
    version: 1,
    generation: previous.generation,
    requestId,
    document: previous.document,
    target: previous.target,
    operation,
    payload,
    ...(options.overrides ?? {}),
  };
  const responseStart = analysis.responses.length;
  await session.postWorkerMessage(analysis.id, request);
  await session.page.waitForFunction(({ workerId, requestId, responseStart }) => {
    const worker = window.__acceptanceWorkers?.find(record => record.id === workerId);
    return worker?.responses.slice(responseStart).some(response => response.requestId === requestId && !response.synthetic);
  }, { timeout: options.timeout ?? DEFAULT_TIMEOUT }, { workerId: analysis.id, requestId, responseStart });
  const current = (await session.workerRecords()).find(worker => worker.id === analysis.id);
  const response = current?.responses.slice(responseStart).find(item => item.requestId === requestId && !item.synthetic);
  assert.ok(response, `${operation} did not settle exactly once`);
  return { request, response, full: current.fullResponses.find(item => item.requestId === requestId) };
}

export async function measureHeapUsage(session, collectGarbage = true) {
  const measure = async client => {
    if (collectGarbage) await client.send('HeapProfiler.collectGarbage');
    return client.send('Runtime.getHeapUsage');
  };
  const main = await measure(session.cdp);
  const workers = [];
  for (const worker of session.page.workers()) {
    const usage = await measure(worker.client);
    workers.push({ url: worker.url(), ...usage });
  }
  return {
    main,
    workers,
    usedBytes: main.usedSize + workers.reduce((total, worker) => total + worker.usedSize, 0),
    totalBytes: main.totalSize + workers.reduce((total, worker) => total + worker.totalSize, 0),
  };
}

export async function measureColdStartup(browser, baseUrl, options = {}) {
  const samples = options.samples ?? 10;
  const durations = [];
  const errors = [];
  for (let index = 0; index < samples; index++) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.setCacheEnabled(false);
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    const cdp = await page.createCDPSession();
    if (options.cpuRate) await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpuRate });
    const started = performance.now();
    try {
      await page.goto(`${baseUrl}#/workbench`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await waitForWorkbench(page);
      await page.evaluate(() => document.fonts.ready);
      durations.push(performance.now() - started);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(errors, [], 'cold startup must not produce browser exceptions or missing assets');
  return summarize(durations);
}
