/*
 * The library build intentionally has no DOM/WebWorker lib. These merge-safe names satisfy
 * vscode-jsonrpc/browser's declarations; real DOM or WebWorker libs supply their full members.
 */
interface MessagePort {}
interface Worker {}
interface DedicatedWorkerGlobalScope {}
