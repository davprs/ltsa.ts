import { resolveImportUri } from '../src/language/imports';

export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** Canonical identity shared by file-picker snapshots, language navigation, and AUT resolution. */
export function workspaceFileUri(path: string): string {
  const uri = resolveImportUri('file:///workspace/active.fsp', path);
  if (!uri) throw new Error(`'${path}' is not a valid workspace filename`);
  return uri;
}

export async function readSourceFile(file: File): Promise<{ text: string; encoding: 'utf-8' | 'iso-8859-1' }> {
  if (file.size > MAX_SOURCE_BYTES) throw new Error(`'${file.name}' is larger than the 2 MiB source-import limit`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw new Error(`'${file.name}' is larger than the 2 MiB source-import limit`);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch (error) {
    if (!/\.lts$/i.test(file.name)) throw new Error(`'${file.name}' is not valid UTF-8`);
    return { text: new TextDecoder('iso-8859-1').decode(bytes), encoding: 'iso-8859-1' };
  }
}

export function downloadBytes(name: string, bytes: Uint8Array, type = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadText(name: string, text: string, type = 'text/plain'): void {
  downloadBytes(name, new TextEncoder().encode(text), `${type};charset=utf-8`);
}

export function safeFileStem(value: string): string {
  const stem = value.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return stem.slice(0, 80) || 'model';
}
