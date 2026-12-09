import { createConnection } from 'vscode-languageserver/browser';
import type { Connection } from 'vscode-languageserver';
import { BrowserMessageReader, BrowserMessageWriter } from 'vscode-jsonrpc/browser';
import { FspLanguageServer } from './server.js';
import type { FspLanguageServerOptions } from './server.js';
import { fspConnectionOptions } from './transport.js';

/** Structural worker/port surface, avoiding a DOM library requirement in neutral builds. */
export interface FspWorkerPort {
  onmessage: unknown;
  addEventListener(type: string, listener: (event: any) => void): void;
  postMessage(message: unknown): void;
  close?(): void;
}

export interface FspWorkerStartOptions extends FspLanguageServerOptions {
  /** Close the supplied Worker scope or MessagePort after exit (useful for auto-start). */
  readonly closeOnExit?: boolean;
}

export interface FspWorkerServer {
  readonly port: FspWorkerPort;
  readonly connection: Connection;
  readonly server: FspLanguageServer;
}

type BrowserPort = ConstructorParameters<typeof BrowserMessageReader>[0];
type DedicatedWorkerConstructor = new (...args: never[]) => FspWorkerPort;

function autoStartScope(): FspWorkerPort | undefined {
  const globals = globalThis as unknown as { DedicatedWorkerGlobalScope?: DedicatedWorkerConstructor };
  const Dedicated = globals.DedicatedWorkerGlobalScope;
  return typeof Dedicated === 'function' && globalThis instanceof Dedicated
    ? globalThis as unknown as FspWorkerPort
    : undefined;
}

/**
 * Start on a DedicatedWorkerGlobalScope or MessagePort. Vite can bundle this module directly
 * with `new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`.
 */
export function startFspLanguageServer(port: FspWorkerPort, options: FspWorkerStartOptions = {}): FspWorkerServer {
  const browserPort = port as unknown as BrowserPort;
  const reader = new BrowserMessageReader(browserPort);
  const writer = new BrowserMessageWriter(browserPort);
  const connection = createConnection(reader, writer, fspConnectionOptions);
  const server = new FspLanguageServer(connection, {
    ...options,
    onExit: shutdownReceived => {
      try {
        options.onExit?.(shutdownReceived);
      } finally {
        connection.dispose();
        if (options.closeOnExit) port.close?.();
      }
    },
  });
  server.listen();
  return { port, connection, server };
}

const scope = autoStartScope();
if (scope) startFspLanguageServer(scope, { closeOnExit: true });
