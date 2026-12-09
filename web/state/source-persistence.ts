/**
 * Versioned, source-only persistence for browser localStorage and Node tests.
 *
 * The adapter deliberately knows nothing about compiled models, graphs,
 * witnesses, sessions, or Worker handles. Every write is one atomic Storage
 * setItem of an envelope reconstructed from source-centered records.
 */

export const SOURCE_STORAGE_SCHEMA = 'ltsa.web.sources' as const;
export const SOURCE_STORAGE_VERSION = 1 as const;
export const DEFAULT_SOURCE_STORAGE_KEY = 'ltsa.web.sources.v1';
export const MAX_NAMED_MODELS = 50;
export const MAX_MODEL_NAME_CHARACTERS = 80;
export const DEFAULT_SAVE_DEBOUNCE_MS = 250;

export const SAVE_STATUS = {
  saving: 'Saving',
  saved: 'Saved locally',
  unavailable: 'Local save unavailable',
  conflict: 'Save conflict',
} as const;

export type SaveStatus = typeof SAVE_STATUS[keyof typeof SAVE_STATUS];

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PersistenceScheduler {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

export interface ExampleReference {
  readonly id: string;
  readonly revision: number;
}

export interface BundledExample {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly source: string;
  readonly target: string;
}

export interface SourceDocument {
  readonly id: string;
  readonly kind: 'draft' | 'named';
  readonly source: string;
  /** Empty string means automatic engine target selection. */
  readonly target: string;
  /** Draft names may be empty; persisted named-model names may not. */
  readonly name: string;
  readonly example: ExampleReference | null;
  /** Set by source/target edits, not by merely opening or renaming. */
  readonly modifiedFromExample: boolean;
  readonly updatedAt: number;
}

export interface DraftInput {
  readonly source?: string;
  readonly target?: string;
  readonly name?: string;
  readonly example?: ExampleReference | null;
}

export interface ActiveUpdate {
  readonly source?: string;
  readonly target?: string;
  readonly name?: string;
}

export interface PersistenceError {
  readonly code:
    | 'storage-denied'
    | 'quota-exceeded'
    | 'invalid-envelope'
    | 'unsupported-schema'
    | 'revision-conflict'
    | 'draft-choice-required'
    | 'no-active-document'
    | 'not-found'
    | 'example-mismatch'
    | 'invalid-name'
    | 'name-too-long'
    | 'model-limit'
    | 'invalid-settings';
  readonly message: string;
  readonly retryable: boolean;
}

export interface PersistenceSnapshot {
  readonly status: SaveStatus;
  readonly statusDetail: PersistenceError | null;
  /** Revision on which the in-memory envelope is based. */
  readonly revision: number;
  /** Latest different stored revision observed during a conflict. */
  readonly storedRevision: number | null;
  readonly pending: boolean;
  readonly active: SourceDocument | null;
  readonly drafts: readonly SourceDocument[];
  readonly namedModels: readonly SourceDocument[];
  readonly settings: JsonObject;
}

export type PersistenceResult =
  | { readonly ok: true; readonly snapshot: PersistenceSnapshot }
  | { readonly ok: false; readonly error: PersistenceError; readonly snapshot: PersistenceSnapshot };

interface StoredEnvelope {
  readonly schema: typeof SOURCE_STORAGE_SCHEMA;
  readonly version: typeof SOURCE_STORAGE_VERSION;
  readonly revision: number;
  readonly activeId: string | null;
  readonly drafts: readonly SourceDocument[];
  readonly models: readonly SourceDocument[];
  readonly settings: JsonObject;
}

interface ReadSuccess {
  readonly ok: true;
  readonly raw: string | null;
  readonly envelope: StoredEnvelope;
}

interface ReadFailure {
  readonly ok: false;
  readonly error: PersistenceError;
}

type ReadResult = ReadSuccess | ReadFailure;

export interface SourcePersistenceOptions {
  readonly key?: string;
  readonly debounceMs?: number;
  readonly autoSave?: boolean;
  readonly now?: () => number;
  readonly createId?: () => string;
  readonly scheduler?: PersistenceScheduler;
}

const defaultScheduler: PersistenceScheduler = {
  set(callback, delayMs) {
    return globalThis.setTimeout(callback, delayMs);
  },
  clear(handle) {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

let generatedId = 0;

function defaultId(): string {
  generatedId += 1;
  return `source-${Date.now().toString(36)}-${generatedId.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function jsonValue(value: unknown, ancestors = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (!Array.isArray(value) && !isRecord(value)) return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  const valid = Object.values(value).every(child => jsonValue(child, ancestors));
  ancestors.delete(value);
  return valid;
}

function cloneJson<T extends JsonValue>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneJson) as unknown as T;
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneJson(child as JsonValue)])) as unknown as T;
  }
  return value;
}

function emptyEnvelope(revision = 0): StoredEnvelope {
  return deepFreeze({
    schema: SOURCE_STORAGE_SCHEMA,
    version: SOURCE_STORAGE_VERSION,
    revision,
    activeId: null,
    drafts: [],
    models: [],
    settings: {},
  });
}

function storageError(error: unknown): PersistenceError {
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown } | null;
  const quota = candidate?.name === 'QuotaExceededError' || candidate?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || candidate?.code === 22 || candidate?.code === 1014;
  const detail = typeof candidate?.message === 'string' && candidate.message ? ` (${candidate.message})` : '';
  return quota
    ? {
      code: 'quota-exceeded', retryable: true,
      message: `Browser storage quota is exhausted${detail}. Previous saves are unchanged; current source remains in this tab. Export source to keep it.`,
    }
    : {
      code: 'storage-denied', retryable: true,
      message: `Browser storage is unavailable or denied${detail}. Previous saves are unchanged; current source remains in this tab. Export source to keep it.`,
    };
}

function invalidEnvelope(message: string, code: 'invalid-envelope' | 'unsupported-schema' = 'invalid-envelope'): ReadFailure {
  return {
    ok: false,
    error: {
      code, retryable: false,
      message: `${message} The stored value was not replaced. Reset local storage explicitly or export current source.`,
    },
  };
}

function characterLength(value: string): number {
  return Array.from(value).length;
}

function normalizedName(value: string, allowEmpty = false): { value?: string; error?: PersistenceError } {
  const name = value.trim();
  if (!allowEmpty && !name) {
    return { error: { code: 'invalid-name', retryable: false, message: 'Enter a non-empty model name.' } };
  }
  if (characterLength(name) > MAX_MODEL_NAME_CHARACTERS) {
    return {
      error: {
        code: 'name-too-long', retryable: false,
        message: `Model names are limited to ${MAX_MODEL_NAME_CHARACTERS} Unicode characters; no name was truncated.`,
      },
    };
  }
  return { value: name };
}

function sanitizeExample(value: unknown): ExampleReference | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id
    || !Number.isInteger(value.revision) || (value.revision as number) < 1) return undefined;
  return { id: value.id, revision: value.revision as number };
}

function sanitizeDocument(value: unknown, kind: 'draft' | 'named'): SourceDocument | undefined {
  if (!isRecord(value) || value.kind !== kind || typeof value.id !== 'string' || !value.id
    || typeof value.source !== 'string' || typeof value.target !== 'string' || typeof value.name !== 'string'
    || typeof value.modifiedFromExample !== 'boolean' || !Number.isFinite(value.updatedAt)
    || (value.updatedAt as number) < 0) return undefined;
  const example = sanitizeExample(value.example);
  if (example === undefined) return undefined;
  const name = normalizedName(value.name, kind === 'draft');
  if (name.error || name.value !== value.name) return undefined;
  return {
    id: value.id,
    kind,
    source: value.source,
    target: value.target,
    name: value.name,
    example,
    modifiedFromExample: value.modifiedFromExample,
    updatedAt: value.updatedAt as number,
  };
}

function parseEnvelope(raw: string | null): ReadResult {
  if (raw === null) return { ok: true, raw, envelope: emptyEnvelope() };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalidEnvelope('The local source envelope is malformed JSON.');
  }
  if (!isRecord(value)) return invalidEnvelope('The local source envelope is not an object.');
  if (value.schema !== SOURCE_STORAGE_SCHEMA || value.version !== SOURCE_STORAGE_VERSION) {
    return invalidEnvelope(
      `Unsupported source schema '${String(value.schema)}' version '${String(value.version)}'.`,
      'unsupported-schema',
    );
  }
  if (!Number.isInteger(value.revision) || (value.revision as number) < 0
    || (value.activeId !== null && typeof value.activeId !== 'string')
    || !Array.isArray(value.drafts) || !Array.isArray(value.models)
    || value.models.length > MAX_NAMED_MODELS || !isRecord(value.settings) || !jsonValue(value.settings)) {
    return invalidEnvelope('The local source envelope has invalid revision, document, model-limit, or settings data.');
  }
  const drafts: SourceDocument[] = [];
  const models: SourceDocument[] = [];
  for (const candidate of value.drafts) {
    const document = sanitizeDocument(candidate, 'draft');
    if (!document) return invalidEnvelope('A stored draft is malformed.');
    drafts.push(document);
  }
  for (const candidate of value.models) {
    const document = sanitizeDocument(candidate, 'named');
    if (!document) return invalidEnvelope('A stored named model is malformed.');
    models.push(document);
  }
  const ids = [...drafts, ...models].map(document => document.id);
  const names = models.map(document => document.name);
  if (new Set(ids).size !== ids.length || new Set(names).size !== names.length) {
    return invalidEnvelope('Stored document identities or model names are duplicated.');
  }
  const activeId = value.activeId as string | null;
  if (activeId !== null && !ids.includes(activeId)) return invalidEnvelope('The active document reference is missing.');
  return {
    ok: true,
    raw,
    envelope: deepFreeze({
      schema: SOURCE_STORAGE_SCHEMA,
      version: SOURCE_STORAGE_VERSION,
      revision: value.revision as number,
      activeId,
      drafts,
      models,
      settings: cloneJson(value.settings as JsonObject),
    }),
  };
}

function withRevision(envelope: StoredEnvelope, revision: number): StoredEnvelope {
  return deepFreeze({ ...envelope, revision });
}

function activeDocument(envelope: StoredEnvelope): SourceDocument | null {
  if (envelope.activeId === null) return null;
  return [...envelope.drafts, ...envelope.models].find(document => document.id === envelope.activeId) ?? null;
}

function serializeEnvelope(envelope: StoredEnvelope): string {
  // Explicit fields form a schema boundary: runtime analysis can never leak in.
  return JSON.stringify({
    schema: SOURCE_STORAGE_SCHEMA,
    version: SOURCE_STORAGE_VERSION,
    revision: envelope.revision,
    activeId: envelope.activeId,
    drafts: envelope.drafts.map(document => ({
      id: document.id, kind: document.kind, source: document.source, target: document.target,
      name: document.name, example: document.example, modifiedFromExample: document.modifiedFromExample,
      updatedAt: document.updatedAt,
    })),
    models: envelope.models.map(document => ({
      id: document.id, kind: document.kind, source: document.source, target: document.target,
      name: document.name, example: document.example, modifiedFromExample: document.modifiedFromExample,
      updatedAt: document.updatedAt,
    })),
    settings: envelope.settings,
  });
}

/** A learner-facing label; bundled examples themselves remain immutable. */
export function exampleProvenanceLabel(document: SourceDocument): string | null {
  if (!document.example) return null;
  const prefix = document.modifiedFromExample ? 'Modified from' : 'Example';
  return `${prefix} ${document.example.id} (revision ${document.example.revision})`;
}

export class SourcePersistence {
  private readonly storage: StorageLike;
  private readonly key: string;
  private readonly debounceMs: number;
  private readonly autoSave: boolean;
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly scheduler: PersistenceScheduler;
  private envelope: StoredEnvelope;
  private baseRaw: string | null;
  private pending = false;
  private status: SaveStatus = SAVE_STATUS.saved;
  private statusDetail: PersistenceError | null = null;
  private storedRevision: number | null = null;
  private timer: unknown = null;
  private readonly listeners = new Set<(snapshot: PersistenceSnapshot) => void>();

  constructor(storage: StorageLike, options: SourcePersistenceOptions = {}) {
    this.storage = storage;
    this.key = options.key ?? DEFAULT_SOURCE_STORAGE_KEY;
    this.debounceMs = options.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS;
    this.autoSave = options.autoSave ?? true;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? defaultId;
    this.scheduler = options.scheduler ?? defaultScheduler;
    const initial = this.read();
    if (initial.ok) {
      this.envelope = initial.envelope;
      this.baseRaw = initial.raw;
    } else {
      this.envelope = emptyEnvelope();
      this.baseRaw = null;
      this.status = SAVE_STATUS.unavailable;
      this.statusDetail = initial.error;
    }
  }

  snapshot(): PersistenceSnapshot {
    return deepFreeze({
      status: this.status,
      statusDetail: this.statusDetail,
      revision: this.envelope.revision,
      storedRevision: this.storedRevision,
      pending: this.pending,
      active: activeDocument(this.envelope),
      drafts: this.envelope.drafts,
      namedModels: this.envelope.models,
      settings: this.envelope.settings,
    });
  }

  subscribe(listener: (snapshot: PersistenceSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Latest modified draft for a deep link's explicit Resume/Start fresh choice. */
  draftForExample(exampleId: string): SourceDocument | null {
    return this.envelope.drafts
      .filter(document => document.example?.id === exampleId && document.modifiedFromExample)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;
  }

  newDraft(input: DraftInput = {}): PersistenceResult {
    const name = normalizedName(input.name ?? '', true);
    if (name.error) return this.failure(name.error);
    if (input.example && (!input.example.id || !Number.isInteger(input.example.revision) || input.example.revision < 1)) {
      return this.failure({ code: 'invalid-envelope', retryable: false, message: 'Example provenance is malformed.' });
    }
    const document: SourceDocument = {
      id: this.createId(), kind: 'draft', source: input.source ?? '', target: input.target ?? '',
      name: name.value ?? '', example: input.example ? { ...input.example } : null,
      modifiedFromExample: false, updatedAt: this.now(),
    };
    return this.change({ ...this.envelope, activeId: document.id, drafts: [...this.envelope.drafts, document] });
  }

  openExample(example: BundledExample, choice?: 'resume' | 'fresh'): PersistenceResult {
    const draft = this.draftForExample(example.id);
    if (draft && choice === undefined) {
      return this.failure({
        code: 'draft-choice-required', retryable: false,
        message: 'A modified draft exists. Choose Resume modified draft or Start fresh.',
      });
    }
    if (choice === 'resume') {
      if (!draft) return this.failure({ code: 'not-found', retryable: false, message: 'No modified draft exists for this example.' });
      return this.change({ ...this.envelope, activeId: draft.id });
    }
    return this.newDraft({
      source: example.source, target: example.target, name: example.title,
      example: { id: example.id, revision: example.revision },
    });
  }

  openPristine(example: BundledExample): PersistenceResult {
    return this.openExample(example, 'fresh');
  }

  openDraft(id: string): PersistenceResult {
    if (!this.envelope.drafts.some(document => document.id === id)) return this.notFound('Draft', id);
    return this.change({ ...this.envelope, activeId: id });
  }

  openNamed(name: string): PersistenceResult {
    const model = this.envelope.models.find(document => document.name === name);
    if (!model) return this.notFound('Named model', name);
    return this.change({ ...this.envelope, activeId: model.id });
  }

  closeActive(): PersistenceResult {
    return this.change({ ...this.envelope, activeId: null });
  }

  updateActive(update: ActiveUpdate): PersistenceResult {
    const active = activeDocument(this.envelope);
    if (!active) return this.noActive();
    if (update.source !== undefined && typeof update.source !== 'string'
      || update.target !== undefined && typeof update.target !== 'string'
      || update.name !== undefined && typeof update.name !== 'string') {
      return this.failure({ code: 'invalid-envelope', retryable: false, message: 'Source, target, and name updates must be strings.' });
    }
    let name = active.name;
    if (update.name !== undefined) {
      const checked = normalizedName(update.name, active.kind === 'draft');
      if (checked.error) return this.failure(checked.error);
      name = checked.value ?? '';
      if (active.kind === 'named' && name !== active.name
        && this.envelope.models.some(model => model.id !== active.id && model.name === name)) {
        return this.failure({ code: 'invalid-name', retryable: false, message: `A named model called '${name}' already exists.` });
      }
    }
    const sourceChanged = update.source !== undefined && update.source !== active.source;
    const targetChanged = update.target !== undefined && update.target !== active.target;
    const changed: SourceDocument = {
      ...active, source: update.source ?? active.source, target: update.target ?? active.target, name,
      modifiedFromExample: active.modifiedFromExample || Boolean(active.example && (sourceChanged || targetChanged)),
      updatedAt: this.now(),
    };
    return this.change(this.replaceDocument(changed));
  }

  updateSettings(patch: JsonObject): PersistenceResult {
    if (!isRecord(patch) || !jsonValue(patch)) {
      return this.failure({ code: 'invalid-settings', retryable: false, message: 'Settings must contain only finite JSON values.' });
    }
    const settings = { ...this.envelope.settings, ...cloneJson(patch) } as JsonObject;
    if (!jsonValue(settings)) return this.failure({ code: 'invalid-settings', retryable: false, message: 'Settings are not serializable.' });
    return this.change({ ...this.envelope, settings });
  }

  /** Reset is explicit; an updated bundled revision never overwrites a draft otherwise. */
  resetActiveToExample(example: BundledExample): PersistenceResult {
    const active = activeDocument(this.envelope);
    if (!active) return this.noActive();
    if (active.example?.id !== example.id) {
      return this.failure({
        code: 'example-mismatch', retryable: false,
        message: 'The active document did not originate from this example; reset was not applied.',
      });
    }
    const reset: SourceDocument = {
      ...active, source: example.source, target: example.target,
      name: active.kind === 'draft' ? example.title : active.name,
      example: { id: example.id, revision: example.revision }, modifiedFromExample: false,
      updatedAt: this.now(),
    };
    return this.change(this.replaceDocument(reset));
  }

  /** Independent unnamed copy; the previous active document remains recoverable. */
  copyActive(name?: string): PersistenceResult {
    const active = activeDocument(this.envelope);
    if (!active) return this.noActive();
    const checked = normalizedName(name ?? (active.name ? `${active.name} copy` : ''), true);
    if (checked.error) return this.failure(checked.error);
    const copy: SourceDocument = {
      ...active, id: this.createId(), kind: 'draft', name: checked.value ?? '', updatedAt: this.now(),
    };
    return this.change({ ...this.envelope, activeId: copy.id, drafts: [...this.envelope.drafts, copy] });
  }

  /** Save or intentionally replace a name. The 51st distinct name is never evicted. */
  saveNamed(name: string): PersistenceResult {
    const active = activeDocument(this.envelope);
    if (!active) return this.noActive();
    const checked = normalizedName(name);
    if (checked.error) return this.failure(checked.error);
    const normalized = checked.value!;
    const existing = this.envelope.models.find(model => model.name === normalized && model.id !== active.id);
    if (!existing && active.kind === 'draft' && this.envelope.models.length >= MAX_NAMED_MODELS) {
      return this.modelLimit();
    }
    const named: SourceDocument = { ...active, kind: 'named', name: normalized, updatedAt: this.now() };
    let envelope = active.kind === 'draft'
      ? { ...this.envelope, drafts: this.envelope.drafts.filter(document => document.id !== active.id) }
      : this.envelope;
    const models = envelope.models.filter(model => model.id !== active.id && model.id !== existing?.id);
    envelope = { ...envelope, activeId: named.id, models: [...models, named] };
    return this.change(envelope);
  }

  /**
   * Save current source under a new name without replacing any existing model.
   * During a revision conflict this merges only the copy into the other tab's
   * latest envelope, providing the ADR's non-destructive conflict resolution.
   */
  saveAsCopy(name: string): PersistenceResult {
    const active = activeDocument(this.envelope);
    if (!active) return this.noActive();
    const checked = normalizedName(name);
    if (checked.error) return this.failure(checked.error);
    const normalized = checked.value!;

    const read = this.read();
    if (!read.ok) return this.storageFailure(read.error);
    const different = read.raw !== this.baseRaw;
    const base = different ? read.envelope : this.envelope;
    if (base.models.some(model => model.name === normalized)) {
      return this.failure({ code: 'invalid-name', retryable: false, message: `A named model called '${normalized}' already exists; choose another copy name.` });
    }
    if (base.models.length >= MAX_NAMED_MODELS) return this.modelLimit();
    const copy: SourceDocument = {
      ...active, id: different || active.kind === 'named' ? this.createId() : active.id,
      kind: 'named', name: normalized, updatedAt: this.now(),
    };
    let drafts = base.drafts;
    if (different) {
      // Retain non-conflicting local drafts as well as the other tab's work.
      const remoteIds = new Set([...base.drafts, ...base.models].map(document => document.id));
      drafts = [...base.drafts, ...this.envelope.drafts.filter(document => !remoteIds.has(document.id) && document.id !== active.id)];
    } else {
      drafts = drafts.filter(document => document.id !== active.id);
    }
    const next = withRevision({
      ...base, activeId: copy.id, drafts,
      models: [...base.models.filter(model => model.id !== copy.id), copy],
    }, base.revision + 1);
    return this.write(next, read.raw, different);
  }

  deleteNamed(name: string): PersistenceResult {
    const model = this.envelope.models.find(candidate => candidate.name === name);
    if (!model) return this.notFound('Named model', name);
    let envelope: StoredEnvelope = { ...this.envelope, models: this.envelope.models.filter(candidate => candidate.id !== model.id) };
    if (envelope.activeId === model.id) {
      const retained: SourceDocument = { ...model, kind: 'draft', updatedAt: this.now() };
      envelope = { ...envelope, drafts: [...envelope.drafts, retained] };
    }
    return this.change(envelope);
  }

  deleteDraft(id: string): PersistenceResult {
    if (!this.envelope.drafts.some(document => document.id === id)) return this.notFound('Draft', id);
    const drafts = this.envelope.drafts.filter(document => document.id !== id);
    const activeId = this.envelope.activeId === id
      ? drafts[0]?.id ?? this.envelope.models[0]?.id ?? null
      : this.envelope.activeId;
    return this.change({ ...this.envelope, drafts, activeId });
  }

  /** Flush pending edits now (Ctrl+S); safe to call repeatedly after a debounce. */
  flush(): PersistenceResult {
    this.cancelTimer();
    const read = this.read();
    if (!read.ok) return this.storageFailure(read.error);
    if (read.raw !== this.baseRaw) return this.conflict(read.envelope.revision);
    if (!this.pending) {
      this.status = SAVE_STATUS.saved;
      this.statusDetail = null;
      this.storedRevision = null;
      this.emit();
      return this.success();
    }
    const next = withRevision(this.envelope, this.envelope.revision + 1);
    return this.write(next, read.raw, false);
  }

  /** Detect a storage event without silently replacing this tab's source. */
  refresh(): PersistenceResult {
    const read = this.read();
    if (!read.ok) return this.storageFailure(read.error);
    if (read.raw !== this.baseRaw) return this.conflict(read.envelope.revision);
    this.status = this.pending ? this.status : SAVE_STATUS.saved;
    if (!this.pending) this.statusDetail = null;
    this.emit();
    return this.success();
  }

  /** Explicit conflict resolution: adopt the other version and discard this tab's edits. */
  reloadStored(): PersistenceResult {
    this.cancelTimer();
    const read = this.read();
    if (!read.ok) return this.storageFailure(read.error);
    this.envelope = read.envelope;
    this.baseRaw = read.raw;
    this.pending = false;
    this.status = SAVE_STATUS.saved;
    this.statusDetail = null;
    this.storedRevision = null;
    this.emit();
    return this.success();
  }

  /** Explicit destructive reset of the complete local source library. */
  resetStorage(): PersistenceResult {
    this.cancelTimer();
    const read = this.read();
    if (!read.ok && read.error.code !== 'invalid-envelope' && read.error.code !== 'unsupported-schema') {
      return this.storageFailure(read.error);
    }
    const revision = read.ok ? read.envelope.revision + 1 : this.envelope.revision + 1;
    return this.write(emptyEnvelope(revision), read.ok ? read.raw : null, true);
  }

  dispose(): void {
    this.cancelTimer();
    this.listeners.clear();
  }

  private read(): ReadResult {
    try {
      return parseEnvelope(this.storage.getItem(this.key));
    } catch (error) {
      return { ok: false, error: storageError(error) };
    }
  }

  private replaceDocument(changed: SourceDocument): StoredEnvelope {
    return changed.kind === 'draft'
      ? { ...this.envelope, drafts: this.envelope.drafts.map(document => document.id === changed.id ? changed : document) }
      : { ...this.envelope, models: this.envelope.models.map(document => document.id === changed.id ? changed : document) };
  }

  private change(envelope: StoredEnvelope): PersistenceResult {
    this.envelope = deepFreeze(envelope);
    this.pending = true;
    if (this.status !== SAVE_STATUS.conflict) {
      this.status = SAVE_STATUS.saving;
      this.statusDetail = null;
    }
    this.emit();
    if (this.autoSave) this.scheduleFlush();
    return this.success();
  }

  private scheduleFlush(): void {
    this.cancelTimer();
    this.timer = this.scheduler.set(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    this.scheduler.clear(this.timer);
    this.timer = null;
  }

  private conflict(storedRevision: number): PersistenceResult {
    this.status = SAVE_STATUS.conflict;
    this.storedRevision = storedRevision;
    const error: PersistenceError = {
      code: 'revision-conflict', retryable: true,
      message: 'Another tab changed local source storage. Current source was not overwritten; reload the other version or save this version as a copy.',
    };
    this.statusDetail = error;
    this.emit();
    return this.failure(error, false);
  }

  private write(next: StoredEnvelope, expectedRaw: string | null, allowConflict: boolean): PersistenceResult {
    if (!allowConflict) {
      // Callers normally perform this read already. Keep the guard adjacent to
      // serialization so no code path silently becomes last-write-wins.
      const current = this.read();
      if (!current.ok) return this.storageFailure(current.error);
      if (current.raw !== expectedRaw) return this.conflict(current.envelope.revision);
    }
    const raw = serializeEnvelope(next);
    try {
      this.storage.setItem(this.key, raw);
    } catch (error) {
      return this.storageFailure(storageError(error));
    }
    this.envelope = next;
    this.baseRaw = raw;
    this.pending = false;
    this.status = SAVE_STATUS.saved;
    this.statusDetail = null;
    this.storedRevision = null;
    this.emit();
    return this.success();
  }

  private storageFailure(error: PersistenceError): PersistenceResult {
    this.status = SAVE_STATUS.unavailable;
    this.statusDetail = error;
    this.emit();
    return this.failure(error, false);
  }

  private modelLimit(): PersistenceResult {
    return this.failure({
      code: 'model-limit', retryable: false,
      message: `At most ${MAX_NAMED_MODELS} named models are stored. Delete a model explicitly or update an existing name; no model was evicted.`,
    });
  }

  private noActive(): PersistenceResult {
    return this.failure({ code: 'no-active-document', retryable: false, message: 'There is no active source document.' });
  }

  private notFound(kind: string, identity: string): PersistenceResult {
    return this.failure({ code: 'not-found', retryable: false, message: `${kind} '${identity}' was not found.` });
  }

  private success(): PersistenceResult {
    return { ok: true, snapshot: this.snapshot() };
  }

  private failure(error: PersistenceError, notify = true): PersistenceResult {
    if (notify) this.emit();
    return { ok: false, error, snapshot: this.snapshot() };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}

export function createSourcePersistence(storage: StorageLike, options: SourcePersistenceOptions = {}): SourcePersistence {
  return new SourcePersistence(storage, options);
}
