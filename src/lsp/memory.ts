import {
  AbstractMessageReader, AbstractMessageWriter, Disposable, Emitter,
} from 'vscode-jsonrpc';
import type { DataCallback, Event, Message } from 'vscode-jsonrpc';

/** An object-message reader with no stream, filesystem, Node, or DOM dependency. */
export class InMemoryMessageReader extends AbstractMessageReader {
  private callback: DataCallback | undefined;
  private readonly pending: Message[] = [];

  listen(callback: DataCallback): Disposable {
    if (this.callback) throw new Error('The in-memory reader is already listening');
    this.callback = callback;
    for (const message of this.pending.splice(0)) callback(message);
    return Disposable.create(() => {
      if (this.callback === callback) this.callback = undefined;
    });
  }

  receive(message: Message): void {
    if (this.callback) this.callback(message);
    else this.pending.push(message);
  }
}

/** An object-message writer that records every response and server notification. */
export class InMemoryMessageWriter extends AbstractMessageWriter {
  readonly messages: Message[] = [];
  private readonly writeEmitter = new Emitter<Message>();
  private ended = false;

  get onWrite(): Event<Message> {
    return this.writeEmitter.event;
  }

  write(message: Message): Promise<void> {
    if (this.ended) return Promise.reject(new Error('The in-memory writer has ended'));
    this.messages.push(message);
    this.writeEmitter.fire(message);
    return Promise.resolve();
  }

  end(): void {
    this.ended = true;
  }

  override dispose(): void {
    this.writeEmitter.dispose();
    super.dispose();
  }
}

export interface InMemoryMessageTransport {
  readonly reader: InMemoryMessageReader;
  readonly writer: InMemoryMessageWriter;
  readonly messages: Message[];
  receive(message: Message): void;
  clear(): void;
}

/** Server-side in-memory transport for protocol tests and embedders with their own event loop. */
export function createInMemoryMessageTransport(): InMemoryMessageTransport {
  const reader = new InMemoryMessageReader();
  const writer = new InMemoryMessageWriter();
  return {
    reader,
    writer,
    messages: writer.messages,
    receive: message => reader.receive(message),
    clear: () => {
      writer.messages.length = 0;
    },
  };
}
