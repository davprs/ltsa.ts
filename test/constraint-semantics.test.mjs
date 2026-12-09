import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSafety, compile } from '../dist/index.js';

function relations(graph) {
  return graph.transitions.map(({ from, action, to }) => ({ from, action, to }));
}

function successor(graph, from, action) {
  const edges = graph.transitions.filter(edge => edge.from === from && edge.action === action);
  assert.ok(edges.length <= 1, `expected at most one ${action} successor from ${from}`);
  return edges[0]?.to;
}

test('constraint parameters and quantifiers bind indexed actions in their lexical scope (V3.0 differential)', () => {
  const peer = 'P = (a[0] -> b[0] -> P | a[1] -> b[1] -> P | idle -> P).';
  const quantified = compile(`
    range T = 0..1
    constraint C = forall [i:T] [](a[i] -> X b[i]) + {a,b}
    ${peer}
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(quantified.ok, true, JSON.stringify(quantified));
  const graph = quantified.lts;
  assert.equal(graph.states.length, 3);
  const zero = successor(graph, graph.initial, 'a.0');
  const one = successor(graph, graph.initial, 'a.1');
  assert.notEqual(zero, undefined);
  assert.notEqual(one, undefined);
  assert.notEqual(zero, one);
  assert.equal(successor(graph, zero, 'b.0'), graph.initial);
  assert.equal(successor(graph, one, 'b.1'), graph.initial);
  assert.equal(successor(graph, zero, 'b.1'), undefined);
  assert.equal(successor(graph, one, 'b.0'), undefined);
  assert.equal(successor(graph, zero, 'idle'), undefined, 'X requires the immediately following action');
  assert.equal(successor(graph, graph.initial, 'idle'), graph.initial);

  const parameterized = compile(`
    constraint C(N=1) = [](a[N] -> X b[N]) + {a,b}
    ${peer}
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(parameterized.ok, true, JSON.stringify(parameterized));
  const selected = parameterized.lts;
  const pending = successor(selected, selected.initial, 'a.1');
  assert.notEqual(pending, undefined);
  assert.equal(successor(selected, pending, 'b.1'), selected.initial);
  const independent = successor(selected, selected.initial, 'a.0');
  assert.notEqual(independent, undefined, 'the unselected parameter index remains independent');
  assert.equal(successor(selected, independent, 'b.0'), selected.initial);
  assert.equal(successor(selected, independent, 'idle'), undefined);
});

test('wildcard alphabet expansion self-loops instead of consuming temporal obligations (V3.0 differential)', () => {
  const implication = compile(`
    constraint C = (a -> b) + {a,b}
    P = (a -> P | b -> P | c -> P).
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(implication.ok, true, JSON.stringify(implication));
  // Captured from V3.0: c is outside the constraint's original alphabet and leaves its state unchanged.
  // In particular, c must not move to the post-b state and thereby permit a subsequent a.
  assert.deepEqual(relations(implication.lts), [
    { from: 0, action: 'b', to: 1 },
    { from: 0, action: 'c', to: 0 },
    { from: 1, action: 'a', to: 1 },
    { from: 1, action: 'b', to: 1 },
    { from: 1, action: 'c', to: 1 },
  ]);

  const next = compile(`
    constraint C = X b + {a,b}
    P = (a -> P | b -> P | c -> P).
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(next.ok, true, JSON.stringify(next));
  // V3.0: unrelated c self-loops in all three monitor states; it cannot satisfy or skip X b.
  assert.deepEqual(relations(next.lts), [
    { from: 0, action: 'a', to: 1 },
    { from: 0, action: 'b', to: 1 },
    { from: 0, action: 'c', to: 0 },
    { from: 1, action: 'b', to: 2 },
    { from: 1, action: 'c', to: 1 },
    { from: 2, action: 'a', to: 2 },
    { from: 2, action: 'b', to: 2 },
    { from: 2, action: 'c', to: 2 },
  ]);
});

test('boolean, weak-until, precedence, rigid, and fluent monitor behavior matches V3.0', () => {
  const peer = 'P = (a -> P | b -> P | c -> P | idle -> P).';
  const cases = [
    ['(a && b) + {a,b}', [{ from: 0, action: 'c', to: 0 }, { from: 0, action: 'idle', to: 0 }]],
    ['(a || b) + {a,b}', [
      { from: 0, action: 'a', to: 1 }, { from: 0, action: 'b', to: 1 },
      { from: 0, action: 'c', to: 0 }, { from: 0, action: 'idle', to: 0 },
      { from: 1, action: 'a', to: 1 }, { from: 1, action: 'b', to: 1 },
      { from: 1, action: 'c', to: 1 }, { from: 1, action: 'idle', to: 1 },
    ]],
    ['(a <-> b) + {a,b}', [{ from: 0, action: 'c', to: 0 }, { from: 0, action: 'idle', to: 0 }]],
    ['(a W b) + {a,b}', [
      { from: 0, action: 'a', to: 0 }, { from: 0, action: 'b', to: 1 },
      { from: 0, action: 'c', to: 0 }, { from: 0, action: 'idle', to: 0 },
      { from: 1, action: 'a', to: 1 }, { from: 1, action: 'b', to: 1 },
      { from: 1, action: 'c', to: 1 }, { from: 1, action: 'idle', to: 1 },
    ]],
    ['[](a || b && c) + {a,b,c}', [{ from: 0, action: 'a', to: 0 }, { from: 0, action: 'idle', to: 0 }]],
  ];
  for (const [formula, expected] of cases) {
    const result = compile(`constraint C = ${formula}\n${peer}\n||SYS = (P || C).`, 'SYS');
    assert.equal(result.ok, true, `${formula}: ${JSON.stringify(result)}`);
    // Each relation in this table was captured from the pinned V3.0 composed SYS graph.
    assert.deepEqual(relations(result.lts), expected, formula);
  }

  const rigid = compile(`
    const N = 1
    constraint C = [](rigid(N == 1) -> []!bad) + {good,bad}
    P = (good -> P | bad -> P).
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(rigid.ok, true, JSON.stringify(rigid));
  assert.deepEqual(relations(rigid.lts), [{ from: 0, action: 'good', to: 0 }]);

  const fluent = compile(`
    range T = 0..1
    fluent BUSY[T] = <{start[T]},{finish[T]}>
    constraint C = forall [i:T] [](BUSY[i] -> !stop[i]) + {start,finish,stop,wait}
    P = (start[0] -> wait[0] -> finish[0] -> P | start[1] -> wait[1] -> finish[1] -> P | stop[0] -> P | stop[1] -> P).
    ||SYS = (P || C).
  `, 'SYS');
  assert.equal(fluent.ok, true, JSON.stringify(fluent));
  for (const index of [0, 1]) {
    const started = successor(fluent.lts, fluent.lts.initial, `start.${index}`);
    assert.notEqual(started, undefined);
    assert.equal(successor(fluent.lts, started, `stop.${index}`), undefined);
    const finishing = successor(fluent.lts, started, `wait.${index}`);
    assert.notEqual(finishing, undefined);
    assert.equal(successor(fluent.lts, finishing, `finish.${index}`), fluent.lts.initial);
  }
});

test('constraint prefixing and visibility modifiers preserve classic visible behavior', () => {
  const prefixed = compile(`
    constraint C = []!a + {a,b}
    P = (p.a -> P | p.b -> P | q -> P).
    ||SYS = (P || p:C).
  `, 'SYS');
  assert.equal(prefixed.ok, true, JSON.stringify(prefixed));
  assert.deepEqual(relations(prefixed.lts), [
    { from: 0, action: 'p.b', to: 0 }, { from: 0, action: 'q', to: 0 },
  ]);
  assert.ok(prefixed.lts.alphabet.every(action => !action.includes('\0ltsa.')));

  const hidden = compile(`
    constraint C = []!a + {a,b}
    P = (a -> P | b -> P | c -> P).
    ||H = C\\{a}.
    ||SYS = (P || H).
  `, 'SYS');
  assert.equal(hidden.ok, true, JSON.stringify(hidden));
  assert.deepEqual(relations(hidden.lts), [
    { from: 0, action: 'a', to: 0 }, { from: 0, action: 'b', to: 0 }, { from: 0, action: 'c', to: 0 },
  ]);

  const exposed = compile(`
    constraint C = (a -> b) + {a,b}
    P = (a -> P | b -> P | c -> P).
    ||H = C@{b}.
    ||SYS = (P || H).
  `, 'SYS');
  assert.equal(exposed.ok, true, JSON.stringify(exposed));
  // V3.0 also exposes a tau self-loop only in the post-b monitor state after alphabet exposure.
  assert.deepEqual(relations(exposed.lts), [
    { from: 0, action: 'a', to: 0 }, { from: 0, action: 'b', to: 1 }, { from: 0, action: 'c', to: 0 },
    { from: 1, action: 'a', to: 1 }, { from: 1, action: 'b', to: 1 },
    { from: 1, action: 'c', to: 1 }, { from: 1, action: 'tau', to: 1 },
  ]);
});

test('constraint relabelling preserves a forbidden action when labels collide (V3.0 differential)', () => {
  const forbidden = compile(`
    constraint C = []!a
    P = (b -> P).
    ||SYS = (C/{b/a} || P).
  `, 'SYS');
  assert.equal(forbidden.ok, true, JSON.stringify(forbidden));
  // The classic monitor has no concrete transition: original b is allowed, original a is forbidden,
  // and both relabel to b. Keeping the allowed branch here would incorrectly permit b forever.
  assert.deepEqual(forbidden.lts.transitions, []);
  assert.equal(forbidden.lts.states.length, 1);
  const safety = checkSafety(forbidden.lts);
  assert.equal(safety.kind, 'violation');
  assert.equal(safety.failure, 'deadlock');
  assert.deepEqual(safety.witness.prefix, []);

  const independent = compile(`
    constraint C = []!a
    P = (a -> P).
    ||SYS = (C/{b/a} || P).
  `, 'SYS');
  assert.equal(independent.ok, true, JSON.stringify(independent));
  // Here the relabelled monitor alphabet is b, so the peer's a is independent and remains enabled.
  assert.deepEqual(independent.lts.transitions.map(({ from, action, to }) => ({ from, action, to })), [
    { from: 0, action: 'a', to: 0 },
  ]);
});

test('malformed, non-safety, and invalid unused constraints fail atomically', () => {
  const formulas = [
    ['<>a', /safety/i],
    ['(a U b)', /safety/i],
    ['[]<>a', /safety/i],
    ['(a R b)', /expected/i],
    ['(a &&)', /expected/i],
    ['[]TRUE + {a,b}', /unknown fluent/i],
    ['UNKNOWN', /unknown fluent or assertion/i],
    ['[](rigid(1 / 0) -> []!a)', /division by zero/i],
  ];
  for (const [formula, message] of formulas) {
    const source = `P = (go -> P).\nconstraint BAD = ${formula}`;
    const result = compile(source, 'P');
    assert.equal(result.ok, false, `${formula}: ${JSON.stringify(result)}`);
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1, formula);
    assert.equal(result.diagnostics[0].code, 'invalid-source', formula);
    assert.match(result.diagnostics[0].message, message, formula);
  }
});

test('constraint construction honors component state, work, and cancellation limits', () => {
  const source = `
    constraint C = (a || b) + {a,b}
    P = (a -> P | b -> P).
    ||SYS = (P || C).
  `;
  for (const [options, code] of [
    [{ maxComponentStates: 1 }, 'state-limit'],
    [{ maxSteps: 0 }, 'search-limit'],
    [{ shouldCancel: () => true }, 'cancelled'],
  ]) {
    const result = compile(source, 'SYS', options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'ok']);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, code);
  }
});
