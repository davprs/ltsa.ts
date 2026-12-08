(() => {
  'use strict';

  const Engine = globalThis.LTSA;
  const STORAGE_KEY = 'ltsa-ts-workbench-prototype-v1';

  const EXAMPLES = [
    {
      id: 'switch', name: 'Action prefix', fileName: 'switch.fsp', target: 'SWITCH',
      summary: 'A repeating switch with a clean termination branch.',
      concepts: 'Prefix · choice · recursion · END',
      source: `// Actions change state; recursion repeats behaviour.\nSWITCH = (on -> off -> SWITCH\n        | power -> END).\n`,
    },
    {
      id: 'buffer', name: 'Bounded buffer', fileName: 'bounded-buffer.fsp', target: 'BOUNDED_BUFFER',
      summary: 'Guards keep a producer and consumer within a fixed capacity.',
      concepts: 'const · range · when · composition',
      source: `const Capacity = 2\nrange Slot = 0..Capacity\n\nBUFFER = COUNT[0],\nCOUNT[i:Slot] = (\n  when (i < Capacity) put -> COUNT[i+1]\n| when (i > 0) get -> COUNT[i-1]\n).\n\nPRODUCER = (put -> PRODUCER).\nCONSUMER = (get -> CONSUMER).\n\n||BOUNDED_BUFFER = (BUFFER || PRODUCER || CONSUMER).\nprogress SERVICE = {get}\n`,
    },
    {
      id: 'workers', name: 'Indexed workers', fileName: 'indexed-workers.fsp', target: 'TEAM',
      summary: 'Generate labelled instances and select behaviour with if.',
      concepts: 'if · parameters · forall · labels',
      source: `const WORKERS = 2\nrange Worker = 1..WORKERS\n\nTASK(ID=0) = if (ID == 0) then (lead -> TASK)\n                         else (work[ID] -> TASK).\n\n||TEAM = (forall [i:Worker] worker[i]:TASK(i)).\n`,
    },
    {
      id: 'dining', name: 'Dining philosophers', fileName: 'dining-philosophers.fsp', target: 'DINING',
      summary: 'Two philosophers can hold one fork each and deadlock.',
      concepts: 'Synchronization · deadlock · witness',
      source: `PHIL = (right.pick -> left.pick -> eat\n      -> left.put -> right.put -> PHIL).\nFORK = (pick -> put -> FORK).\n\n||DINING = (phil[1]:PHIL || phil[2]:PHIL\n  || {phil[1].left,phil[2].right}::FORK\n  || {phil[2].left,phil[1].right}::FORK).\n`,
    },
  ];

  const WALKTHROUGHS = [
    {
      id: 'deadlock', name: 'Inspect a deadlock', reset: { type: 'OPEN_EXAMPLE', id: 'dining' },
      description: 'Start from a bundled model, compile it, run safety analysis, and place its shortest deadlock trace on the trace tape.',
      steps: [
        { label: 'Load philosophers', action: { type: 'OPEN_EXAMPLE', id: 'dining' } },
        { label: 'Compile FSP', action: { type: 'COMPILE' } },
        { label: 'Check safety', action: { type: 'SET_CHECK', check: 'safety' }, then: { type: 'RUN_ANALYSIS' } },
        { label: 'Show deadlock trace', action: { type: 'SHOW_WITNESS' } },
      ],
    },
    {
      id: 'invalid', name: 'Repair invalid FSP', reset: { type: 'OPEN_EXAMPLE', id: 'switch' },
      description: 'See how an invalid edit replaces the graph with an exact source diagnostic, then restore the model and compile again.',
      steps: [
        { label: 'Load switch', action: { type: 'OPEN_EXAMPLE', id: 'switch' } },
        { label: 'Introduce syntax error', action: { type: 'EDIT_SOURCE', source: 'SWITCH = (on -> ).\n' } },
        { label: 'Compile invalid FSP', action: { type: 'COMPILE' } },
        { label: 'Restore valid source', action: { type: 'EDIT_SOURCE', source: 'SWITCH = (on -> off -> SWITCH).\n' } },
        { label: 'Compile repaired FSP', action: { type: 'COMPILE' } },
      ],
    },
    {
      id: 'local', name: 'Save an edited example', reset: { type: 'OPEN_EXAMPLE', id: 'buffer' },
      description: 'Edit a bundled example without changing the original, save a browser-local copy, and reopen that copy from Local models.',
      steps: [
        { label: 'Load bounded buffer', action: { type: 'OPEN_EXAMPLE', id: 'buffer' } },
        { label: 'Add a comment', action: { type: 'EDIT_SOURCE', append: '\n// My local variation\n' } },
        { label: 'Save local copy', action: { type: 'SAVE_MODEL', id: 'walkthrough-copy', savedAt: 0 } },
        { label: 'Reopen local copy', action: { type: 'OPEN_LOCAL', id: 'walkthrough-copy' } },
      ],
    },
  ];

  const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
  const cloneTrace = () => ({ edges: [], cursor: 0, cycleStart: undefined, playing: false });

  function sourceState(state, source, fileName, origin) {
    return {
      ...state, source, fileName, origin, stale: false, diagnostics: [], warnings: [],
      original: undefined, graph: undefined, targets: [], selectedTarget: undefined,
      progress: [], assertions: {}, analysis: undefined, selectedCheck: 'safety',
      selectedAssertion: undefined, graphMode: 'original', trace: cloneTrace(), operationError: undefined,
    };
  }

  function compileModel(state, target) {
    let result;
    try {
      result = Engine.compile(state.source, target);
    } catch (error) {
      result = { ok: false, diagnostics: [{ message: error instanceof Error ? error.message : String(error), offset: 0, length: 0 }] };
    }
    if (!result.ok) {
      return {
        ...state, original: undefined, graph: undefined, targets: [], progress: [], assertions: {},
        warnings: [], diagnostics: result.diagnostics, stale: false, analysis: undefined,
        graphMode: 'original', trace: cloneTrace(), selectedAssertion: undefined, operationError: undefined,
      };
    }
    const assertionNames = Object.keys(result.assertions);
    const selectedCheck = state.selectedCheck === 'progress' && !result.progress.length
      || state.selectedCheck === 'assertion' && !assertionNames.length ? 'safety' : state.selectedCheck;
    return {
      ...state, original: result.lts, graph: result.lts, targets: result.targets,
      selectedTarget: result.lts.name, progress: result.progress, assertions: result.assertions,
      warnings: result.diagnostics, diagnostics: [], stale: false, analysis: undefined,
      selectedCheck, selectedAssertion: assertionNames.includes(state.selectedAssertion) ? state.selectedAssertion : assertionNames[0],
      graphMode: 'original', trace: cloneTrace(), operationError: undefined, selectedState: result.lts.initial,
    };
  }

  function initialState(persisted = {}) {
    const example = EXAMPLES[0];
    const localModels = Array.isArray(persisted.localModels) ? persisted.localModels.filter(model =>
      model && typeof model.id === 'string' && typeof model.name === 'string' && typeof model.source === 'string') : [];
    let state = {
      view: 'home', source: example.source, fileName: example.fileName,
      origin: { kind: 'example', id: example.id }, localModels, savedAt: persisted.savedAt,
      stale: false, diagnostics: [], warnings: [], original: undefined, graph: undefined,
      targets: [], selectedTarget: undefined, progress: [], assertions: {}, analysis: undefined,
      selectedCheck: 'safety', selectedAssertion: undefined, fairChoice: true,
      graphMode: 'original', trace: cloneTrace(), selectedState: 0, operationError: undefined,
      walkthrough: { id: WALKTHROUGHS[0].id, index: 0 }, walkthroughOpen: false,
    };
    if (typeof persisted.source === 'string' && typeof persisted.fileName === 'string') {
      state = {
        ...state, source: persisted.source, fileName: persisted.fileName,
        origin: persisted.origin?.kind === 'local' && localModels.some(model => model.id === persisted.origin.id)
          ? { kind: 'local', id: persisted.origin.id }
          : { kind: 'draft', id: 'restored' },
      };
    }
    return compileModel(state, state.selectedTarget);
  }

  function currentState(state) {
    if (!state.graph) return undefined;
    let current = state.graph.initial;
    for (const edge of state.trace.edges.slice(0, state.trace.cursor)) current = edge.to;
    return current;
  }

  function analysisWitness(analysis) {
    if (!analysis) return undefined;
    const result = analysis.result;
    if (analysis.check === 'safety' && result.kind !== 'safe') return { prefix: result.trace, cycle: [] };
    if (analysis.check === 'progress' && result.length) return { prefix: result[0].prefix, cycle: result[0].cycle };
    if (analysis.check === 'livelock' && result) return result;
    if (analysis.check === 'assertion' && result.kind === 'violation') return result;
  }

  function reduce(state, action) {
    switch (action.type) {
      case 'SET_VIEW': return { ...state, view: action.view };
      case 'OPEN_EXAMPLE': {
        const example = EXAMPLES.find(item => item.id === action.id) ?? EXAMPLES[0];
        return compileModel(sourceState(state, example.source, example.fileName, { kind: 'example', id: example.id }), example.target);
      }
      case 'OPEN_LOCAL': {
        const model = state.localModels.find(item => item.id === action.id);
        if (!model) return state;
        return compileModel(sourceState(state, model.source, model.name, { kind: 'local', id: model.id }));
      }
      case 'NEW_FILE':
        return compileModel(sourceState(state, 'PROCESS = (action -> PROCESS).\n', 'untitled.fsp', { kind: 'draft', id: 'new' }));
      case 'IMPORT_FILE':
        return compileModel(sourceState(state, action.source, action.fileName, { kind: 'draft', id: 'imported' }));
      case 'EDIT_SOURCE': {
        const source = action.append ? state.source + action.append : action.source;
        return {
          ...state, source, stale: Boolean(state.original), diagnostics: [], warnings: [], analysis: undefined,
          operationError: undefined, trace: cloneTrace(), origin: state.origin.kind === 'example'
            ? { ...state.origin, edited: true } : state.origin,
        };
      }
      case 'RENAME': return { ...state, fileName: action.fileName };
      case 'COMPILE': return compileModel(state, state.selectedTarget);
      case 'SET_TARGET': return compileModel(state, action.target);
      case 'SET_GRAPH_MODE': {
        if (!state.original || state.stale) return state;
        try {
          const graph = action.mode === 'minimal' ? Engine.minimize(state.original)
            : action.mode === 'deterministic' ? Engine.determinize(state.original) : state.original;
          return { ...state, graph, graphMode: action.mode, trace: cloneTrace(), selectedState: graph.initial, operationError: undefined };
        } catch (error) {
          return { ...state, operationError: error instanceof Error ? error.message : String(error) };
        }
      }
      case 'SELECT_STATE': return { ...state, selectedState: action.state };
      case 'MANUAL_STEP': {
        if (!state.graph || state.stale) return state;
        const at = currentState(state);
        const edge = state.graph.transitions.find(item => item.from === at && item.action === action.action && item.to === action.to);
        if (!edge) return state;
        const edges = [...state.trace.edges.slice(0, state.trace.cursor), edge];
        return { ...state, trace: { edges, cursor: edges.length, cycleStart: undefined, playing: false }, selectedState: edge.to };
      }
      case 'TRACE_SEEK': return { ...state, trace: { ...state.trace, cursor: Math.max(0, Math.min(action.cursor, state.trace.edges.length)), playing: false } };
      case 'TRACE_BACK': return { ...state, trace: { ...state.trace, cursor: Math.max(0, state.trace.cursor - 1), playing: false } };
      case 'TRACE_RESET': return { ...state, trace: { ...state.trace, cursor: 0, playing: false } };
      case 'TRACE_STOP': return { ...state, trace: { ...state.trace, playing: false } };
      case 'TRACE_PLAY': return { ...state, trace: { ...state.trace, playing: !state.trace.playing } };
      case 'TRACE_NEXT': {
        if (!state.graph || state.stale) return state;
        if (state.trace.cursor < state.trace.edges.length) {
          return { ...state, trace: { ...state.trace, cursor: state.trace.cursor + 1 } };
        }
        if (state.trace.cycleStart !== undefined && state.trace.edges.length) {
          return { ...state, trace: { ...state.trace, cursor: state.trace.cycleStart + 1 } };
        }
        const at = currentState(state);
        const edge = state.graph.transitions.find(item => item.from === at);
        if (!edge) return { ...state, trace: { ...state.trace, playing: false } };
        return { ...state, trace: { edges: [...state.trace.edges, edge], cursor: state.trace.cursor + 1, cycleStart: undefined, playing: state.trace.playing } };
      }
      case 'SET_CHECK': return { ...state, selectedCheck: action.check, analysis: undefined, trace: cloneTrace() };
      case 'SET_ASSERTION': return { ...state, selectedAssertion: action.name, analysis: undefined, trace: cloneTrace() };
      case 'TOGGLE_FAIR': return { ...state, fairChoice: !state.fairChoice, analysis: undefined, trace: cloneTrace() };
      case 'RUN_ANALYSIS': {
        if (!state.original || state.stale) return state;
        try {
          let result;
          if (state.selectedCheck === 'safety') result = Engine.checkSafety(state.original);
          else if (state.selectedCheck === 'progress') result = Engine.checkProgress(state.original, state.progress);
          else if (state.selectedCheck === 'livelock') result = Engine.checkLivelock(state.original);
          else result = Engine.checkAssertion(state.original, state.assertions[state.selectedAssertion], { fairChoice: state.fairChoice });
          return { ...state, analysis: { check: state.selectedCheck, result }, trace: cloneTrace(), operationError: undefined };
        } catch (error) {
          return { ...state, operationError: error instanceof Error ? error.message : String(error) };
        }
      }
      case 'SHOW_WITNESS': {
        if (!state.original) return state;
        const witness = analysisWitness(state.analysis);
        if (!witness) return state;
        return {
          ...state, graph: state.original, graphMode: 'original', selectedState: state.original.initial,
          trace: { edges: [...witness.prefix, ...witness.cycle], cursor: witness.prefix.length ? 0 : 0,
            cycleStart: witness.cycle.length ? witness.prefix.length : undefined, playing: false },
        };
      }
      case 'SAVE_MODEL': {
        const existing = state.origin.kind === 'local' ? state.localModels.find(model => model.id === state.origin.id) : undefined;
        const id = existing?.id ?? action.id ?? `model-${Date.now().toString(36)}`;
        const name = state.fileName.trim() || 'untitled.fsp';
        const model = { id, name, source: state.source, savedAt: action.savedAt ?? Date.now() };
        const localModels = existing
          ? state.localModels.map(item => item.id === id ? model : item)
          : [model, ...state.localModels];
        return { ...state, fileName: name, localModels, origin: { kind: 'local', id }, savedAt: model.savedAt };
      }
      case 'DELETE_LOCAL': {
        const localModels = state.localModels.filter(model => model.id !== action.id);
        return state.origin.kind === 'local' && state.origin.id === action.id
          ? compileModel(sourceState({ ...state, localModels }, EXAMPLES[0].source, EXAMPLES[0].fileName, { kind: 'example', id: EXAMPLES[0].id }), EXAMPLES[0].target)
          : { ...state, localModels };
      }
      case 'TOGGLE_WALKTHROUGH': return { ...state, walkthroughOpen: !state.walkthroughOpen };
      case 'SELECT_WALKTHROUGH': return { ...state, walkthrough: { id: action.id, index: 0 } };
      case 'ADVANCE_WALKTHROUGH': return { ...state, walkthrough: { ...state.walkthrough, index: state.walkthrough.index + 1 } };
      default: return state;
    }
  }

  function lineAndColumn(source, offset) {
    const before = source.slice(0, offset);
    const lines = before.split('\n');
    return { line: lines.length, column: lines.at(-1).length + 1 };
  }

  function exampleStats(example) {
    const compiled = Engine.compile(example.source, example.target);
    if (!compiled.ok) return { states: 0, transitions: 0, kind: 'error', label: 'Invalid fixture' };
    const safety = Engine.checkSafety(compiled.lts);
    return {
      states: compiled.lts.states.length, transitions: compiled.lts.transitions.length,
      kind: safety.kind === 'safe' ? 'safe' : 'warning',
      label: safety.kind === 'safe' ? 'Safe' : safety.kind === 'deadlock' ? 'Deadlock' : 'Safety violation',
    };
  }

  function layoutGraph(lts) {
    const outgoing = lts.states.map(() => []);
    for (const edge of lts.transitions) outgoing[edge.from].push(edge);
    const depth = Array(lts.states.length).fill(-1);
    depth[lts.initial] = 0;
    const queue = [lts.initial];
    for (const from of queue) {
      for (const edge of outgoing[from]) {
        if (depth[edge.to] !== -1) continue;
        depth[edge.to] = depth[from] + 1;
        queue.push(edge.to);
      }
    }
    const layers = [];
    for (const state of lts.states) {
      const layer = depth[state.id] < 0 ? 0 : depth[state.id];
      (layers[layer] ??= []).push(state.id);
    }
    const positions = new Map();
    const xGap = 155;
    const yGap = 76;
    for (const [layer, states] of layers.entries()) {
      for (const [index, id] of states.entries()) {
        positions.set(id, { x: 70 + layer * xGap, y: 52 + index * yGap + (Math.max(...layers.map(group => group.length)) - states.length) * yGap / 2 });
      }
    }
    return {
      positions, width: Math.max(520, (layers.length - 1) * xGap + 140),
      height: Math.max(290, Math.max(...layers.map(group => group.length)) * yGap + 55),
    };
  }

  function graphSvg(state) {
    const lts = state.graph;
    const layout = layoutGraph(lts);
    const current = currentState(state);
    const visited = new Set([lts.initial]);
    for (const edge of state.trace.edges.slice(0, state.trace.cursor)) visited.add(edge.to);
    const active = state.trace.cursor ? state.trace.edges[state.trace.cursor - 1] : undefined;
    const groups = new Map();
    for (const edge of lts.transitions) {
      const forward = edge.from <= edge.to;
      const key = forward ? `${edge.from}:${edge.to}` : `${edge.to}:${edge.from}`;
      const group = groups.get(key) ?? { from: forward ? edge.from : edge.to, to: forward ? edge.to : edge.from, edges: [] };
      group.edges.push(edge);
      groups.set(key, group);
    }
    const edgeMarkup = [];
    for (const group of groups.values()) {
      for (const edge of group.edges) {
        const start = layout.positions.get(edge.from);
        const end = layout.positions.get(edge.to);
        const isActive = active && active.from === edge.from && active.to === edge.to && active.action === edge.action;
        const reverse = lts.transitions.some(item => item.from === edge.to && item.to === edge.from);
        let path;
        let label;
        if (edge.from === edge.to) {
          path = `M ${start.x - 12} ${start.y - 15} C ${start.x - 38} ${start.y - 58}, ${start.x + 38} ${start.y - 58}, ${start.x + 12} ${start.y - 15}`;
          label = { x: start.x, y: start.y - 54 };
        } else {
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const length = Math.max(1, Math.hypot(dx, dy));
          const sx = start.x + dx / length * 23;
          const sy = start.y + dy / length * 23;
          const tx = end.x - dx / length * 23;
          const ty = end.y - dy / length * 23;
          const bend = reverse ? (edge.from < edge.to ? -24 : 24) : 0;
          const cx = (sx + tx) / 2 - dy / length * bend;
          const cy = (sy + ty) / 2 + dx / length * bend;
          path = `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`;
          label = { x: cx, y: cy - 5 };
        }
        edgeMarkup.push(`<path class="graph-edge${isActive ? ' active' : ''}" d="${path}"></path><text class="graph-edge-label${isActive ? ' active' : ''}" x="${label.x}" y="${label.y}" text-anchor="middle">${escapeHtml(edge.action)}</text>`);
      }
    }
    const nodes = lts.states.map(item => {
      const position = layout.positions.get(item.id);
      const classes = ['graph-node', visited.has(item.id) ? 'visited' : '', current === item.id ? 'current' : '',
        item.kind === 'error' ? 'error' : '', item.kind === 'end' ? 'end' : '', state.selectedState === item.id ? 'selected' : ''].filter(Boolean).join(' ');
      return `<g class="${classes}" data-action="SELECT_STATE" data-state="${item.id}" tabindex="0" role="button" aria-label="State ${item.id}${item.kind === 'end' ? ', successful termination' : item.kind === 'error' ? ', error' : ''}"><circle cx="${position.x}" cy="${position.y}" r="20"></circle><text x="${position.x}" y="${position.y}">${item.id}</text></g>`;
    }).join('');
    const initial = layout.positions.get(lts.initial);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeHtml(lts.name)} with ${lts.states.length} states and ${lts.transitions.length} transitions"><defs><marker id="lts-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#6e7977"></path></marker><marker id="lts-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#d97707"></path></marker></defs><path d="M ${initial.x - 46} ${initial.y} L ${initial.x - 25} ${initial.y}" stroke="#005c55" stroke-width="2" marker-end="url(#lts-arrow)"></path>${edgeMarkup.join('')}${nodes}</svg>`;
  }

  function icon(name) {
    const paths = {
      play: '<path d="M8 5v14l11-7z"/>',
      pause: '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>',
      back: '<path d="M15 5v14L4 12z"/>',
      reset: '<path d="M4 11a8 8 0 1 1 2 6M4 11V5m0 6h6" fill="none" stroke="currentColor" stroke-width="2"/>',
      save: '<path d="M5 3h12l3 3v15H4V3zm3 0v6h8V3M8 21v-7h8v7" fill="none" stroke="currentColor" stroke-width="1.7"/>',
      plus: '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2"/>',
      upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6" fill="none" stroke="currentColor" stroke-width="1.8"/>',
      download: '<path d="M12 3v13m-5-5 5 5 5-5M4 15v6h16v-6" fill="none" stroke="currentColor" stroke-width="1.8"/>',
      code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18" fill="none" stroke="currentColor" stroke-width="1.8"/>',
    };
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">${paths[name] ?? paths.code}</svg>`;
  }

  function brand() {
    return `<span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="5" cy="12" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m7.4 10.8 8.2-4.6m-8.2 7 8.2 4.6"/></svg></span><span>LTSA.ts</span><span class="version">workflow prototype</span>`;
  }

  function header(state) {
    return `<header class="topbar"><div class="topbar-inner"><a class="brand" href="#home" aria-label="LTSA.ts home">${brand()}</a><nav class="nav" aria-label="Primary navigation"><a href="#home" ${state.view === 'home' ? 'aria-current="page"' : ''}>Overview</a><a href="#guide" ${state.view === 'guide' ? 'aria-current="page"' : ''}>FSP concepts</a><a href="#workbench" ${state.view === 'workbench' ? 'aria-current="page"' : ''}>Workbench</a></nav><div class="top-actions"><span class="local-pill"><span class="local-dot"></span><span id="storage-label">Local-first</span></span><a class="button button-primary" href="#workbench">${icon('code')} Launch workbench</a></div></div></header>`;
  }

  function prototypeNote() {
    return `<div class="prototype-note"><div class="prototype-note-inner"><strong>Prototype question</strong><span>Can a learner open an example, edit and compile it, inspect a graph or witness, and restore their work without confusing bundled files with personal copies?</span></div></div>`;
  }

  function footer() {
    return `<footer class="footer"><div class="footer-inner"><span>LTSA.ts — browser-native labelled transition system analysis.</span><span>Local-first · no Java · no server checking</span></div></footer>`;
  }

  function heroGraph() {
    return `<svg viewBox="0 0 240 190" role="img" aria-label="A two-state switch cycle"><defs><marker id="hero-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 10 5 0 10z" fill="#6e7977"/></marker></defs><path class="inline-edge" d="M69 84 Q120 25 171 84"/><path class="inline-edge" d="M171 105 Q120 164 69 105"/><circle class="inline-state inline-state-current" cx="55" cy="95" r="24"/><circle class="inline-state" cx="185" cy="95" r="24"/><text class="inline-label" x="55" y="99" text-anchor="middle">0</text><text class="inline-label" x="185" y="99" text-anchor="middle">1</text><text class="inline-label" x="120" y="45" text-anchor="middle">on</text><text class="inline-label" x="120" y="153" text-anchor="middle">off</text></svg>`;
  }

  function homeView() {
    const cards = EXAMPLES.map(example => {
      const stats = exampleStats(example);
      return `<article class="example-card"><div class="example-card-top"><h3>${escapeHtml(example.name)}</h3><span class="badge badge-${stats.kind}">${stats.label}</span></div><p>${escapeHtml(example.summary)}</p><code>${escapeHtml(example.concepts)}<br>${stats.states} states · ${stats.transitions} transitions</code><button class="button button-primary" data-action="OPEN_EXAMPLE" data-id="${example.id}">Open in workbench</button></article>`;
    }).join('');
    return `<section class="hero"><div class="page hero-grid"><div><p class="eyebrow">Process algebra → visible behaviour</p><h1>Verify concurrent systems in the browser.</h1><p class="lede">Write Finite State Processes, compile them into labelled transition systems, and follow the exact trace behind a deadlock or property violation. Everything runs locally.</p><div class="hero-actions"><a class="button button-primary" href="#workbench">${icon('code')} Compile an example</a><a class="button" href="#guide">Learn FSP concepts</a></div></div><div class="hero-specimen"><div class="specimen-head"><span>switch.fsp</span><span>2 states · 2 transitions</span></div><div class="specimen-body"><pre class="specimen-code">SWITCH = (
  on -> off -> SWITCH
).</pre><div class="specimen-graph">${heroGraph()}</div></div><div class="specimen-caption">state 0 —on→ state 1 —off→ state 0</div></div></div></section><section class="page principles" id="principles"><div class="section-heading"><div><h2>From notation to evidence</h2><p>FSP describes components algebraically. The engine makes their reachable behaviour explicit.</p></div></div><div class="principle-grid"><article class="principle"><span class="principle-token">a -&gt; P</span><h3>Action prefix</h3><p>Engage in an action, then continue as another process. Recursion forms cycles.</p></article><article class="principle"><span class="principle-token">when (B)</span><h3>Guarded choice</h3><p>Enable a transition only when its guard holds for the current parameters.</p></article><article class="principle"><span class="principle-token">P || Q</span><h3>Parallel composition</h3><p>Shared actions synchronize; independent actions interleave in the product graph.</p></article><article class="principle"><span class="principle-token">Trace</span><h3>Inspectable checks</h3><p>Replay a deadlock, progress violation, or FLTL counterexample one action at a time.</p></article></div></section><section class="page examples-section"><div class="section-heading"><div><h2>Runnable FSP examples</h2><p>Open the same workbench used for personal files. Saving an edited example creates a local copy.</p></div><span class="panel-kicker">${EXAMPLES.length} independently authored models</span></div><div class="example-grid">${cards}</div></section>`;
  }

  function guideView() {
    return `<div class="page guide"><div class="section-heading"><div><p class="eyebrow">FSP &amp; LTS concepts</p><h2>A compact modelling reference</h2><p>Each construct below can be opened and changed in the workbench. Start with small models and inspect the generated states after each change.</p></div><a class="button button-primary" href="#workbench">Try FSP in the workbench</a></div><div class="guide-layout"><aside class="guide-index"><span class="panel-kicker">Concept index</span><nav><a href="#guide-algebra">Core process algebra</a><a href="#guide-composition">Composition</a><a href="#guide-parameters">Guards &amp; parameters</a><a href="#guide-verification">Verification</a></nav></aside><div><section class="guide-section" id="guide-algebra"><h2>Core process algebra</h2><div class="guide-cards"><article class="guide-card"><h3>Action prefix &amp; recursion</h3><p>An action moves to a continuation. Referring to the original process creates a cycle.</p><pre>CLOCK = (tick -> tock -> CLOCK).</pre></article><article class="guide-card"><h3>Choice, STOP &amp; END</h3><p>Choices offer alternative actions. STOP has no outgoing actions; END marks successful termination.</p><pre>TASK = (work -> END | halt -> STOP).</pre></article></div></section><section class="guide-section" id="guide-composition"><h2>Sequential &amp; parallel composition</h2><div class="guide-cards"><article class="guide-card"><h3>Parallel composition</h3><p>Processes sharing an action must perform it together. Other actions may interleave.</p><pre>MAKER = (make -> ready -> MAKER).\nUSER = (ready -> use -> USER).\n||FACTORY = (MAKER || USER).</pre></article><article class="guide-card"><h3>Labels &amp; replication</h3><p>Process labels prevent accidental synchronization between instances.</p><pre>||WORKERS =\n  (forall [i:1..2] worker[i]:TASK(i)).</pre></article></div></section><section class="guide-section" id="guide-parameters"><h2>Conditionals, guards &amp; ranges</h2><div class="guide-cards"><article class="guide-card"><h3>Guarded actions</h3><p>A guard enables an action only for parameter values that satisfy its condition.</p><pre>COUNT[i:0..2] =\n (when i < 2 inc -> COUNT[i+1]\n |when i > 0 dec -> COUNT[i-1]).</pre></article><article class="guide-card"><h3>Conditional processes</h3><p>If selects an entire continuation at compilation time.</p><pre>NODE(ID=0) =\n if (ID == 0) then (lead -> NODE)\n              else (work -> NODE).</pre></article></div></section><section class="guide-section" id="guide-verification"><h2>Safety, progress &amp; traces</h2><div class="guide-cards"><article class="guide-card"><h3>Safety &amp; deadlock</h3><p>Safety analysis finds a shortest trace to ERROR or an unexpected state with no enabled actions.</p><pre>property SAFE = (acquire -> release -> SAFE).</pre></article><article class="guide-card"><h3>Progress &amp; FLTL</h3><p>Progress uses fair choice. Assertions describe required temporal behaviour and return a lasso-shaped counterexample when violated.</p><pre>progress SERVICE = {serve}\nassert EVENTUAL = &lt;&gt; serve</pre></article></div></section></div></div></div>`;
  }

  function libraryView(state) {
    const examples = EXAMPLES.map(example => `<button class="model-button" data-action="OPEN_EXAMPLE" data-id="${example.id}" aria-current="${state.origin.kind === 'example' && state.origin.id === example.id}"><span>${escapeHtml(example.name)}<small>${escapeHtml(example.concepts.split(' · ')[0])}</small></span><span>→</span></button>`).join('');
    const local = state.localModels.length ? state.localModels.map(model => `<button class="model-button" data-action="OPEN_LOCAL" data-id="${escapeHtml(model.id)}" aria-current="${state.origin.kind === 'local' && state.origin.id === model.id}"><span>${escapeHtml(model.name)}<small>Saved locally</small></span><span>→</span></button>`).join('') : '<p class="empty-copy">Your saved copies appear here.</p>';
    return `<aside class="panel library"><div class="panel-header"><h2 class="panel-title">Models</h2><button class="button button-small button-quiet" data-action="NEW_FILE" title="New FSP file">${icon('plus')} New</button></div><section class="library-section"><h3 class="library-label">Examples</h3><div class="model-list">${examples}</div></section><section class="library-section"><h3 class="library-label">Local models</h3><div class="model-list">${local}</div></section></aside>`;
  }

  function diagnosticsView(state) {
    if (state.diagnostics.length) {
      return `<div class="diagnostics" role="alert">${state.diagnostics.map(diagnostic => {
        const position = lineAndColumn(state.source, diagnostic.offset);
        return `<button class="diagnostic" data-action="SHOW_DIAGNOSTIC" data-offset="${diagnostic.offset}" data-length="${diagnostic.length}">Line ${position.line}:${position.column} — ${escapeHtml(diagnostic.message)}</button>`;
      }).join('')}</div>`;
    }
    if (state.stale) return '<div class="stale-banner" role="status">Source changed. The graph is from the previous compilation; compile to update it.</div>';
    if (state.warnings.length) return `<div class="warning-list">${state.warnings.map(warning => escapeHtml(warning.message)).join('<br>')}</div>`;
    return '';
  }

  function editorView(state) {
    const lineNumbers = state.source.split('\n').map((_, index) => index + 1).join('\n');
    const targetOptions = state.targets.map(target => `<option value="${escapeHtml(target)}" ${target === state.selectedTarget ? 'selected' : ''}>${escapeHtml(target)}</option>`).join('');
    return `<section class="panel editor-panel"><div class="panel-header"><div><h2 class="panel-title">FSP source</h2><span class="panel-kicker">${state.diagnostics.length ? 'Compilation failed' : state.stale ? 'Uncompiled changes' : state.original ? 'Compiled locally' : 'No graph'}</span></div><div class="editor-toolbar"><select class="target-select" id="target-select" aria-label="Compilation target" ${!state.targets.length || state.stale ? 'disabled' : ''}>${targetOptions || '<option>No target</option>'}</select><button class="button button-primary button-small" data-action="COMPILE">${icon('play')} Compile &amp; draw</button></div></div><div class="editor-wrap"><div class="line-numbers" aria-hidden="true">${lineNumbers}</div><textarea id="source-editor" class="source-editor" aria-label="FSP source code" aria-invalid="${state.diagnostics.length ? 'true' : 'false'}" spellcheck="false" wrap="off">${escapeHtml(state.source)}</textarea></div>${diagnosticsView(state)}<div class="editor-footer"><span>${state.source.split('\n').length} lines · UTF-16 offsets</span><span>${state.origin.kind === 'example' ? state.origin.edited ? 'Edited example · original unchanged' : 'Bundled example' : state.origin.kind === 'local' ? 'Local model' : 'Unsaved draft'}</span></div></section>`;
  }

  function graphPanelView(state) {
    const lts = state.graph;
    const current = currentState(state);
    const outgoing = lts && current !== undefined ? lts.transitions.filter(edge => edge.from === current) : [];
    const layoutLimited = lts && lts.states.length > 180;
    let canvas;
    if (!lts) canvas = '<div class="graph-empty"><div><strong>No transition system to draw</strong>Fix the FSP source and choose Compile &amp; draw.</div></div>';
    else if (layoutLimited) canvas = `<div class="graph-empty"><div><strong>Layout paused for ${lts.states.length} states</strong>Minimize the graph or export DOT. This prototype limits interactive layout to 180 states; analysis still uses the complete LTS.</div></div>`;
    else canvas = graphSvg(state);
    const chips = outgoing.length ? outgoing.map(edge => `<button class="action-chip" data-action="MANUAL_STEP" data-action-name="${escapeHtml(edge.action)}" data-to="${edge.to}" ${state.stale ? 'disabled' : ''}>${escapeHtml(edge.action)} → ${edge.to}</button>`).join('') : `<span class="state-label">${lts && lts.states[current]?.kind === 'end' ? 'Successful termination' : lts ? 'No enabled actions' : ''}</span>`;
    return `<section class="panel graph-panel"><div class="panel-header"><div><h2 class="panel-title">Labelled transition system</h2><span class="panel-kicker">${lts ? escapeHtml(lts.name) : 'No target'}</span></div><div class="graph-tabs" role="group" aria-label="Graph transformation"><button class="graph-tab" data-action="SET_GRAPH_MODE" data-mode="original" aria-pressed="${state.graphMode === 'original'}" ${!lts || state.stale ? 'disabled' : ''}>Original</button><button class="graph-tab" data-action="SET_GRAPH_MODE" data-mode="minimal" aria-pressed="${state.graphMode === 'minimal'}" ${!lts || state.stale ? 'disabled' : ''}>Minimize</button><button class="graph-tab" data-action="SET_GRAPH_MODE" data-mode="deterministic" aria-pressed="${state.graphMode === 'deterministic'}" ${!lts || state.stale ? 'disabled' : ''}>Determinize</button></div></div><div class="graph-canvas${state.stale ? ' stale' : ''}">${canvas}</div><div class="state-inspector"><span class="state-label">${current === undefined ? 'No current state' : `State ${current} · ${outgoing.length} enabled`}</span>${chips}<span style="margin-left:auto"></span><button class="button button-small button-quiet" data-action="EXPORT_DOT" ${!lts ? 'disabled' : ''}>DOT</button><button class="button button-small button-quiet" data-action="EXPORT_SVG" ${!lts || layoutLimited ? 'disabled' : ''}>SVG</button></div></section>`;
  }

  function tracePanelView(state) {
    const trace = state.trace;
    const steps = trace.edges.map((edge, index) => `<button class="trace-step ${index < trace.cursor ? 'done' : ''}" data-action="TRACE_SEEK" data-cursor="${index + 1}" ${index === trace.cursor - 1 ? 'aria-current="step"' : ''}>${index === trace.cycleStart ? '<span class="cycle-marker">Cycle begins</span>' : ''}<small>s${edge.from} → s${edge.to}</small>${escapeHtml(edge.action)}</button>`).join('');
    const hasNext = state.graph && (trace.cursor < trace.edges.length || trace.cycleStart !== undefined || state.graph.transitions.some(edge => edge.from === currentState(state)));
    return `<section class="panel trace-panel"><div class="panel-header"><div><h2 class="panel-title">Trace tape</h2><span class="panel-kicker">${trace.cycleStart === undefined ? 'Manual execution or finite witness' : `Cycle starts after ${trace.cycleStart} prefix steps`}</span></div><div class="trace-controls"><button class="button button-small button-quiet" data-action="TRACE_BACK" ${!trace.cursor ? 'disabled' : ''} title="Step back">${icon('back')}</button><button class="button button-small" data-action="TRACE_NEXT" ${!hasNext || state.stale ? 'disabled' : ''}>Step</button><button class="button button-small" data-action="TRACE_PLAY" ${!hasNext || state.stale ? 'disabled' : ''}>${icon(trace.playing ? 'pause' : 'play')} ${trace.playing ? 'Pause' : 'Play'}</button><button class="button button-small button-quiet" data-action="TRACE_RESET" ${!trace.edges.length ? 'disabled' : ''} title="Reset trace">${icon('reset')}</button></div></div><div class="trace-tape"><div class="trace-origin">s${state.graph?.initial ?? '—'}<br>start</div>${steps || '<span class="trace-empty">Choose an enabled action above, run a check, or play the first available transition.</span>'}</div></section>`;
  }

  function analysisResultView(state) {
    if (state.operationError) return `<div class="analysis-result"><div><span class="badge badge-error">Could not complete</span><h3>${escapeHtml(state.operationError)}</h3><p>Try the original graph or a smaller model.</p></div></div>`;
    if (!state.analysis) return '<p class="analysis-placeholder">Run a check on the original, fully compiled LTS. If a violation is found, its witness can be loaded onto the trace tape.</p>';
    const { check, result } = state.analysis;
    const witness = analysisWitness(state.analysis);
    let badge;
    let title;
    let detail;
    if (check === 'safety') {
      badge = result.kind === 'safe' ? 'safe' : 'warning';
      title = result.kind === 'safe' ? 'No reachable deadlock or ERROR state' : result.kind === 'deadlock' ? `Deadlock at state ${result.state}` : `ERROR reached at state ${result.state}`;
      detail = result.kind === 'safe' ? 'Safety analysis explored the reachable graph.' : `Shortest witness · ${result.trace.length} transition${result.trace.length === 1 ? '' : 's'}`;
    } else if (check === 'progress') {
      badge = result.length ? 'warning' : 'safe';
      title = result.length ? `${result.length} progress violation${result.length === 1 ? '' : 's'}` : 'All declared progress properties hold';
      detail = result.length ? `${result[0].property} can be avoided forever under fair choice.` : 'Terminal strongly connected components contain every required action set.';
    } else if (check === 'livelock') {
      badge = result ? 'warning' : 'safe';
      title = result ? 'Reachable internal-action cycle found' : 'No reachable internal-action cycle';
      detail = result ? 'This explicit extension does not require the cycle to be terminal.' : 'No cycle consists entirely of tau transitions.';
    } else {
      badge = result.kind === 'violation' ? 'warning' : result.kind === 'satisfied' ? 'safe' : 'neutral';
      title = result.kind === 'violation' ? 'FLTL assertion violated' : result.kind === 'satisfied' ? 'FLTL assertion satisfied' : 'Assertion check inconclusive';
      detail = result.kind === 'violation' ? `${result.prefix.length} prefix steps · ${result.cycle.length} cycle steps${result.stuttering ? ' · stuttering witness' : ''}` : result.kind === 'satisfied' ? `Checked with fair choice ${state.fairChoice ? 'enabled' : 'disabled'}.` : 'The assertion tableau reached its state limit.';
    }
    return `<div class="analysis-result"><div><span class="badge badge-${badge}">${check === 'assertion' ? escapeHtml(state.selectedAssertion) : check}</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(detail)}</p></div>${witness ? '<button class="button button-amber button-small" data-action="SHOW_WITNESS">Show witness</button>' : ''}</div>`;
  }

  function analysisPanelView(state) {
    const assertionOptions = Object.keys(state.assertions).map(name => `<option value="${escapeHtml(name)}" ${state.selectedAssertion === name ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');
    return `<section class="panel analysis-panel"><div class="panel-header"><h2 class="panel-title">Verification</h2><div class="analysis-controls">${state.selectedCheck === 'assertion' ? `<select class="check-select" id="assertion-select" aria-label="FLTL assertion">${assertionOptions}</select><label class="panel-kicker"><input id="fair-choice" type="checkbox" ${state.fairChoice ? 'checked' : ''}> fair choice</label>` : ''}<select class="check-select" id="check-select" aria-label="Verification check"><option value="safety" ${state.selectedCheck === 'safety' ? 'selected' : ''}>Safety</option><option value="progress" ${state.selectedCheck === 'progress' ? 'selected' : ''} ${!state.progress.length ? 'disabled' : ''}>Progress (${state.progress.length})</option><option value="livelock" ${state.selectedCheck === 'livelock' ? 'selected' : ''}>Livelock</option><option value="assertion" ${state.selectedCheck === 'assertion' ? 'selected' : ''} ${!assertionOptions ? 'disabled' : ''}>FLTL assertion</option></select><button class="button button-small" data-action="RUN_ANALYSIS" ${!state.original || state.stale ? 'disabled' : ''}>Run check</button></div></div><div class="analysis-body">${analysisResultView(state)}</div></section>`;
  }

  function walkthroughView(state) {
    const selected = WALKTHROUGHS.find(item => item.id === state.walkthrough.id) ?? WALKTHROUGHS[0];
    const tabs = WALKTHROUGHS.map(item => `<button class="button button-small walkthrough-tab" data-action="SELECT_WALKTHROUGH" data-id="${item.id}" aria-pressed="${item.id === selected.id}">${item.name}</button>`).join('');
    const steps = selected.steps.map((step, index) => `<button class="button button-small ${index < state.walkthrough.index ? 'done' : ''}" data-action="WALKTHROUGH_STEP" data-index="${index}" ${index !== state.walkthrough.index ? 'disabled' : ''}>${index < state.walkthrough.index ? '✓ ' : `${index + 1}. `}${step.label}</button>`).join('');
    return `<details class="walkthrough" ${state.walkthroughOpen ? 'open' : ''}><summary data-action="TOGGLE_WALKTHROUGH">Guided prototype walkthroughs · press real actions and inspect the current state</summary><div class="walkthrough-body"><div class="walkthrough-tabs">${tabs}</div><p class="walkthrough-description">${selected.description}</p><div class="walkthrough-steps">${steps}</div><div class="state-readout"><span>File <strong>${escapeHtml(state.fileName)}</strong></span><span>Origin <strong>${state.origin.kind}${state.origin.edited ? ' · edited' : ''}</strong></span><span>Compilation <strong>${state.diagnostics.length ? 'invalid' : state.stale ? 'stale' : state.original ? 'ready' : 'empty'}</strong></span><span>Graph <strong>${state.graph ? `${state.graph.states.length} states · ${state.graph.transitions.length} transitions` : 'none'}</strong></span><span>Trace <strong>${state.trace.cursor}/${state.trace.edges.length} steps</strong></span><span>Local copies <strong>${state.localModels.length}</strong></span></div></div></details>`;
  }

  function workbenchView(state) {
    return `<div class="workbench-page"><div class="workbench-heading"><div class="file-identity"><h1 class="hidden">FSP workbench</h1><input id="file-name" aria-label="File name" value="${escapeHtml(state.fileName)}"><span class="badge ${state.diagnostics.length ? 'badge-error' : state.stale ? 'badge-warning' : 'badge-neutral'}">${state.diagnostics.length ? 'Invalid' : state.stale ? 'Needs compile' : state.origin.kind === 'local' ? 'Saved locally' : 'Ready'}</span></div><div class="workbench-actions"><button class="button button-small" data-action="IMPORT_FSP">${icon('upload')} Import .fsp</button><button class="button button-small" data-action="EXPORT_FSP">${icon('download')} Export .fsp</button>${state.origin.kind === 'local' ? '<button class="button button-small button-quiet" data-action="DELETE_LOCAL">Delete local copy</button>' : ''}<button class="button button-small" data-action="SAVE_MODEL">${icon('save')} Save to browser</button></div></div><div class="workbench-grid">${libraryView(state)}${editorView(state)}<div class="right-stack">${graphPanelView(state)}${tracePanelView(state)}${analysisPanelView(state)}</div></div>${walkthroughView(state)}</div>`;
  }

  function download(fileName, contents, type) {
    const blob = new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function dotExport(lts) {
    const quote = value => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
    return `digraph ${quote(lts.name)} {\n  rankdir=LR;\n  node [shape=circle, fontname="monospace"];\n  ${lts.states.map(state => `${quote(state.id)} [label=${quote(state.id)}${state.kind === 'error' ? ', color="red"' : state.kind === 'end' ? ', peripheries=2' : ''}];`).join('\n  ')}\n  ${lts.transitions.map(edge => `${quote(edge.from)} -> ${quote(edge.to)} [label=${quote(edge.action)}];`).join('\n  ')}\n}\n`;
  }

  function start() {
    const root = document.getElementById('app');
    const fileInput = document.getElementById('file-input');
    let persisted = {};
    let storageAvailable = true;
    try {
      persisted = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    } catch {
      storageAvailable = false;
    }
    let state = initialState(persisted);
    state = { ...state, view: location.hash === '#workbench' ? 'workbench' : location.hash.startsWith('#guide') ? 'guide' : 'home' };
    let toastTimer;
    let playTimer;
    let editTimer;

    function persist() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          source: state.source, fileName: state.fileName, origin: state.origin,
          localModels: state.localModels, savedAt: Date.now(),
        }));
        storageAvailable = true;
        state.savedAt = Date.now();
      } catch {
        storageAvailable = false;
      }
    }

    function toast(message) {
      const element = document.getElementById('toast');
      element.textContent = message;
      element.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => element.classList.add('hidden'), 2600);
    }

    function render() {
      const content = state.view === 'workbench' ? workbenchView(state) : state.view === 'guide' ? guideView() : homeView();
      root.innerHTML = `<div class="shell">${header(state)}${prototypeNote()}<main id="main-content">${content}</main>${footer()}</div>`;
      const storage = document.getElementById('storage-label');
      if (storage) storage.textContent = storageAvailable ? state.savedAt ? 'Saved locally' : 'Local-first' : 'In-memory only';
      document.title = `${state.view === 'workbench' ? 'Workbench' : state.view === 'guide' ? 'FSP concepts' : 'LTSA.ts'} — LTSA.ts`;
      if (state.trace.playing && !playTimer) {
        playTimer = setInterval(() => {
          const before = state.trace.cursor;
          const count = state.trace.edges.length;
          dispatch({ type: 'TRACE_NEXT' });
          if (!state.trace.playing || before === state.trace.cursor && count === state.trace.edges.length) {
            dispatch({ type: 'TRACE_STOP' });
          }
        }, 700);
      } else if (!state.trace.playing && playTimer) {
        clearInterval(playTimer);
        playTimer = undefined;
      }
    }

    function dispatch(action, options = {}) {
      state = reduce(state, action);
      if (['EDIT_SOURCE', 'RENAME', 'SAVE_MODEL', 'OPEN_EXAMPLE', 'OPEN_LOCAL', 'NEW_FILE', 'IMPORT_FILE', 'DELETE_LOCAL'].includes(action.type)) persist();
      if (options.render !== false) render();
    }

    root.addEventListener('click', event => {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = { type: target.dataset.action };
      if (target.dataset.id) action.id = target.dataset.id;
      if (target.dataset.state) action.state = Number(target.dataset.state);
      if (target.dataset.mode) action.mode = target.dataset.mode;
      if (target.dataset.actionName) action.action = target.dataset.actionName;
      if (target.dataset.to) action.to = Number(target.dataset.to);
      if (target.dataset.cursor) action.cursor = Number(target.dataset.cursor);
      if (target.dataset.index) action.index = Number(target.dataset.index);
      if (action.type === 'OPEN_EXAMPLE' || action.type === 'OPEN_LOCAL' || action.type === 'NEW_FILE') {
        dispatch(action);
        if (state.view !== 'workbench') location.hash = '#workbench';
      } else if (action.type === 'IMPORT_FSP') fileInput.click();
      else if (action.type === 'EXPORT_FSP') {
        download(state.fileName.endsWith('.fsp') ? state.fileName : `${state.fileName}.fsp`, state.source, 'text/plain;charset=utf-8');
        toast('FSP exported.');
      } else if (action.type === 'EXPORT_DOT' && state.graph) {
        download(`${state.graph.name.toLowerCase()}.dot`, dotExport(state.graph), 'text/vnd.graphviz;charset=utf-8');
        toast('Complete graph exported as DOT.');
      } else if (action.type === 'EXPORT_SVG' && state.graph) {
        download(`${state.graph.name.toLowerCase()}.svg`, graphSvg(state), 'image/svg+xml;charset=utf-8');
        toast('Visible graph exported as SVG.');
      } else if (action.type === 'SHOW_DIAGNOSTIC') {
        const editor = document.getElementById('source-editor');
        editor.focus();
        editor.setSelectionRange(Number(target.dataset.offset), Number(target.dataset.offset) + Number(target.dataset.length));
      } else if (action.type === 'SAVE_MODEL') {
        dispatch(action);
        toast(state.origin.kind === 'local' ? `Saved ${state.fileName} locally.` : 'Saved locally.');
      } else if (action.type === 'DELETE_LOCAL') {
        dispatch(action);
        toast('Local copy deleted. Bundled examples are unchanged.');
      } else if (action.type === 'TOGGLE_WALKTHROUGH') {
        event.preventDefault();
        dispatch(action);
      } else if (action.type === 'SELECT_WALKTHROUGH') {
        const scenario = WALKTHROUGHS.find(item => item.id === action.id);
        dispatch(scenario.reset);
        dispatch(action);
      } else if (action.type === 'WALKTHROUGH_STEP') {
        const scenario = WALKTHROUGHS.find(item => item.id === state.walkthrough.id);
        const step = scenario.steps[action.index];
        dispatch(step.action);
        if (step.then) dispatch(step.then);
        dispatch({ type: 'ADVANCE_WALKTHROUGH' });
      } else dispatch(action);
    });

    root.addEventListener('keydown', event => {
      const target = event.target.closest('.graph-node[data-action="SELECT_STATE"]');
      if (target && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        dispatch({ type: 'SELECT_STATE', state: Number(target.dataset.state) });
      }
      if (event.target.id === 'source-editor' && event.key === 'Tab') {
        event.preventDefault();
        const editor = event.target;
        const start = editor.selectionStart;
        const source = `${editor.value.slice(0, start)}  ${editor.value.slice(editor.selectionEnd)}`;
        dispatch({ type: 'EDIT_SOURCE', source }, { render: false });
        editor.value = source;
        editor.setSelectionRange(start + 2, start + 2);
      }
    });

    root.addEventListener('input', event => {
      if (event.target.id === 'source-editor') {
        dispatch({ type: 'EDIT_SOURCE', source: event.target.value }, { render: false });
        const start = event.target.selectionStart;
        const end = event.target.selectionEnd;
        clearTimeout(editTimer);
        editTimer = setTimeout(() => {
          render();
          const editor = document.getElementById('source-editor');
          editor.focus();
          editor.setSelectionRange(start, end);
          editor.scrollTop = event.target.scrollTop;
        }, 160);
      } else if (event.target.id === 'file-name') {
        dispatch({ type: 'RENAME', fileName: event.target.value }, { render: false });
      }
    });

    root.addEventListener('change', event => {
      if (event.target.id === 'target-select') dispatch({ type: 'SET_TARGET', target: event.target.value });
      else if (event.target.id === 'check-select') dispatch({ type: 'SET_CHECK', check: event.target.value });
      else if (event.target.id === 'assertion-select') dispatch({ type: 'SET_ASSERTION', name: event.target.value });
      else if (event.target.id === 'fair-choice') dispatch({ type: 'TOGGLE_FAIR' });
    });

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;
      dispatch({ type: 'IMPORT_FILE', source: await file.text(), fileName: file.name });
      fileInput.value = '';
      toast(`Imported ${file.name}.`);
    });

    addEventListener('hashchange', () => {
      state = reduce(state, { type: 'SET_VIEW', view: location.hash === '#workbench' ? 'workbench' : location.hash.startsWith('#guide') ? 'guide' : 'home' });
      render();
    });
    render();
  }

  globalThis.LTSAWorkflow = { EXAMPLES, WALKTHROUGHS, initialState, reduce, currentState, analysisWitness };
  if (typeof document !== 'undefined') start();
})();
