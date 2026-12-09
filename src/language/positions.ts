import type { SourceSpan } from '../diagnostics.js';
import { LanguageError } from './types.js';
import type { Position, Range } from './types.js';

function integer(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Immutable UTF-16 position conversion for one exact source snapshot. */
export class SourcePositions {
  private readonly lines: readonly number[];

  constructor(readonly source: string) {
    const lines = [0];
    for (let offset = 0; offset < source.length; offset++) {
      if (source.charCodeAt(offset) === 10) lines.push(offset + 1);
    }
    this.lines = lines;
  }

  private lineEnd(line: number): number {
    const start = this.lines[line];
    const next = line + 1 < this.lines.length ? this.lines[line + 1] : this.source.length + 1;
    let end = next - 1;
    if (end > start && this.source[end - 1] === '\r') end--;
    return end;
  }

  positionAt(offset: number): Position {
    if (!integer(offset) || offset > this.source.length) {
      throw new LanguageError('invalid-position', `Invalid UTF-16 offset ${offset}`);
    }
    let low = 0;
    let high = this.lines.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (this.lines[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low, character: Math.min(offset, this.lineEnd(low)) - this.lines[low] };
  }

  offsetAt(position: Position): number {
    if (!position || !integer(position.line) || !integer(position.character) || position.line >= this.lines.length) {
      throw new LanguageError('invalid-position', `Invalid UTF-16 position ${position?.line}:${position?.character}`);
    }
    const offset = this.lines[position.line] + position.character;
    if (offset > this.lineEnd(position.line)) {
      throw new LanguageError('invalid-position', `UTF-16 character ${position.character} is outside line ${position.line}`);
    }
    return offset;
  }

  range(span: SourceSpan): Range {
    const end = this.positionAt(span.offset + span.length);
    return { start: this.positionAt(span.offset), end };
  }

  offsetRange(range: Range): { readonly start: number; readonly end: number } {
    const start = this.offsetAt(range.start);
    const end = this.offsetAt(range.end);
    if (end < start) throw new LanguageError('invalid-position', 'A range cannot end before it starts');
    return { start, end };
  }
}
