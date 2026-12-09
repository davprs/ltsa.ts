import { StreamLanguage } from '@codemirror/language';

const keywords = new Set([
  'const', 'range', 'set', 'property', 'progress', 'fluent', 'assert', 'if', 'then', 'else',
  'when', 'forall', 'import', 'menu', 'animation', 'constraint', 'check', 'deterministic', 'minimal',
]);
const constants = new Set(['STOP', 'END', 'ERROR', 'true', 'false']);

/** Lightweight presentation only. Semantic highlighting remains available through LSP. */
export const fspLanguage = StreamLanguage.define({
  name: 'fsp',
  startState: () => ({ blockComment: false }),
  token(stream, state) {
    if (state.blockComment) {
      if (stream.match(/.*?\*\//)) state.blockComment = false;
      else stream.skipToEnd();
      return 'comment';
    }
    if (stream.sol()) stream.eatSpace();
    if (stream.match('//')) { stream.skipToEnd(); return 'comment'; }
    if (stream.match('/*')) {
      if (stream.match(/.*\*\//)) state.blockComment = false;
      else { stream.skipToEnd(); state.blockComment = true; }
      return 'comment';
    }
    if (stream.match(/"(?:[^"\\]|\\.)*(?:"|$)/)) return 'string';
    if (stream.match(/\d+/)) return 'number';
    if (stream.match(/[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      if (keywords.has(word)) return 'keyword';
      if (constants.has(word)) return 'atom';
      if (/^[A-Z]/.test(word)) return 'typeName';
      return 'variableName';
    }
    if (stream.match(/->|<>|\|\||==|!=|<=|>=|&&|\|\||::|[\[\]{}().,:=|+*/!&<>%-]/)) return 'operator';
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    closeBrackets: { brackets: ['(', '[', '{', '"'] },
  },
});
