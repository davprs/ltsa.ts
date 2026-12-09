import { autocompletion, closeBrackets } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { lintKeymap } from '@codemirror/lint';
import { LSPPlugin, Workspace, languageServerExtensions, type Transport, type WorkspaceFile } from '@codemirror/lsp-client';
import { Compartment, EditorState, Text, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, type Command } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { fspLanguage } from './fsp-mode';
import { semanticTokens } from './semantic-tokens';
import { SynchronizedLSPClient } from './synchronized-client';

export type LanguageStatus = 'starting' | 'ready' | 'restarting' | 'unavailable' | 'disposed';
export interface LanguageWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}
export type LanguageWorkerFactory = () => LanguageWorkerLike;

interface EditorFile extends WorkspaceFile { view: EditorView | null }
class FspWorkspace extends Workspace {
  files: EditorFile[] = [];
  private versions = new Map<string, number>();
  private next(uri: string): number {
    const version = (this.versions.get(uri) ?? -1) + 1;
    this.versions.set(uri, version);
    return version;
  }
  hasUnsyncedChanges(): boolean {
    return this.files.some(file => {
      if (!file.view) return false;
      const changes = LSPPlugin.get(file.view)?.unsyncedChanges;
      return changes ? !changes.empty : false;
    });
  }
  syncFiles() {
    const updates = [];
    for (const file of this.files) {
      if (!file.view) continue;
      const plugin = LSPPlugin.get(file.view);
      const changes = plugin?.unsyncedChanges;
      if (!plugin || !changes || changes.empty) continue;
      updates.push({ file, changes, prevDoc: file.doc });
      file.doc = file.view.state.doc;
      file.version = this.next(file.uri);
      plugin.clear();
    }
    return updates;
  }
  openFile(uri: string, languageId: string, view: EditorView): void {
    if (this.getFile(uri)) throw new Error(`Document '${uri}' is already open`);
    const file: EditorFile = { uri, languageId, version: this.next(uri), doc: view.state.doc, view, getView: () => view };
    this.files.push(file);
    this.client.didOpen(file);
  }
  closeFile(uri: string): void {
    const file = this.getFile(uri) as EditorFile | null;
    if (!file) return;
    this.files = this.files.filter(candidate => candidate !== file);
    this.client.didClose(uri);
  }
  openVirtual(uri: string, source: string): void {
    if (this.getFile(uri)) throw new Error(`Document '${uri}' is already open`);
    const file: EditorFile = {
      uri, languageId: 'fsp', version: this.next(uri), doc: Text.of(source.split('\n')), view: null, getView: () => null,
    };
    this.files.push(file);
    if (this.client.connected) this.client.didOpen(file);
  }
  closeVirtual(uri: string): void { this.closeFile(uri); }
  replaceVirtual(uri: string, edits: readonly TextEdit[]): string {
    const file = this.getFile(uri) as EditorFile | null;
    if (!file || file.view) throw new Error(`Document '${uri}' is not an editable background document`);
    const positioned = edits.map(edit => ({ edit, from: offsetAt(file.doc, edit.range.start), to: offsetAt(file.doc, edit.range.end) }))
      .sort((left, right) => right.from - left.from || right.to - left.to);
    for (const { edit, from, to } of positioned) {
      file.doc = file.doc.replace(from, to, Text.of(edit.newText.split('\n')));
    }
    file.version = this.next(uri);
    this.client.notification('textDocument/didChange', {
      textDocument: { uri, version: file.version }, contentChanges: [{ text: file.doc.toString() }],
    });
    return file.doc.toString();
  }
}

interface Position { readonly line: number; readonly character: number }
interface TextEdit { readonly range: { readonly start: Position; readonly end: Position }; readonly newText: string }
export interface WorkspaceEdit {
  readonly changes?: Readonly<Record<string, readonly TextEdit[]>>;
  readonly documentChanges?: readonly { readonly textDocument: { readonly uri: string; readonly version: number | null }; readonly edits: readonly TextEdit[] }[];
}

function offsetAt(doc: Text, position: Position): number {
  if (!Number.isInteger(position.line) || position.line < 0 || position.line >= doc.lines
    || !Number.isInteger(position.character) || position.character < 0) throw new Error('The server returned an invalid edit position');
  const line = doc.line(position.line + 1);
  if (position.character > line.length) throw new Error('The server returned an invalid UTF-16 edit position');
  return line.from + position.character;
}

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--teal)', fontWeight: '700' },
  { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: tags.string, color: 'var(--amber)' },
  { tag: tags.number, color: 'var(--amber)' },
  { tag: tags.atom, color: 'var(--amber-bright)', fontWeight: '700' },
  { tag: tags.typeName, color: 'var(--teal)' },
  { tag: tags.operator, color: 'var(--muted)' },
]);

export interface EditorControllerOptions {
  parent: HTMLElement;
  uri: string;
  source: string;
  workerFactory: LanguageWorkerFactory;
  onChange(source: string): void;
  onStatus(status: LanguageStatus, detail?: string): void;
}

/** Owns the editor and only the language Worker. Analysis has a separate lifecycle. */
export class EditorController {
  readonly view: EditorView;
  private worker: LanguageWorkerLike | null = null;
  private client: SynchronizedLSPClient | null = null;
  private workspace: FspWorkspace | null = null;
  private readonly lsp = new Compartment();
  private disposed = false;
  private status: LanguageStatus = 'starting';
  private messageHandler: ((event: MessageEvent) => void) | null = null;
  private errorHandler: ((event: ErrorEvent) => void) | null = null;
  private settlePending: (() => void) | null = null;
  private readonly documents = new Map<string, string>();
  private constructor(private readonly options: EditorControllerOptions) {
    const extensions = this.editorExtensions([]);
    this.view = new EditorView({
      parent: options.parent,
      state: EditorState.create({
        doc: options.source,
        extensions: [
          ...extensions,
          this.lsp.of([]),
          EditorView.updateListener.of(update => {
            if (update.docChanged) {
              options.onChange(update.state.doc.toString());
              this.scheduleSync();
            }
          }),
        ],
      }),
    });
  }

  static async create(options: EditorControllerOptions): Promise<EditorController> {
    const controller = new EditorController(options);
    await controller.connectLanguage();
    return controller;
  }

  private editorExtensions(lspExtension: Extension): Extension[] {
    return [
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(), closeBrackets(),
      bracketMatching(), autocompletion(), fspLanguage, syntaxHighlighting(highlight),
      keymap.of([...defaultKeymap, ...historyKeymap, ...lintKeymap]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': 'FSP source editor', 'aria-multiline': 'true' }),
      EditorView.theme({
        '&': { height: '100%', minHeight: '280px', backgroundColor: 'var(--surface)', color: 'var(--ink)', fontSize: '13px' },
        '.cm-content': { fontFamily: 'var(--mono)', padding: '15px 0', caretColor: 'var(--teal)' },
        '.cm-gutters': { backgroundColor: 'var(--paper-low)', color: 'var(--muted)', border: 'none', borderRight: '1px solid var(--line)' },
        '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--paper-low)' },
        '.cm-cursor': { borderLeftColor: 'var(--teal)' },
        '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--teal-soft) !important' },
        '.cm-tooltip': { backgroundColor: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)' },
        '.cm-panels': { backgroundColor: 'var(--paper-low)', color: 'var(--ink)' },
      }),
      lspExtension,
    ];
  }

  private scheduleSync(): void {
    if (!this.disposed) this.client?.noteEdit();
  }

  private setStatus(status: LanguageStatus, detail?: string): void {
    this.status = status;
    this.options.onStatus(status, detail);
  }

  private async connectLanguage(): Promise<void> {
    if (this.disposed) return;
    this.setStatus(this.worker ? 'restarting' : 'starting');
    let worker: LanguageWorkerLike;
    try {
      worker = this.options.workerFactory();
    } catch (error) {
      this.worker = null;
      this.setStatus('unavailable', error instanceof Error ? error.message : String(error));
      return;
    }
    this.worker = worker;
    const handlers = new Set<(value: string) => void>();
    const pending = new Set<string | number>();
    this.messageHandler = event => {
      const serialized = typeof event.data === 'string' ? event.data : JSON.stringify(event.data);
      try {
        const message = JSON.parse(serialized) as { id?: string | number; method?: string };
        if (message.id !== undefined && !message.method) pending.delete(message.id);
      } catch { /* The client reports malformed transport data. */ }
      for (const handler of handlers) handler(serialized);
    };
    this.settlePending = () => {
      for (const id of pending) {
        const response = JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32800, message: 'Request cancelled by language Worker replacement' } });
        for (const handler of handlers) handler(response);
      }
      pending.clear();
    };
    this.errorHandler = event => {
      this.settlePending?.();
      this.setStatus('unavailable', event.message || 'The language Worker failed');
    };
    worker.addEventListener('message', this.messageHandler);
    worker.addEventListener('error', this.errorHandler);
    const transport: Transport = {
      send: message => {
        const value = JSON.parse(message) as { id?: string | number; method?: string };
        if (value.id !== undefined && value.method) pending.add(value.id);
        worker.postMessage(JSON.parse(message));
      },
      subscribe: handler => handlers.add(handler),
      unsubscribe: handler => handlers.delete(handler),
    };
    const client = new SynchronizedLSPClient({
      rootUri: 'file:///workspace/',
      timeout: 10_000,
      workspace: owner => {
        this.workspace = new FspWorkspace(owner);
        return this.workspace;
      },
      extensions: languageServerExtensions(),
      sanitizeHTML: html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<\/?(?:iframe|object|embed|link|meta|style)\b[^>]*>/gi, ''),
    });
    this.client = client;
    try {
      client.connect(transport);
      this.view.dispatch({ effects: this.lsp.reconfigure([client.plugin(this.options.uri, 'fsp'), semanticTokens(this.options.uri)]) });
      await client.initializing;
      if (!this.disposed && this.worker === worker) {
        for (const [uri, source] of this.documents) {
          if (!this.workspace?.getFile(uri)) this.workspace?.openVirtual(uri, source);
        }
        this.setStatus('ready');
      }
    } catch (error) {
      if (!this.disposed && this.worker === worker) {
        this.setStatus('unavailable', error instanceof Error ? error.message : String(error));
      }
    }
  }

  async openDocument(uri: string, source: string): Promise<void> {
    if (!this.workspace || !this.client) throw new Error('The language workspace is unavailable');
    if (this.documents.get(uri) === source && this.workspace.getFile(uri)) return;
    if (this.workspace.getFile(uri)) throw new Error(`Document '${uri}' is already open with different source`);
    this.sync();
    this.workspace.openVirtual(uri, source);
    this.documents.set(uri, source);
  }

  async closeDocument(uri: string): Promise<void> {
    if (uri === this.options.uri) throw new Error('The active document cannot be closed as an import');
    this.workspace?.closeVirtual(uri);
    this.documents.delete(uri);
  }

  sync(): void {
    this.client?.syncNow();
  }

  request<Params, Result>(method: string, params: Params): Promise<Result> {
    if (!this.client) return Promise.reject(new Error('The language server is unavailable'));
    this.sync();
    return this.client.request<Params, Result>(method, params);
  }

  run(command: Command): boolean { this.sync(); return command(this.view); }

  selectRange(range: { start: Position; end: Position }): void {
    const from = offsetAt(this.view.state.doc, range.start);
    const to = offsetAt(this.view.state.doc, range.end);
    this.view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    this.view.focus();
  }

  async codeActions(): Promise<readonly { title: string; kind?: string; edit?: WorkspaceEdit; command?: unknown }[]> {
    const position = LSPPlugin.get(this.view)?.toPosition(this.view.state.selection.main.head)
      ?? { line: 0, character: 0 };
    return this.request('textDocument/codeAction', {
      textDocument: { uri: this.options.uri }, range: { start: position, end: position },
      context: { diagnostics: [], triggerKind: 1 },
    });
  }

  async applyWorkspaceEdit(workspaceEdit: WorkspaceEdit): Promise<void> {
    if (!this.workspace) throw new Error('The language workspace is unavailable');
    const groups: { uri: string; edits: readonly TextEdit[] }[] = [];
    if (workspaceEdit.changes) for (const [uri, edits] of Object.entries(workspaceEdit.changes)) groups.push({ uri, edits });
    for (const change of workspaceEdit.documentChanges ?? []) {
      if (!change || !('textDocument' in change) || !Array.isArray(change.edits)) {
        throw new Error('File-create, file-rename, and file-delete workspace edits are not supported by this local workspace');
      }
      groups.push({ uri: change.textDocument.uri, edits: change.edits });
    }
    // Validate every edit before changing any document, preserving atomicity on malformed responses.
    for (const group of groups) {
      const doc = group.uri === this.options.uri ? this.view.state.doc : this.workspace.getFile(group.uri)?.doc;
      if (!doc) throw new Error(`The edit refers to unopened document '${group.uri}'`);
      for (const edit of group.edits) { offsetAt(doc, edit.range.start); offsetAt(doc, edit.range.end); }
    }
    for (const group of groups) {
      if (group.uri === this.options.uri) {
        const doc = this.view.state.doc;
        const changes = group.edits.map(edit => ({
          from: offsetAt(doc, edit.range.start), to: offsetAt(doc, edit.range.end), insert: edit.newText,
        })).sort((left, right) => left.from - right.from || left.to - right.to);
        this.view.dispatch({ changes });
      } else {
        const source = this.workspace.replaceVirtual(group.uri, group.edits);
        this.documents.set(group.uri, source);
      }
    }
    this.client?.syncNow();
  }

  async restart(): Promise<void> {
    if (this.disposed) return;
    const oldClient = this.client;
    const oldWorker = this.worker;
    this.client = null;
    this.workspace = null;
    this.settlePending?.();
    oldClient?.stopSynchronization();
    oldClient?.disconnect();
    if (oldWorker && this.messageHandler) oldWorker.removeEventListener('message', this.messageHandler);
    if (oldWorker && this.errorHandler) oldWorker.removeEventListener('error', this.errorHandler);
    oldWorker?.terminate();
    this.worker = null;
    this.view.dispatch({ effects: this.lsp.reconfigure([]) });
    await this.connectLanguage();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.setStatus('disposed');
    const client = this.client;
    const worker = this.worker;
    this.disposed = true;
    if (client?.connected) {
      try {
        client.syncNow();
        await Promise.race([
          client.request('shutdown', null).then(() => client.notification('exit', null)),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Language shutdown timed out')), 1_000)),
        ]);
      } catch { /* forced disposal below is the bounded fallback */ }
      this.settlePending?.();
      client.stopSynchronization();
      client.disconnect();
    }
    if (worker && this.messageHandler) worker.removeEventListener('message', this.messageHandler);
    if (worker && this.errorHandler) worker.removeEventListener('error', this.errorHandler);
    worker?.terminate();
    this.client = null;
    this.worker = null;
    this.workspace = null;
    this.view.destroy();
  }
}
