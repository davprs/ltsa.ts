const simpleAut = `des(2,3,3)\n(0,"a",1)\n(1,"b",0)\n(1,"tau",2)\n`;

// Repository-owned guided and ADR conformance fixtures. Discovery consumes this complete list
// before applying compatibility-runner filters; do not filter it at module initialization.
export const guidedFixtures = [
  {
    name: 'never-and-wildcard',
    source: 'constraint C = []!a + {a,b,c}\nP = (a -> P | b -> P | c -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'next-and-wildcard',
    source: 'constraint C = [](a -> X b) + {a,b,c}\nP = (a -> b -> P | c -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'standalone-next',
    source: 'constraint C = X b + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'initial-action',
    source: 'constraint C = a + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'weak-until',
    source: 'constraint C = (a W b) + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'tautology',
    source: 'constraint C = [](a || !a) + {a,b,c}\nP = (a -> P | b -> P | c -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'parameter-default',
    source: 'constraint C(N=1) = [](a[N] -> X b[N]) + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'parameter-override',
    source: 'constraint C(N=1) = [](a[N] -> X b[N]) + {a,b}\n||SYS = C(2).\n',
  },
  {
    name: 'quantifier',
    source: 'constraint C = forall [i:0..1] [](a[i] -> X b[i]) + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'rigid-true',
    source: 'const N = 1\nconstraint C = [](rigid(N == 1) -> []!bad) + {good,bad}\nP = (good -> P | bad -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'rigid-false',
    source: 'const N = 1\nconstraint C = [](rigid(N == 0) -> []!bad) + {good,bad}\nP = (good -> P | bad -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'fluent',
    source: 'fluent F = <a,b>\nconstraint C = []F + {a,b,c}\n||SYS = (C).\n',
  },
  {
    name: 'fluent-initially',
    source: 'fluent F = <a,b> initially 1\nconstraint C = []F + {a,b,c}\n||SYS = (C).\n',
  },
  {
    name: 'unconstrained-peer-action',
    source: 'constraint C = []a\nP = (b -> P).\n||SYS = (C || P).\n',
  },
  {
    name: 'prefix-disables-wildcard',
    source: 'constraint C = []a\nP = (p.b -> P).\n||SYS = (p:C || P).\n',
  },
  {
    name: 'relabel-collision',
    source: 'constraint C = []!a\nP = (b -> P).\n||SYS = (C/{b/a} || P).\n',
  },
  {
    name: 'menu-and-animation-do-not-change-graph',
    source: 'P = (a -> b -> P).\n||SYS = P.\nmenu RUN = {a,b}\nanimation A = "scene.xml" target SYS actions {press/a} controls {halt/b}\n',
  },
  {
    name: 'aut-state-zero-and-tau',
    source: 'import I = "simple.aut"\nP = (c -> P).\n||SYS = (I || P).\n',
    files: { 'simple.aut': simpleAut },
  },
  {
    name: 'reject-response-as-non-safety', expectedReferenceError: true,
    source: 'constraint C = [](a -> <>b)\nP = (a -> b -> P | c -> P).\n||SYS = (P || C).\n',
  },
  {
    name: 'reject-eventually-as-non-safety', expectedReferenceError: true,
    source: 'constraint C = <>a + {a,b}\n||SYS = (C).\n',
  },
  {
    name: 'reject-uppercase-true', expectedReferenceError: true,
    source: 'constraint C = []TRUE + {a,b}\n||SYS = (C).\n',
  },
];
