import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkAssertion, checkProgress, checkSafety, compile, minimize, validateWitness as validateCertificate } from '../../dist/index.js';

const revision = '67aa3f3c0bb9c287282a81c9fc829ef16abe6918';
const checksum = 'de593d4a9feeb358033f3be361ab8fc802ddf205b701553bd862da92b6f32c91';
const mtsaRevision = '12bdb75f3b312573c9aa5a8ec447e72a3185410a';
const mtsaCases = [
  ['Alphabet/lts_alphabet.lts', '8eddb85412d29da1b73fcc9e1ce67b82dc3f2c1fc482312e32e88c877b24887e', ['C']],
  ['Alphabet/lts_alphabet_expand.lts', 'c6a2211faeef446607d5aabd40ba1d6013eeaefbd8743384f82bdeee84662459', ['C']],
  ['Alphabet/lts_alphabet_hiding.lts', 'ec068097dd073e6ee1ce5760b5d19f99da8d5ae58098c49db046e0cc33431696', ['C']],
  ['BisimilarFSP/priorityLabels.lts', '06350158285b66fba99c71c69519daffecb77010458ccf0e094bbe75d3a1c4f0', ['C', 'ExpectedC']],
  ['BisimilarFSP/consumerProducer.lts', '982252d62b401eafcdb56e00da0f10db5a8d90ec3fd166ed7d42984a041c05cc', ['C', 'ExpectedC']],
];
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

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message ?? result.stderr ?? ''}`);
  }
  return result.stdout;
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
  return mtsaCases.filter(([name]) => matchesFilter(`MTSA/${name}`)).flatMap(([name, hash, targets]) => {
    const path = join(mtsaCache, name);
    let bytes;
    try { bytes = readFileSync(path); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      bytes = run('curl', ['--fail', '--silent', '--show-error', '--location', '--max-time', '30',
        `https://raw.githubusercontent.com/tei-lab-univ/MTSA/${mtsaRevision}/maven-root/mtsa/src/test/resources/${name}`], { encoding: 'buffer' });
      if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error(`Unexpected SHA-256 for MTSA/${name}`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error(`Unexpected SHA-256 for MTSA/${name}`);
    return targets.map(target => ({ path, name: `MTSA/${name}`, source: bytes.toString('latin1'), target, mtsa: true }));
  });
}

function graphFromReference(lines) {
  const [status, info, count, end] = lines[0].split('\t');
  const decode = value => Buffer.from(value, 'base64').toString('utf8');
  if (status === 'error') return { error: decode(info) };
  if (status === 'limit') return { limit: decode(info) };
  if (status === 'check') return { check: decode(info) };
  if (status !== 'ok') throw new Error(`Unexpected Java output: ${lines[0]}`);
  const graph = {
    initial: 0,
    states: Array.from({ length: Number(count) }, (_, id) => ({ id, kind: id === Number(end) ? 'end' : 'normal' })),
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

function* batches(items, size) {
  for (let index = 0; index < items.length; index += size) yield items.slice(index, index + size);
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
  if (createHash('sha256').update(readFileSync(ltsaJar)).digest('hex') !== checksum) {
    throw new Error(`Unexpected SHA-256 for ${ltsaJar}`);
  }
  const classes = mkdtempSync(join(tmpdir(), 'ltsa-reference-'));
  try {
    const mtsa = mtsaEntries();
    const container = ['run', '--rm', '--network=none', '--user', `${process.getuid()}:${process.getgid()}`, '-v', `${cached}:/ltsa:ro`, '-v', `${classes}:/classes`, '-v', `${referenceDir}:/bridge:ro`];
    if (mtsa.length) container.push('-v', `${mtsaCache}:/mtsa:ro`);
    const jar = useDocker ? '/ltsa/ltsa.jar' : ltsaJar;
    const javaClasses = useDocker ? '/classes' : classes;
    const bridge = useDocker ? '/bridge/Reference.java' : join(referenceDir, 'Reference.java');
    if (useDocker) run('docker', [...container, 'eclipse-temurin:8-jdk', 'javac', '-cp', jar, '-d', javaClasses, bridge]);
    else run('javac', ['-cp', jar, '-d', javaClasses, bridge]);
    const all = [...examples(join(cached, 'Chapter_examples'))].sort();
    const cases = all.filter(path => matchesFilter(relative(cached, path)));
    if (cases.length === 0 && mtsa.length === 0) throw new Error('No examples match the requested filter');
    const models = cases.map(path => ({ path, source: readFileSync(path, 'latin1') }));
    let entries = models.flatMap(model => {
      const uncommented = model.source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
      const composites = [...new Set(Array.from(uncommented.matchAll(/^\s*(?:(?:property|compose|minimal|deterministic)\s+)*\|\|\s*([A-Z]\w*)\s*(?=\(|=)/gm), match => match[1]))];
      const process = uncommented.match(/^\s*(?:(?:property|minimal|deterministic)\s+)*([A-Z]\w*)\s*(?=\(|=)/m)?.[1];
      const name = relative(join(cached, 'Chapter_examples'), model.path);
      return (composites.length ? composites : [process ?? basename(model.path, '.lts')]).map(target => ({ ...model, name, target }));
    });
    entries.push(...mtsa);
    for (const [name, target, operation] of operations) {
      const model = models.find(({ path }) => relative(join(cached, 'Chapter_examples'), path) === name);
      if (model) entries.push({ ...model, name, target, operation });
    }
    if (targetFilter) entries = entries.filter(({ target }) => target === targetFilter);
    if (!entries.length) throw new Error('No targets match the requested filter');
    const java = ['java', `-Xmx${heap}`, `-Dltsa.reference.stateLimit=${stateLimit}`, `-Dltsa.reference.transitionLimit=${transitionLimit}`, '-cp', `${jar}:${javaClasses}`, 'lts.Reference'];
    let passed = 0;
    let failed = 0;
    let referenceErrors = 0;
    let limited = 0;
    let unsupported = 0;
    for (const batch of batches(entries, 10)) {
      const requested = batch.map(({ path, target, operation = 'graph', mtsa }) => {
        const mapped = mtsa ? `/mtsa/${relative(mtsaCache, path)}` : `/ltsa/${relative(cached, path)}`;
        return `${useDocker ? mapped : path}\t${target}\t${operation}\n`;
      }).join('');
      const options = { input: requested, timeout: 120_000 };
      const output = useDocker
        ? run('docker', [...container, '-i', 'eclipse-temurin:8-jdk', ...java], options)
        : run(java[0], java.slice(1), options);
      const reference = output.trimEnd().split(/^done\s*$/m).map(block => block.trim().split('\n')).filter(block => block[0]);
      if (reference.length !== batch.length) throw new Error(`Java returned ${reference.length} responses for ${batch.length} cases`);
      for (const [index, { name, source, target, operation = 'graph' }] of batch.entries()) {
        const label = `${name}:${target} (${operation})`;
        const expected = graphFromReference(reference[index]);
        if ('limit' in expected) {
          console.log(`REFERENCE LIMIT ${label} — ${expected.limit}`);
          limited++;
          continue;
        }
        if ('error' in expected) {
          console.log(`REFERENCE ERROR ${label} — ${expected.error}`);
          referenceErrors++;
          continue;
        }
        const result = compile(source, target);
        const describe = diagnostics => diagnostics.map(({ message, span }) => `${message} (${span?.offset ?? 'operation'})`).join('; ');
        let problem;
        if (!result.ok && result.diagnostics.length === 1 && result.diagnostics[0].code === 'unsupported-construct') {
          console.log(`EXPECTED UNSUPPORTED ${label} — ${describe(result.diagnostics)}`);
          unsupported++;
          continue;
        }
        if (!result.ok) problem = describe(result.diagnostics);
        else if ('check' in expected) problem = compareCheck(expected.check, result, operation);
        else if (operation === 'minimize') {
          const minimized = minimize(result.lts);
          problem = minimized.ok ? compare(expected, minimized.value) : describe(minimized.diagnostics);
        } else problem = compare(expected, result.lts);
        if (problem) {
          console.error(`FAIL ${label} — ${problem}`);
          failed++;
        } else passed++;
      }
    }
    console.log(`${passed} passed, ${failed} failed, ${unsupported} expected unsupported, ${limited} over budget, ${referenceErrors} reference errors (${entries.length} comparisons)`);
    if (failed || referenceErrors || limited && process.env.LTSA_STRICT === '1') process.exitCode = 1;
  } finally {
    rmSync(classes, { recursive: true, force: true });
  }
}

main();
