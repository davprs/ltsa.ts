import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkAssertion, checkProgress, checkSafety, compile, minimize, validateWitness as validateCertificate } from '../../dist/index.js';
import { guidedFixtures } from './fixtures.mjs';

const revision = '67aa3f3c0bb9c287282a81c9fc829ef16abe6918';
const checksum = 'de593d4a9feeb358033f3be361ab8fc802ddf205b701553bd862da92b6f32c91';
const mtsaRevision = '12bdb75f3b312573c9aa5a8ec447e72a3185410a';
const javaImageTag = 'eclipse-temurin:8-jdk';
const javaImageDigest = 'sha256:40b8d68dd99282f58915876835551df5747893d4e4c9c371f2ba1872807057c3';
const javaImage = `eclipse-temurin@${javaImageDigest}`;
const javaRepoDigest = `eclipse-temurin@${javaImageDigest}`;
const caseTimeoutMs = 120_000;
const baseline = Object.freeze({
  classicFiles: 98,
  classicTargets: 178,
  mtsaFiles: 5,
  mtsaTargets: 7,
  deepOperations: 12,
  guidedFiles: 21,
  guidedTargets: 21,
  comparisons: 218,
});
const outcomeNames = [
  'semantic_match',
  'expected_unsupported',
  'expected_extended_resource_limit',
  'deliberate_semantic_difference',
  'semantic_mismatch',
  'unexpected_unsupported',
  'reference_error',
  'unclassified_failure',
];
const failureOutcomes = new Set([
  'semantic_mismatch',
  'unexpected_unsupported',
  'reference_error',
  'unclassified_failure',
]);
const mtsaCases = [
  ['Alphabet/lts_alphabet.lts', '8eddb85412d29da1b73fcc9e1ce67b82dc3f2c1fc482312e32e88c877b24887e', ['C']],
  ['Alphabet/lts_alphabet_expand.lts', 'c6a2211faeef446607d5aabd40ba1d6013eeaefbd8743384f82bdeee84662459', ['C']],
  ['Alphabet/lts_alphabet_hiding.lts', 'ec068097dd073e6ee1ce5760b5d19f99da8d5ae58098c49db046e0cc33431696', ['C']],
  ['BisimilarFSP/priorityLabels.lts', '06350158285b66fba99c71c69519daffecb77010458ccf0e094bbe75d3a1c4f0', ['C', 'ExpectedC']],
  ['BisimilarFSP/consumerProducer.lts', '982252d62b401eafcdb56e00da0f10db5a8d90ec3fd166ed7d42984a041c05cc', ['C', 'ExpectedC']],
];

// Target hashes cover ['ltsa-target-v1', corpus, name, target, operation, sourceSha256].
// These are the only extended reference-budget waivers. A limit for any other identity is an
// unclassified failure, and changing one of these sources invalidates rather than moves the waiver.
const expectedReferenceLimits = [
  {
    name: 'chapter11_lts/AbstractPrimes.lts', target: 'APRIMES', operation: 'graph', scope: 'extended',
    sourceSha256: 'b67a2b93c29fcc5eebdb7f7d29176a916502b28b79b0f611edc764c7132a9101',
    targetSha256: 'e6012a6cad5041ad088853f40c8fb85a0231323d8594db54f58817b2c281d031',
  },
  {
    name: 'chapter13_lts/readwritepriorimpl.lts', target: 'RWPRIORMON', operation: 'graph', scope: 'extended',
    sourceSha256: 'b60971c66e2d92cfd94a5c6e417e5e8779844019c3a872680b3a14ab53f557ff',
    targetSha256: '0713b59108998cc88343700e858b2867f4b8c1b8b1eaacc11b251f358f9fc396',
  },
  {
    name: 'chapter9_lts/GolfClubBounded.lts', target: 'GOLFCLUB', operation: 'graph', scope: 'extended',
    sourceSha256: '5d9501484e140e70bd748fe0eb76aa321c347b2ee46ca852dcfd51fc2c783579',
    targetSha256: '227e6e571d3075fc41440184168b60e238c1710b288739b8f246f46d48bdf147',
  },
  {
    name: 'chapter9_lts/GolfClubBounded.lts', target: 'ProgressCheck', operation: 'graph', scope: 'extended',
    sourceSha256: '5d9501484e140e70bd748fe0eb76aa321c347b2ee46ca852dcfd51fc2c783579',
    targetSha256: '189aad8b48462ca1048585cfb411fff7857a3fb304676cb867fe94cec348dd3a',
  },
];

// No unsupported result is currently predeclared in this census. Future declarations must pin the
// identity, construct, and exact source range; all other unsupported diagnostics fail closed.
const expectedUnsupported = [];

// ADR 0002 normatively requires weak bisimulation. The pinned V3.0 minimizer is lossy for this
// exact source (docs/research/classic-java-ltsa-reference-baseline.md §6.2), so its minimized graph
// is a declared semantic difference, never a semantic match or an unsupported waiver.
const deliberateDifferences = [{
  name: 'chapter13_lts/bufferimpl.lts', target: 'Eqivalent', operation: 'graph',
  sourceSha256: '0188bc0417d93a593f97a8c380021cbdcaedb8684e7487338012303e8c38dc6e',
  targetSha256: '53f6eab3e59d86485ac9e1a521e35d6ad9cfcfba049ab46ac7d547373f4d04c0',
  javaStates: 22, javaTransitions: 130, typeScriptStates: 65, typeScriptTransitions: 144,
  reason: 'classic Minimise loses weak-branching behavior; TypeScript preserves observation equivalence',
}];
const operations = [
  ['chapter3_lts/Twobuff.lts', 'TWOBUF', 'minimize'],
  ['chapter6_lts/DiningPhilosophers.lts', 'DINERS', 'safety'],
  ['chapter6_lts/DeadlockFreePhilosophers.lts', 'DINERS', 'safety'],
  ['chapter7_lts/Mutex_property.lts', 'CHECK', 'safety'],
  ['chapter7_lts/Twocoin.lts', 'RUN', 'progress'],
  ['chapter7_lts/ReadersWritersPriority.lts', 'RW_PROGRESS', 'progress'],
  ['chapter12_lts/Maximal_progress.lts', 'CHECK', 'progress'],
  ['chapter14_lts/Mutex_fluent.lts', 'SEMADEMO', 'ltl:MUTEX'],
  ['chapter14_lts/SingleLaneBridge_fluent.lts', 'SingleLaneBridge', 'ltl:ONEWAY'],
  ['chapter14_lts/SingleLaneBridge_fluent.lts', 'SingleLaneBridge', 'ltl:STRONGRED'],
  ['chapter14_lts/SingleLaneBridge_fluent.lts', 'SingleLaneBridge', 'ltl-unfair:STRONGRED'],
  ['chapter14_lts/SingleLaneBridge_fluent.lts', 'CongestedBridge', 'ltl:REDEXIT'],
];
const referenceDir = dirname(fileURLToPath(import.meta.url));
const reportPath = resolve(referenceDir, '../../test-results/compatibility/report.json');
const cached = resolve(process.env.LTSA_REFERENCE_DIR ?? '.cache/classic-ltsa');
const mtsaCache = resolve('.cache/mtsa-fixtures');
const useDocker = process.env.LTSA_DOCKER === '1';
const filter = process.argv[2]?.toLowerCase();
const stateLimit = Number(process.env.LTSA_REFERENCE_STATE_LIMIT ?? 100_000);
const transitionLimit = Number(process.env.LTSA_REFERENCE_TRANSITION_LIMIT ?? 500_000);
const heap = process.env.LTSA_REFERENCE_JAVA_HEAP ?? '1g';
const targetFilter = process.env.LTSA_REFERENCE_TARGET;
if ([stateLimit, transitionLimit].some(limit => !Number.isSafeInteger(limit) || limit < 1)) {
  throw new Error('LTSA reference budgets must be positive integers');
}

function sha256(value, encoding = 'utf8') {
  return createHash('sha256').update(value, encoding).digest('hex');
}

function portable(path) {
  return path.replaceAll('\\', '/');
}

function targetIdentity(entry) {
  return sha256(JSON.stringify([
    'ltsa-target-v1', entry.corpus, entry.name, entry.target, entry.operation, entry.sourceSha256,
  ]));
}

function makeEntry({ path, name, source, sourceSha256, target, operation = 'graph', mtsa = false, corpus, fixture }) {
  const entry = {
    path, name, source, sourceSha256, target, operation, mtsa, fixture,
    corpus: corpus ?? (mtsa ? 'mtsa' : 'classic'),
  };
  entry.targetSha256 = targetIdentity(entry);
  return entry;
}

function sameFixture(declaration, entry) {
  return declaration.name === entry.name && declaration.target === entry.target
    && declaration.operation === entry.operation;
}

function sameIdentity(declaration, entry) {
  return sameFixture(declaration, entry) && declaration.sourceSha256 === entry.sourceSha256
    && declaration.targetSha256 === entry.targetSha256;
}

function invoke(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
}

function processFailure(command, result) {
  const status = result.error?.code === 'ETIMEDOUT' ? `timed out after ${caseTimeoutMs} ms`
    : result.error ? result.error.message
      : `exit status ${result.status}${result.signal ? ` (${result.signal})` : ''}`;
  const output = [result.stderr, result.stdout].filter(Boolean).map(value => value.toString().trim()).filter(Boolean).join('\n');
  return `${command} ${status}${output ? `: ${output}` : ''}`;
}

function run(command, args, options = {}) {
  const result = invoke(command, args, options);
  if (result.error || result.status !== 0) throw new Error(processFailure(command, result));
  return result.stdout;
}

function runtimeVersion(command, args) {
  const result = invoke(command, args);
  if (result.error || result.status !== 0) throw new Error(processFailure(command, result));
  return `${result.stdout}${result.stderr}`.trim().replaceAll(/\r?\n/g, ' | ');
}

function* examples(folder) {
  for (const file of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, file.name);
    if (file.isDirectory()) yield* examples(path);
    else if (/\.lts$/i.test(file.name)) yield path;
  }
}

function matchesFilter(name) {
  return !filter || name.toLowerCase().includes(filter);
}

function mtsaEntries() {
  return mtsaCases.flatMap(([name, sourceSha256, targets]) => targets.map(target => makeEntry({
    path: join(mtsaCache, name), name: `MTSA/${name}`, sourceSha256, target, mtsa: true,
  })));
}

function guidedEntries(root) {
  return guidedFixtures.map(fixture => makeEntry({
    path: join(root, fixture.name, 'model.fsp'), name: `guided/${fixture.name}.fsp`,
    source: fixture.source, sourceSha256: sha256(fixture.source), target: 'SYS', corpus: 'guided', fixture,
  }));
}

function materializeSource(entry) {
  if (entry.corpus === 'guided') {
    mkdirSync(dirname(entry.path), { recursive: true });
    writeFileSync(entry.path, entry.source, 'utf8');
    for (const [name, contents] of Object.entries(entry.fixture.files ?? {})) {
      writeFileSync(join(dirname(entry.path), name), contents, 'utf8');
    }
    entry.sourceVerified = true;
    entry.sourceMaterialized = true;
    return entry.source;
  }
  if (!entry.mtsa) return entry.source;
  if (entry.source) return entry.source;
  let bytes;
  try { bytes = readFileSync(entry.path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    bytes = run('curl', ['--fail', '--silent', '--show-error', '--location', '--max-time', '30',
      `https://raw.githubusercontent.com/tei-lab-univ/MTSA/${mtsaRevision}/maven-root/mtsa/src/test/resources/${entry.name.slice('MTSA/'.length)}`], { encoding: 'buffer' });
    mkdirSync(dirname(entry.path), { recursive: true });
    writeFileSync(entry.path, bytes);
  }
  if (sha256(bytes) !== entry.sourceSha256) throw new Error(`Unexpected SHA-256 for ${entry.name}`);
  entry.source = bytes.toString('latin1');
  entry.sourceVerified = true;
  return entry.source;
}

function graphFromReference(lines) {
  const [status, info, count, end] = lines[0].split('\t');
  const decode = value => Buffer.from(value, 'base64').toString('utf8');
  if (status === 'error') return { error: decode(info) };
  if (status === 'limit') return { limit: decode(info) };
  if (status === 'check') return { check: decode(info) };
  if (status !== 'ok') throw new Error(`Unexpected Java output: ${lines[0]}`);
  const states = Number(count);
  if (!Number.isSafeInteger(states) || states < 0) throw new Error(`Unexpected Java state count: ${count}`);
  const graph = {
    initial: 0,
    states: Array.from({ length: states }, (_, id) => ({ id, kind: id === Number(end) ? 'end' : 'normal' })),
    alphabet: [],
    transitions: [],
  };
  for (const line of lines.slice(1)) {
    const [kind, a, b, c] = line.split('\t');
    if (kind === 'action') graph.alphabet.push(decode(a));
    if (kind !== 'edge') continue;
    const to = Number(c);
    if (to < 0 && graph.errorId === undefined) {
      graph.errorId = graph.states.length;
      graph.states.push({ id: graph.errorId, kind: 'error' });
    }
    graph.transitions.push({ from: Number(a), action: decode(b), to: to < 0 ? graph.errorId : to });
  }
  return graph;
}

function publicGraph(graph) {
  // Constraint automata in classic LTSA retain implementation-only alphabet entries.
  const internal = action => action === '*' || action === '@C' || action.endsWith('.*') || action.endsWith('.@C');
  const edges = graph.transitions.filter(edge => !internal(edge.action));
  const reached = new Set([graph.initial]);
  for (let index = 0; index < reached.size; index++) {
    const from = [...reached][index];
    for (const edge of edges) if (edge.from === from) reached.add(edge.to);
  }
  const ids = new Map([...reached].sort((a, b) => a - b).map((id, index) => [id, index]));
  return {
    initial: ids.get(graph.initial),
    states: [...ids].map(([old, id]) => ({ id, kind: graph.states[old].kind })),
    alphabet: graph.alphabet.filter(action => !internal(action)),
    transitions: edges.filter(edge => reached.has(edge.from) && reached.has(edge.to))
      .map(edge => ({ from: ids.get(edge.from), action: edge.action, to: ids.get(edge.to) })),
  };
}

function compare(left, right) {
  if (left.states.length !== right.states.length) return `state count: Java ${left.states.length}, TS ${right.states.length}`;
  if (left.transitions.length !== right.transitions.length) return `transition count: Java ${left.transitions.length}, TS ${right.transitions.length}`;
  const alphabet = graph => JSON.stringify([...graph.alphabet].sort());
  if (alphabet(left) !== alphabet(right)) {
    const difference = (a, b) => a.alphabet.filter(label => !b.alphabet.includes(label));
    return `alphabet differs (Java-only ${JSON.stringify(difference(left, right))}, TS-only ${JSON.stringify(difference(right, left))})`;
  }

  // Refine a joint partition over action-labelled successors; state numbers do not matter.
  const states = [];
  for (const graph of [left, right]) {
    const offset = states.length;
    for (const { kind } of graph.states) states.push({ kind, edges: [] });
    for (const { from, action, to } of graph.transitions) states[offset + from].edges.push([action, offset + to]);
  }
  let colors = states.map(({ kind }) => ['normal', 'end', 'error'].indexOf(kind));
  let count = new Set(colors).size;
  while (true) {
    const signatures = new Map();
    colors = states.map(({ edges }, id) => {
      const steps = [...new Set(edges.map(([action, to]) => JSON.stringify([action, colors[to]])))].sort();
      const signature = JSON.stringify([colors[id], steps]);
      if (!signatures.has(signature)) signatures.set(signature, signatures.size);
      return signatures.get(signature);
    });
    if (colors[left.initial] !== colors[left.states.length + right.initial]) return 'initial states are not strongly bisimilar';
    if (count === signatures.size) return;
    count = signatures.size;
  }
}

function validateWitness(graph, prefix, cycle = []) {
  const edges = new Set(graph.transitions.map(({ from, action, to }) => JSON.stringify([from, action, to])));
  let state = graph.initial;
  for (const { from, action, to } of [...prefix, ...cycle]) {
    if (from !== state || !edges.has(JSON.stringify([from, action, to]))) return 'witness contains an invalid transition';
    state = to;
  }
  if (cycle.length && state !== cycle[0].from) return 'cycle does not return to its starting state';
}

function validatePublicCertificate(graph, witness) {
  const valid = validateCertificate(graph, witness);
  return valid.ok ? undefined : valid.diagnostics.map(diagnostic => diagnostic.message).join('; ');
}

function compareCheck(output, result, operation) {
  if (operation === 'safety') {
    const expected = output.includes('Trace to DEADLOCK') ? 'deadlock'
      : /property violation/i.test(output) ? 'error' : output.includes('No deadlocks/errors') ? 'safe' : undefined;
    const actual = checkSafety(result.lts);
    if (!expected) return `unexpected Java safety output: ${output.trim()}`;
    const actualKind = actual.kind === 'satisfied' ? 'safe' : actual.kind === 'violation' ? actual.failure : actual.kind;
    if (actualKind !== expected) return `Java safety: ${expected}, TS: ${actualKind}`;
    if (actual.kind === 'violation') {
      const length = output.split('\n').filter(line => line.startsWith('\t')).length;
      if (actual.witness.prefix.length !== length) return `shortest trace length: Java ${length}, TS ${actual.witness.prefix.length}`;
      return validatePublicCertificate(result.lts, actual.witness) ?? validateWitness(result.lts, actual.witness.prefix);
    }
    return;
  }
  if (operation === 'progress') {
    const expected = [...new Set(Array.from(output.matchAll(/^Progress violation: (.+)$/gm), match => match[1].trim().split(/\s+/)).flat())].sort();
    if (!expected.length && !output.includes('No progress violations detected')) return `unexpected Java progress output: ${output.trim()}`;
    const actual = checkProgress(result.model);
    if (actual.kind === 'inconclusive') return actual.diagnostics.map(diagnostic => diagnostic.message).join('; ');
    const obligations = actual.obligations.filter(obligation => obligation.kind === 'violation');
    const names = [...new Set(obligations.map(obligation => obligation.property))].sort();
    if (JSON.stringify(names) !== JSON.stringify(expected)) return `Java progress violations: ${expected}, TS: ${names}`;
    for (const witness of obligations.flatMap(obligation => obligation.witnesses)) {
      const invalid = validatePublicCertificate(result.lts, witness) ?? validateWitness(result.lts, witness.prefix, witness.cycle);
      if (invalid) return invalid;
    }
    return;
  }
  const name = operation.slice(operation.indexOf(':') + 1);
  const expected = /^(?:No LTL Property violations|No deadlocks\/errors)/im.test(output) ? 'satisfied'
    : /^(?:Violation of LTL property|Trace to property violation)/im.test(output) ? 'violation' : undefined;
  const actual = checkAssertion(result.model, name, { fairChoice: !operation.startsWith('ltl-unfair:') });
  if (!expected) return `unexpected Java LTL output: ${output.trim()}`;
  if (actual.kind !== expected) return `Java LTL: ${expected}, TS: ${actual.kind}`;
  if (actual.kind === 'violation') {
    return validatePublicCertificate(result.lts, actual.witness) ?? validateWitness(result.lts, actual.witness.prefix, actual.witness.cycle);
  }
}

function describe(diagnostics = []) {
  return diagnostics.map(({ code, construct, message, span }) =>
    `${code ?? 'diagnostic'}${construct ? ` ${construct}` : ''}: ${message} (${span ? `${span.offset}+${span.length}` : 'operation'})`).join('; ');
}

function graphEvidence(graph) {
  return {
    states: graph.states.length,
    transitions: graph.transitions.length,
    alphabet: [...graph.alphabet].sort(),
  };
}

function referenceEvidence(expected, output) {
  const evidence = { outputSha256: sha256(output) };
  if ('error' in expected) return { ...evidence, kind: 'error', message: expected.error };
  if ('limit' in expected) return { ...evidence, kind: 'limit', message: expected.limit };
  if ('check' in expected) return { ...evidence, kind: 'check', output: expected.check };
  return { ...evidence, kind: 'graph', ...graphEvidence(expected) };
}

function referenceObservation(entry, container, java, invocation) {
  const mapped = entry.corpus === 'guided' ? `/guided/${entry.fixture.name}/model.fsp`
    : entry.mtsa ? `/mtsa/${portable(relative(mtsaCache, entry.path))}`
      : `/ltsa/${portable(relative(cached, entry.path))}`;
  const requested = `${useDocker ? mapped : entry.path}\t${entry.target}\t${entry.operation}\n`;
  const containerName = useDocker ? `ltsa-compat-${process.pid}-${invocation}` : undefined;
  const command = useDocker ? 'docker' : java[0];
  const args = useDocker
    ? [...container, '--name', containerName, '-i', javaImage, ...java]
    : java.slice(1);
  const started = Date.now();
  const result = invoke(command, args, { input: requested, timeout: caseTimeoutMs, killSignal: 'SIGKILL' });
  const processEvidence = {
    invocation, freshJvm: true, timeoutMs: caseTimeoutMs, durationMs: Date.now() - started,
    pid: result.pid ?? null, exitStatus: result.status, signal: result.signal,
  };
  if (result.error?.code === 'ETIMEDOUT' && containerName) {
    invoke('docker', ['rm', '--force', containerName], { timeout: 10_000 });
  }
  if (result.error || result.status !== 0) {
    return { process: processEvidence, outcome: 'reference_error', detail: processFailure(command, result) };
  }
  try {
    const blocks = result.stdout.trimEnd().split(/^done\s*$/m)
      .map(block => block.trim().split('\n')).filter(block => block[0]);
    if (blocks.length !== 1) throw new Error(`Java returned ${blocks.length} responses for one case`);
    const expected = graphFromReference(blocks[0]);
    return { process: processEvidence, expected, evidence: referenceEvidence(expected, result.stdout) };
  } catch (error) {
    return { process: processEvidence, outcome: 'reference_error', detail: `Invalid Java reference protocol: ${error.message}` };
  }
}

function evaluate(entry, expected, source) {
  const declaredLimit = expectedReferenceLimits.find(declaration => sameFixture(declaration, entry));
  if ('limit' in expected) {
    if (declaredLimit && sameIdentity(declaredLimit, entry)) {
      return { outcome: 'expected_extended_resource_limit', detail: expected.limit };
    }
    return { outcome: 'unclassified_failure', detail: `Unexpected reference limit: ${expected.limit}` };
  }
  if (declaredLimit && !sameIdentity(declaredLimit, entry)) {
    return { outcome: 'unclassified_failure', detail: 'Predeclared extended-limit source or target identity changed' };
  }
  const difference = deliberateDifferences.find(declaration => sameFixture(declaration, entry));
  if (difference && !sameIdentity(difference, entry)) {
    return { outcome: 'semantic_mismatch', detail: 'Deliberate-difference source or target identity changed' };
  }

  const result = compile(source, entry.target, entry.fixture?.files ? {
    autResolver: filename => entry.fixture.files[filename],
  } : undefined);
  const typeScript = {
    diagnostics: result.diagnostics ?? result.composition?.diagnostics ?? [],
    warnings: result.warnings ?? [],
  };
  if (result.lts) Object.assign(typeScript, graphEvidence(result.lts));
  if (difference) {
    if (!result.ok || !result.lts || !expected.states) {
      return { outcome: 'semantic_mismatch', typeScript, detail: `Deliberate-difference observation is unavailable: ${describe(typeScript.diagnostics) || 'no graph'}` };
    }
    const countsMatch = expected.states.length === difference.javaStates
      && expected.transitions.length === difference.javaTransitions
      && result.lts.states.length === difference.typeScriptStates
      && result.lts.transitions.length === difference.typeScriptTransitions;
    return countsMatch
      ? { outcome: 'deliberate_semantic_difference', typeScript, detail: difference.reason }
      : {
        outcome: 'semantic_mismatch', typeScript,
        detail: `Deliberate-difference graph counts changed (Java ${expected.states.length}/${expected.transitions.length}, TS ${result.lts.states.length}/${result.lts.transitions.length}; pinned ${difference.javaStates}/${difference.javaTransitions}, ${difference.typeScriptStates}/${difference.typeScriptTransitions})`,
      };
  }

  if (entry.fixture?.expectedReferenceError) {
    if (!('error' in expected)) {
      return { outcome: 'semantic_mismatch', typeScript, detail: 'Java accepted a fixture predeclared to reject compilation' };
    }
    if (result.ok) {
      return { outcome: 'semantic_mismatch', typeScript, detail: 'TypeScript accepted a fixture rejected by Java' };
    }
    return {
      outcome: 'semantic_match', typeScript,
      detail: 'Java and TypeScript rejected the predeclared invalid fixture',
    };
  }
  if ('error' in expected) {
    return { outcome: 'reference_error', typeScript, detail: expected.error };
  }

  if (!result.ok && result.diagnostics?.some(diagnostic => diagnostic.code === 'unsupported-construct')) {
    const diagnostic = result.diagnostics.length === 1 ? result.diagnostics[0] : undefined;
    const declaration = diagnostic && expectedUnsupported.find(candidate => sameIdentity(candidate, entry)
      && candidate.construct === diagnostic.construct
      && candidate.span?.offset === diagnostic.span?.offset
      && candidate.span?.length === diagnostic.span?.length);
    return {
      outcome: declaration ? 'expected_unsupported' : 'unexpected_unsupported',
      typeScript, detail: describe(result.diagnostics),
    };
  }

  let problem;
  if (!result.ok) problem = describe(result.diagnostics);
  else if (!result.lts) problem = `TypeScript produced no composed graph: ${describe(typeScript.diagnostics) || 'composition inconclusive'}`;
  else if (['safety', 'progress'].includes(entry.operation) || entry.operation.startsWith('ltl:') || entry.operation.startsWith('ltl-unfair:')) {
    problem = 'check' in expected ? compareCheck(expected.check, result, entry.operation)
      : 'Java returned a graph for a verification operation';
  } else if ('check' in expected) problem = 'Java returned a verification result for a graph operation';
  else if (entry.operation === 'minimize') {
    const minimized = minimize(result.lts);
    if (minimized.ok) {
      Object.assign(typeScript, graphEvidence(minimized.value));
      problem = compare(expected, minimized.value);
    } else {
      typeScript.diagnostics = minimized.diagnostics;
      problem = describe(minimized.diagnostics);
    }
  } else problem = entry.corpus === 'guided'
    ? compare(publicGraph(expected), publicGraph(result.lts))
    : compare(expected, result.lts);
  return problem
    ? { outcome: 'semantic_mismatch', typeScript, detail: problem }
    : { outcome: 'semantic_match', typeScript };
}

function discover(models, guidedRoot) {
  const classic = models.flatMap(model => {
    const uncommented = model.source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
    const composites = [...new Set(Array.from(uncommented.matchAll(/^\s*(?:(?:property|compose|minimal|deterministic)\s+)*\|\|\s*([A-Z]\w*)\s*(?=\(|=)/gm), match => match[1]))];
    const process = uncommented.match(/^\s*(?:(?:property|minimal|deterministic)\s+)*([A-Z]\w*)\s*(?=\(|=)/m)?.[1];
    return (composites.length ? composites : [process ?? basename(model.path, '.lts')])
      .map(target => makeEntry({ ...model, target }));
  });
  const mtsa = mtsaEntries();
  const deep = operations.map(([name, target, operation]) => {
    const model = models.find(candidate => candidate.name === name);
    if (!model) throw new Error(`Missing deep-operation source ${name}`);
    return makeEntry({ ...model, target, operation });
  });
  const guided = guidedEntries(guidedRoot);
  const entries = [...classic, ...mtsa, ...deep, ...guided];
  const counts = {
    classicFiles: models.length,
    classicTargets: classic.length,
    mtsaFiles: mtsaCases.length,
    mtsaTargets: mtsa.length,
    deepOperations: deep.length,
    guidedFiles: guided.length,
    guidedTargets: guided.length,
    comparisons: entries.length,
  };
  for (const [key, expected] of Object.entries(baseline)) {
    if (counts[key] !== expected) throw new Error(`Compatibility census ${key}: discovered ${counts[key]}, baseline ${expected}`);
  }
  if (new Set(entries.map(entry => entry.targetSha256)).size !== entries.length) {
    throw new Error('Compatibility census contains duplicate source/target/operation identities');
  }
  for (const declaration of [...expectedReferenceLimits, ...deliberateDifferences, ...expectedUnsupported]) {
    if (entries.filter(entry => sameFixture(declaration, entry)).length !== 1) {
      throw new Error(`Predeclared identity is missing or ambiguous: ${declaration.name}:${declaration.target} (${declaration.operation})`);
    }
  }
  return { classic, mtsa, deep, guided, entries, counts };
}

function sourceManifest(census) {
  const classic = census.classic.reduce((files, entry) => {
    if (!files.has(entry.name)) files.set(entry.name, {
      name: entry.name, corpus: 'classic', sourceSha256: entry.sourceSha256, sourceVerified: true,
      targets: [], operations: [],
    });
    files.get(entry.name).targets.push({ target: entry.target, targetSha256: entry.targetSha256 });
    return files;
  }, new Map());
  for (const entry of census.deep) {
    classic.get(entry.name).operations.push({
      target: entry.target, operation: entry.operation, targetSha256: entry.targetSha256,
    });
  }
  const mtsa = mtsaCases.map(([name, sourceSha256]) => {
    const entries = census.mtsa.filter(entry => entry.name === `MTSA/${name}`);
    return {
      name: `MTSA/${name}`, corpus: 'mtsa', sourceSha256,
      sourceVerified: entries.some(entry => entry.sourceVerified),
      targets: entries.map(entry => ({ target: entry.target, targetSha256: entry.targetSha256 })),
      operations: [],
    };
  });
  const guided = census.guided.map(entry => ({
    name: entry.name, corpus: 'guided', sourceSha256: entry.sourceSha256, sourceVerified: true,
    sourceMaterialized: Boolean(entry.sourceMaterialized),
    relatedFiles: Object.entries(entry.fixture.files ?? {}).map(([name, contents]) => ({
      name, sha256: sha256(contents),
    })),
    expectedReferenceError: Boolean(entry.fixture.expectedReferenceError),
    targets: [{ target: entry.target, targetSha256: entry.targetSha256 }],
    operations: [],
  }));
  return [...classic.values(), ...mtsa, ...guided];
}

function writeReport(report) {
  mkdirSync(dirname(reportPath), { recursive: true });
  const temporary = `${reportPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(temporary, reportPath);
}

function main() {
  const ltsaJar = join(cached, 'ltsa.jar');
  try {
    readFileSync(ltsaJar);
  } catch (error) {
    if (error.code !== 'ENOENT' || process.env.LTSA_REFERENCE_DIR) throw error;
    run('git', ['clone', 'https://github.com/yylonly/LTSA.git', cached]);
    run('git', ['-C', cached, 'checkout', '--detach', revision]);
  }
  if (sha256(readFileSync(ltsaJar)) !== checksum) throw new Error(`Unexpected SHA-256 for ${ltsaJar}`);

  const chapterExamples = join(cached, 'Chapter_examples');
  const models = [...examples(chapterExamples)].sort().map(path => {
    const source = readFileSync(path, 'latin1');
    return {
      path, source, sourceSha256: sha256(source, 'latin1'),
      name: portable(relative(chapterExamples, path)), corpus: 'classic', mtsa: false,
    };
  });
  const temporary = mkdtempSync(join(tmpdir(), 'ltsa-reference-'));
  const classes = join(temporary, 'classes');
  const guidedRoot = join(temporary, 'guided');
  try {
    const census = discover(models, guidedRoot);
    const entries = census.entries.filter(entry => matchesFilter(entry.name)
      && (!targetFilter || entry.target === targetFilter));
    if (!entries.length) throw new Error('No discovered targets match the requested filters');
    const filtered = Boolean(filter || targetFilter);
    mkdirSync(classes, { recursive: true });
    mkdirSync(guidedRoot, { recursive: true });

    const selectedMtsa = entries.some(entry => entry.mtsa);
    const selectedGuided = entries.some(entry => entry.corpus === 'guided');
    // Docker creates a missing bind-mount source as root. Create it as the runner first so
    // materializeSource can download the hash-pinned MTSA fixtures on a clean checkout.
    if (selectedMtsa) mkdirSync(mtsaCache, { recursive: true });
    const container = ['run', '--rm', '--network=none', '--user', `${process.getuid()}:${process.getgid()}`,
      '-v', `${cached}:/ltsa:ro`, '-v', `${classes}:/classes`, '-v', `${referenceDir}:/bridge:ro`];
    if (selectedMtsa) container.push('-v', `${mtsaCache}:/mtsa:ro`);
    if (selectedGuided) container.push('-v', `${guidedRoot}:/guided:ro`);
    const jar = useDocker ? '/ltsa/ltsa.jar' : ltsaJar;
    const javaClasses = useDocker ? '/classes' : classes;
    const bridge = useDocker ? '/bridge/Reference.java' : join(referenceDir, 'Reference.java');
    if (useDocker) run('docker', [...container, javaImage, 'javac', '-cp', jar, '-d', javaClasses, bridge]);
    else run('javac', ['-cp', jar, '-d', javaClasses, bridge]);

    let dockerImage = null;
    if (useDocker) {
      const [inspected] = JSON.parse(run('docker', ['image', 'inspect', javaImage]));
      if (!inspected.RepoDigests?.includes(javaRepoDigest)) {
        throw new Error(`Docker image RepoDigests does not contain ${javaRepoDigest}`);
      }
      dockerImage = {
        tag: javaImageTag, reference: javaImage, digest: javaImageDigest,
        id: inspected.Id, repoDigests: inspected.RepoDigests,
      };
    }
    const java = ['java', `-Xmx${heap}`, `-Dltsa.reference.stateLimit=${stateLimit}`,
      `-Dltsa.reference.transitionLimit=${transitionLimit}`, '-cp', `${jar}:${javaClasses}`, 'lts.Reference'];
    const javaVersion = useDocker
      ? runtimeVersion('docker', [...container, javaImage, 'java', '-version'])
      : runtimeVersion('java', ['-version']);
    const records = [];
    for (const [index, entry] of entries.entries()) {
      const started = Date.now();
      const declaredLimit = expectedReferenceLimits.find(declaration => sameFixture(declaration, entry));
      const record = {
        name: entry.name, corpus: entry.corpus, target: entry.target, operation: entry.operation,
        scope: declaredLimit?.scope ?? (entry.corpus === 'guided' ? 'release-core' : 'baseline'),
        sourceSha256: entry.sourceSha256, targetSha256: entry.targetSha256,
        normalization: entry.corpus === 'guided' ? 'classic-public-graph' : null,
        outcome: 'unclassified_failure', detail: null,
      };
      try {
        const source = materializeSource(entry);
        const observation = referenceObservation(entry, container, java, index + 1);
        record.reference = observation.process;
        if (observation.evidence) Object.assign(record.reference, observation.evidence);
        if (observation.outcome) {
          record.outcome = observation.outcome;
          record.detail = observation.detail;
        } else if ('error' in observation.expected && !entry.fixture?.expectedReferenceError) {
          record.outcome = 'reference_error';
          record.detail = observation.expected.error;
        } else {
          Object.assign(record, evaluate(entry, observation.expected, source));
        }
      } catch (error) {
        record.outcome = 'unclassified_failure';
        record.detail = error.stack ?? error.message ?? String(error);
      }
      record.durationMs = Date.now() - started;
      records.push(record);
      if (record.outcome !== 'semantic_match') {
        console.log(`${record.outcome.toUpperCase()} ${entry.name}:${entry.target} (${entry.operation}) — ${record.detail ?? 'no detail'}`);
      }
    }

    const outcomes = Object.fromEntries(outcomeNames.map(name => [name, 0]));
    for (const record of records) {
      if (!(record.outcome in outcomes)) throw new Error(`Invalid outcome ${record.outcome}`);
      outcomes[record.outcome]++;
    }
    if (records.length !== entries.length || Object.values(outcomes).reduce((sum, count) => sum + count, 0) !== entries.length) {
      throw new Error('Compatibility entries do not have exactly one classified outcome');
    }
    const failures = Object.entries(outcomes).filter(([name]) => failureOutcomes.has(name))
      .reduce((sum, [, count]) => sum + count, 0);
    const report = {
      schema: 'ltsa-compatibility-v1',
      generatedAt: new Date().toISOString(),
      ok: failures === 0,
      strict: true,
      completeCensus: !filtered,
      filters: { source: process.argv[2] ?? null, target: targetFilter ?? null },
      environment: {
        node: process.version, platform: process.platform, architecture: process.arch, osRelease: release(),
        oracleMode: useDocker ? 'docker' : 'local-jdk', javaVersion, dockerImage,
        classicRevision: revision, classicJarSha256: checksum, mtsaRevision,
        stateLimit, transitionLimit, heap, caseTimeoutMs, freshJvmPerFixture: true,
      },
      counts: {
        discovered: census.counts,
        selected: entries.length,
        referenceInvocations: records.filter(record => record.reference?.freshJvm).length,
        outcomes,
        failures,
      },
      predeclared: {
        expectedReferenceLimits, expectedUnsupported, deliberateDifferences,
        expectedReferenceErrors: census.guided.filter(entry => entry.fixture.expectedReferenceError).map(entry => ({
          name: entry.name, target: entry.target, operation: entry.operation,
          sourceSha256: entry.sourceSha256, targetSha256: entry.targetSha256,
        })),
      },
      sources: sourceManifest(census),
      entries: records,
    };
    writeReport(report);
    console.log(`${outcomes.semantic_match} semantic matches, ${outcomes.semantic_mismatch} semantic mismatches, ${outcomes.expected_unsupported} expected unsupported, ${outcomes.unexpected_unsupported} unexpected unsupported, ${outcomes.expected_extended_resource_limit} expected extended limits, ${outcomes.deliberate_semantic_difference} deliberate differences, ${outcomes.reference_error} reference errors, ${outcomes.unclassified_failure} unclassified failures (${entries.length} selected; ${census.counts.comparisons} discovered)`);
    console.log(`Compatibility report: ${reportPath}`);
    if (failures) process.exitCode = 1;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export { baseline, deliberateDifferences, expectedReferenceLimits, guidedEntries };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
