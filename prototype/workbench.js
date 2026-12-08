(() => {
  'use strict';

  const STORAGE_KEY = 'ltsa.ts.workbench.models.v1';
  const MAX_FILE_BYTES = 2 * 1024 * 1024;
  const MAX_SAVED_MODELS = 50;
  const MAX_SVG_STATES = 80;
  const MAX_SVG_TRANSITIONS = 280;
  const MAX_TRACE_VISIBLE = 160;
  const TEXT_PAGE = 400;

  // These models were written for this prototype. Each is complete and can be
  // compiled without imports, a server, or definitions from another example.
  const EXAMPLES = [
    {
      id: 'signal', title: 'Two-phase latch', token: 'a -> P', badge: 'Cycle',
      description: 'Action prefix and recursion describe a repeating close/open cycle, with a clean retirement branch.',
      snippet: 'LATCH = (close -> open -> LATCH | retire -> END).', home: true,
      source: `// A repeatable latch that can also terminate cleanly.\nLATCH = (close -> open -> LATCH\n        |retire -> END).`,
    },
    {
      id: 'conditional', title: 'Conditional channels', token: 'if then else', badge: 'Choice',
      description: 'A parameter selects a publisher or subscriber continuation before the processes are composed.',
      snippet: 'if ID == ACTIVE then publish else subscribe',
      source: `const ACTIVE = 0\n\nCHANNEL(ID=0) =\n  if ID == ACTIVE\n  then (publish -> END)\n  else (subscribe -> END).\n\n||DUPLEX = (CHANNEL(0) || CHANNEL(1)).`,
    },
    {
      id: 'guards', title: 'Guarded gauge', token: 'when (B)', badge: 'Bounded',
      description: 'Guards enable raising below the upper bound and lowering above zero; invalid boundary actions disappear.',
      snippet: 'when n < 2 raise[n] -> LEVEL[n+1]',
      source: `GAUGE = LEVEL[0],\nLEVEL[n:0..2] =\n  (when n < 2 raise[n] -> LEVEL[n+1]\n  |when n > 0 lower[n] -> LEVEL[n-1]).`,
    },
    {
      id: 'constant', title: 'Constant-step accumulator', token: 'const', badge: 'Bounded',
      description: 'A named integer fixes the capacity used by both the index domain and the transition guards.',
      snippet: 'const MAX = 2', home: true,
      source: `const MAX = 2\n\nACCUMULATOR = SLOT[0],\nSLOT[n:0..MAX] =\n  (when n < MAX add -> SLOT[n+1]\n  |when n > 0 remove -> SLOT[n-1]).`,
    },
    {
      id: 'range', title: 'Ranged lift', token: 'range', badge: 'Indexed',
      description: 'A reusable range names the floors. Indexed actions record which floor produced each transition.',
      snippet: 'range FLOOR = 0..3',
      source: `range FLOOR = 0..3\n\nLIFT = AT[0],\nAT[f:FLOOR] =\n  (when f < 3 up[f] -> AT[f+1]\n  |when f > 0 down[f] -> AT[f-1]).`,
    },
    {
      id: 'crew', title: 'Replicated task crew', token: 'forall', badge: '8 states',
      description: 'Three labelled copies of one task process interleave independently without sharing their local actions.',
      snippet: 'forall [i:1..3] agent[i]:TASK', home: true,
      source: `TASK = (begin -> finish -> TASK).\n\n||TEAM = forall [i:1..3] agent[i]:TASK.`,
    },
    {
      id: 'deadlock', title: 'Abandoned resource', token: 'property / ||', badge: 'Deadlock',
      description: 'The client stops after claiming a resource while its peer still requires release. Safety finds the shortest witness.',
      snippet: 'CLIENT = (claim -> STOP).', home: true, badgeClass: 'warning',
      source: `RESOURCE = (claim -> release -> RESOURCE).\nCLIENT = (claim -> STOP).\n\n||BAD_SESSION = (RESOURCE || CLIENT).`,
    },
    {
      id: 'progress', title: 'Unanswered poller', token: 'progress', badge: 'Progress',
      description: 'One branch enters a closed retry cycle where answer is no longer enabled, violating fair progress.',
      snippet: 'progress ANSWER = {answer}', badgeClass: 'warning',
      source: `POLLER = (ask -> DECIDE),\nDECIDE = (ignore -> LOOP\n         |answer -> END),\nLOOP = (retry -> LOOP).\n\nprogress ANSWER = {answer}`,
    },
    {
      id: 'assertion', title: 'Outstanding request', token: 'assert / fluent', badge: 'LTL',
      description: 'A discarded request enters a closed defer cycle while its fluent remains outstanding, violating the assertion.',
      snippet: 'assert COMPLETES = [](Outstanding -> <> !Outstanding)', badgeClass: 'warning',
      source: `DESK = (request -> DECIDE),\nDECIDE = (discard -> PENDING\n         |fulfil -> END),\nPENDING = (defer -> PENDING).\n\nfluent Outstanding = <request, fulfil>\nassert COMPLETES = [](Outstanding -> <> !Outstanding)`,
    },
    {
      id: 'minimal', title: 'Equivalent branches', token: 'minimize', badge: 'Reduced',
      description: 'Different branch names reach observationally equivalent continuations, which the minimized view merges.',
      snippet: 'LEFT and RIGHT both pulse back to CHOICE.',
      source: `CHOICE = (left -> LEFT\n         |right -> RIGHT),\nLEFT = (pulse -> CHOICE),\nRIGHT = (pulse -> CHOICE).`,
    },
  ];

  const state = {
    route: 'home',
    modelName: 'Two-phase latch',
    source: EXAMPLES[0].source,
    target: '',
    compiledSelection: '',
    result: null,
    minimized: null,
    diagnostics: [],
    warnings: [],
    stale: false,
    compileFailed: false,
    compileAttempted: false,
    graphView: 'original',
    graphError: '',
    trace: [],
    cursor: 0,
    cycleStart: null,
    cycleLength: 0,
    selectedState: null,
    playing: false,
    textLimit: TEXT_PAGE,
    checkKind: 'safety',
    analysis: { type: 'idle' },
    saved: [],
    storage: null,
    storageError: '',
    saveStatus: 'Example',
  };

  const refs = {};
  let playbackTimer = null;
  let toastTimer = null;

  function h(tag, props, ...children) {
    const element = document.createElement(tag);
    if (typeof props === 'string') props = { class: props };
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') element.className = value;
        else if (key === 'text') element.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
        else if (key === 'value') element.value = value;
        else if (key === 'checked' || key === 'disabled') element[key] = Boolean(value);
        else element.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
  }

  function s(tag, attrs = {}, text) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) element.setAttribute(key, String(value));
    }
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function clear(element) {
    element.replaceChildren();
  }

  function button(label, onClick, className = 'button') {
    return h('button', { class: className, type: 'button', onclick: onClick }, label);
  }

  function badge(text, kind = 'neutral') {
    return h('span', { class: `badge badge-${kind}`, text });
  }

  function icon(name) {
    const paths = {
      play: 'M5 3.5 12 8l-7 4.5z',
      plus: 'M8 3v10M3 8h10',
      back: 'm10.5 3-5 5 5 5M5.5 8H13',
      forward: 'm5.5 3 5 5-5 5M10.5 8H3',
      reset: 'M3 6V2.5M3 6h3.5M3.4 5.8a5.2 5.2 0 1 1-.2 4.4',
      save: 'M3 2.5h8l2 2v9H3zM5 2.5v4h6v-4M5 13.5v-4h6v4',
      import: 'M8 2v8m-3-3 3 3 3-3M3 11v3h10v-3',
      export: 'M8 10V2m-3 3 3-3 3 3M3 10v4h10v-4',
      compile: 'M3 8h3l1.5-4 2 8 1.5-4h2',
    };
    const image = s('svg', { class: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    image.append(s('path', { d: paths[name] || paths.play, fill: name === 'play' ? 'currentColor' : 'none' }));
    return image;
  }

  function actionButton(label, iconName, onClick, primary = false) {
    const control = button('', onClick, `button${primary ? ' button-primary' : ''}`);
    control.append(icon(iconName), document.createTextNode(label));
    return control;
  }

  function routeLink(route, label, className = '', scrollTo) {
    return h('a', {
      class: className, href: `#/${route === 'home' ? '' : route}`,
      onclick: (event) => {
        if (!scrollTo) return;
        event.preventDefault();
        if (state.route !== route) location.hash = `#/${route === 'home' ? '' : route}`;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          document.getElementById(scrollTo)?.scrollIntoView({ block: 'start' });
        }));
      },
    }, label);
  }

  function brandMark() {
    const image = s('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 });
    image.append(
      s('path', { d: 'M5 5 15 5M5 5l4 10M15 5l-6 10M5 15h10' }),
      s('circle', { cx: 5, cy: 5, r: 2, fill: 'currentColor', stroke: 'none' }),
      s('circle', { cx: 15, cy: 5, r: 2, fill: 'currentColor', stroke: 'none' }),
      s('circle', { cx: 5, cy: 15, r: 2, fill: 'currentColor', stroke: 'none' }),
      s('circle', { cx: 15, cy: 15, r: 2, fill: 'currentColor', stroke: 'none' }),
    );
    return image;
  }

  function shell(route, main) {
    const app = document.getElementById('app');
    clear(app);
    main.id = 'main-content';
    main.tabIndex = -1;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Primary navigation' },
      routeLink('home', 'Overview'), routeLink('guide', 'FSP & LTS guide'), routeLink('home', 'Examples', '', 'examples'));
    for (const link of nav.querySelectorAll('a')) {
      const isHomeExamples = link.textContent === 'Examples';
      if ((route === 'home' && link.textContent === 'Overview') || (route === 'guide' && link.textContent.includes('guide'))) {
        link.setAttribute('aria-current', 'page');
      }
      if (isHomeExamples) link.removeAttribute('aria-current');
    }
    const storagePill = h('span', { class: 'local-pill', title: state.storage ? 'Named models can be saved in this browser.' : 'Browser storage is unavailable; source export still works.' },
      h('span', { class: 'local-dot', 'aria-hidden': 'true' }),
      h('span', { text: state.storage ? 'Local-first' : 'Session only' }));
    const header = h('header', 'topbar', h('div', 'topbar-inner',
      h('div', 'top-actions',
        h('a', { class: 'brand', href: '#/', 'aria-label': 'LTSA.ts overview' }, h('span', 'brand-mark', brandMark()), h('span', { text: 'LTSA.ts' })),
        h('span', { class: 'version', text: 'browser prototype' })),
      nav,
      h('div', 'top-actions', storagePill, routeLink('workbench', 'Open workbench', 'button button-primary'))));
    const note = h('div', 'prototype-note', h('div', 'prototype-note-inner',
      h('strong', { text: 'Prototype' }),
      h('span', { text: 'Compilation and checks run on this page’s main thread. Source stays in your browser; no files are uploaded.' })));
    const footer = h('footer', 'footer', h('div', 'footer-inner',
      h('span', { text: 'LTSA.ts — Finite State Processes, compiled to labelled transition systems.' }),
      h('span', { text: 'Local source · deterministic rendering · no telemetry' })));
    app.append(h('div', 'shell', header, note, main, footer));
  }

  function heroSpecimen() {
    const image = s('svg', { viewBox: '0 0 250 180', role: 'img', 'aria-label': 'A two-state LTS with close and open actions' });
    const defs = s('defs');
    const marker = s('marker', { id: 'hero-arrow', markerWidth: 7, markerHeight: 7, refX: 6, refY: 3.5, orient: 'auto' });
    marker.append(s('path', { d: 'M0 0 7 3.5 0 7z', fill: '#6e7977' }));
    defs.append(marker);
    image.append(defs,
      s('path', { class: 'inline-edge', d: 'M65 90 C90 25 160 25 185 90' }),
      s('path', { class: 'inline-edge', d: 'M185 90 C160 155 90 155 65 90' }),
      s('circle', { class: 'inline-state inline-state-current', cx: 65, cy: 90, r: 21 }),
      s('circle', { class: 'inline-state', cx: 185, cy: 90, r: 21 }),
      s('text', { class: 'inline-label', x: 125, y: 37, 'text-anchor': 'middle' }, 'close'),
      s('text', { class: 'inline-label', x: 125, y: 151, 'text-anchor': 'middle' }, 'open'),
      s('text', { x: 65, y: 94, 'text-anchor': 'middle', fill: '#1e1b17', 'font-family': 'monospace', 'font-size': 11 }, '0'),
      s('text', { x: 185, y: 94, 'text-anchor': 'middle', fill: '#1e1b17', 'font-family': 'monospace', 'font-size': 11 }, '1'));
    return h('div', 'hero-specimen',
      h('div', 'specimen-head', h('span', { text: 'latch.fsp' }), h('span', { text: 'LTS · original' })),
      h('div', 'specimen-body',
        h('pre', { class: 'specimen-code', text: 'LATCH =\n  (close\n    -> open\n    -> LATCH).' }),
        h('div', 'specimen-graph', image)),
      h('div', { class: 'specimen-caption', text: '2 states · 2 transitions · one repeatable cycle' }));
  }

  function homePage() {
    const main = h('main');
    const hero = h('section', 'hero', h('div', 'page hero-grid',
      h('div', '',
        h('p', { class: 'eyebrow', text: 'Finite State Processes → Labelled Transition Systems' }),
        h('h1', { text: 'See what a concurrent system can do.' }),
        h('p', { class: 'lede', text: 'Write FSP, compile it into an LTS, and inspect every reachable behaviour. Step through executions, minimize the graph, and replay safety or progress witnesses—without installing Java or sending source to a server.' }),
        h('div', 'hero-actions', routeLink('workbench', 'Start modelling', 'button button-primary'), routeLink('guide', 'Learn FSP notation', 'button'))),
      heroSpecimen()));
    const principles = h('section', 'page principles',
      h('div', 'section-heading', h('div', '', h('p', { class: 'eyebrow', text: 'From notation to evidence' }), h('h2', { text: 'A small language with operational meaning' })),
        h('p', { text: 'FSP names actions and continuations. The compiler turns those definitions into states and labelled transitions that can be explored and checked.' })),
      h('div', 'principle-grid',
        principle('a -> P', 'Action prefix', 'Perform a visible action, then continue as P. Recursive references create cycles.'),
        principle('P || Q', 'Parallel composition', 'Independent actions interleave; shared actions synchronize the participating processes.'),
        principle('[] / <> ', 'Safety and progress', 'Find reachable errors and deadlocks, or fair cycles that avoid required actions.'),
        principle('0 —act→ 1', 'Inspectable witnesses', 'Replay a shortest failure trace or a cycle witness instead of reading only a pass/fail verdict.')));
    const cards = EXAMPLES.filter(example => example.home).map(exampleCard);
    const examples = h('section', { class: 'page examples-section', id: 'examples' },
      h('div', 'section-heading', h('div', '', h('p', { class: 'eyebrow', text: 'Runnable models' }), h('h2', { text: 'Open an example. Change one rule.' })),
        h('p', { text: 'Each model is self-contained. Open it in the workbench, compile the target, and compare the original and minimized LTS.' })),
      h('div', 'example-grid', cards));
    main.append(hero, principles, examples);
    return main;
  }

  function principle(token, title, copy) {
    return h('article', 'principle', h('code', { class: 'principle-token', text: token }), h('h3', { text: title }), h('p', { text: copy }));
  }

  function exampleCard(example) {
    return h('article', 'example-card',
      h('div', '',
        h('div', 'example-card-top', h('h3', { text: example.title }), badge(example.badge, example.badgeClass || 'neutral')),
        h('p', { text: example.description })),
      h('code', { text: example.snippet }),
      button('Open in workbench', () => openExample(example.id), 'button button-small'));
  }

  function guideCard(example, heading, explanation) {
    return h('article', 'guide-card',
      h('div', 'example-card-top', h('h3', { text: heading }), h('code', { class: 'principle-token', text: example.token })),
      h('p', { text: explanation }),
      h('pre', { text: example.source }),
      h('div', 'hero-actions', button(`Run ${example.title}`, () => openExample(example.id), 'button button-small')));
  }

  function guidePage() {
    const byId = Object.fromEntries(EXAMPLES.map(example => [example.id, example]));
    const index = h('aside', 'guide-index', h('strong', { class: 'library-label', text: 'Concept index' }),
      h('nav', { 'aria-label': 'Guide sections' },
        h('a', { href: '#/guide', onclick: event => scrollGuide(event, 'guide-core'), text: 'Process algebra & LTSs' }),
        h('a', { href: '#/guide', onclick: event => scrollGuide(event, 'guide-parameters'), text: 'Parameters & guards' }),
        h('a', { href: '#/guide', onclick: event => scrollGuide(event, 'guide-verification'), text: 'Replication & verification' })));
    const content = h('div', '',
      h('section', { class: 'guide-section', id: 'guide-core' },
        h('p', { class: 'eyebrow', text: 'Operational semantics' }), h('h2', { text: 'Processes become transition systems' }),
        h('p', { class: 'lede', text: 'An FSP process is a pattern of possible actions. Compiling performs reachability: each distinct continuation becomes a state, and each possible action becomes a labelled edge. STOP has no outgoing actions and is reported as deadlock; END denotes successful termination.' }),
        h('div', 'guide-cards',
          guideCard(byId.signal, 'Action prefix & recursion', 'close moves to a continuation that offers open. Returning to LATCH closes the cycle. Choice with | offers more than one next action.'),
          guideCard(byId.minimal, 'Choice & equivalent states', 'Choice can lead to different local names with identical future behaviour. Minimization preserves observable transitions while merging those equivalent states.'))),
      h('section', { class: 'guide-section', id: 'guide-parameters' },
        h('p', { class: 'eyebrow', text: 'Finite parameter expansion' }), h('h2', { text: 'Choose continuations and constrain actions' }),
        h('p', { text: 'Parameters, constants, and ranges are evaluated during compilation. Every referenced index must remain inside its declared finite domain.' }),
        h('div', 'guide-cards',
          guideCard(byId.conditional, 'if / then / else', 'if selects an entire process continuation. Here the constant and the ID argument decide whether each composed channel publishes or subscribes.'),
          guideCard(byId.guards, 'Guarded actions with when', 'when attaches a boolean condition to one action branch. Unlike if, it does not choose between process expressions; it enables or disables that transition.'),
          guideCard(byId.constant, 'Named constants with const', 'const gives an integer expression a reusable name. Changing MAX consistently changes both the valid indices and the enabled guards.'),
          guideCard(byId.range, 'Reusable domains with range', 'range names a finite integer domain. Use it in square brackets to expand indexed states and action labels.'))),
      h('section', { class: 'guide-section', id: 'guide-verification' },
        h('p', { class: 'eyebrow', text: 'Systems and properties' }), h('h2', { text: 'Replicate, compose, and verify' }),
        h('p', { text: 'A composite definition begins with ||. Processes with the same visible action synchronize on it; disjoint actions interleave. Checks always run on the original, unminimized LTS in this workbench.' }),
        h('div', 'guide-cards',
          guideCard(byId.crew, 'Replication with forall', 'forall expands a composite expression over a finite domain. agent[i]:TASK labels each copy’s alphabet, preventing accidental synchronization between workers.'),
          guideCard(byId.deadlock, 'Safety & shortest traces', 'Safety searches for ERROR or an unexpected state with no outgoing actions. A breadth-first search supplies a shortest reachable witness for replay.'),
          guideCard(byId.progress, 'Progress & cycle witnesses', 'A progress declaration names actions that must occur in fair infinite executions. A violation is shown as a finite prefix followed by a repeatable terminal cycle.'),
          guideCard(byId.assertion, 'Fluents & linear-time assertions', 'A fluent changes value at its start and end actions. Assertions use linear-time temporal operators; violations can also be replayed as a prefix and cycle.'))));
    const main = h('main', 'page guide',
      h('div', 'section-heading', h('div', '', h('p', { class: 'eyebrow', text: 'FSP & LTS introduction' }), h('h1', { text: 'From action rules to reachable behaviour.' }),
        h('p', { class: 'lede', text: 'A practical, runnable introduction to the notation supported by this browser prototype.' })),
        routeLink('workbench', 'Open workbench', 'button button-primary')),
      h('div', 'guide-layout', index, content));
    return main;
  }

  function scrollGuide(event, id) {
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }

  function workbenchPage() {
    const main = h('main', 'workbench-page');
    refs.nameInput = h('input', { type: 'text', value: state.modelName, maxlength: 80, 'aria-label': 'Model name', oninput: event => {
      state.modelName = event.target.value;
      state.saveStatus = 'Not saved';
      renderSaveStatus();
    } });
    refs.saveBadge = badge(state.saveStatus, 'neutral');
    refs.importButton = actionButton('Import', 'import', importSource);
    refs.exportButton = actionButton('Export source', 'export', exportSource);
    refs.saveButton = actionButton('Save locally', 'save', saveCurrent);
    refs.saveButton.disabled = !state.storage;
    const heading = h('div', 'workbench-heading',
      h('div', 'file-identity', refs.nameInput, refs.saveBadge),
      h('div', 'workbench-actions', refs.importButton, refs.exportButton, refs.saveButton));

    refs.libraryList = h('div', 'model-list');
    refs.savedList = h('div', 'model-list');
    refs.savedEmpty = h('p', { class: 'empty-copy' });
    const library = h('section', 'panel library',
      h('div', 'panel-header', h('h2', { class: 'panel-title', text: 'Model library' }), h('span', { class: 'panel-kicker', text: 'local' })),
      h('div', 'library-section', h('h3', { class: 'library-label', text: 'Examples' }), refs.libraryList),
      h('div', 'library-section', h('h3', { class: 'library-label', text: 'Saved in this browser' }), refs.savedEmpty, refs.savedList));

    refs.targetSelect = h('select', { class: 'target-select', 'aria-label': 'Compilation target', onchange: event => {
      if (state.target === event.target.value) return;
      state.target = event.target.value;
      markStale();
    } });
    refs.compileButton = actionButton('Compile & draw', 'compile', compileCurrent, true);
    refs.lineNumbers = h('div', { class: 'line-numbers', 'aria-hidden': 'true', text: '1' });
    refs.editor = h('textarea', { class: 'source-editor', value: state.source, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'FSP source editor', 'aria-describedby': 'editor-status source-diagnostics' });
    refs.editor.addEventListener('input', handleSourceInput);
    refs.editor.addEventListener('scroll', () => { refs.lineNumbers.scrollTop = refs.editor.scrollTop; });
    refs.editor.addEventListener('click', updateEditorMeta);
    refs.editor.addEventListener('keyup', updateEditorMeta);
    refs.editor.addEventListener('select', updateEditorMeta);
    refs.editor.addEventListener('keydown', editorKeydown);
    refs.staleBanner = h('div', { class: 'stale-banner hidden', role: 'status' });
    refs.diagnostics = h('div', { class: 'diagnostics hidden', id: 'source-diagnostics', 'aria-label': 'Source diagnostics' });
    refs.warnings = h('div', { class: 'warning-list hidden', 'aria-label': 'Compiler warnings' });
    refs.editorMeta = h('span', { id: 'editor-status', text: 'Line 1, column 1' });
    refs.sourceStats = h('span', { text: 'Ctrl+Enter to compile' });
    const editorPanel = h('section', 'panel editor-panel',
      h('div', 'panel-header', h('h2', { class: 'panel-title', text: 'FSP source' }),
        h('div', 'editor-toolbar', h('span', { class: 'panel-kicker', text: 'Target' }), refs.targetSelect, refs.compileButton)),
      h('div', 'editor-wrap', refs.lineNumbers, refs.editor),
      refs.staleBanner, refs.diagnostics, refs.warnings,
      h('div', 'editor-footer', refs.editorMeta, refs.sourceStats));

    refs.graphMeta = h('div', 'graph-meta');
    refs.graphCanvas = h('div', { class: 'graph-canvas', role: 'region', 'aria-label': 'Compiled LTS graph' });
    refs.stateInspector = h('div', 'state-inspector');
    refs.graphTabs = h('div', { class: 'graph-tabs', role: 'group', 'aria-label': 'Graph view' });
    const graphPanel = h('section', 'panel graph-panel',
      h('div', 'panel-header', h('h2', { class: 'panel-title', text: 'Labelled transition system' }), refs.graphTabs),
      h('div', 'panel-header', refs.graphMeta),
      refs.graphCanvas, refs.stateInspector);

    refs.traceControls = h('div', 'trace-controls');
    refs.traceTape = h('div', { class: 'trace-tape', role: 'group', 'aria-label': 'Execution trace' });
    refs.traceReadout = h('div', 'state-readout');
    refs.tracePanel = h('section', 'panel trace-panel',
      h('div', 'panel-header', h('h2', { class: 'panel-title', text: 'Trace & simulation' }), refs.traceControls),
      refs.traceTape, refs.traceReadout);

    refs.checkSelect = h('select', { class: 'check-select', 'aria-label': 'Analysis to run', onchange: event => { state.checkKind = event.target.value; } });
    refs.checkButton = button('Run check', runCheck, 'button button-small');
    refs.analysisBody = h('div', { class: 'analysis-body', 'aria-live': 'polite' });
    const analysisPanel = h('section', 'panel analysis-panel',
      h('div', 'panel-header', h('h2', { class: 'panel-title', text: 'Verification' }),
        h('div', 'analysis-controls', refs.checkSelect, refs.checkButton)), refs.analysisBody);

    main.append(heading, h('div', 'workbench-grid', library, editorPanel, h('div', 'right-stack', graphPanel, refs.tracePanel, analysisPanel)));
    return main;
  }

  function openExample(id) {
    const example = EXAMPLES.find(item => item.id === id);
    if (!example) return;
    stopPlayback(false);
    state.modelName = example.title;
    state.source = example.source;
    state.target = '';
    resetCompiled();
    state.saveStatus = 'Example';
    navigateWorkbench();
    toast(`Loaded ${example.title}.`);
  }

  function resetCompiled() {
    state.result = null;
    state.minimized = null;
    state.diagnostics = [];
    state.warnings = [];
    state.stale = false;
    state.compileFailed = false;
    state.compileAttempted = false;
    state.graphView = 'original';
    state.graphError = '';
    state.trace = [];
    state.cursor = 0;
    state.cycleStart = null;
    state.cycleLength = 0;
    state.selectedState = null;
    state.analysis = { type: 'idle' };
    state.textLimit = TEXT_PAGE;
  }

  function navigateWorkbench() {
    if (location.hash === '#/workbench') renderRoute();
    else location.hash = '#/workbench';
  }

  function handleSourceInput(event) {
    state.source = event.target.value;
    state.saveStatus = 'Unsaved changes';
    markStale(false);
    updateLineNumbers();
    updateEditorMeta();
  }

  function markStale(refreshMeta = true) {
    stopPlayback(false);
    state.stale = true;
    state.saveStatus = state.saveStatus === 'Saved locally' ? 'Unsaved changes' : state.saveStatus;
    renderStale();
    renderSaveStatus();
    if (refreshMeta) updateEditorMeta();
  }

  function renderStale() {
    if (!refs.staleBanner) return;
    const visible = state.stale || state.compileFailed;
    refs.staleBanner.classList.toggle('hidden', !visible);
    refs.staleBanner.textContent = state.result
      ? 'Source or target changed since the last successful compile. The graph, trace, and verification result below are stale.'
      : state.compileFailed ? 'Fix the source diagnostics, then choose Compile & draw.' : 'Source changed. Compile to create an LTS.';
    refs.graphCanvas?.classList.toggle('stale', visible && Boolean(state.result));
  }

  function updateLineNumbers() {
    if (!refs.editor) return;
    const count = state.source.split('\n').length;
    let numbers = '';
    for (let line = 1; line <= count; line++) numbers += `${line}\n`;
    refs.lineNumbers.textContent = numbers;
  }

  function updateEditorMeta() {
    if (!refs.editor) return;
    const position = refs.editor.selectionStart || 0;
    const before = refs.editor.value.slice(0, position);
    const line = before.split('\n').length;
    const lastBreak = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'));
    const column = position - lastBreak;
    refs.editorMeta.textContent = `Line ${line}, column ${column} · ${refs.editor.value.split('\n').length} lines`;
    refs.editor.setAttribute('aria-invalid', state.diagnostics.length ? 'true' : 'false');
  }

  function editorKeydown(event) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      compileCurrent();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveCurrent();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      const editor = event.currentTarget;
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.setRangeText('  ', start, end, 'end');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function compileCurrent() {
    stopPlayback(false);
    state.compileAttempted = true;
    state.source = refs.editor ? refs.editor.value : state.source;
    if (!globalThis.LTSA || typeof globalThis.LTSA.compile !== 'function') {
      state.compileFailed = true;
      state.diagnostics = [{ message: 'The local FSP engine did not load. Rebuild or reopen workbench.html.', offset: 0, length: 0 }];
      refreshWorkbench();
      return false;
    }
    let result;
    try {
      result = globalThis.LTSA.compile(state.source, state.target || undefined);
    } catch (error) {
      result = { ok: false, diagnostics: [{ message: `Engine error: ${errorMessage(error)}`, offset: 0, length: 0 }] };
    }
    if (!result.ok) {
      state.compileFailed = true;
      state.diagnostics = result.diagnostics;
      state.warnings = [];
      state.stale = Boolean(state.result);
      refreshWorkbench();
      return false;
    }
    state.result = result;
    state.minimized = null;
    state.compiledSelection = state.target;
    state.diagnostics = [];
    state.warnings = [...result.model.warnings];
    state.compileFailed = false;
    state.stale = false;
    state.graphView = 'original';
    state.graphError = '';
    state.trace = [];
    state.cursor = 0;
    state.cycleStart = null;
    state.cycleLength = 0;
    state.selectedState = result.lts.initial;
    state.textLimit = TEXT_PAGE;
    state.analysis = { type: 'idle' };
    const assertionNames = result.model.assertions.map(({ name }) => name);
    if (state.checkKind.startsWith('assert:') && !assertionNames.includes(state.checkKind.slice(7))) state.checkKind = 'safety';
    refreshWorkbench();
    return true;
  }

  function refreshWorkbench() {
    if (!refs.editor || state.route !== 'workbench') return;
    if (refs.editor.value !== state.source && document.activeElement !== refs.editor) refs.editor.value = state.source;
    if (refs.nameInput.value !== state.modelName && document.activeElement !== refs.nameInput) refs.nameInput.value = state.modelName;
    renderSaveStatus();
    renderTargets();
    renderLibrary();
    renderDiagnostics();
    renderStale();
    renderCheckOptions();
    renderAnalysis();
    renderGraphAndTrace();
    updateLineNumbers();
    updateEditorMeta();
  }

  function renderSaveStatus() {
    if (!refs.saveBadge) return;
    refs.saveBadge.textContent = state.saveStatus;
    refs.saveBadge.className = `badge ${state.saveStatus === 'Saved locally' ? 'badge-safe' : state.saveStatus === 'Unsaved changes' ? 'badge-warning' : 'badge-neutral'}`;
    refs.saveButton.disabled = !state.storage;
    refs.saveButton.title = state.storage ? 'Save this named model in localStorage (Ctrl+S)' : state.storageError || 'Browser storage is unavailable';
  }

  function renderTargets() {
    const select = refs.targetSelect;
    clear(select);
    const currentName = state.result ? state.result.lts.name : '';
    select.append(h('option', { value: '', text: currentName ? `Auto · ${currentName}` : 'Auto target' }));
    const targets = state.result ? state.result.model.targets : [];
    for (const target of targets) select.append(h('option', { value: target, text: target }));
    if (state.target && !targets.includes(state.target)) select.append(h('option', { value: state.target, text: state.target }));
    select.value = state.target;
  }

  function renderLibrary() {
    clear(refs.libraryList);
    for (const example of EXAMPLES) {
      const control = button('', () => openExample(example.id), 'model-button');
      control.setAttribute('aria-current', state.modelName === example.title ? 'true' : 'false');
      control.append(h('span', { text: example.title }), h('small', { text: example.token }));
      refs.libraryList.append(control);
    }
    clear(refs.savedList);
    refs.savedEmpty.textContent = state.storage
      ? state.saved.length ? 'Select a model to restore it.' : 'No named models yet. Use Save locally.'
      : 'Storage is blocked or unavailable. Export source to keep your work.';
    const models = [...state.saved].sort((a, b) => b.savedAt - a.savedAt);
    for (const model of models) {
      const load = button('', () => loadSaved(model.name), 'model-button');
      load.append(h('span', { text: model.name }), h('small', { text: formatDate(model.savedAt) }));
      const remove = button('Remove', () => deleteSaved(model.name), 'button button-quiet button-small');
      remove.setAttribute('aria-label', `Remove saved model ${model.name}`);
      refs.savedList.append(h('div', '', load, remove));
    }
  }

  function renderDiagnostics() {
    clear(refs.diagnostics);
    refs.diagnostics.classList.toggle('hidden', state.diagnostics.length === 0);
    for (const diagnostic of state.diagnostics) {
      const at = offsetPosition(state.source, diagnostic.span?.offset ?? 0);
      const control = button(`Line ${at.line}, column ${at.column}: ${diagnostic.message}`, () => focusDiagnostic(diagnostic), 'diagnostic');
      refs.diagnostics.append(control);
    }
    clear(refs.warnings);
    refs.warnings.classList.toggle('hidden', state.warnings.length === 0);
    for (const warning of state.warnings) {
      const at = offsetPosition(state.source, warning.span?.offset ?? 0);
      refs.warnings.append(h('div', { text: `Warning · line ${at.line}, column ${at.column}: ${warning.message}` }));
    }
  }

  function offsetPosition(source, offset) {
    const safeOffset = Math.max(0, Math.min(Number.isFinite(offset) ? offset : 0, source.length));
    const before = source.slice(0, safeOffset);
    return { line: before.split('\n').length, column: safeOffset - Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) };
  }

  function focusDiagnostic(diagnostic) {
    const start = Math.max(0, Math.min(diagnostic.span?.offset ?? 0, state.source.length));
    const length = Math.max(0, Math.min(diagnostic.span?.length ?? 0, state.source.length - start));
    refs.editor.focus();
    refs.editor.setSelectionRange(start, start + length);
    updateEditorMeta();
  }

  function currentGraph() {
    if (!state.result) return null;
    if (state.graphView !== 'minimized') return state.result.lts;
    if (!state.minimized) {
      const operation = globalThis.LTSA.minimize(state.result.lts);
      if (!operation.ok) throw new Error(operation.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
      state.minimized = operation.value;
    }
    return state.minimized;
  }

  function selectGraphView(view) {
    if (!state.result) return;
    stopPlayback(false);
    if (view === 'minimized' && !state.minimized) {
      try {
        const operation = globalThis.LTSA.minimize(state.result.lts);
        if (!operation.ok) throw new Error(operation.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
        state.minimized = operation.value;
      } catch (error) {
        state.graphError = `Could not minimize this LTS: ${errorMessage(error)}`;
        state.graphView = 'original';
        toast(state.graphError);
        renderGraphAndTrace();
        return;
      }
    }
    state.graphView = view;
    state.graphError = '';
    state.trace = [];
    state.cursor = 0;
    state.cycleStart = null;
    state.cycleLength = 0;
    state.selectedState = view === 'minimized' ? state.minimized.initial : state.result.lts.initial;
    renderGraphAndTrace();
  }

  function renderGraphAndTrace() {
    if (!refs.graphCanvas) return;
    renderGraphTabs();
    let graph = null;
    if (state.result) {
      try {
        graph = currentGraph();
      } catch (error) {
        state.graphView = 'original';
        state.graphError = `Could not minimize this LTS: ${errorMessage(error)}`;
        graph = state.result.lts;
      }
    }
    clear(refs.graphCanvas);
    clear(refs.graphMeta);
    clear(refs.stateInspector);
    refs.graphCanvas.classList.toggle('stale', (state.stale || state.compileFailed) && Boolean(graph));
    if (!graph) {
      refs.graphMeta.append(h('span', { text: 'No compiled target' }));
      refs.graphCanvas.append(h('div', 'graph-empty', h('div', '', h('strong', { text: 'Compile a model to reveal its LTS' }), h('span', { text: 'Syntax diagnostics appear beneath the editor. Nothing is sent to a server.' }))));
      refs.stateInspector.append(h('span', { class: 'state-label', text: 'No available actions' }));
      renderTrace(null);
      return;
    }
    refs.graphMeta.append(h('span', { text: graph.name }), h('span', { text: `${graph.states.length} states` }), h('span', { text: `${graph.transitions.length} transitions` }));
    if (state.graphView === 'text') {
      renderTransitionText(graph, false, 'Text view lists the original LTS; simulation remains available below.');
    } else if (graph.states.length > MAX_SVG_STATES || graph.transitions.length > MAX_SVG_TRANSITIONS) {
      // Reject by count before computing positions: layout work must also stay bounded.
      renderTransitionText(graph, true, 'This LTS is too large for a readable SVG. Showing bounded textual transitions instead.');
    } else {
      const layout = layoutGraph(graph);
      const oversized = layout.layers.length > 14 || layout.maxLayer > 10;
      if (oversized) renderTransitionText(graph, true, 'This LTS is too long or wide for a readable SVG. Showing bounded textual transitions instead.');
      else renderSvg(graph, layout);
    }
    renderStateInspector(graph);
    renderTrace(graph);
  }

  function renderGraphTabs() {
    clear(refs.graphTabs);
    for (const [view, label] of [['original', 'Original'], ['minimized', 'Minimized'], ['text', 'Text']]) {
      const control = button(label, () => selectGraphView(view), 'graph-tab');
      control.setAttribute('aria-pressed', state.graphView === view ? 'true' : 'false');
      control.disabled = !state.result;
      refs.graphTabs.append(control);
    }
  }

  function layoutGraph(graph) {
    const depth = new Map(graph.states.map(item => [item.id, -1]));
    const outgoing = new Map(graph.states.map(item => [item.id, []]));
    for (const edge of graph.transitions) if (outgoing.has(edge.from) && depth.has(edge.to)) outgoing.get(edge.from).push(edge);
    const queue = [graph.initial];
    depth.set(graph.initial, 0);
    let maxDepth = 0;
    for (let index = 0; index < queue.length; index++) {
      const from = queue[index];
      for (const edge of outgoing.get(from) || []) {
        if (depth.get(edge.to) !== -1) continue;
        depth.set(edge.to, depth.get(from) + 1);
        maxDepth = Math.max(maxDepth, depth.get(edge.to));
        queue.push(edge.to);
      }
    }
    for (const item of graph.states) {
      if (depth.get(item.id) === -1) depth.set(item.id, ++maxDepth);
    }
    const layers = [];
    for (const item of graph.states) {
      const level = depth.get(item.id);
      if (!layers[level]) layers[level] = [];
      layers[level].push(item.id);
    }
    const maxLayer = Math.max(1, ...layers.map(layer => layer ? layer.length : 0));
    const width = Math.max(430, 90 + Math.max(0, layers.length - 1) * 160);
    const height = Math.max(300, 80 + (maxLayer - 1) * 76);
    const positions = new Map();
    layers.forEach((layer, level) => {
      if (!layer) return;
      layer.forEach((id, index) => {
        const x = 55 + level * 160;
        const y = height / 2 + (index - (layer.length - 1) / 2) * 76;
        positions.set(id, { x, y });
      });
    });
    return { positions, width, height, layers, maxLayer };
  }

  function renderSvg(graph, layout) {
    const titleId = 'lts-svg-title';
    const descriptionId = 'lts-svg-description';
    const image = s('svg', { width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}`, role: 'img', 'aria-labelledby': `${titleId} ${descriptionId}` });
    image.append(s('title', { id: titleId }, `${graph.name}: ${graph.states.length} states and ${graph.transitions.length} transitions`));
    image.append(s('desc', { id: descriptionId }, 'Labelled transitions are drawn with arrowheads and visible action names. Amber marks the latest trace transition and current state.'));
    const defs = s('defs');
    for (const [id, color] of [['lts-arrow', '#6e7977'], ['lts-arrow-active', '#d97707']]) {
      const marker = s('marker', { id, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto', markerUnits: 'userSpaceOnUse' });
      marker.append(s('path', { d: 'M0 0 8 4 0 8z', fill: color }));
      defs.append(marker);
    }
    image.append(defs);
    const current = traceState(graph);
    const active = state.cursor > 0 ? state.trace[state.cursor - 1] : null;
    const groups = new Map();
    for (const edge of graph.transitions) {
      if (!layout.positions.has(edge.from) || !layout.positions.has(edge.to)) continue;
      const key = `${edge.from}\u0000${edge.to}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge);
    }
    const reversePairs = new Set(graph.transitions.map(edge => `${edge.to}\u0000${edge.from}`));
    for (const edges of groups.values()) {
      const first = edges[0];
      const from = layout.positions.get(first.from);
      const to = layout.positions.get(first.to);
      const isActive = active && edges.some(edge => sameTransition(edge, active));
      const actions = edges.map(edge => edge.action).join(', ');
      const path = edgePath(from, to, first.from === first.to, reversePairs.has(`${first.from}\u0000${first.to}`));
      image.append(s('path', { class: `graph-edge${isActive ? ' active' : ''}`, d: path.d }));
      const label = s('text', { class: `graph-edge-label${isActive ? ' active' : ''}`, x: path.labelX, y: path.labelY, 'text-anchor': 'middle' }, shorten(actions, 54));
      label.append(s('title', {}, actions));
      image.append(label);
    }
    const visited = visitedStates(graph);
    for (const item of graph.states) {
      const point = layout.positions.get(item.id);
      if (!point) continue;
      const classes = ['graph-node'];
      if (visited.has(item.id)) classes.push('visited');
      if (item.id === current) classes.push('current');
      if (item.kind !== 'normal') classes.push(item.kind);
      if (item.id === state.selectedState) classes.push('selected');
      const group = s('g', { class: classes.join(' '), transform: `translate(${point.x} ${point.y})`, tabindex: 0, role: 'button', 'aria-label': `State ${item.id}, ${item.kind}${item.id === graph.initial ? ', initial' : ''}. Select for details.`, 'data-state': item.id });
      group.append(s('title', {}, `State ${item.id} · ${item.kind}${item.id === graph.initial ? ' · initial' : ''}`), s('circle', { r: item.id === graph.initial ? 20 : 18 }), s('text', { y: 1 }, item.id));
      const select = () => {
        state.selectedState = item.id;
        renderGraphAndTrace();
      };
      group.addEventListener('click', select);
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      });
      image.append(group);
    }
    refs.graphCanvas.append(image);
  }

  function edgePath(from, to, self, hasReverse) {
    if (self) {
      return { d: `M ${from.x - 7} ${from.y - 17} C ${from.x - 14} ${from.y - 55}, ${from.x + 42} ${from.y - 55}, ${from.x + 12} ${from.y - 16}`, labelX: from.x + 15, labelY: from.y - 51 };
    }
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / distance;
    const uy = dy / distance;
    const start = { x: from.x + ux * 21, y: from.y + uy * 21 };
    const end = { x: to.x - ux * 23, y: to.y - uy * 23 };
    const curve = hasReverse ? 28 : 0;
    const control = { x: (start.x + end.x) / 2 - uy * curve, y: (start.y + end.y) / 2 + ux * curve };
    return {
      d: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`,
      labelX: (start.x + 2 * control.x + end.x) / 4,
      labelY: (start.y + 2 * control.y + end.y) / 4 - 6,
    };
  }

  function renderTransitionText(graph, automatic, explanation) {
    const wrapper = h('div', 'analysis-body');
    wrapper.append(h('p', { class: 'walkthrough-description', text: explanation }));
    const kinds = { normal: 0, end: 0, error: 0 };
    for (const item of graph.states) kinds[item.kind] = (kinds[item.kind] || 0) + 1;
    wrapper.append(h('p', { class: 'panel-kicker', text: `${kinds.normal} normal · ${kinds.end} END · ${kinds.error} ERROR · initial state ${graph.initial}` }));
    const transitions = graph.transitions.slice(0, state.textLimit);
    const stateKinds = new Map(graph.states.map(item => [item.id, item.kind]));
    const lines = transitions.map(edge => {
      const from = edge.from === graph.initial ? `${edge.from} (initial)` : String(edge.from);
      const destinationKind = stateKinds.get(edge.to) === 'normal' ? '' : ` [${stateKinds.get(edge.to).toUpperCase()}]`;
      return `${from}  — ${edge.action} →  ${edge.to}${destinationKind}`;
    });
    wrapper.append(h('pre', { class: 'code-block', text: lines.join('\n') || 'No transitions.' }));
    if (graph.transitions.length > transitions.length) {
      const remaining = graph.transitions.length - transitions.length;
      const more = button(`Show ${Math.min(TEXT_PAGE, remaining)} more`, () => {
        state.textLimit += TEXT_PAGE;
        renderGraphAndTrace();
      }, 'button button-small');
      wrapper.append(h('p', { class: 'walkthrough-description', text: `${remaining.toLocaleString()} transitions not shown. The cap prevents very large DOM output.` }), more);
    }
    if (automatic) wrapper.append(h('p', { class: 'walkthrough-description', text: 'You can still step actions from the current state and replay verification witnesses.' }));
    refs.graphCanvas.append(wrapper);
  }

  function renderStateInspector(graph) {
    const current = traceState(graph);
    const item = graph.states.find(candidate => candidate.id === current);
    const selected = graph.states.find(candidate => candidate.id === state.selectedState);
    const detail = selected && selected.id !== current ? `Selected ${selected.id} (${selected.kind}) · ` : '';
    refs.stateInspector.append(h('span', { class: 'state-label', text: `${detail}Current state ${current} · ${item ? item.kind : 'unknown'}` }));
    const outgoing = graph.transitions.filter(edge => edge.from === current);
    if (!outgoing.length) {
      const copy = item && item.kind === 'end' ? 'END · clean termination' : item && item.kind === 'error' ? 'ERROR · safety failure' : 'No outgoing actions · deadlock';
      refs.stateInspector.append(h('span', { class: 'state-label', text: copy }));
    }
    for (const edge of outgoing.slice(0, 80)) {
      const control = button(`${edge.action} → ${edge.to}`, () => stepAction(edge), 'action-chip');
      control.setAttribute('aria-label', `Take action ${edge.action} to state ${edge.to}`);
      refs.stateInspector.append(control);
    }
    if (outgoing.length > 80) refs.stateInspector.append(h('span', { class: 'state-label', text: `${outgoing.length - 80} more actions are available in the engine; the first 80 are shown to keep this panel responsive.` }));
  }

  function stepAction(edge) {
    stopPlayback(false);
    if (state.cursor < state.trace.length) state.trace.length = state.cursor;
    state.trace.push({ from: edge.from, action: edge.action, to: edge.to });
    state.cursor = state.trace.length;
    state.cycleStart = null;
    state.cycleLength = 0;
    state.selectedState = edge.to;
    renderGraphAndTrace();
  }

  function traceState(graph) {
    let current = graph.initial;
    for (let index = 0; index < state.cursor && index < state.trace.length; index++) current = state.trace[index].to;
    return current;
  }

  function visitedStates(graph) {
    const visited = new Set([graph.initial]);
    for (let index = 0; index < state.cursor && index < state.trace.length; index++) visited.add(state.trace[index].to);
    return visited;
  }

  function renderTrace(graph) {
    clear(refs.traceControls);
    clear(refs.traceTape);
    clear(refs.traceReadout);
    const reset = actionButton('Reset', 'reset', resetTrace, false);
    const back = actionButton('Back', 'back', () => moveTrace(state.cursor - 1), false);
    const forward = actionButton('Forward', 'forward', () => moveTrace(state.cursor + 1), false);
    const play = actionButton(state.playing ? 'Pause' : state.cursor > 0 && state.cursor < state.trace.length ? 'Resume' : 'Play', 'play', togglePlayback, false);
    for (const control of [reset, back, forward, play]) control.classList.add('button-small');
    reset.disabled = !graph || (!state.trace.length && state.cursor === 0);
    back.disabled = !graph || state.cursor === 0;
    forward.disabled = !graph || state.cursor >= state.trace.length;
    play.disabled = !graph || state.trace.length === 0;
    refs.traceControls.append(reset, back, forward, play);
    if (!graph || !state.trace.length) {
      refs.traceTape.append(h('span', { class: 'trace-empty', text: graph ? 'Choose an action below the graph, or run a check to load a witness.' : 'Compile a model to begin a trace.' }));
    } else {
      const origin = button(`State ${graph.initial}`, () => moveTrace(0), 'trace-origin');
      if (state.cursor === 0) origin.setAttribute('aria-current', 'step');
      refs.traceTape.append(origin);
      // A shortest trace can still contain thousands of states. Render a sliding
      // window around the cursor rather than creating an unbounded strip of DOM.
      const start = Math.max(0, Math.min(state.cursor - 80, state.trace.length - MAX_TRACE_VISIBLE));
      const end = Math.min(state.trace.length, start + MAX_TRACE_VISIBLE);
      if (start > 0) refs.traceTape.append(h('span', { class: 'trace-empty', text: `… ${start} earlier steps` }));
      state.trace.slice(start, end).forEach((edge, offset) => {
        const index = start + offset;
        const classes = `trace-step${index < state.cursor ? ' done' : ''}`;
        const control = button('', () => moveTrace(index + 1), classes);
        if (index === state.cursor - 1) control.setAttribute('aria-current', 'step');
        control.append(h('small', { text: `Step ${index + 1} · ${edge.from}` }), h('span', { text: edge.action }), h('small', { text: `→ state ${edge.to}` }));
        if (state.cycleStart !== null && index === state.cycleStart) control.append(h('span', { class: 'cycle-marker', text: 'cycle begins' }));
        if (state.cycleLength > 0 && index === state.cycleStart + state.cycleLength - 1) control.append(h('span', { class: 'cycle-marker', text: '↻ repeat cycle' }));
        refs.traceTape.append(control);
      });
      if (end < state.trace.length) refs.traceTape.append(h('span', { class: 'trace-empty', text: `… ${state.trace.length - end} later steps` }));
    }
    if (graph) {
      const current = traceState(graph);
      const kind = graph.states.find(item => item.id === current)?.kind || 'unknown';
      refs.traceReadout.append(
        h('span', '', 'Position ', h('strong', { text: `${state.cursor} / ${state.trace.length}` })),
        h('span', '', 'Current ', h('strong', { text: `state ${current} (${kind})` })),
        h('span', '', 'Node key ', h('strong', { text: 'amber current · teal visited · green END · red ERROR' })));
      if (state.cycleStart !== null) refs.traceReadout.append(h('span', '', 'Witness ', h('strong', { text: `${state.cycleStart} prefix + ${state.cycleLength} cycle steps` })));
    }
  }

  function resetTrace() {
    stopPlayback(false);
    state.trace = [];
    state.cursor = 0;
    state.cycleStart = null;
    state.cycleLength = 0;
    const graph = state.result ? currentGraph() : null;
    state.selectedState = graph ? graph.initial : null;
    renderGraphAndTrace();
  }

  function moveTrace(position) {
    stopPlayback(false);
    state.cursor = Math.max(0, Math.min(position, state.trace.length));
    if (state.result) state.selectedState = traceState(currentGraph());
    renderGraphAndTrace();
  }

  function togglePlayback() {
    if (state.playing) {
      stopPlayback();
      return;
    }
    if (!state.trace.length) return;
    if (state.cursor >= state.trace.length) state.cursor = 0;
    state.playing = true;
    renderGraphAndTrace();
    playbackTimer = window.setInterval(() => {
      if (state.cursor >= state.trace.length) {
        stopPlayback();
        return;
      }
      state.cursor++;
      state.selectedState = state.result ? traceState(currentGraph()) : null;
      if (state.cursor >= state.trace.length) {
        window.clearInterval(playbackTimer);
        playbackTimer = null;
        state.playing = false;
      }
      renderGraphAndTrace();
    }, 550);
  }

  function stopPlayback(refresh = true) {
    if (playbackTimer !== null) window.clearInterval(playbackTimer);
    playbackTimer = null;
    const wasPlaying = state.playing;
    state.playing = false;
    if (refresh && wasPlaying && refs.traceControls) renderGraphAndTrace();
  }

  function renderCheckOptions() {
    clear(refs.checkSelect);
    const options = [['safety', 'Safety'], ['progress', 'Progress'], ['internal-cycle', 'Internal-action cycle']];
    if (state.result) for (const { name } of state.result.model.assertions) options.push([`assert:${name}`, `Assertion · ${name}`]);
    for (const [value, label] of options) refs.checkSelect.append(h('option', { value, text: label }));
    if (!options.some(([value]) => value === state.checkKind)) state.checkKind = 'safety';
    refs.checkSelect.value = state.checkKind;
    refs.checkSelect.disabled = !state.result && state.compileFailed;
    refs.checkButton.disabled = !globalThis.LTSA;
  }

  function runCheck() {
    if (state.stale || state.compileFailed || !state.result) {
      if (!compileCurrent()) return;
    }
    const result = state.result;
    const graph = result.lts;
    let analysis;
    try {
      if (state.checkKind === 'safety') {
        const verdict = globalThis.LTSA.checkSafety(graph);
        analysis = { type: 'safety', verdict };
      } else if (state.checkKind === 'progress') {
        const verdict = globalThis.LTSA.checkProgress(result.model);
        analysis = { type: 'progress', verdict, declared: result.model.progress.length };
      } else if (state.checkKind === 'internal-cycle') {
        analysis = { type: 'internal-cycle', verdict: globalThis.LTSA.inspectInternalActionCycle(graph) };
      } else {
        const name = state.checkKind.slice(7);
        analysis = { type: 'assertion', name, verdict: globalThis.LTSA.checkAssertion(result.model, name) };
      }
    } catch (error) {
      analysis = { type: 'error', message: errorMessage(error) };
    }
    state.analysis = analysis;
    const witness = firstWitness(analysis);
    if (witness) loadWitness(witness, false);
    refreshWorkbench();
    if (witness) refs.tracePanel.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  }

  function firstWitness(analysis) {
    if (analysis.type === 'safety' && analysis.verdict.kind === 'violation') return { ...analysis.verdict.witness, title: analysis.verdict.failure };
    if (analysis.type === 'progress') {
      const obligation = analysis.verdict.obligations.find(item => item.kind === 'violation');
      if (obligation) return obligation.witnesses[0];
    }
    if (analysis.type === 'internal-cycle' && analysis.verdict.kind === 'violation') return analysis.verdict.witness;
    if (analysis.type === 'assertion' && analysis.verdict.kind === 'violation') return analysis.verdict.witness;
    return null;
  }

  function loadWitness(witness, refresh = true) {
    if (!state.result) return;
    stopPlayback(false);
    state.graphView = 'original';
    state.trace = [...witness.prefix, ...(witness.cycle || [])].map(edge => ({ from: edge.from, action: edge.action, to: edge.to }));
    state.cursor = 0;
    state.cycleStart = witness.prefix.length;
    state.cycleLength = witness.cycle ? witness.cycle.length : 0;
    state.selectedState = state.result.lts.initial;
    if (refresh) {
      renderGraphAndTrace();
      refs.tracePanel.scrollIntoView({ behavior: 'auto', block: 'nearest' });
      toast('Witness loaded at its initial state. Use Play or Forward to replay it.');
    }
  }

  function renderAnalysis() {
    clear(refs.analysisBody);
    const analysis = state.analysis;
    if (state.stale && state.result && analysis.type !== 'idle') refs.analysisBody.append(h('p', { class: 'walkthrough-description', text: 'This verdict belongs to the previous successful compile. Run the check again to update it.' }));
    if (analysis.type === 'idle') {
      refs.analysisBody.append(h('p', { class: 'analysis-placeholder', text: 'Choose Safety, Progress, an internal-action cycle inspection, or an assertion. Checks compile stale source first and run on the original LTS.' }));
      return;
    }
    if (analysis.type === 'error') {
      refs.analysisBody.append(analysisResult('Check could not complete', analysis.message, 'error'));
      return;
    }
    if (analysis.type === 'safety') {
      const verdict = analysis.verdict;
      if (verdict.kind === 'satisfied') {
        refs.analysisBody.append(analysisResult('Safety satisfied', 'No reachable ERROR state or unexpected deadlock was found.', 'safe'));
      } else if (verdict.kind === 'violation') {
        const title = verdict.failure === 'deadlock' ? 'Deadlock found' : 'ERROR state reached';
        const result = analysisResult(title, `Shortest witness: ${verdict.witness.prefix.length} transitions, ending at state ${verdict.state}. Loaded in the trace at position zero.`, 'error');
        result.append(button('Restart shortest trace', () => loadWitness(verdict.witness), 'button button-small'));
        refs.analysisBody.append(result);
      } else {
        refs.analysisBody.append(analysisResult('Safety inconclusive', verdict.diagnostics.map(diagnostic => diagnostic.message).join(' '), 'error'));
      }
      return;
    }
    if (analysis.type === 'progress') {
      const { verdict, declared } = analysis;
      if (verdict.kind === 'inconclusive') {
        refs.analysisBody.append(analysisResult('Progress inconclusive', verdict.diagnostics.map(diagnostic => diagnostic.message).join(' '), 'warning'));
        return;
      }
      const violations = verdict.obligations.flatMap(obligation => obligation.kind === 'violation' ? obligation.witnesses : []);
      if (!violations.length) {
        refs.analysisBody.append(analysisResult('Progress satisfied', declared ? `All ${declared} declared progress properties hold under fair choice.` : 'The aggregate whole-alphabet progress obligation holds under fair choice.', 'safe'));
        return;
      }
      refs.analysisBody.append(analysisResult(`${violations.length} progress violation${violations.length === 1 ? '' : 's'}`, declared ? 'Each witness avoids its required action set in a terminal fair cycle. The first witness is loaded below.' : 'No progress declarations were present, so the engine checked one aggregate obligation containing the whole alphabet. The first witness is loaded below.', 'warning'));
      const list = h('div', 'walkthrough-steps');
      violations.slice(0, 12).forEach((violation, index) => {
        const actions = violation.obligation.actions.join(', ') || 'the empty action set';
        const control = button(`Replay ${violation.property}`, () => loadWitness(violation), 'button button-small');
        control.title = `Prefix ${violation.prefix.length} steps; cycle ${violation.cycle.length} steps; avoids ${actions}`;
        list.append(control);
        if (index === 0) control.setAttribute('aria-current', 'true');
      });
      refs.analysisBody.append(list);
      if (violations.length > 12) refs.analysisBody.append(h('p', { class: 'walkthrough-description', text: `${violations.length - 12} further violations are not listed.` }));
      return;
    }
    if (analysis.type === 'internal-cycle') {
      const { verdict } = analysis;
      if (verdict.kind === 'satisfied') refs.analysisBody.append(analysisResult('No internal-action cycle found', 'No reachable cycle consisting entirely of internal tau actions was found.', 'safe'));
      else if (verdict.kind === 'violation') {
        const exits = verdict.witness.visibleExits.length;
        const result = analysisResult('Potential internal-action cycle', `A tau-only cycle is reachable after ${verdict.witness.prefix.length} prefix steps; the cycle contains ${verdict.witness.cycle.length} steps. ${exits ? `${exits} visible exit${exits === 1 ? ' is' : 's are'} enabled, so this is not a fair-choice livelock verdict.` : 'No visible exits are enabled on this cycle.'} No fairness or starvation claim is made.`, 'warning');
        result.append(button('Replay tau cycle', () => loadWitness(verdict.witness), 'button button-small'));
        refs.analysisBody.append(result);
      } else {
        refs.analysisBody.append(analysisResult('Internal-cycle inspection inconclusive', verdict.diagnostics.map(diagnostic => diagnostic.message).join(' '), 'warning'));
      }
      return;
    }
    if (analysis.type === 'assertion') {
      const verdict = analysis.verdict;
      const fairness = verdict.assumptions.fairChoice ? 'Fair choice is enabled.' : 'Fair choice is disabled.';
      if (verdict.kind === 'satisfied') refs.analysisBody.append(analysisResult(`${analysis.name} satisfied`, `The assertion holds for all executions. ${fairness}`, 'safe'));
      else if (verdict.kind === 'inconclusive') refs.analysisBody.append(analysisResult(`${analysis.name} is inconclusive`, verdict.diagnostics.map(diagnostic => diagnostic.message).join(' '), 'warning'));
      else {
        const witness = verdict.witness;
        const result = analysisResult(`${analysis.name} violated`, `Counterexample: ${witness.prefix.length} prefix steps and ${witness.cycle.length} cycle steps${witness.terminal ? ' (terminal stuttering)' : ''}. ${fairness}`, 'error');
        result.append(button('Restart counterexample', () => loadWitness(witness), 'button button-small'));
        refs.analysisBody.append(result);
      }
    }
  }

  function analysisResult(title, copy, kind) {
    return h('div', 'analysis-result', h('div', '', h('h3', { text: title }), h('p', { text: copy })), badge(kind === 'safe' ? 'Pass' : kind === 'error' ? 'Violation' : 'Inspect', kind));
  }

  function saveCurrent() {
    if (!state.storage) {
      toast(state.storageError || 'Browser storage is unavailable. Export source instead.');
      return;
    }
    const name = state.modelName.trim().slice(0, 80);
    if (!name) {
      toast('Enter a model name before saving.');
      refs.nameInput?.focus();
      return;
    }
    state.modelName = name;
    state.source = refs.editor ? refs.editor.value : state.source;
    const models = state.saved.filter(model => model.name !== name);
    models.push({ name, source: state.source, target: state.target, savedAt: Date.now() });
    models.sort((a, b) => b.savedAt - a.savedAt);
    state.saved = models.slice(0, MAX_SAVED_MODELS);
    try {
      state.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, models: state.saved }));
      state.saveStatus = 'Saved locally';
      refreshWorkbench();
      toast(`Saved “${name}” in this browser.`);
    } catch (error) {
      state.saveStatus = 'Save failed';
      renderSaveStatus();
      toast(`Could not save locally: ${errorMessage(error)}. Export source instead.`);
    }
  }

  function loadSaved(name) {
    const model = state.saved.find(item => item.name === name);
    if (!model) {
      toast('That saved model is no longer available.');
      return;
    }
    stopPlayback(false);
    state.modelName = model.name;
    state.source = model.source;
    state.target = model.target || '';
    resetCompiled();
    state.saveStatus = 'Saved locally';
    navigateWorkbench();
    toast(`Restored “${model.name}”.`);
  }

  function deleteSaved(name) {
    if (!state.storage) return;
    if (!window.confirm(`Remove the locally saved model “${name}”? This cannot be undone.`)) return;
    state.saved = state.saved.filter(model => model.name !== name);
    try {
      state.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, models: state.saved }));
      renderLibrary();
      toast(`Removed “${name}”.`);
    } catch (error) {
      toast(`Could not update local storage: ${errorMessage(error)}`);
    }
  }

  function importSource() {
    const input = document.getElementById('file-input');
    if (!input) return;
    input.value = '';
    try {
      input.click();
    } catch (error) {
      toast(`The file picker could not open: ${errorMessage(error)}`);
    }
  }

  async function handleFile(file) {
    if (!file) return;
    if (!/\.(fsp|lts|txt)$/i.test(file.name)) {
      toast('Choose a .fsp, .lts, or .txt source file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast('That file is larger than 2 MB. Import a smaller model for this main-thread prototype.');
      return;
    }
    try {
      const source = typeof file.text === 'function' ? await file.text() : await readFileWithReader(file);
      stopPlayback(false);
      state.modelName = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Imported model';
      state.source = source;
      state.target = '';
      resetCompiled();
      state.saveStatus = 'Imported';
      navigateWorkbench();
      toast(`Imported ${file.name}.`);
    } catch (error) {
      toast(`Could not read ${file.name}: ${errorMessage(error)}`);
    }
  }

  function readFileWithReader(file) {
    return new Promise((resolve, reject) => {
      if (typeof FileReader === 'undefined') return reject(new Error('FileReader is unavailable'));
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('File read failed'));
      reader.readAsText(file);
    });
  }

  function exportSource() {
    state.source = refs.editor ? refs.editor.value : state.source;
    try {
      if (typeof Blob === 'undefined' || !URL.createObjectURL) throw new Error('Blob downloads are unavailable');
      const blob = new Blob([state.source], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = h('a', { href: url, download: `${safeFileName(state.modelName)}.fsp` });
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Source export started.');
    } catch (error) {
      toast(`Could not export source: ${errorMessage(error)}. Select the editor text and copy it manually.`);
    }
  }

  function safeFileName(name) {
    const cleaned = name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
    return cleaned || 'ltsa-model';
  }

  function initializeStorage() {
    try {
      const storage = window.localStorage;
      const probe = `${STORAGE_KEY}.probe`;
      storage.setItem(probe, '1');
      storage.removeItem(probe);
      state.storage = storage;
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const models = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.models) ? parsed.models : [];
      state.saved = models.filter(model => model && typeof model.name === 'string' && typeof model.source === 'string' && model.name.length <= 80 && model.source.length <= MAX_FILE_BYTES)
        .slice(0, MAX_SAVED_MODELS).map(model => ({ name: model.name, source: model.source, target: typeof model.target === 'string' ? model.target : '', savedAt: Number.isFinite(model.savedAt) ? model.savedAt : 0 }));
    } catch (error) {
      state.storage = null;
      state.saved = [];
      state.storageError = `Local storage is unavailable: ${errorMessage(error)}`;
    }
  }

  function toast(message) {
    const element = document.getElementById('toast');
    if (!element) return;
    window.clearTimeout(toastTimer);
    element.textContent = message;
    element.classList.remove('hidden');
    toastTimer = window.setTimeout(() => element.classList.add('hidden'), 4200);
  }

  function errorMessage(error) {
    return error && typeof error.message === 'string' ? error.message : String(error || 'Unknown error');
  }

  function sameTransition(a, b) {
    return a.from === b.from && a.to === b.to && a.action === b.action;
  }

  function shorten(text, limit) {
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
  }

  function formatDate(timestamp) {
    if (!timestamp) return 'saved model';
    try {
      return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp));
    } catch {
      return 'saved model';
    }
  }

  function renderRoute() {
    stopPlayback(false);
    for (const key of Object.keys(refs)) delete refs[key];
    const route = location.hash.replace(/^#\/?/, '').split(/[?&]/)[0].replace(/\/$/, '');
    state.route = route === 'workbench' ? 'workbench' : route === 'guide' ? 'guide' : 'home';
    if (state.route === 'workbench') {
      shell('workbench', workbenchPage());
      if (!state.result && !state.compileAttempted) compileCurrent();
      else refreshWorkbench();
    } else if (state.route === 'guide') shell('guide', guidePage());
    else shell('home', homePage());
    document.title = `${state.route === 'workbench' ? 'Workbench' : state.route === 'guide' ? 'FSP & LTS guide' : 'LTSA.ts'} — LTSA.ts`;
  }

  document.querySelector('.skip-link')?.addEventListener('click', event => {
    event.preventDefault();
    const main = document.getElementById('main-content');
    main?.focus();
    main?.scrollIntoView({ block: 'start' });
  });
  document.getElementById('file-input')?.addEventListener('change', event => handleFile(event.target.files && event.target.files[0]));
  window.addEventListener('hashchange', renderRoute);
  window.addEventListener('pagehide', () => stopPlayback(false));
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY || !state.storage) return;
    try {
      const parsed = event.newValue ? JSON.parse(event.newValue) : { models: [] };
      const models = Array.isArray(parsed.models) ? parsed.models : [];
      state.saved = models.filter(model => model && typeof model.name === 'string' && typeof model.source === 'string').slice(0, MAX_SAVED_MODELS);
      if (state.route === 'workbench') renderLibrary();
    } catch {
      // Another tab may have written malformed data; keep the current valid list.
    }
  });

  initializeStorage();
  renderRoute();
})();
