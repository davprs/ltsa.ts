import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const repository = fileURLToPath(new URL('..', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, npm_config_update_notifier: 'false' } });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const acceptance = String.raw`
  import {
    checkAssertion, checkProgress, checkSafety, compile, createAnimationSession, createTraversalSession,
    determinize, exportAUT, exportDOT, inspectActionAvoidance, inspectInternalActionCycle, minimize,
    validateGraphDocument, validateWitness,
  } from 'ltsa.ts';
  import type { Lts } from 'ltsa.ts';
  import { FspLanguageService, LanguageError } from 'ltsa.ts/language';
  import type { DiagnosticReport, VersionedLanguageResult } from 'ltsa.ts/language';

  function ensure(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
  }

  function identifyGraph(graph: Lts): string {
    const payload = JSON.stringify({
      schema: graph.schema,
      version: graph.version,
      initial: graph.initial,
      states: graph.states.map(({ id, kind }) => ({ id, kind })).sort((left, right) => left.id - right.id),
      transitions: graph.transitions.map(({ id, from, action, to }) => ({ from, action, to, id }))
        .sort((left, right) => left.id - right.id),
      alphabet: [...graph.alphabet].sort(),
    });
    let hash = 0xcbf29ce484222325n;
    for (let index = 0; index < payload.length; index++) {
      hash ^= BigInt(payload.charCodeAt(index));
      hash = hash * 0x100000001b3n & 0xffffffffffffffffn;
    }
    return 'g' + hash.toString(16).padStart(16, '0');
  }

  function withOpaqueIds(graph: Lts): Lts {
    const states = new Map(graph.states.map((state, index) => [state.id, 41 + index * 53]));
    const transitions = new Map(graph.transitions.map((edge, index) => [edge.id, 701 + index * 29]));
    const mapped: Lts = {
      ...graph,
      initial: states.get(graph.initial)!,
      states: graph.states.map(state => ({ ...state, id: states.get(state.id)! })).reverse(),
      transitions: graph.transitions.map(edge => ({
        ...edge, id: transitions.get(edge.id)!, from: states.get(edge.from)!, to: states.get(edge.to)!,
      })).reverse(),
    };
    return { ...mapped, id: identifyGraph(mapped) };
  }

  function runLanguageAcceptance() {
    const uri = 'file:///packed.fsp';
    const language = new FspLanguageService();
    const opened: VersionedLanguageResult<DiagnosticReport> = language.open(uri, '// 😀\r\nP = (a -> P).\r\n', 4);
    ensure(opened.value.status === 'ready', 'Packed language analysis was unavailable');
    ensure(language.diagnostics(uri).value.diagnostics.length === 0, 'Packed language analysis reported false errors');
    const definition = language.definition(uri, { line: 1, character: 10 });
    ensure(definition.value.length === 1, 'Packed definition lookup failed');
    ensure(definition.value[0].range.start.line === 1 && definition.value[0].range.start.character === 0,
      'Packed UTF-16 definition range was incorrect');
    const references = language.references(uri, { line: 1, character: 10 }, true);
    ensure(references.value.length === 2, 'Packed semantic references failed');
    ensure(language.hover(uri, { line: 1, character: 10 }).value?.contents.value.includes('state P'),
      'Packed hover failed');
    const outline = language.documentSymbols(uri);
    ensure(outline.value[0]?.name === 'P' && outline.value[0].children?.[0]?.name === 'P',
      'Packed document symbols failed');
    const actions = language.completion(uri, { line: 1, character: 5 }).value.map(item => item.label);
    ensure(actions.includes('a') && actions.includes('when') && !actions.includes('menu') && !actions.includes('tau'),
      'Packed completion was not supported-only and contextual');

    const otherUri = 'file:///other.fsp';
    const other = language.open(otherUri, 'P = (b -> MISSING).', 1);
    ensure(other.value.diagnostics.length === 1 && language.diagnostics(uri).value.diagnostics.length === 0,
      'Packed documents were not independent');
    language.close(otherUri);
    const changed = language.change(uri, 'P = (b -> P).', 5);
    ensure(changed.value.diagnostics.length === 0 && language.isCurrent(changed) && !language.isCurrent(opened),
      'Packed language results did not clear or reject stale diagnostics');
    const closed = language.close(uri);
    ensure(language.isCurrent(closed), 'Packed close result was not current');
    const reopened = language.open(uri, 'P = (b -> P).', 1);
    ensure(reopened.incarnation !== opened.incarnation && !language.isCurrent(closed),
      'Packed close/reopen reused a stale document incarnation');
    language.dispose();
    let disposed = false;
    try { language.diagnostics(uri); } catch (error) {
      disposed = error instanceof LanguageError && error.code === 'disposed';
    }
    ensure(disposed, 'Packed language disposal did not produce a structured error');
    return { references: references.value.length, independentDocuments: 2, utf16: true, lifecycle: true };
  }

  export function runAcceptance() {
    const language = runLanguageAcceptance();
    const source = [
      'P = (a -> Q | a -> R | spin -> P), Q = (b -> Q), R = (b -> STOP) \\ {spin}.',
      'progress B = {b}',
      'assert A = <>a',
    ].join('\n');
    const first = compile(source);
    const second = compile(source);
    ensure(first.ok && second.ok, 'Packed compilation failed');
    ensure(first.lts && second.lts, 'Packed composition did not produce graphs');
    ensure(first.lts.id === second.lts.id, 'Repeated compilation was not deterministic');
    ensure(JSON.stringify(first.lts) === JSON.stringify(second.lts), 'Repeated graph ordering was not deterministic');

    const graph = withOpaqueIds(first.lts);
    const original = JSON.stringify(graph);
    ensure(validateGraphDocument(JSON.parse(original)).ok, 'JSON graph round trip failed');
    const minimized = minimize(graph);
    const determinized = determinize(graph);
    ensure(minimized.ok && determinized.ok, 'Packed graph transformations failed');
    ensure(validateGraphDocument(minimized.value).ok, 'Minimized graph is invalid');
    ensure(validateGraphDocument(determinized.value).ok, 'Determinized graph is invalid');

    const safety = checkSafety(graph);
    ensure(safety.kind === 'violation', 'Packed Safety did not find the expected violation');
    ensure(validateWitness(graph, JSON.parse(JSON.stringify(safety.witness))).ok, 'Safety witness did not validate');
    const progress = checkProgress(first.model, { graph });
    ensure(progress.kind === 'violation', 'Packed Progress did not find the expected violation');
    let progressWitnesses = 0;
    for (const obligation of progress.obligations) {
      if (obligation.kind !== 'violation') continue;
      for (const witness of obligation.witnesses) {
        ensure(validateWitness(graph, witness).ok, 'Progress witness did not validate');
        progressWitnesses++;
      }
    }
    ensure(progressWitnesses > 0, 'Progress returned no witness');
    const assertion = checkAssertion(first.model, 'A', { graph, fairChoice: false });
    ensure(assertion.kind === 'violation', 'Packed assertion did not find the expected violation');
    ensure(validateWitness(graph, assertion.witness).ok, 'Assertion witness did not validate');
    const internal = inspectInternalActionCycle(graph);
    ensure(internal.kind === 'violation', 'Packed internal-cycle inspection failed');
    ensure(validateWitness(graph, internal.witness).ok, 'Internal-cycle witness did not validate');
    const avoidance = inspectActionAvoidance(graph, ['a']);
    ensure(avoidance.kind === 'violation', 'Packed action-avoidance inspection failed');
    ensure(validateWitness(graph, avoidance.witness).ok, 'Action-avoidance witness did not validate');

    const transformedProgress = checkProgress(first.model, { graph: minimized.value });
    ensure(transformedProgress.graph === minimized.value.id, 'Transformed check lost exact graph provenance');
    const reused = checkSafety(graph);
    ensure(JSON.stringify(reused) === JSON.stringify(safety), 'Model/graph reuse changed a verdict or witness');
    const other = compile('OTHER = (other -> OTHER).');
    ensure(other.ok && other.lts, 'Independent target compilation failed');
    const mismatched = validateWitness(other.lts, safety.witness);
    ensure(!mismatched.ok && mismatched.diagnostics[0].code === 'invalid-witness', 'Cross-graph witness was accepted');

    const traversal = createTraversalSession(graph);
    ensure(traversal.ok, 'Traversal creation failed');
    const loaded = traversal.value.loadWitness(safety.witness);
    ensure(loaded.ok, 'Traversal witness replay failed');
    const snapshot = JSON.parse(JSON.stringify(traversal.value.snapshot()));
    const restored = createTraversalSession(graph, snapshot);
    ensure(restored.ok, 'Traversal snapshot restoration failed');
    ensure(JSON.stringify(restored.value.snapshot()) === JSON.stringify(snapshot), 'Restored traversal metadata differs');
    ensure(traversal.value.back().ok, 'Traversal back navigation failed');
    ensure(restored.value.snapshot().cursor === snapshot.cursor, 'Restored traversal shares a cursor');

    const animatedSource = [
      'A = (ready -> work -> A).',
      'B = (ready -> done -> B).',
      '||SYSTEM = (A || B).',
    ].join('\n');
    for (const options of [{ componentOnly: true }, { maxCompositionStates: 1 }]) {
      const animated = compile(animatedSource, 'SYSTEM', options);
      ensure(animated.ok && animated.model.components.length === 2, 'Component model was not retained');
      ensure(!animated.lts, 'Limited/component-only compilation returned an exhaustive graph');
      const animation = createAnimationSession(animated.model);
      ensure(animation.ok, 'Component animation is unavailable');
      const ready = animation.value.eligibleAlternatives().find(alternative => alternative.action === 'ready');
      ensure(ready, 'Synchronized ready alternative is unavailable');
      ensure(animation.value.step(ready.id).ok, 'Synchronized animation step failed');
      const animationSnapshot = JSON.parse(JSON.stringify(animation.value.snapshot()));
      const restoredAnimation = createAnimationSession(animated.model, animationSnapshot);
      ensure(restoredAnimation.ok, 'Animation snapshot restoration failed');
      ensure(JSON.stringify(restoredAnimation.value.snapshot()) === JSON.stringify(animationSnapshot), 'Animation restore differs');
    }

    const aut = exportAUT(graph);
    const dot = exportDOT(graph);
    ensure(aut.ok && aut.value.startsWith('des(' + graph.initial + ','), 'AUT export failed');
    ensure(dot.ok && dot.value.includes('state_' + graph.initial), 'DOT export failed');
    const limited = minimize(graph, { maxSteps: 0 });
    ensure(!limited.ok && limited.diagnostics[0].code === 'search-limit', 'Transformation limit was not structured');
    ensure(JSON.stringify(graph) === original, 'An operation mutated its input graph');
    const invalid = determinize({ ...graph, id: 'tampered' });
    ensure(!invalid.ok && invalid.diagnostics[0].code === 'invalid-graph', 'Invalid graph was not rejected atomically');
    const unsupported = validateGraphDocument({ ...graph, version: 2 });
    ensure(!unsupported.ok && unsupported.diagnostics[0].code === 'unsupported-schema', 'Unsupported schema was accepted');
    const cancelled = compile(source, undefined, { shouldCancel: () => true });
    ensure(!cancelled.ok && cancelled.diagnostics[0].code === 'cancelled', 'Compilation cancellation was not structured');

    return {
      graph: graph.id,
      states: graph.states.length,
      transitions: graph.transitions.length,
      progressWitnesses,
      validatedWitnesses: 4 + progressWitnesses,
      componentAnimationOutcomes: 2,
      language,
      deterministic: true,
    };
  }
`;

const temporary = await mkdtemp(path.join(tmpdir(), 'ltsa-ts-package-'));
let browser;
try {
  const packed = JSON.parse(run(npm, ['pack', '--json', '--pack-destination', temporary], repository));
  assert.equal(packed.length, 1);
  const tarball = path.join(temporary, packed[0].filename);
  assert.ok(packed[0].files.some(file => file.path === 'dist/index.js'));
  assert.ok(packed[0].files.some(file => file.path === 'dist/index.d.ts'));
  assert.ok(packed[0].files.some(file => file.path === 'dist/language/index.js'));
  assert.ok(packed[0].files.some(file => file.path === 'dist/language/index.d.ts'));
  assert.ok(!packed[0].files.some(file => /(^|\/)(src|prototype)\//.test(file.path)), 'package leaks source/prototype files');

  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(path.join(consumer, 'package.json'), '{"type":"module"}\n', { flag: 'wx' });
  await writeFile(path.join(consumer, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      strict: true, outDir: 'dist',
    },
    include: ['main.ts', 'acceptance.ts', 'internal-access.ts'],
  }), { flag: 'wx' });
  await writeFile(path.join(consumer, 'acceptance.ts'), acceptance, { flag: 'wx' });
  await writeFile(path.join(consumer, 'main.ts'), `
    import { runAcceptance } from './acceptance.js';
    runAcceptance();
  `, { flag: 'wx' });
  await writeFile(path.join(consumer, 'internal-access.ts'), `
    // @ts-expect-error Parser and assertion internals must not be supported root exports.
    import type { Assertion, Program } from 'ltsa.ts';
    // @ts-expect-error Language services must use their explicit subpath, not the ADR 0004 engine root.
    import { FspLanguageService } from 'ltsa.ts';
    // @ts-expect-error Binder internals are not public language-package exports.
    import type { SourceAnalysis } from 'ltsa.ts/language';
    export type InternalAccessIsRejected = Assertion | Program | SourceAnalysis;
    export const LanguageInternalAccessIsRejected: typeof FspLanguageService | undefined = undefined;
  `, { flag: 'wx' });
  await writeFile(path.join(consumer, 'worker-entry.ts'), `
    import { runAcceptance } from './acceptance';
    const forbidden = () => { throw new Error('Network and dynamic script access are forbidden in this acceptance Worker'); };
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts']) {
      Object.defineProperty(globalThis, name, { configurable: true, value: forbidden });
    }
    try {
      const summary = runAcceptance();
      self.postMessage({
        ok: true, summary, domAbsent: typeof document === 'undefined', javaAbsent: typeof Java === 'undefined',
      });
    } catch (error) {
      self.postMessage({ ok: false, error: error instanceof Error ? error.stack || error.message : String(error) });
    }
  `, { flag: 'wx' });

  run(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], consumer);
  const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
  run(process.execPath, [tsc, '-p', 'tsconfig.json'], consumer);
  run(process.execPath, ['dist/main.js'], consumer);

  const bundle = await build({
    absWorkingDir: consumer,
    entryPoints: ['worker-entry.ts'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(bundle.metafile.inputs);
  assert.ok(inputs.some(input => input.includes('node_modules/ltsa.ts/dist/index.js')), 'Worker did not bundle the installed package');
  assert.ok(inputs.some(input => input.includes('node_modules/ltsa.ts/dist/language/index.js')), 'Worker did not bundle the installed language subpath');
  assert.ok(inputs.every(input => !/(^|\/)(src|prototype)\//.test(input)), `Worker bundled non-package code: ${inputs.join(', ')}`);
  const workerSource = bundle.outputFiles[0].text.replaceAll('</script', '<\\/script');
  const html = `<!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'">
    <body></body>
    <script>
      const source = ${JSON.stringify(workerSource)};
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      worker.onmessage = event => {
        document.body.textContent = JSON.stringify(event.data);
        document.body.dataset.done = 'true';
        worker.terminate();
      };
      worker.onerror = event => {
        document.body.textContent = event.message;
        document.body.dataset.done = 'error';
        worker.terminate();
      };
    </script>`;
  const pagePath = path.join(consumer, 'worker-acceptance.html');
  await writeFile(pagePath, html, { flag: 'wx' });
  browser = await puppeteer.launch({
    headless: 'shell',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
  });
  await page.goto(pathToFileURL(pagePath).href);
  await page.waitForFunction(() => document.body.dataset.done, { timeout: 15_000 });
  const outcome = JSON.parse(await page.$eval('body', body => body.textContent));
  assert.equal(await page.$eval('body', body => body.dataset.done), 'true', JSON.stringify(outcome));
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(outcome.domAbsent, true, 'Worker unexpectedly has DOM access');
  assert.equal(outcome.javaAbsent, true, 'Worker unexpectedly has Java access');
  assert.equal(outcome.summary.deterministic, true);
  assert.ok(outcome.summary.validatedWitnesses >= 5);
  assert.equal(outcome.summary.componentAnimationOutcomes, 2);
  assert.deepEqual(outcome.summary.language, { references: 2, independentDocuments: 2, utf16: true, lifecycle: true });
  assert.deepEqual(errors, [], 'packed Worker threw browser exceptions');
  assert.deepEqual(remoteRequests, [], 'packed Worker required network resources');
  await browser.close();
  browser = undefined;

  const manifest = JSON.parse(await readFile(path.join(consumer, 'node_modules/ltsa.ts/package.json'), 'utf8'));
  assert.equal(manifest.type, 'module');
  assert.deepEqual(manifest.dependencies, undefined);
  console.log(`Packed Node ${process.version}, TypeScript, and offline Chrome Worker consumers passed with ${packed[0].filename}.`);
} finally {
  await browser?.close();
  await rm(temporary, { recursive: true, force: true });
}
