import { Message } from 'vscode-jsonrpc';
import type { ConnectionOptions } from 'vscode-jsonrpc';

type NotificationResult = void | Promise<void>;

/** Internal method used to give malformed requests a real JSON-RPC error response. */
export const INVALID_REQUEST_METHOD = 'fsp/invalidRequest';

interface InvalidRequestDetails {
  readonly reason: string;
}

function responseId(message: Message): string | number | undefined {
  if (!message || typeof message !== 'object' || !('id' in message)) return undefined;
  const id = (message as { id?: unknown }).id;
  return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}

function validParams(message: Message): boolean {
  if (!('params' in message) || message.params === undefined) return true;
  return message.params !== null && typeof message.params === 'object';
}

/**
 * vscode-jsonrpc deliberately ignores malformed incoming messages. LSP still requires a
 * response when such a message has an id, so route only those messages to a private handler.
 * Unknown, well-formed methods continue through the normal MethodNotFound path.
 */
export const fspConnectionOptions: ConnectionOptions = Object.freeze({
  messageStrategy: {
    handleMessage(message: Message, next: (message: Message) => NotificationResult): NotificationResult {
      const id = responseId(message);
      const isRequest = Message.isRequest(message);
      const malformedRequest = id !== undefined && !Message.isResponse(message)
        && (!isRequest || message.jsonrpc !== '2.0' || !validParams(message));
      if (malformedRequest) {
        const reason = message.jsonrpc !== '2.0'
          ? 'jsonrpc must be "2.0"'
          : !isRequest
            ? 'a request requires a string method and a string or number id'
            : 'params must be an object or an array';
        return next({
          jsonrpc: '2.0', id, method: INVALID_REQUEST_METHOD,
          params: { reason } satisfies InvalidRequestDetails,
        } as Message);
      }
      // Invalid notifications receive no response, but must not execute server behavior either.
      if (message && 'method' in message
        && (!Message.isNotification(message) || message.jsonrpc !== '2.0' || !validParams(message))
        && !Message.isRequest(message)) {
        return;
      }
      return next(message);
    },
  },
});
