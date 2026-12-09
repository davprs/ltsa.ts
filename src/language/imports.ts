import { stringLiteral } from '../aut.js';
import type { ReadySourceAnalysis } from './analysis.js';
import { tokenAt } from './features.js';
import type { Location, Position } from './types.js';

function encodePath(path: string, preserveEscapes = false): string {
  return path.split('/').map(segment => {
    let encoded = '';
    for (let index = 0; index < segment.length;) {
      const point = segment.codePointAt(index)!;
      const character = String.fromCodePoint(point);
      index += character.length;
      if (preserveEscapes && character === '%' && /^[0-9A-Fa-f]{2}$/.test(segment.slice(index, index + 2))) {
        encoded += `%${segment.slice(index, index + 2)}`;
        index += 2;
      } else encoded += encodeURIComponent(point >= 0xD800 && point <= 0xDFFF ? '\uFFFD' : character);
    }
    return encoded;
  }).join('/');
}

function normalizePath(path: string): string {
  const absolute = path.startsWith('/');
  const trailing = /(?:\/|\/\.|\/\.\.)$/.test(path);
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length && segments[segments.length - 1] !== '..') segments.pop();
      else if (!absolute) segments.push(segment);
    } else segments.push(segment);
  }
  return `${absolute ? '/' : ''}${segments.join('/')}${trailing && segments.length ? '/' : ''}` || (absolute ? '/' : '');
}

/** A small URI-reference resolver that works identically in browsers and non-DOM Node runtimes. */
export function resolveImportUri(sourceUri: string, specifier: string): string | undefined {
  const absolute = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier);
  const reference = absolute ? specifier : sourceUri;
  const match = /^([A-Za-z][A-Za-z0-9+.-]*:)(\/\/[^\/?#]*)?([^\?#]*)/.exec(reference);
  if (!match) return undefined;
  const origin = `${match[1]}${match[2] ?? ''}`;
  if (absolute) return origin + normalizePath(encodePath(match[3], true));
  if (specifier.startsWith('//')) return match[1] + encodePath(specifier, true);
  // FSP strings contain filenames, not pre-encoded URI paths. Encode ?, #, %, whitespace, and
  // non-ASCII bytes exactly as a host file picker does while retaining relative path segments.
  const filename = encodePath(specifier);
  const path = filename.startsWith('/') ? filename : `${match[3].slice(0, match[3].lastIndexOf('/') + 1)}${filename}`;
  return origin + normalizePath(path);
}

/** Resolve AUT import filenames against the source URI, without filesystem access or FSP module binding. */
export function importDefinition(
  analysis: ReadySourceAnalysis,
  sourceUri: string,
  position: Position,
  isOpen: (uri: string) => boolean,
): readonly Location[] {
  const offset = analysis.positions.offsetAt(position);
  const token = tokenAt(analysis, offset, true);
  if (!token || token.kind !== 'string') return Object.freeze([]);
  const declaration = analysis.program.declarations.find(candidate =>
    candidate.kind === 'unsupported' && candidate.construct === 'import' && candidate.end === token);
  if (!declaration || token.text.length < 2 || !token.text.endsWith('"')) return Object.freeze([]);
  const specifier = stringLiteral(token);
  if (!specifier) return Object.freeze([]);
  const target = resolveImportUri(sourceUri, specifier);
  if (!target || !isOpen(target)) return Object.freeze([]);
  return Object.freeze([Object.freeze({
    uri: target,
    range: Object.freeze({ start: Object.freeze({ line: 0, character: 0 }), end: Object.freeze({ line: 0, character: 0 }) }),
  })]);
}
