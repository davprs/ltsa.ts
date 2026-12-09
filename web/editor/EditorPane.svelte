<script lang="ts">
  import { onMount } from 'svelte';
  import type { Command } from '@codemirror/view';
  import Icon from '../components/Icon.svelte';
  import { EditorController, type LanguageStatus, type LanguageWorkerFactory, type WorkspaceEdit } from './EditorController';

  export let uri: string;
  export let source: string;
  export let workerFactory: LanguageWorkerFactory;
  export let onChange: (source: string) => void;
  export let onStatus: (status: LanguageStatus, detail?: string) => void = () => {};
  export let onReady: () => void = () => {};

  let host: HTMLDivElement;
  let controller: EditorController | undefined;
  let status: LanguageStatus = 'starting';
  let detail = '';
  let lastSource = source;
  let generation = 0;

  onMount(() => {
    const current = ++generation;
    void EditorController.create({
      parent: host, uri, source, workerFactory,
      onChange: value => { lastSource = value; onChange(value); },
      onStatus: (value, message) => { status = value; detail = message ?? ''; onStatus(value, message); },
    }).then(editor => {
      if (current !== generation) { void editor.dispose(); return; }
      controller = editor;
      if (source !== lastSource) replaceSource(source);
      onReady();
    }).catch(error => {
      status = 'unavailable';
      detail = error instanceof Error ? error.message : String(error);
      onStatus(status, detail);
    });
    return () => { generation++; void controller?.dispose(); };
  });

  function replaceSource(value: string) {
    if (!controller || value === controller.view.state.doc.toString()) return;
    lastSource = value;
    controller.view.dispatch({ changes: { from: 0, to: controller.view.state.doc.length, insert: value } });
  }

  $: if (controller && source !== lastSource) replaceSource(source);

  export function sync(): void { controller?.sync(); }
  export function focus(): void { controller?.view.focus(); }
  export function selectRange(range: { start: { line: number; character: number }; end: { line: number; character: number } }): void {
    controller?.selectRange(range);
  }
  export function run(command: Command): boolean { return controller?.run(command) ?? false; }
  export function request<Params, Result>(method: string, params: Params): Promise<Result> {
    return controller?.request<Params, Result>(method, params)
      ?? Promise.reject(new Error('The source editor is still starting'));
  }
  export async function restart(): Promise<void> {
    if (!controller) return;
    await controller.restart();
    onReady();
  }
  export async function codeActions(): Promise<readonly { title: string; kind?: string; edit?: WorkspaceEdit; command?: unknown }[]> {
    return controller?.codeActions() ?? [];
  }
  export async function applyWorkspaceEdit(edit: WorkspaceEdit): Promise<void> { await controller?.applyWorkspaceEdit(edit); }
  export async function openDocument(documentUri: string, text: string): Promise<void> {
    if (!controller) throw new Error('The source editor is still starting');
    await controller.openDocument(documentUri, text);
  }
  export async function closeDocument(documentUri: string): Promise<void> {
    if (!controller) throw new Error('The source editor is still starting');
    await controller.closeDocument(documentUri);
  }
</script>

<div class="editor-shell">
  <div class="editor-host" bind:this={host}></div>
  <div class="editor-status" data-state={status} aria-live="polite">
    <span><i class="status-dot"></i>{status === 'ready' ? 'Language server ready' : status === 'unavailable' ? 'Language tools unavailable' : status === 'restarting' ? 'Restarting language server' : status === 'disposed' ? 'Editor closed' : 'Starting language server'}</span>
    {#if detail}<span title={detail}>{detail}</span>{/if}
    {#if status === 'unavailable'}<button class="button button-small" on:click={() => restart()}><Icon name="refresh" size={13} /> Retry</button>{/if}
  </div>
</div>
