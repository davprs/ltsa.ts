<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { formatDocument, renameSymbol } from '@codemirror/lsp-client';
  import LanguageWorker from '../../src/lsp/worker?worker&inline';
  import AnalysisWorker from '../analysis/worker?worker&inline';
  import { AnalysisClient, AnalysisClientError } from '../analysis/client';
  import type { AnalysisClientStatus } from '../analysis/client';
  import type { AnalysisJobIdentity, AnalysisOperation, AnalysisPayloadMap, AnalysisResultMap, ModelAnalysisResult } from '../analysis/protocol';
  import type { ActionAvoidanceResult, AnimationSnapshot, AssertionResult, InternalActionCycleResult, Lts, ProgressResult, SafetyResult, TraversalSnapshot, WitnessCertificate } from '../../src/index';
  import { EXAMPLES, getExample, type LearningExample } from '../content/index';
  import { createSourcePersistence, exampleProvenanceLabel, type PersistenceResult, type PersistenceSnapshot, type SourceDocument, type SourcePersistence, type StorageLike } from '../state/index';
  import EditorPane from '../editor/EditorPane.svelte';
  import type { WorkspaceEdit } from '../editor/EditorController';
  import GraphView from '../graph/GraphView.svelte';
  import type { GraphOverlays } from '../graph/adapter';
  import TraceControls from './TraceControls.svelte';
  import AnimationControls from './AnimationControls.svelte';
  import CheckResultView from './CheckResultView.svelte';
  import Icon from './Icon.svelte';
  import { downloadText, readSourceFile, safeFileStem, workspaceFileUri } from '../files';

  export let exampleId: string | undefined;
  export let target: string | undefined;
  export let lesson: string | undefined;

  type GraphKind = 'original' | 'minimized' | 'determinized';
  type GraphVisualization = 'composed' | 'components';
  const INSPECTORS = ['graph', 'checks', 'exports'] as const;
  type Inspector = typeof INSPECTORS[number];
  type CheckResult = SafetyResult | ProgressResult | AssertionResult | InternalActionCycleResult | ActionAvoidanceResult;
  type Modal = 'models' | 'symbols' | 'actions' | 'imports' | null;
  const languageWorkerFactory = () => new LanguageWorker();
  const analysisWorkerFactory = () => new AnalysisWorker();
  const memoryStorage: StorageLike = { getItem: () => null, setItem: () => { throw new DOMException('Storage is unavailable', 'SecurityError'); } };

  let persistence: SourcePersistence;
  let saveState: PersistenceSnapshot | undefined;
  let analysis: AnalysisClient;
  let analysisStatus: AnalysisClientStatus = { state: 'unavailable', generation: 0, activeRequestId: null, pending: 0, queued: 0, detail: null };
  let editor: EditorPane;
  let initialized = false;
  let source = '';
  let selectedTarget = target ?? '';
  let availableTargets: string[] = [];
  let modelName = '';
  let documentUri = 'file:///workspace/untitled.fsp';
  let documentId = '';
  let revision = 0;
  let epoch = 0;
  let activeExample: LearningExample | undefined = exampleId ? getExample(exampleId) : undefined;
  let pendingExample: LearningExample | undefined;
  let compiled: ModelAnalysisResult | null = null;
  let retiredModels: { modelId: string; requestIdentity: AnalysisJobIdentity }[] = [];
  let graphs: Partial<Record<GraphKind, Lts>> = {};
  let graphKind: GraphKind = 'original';
  let visualization: GraphVisualization = 'composed';
  let sessionIds: Partial<Record<GraphKind, string>> = {};
  let snapshots: Partial<Record<GraphKind, TraversalSnapshot>> = {};
  let animationSession: string | null = null;
  let animationSnapshot: AnimationSnapshot | null = null;
  let codeHidden = false;
  let inspector: Inspector = 'graph';
  let checkKind: 'safety' | 'progress' | 'assertion' | 'internal' | 'avoidance' = 'safety';
  let assertionName = '';
  let fairChoice = true;
  let avoidedActions = '';
  let checkResult: CheckResult | null = null;
  let witnessTransitions: number[] = [];
  let selectedState: number | null = null;
  let analysisNotice = 'Compile explicitly when you are ready. Editing never starts graph analysis.';
  let toast = '';
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let modal: Modal = null;
  let modalElement: HTMLElement;
  let lastFocus: HTMLElement | null = null;
  let symbolQuery = '';
  let symbolResults: { name: string; kind?: number; location: { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }; containerName?: string }[] = [];
  let outline: any[] = [];
  let codeActions: readonly { title: string; kind?: string; edit?: WorkspaceEdit; command?: unknown }[] = [];
  let imports: Record<string, string> = {};
  let importNames: Record<string, string> = {};
  let sourceInput: HTMLInputElement;
  let importsInput: HTMLInputElement;
  let playback: ReturnType<typeof setInterval> | undefined;
  let pendingSelection: { start: { line: number; character: number }; end: { line: number; character: number } } | null = null;

  $: currentGraph = graphs[graphKind] ?? null;
  $: currentSnapshot = snapshots[graphKind] ?? null;
  $: animationFocus = codeHidden && inspector === 'graph' && visualization === 'components';
  $: targetOptions = selectedTarget && !availableTargets.includes(selectedTarget)
    ? [...availableTargets, selectedTarget] : availableTargets;
  $: analysisBusy = analysisStatus.state === 'busy' || analysisStatus.state === 'cancelling';
  $: graphOverlays = {
    currentStates: currentSnapshot ? [currentSnapshot.currentState] : [],
    traceStates: currentSnapshot?.overlay.visitedStates ?? [],
    traceTransitions: currentSnapshot?.overlay.lastTransition === null || !currentSnapshot ? [] : [currentSnapshot.overlay.lastTransition],
    witnessTransitions,
  } satisfies GraphOverlays;
  $: if (compiled && !assertionName && compiled.model.assertions.length) assertionName = compiled.model.assertions[0].name;

  onMount(() => {
    let storage: StorageLike;
    try { storage = window.localStorage; } catch { storage = memoryStorage; }
    persistence = createSourcePersistence(storage);
    const unsubscribe = persistence.subscribe(value => saveState = value);
    saveState = persistence.snapshot();
    analysis = new AnalysisClient(analysisWorkerFactory, { maxPending: 32, onStatus: status => analysisStatus = status });
    if (activeExample) {
      const opened = persistence.openExample(activeExample);
      if (!opened.ok && opened.error.code === 'draft-choice-required') {
        pendingExample = activeExample;
        void focusModal();
        source = activeExample.source;
        selectedTarget = target ?? activeExample.target;
        modelName = activeExample.title;
        documentUri = `file:///workspace/preview-${activeExample.id}.fsp`;
      } else applyPersistence(opened, true);
    } else if (persistence.snapshot().active) {
      applyDocument(persistence.snapshot().active!, true);
    } else {
      applyPersistence(persistence.newDraft({ source: '', target: selectedTarget, name: 'Untitled model' }), true);
    }
    initialized = true;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && modal) { event.preventDefault(); closeModal(); return; }
      if ((modal || pendingExample) && event.key === 'Tab') trapFocus(event);
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void compileModel(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); saveNow(); }
    };
    const beforeUnload = () => persistence.flush();
    const storageChanged = (event: StorageEvent) => { if (event.storageArea === window.localStorage) report(persistence.refresh(), false); };
    window.addEventListener('keydown', keyboard);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('storage', storageChanged);
    return () => {
      unsubscribe();
      window.removeEventListener('keydown', keyboard);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('storage', storageChanged);
      if (playback) clearInterval(playback);
      clearTimeout(toastTimer);
      persistence.dispose();
      analysis.dispose();
    };
  });

  function notify(message: string): void {
    toast = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast = '', 6500);
  }
  function report(result: PersistenceResult, success = true): boolean {
    saveState = result.snapshot;
    if (!result.ok) { notify(result.error.message); return false; }
    if (!success) return true;
    return true;
  }
  function saveNow(): void {
    editor?.sync();
    const result = persistence.flush();
    if (report(result)) notify('Saved locally in this browser.');
  }
  function applyPersistence(result: PersistenceResult, useRouteTarget = false): void {
    if (!report(result, false) || !result.snapshot.active) return;
    applyDocument(result.snapshot.active, useRouteTarget);
  }
  function applyDocument(document: SourceDocument, useRouteTarget = false): void {
    invalidateAnalysis('Opened a different source revision. Compile to reconstruct analysis.');
    documentId = document.id;
    documentUri = `file:///workspace/${encodeURIComponent(document.id)}.fsp`;
    source = document.source;
    selectedTarget = useRouteTarget && target ? target : document.target;
    availableTargets = [];
    modelName = document.name;
    activeExample = document.example ? getExample(document.example.id) : undefined;
  }
  function chooseExample(choice: 'resume' | 'fresh'): void {
    if (!pendingExample) return;
    const example = pendingExample;
    pendingExample = undefined;
    applyPersistence(persistence.openExample(example, choice), true);
  }
  function selectExample(id: string): void {
    const example = getExample(id);
    if (!example) return;
    activeExample = example;
    const opened = persistence.openExample(example);
    if (!opened.ok && opened.error.code === 'draft-choice-required') {
      lastFocus = document.activeElement as HTMLElement;
      pendingExample = example;
      void focusModal();
      return;
    }
    applyPersistence(opened);
  }
  function sourceChanged(value: string): void {
    if (value === source || pendingExample) return;
    source = value;
    availableTargets = [];
    report(persistence.updateActive({ source: value }), false);
    invalidateAnalysis('Source changed. Previous analysis and live sessions were invalidated.');
  }
  function targetChanged(value: string): void {
    if (value === selectedTarget) return;
    invalidateAnalysis('Target changed. Previous analysis and live sessions were invalidated.');
    selectedTarget = value;
    report(persistence.updateActive({ target: value }), false);
  }
  function nameChanged(value: string): void {
    modelName = value;
    report(persistence.updateActive({ name: value }), false);
  }
  function disposeModel(modelId: string, requestIdentity = identity()): void {
    if (!analysis) return;
    // Disposal is best-effort cleanup. A replaced Worker has already released the same state.
    void analysis.request('model.dispose', requestIdentity, { modelId }).catch(() => {});
  }
  function invalidateAnalysis(message: string, cancel = true): void {
    if (!cancel) retiredModels = [];
    else if (analysis) {
      if (analysisBusy) {
        analysis.cancel('Source or target changed');
        retiredModels = [];
      } else if (compiled) {
        const modelId = compiled.model.modelId;
        retiredModels = [...retiredModels.filter(model => model.modelId !== modelId), { modelId, requestIdentity: identity() }];
      }
    }
    revision++;
    epoch++;
    if (playback) clearInterval(playback);
    playback = undefined;
    compiled = null;
    graphs = {};
    visualization = 'composed';
    codeHidden = false;
    sessionIds = {};
    snapshots = {};
    animationSession = null;
    animationSnapshot = null;
    checkResult = null;
    witnessTransitions = [];
    selectedState = null;
    analysisNotice = message;
  }
  function identity(resolvedTarget = compiled?.model.target ?? selectedTarget) {
    return { document: { uri: documentUri, version: revision }, target: resolvedTarget };
  }
  async function analyze<Operation extends AnalysisOperation>(
    operation: Operation,
    payload: AnalysisPayloadMap[Operation],
    requestedTarget?: string,
  ): Promise<AnalysisResultMap[Operation] | null> {
    if (!analysis) return null;
    const ticket = epoch;
    const generation = analysis.generation;
    try {
      const result = await analysis.request(operation, identity(requestedTarget), payload);
      return ticket === epoch && generation === analysis.generation ? result : null;
    } catch (error) {
      if (ticket === epoch && generation === analysis.generation) {
        const detail = error instanceof AnalysisClientError ? error.diagnostics.map(item => item.message).join(' ') : error instanceof Error ? error.message : String(error);
        notify(detail);
      }
      return null;
    }
  }
  async function compileModel(componentOnly = false): Promise<void> {
    if (!initialized || analysisBusy || pendingExample) return;
    editor?.sync();
    const automaticTarget = selectedTarget === '';
    const options = {
      componentOnly,
      ...(automaticTarget ? { automaticTarget: 'last' as const } : {}),
      ...(activeExample?.expectedResult.compileOptions ?? {}),
    };
    const retired = retiredModels;
    retiredModels = [];
    for (const model of retired) disposeModel(model.modelId, model.requestIdentity);
    analysisNotice = 'Compiling the current source snapshot in the analysis Worker…';
    const result = await analyze('compile', {
      source,
      imports: Object.entries(imports).map(([uri, importedSource]) => ({ uri, source: importedSource })),
      options,
    }, selectedTarget);
    if (!result) return;
    if (compiled && compiled.model.modelId !== result.model.modelId) disposeModel(compiled.model.modelId);
    compiled = result;
    availableTargets = [...result.model.targets];
    if (!automaticTarget) selectedTarget = result.model.target;
    report(persistence.updateActive({ target: selectedTarget }), false);
    graphs = result.original ? { original: result.original } : {};
    graphKind = 'original';
    analysisNotice = result.composition.kind === 'completed'
      ? `Compiled ${result.model.target}: ${result.original?.states.length ?? 0} states and ${result.original?.transitions.length ?? 0} transitions.`
      : result.composition.kind === 'inconclusive'
        ? 'Composition is inconclusive within the configured limit. Component animation remains available; no partial graph is shown.'
        : 'Components compiled without exhaustive composition.';
    if (automaticTarget) {
      analysisNotice += ` Automatic selection picked ${result.model.target} with the last-composition preference; the first process is used when no composition exists.`;
    }
    if (result.original) await createTraversal('original', result.original);
  }
  async function createTraversal(kind: GraphKind, graph: Lts): Promise<void> {
    if (!compiled) return;
    const result = await analyze('traversal.create', { modelId: compiled.model.modelId, graphId: graph.id });
    if (!result) return;
    sessionIds = { ...sessionIds, [kind]: result.sessionId };
    snapshots = { ...snapshots, [kind]: result.snapshot };
  }
  async function selectGraph(kind: GraphKind): Promise<void> {
    if (!compiled) return;
    inspector = 'graph';
    visualization = 'composed';
    codeHidden = false;
    witnessTransitions = [];
    if (!graphs[kind]) {
      const operation = kind === 'minimized' ? 'graph.minimize' : 'graph.determinize';
      const result = await analyze(operation, { modelId: compiled.model.modelId });
      if (!result) return;
      graphs = { ...graphs, [kind]: result.graph };
      await createTraversal(kind, result.graph);
    }
    graphKind = kind;
  }
  async function traversalOperation(operation: 'traversal.step' | 'traversal.back' | 'traversal.forward' | 'traversal.reset', transitionId?: number): Promise<void> {
    const sessionId = sessionIds[graphKind];
    if (!sessionId) return;
    const payload = operation === 'traversal.step' ? { sessionId, transitionId: transitionId! } : { sessionId };
    const result = await analyze(operation, payload as never);
    if (result) snapshots = { ...snapshots, [graphKind]: result as TraversalSnapshot };
    if (operation === 'traversal.reset') witnessTransitions = [];
  }
  function selectInspectorView(value: Inspector): void {
    if (value !== inspector) codeHidden = false;
    inspector = value;
  }
  function selectVisualization(value: GraphVisualization): void {
    inspector = 'graph';
    visualization = value;
    if (value !== 'components') codeHidden = false;
    if (value === 'components') witnessTransitions = [];
  }
  async function startAnimation(): Promise<void> {
    if (!compiled) return;
    inspector = 'graph';
    visualization = 'components';
    const result = await analyze('animation.create', { modelId: compiled.model.modelId });
    if (!result) return;
    animationSession = result.sessionId;
    animationSnapshot = result.snapshot;
  }
  async function animationOperation(operation: 'animation.step' | 'animation.back' | 'animation.forward' | 'animation.reset', alternativeId?: string): Promise<void> {
    if (!animationSession) return;
    const payload = operation === 'animation.step' ? { sessionId: animationSession, alternativeId: alternativeId! } : { sessionId: animationSession };
    const result = await analyze(operation, payload as never);
    if (result) animationSnapshot = result as AnimationSnapshot;
  }
  async function runCheck(): Promise<void> {
    if (!compiled || !compiled.original) return;
    inspector = 'checks';
    checkResult = null;
    const modelId = compiled.model.modelId;
    if (checkKind === 'safety') checkResult = await analyze('check.safety', { modelId });
    else if (checkKind === 'progress') checkResult = await analyze('check.progress', { modelId });
    else if (checkKind === 'assertion') checkResult = await analyze('check.assertion', { modelId, assertion: assertionName, options: { fairChoice } });
    else if (checkKind === 'internal') checkResult = await analyze('inspect.internalActionCycle', { modelId });
    else checkResult = await analyze('inspect.actionAvoidance', { modelId, actions: avoidedActions.split(/[\s,]+/).filter(Boolean) });
  }
  async function replayWitness(witness: WitnessCertificate): Promise<void> {
    await selectGraph('original');
    const sessionId = sessionIds.original;
    if (!sessionId) return;
    const result = await analyze('traversal.loadWitness', { sessionId, witness });
    if (!result) return;
    snapshots = { ...snapshots, original: result };
    witnessTransitions = [...witness.prefix, ...witness.cycle].map(edge => edge.id);
    inspector = 'graph';
    notify(`Witness loaded: ${witness.prefix.length} prefix and ${witness.cycle.length} cycle transitions.`);
  }
  async function exportGraph(format: 'aut' | 'dot' | 'json'): Promise<void> {
    if (!compiled || !currentGraph) return;
    const operation = format === 'aut' ? 'export.aut' : format === 'dot' ? 'export.dot' : 'export.json';
    const result = await analyze(operation, { modelId: compiled.model.modelId, graphId: currentGraph.id, provenance: currentGraph.provenance });
    if (result) downloadText(`${safeFileStem(modelName)}-${graphKind}.${format}`, result.text, format === 'json' ? 'application/json' : 'text/plain');
  }
  function cancelAnalysis(): void {
    if (!analysis) return;
    analysis.cancel('Analysis cancelled by user');
    invalidateAnalysis('Analysis Worker replaced. Compile the current source to reconstruct model state.', false);
  }
  function restartAnalysis(): void {
    analysis?.restart('Analysis Worker restarted by user');
    invalidateAnalysis('Analysis Worker restarted with a fresh generation. Compile to recover.', false);
  }
  async function focusModal(): Promise<void> {
    await tick();
    modalElement?.querySelector<HTMLElement>('button, input, select')?.focus();
  }
  function openModal(value: Exclude<Modal, null>): void {
    lastFocus = document.activeElement as HTMLElement;
    modal = value;
    void focusModal();
  }
  function closeModal(): void { modal = null; lastFocus?.focus(); }
  function inspectorKeydown(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = INSPECTORS.indexOf(inspector);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? INSPECTORS.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + INSPECTORS.length) % INSPECTORS.length;
    selectInspectorView(INSPECTORS[next]);
    void tick().then(() => document.getElementById(`inspector-tab-${inspector}`)?.focus());
  }
  function trapFocus(event: KeyboardEvent): void {
    const controls = [...(modalElement?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, a[href], [tabindex="0"]') ?? [])];
    if (!controls.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  async function workspaceSymbols(): Promise<void> {
    openModal('symbols');
    try { symbolResults = await editor.request('workspace/symbol', { query: symbolQuery }); }
    catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
  async function loadOutline(): Promise<void> {
    try { outline = await editor.request('textDocument/documentSymbol', { textDocument: { uri: documentUri } }); }
    catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
  async function loadCodeActions(): Promise<void> {
    try { codeActions = await editor.codeActions(); openModal('actions'); }
    catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
  async function applyAction(action: { title: string; edit?: WorkspaceEdit }): Promise<void> {
    if (!action.edit) { notify('This code action has no workspace edit to apply.'); return; }
    try { await editor.applyWorkspaceEdit(action.edit); closeModal(); }
    catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
  async function restoreLanguageImports(): Promise<void> {
    const failures: string[] = [];
    for (const [uri, text] of Object.entries(imports)) {
      if (uri === documentUri) continue;
      try { await editor.openDocument(uri, text); }
      catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
    }
    if (failures.length) notify(failures.join(' '));
    if (pendingSelection) {
      const range = pendingSelection;
      pendingSelection = null;
      try { editor.selectRange(range); }
      catch (error) { notify(error instanceof Error ? error.message : String(error)); }
    }
  }
  function openSymbolLocation(location: { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }): void {
    if (location.uri === documentUri) { editor.selectRange(location.range); closeModal(); return; }
    const imported = imports[location.uri];
    if (imported !== undefined) {
      pendingSelection = location.range;
      applyPersistence(persistence.newDraft({ source: imported, name: importNames[location.uri] ?? 'Imported model' }));
      closeModal();
    }
  }
  async function importSource(event: Event): Promise<void> {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    const initiatingDocument = documentId;
    (event.currentTarget as HTMLInputElement).value = '';
    if (!file) return;
    try {
      const read = await readSourceFile(file);
      if (initiatingDocument !== documentId) {
        notify(`Import of ${file.name} was cancelled because the active document changed. Your current work was preserved.`);
        return;
      }
      const opened = persistence.newDraft({
        source: read.text,
        name: file.name.replace(/\.(fsp|lts)$/i, ''),
        // Source interchange deliberately contains no target metadata.
        target: '',
      });
      if (!opened.ok) { report(opened); return; }
      applyPersistence(opened);
      analysisNotice = `Imported ${file.name} as ${read.encoding} into a new draft. Compile explicitly with automatic target selection.`;
      notify(`Imported ${file.name} as a new draft; your previous document was preserved.`);
    } catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
  async function addImports(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    const added: { uri: string; name: string; source: string }[] = [];
    const reserved = new Set(Object.keys(imports));
    try {
      // Read and validate the entire batch before changing either authoritative snapshots or LSP state.
      for (const file of files) {
        const read = await readSourceFile(file);
        const path = file.webkitRelativePath || file.name;
        const uri = workspaceFileUri(path);
        if (uri === documentUri) throw new Error(`'${path}' is already the active document`);
        if (reserved.has(uri)) throw new Error(`An import named '${path}' is already open`);
        reserved.add(uri);
        added.push({ uri, name: path, source: read.text });
      }
    } catch (error) {
      added.length = 0;
      notify(error instanceof Error ? error.message : String(error));
    }
    if (added.length) {
      imports = { ...imports, ...Object.fromEntries(added.map(item => [item.uri, item.source])) };
      importNames = { ...importNames, ...Object.fromEntries(added.map(item => [item.uri, item.name])) };
      invalidateAnalysis('Imports changed. Compile to resolve the current AUT snapshots.');
      // Analysis never depends on editor availability. Ready/restore will retry virtual didOpen later.
      await restoreLanguageImports();
    }
    if (files.length) openModal('imports');
  }
  async function removeImport(uri: string): Promise<void> {
    imports = Object.fromEntries(Object.entries(imports).filter(([key]) => key !== uri));
    importNames = Object.fromEntries(Object.entries(importNames).filter(([key]) => key !== uri));
    invalidateAnalysis('Imports changed. Compile to resolve the current AUT snapshots.');
    try { await editor.closeDocument(uri); }
    catch (error) { notify(error instanceof Error ? error.message : String(error)); }
  }
</script>

<div class="workbench-page production-workbench">
  <header class="workbench-heading">
    <div><p class="eyebrow">Local analysis workspace{lesson ? ` · Lesson ${lesson}` : ''}</p><h1>FSP workbench</h1></div>
    <div class="runtime-badges"><span class="runtime-badge" data-state={analysisStatus.state}>Analysis: {analysisStatus.state}</span><span class="runtime-badge">Generation {analysisStatus.generation}</span></div>
  </header>

  {#if !initialized}
    <section class="panel initialization-panel" aria-live="polite"><h2>Preparing the local runtime</h2><p>Starting independent language and analysis Workers.</p></section>
  {:else}
    <section class="workbench-toolbar panel" aria-label="Source and analysis commands">
      <label>Example<select data-testid="example-select" value={activeExample?.id ?? ''} on:change={event => selectExample(event.currentTarget.value)}><option value="">Custom source</option>{#each EXAMPLES as example}<option value={example.id}>{example.step ? `${example.step}. ` : ''}{example.title}</option>{/each}</select></label>
      <label>Target<select data-testid="target-input" value={selectedTarget} on:change={event => targetChanged(event.currentTarget.value)} aria-describedby="target-help"><option value="">Automatic</option>{#each targetOptions as availableTarget}<option value={availableTarget}>{availableTarget}</option>{/each}</select><small id="target-help" class="field-hint">{compiled ? `${compiled.model.targets.length} discovered targets · ${selectedTarget ? `Using ${compiled.model.target}` : `Automatic resolved to ${compiled.model.target}`}` : selectedTarget ? `Explicit target ${selectedTarget}` : 'Automatic selects the last composition, or the first process when there is no composition'}</small></label>
      <label class="model-name">Model name<input value={modelName} maxlength="80" on:input={event => nameChanged(event.currentTarget.value)} /></label>
      <div class="toolbar-actions"><button class="button button-primary" data-testid="compile" disabled={analysisBusy} on:click={() => compileModel()}><Icon name="play" size={15} /> Compile</button><button class="button" disabled={analysisBusy} on:click={() => compileModel(true)} title="Retain component graphs without exhaustive composition">Components only</button>{#if analysisBusy}<button class="button button-amber" data-testid="cancel-analysis" on:click={cancelAnalysis}>Cancel analysis</button>{/if}</div>
      <div class="toolbar-actions"><button class="button button-small" on:click={() => sourceInput.click()}><Icon name="upload" size={13} /> Import</button><button class="button button-small" on:click={() => downloadText(`${safeFileStem(modelName)}.fsp`, source)}><Icon name="download" size={13} /> Export source</button><button class="button button-small" on:click={() => openModal('models')}>Models</button><button class="button button-small" on:click={() => openModal('imports')}>Imports ({Object.keys(imports).length})</button></div>
    </section>

    <div class="save-line"><span data-testid="save-status">{saveState?.status ?? 'Local save unavailable'}{saveState?.pending ? '…' : ''}</span>{#if saveState?.statusDetail}<span class="save-error">{saveState.statusDetail.message}</span>{/if}{#if persistence?.snapshot().active}{@const active = persistence.snapshot().active!}{#if exampleProvenanceLabel(active)}<span>{exampleProvenanceLabel(active)}</span>{/if}{/if}<button class="text-button" on:click={saveNow}>Save now</button></div>
    {#if saveState?.status === 'Save conflict'}<div class="conflict-actions"><button class="button button-small" on:click={() => applyPersistence(persistence.saveAsCopy(`${modelName} copy`))}>Save this version as a copy</button><button class="button button-small" on:click={() => applyPersistence(persistence.reloadStored())}>Reload stored version</button></div>{/if}

    <div class="workbench-grid" class:animation-focus={animationFocus}>
      <section id="source-panel" class="panel source-panel" aria-labelledby="source-heading">
        <header class="panel-header"><div><p class="eyebrow">Source of truth</p><h2 id="source-heading">{modelName || 'Untitled model'}</h2></div><span class="revision">Revision {revision}</span></header>
        <div class="editor-commands" aria-label="Language tools"><button class="button button-small" on:click={() => editor.run(formatDocument)}>Format</button><button class="button button-small" on:click={() => editor.run(renameSymbol)}>Rename</button><button class="button button-small" on:click={loadCodeActions}>Code actions</button><button class="button button-small" on:click={loadOutline}>Outline</button><button class="button button-small" on:click={workspaceSymbols}>Workspace symbols</button><button class="button button-small" on:click={() => editor.restart()}>Restart language</button></div>
        {#key documentUri}<EditorPane bind:this={editor} uri={documentUri} {source} workerFactory={languageWorkerFactory} onChange={sourceChanged} onReady={() => { void restoreLanguageImports(); }} />{/key}
        {#if outline.length}<div class="outline-panel"><strong>Document outline</strong>{#each outline as symbol}<button on:click={() => editor.selectRange(symbol.selectionRange)}>{symbol.name}<small>{symbol.detail}</small></button>{/each}</div>{/if}
        <div class="source-help">Ctrl/⌘ Enter: compile · F2: rename · F12: definition · Shift F12: references · Shift Alt F: format · Ctrl/⌘ Shift Space: signature help</div>
      </section>

      <section class="panel inspector-panel" aria-labelledby="inspector-heading">
        <header class="panel-header inspector-header"><div><p class="eyebrow">Explicit analysis</p><h2 id="inspector-heading">Inspector</h2></div><div class="inspector-actions">{#if inspector === 'graph' && visualization === 'components'}<button class="button button-small" data-testid="animation-workspace-toggle" aria-pressed={animationFocus} aria-controls="source-panel" title={animationFocus ? 'Restore the source editor beside the Inspector' : 'Hide the source editor and expand component animation'} on:click={() => codeHidden = !codeHidden}><Icon name="code" size={13} /> {animationFocus ? 'Show code' : 'Hide code'}</button>{/if}<button class="button button-small button-quiet" on:click={restartAnalysis}><Icon name="refresh" size={13} /> Restart analysis</button></div></header>
        <div class="inspector-tabs" role="tablist" aria-label="Inspector views" tabindex="-1" on:keydown={inspectorKeydown}>{#each INSPECTORS as tab}<button id={`inspector-tab-${tab}`} role="tab" aria-controls="inspector-panel" aria-selected={inspector === tab} tabindex={inspector === tab ? 0 : -1} on:click={() => selectInspectorView(tab)}>{tab === 'graph' ? 'Graph & trace' : tab === 'checks' ? 'Checks' : 'Exports'}</button>{/each}</div>
        <p class="analysis-notice" aria-live="polite">{analysisNotice}</p>

        <div id="inspector-panel" role="tabpanel" aria-labelledby={`inspector-tab-${inspector}`} tabindex="0">
        {#if inspector === 'graph'}
          <div class="visualization-tabs" role="group" aria-label="Graph visualization"><button aria-pressed={visualization === 'composed'} on:click={() => selectVisualization('composed')}>Composed graph</button><button aria-pressed={visualization === 'components'} disabled={analysisBusy} on:click={() => selectVisualization('components')}>Component animation</button></div>
          {#if visualization === 'composed'}
            <div class="graph-view-tabs" aria-label="Graph transformation"><button disabled={!compiled?.original} aria-pressed={graphKind === 'original'} on:click={() => selectGraph('original')}>Original</button><button disabled={!compiled?.original || analysisBusy} aria-pressed={graphKind === 'minimized'} on:click={() => selectGraph('minimized')}>Minimized</button><button disabled={!compiled?.original || analysisBusy} aria-pressed={graphKind === 'determinized'} on:click={() => selectGraph('determinized')}>Determinized</button></div>
            {#if currentGraph}<GraphView graph={currentGraph} overlays={graphOverlays} onStateSelect={id => selectedState = id} />{#if selectedState !== null}<p class="selected-state">Selected state <strong>{selectedState}</strong> · {currentGraph.states.find(state => state.id === selectedState)?.kind}</p>{/if}<TraceControls snapshot={currentSnapshot} transitions={currentGraph.transitions} disabled={analysisBusy} onStep={id => traversalOperation('traversal.step', id)} onBack={() => traversalOperation('traversal.back')} onForward={() => traversalOperation('traversal.forward')} onReset={() => traversalOperation('traversal.reset')} />{:else}<div class="inspector-empty"><strong>{compiled ? 'No complete composed graph' : 'No compiled model'}</strong><p>{compiled ? 'Use component animation, inspect component metadata, or adjust the explicit composition limit.' : 'Write or import FSP source, select a target, then choose Compile.'}</p></div>{/if}
          {:else}
            {#if compiled?.model.menus.length}
              <section class="menu-metadata" aria-label="Menu and animation declarations">
                <h3>Declared controls & scenes</h3>
                <ul>{#each compiled.model.menus as menu}
                  <li data-enabled={menu.enabled}><strong>{menu.name}</strong><span>{menu.kind === 'menu' ? `Menu · ${menu.alphabet.length ? menu.alphabet.join(', ') : 'empty alphabet'}` : `${menu.scene} · ${menu.enabled ? 'enabled for this target' : `target ${menu.target} only`} · ${menu.actions.length} action mappings · ${menu.controls.length} control mappings${menu.parts.length ? ` · includes ${menu.parts.map(part => part.name).join(', ')}` : ''}`}</span></li>
                {/each}</ul>
                <p>Source declarations and relation mappings are preserved exactly; SceneBeans rendering is not simulated.</p>
              </section>
            {/if}
            {#if !compiled}<div class="inspector-empty"><strong>Compile components first</strong><p>Manual synchronized animation does not require a completed composition.</p></div>{:else}{#if !animationSnapshot}<div class="inspector-empty"><p>{compiled.model.components.length} component graph{compiled.model.components.length === 1 ? '' : 's'} retained for {compiled.model.target}.</p><button class="button button-primary" data-testid="start-animation" disabled={analysisBusy} on:click={startAnimation}><Icon name="play" size={14} /> Start synchronized animation</button></div>{:else}<div class="animation-workspace"><div class="component-graphs">{#each compiled.model.components as component, index}<GraphView graph={component} overlays={{ currentStates: [animationSnapshot.componentStates[index]], participantStates: animationSnapshot.overlay.participatingComponents.includes(index) ? [animationSnapshot.componentStates[index]] : [] }} />{/each}</div><AnimationControls snapshot={animationSnapshot} disabled={analysisBusy} onStep={id => animationOperation('animation.step', id)} onBack={() => animationOperation('animation.back')} onForward={() => animationOperation('animation.forward')} onReset={() => animationOperation('animation.reset')} /></div>{/if}{/if}
          {/if}
        {:else if inspector === 'checks'}
          <div class="check-controls"><label>Check<select bind:value={checkKind}><option value="safety">Safety & deadlock</option><option value="progress">Progress</option><option value="assertion">FLTL assertion</option><option value="internal">Internal-action cycle</option><option value="avoidance">Action avoidance</option></select></label>{#if checkKind === 'assertion'}<label>Assertion<select bind:value={assertionName}>{#each compiled?.model.assertions ?? [] as assertion}<option value={assertion.name}>{assertion.name}</option>{/each}</select></label><label class="checkbox"><input type="checkbox" bind:checked={fairChoice} /> Fair Choice</label>{:else if checkKind === 'avoidance'}<label>Avoided actions<input bind:value={avoidedActions} placeholder="tau, action, …" /></label>{/if}<button class="button button-primary" data-testid="run-check" disabled={!compiled?.original || analysisBusy} on:click={runCheck}>Run check</button></div>
          <CheckResultView result={checkResult} busy={analysisBusy && inspector === 'checks' && !checkResult} onReplay={replayWitness} />
        {:else}
          <div class="export-panel"><h3>Portable, provenance-checked output</h3><p>Exports are generated in the analysis Worker from the selected current graph. Source export remains available even when compilation fails.</p><div class="toolbar-actions"><button class="button" disabled={!currentGraph || analysisBusy} on:click={() => exportGraph('json')}>Graph JSON</button><button class="button" disabled={!currentGraph || analysisBusy} on:click={() => exportGraph('aut')}>AUT</button><button class="button" disabled={!currentGraph || analysisBusy} on:click={() => exportGraph('dot')}>DOT</button><button class="button" disabled={!checkResult} on:click={() => downloadText(`${safeFileStem(modelName)}-check.json`, JSON.stringify({ document: { uri: documentUri, version: revision }, target: compiled?.model.target ?? selectedTarget, result: checkResult }, null, 2), 'application/json')}>Check & witnesses</button><button class="button" on:click={() => downloadText(`${safeFileStem(modelName)}.fsp`, source)}>UTF-8 source</button></div>{#if currentGraph}<dl class="export-identity"><div><dt>Graph identity</dt><dd>{currentGraph.id}</dd></div><div><dt>Schema</dt><dd>{currentGraph.schema} / v{currentGraph.version}</dd></div><div><dt>Provenance</dt><dd>{JSON.stringify(currentGraph.provenance)}</dd></div></dl>{/if}</div>
        {/if}
        </div>
      </section>
    </div>
  {/if}
</div>

<input class="visually-hidden" bind:this={sourceInput} type="file" accept=".fsp,.lts" aria-label="Import FSP or LTS source" on:change={importSource} tabindex="-1" />
<input class="visually-hidden" bind:this={importsInput} type="file" accept=".fsp,.lts,.aut" aria-label="Add FSP, LTS, or AUT imports" multiple on:change={addImports} tabindex="-1" />

{#if pendingExample}
  <div class="modal-backdrop"><div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="draft-choice-title" bind:this={modalElement}><h2 id="draft-choice-title">Resume your work?</h2><p>A modified draft of <strong>{pendingExample.title}</strong> already exists. Starting fresh never deletes it.</p><div class="modal-actions"><button class="button button-primary" on:click={() => chooseExample('resume')}>Resume modified draft</button><button class="button" on:click={() => chooseExample('fresh')}>Start fresh</button></div></div></div>
{:else if modal}
  <div class="modal-backdrop"><div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title" bind:this={modalElement}>
    <header><h2 id="modal-title">{modal === 'models' ? 'Local models' : modal === 'symbols' ? 'Workspace symbols' : modal === 'actions' ? 'Code actions' : 'Cross-file imports'}</h2><button class="icon-button" aria-label="Close dialog" on:click={closeModal}><Icon name="close" /></button></header>
    {#if modal === 'models'}
      <div class="save-model"><label>Save current as<input value={modelName} maxlength="80" on:input={event => modelName = event.currentTarget.value} /></label><button class="button button-primary" on:click={() => { if (report(persistence.saveNamed(modelName))) closeModal(); }}>Save named model</button></div>
      {#if saveState?.namedModels.length}<ul class="model-list">{#each saveState.namedModels as model}<li><button on:click={() => { applyPersistence(persistence.openNamed(model.name)); closeModal(); }}><strong>{model.name}</strong><small>{model.source.length} UTF-16 code units</small></button><button class="button button-small" aria-label={`Delete ${model.name}`} on:click={() => report(persistence.deleteNamed(model.name))}>Delete</button></li>{/each}</ul>{:else}<p>No named models yet. Active drafts are still recovered locally.</p>{/if}
    {:else if modal === 'symbols'}
      <form class="symbol-search" on:submit={event => { event.preventDefault(); void workspaceSymbols(); }}><input bind:value={symbolQuery} placeholder="Process, constant, fluent, …" aria-label="Workspace symbol query" /><button class="button button-primary" type="submit">Search</button></form>
      <div class="symbol-results">{#each symbolResults as symbol}<button on:click={() => openSymbolLocation(symbol.location)}><strong>{symbol.name}</strong><span>{symbol.containerName ?? symbol.location.uri}</span></button>{:else}<p>No symbols found for this query.</p>{/each}</div>
    {:else if modal === 'actions'}
      <div class="symbol-results">{#each codeActions as action}<button on:click={() => applyAction(action)}><strong>{action.title}</strong><span>{action.kind ?? 'Source edit'}</span></button>{:else}<p>No code action is available at the cursor.</p>{/each}</div>
    {:else}
      <p>Imported documents share language analysis and are supplied to the compiler's explicit import resolver. Each file is independently versioned.</p><button class="button" on:click={() => importsInput.click()}><Icon name="plus" size={14} /> Add FSP/LTS/AUT files</button>
      <ul class="import-list">{#each Object.entries(imports) as [uri, text]}<li><span><strong>{importNames[uri]}</strong><small>{uri} · {text.length} UTF-16 code units</small></span><button class="button button-small" on:click={() => removeImport(uri)}>Remove</button></li>{:else}<li>No imported files. The active document remains self-contained.</li>{/each}</ul>
    {/if}
  </div></div>
{/if}

{#if toast}<div class="toast" role="status"><span>{toast}</span><button aria-label="Dismiss notification" on:click={() => toast = ''}>×</button></div>{/if}
