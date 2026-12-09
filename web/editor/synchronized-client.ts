import { LSPClient } from '@codemirror/lsp-client';

export const DIAGNOSTIC_DEBOUNCE_MS = 150;

interface PendingSync {
  readonly promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

interface ChangeInspectingWorkspace {
  hasUnsyncedChanges?(): boolean;
}

/**
 * Coordinates CodeMirror's request-driven synchronization with the diagnostic
 * debounce. LSP helpers call sync() immediately before completion, hover, and
 * similar requests. Those requests wait for the pending edit to be published
 * rather than bypassing the debounce or running against stale text.
 */
export class SynchronizedLSPClient extends LSPClient {
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: PendingSync | null = null;
  private synchronizationStopped = false;

  /** Record a real editor transaction and restart the debounce window. */
  noteEdit(): void {
    if (this.synchronizationStopped) return;
    this.dirty = true;
    this.schedule(true);
  }

  /** Called by @codemirror/lsp-client before its implicit requests. */
  override sync(): void {
    if (this.synchronizationStopped) return;
    // LSP view plugins can run before our update listener. Inspect the plugin's
    // ChangeSet as well as noteEdit(), or the first implicit request can race
    // the debounce with a position from new text and a server document from old text.
    if (this.dirty || (this.workspace as ChangeInspectingWorkspace).hasUnsyncedChanges?.()) {
      this.dirty = true;
      this.schedule(false);
    }
  }

  /** Explicit editor commands may flush the current text immediately. */
  syncNow(): void {
    if (this.synchronizationStopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      super.sync();
      this.dirty = false;
      this.settle();
    } catch (error) {
      this.settle(error);
      throw error;
    }
  }

  /** Stop timers and release requests which have not reached the transport. */
  stopSynchronization(): void {
    this.synchronizationStopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dirty = false;
    this.settle();
  }

  override request<Params, Result>(method: string, params: Params): Promise<Result> {
    if (this.synchronizationStopped) return Promise.resolve(null as Result);
    if (this.dirty) this.schedule(false);
    const pending = this.pending?.promise;
    if (!pending) return super.request<Params, Result>(method, params);
    return pending.then(() => this.synchronizationStopped
      // Only implicit requests wait on this gate: explicit controller commands
      // flush with syncNow() first. A nullable no-result settles an implicit
      // request cancelled by restart/disposal without posting to a dead Worker.
      ? null as Result
      : super.request<Params, Result>(method, params));
  }

  private schedule(restart: boolean): void {
    if (this.timer) {
      if (!restart) return;
      clearTimeout(this.timer);
    }
    if (!this.pending) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      this.pending = { promise, resolve, reject };
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.syncNow();
    }, DIAGNOSTIC_DEBOUNCE_MS);
  }

  private settle(error?: unknown): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    if (error === undefined) pending.resolve();
    else pending.reject(error);
  }
}
