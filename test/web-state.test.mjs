import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkAssertion,
  checkProgress,
  checkSafety,
  compile,
  createAnimationSession,
  determinize,
  minimize,
  validateWitness,
} from '../dist/index.js';
import {
  CURATED_PATH,
  EXAMPLES,
  EXAMPLE_BY_ID,
  getExample,
} from '../web/content/examples.ts';
import {
  DEFAULT_SOURCE_STORAGE_KEY,
  MAX_MODEL_NAME_CHARACTERS,
  MAX_NAMED_MODELS,
  SAVE_STATUS,
  SOURCE_STORAGE_SCHEMA,
  SOURCE_STORAGE_VERSION,
  SourcePersistence,
  exampleProvenanceLabel,
} from '../web/state/source-persistence.ts';

class MemoryStorage {
  constructor(raw = null) {
    this.values = new Map();
    if (raw !== null) this.values.set(DEFAULT_SOURCE_STORAGE_KEY, raw);
    this.setError = null;
    this.getError = null;
    this.quota = null;
    this.attempts = 0;
  }

  getItem(key) {
    if (this.getError) throw this.getError;
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.attempts += 1;
    if (this.setError) throw this.setError;
    if (this.quota !== null && value.length > this.quota) {
      const error = new Error(`Simulated quota ${this.quota}, attempted ${value.length}`);
      error.name = 'QuotaExceededError';
      throw error;
    }
    // Return before mutation on every failure, matching Web Storage atomicity.
    this.values.set(key, value);
  }
}

function adapterOptions(prefix = 'doc') {
  let identity = 0;
  let time = 1000;
  return {
    autoSave: false,
    createId: () => `${prefix}-${++identity}`,
    now: () => ++time,
  };
}

function actions(edges = []) {
  return edges.map(edge => edge.action);
}

function assertFrozen(value) {
  if (typeof value !== 'object' || value === null) return;
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) assertFrozen(child);
}

function rawDocument(envelope, id) {
  return [...envelope.drafts, ...envelope.models].find(document => document.id === id);
}

test('the immutable library contains one validated metadata record for each of nine curated steps', () => {
  assert.equal(CURATED_PATH.length, 9);
  assert.deepEqual(CURATED_PATH.map(example => example.step), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(CURATED_PATH.map(example => example.level), [
    'core', 'core', 'core', 'core', 'core', 'core', 'advanced', 'advanced', 'advanced',
  ]);
  assert.equal(new Set(EXAMPLES.map(example => example.id)).size, EXAMPLES.length);
  assert.equal(EXAMPLE_BY_ID.signal, getExample('signal'));
  assertFrozen(EXAMPLES);
  assertFrozen(CURATED_PATH);
  assertFrozen(EXAMPLE_BY_ID);

  for (const example of EXAMPLES) {
    assert.match(example.id, /^[a-z0-9-]+$/);
    assert.ok(Number.isInteger(example.revision) && example.revision >= 1);
    for (const field of ['title', 'goal', 'source', 'target', 'suggestedExperiment']) {
      assert.equal(typeof example[field], 'string', `${example.id}.${field}`);
      assert.ok(example[field].trim(), `${example.id}.${field} must not be empty`);
    }
    assert.ok(example.expectedResult.summary.trim());
    assert.ok(Array.isArray(example.prerequisites));
    assert.ok(Array.isArray(example.concepts) && example.concepts.length > 0);
    for (const prerequisite of example.prerequisites) assert.ok(getExample(prerequisite), `${example.id}: ${prerequisite}`);
    if (example.nextStep !== null) assert.ok(getExample(example.nextStep), `${example.id}: ${example.nextStep}`);
  }

  for (let index = 0; index < CURATED_PATH.length; index += 1) {
    const example = CURATED_PATH[index];
    assert.deepEqual(example.prerequisites, index ? [CURATED_PATH[index - 1].id] : []);
    assert.equal(example.nextStep, CURATED_PATH[index + 1]?.id ?? null);
  }

  assert.throws(() => { EXAMPLES[0].source = 'tampered'; }, TypeError);
  assert.throws(() => { EXAMPLES[0].prerequisites.push('tampered'); }, TypeError);
  assert.equal(getExample('deadlock').source.includes('property'), false, 'Safety example is STOP / ||, not property / ||');
  assert.match(getExample('deadlock').source, /\+ \{release\}/, 'release is shared and blocked after claim');
  assert.match(getExample('progress').source, /answer -> DECIDE/, 'accepted introductory Progress revision');
  assert.doesNotMatch(getExample('progress').source, /answer -> END/);
});

test('every bundled source compiles and every advertised engine outcome is reproduced', () => {
  for (const example of EXAMPLES) {
    const expected = example.expectedResult;
    const result = compile(example.source, example.target, expected.compileOptions ?? {});
    assert.equal(result.ok, true, `${example.id}: ${JSON.stringify(result)}`);
    assert.equal(result.model.target, example.target, `${example.id} deep-link target`);
    assert.equal(result.model.source, example.source, `${example.id} source identity`);
    assert.equal(result.composition.kind, expected.composition, example.id);
    if (expected.components !== undefined) assert.equal(result.model.components.length, expected.components, `${example.id} components`);

    if (expected.composition === 'inconclusive') {
      assert.equal(result.lts, undefined, `${example.id} has no partial composed graph`);
      assert.ok(result.model.components.length > 0);
    } else {
      assert.ok(result.lts, `${example.id} original graph`);
    }

    if (result.lts) {
      if (expected.states !== undefined) assert.equal(result.lts.states.length, expected.states, `${example.id} states`);
      if (expected.transitions !== undefined) assert.equal(result.lts.transitions.length, expected.transitions, `${example.id} transitions`);

      if (expected.safety) {
        const verdict = checkSafety(result.lts);
        assert.equal(verdict.kind, expected.safety.kind, `${example.id} Safety`);
        if (expected.safety.kind === 'violation') {
          assert.equal(verdict.failure, expected.safety.failure, `${example.id} Safety failure`);
          assert.deepEqual(actions(verdict.witness.prefix), expected.safety.prefix, `${example.id} Safety prefix`);
          assert.deepEqual(actions(verdict.witness.cycle), expected.safety.cycle ?? [], `${example.id} Safety cycle`);
          assert.equal(validateWitness(result.lts, JSON.parse(JSON.stringify(verdict.witness))).ok, true);
        }
      }

      if (expected.transformations) {
        if (expected.transformations.minimizedStates !== undefined) {
          const transformed = minimize(result.lts);
          assert.equal(transformed.ok, true, `${example.id}: ${JSON.stringify(transformed)}`);
          assert.equal(transformed.value.states.length, expected.transformations.minimizedStates, `${example.id} minimized states`);
          assert.equal(transformed.value.transitions.length, expected.transformations.minimizedTransitions, `${example.id} minimized transitions`);
        }
        if (expected.transformations.determinizedStates !== undefined) {
          const transformed = determinize(result.lts);
          assert.equal(transformed.ok, true, `${example.id}: ${JSON.stringify(transformed)}`);
          assert.equal(transformed.value.states.length, expected.transformations.determinizedStates, `${example.id} determinized states`);
          assert.equal(transformed.value.transitions.length, expected.transformations.determinizedTransitions, `${example.id} determinized transitions`);
          const safetyExpectation = expected.transformations.determinizedSafety;
          if (safetyExpectation) {
            const verdict = checkSafety(transformed.value);
            assert.equal(verdict.kind, safetyExpectation.kind);
            if (safetyExpectation.kind === 'violation') {
              assert.equal(verdict.failure, safetyExpectation.failure);
              assert.deepEqual(actions(verdict.witness.prefix), safetyExpectation.prefix);
              assert.deepEqual(actions(verdict.witness.cycle), safetyExpectation.cycle ?? []);
              assert.equal(validateWitness(transformed.value, JSON.parse(JSON.stringify(verdict.witness))).ok, true);
            }
          }
        }
      }
    }

    if (expected.progress) {
      const verdict = checkProgress(result.model);
      const obligation = verdict.obligations.find(candidate => candidate.property === expected.progress.property);
      assert.ok(obligation, `${example.id} Progress obligation`);
      assert.equal(obligation.kind, expected.progress.kind, `${example.id} Progress verdict`);
      if (expected.progress.kind === 'violation') {
        const witness = obligation.witnesses.find(candidate =>
          JSON.stringify(actions(candidate.prefix)) === JSON.stringify(expected.progress.prefix)
          && JSON.stringify(actions(candidate.cycle)) === JSON.stringify(expected.progress.cycle ?? []));
        assert.ok(witness, `${example.id}: expected Progress witness in ${JSON.stringify(obligation)}`);
        if (expected.progress.terminal) assert.equal(witness.terminal.state?.kind, expected.progress.terminal);
        assert.equal(validateWitness(result.lts, JSON.parse(JSON.stringify(witness))).ok, true);
      }
    }

    if (expected.assertion) {
      const verdict = checkAssertion(result.model, expected.assertion.name, { fairChoice: expected.assertion.fairChoice });
      assert.equal(verdict.kind, expected.assertion.kind, `${example.id} assertion`);
      assert.deepEqual(verdict.assumptions, { fairChoice: expected.assertion.fairChoice });
      if (expected.assertion.kind === 'violation') {
        assert.deepEqual(actions(verdict.witness.prefix), expected.assertion.prefix);
        assert.deepEqual(actions(verdict.witness.cycle), expected.assertion.cycle ?? []);
        if (expected.assertion.valuations) assert.deepEqual(verdict.witness.valuations, expected.assertion.valuations);
        assert.equal(validateWitness(result.lts, JSON.parse(JSON.stringify(verdict.witness))).ok, true);
      }
    }

    if (expected.animation) {
      const created = createAnimationSession(result.model);
      assert.equal(created.ok, true, `${example.id}: ${JSON.stringify(created)}`);
      const alternative = created.value.eligibleAlternatives().find(candidate => candidate.action === expected.animation.action);
      assert.ok(alternative, `${example.id}: ${expected.animation.action} remains animatable`);
      assert.deepEqual(alternative.participants, expected.animation.participants);
      assert.equal(created.value.step(alternative.id).ok, true);
    }
  }
});

test('active drafts recover exact UTF-16 source, target, name, settings, and example provenance without analysis data', () => {
  const storage = new MemoryStorage();
  const persistence = new SourcePersistence(storage, adapterOptions('recovery'));
  const example = getExample('signal');
  assert.equal(persistence.openPristine(example).ok, true);
  const source = 'before\r\nemoji 😀 and lone surrogates \ud800 / \udfff\nNUL \u0000 after';
  assert.equal(persistence.updateActive({ source, target: 'CUSTOM_TARGET', name: 'Unsaved 😀 draft' }).ok, true);
  assert.equal(persistence.updateSettings({ theme: 'dark', indentWithTab: false, nested: { speed: 2 } }).ok, true);
  assert.equal(persistence.snapshot().status, SAVE_STATUS.saving);
  assert.equal(persistence.flush().ok, true);
  assert.equal(persistence.snapshot().status, SAVE_STATUS.saved);
  const activeId = persistence.snapshot().active.id;
  const firstRevision = persistence.snapshot().revision;
  assert.ok(firstRevision > 0);

  const recovered = new SourcePersistence(storage, adapterOptions('recovered'));
  const snapshot = recovered.snapshot();
  assert.equal(snapshot.active.source, source);
  assert.equal(snapshot.active.target, 'CUSTOM_TARGET');
  assert.equal(snapshot.active.name, 'Unsaved 😀 draft');
  assert.deepEqual(snapshot.active.example, { id: 'signal', revision: example.revision });
  assert.equal(snapshot.active.modifiedFromExample, true);
  assert.equal(exampleProvenanceLabel(snapshot.active), `Modified from signal (revision ${example.revision})`);
  assert.deepEqual(snapshot.settings, { theme: 'dark', indentWithTab: false, nested: { speed: 2 } });
  assert.equal(snapshot.namedModels.length, 0, 'recovery never requires naming');
  assert.equal(snapshot.revision, firstRevision);
  assert.equal(snapshot.pending, false);
  assertFrozen(snapshot);

  const envelope = JSON.parse(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY));
  assert.equal(envelope.schema, SOURCE_STORAGE_SCHEMA);
  assert.equal(envelope.version, SOURCE_STORAGE_VERSION);
  assert.equal(rawDocument(envelope, activeId).source, source);
  const serialized = storage.getItem(DEFAULT_SOURCE_STORAGE_KEY);
  for (const forbidden of ['compiledModel', 'compiled', 'lts', 'graph', 'witness', 'transitions', 'states']) {
    assert.equal(Object.hasOwn(rawDocument(envelope, activeId), forbidden), false, `generated ${forbidden} is not persisted`);
  }
  assert.equal(serialized.includes('😀'), true, 'non-BMP text survives as an exact JS string');
});

test('example entry requires Resume/Start fresh and reset/copy operations preserve learner ownership', () => {
  const storage = new MemoryStorage();
  const persistence = new SourcePersistence(storage, adapterOptions('choices'));
  const original = getExample('signal');
  persistence.openPristine(original);
  persistence.updateActive({ source: 'LATCH = (learner -> LATCH).' });
  persistence.flush();
  const modified = persistence.snapshot().active;

  const choice = persistence.openExample(original);
  assert.equal(choice.ok, false);
  assert.equal(choice.error.code, 'draft-choice-required');
  assert.equal(persistence.snapshot().active.source, modified.source, 'choice prompt does not overwrite source');

  const updatedExample = { ...original, revision: original.revision + 1, source: 'LATCH = (updated -> END).' };
  assert.equal(persistence.openExample(updatedExample, 'resume').ok, true);
  assert.equal(persistence.snapshot().active.id, modified.id);
  assert.equal(persistence.snapshot().active.source, modified.source, 'example update never overwrites a draft');
  assert.deepEqual(persistence.snapshot().active.example, { id: original.id, revision: original.revision });

  assert.equal(persistence.openPristine(updatedExample).ok, true);
  assert.equal(persistence.snapshot().active.source, updatedExample.source);
  assert.notEqual(persistence.snapshot().active.id, modified.id);
  assert.equal(persistence.draftForExample(original.id).source, modified.source, 'Start fresh retains the modified draft');

  assert.equal(persistence.copyActive().ok, true);
  const independentCopy = persistence.snapshot().active;
  assert.notEqual(independentCopy.id, modified.id);
  assert.equal(persistence.snapshot().drafts.length, 3);

  assert.equal(persistence.resetActiveToExample(original).ok, true);
  assert.equal(persistence.snapshot().active.source, original.source);
  assert.equal(persistence.snapshot().active.target, original.target);
  assert.equal(persistence.snapshot().active.modifiedFromExample, false);
  assert.equal(exampleProvenanceLabel(persistence.snapshot().active), `Example signal (revision ${original.revision})`);

  const mismatch = persistence.resetActiveToExample(getExample('constant'));
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error.code, 'example-mismatch');
  assert.equal(persistence.snapshot().active.source, original.source);
});

test('named saves, Save as copy, and deletion never conflate model identities', () => {
  const storage = new MemoryStorage();
  const persistence = new SourcePersistence(storage, adapterOptions('named'));
  const example = getExample('constant');
  persistence.openPristine(example);
  assert.equal(persistence.saveNamed('Original').ok, true);
  persistence.flush();
  persistence.updateActive({ source: example.source.replace('MAX = 2', 'MAX = 3') });
  persistence.flush();
  const originalId = persistence.snapshot().active.id;

  assert.equal(persistence.saveAsCopy('Copy').ok, true);
  const snapshot = persistence.snapshot();
  assert.equal(snapshot.namedModels.length, 2);
  assert.notEqual(snapshot.active.id, originalId);
  assert.equal(snapshot.namedModels.find(model => model.id === originalId).source.includes('MAX = 3'), true);
  assert.equal(snapshot.active.name, 'Copy');
  assert.equal(snapshot.active.source.includes('MAX = 3'), true);

  persistence.updateActive({ source: 'BROKEN 😀' });
  persistence.flush();
  assert.equal(persistence.deleteNamed('Copy').ok, true);
  assert.equal(persistence.snapshot().active.kind, 'draft');
  assert.equal(persistence.snapshot().active.source, 'BROKEN 😀', 'deleting a named record retains active source as a draft');
  assert.deepEqual(persistence.snapshot().namedModels.map(model => model.name), ['Original']);
  persistence.flush();

  const recovered = new SourcePersistence(storage, adapterOptions('named-recovery'));
  assert.equal(recovered.snapshot().active.source, 'BROKEN 😀');
  assert.equal(recovered.snapshot().namedModels.length, 1);
});

test('multi-tab revisions reject last-write-wins and Save as copy merges the latest stored version', () => {
  const storage = new MemoryStorage();
  const first = new SourcePersistence(storage, adapterOptions('tab-a'));
  first.newDraft({ name: 'Shared', source: 'P = (initial -> P).' });
  first.saveNamed('Shared');
  first.flush();

  const second = new SourcePersistence(storage, adapterOptions('tab-b'));
  assert.equal(second.snapshot().active.source, 'P = (initial -> P).');

  first.updateActive({ source: 'P = (first -> P).' });
  assert.equal(first.flush().ok, true);
  const firstRaw = storage.getItem(DEFAULT_SOURCE_STORAGE_KEY);
  const firstRevision = first.snapshot().revision;

  second.updateActive({ source: 'P = (second -> P).' });
  const conflict = second.flush();
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, 'revision-conflict');
  assert.equal(second.snapshot().status, SAVE_STATUS.conflict);
  assert.equal(second.snapshot().storedRevision, firstRevision);
  assert.equal(second.snapshot().pending, true);
  assert.equal(second.snapshot().active.source, 'P = (second -> P).', 'conflicting source stays in memory');
  assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), firstRaw, 'conflict does not replace another tab');

  const copied = second.saveAsCopy('Second tab copy');
  assert.equal(copied.ok, true, JSON.stringify(copied));
  assert.equal(second.snapshot().status, SAVE_STATUS.saved);
  assert.equal(second.snapshot().active.source, 'P = (second -> P).');
  assert.equal(second.snapshot().namedModels.length, 2);
  assert.equal(second.snapshot().namedModels.find(model => model.name === 'Shared').source, 'P = (first -> P).');

  const refresh = first.refresh();
  assert.equal(refresh.ok, false);
  assert.equal(refresh.error.code, 'revision-conflict');
  assert.equal(first.reloadStored().ok, true);
  assert.equal(first.snapshot().namedModels.length, 2);
  assert.equal(first.snapshot().active.name, 'Second tab copy');
});

test('reload is the explicit destructive conflict alternative', () => {
  const storage = new MemoryStorage();
  const first = new SourcePersistence(storage, adapterOptions('reload-a'));
  first.newDraft({ source: 'one' });
  first.flush();
  const second = new SourcePersistence(storage, adapterOptions('reload-b'));
  first.updateActive({ source: 'stored version' });
  first.flush();
  second.updateActive({ source: 'local version' });
  assert.equal(second.flush().error.code, 'revision-conflict');
  assert.equal(second.reloadStored().ok, true);
  assert.equal(second.snapshot().active.source, 'stored version');
  assert.equal(second.snapshot().pending, false);
  assert.equal(second.snapshot().status, SAVE_STATUS.saved);
});

test('50 named models is an inclusive non-evicting limit and existing saves still work', () => {
  const storage = new MemoryStorage();
  const persistence = new SourcePersistence(storage, adapterOptions('limit'));
  for (let index = 0; index < MAX_NAMED_MODELS; index += 1) {
    persistence.newDraft({ name: `Model ${index}`, source: `P = (a${index} -> P).` });
    const saved = persistence.saveNamed(`Model ${index}`);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(persistence.flush().ok, true);
  }
  assert.equal(persistence.snapshot().namedModels.length, 50);
  const rawAtLimit = storage.getItem(DEFAULT_SOURCE_STORAGE_KEY);

  persistence.newDraft({ name: 'Fifty first', source: 'current source must survive' });
  const rejected = persistence.saveNamed('Fifty first');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'model-limit');
  assert.equal(persistence.snapshot().active.source, 'current source must survive');
  assert.equal(persistence.snapshot().namedModels.length, 50);
  assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), rawAtLimit);

  persistence.openNamed('Model 0');
  persistence.updateActive({ source: 'P = (updated -> P).' });
  assert.equal(persistence.saveNamed('Model 0').ok, true);
  assert.equal(persistence.flush().ok, true);
  assert.equal(persistence.snapshot().namedModels.length, 50);
  assert.equal(persistence.snapshot().namedModels.some(model => model.name === 'Model 49'), true, 'no automatic eviction');
});

test('80 Unicode character names are accepted without splitting UTF-16 and the 81st is rejected', () => {
  const persistence = new SourcePersistence(new MemoryStorage(), adapterOptions('names'));
  persistence.newDraft({ source: '😀\ud800' });
  const acceptedName = '😀'.repeat(MAX_MODEL_NAME_CHARACTERS);
  assert.equal(Array.from(acceptedName).length, 80);
  assert.equal(persistence.saveNamed(acceptedName).ok, true);
  assert.equal(persistence.snapshot().active.name, acceptedName);

  persistence.copyActive();
  const before = persistence.snapshot().active.name;
  const rejected = persistence.saveNamed('x'.repeat(MAX_MODEL_NAME_CHARACTERS + 1));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'name-too-long');
  assert.equal(persistence.snapshot().active.name, before, 'overlong names are rejected, never truncated');
  assert.equal(persistence.saveNamed('   ').error.code, 'invalid-name');
});

test('quota and denial failures are atomic, visible, retryable, and preserve current source', () => {
  for (const kind of ['quota', 'denial']) {
    const storage = new MemoryStorage();
    const persistence = new SourcePersistence(storage, adapterOptions(`failure-${kind}`));
    persistence.newDraft({ name: 'Safe original', source: 'previous source' });
    persistence.saveNamed('Safe original');
    persistence.flush();
    const previousRaw = storage.getItem(DEFAULT_SOURCE_STORAGE_KEY);
    const previousRevision = persistence.snapshot().revision;

    const error = new Error(kind === 'quota' ? 'full' : 'denied');
    if (kind === 'quota') error.name = 'QuotaExceededError';
    storage.setError = error;
    persistence.updateActive({ source: 'new current 😀 source' });
    const failed = persistence.flush();
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, kind === 'quota' ? 'quota-exceeded' : 'storage-denied');
    assert.equal(failed.error.retryable, true);
    assert.match(failed.error.message, /Export source/);
    assert.equal(persistence.snapshot().status, SAVE_STATUS.unavailable);
    assert.equal(persistence.snapshot().pending, true);
    assert.equal(persistence.snapshot().revision, previousRevision);
    assert.equal(persistence.snapshot().active.source, 'new current 😀 source');
    assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), previousRaw, `${kind}: previous save is byte-identical`);

    const recovered = new SourcePersistence(storage, adapterOptions(`failure-recovery-${kind}`));
    assert.equal(recovered.snapshot().active.source, 'previous source');

    storage.setError = null;
    assert.equal(persistence.flush().ok, true);
    assert.equal(persistence.snapshot().status, SAVE_STATUS.saved);
    assert.equal(persistence.snapshot().active.source, 'new current 😀 source');
    assert.equal(persistence.snapshot().revision, previousRevision + 1);
  }
});

test('simulated quota−1 rejects atomically while quota and quota+1 accept the identical aggregate write', () => {
  const initialStorage = new MemoryStorage();
  const initial = new SourcePersistence(initialStorage, adapterOptions('quota-base'));
  initial.newDraft({ name: 'Quota', source: 'before' });
  initial.flush();
  const previousRaw = initialStorage.getItem(DEFAULT_SOURCE_STORAGE_KEY);

  const measuringStorage = new MemoryStorage(previousRaw);
  const measuring = new SourcePersistence(measuringStorage, adapterOptions('quota-measure'));
  measuring.updateActive({ source: 'after 😀 with a larger aggregate envelope' });
  measuring.flush();
  const attemptedRaw = measuringStorage.getItem(DEFAULT_SOURCE_STORAGE_KEY);

  for (const delta of [-1, 0, 1]) {
    const storage = new MemoryStorage(previousRaw);
    storage.quota = attemptedRaw.length + delta;
    const persistence = new SourcePersistence(storage, adapterOptions(`quota-${delta}`));
    persistence.updateActive({ source: 'after 😀 with a larger aggregate envelope' });
    const result = persistence.flush();
    assert.equal(storage.attempts > 0, true);
    if (delta === -1) {
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'quota-exceeded');
      assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), previousRaw);
      assert.equal(persistence.snapshot().active.source, 'after 😀 with a larger aggregate envelope');
    } else {
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), attemptedRaw);
    }
  }
});

test('storage get denial and malformed versions never trigger an implicit overwrite', () => {
  const deniedStorage = new MemoryStorage();
  deniedStorage.getError = new Error('denied read');
  const denied = new SourcePersistence(deniedStorage, adapterOptions('denied-read'));
  assert.equal(denied.snapshot().status, SAVE_STATUS.unavailable);
  denied.newDraft({ source: 'session only source' });
  assert.equal(denied.flush().error.code, 'storage-denied');
  assert.equal(denied.snapshot().active.source, 'session only source');

  for (const raw of ['not json', JSON.stringify({ schema: SOURCE_STORAGE_SCHEMA, version: 99 })]) {
    const storage = new MemoryStorage(raw);
    const persistence = new SourcePersistence(storage, adapterOptions('malformed'));
    assert.equal(persistence.snapshot().status, SAVE_STATUS.unavailable);
    persistence.newDraft({ source: 'do not lose me' });
    assert.equal(persistence.flush().ok, false);
    assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), raw);
    assert.equal(persistence.resetStorage().ok, true, 'only explicit reset replaces malformed storage');
    assert.equal(persistence.snapshot().active, null);
    assert.equal(JSON.parse(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY)).version, SOURCE_STORAGE_VERSION);
  }
});

test('debounce coalesces writes and flush cancels the scheduled save', () => {
  const storage = new MemoryStorage();
  const pending = new Map();
  let timer = 0;
  const scheduler = {
    set(callback) {
      timer += 1;
      pending.set(timer, callback);
      return timer;
    },
    clear(handle) { pending.delete(handle); },
  };
  const persistence = new SourcePersistence(storage, {
    ...adapterOptions('debounce'), autoSave: true, debounceMs: 150, scheduler,
  });
  persistence.newDraft({ source: 'first' });
  persistence.updateActive({ source: 'second' });
  persistence.updateActive({ source: 'third 😀' });
  assert.equal(pending.size, 1, 'each edit replaces the previous debounce');
  assert.equal(storage.getItem(DEFAULT_SOURCE_STORAGE_KEY), null);
  assert.equal(persistence.snapshot().status, SAVE_STATUS.saving);
  const write = pending.values().next().value;
  pending.clear();
  write();
  assert.equal(persistence.snapshot().status, SAVE_STATUS.saved);
  assert.equal(persistence.snapshot().active.source, 'third 😀');
  assert.equal(storage.attempts, 1);

  persistence.updateActive({ source: 'flush now' });
  assert.equal(pending.size, 1);
  persistence.flush();
  assert.equal(pending.size, 0);
  assert.equal(persistence.snapshot().active.source, 'flush now');
  assert.equal(storage.attempts, 2);
  persistence.dispose();
});

test('invalid settings are rejected without damaging source or scheduled persistence', () => {
  const persistence = new SourcePersistence(new MemoryStorage(), adapterOptions('settings'));
  persistence.newDraft({ source: 'current' });
  for (const invalid of [{ speed: Number.NaN }, { callback: () => true }]) {
    const result = persistence.updateSettings(invalid);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'invalid-settings');
    assert.equal(persistence.snapshot().active.source, 'current');
  }
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(persistence.updateSettings(cyclic).error.code, 'invalid-settings');
  assert.equal(persistence.flush().ok, true);
});
