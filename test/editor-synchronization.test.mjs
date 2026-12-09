import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';

const outputDirectory = await mkdtemp(join(tmpdir(), 'ltsa-editor-synchronization-'));
const outputFile = join(outputDirectory, 'synchronized-client.mjs');
await build({
  entryPoints: [new URL('../web/editor/synchronized-client.ts', import.meta.url).pathname],
  outfile: outputFile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  logLevel: 'silent',
});
const { DIAGNOSTIC_DEBOUNCE_MS, SynchronizedLSPClient } = await import(pathToFileURL(outputFile).href);
after(async () => rm(outputDirectory, { recursive: true, force: true }));

async function clientWithUnsyncedChanges() {
  const messages = [];
  let receive;
  let syncCalls = 0;
  const workspace = {
    hasUnsyncedChanges: () => true,
    syncFiles: () => { syncCalls++; return []; },
    connected() {},
    disconnected() {},
  };
  const transport = {
    send(serialized) {
      const message = JSON.parse(serialized);
      messages.push({ at: performance.now(), ...message });
      if (message.id === undefined) return;
      const result = message.method === 'initialize'
        ? { capabilities: { textDocumentSync: 2 } }
        : null;
      queueMicrotask(() => receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })));
    },
    subscribe(handler) { receive = handler; },
    unsubscribe(handler) { if (receive === handler) receive = undefined; },
  };
  const client = new SynchronizedLSPClient({ workspace: () => workspace, timeout: 1_000 });
  client.connect(transport);
  await client.initializing;
  return { client, messages, syncCalls: () => syncCalls };
}

test('implicit requests inspect real unsynced changes and wait for the 150 ms synchronization window', async () => {
  assert.equal(DIAGNOSTIC_DEBOUNCE_MS, 150);
  const { client, messages, syncCalls } = await clientWithUnsyncedChanges();
  const started = performance.now();
  // This deliberately omits noteEdit(): LSP view plugins can request before the
  // controller's update listener, but their LSPPlugin already owns a ChangeSet.
  client.sync();
  const response = client.request('textDocument/hover', {});
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(messages.some(message => message.method === 'textDocument/hover'), false);
  assert.equal(syncCalls(), 0, 'the implicit sync must not publish during the debounce window');
  assert.equal(await response, null);
  const request = messages.find(message => message.method === 'textDocument/hover');
  assert.ok(request, 'the request must be released after synchronization');
  assert.ok(request.at - started >= 149, `request ran after ${request.at - started} ms`);
  assert.equal(syncCalls(), 1);
  client.stopSynchronization();
  client.disconnect();
});

test('restart and disposal settle a waiting implicit request without posting to the old Worker', async () => {
  const { client, messages } = await clientWithUnsyncedChanges();
  client.sync();
  const waiting = client.request('textDocument/signatureHelp', {});
  client.stopSynchronization();
  client.disconnect();
  assert.equal(await waiting, null);
  assert.equal(messages.some(message => message.method === 'textDocument/signatureHelp'), false);
  assert.equal(await client.request('textDocument/hover', {}), null);
  assert.equal(messages.some(message => message.method === 'textDocument/hover'), false);
});

test('explicit syncNow flushes immediately and releases an explicit request', async () => {
  const { client, messages } = await clientWithUnsyncedChanges();
  client.noteEdit();
  client.syncNow();
  const started = performance.now();
  assert.equal(await client.request('textDocument/hover', {}), null);
  const request = messages.find(message => message.method === 'textDocument/hover');
  assert.ok(request && request.at - started < 100, 'an explicit command must not wait for diagnostic debounce');
  client.stopSynchronization();
  client.disconnect();
});
