import { FspError } from './syntax.js';
import type { Domain, Expr, Label, LabelPart, Program, Token, Value } from './syntax.js';

export type Environment = ReadonlyMap<string, Value>;

export function integer(value: Value, token: Token): number {
  if (typeof value === 'number') return value;
  if (/^-?\d+$/.test(value)) return Number(value) | 0;
  throw new FspError(`Expected an integer, got '${value}'`, token);
}

export class Expressions {
  readonly constants = new Map<string, Value>();

  constructor(program: Program) {
    for (const [name, expression] of program.constants) {
      this.constants.set(name, this.value(expression, this.constants));
    }
  }

  truth(expr: Expr, env: Environment): boolean {
    return integer(this.value(expr, env), expr.token) !== 0;
  }

  value(expr: Expr, env: Environment): Value {
    switch (expr.kind) {
      case 'literal': return expr.value;
      case 'variable': {
        const value = env.get(expr.token.text) ?? this.constants.get(expr.token.text);
        if (value === undefined) throw new FspError(`Unknown constant or variable '${expr.token.text}'`, expr.token);
        return value;
      }
      case 'labels': {
        const items = [...new Set(Array.from(this.labels(expr.label, env), item => item.text))];
        if (expr.operation === 'size') return items.length;
        const index = expr.index ? integer(this.value(expr.index, env), expr.index.token) : 0;
        if (items[index] === undefined) throw new FspError('Action-set index out of bounds', expr.token);
        return items[index];
      }
      case 'unary': {
        const value = integer(this.value(expr.operand, env), expr.token);
        switch (expr.token.text) {
          case '-': return -value | 0;
          case '!': return value === 0 ? 1 : 0;
          case '~': return ~value;
          default: return value;
        }
      }
      case 'binary': {
        const { token } = expr;
        const left = this.value(expr.left, env);
        const right = this.value(expr.right, env);
        if (token.text === '==') return Number(String(left) === String(right));
        if (token.text === '!=') return Number(String(left) !== String(right));
        const a = integer(left, token);
        const b = integer(right, token);
        switch (token.text) {
          case '+': return (a + b) | 0;
          case '-': return (a - b) | 0;
          case '*': return Math.imul(a, b);
          case '/': case '%':
            if (b === 0) throw new FspError('Division by zero', token);
            return (token.text === '/' ? a / b : a % b) | 0;
          case '<': return Number(a < b);
          case '>': return Number(a > b);
          case '<=': return Number(a <= b);
          case '>=': return Number(a >= b);
          case '&&': return Number(a !== 0 && b !== 0);
          case '||': return Number(a !== 0 || b !== 0);
          case '|': return a | b;
          case '&': return a & b;
          case '^': return a ^ b;
          case '<<': return a << b;
          case '>>': return a >> b;
          default: throw new FspError(`Unknown operator '${token.text}'`, token);
        }
      }
    }
  }

  *iterate(domains: readonly Domain[], env: Environment): Generator<{ text: string; env: Environment }> {
    yield* this.labels(domains.map(domain => ({ kind: 'domain', domain })), env);
  }

  *labels(label: Label, env: Environment, index = 0, prefix = ''): Generator<{ text: string; env: Environment }> {
    if (index === label.length) {
      yield { text: prefix, env };
      return;
    }
    for (const value of this.part(label[index], env)) {
      const text = prefix.length ? `${prefix}.${value.text}` : value.text;
      yield* this.labels(label, value.env, index + 1, text);
    }
  }

  private *part(part: LabelPart, env: Environment): Generator<{ text: string; env: Environment }> {
    if (part.kind === 'text') {
      yield { text: part.token.text, env };
      return;
    }
    if (part.kind === 'set') {
      const excluded = new Set(part.except && [...this.labels(part.except, env)].map(item => item.text));
      const seen = new Set<string>();
      for (const label of part.labels) {
        for (const { text } of this.labels(label, env)) {
          if (seen.has(text) || excluded.has(text)) continue;
          seen.add(text);
          yield { text, env };
        }
      }
      return;
    }
    const { domain } = part;
    if (domain.variable && env.has(domain.variable)) {
      throw new FspError(`Duplicate variable '${domain.variable}'`, domain.variableToken ?? domain.token);
    }
    for (const value of this.values(domain, env)) {
      const bindings = domain.variable ? new Map(env).set(domain.variable, value) : env;
      yield { text: String(value), env: bindings };
    }
  }

  private *values(domain: Domain, env: Environment): Generator<Value> {
    if (domain.labels) {
      for (const { text } of this.labels(domain.labels, env)) yield text;
      return;
    }
    const scope = domain.global ? this.constants : env;
    const lower = this.value(domain.lower!, scope);
    if (!domain.upper) {
      yield lower;
      return;
    }
    const start = integer(lower, domain.token);
    const end = integer(this.value(domain.upper, scope), domain.token);
    if (start > end) throw new FspError(`Empty range ${start}..${end}`, domain.token);
    if (end - start > 1_000_000) throw new FspError('Range exceeds the expansion limit', domain.token);
    for (let value = start; value <= end; value++) yield value;
  }
}
