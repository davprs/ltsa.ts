import { LSPPlugin, type LSPClient } from '@codemirror/lsp-client';
import { StateEffect, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

const refresh = StateEffect.define<null>();
const tokenClasses: Record<string, string> = {
  keyword: 'keyword', type: 'type', class: 'type', function: 'function', method: 'function',
  variable: 'variable', parameter: 'parameter', property: 'property', number: 'number', string: 'string',
  comment: 'comment', operator: 'operator', namespace: 'namespace', enumMember: 'constant', macro: 'macro',
};

function offsetAt(doc: Text, line: number, character: number): number | null {
  if (line < 0 || line >= doc.lines || character < 0) return null;
  const value = doc.line(line + 1);
  return character <= value.length ? value.from + character : null;
}

/** Full semantic-token requests are presentation-only and never participate in graph analysis. */
export function semanticTokens(uri: string) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet = Decoration.none;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private params: { textDocument: { uri: string } } | null = null;
    private disposed = false;
    constructor(private readonly view: EditorView) { this.schedule(); }
    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.cancel();
        this.schedule();
      }
      if (update.transactions.some(transaction => transaction.effects.some(effect => effect.is(refresh)))) {
        // The asynchronous response has already replaced this plugin's decoration set.
      }
    }
    private cancel(): void {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (this.params) LSPPlugin.get(this.view)?.client.cancelRequest(this.params);
      this.params = null;
    }
    private schedule(): void {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.timer = null; void this.request(); }, 180);
    }
    private async request(): Promise<void> {
      if (this.disposed) return;
      const plugin = LSPPlugin.get(this.view);
      const client = plugin?.client;
      if (!client?.serverCapabilities || !('semanticTokensProvider' in client.serverCapabilities)) return;
      const provider = client.serverCapabilities.semanticTokensProvider;
      if (!provider || !provider.full) return;
      const doc = this.view.state.doc;
      const params = { textDocument: { uri } };
      this.params = params;
      client.sync();
      try {
        const response = await client.request<typeof params, { data: number[] } | null>('textDocument/semanticTokens/full', params);
        if (this.disposed || this.params !== params || this.view.state.doc !== doc || !response) return;
        this.decorations = decorate(doc, response.data, client, uri);
        this.view.dispatch({ effects: refresh.of(null) });
      } catch {
        // A cancelled/stale presentation request leaves lightweight syntax highlighting intact.
      } finally {
        if (this.params === params) this.params = null;
      }
    }
    destroy(): void { this.disposed = true; this.cancel(); }
  }, { decorations: plugin => plugin.decorations });
}

function decorate(doc: Text, data: readonly number[], client: LSPClient, _uri: string): DecorationSet {
  const legend = (client.serverCapabilities?.semanticTokensProvider as { legend?: { tokenTypes?: string[]; tokenModifiers?: string[] } } | undefined)?.legend;
  const types = legend?.tokenTypes ?? [];
  const modifiers = legend?.tokenModifiers ?? [];
  const marks = [];
  let line = 0;
  let character = 0;
  for (let index = 0; index + 4 < data.length; index += 5) {
    line += data[index];
    character = data[index] === 0 ? character + data[index + 1] : data[index + 1];
    const from = offsetAt(doc, line, character);
    const to = from === null ? null : offsetAt(doc, line, character + data[index + 2]);
    if (from === null || to === null || to <= from) continue;
    const classes = [tokenClasses[types[data[index + 3]]] ?? 'token'];
    for (let bit = 0; bit < modifiers.length; bit++) {
      if (data[index + 4] & (1 << bit)) classes.push(`modifier-${modifiers[bit].replace(/[^a-z-]/gi, '')}`);
    }
    marks.push(Decoration.mark({ class: classes.map(name => `cm-fsp-semantic-${name}`).join(' ') }).range(from, to));
  }
  return Decoration.set(marks, true);
}
