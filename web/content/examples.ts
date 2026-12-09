/**
 * Runnable learning content for the example → workbench journey.
 *
 * Sources are immutable bundled input, never learner-owned drafts. Expected
 * results are deliberately structured so the UI can derive badges and claims
 * from the same values that the engine tests validate.
 */

export type ExampleLevel = 'core' | 'advanced';
export type CuratedStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface ExampleCompileOptions {
  readonly maxCompositionStates?: number;
}

export interface SafetyExpectation {
  readonly kind: 'satisfied' | 'violation';
  readonly failure?: 'deadlock' | 'error';
  readonly prefix?: readonly string[];
  readonly cycle?: readonly string[];
}

export interface ProgressExpectation {
  readonly property: string;
  readonly kind: 'satisfied' | 'violation';
  readonly prefix?: readonly string[];
  readonly cycle?: readonly string[];
  readonly terminal?: 'end';
}

export interface AssertionExpectation {
  readonly name: string;
  readonly kind: 'satisfied' | 'violation';
  readonly fairChoice: boolean;
  readonly prefix?: readonly string[];
  readonly cycle?: readonly string[];
  /** Initial and subsequent proposition valuations carried by the witness. */
  readonly valuations?: readonly (readonly string[])[];
}

export interface TransformationExpectation {
  readonly minimizedStates?: number;
  readonly minimizedTransitions?: number;
  readonly determinizedStates?: number;
  readonly determinizedTransitions?: number;
  readonly determinizedSafety?: SafetyExpectation;
}

export interface AnimationExpectation {
  readonly action: string;
  readonly participants: readonly number[];
}

export interface ExampleExpectedResult {
  readonly summary: string;
  readonly composition: 'completed' | 'inconclusive';
  readonly compileOptions?: ExampleCompileOptions;
  readonly states?: number;
  readonly transitions?: number;
  readonly components?: number;
  readonly safety?: SafetyExpectation;
  readonly progress?: ProgressExpectation;
  readonly assertion?: AssertionExpectation;
  readonly transformations?: TransformationExpectation;
  readonly animation?: AnimationExpectation;
}

export interface LearningExample {
  readonly id: string;
  /** Increment when bundled source or promised outcomes change. */
  readonly revision: number;
  readonly title: string;
  readonly goal: string;
  readonly prerequisites: readonly string[];
  readonly source: string;
  readonly target: string;
  readonly suggestedExperiment: string;
  readonly expectedResult: ExampleExpectedResult;
  /** Next curated example, or a supporting example for library entries. */
  readonly nextStep: string | null;
  readonly level: ExampleLevel;
  /** Present exactly once for each member of the nine-step curated path. */
  readonly step?: CuratedStep;
  readonly concepts: readonly string[];
}

const latchSource = `// A repeatable latch that can also terminate cleanly.
LATCH = (close -> open -> LATCH
        |retire -> END).`;

const nondeterminismSource = `// Equal labels are distinct alternatives, not duplicate edges.
CHOICE = (pick -> LEFT
        |pick -> RIGHT
        |stop -> STOP
        |finish -> END),
LEFT = (left -> CHOICE),
RIGHT = (right -> CHOICE).`;

const accumulatorSource = `const MAX = 2

ACCUMULATOR = SLOT[0],
SLOT[n:0..MAX] =
  (when n < MAX add -> SLOT[n+1]
  |when n > 0 remove -> SLOT[n-1]).`;

const rendezvousSource = `// Every participant must offer the shared action before it can occur.
LEFT = (ready -> work -> LEFT).
MIDDLE = (ready -> work -> MIDDLE).
RIGHT = (ready -> work -> RIGHT).

||RENDEZVOUS = (LEFT || MIDDLE || RIGHT).`;

const abandonedResourceSource = `RESOURCE = (claim -> release -> RESOURCE).
// Extending CLIENT's alphabet makes release shared, but STOP offers no release.
CLIENT = (claim -> STOP) + {release}.

||BAD_SESSION = (RESOURCE || CLIENT).`;

const unansweredPollerSource = `POLLER = (ask -> DECIDE),
DECIDE = (ignore -> LOOP
         |answer -> DECIDE),
LOOP = (retry -> LOOP).

progress ANSWER = {answer}`;

const equivalentBranchesSource = `CHOICE = (left -> LEFT
         |right -> RIGHT),
LEFT = (pulse -> CHOICE),
RIGHT = (pulse -> CHOICE).`;

const outstandingRequestSource = `DESK = (request -> DECIDE),
DECIDE = (discard -> PENDING
         |fulfil -> END),
PENDING = (defer -> PENDING).

fluent Outstanding = <request, fulfil>
assert COMPLETES = [](Outstanding -> <> !Outstanding)`;

const boundedAnimationSource = `// Independent two-state cells make exhaustive products grow quickly.
CELL = (flip -> wait -> CELL).

||MANY_CELLS = forall [i:1..10] cell[i]:CELL.`;

const conditionalSource = `const ACTIVE = 0

CHANNEL(ID=0) =
  if ID == ACTIVE
  then (publish -> END)
  else (subscribe -> END).

||DUPLEX = (CHANNEL(0) || CHANNEL(1)).`;

const guardedGaugeSource = `GAUGE = LEVEL[0],
LEVEL[n:0..2] =
  (when n < 2 raise[n] -> LEVEL[n+1]
  |when n > 0 lower[n] -> LEVEL[n-1]).`;

const rangedLiftSource = `range FLOOR = 0..3

LIFT = AT[0],
AT[f:FLOOR] =
  (when f < 3 up[f] -> AT[f+1]
  |when f > 0 down[f] -> AT[f-1]).`;

const taskCrewSource = `TASK = (begin -> finish -> TASK).

||TEAM = forall [i:1..3] agent[i]:TASK.`;

const terminalProgressSource = `P = (spin -> P | serve -> END).
progress SERVE = {serve}`;

const determinizationSource = `P = (a -> A | a -> B | hidden -> H),
A = (x -> END),
B = (x -> STOP),
H = (h -> P) \\ {h}.`;

const lossyReductionSource = `P = (a -> A | b -> P),
A = (a -> B),
B = (back -> P | again -> A) \\ {back, again}.`;

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function example(value: LearningExample): LearningExample {
  return deepFreeze(value);
}

/** The complete immutable library; the curated order is exposed separately. */
export const EXAMPLES: readonly LearningExample[] = deepFreeze([
  example({
    id: 'signal', revision: 1, title: 'Two-phase latch', step: 1, level: 'core',
    goal: 'Read action prefix and recursion as states and transitions, then traverse the close/open cycle.',
    prerequisites: [], source: latchSource, target: 'LATCH', concepts: ['action prefix', 'recursion', 'END', 'graph traversal'],
    suggestedExperiment: 'Step close and open, Back to the initial state, then take retire and observe successful END rather than deadlock.',
    expectedResult: {
      summary: 'LATCH compiles to 3 states and 3 transitions; Safety is satisfied and retire reaches END.',
      composition: 'completed', states: 3, transitions: 3, safety: { kind: 'satisfied' },
    },
    nextStep: 'nondeterminism',
  }),
  example({
    id: 'nondeterminism', revision: 1, title: 'Same-label choices', step: 2, level: 'core',
    goal: 'Distinguish choice and same-label nondeterminism while comparing STOP, END, and deadlock.',
    prerequisites: ['signal'], source: nondeterminismSource, target: 'CHOICE',
    concepts: ['choice', 'nondeterminism', 'STOP', 'END', 'deadlock'],
    suggestedExperiment: 'Select each pick alternative explicitly, compare finish with stop, and run Safety to replay the one-step deadlock.',
    expectedResult: {
      summary: 'CHOICE has two pick alternatives; stop produces a shortest one-action deadlock witness while finish reaches END.',
      composition: 'completed', states: 5, transitions: 6,
      safety: { kind: 'violation', failure: 'deadlock', prefix: ['stop'], cycle: [] },
    },
    nextStep: 'constant',
  }),
  example({
    id: 'constant', revision: 1, title: 'Constant-step accumulator', step: 3, level: 'core',
    goal: 'Use a named constant, a finite parameter domain, and guards to control indexed states and actions.',
    prerequisites: ['nondeterminism'], source: accumulatorSource, target: 'ACCUMULATOR',
    concepts: ['const', 'parameters', 'guards', 'finite domains'],
    suggestedExperiment: 'Change MAX from 2 to 3 and compile again. The new upper state enables add once more and remove back down.',
    expectedResult: {
      summary: 'With MAX = 2, ACCUMULATOR has 3 states and 4 transitions; invalid boundary actions are absent.',
      composition: 'completed', states: 3, transitions: 4, safety: { kind: 'satisfied' },
    },
    nextStep: 'rendezvous',
  }),
  example({
    id: 'rendezvous', revision: 1, title: 'Three-party rendezvous', step: 4, level: 'core',
    goal: 'See shared actions synchronize every alphabet participant; compare with the independent Replicated task crew.',
    prerequisites: ['constant'], source: rendezvousSource, target: 'RENDEZVOUS',
    concepts: ['parallel composition', 'shared alphabet', 'synchronization', 'multiway rendezvous'],
    suggestedExperiment: 'Under Graph & trace, choose Component animation and select ready: all three components participate and change together. Repeat with work.',
    expectedResult: {
      summary: 'RENDEZVOUS has 2 states and 2 synchronized transitions; ready and work each involve all three components.',
      composition: 'completed', states: 2, transitions: 2, safety: { kind: 'satisfied' },
      animation: { action: 'ready', participants: [0, 1, 2] },
    },
    nextStep: 'deadlock',
  }),
  example({
    id: 'deadlock', revision: 2, title: 'Abandoned resource', step: 5, level: 'core',
    goal: 'Find a reachable deadlock and inspect the shortest witness on the original composed graph.',
    prerequisites: ['rendezvous'], source: abandonedResourceSource, target: 'BAD_SESSION',
    concepts: ['STOP', 'parallel composition', 'alphabet extension', 'Safety', 'shortest witness'],
    suggestedExperiment: 'Run Safety and replay claim. CLIENT then offers no release, so the shared release required by RESOURCE cannot occur.',
    expectedResult: {
      summary: 'Safety reports deadlock after the shortest prefix claim; the shared release cannot repair the stopped client.',
      composition: 'completed', safety: { kind: 'violation', failure: 'deadlock', prefix: ['claim'], cycle: [] },
    },
    nextStep: 'progress',
  }),
  example({
    id: 'progress', revision: 2, title: 'Unanswered poller', step: 6, level: 'core',
    goal: 'Use Progress and Fair Choice to distinguish a finite prefix from a repeatable answer-free terminal cycle.',
    prerequisites: ['deadlock'], source: unansweredPollerSource, target: 'POLLER',
    concepts: ['progress', 'Fair Choice', 'terminal SCC', 'cycle witness'],
    suggestedExperiment: 'With no progress declaration, DEFAULT would aggregate the whole alphabet; this model declares ANSWER instead. Run Progress with Fair Choice enabled and replay ask, ignore followed by retry.',
    expectedResult: {
      summary: 'ANSWER is violated by prefix ask, ignore and closed retry cycle under the default Fair Choice assumption.',
      composition: 'completed', states: 3, transitions: 4, safety: { kind: 'satisfied' },
      progress: { property: 'ANSWER', kind: 'violation', prefix: ['ask', 'ignore'], cycle: ['retry'] },
    },
    nextStep: 'minimal',
  }),
  example({
    id: 'minimal', revision: 1, title: 'Equivalent branches', step: 7, level: 'advanced',
    goal: 'Compare Original, Minimized observation equivalence, and Determinized visible-language subset construction.',
    prerequisites: ['progress'], source: equivalentBranchesSource, target: 'CHOICE',
    concepts: ['minimization', 'observation equivalence', 'determinization', 'equivalent states'],
    suggestedExperiment: 'Switch Original to Minimized: LEFT and RIGHT merge while left/right remain observable. Compare Determinized, then try the tau library fixtures.',
    expectedResult: {
      summary: 'Original has 3 states; Minimized merges LEFT and RIGHT into 2 states without erasing the distinct left and right actions.',
      composition: 'completed', states: 3, transitions: 4, safety: { kind: 'satisfied' },
      transformations: { minimizedStates: 2, minimizedTransitions: 3, determinizedStates: 3, determinizedTransitions: 4 },
    },
    nextStep: 'assertion',
  }),
  example({
    id: 'assertion', revision: 1, title: 'Outstanding request', step: 8, level: 'advanced',
    goal: 'Relate fluent valuations to an FLTL counterexample and its Fair Choice assumptions.',
    prerequisites: ['minimal'], source: outstandingRequestSource, target: 'DESK',
    concepts: ['fluent', 'FLTL', 'assertion', 'lasso', 'Fair Choice'],
    suggestedExperiment: 'Run COMPLETES and replay request, discard then defer. Inspect Outstanding after every step and repeat the cycle.',
    expectedResult: {
      summary: 'COMPLETES is violated under Fair Choice by request, discard followed by defer; Outstanding remains true in the cycle.',
      composition: 'completed', states: 4, transitions: 4, safety: { kind: 'satisfied' },
      assertion: {
        name: 'COMPLETES', kind: 'violation', fairChoice: true,
        prefix: ['request', 'discard'], cycle: ['defer'],
        valuations: [[], ['fluent:Outstanding'], ['fluent:Outstanding']],
      },
    },
    nextStep: 'animation-budget',
  }),
  example({
    id: 'animation-budget', revision: 1, title: 'Components beyond the product budget', step: 9, level: 'advanced',
    goal: 'Keep exploring synchronized components when exhaustive composition is inconclusive instead of treating a limit as a semantic failure.',
    prerequisites: ['assertion'], source: boundedAnimationSource, target: 'MANY_CELLS',
    concepts: ['component animation', 'composition limit', 'inconclusive composition', 'independent actions'],
    suggestedExperiment: 'Compile with the documented 32-state composition budget. No Original graph is produced; animate cell.1.flip and inspect its single participant.',
    expectedResult: {
      summary: 'With maxCompositionStates = 32, source and 10 components compile but the product is inconclusive; component animation still steps.',
      composition: 'inconclusive', compileOptions: { maxCompositionStates: 32 }, components: 10,
      animation: { action: 'cell.1.flip', participants: [0] },
    },
    nextStep: null,
  }),

  example({
    id: 'conditional', revision: 1, title: 'Conditional channels', level: 'core',
    goal: 'Select complete process continuations with if, then, and else before composition.',
    prerequisites: ['constant'], source: conditionalSource, target: 'DUPLEX', concepts: ['if', 'then', 'else', 'parameters'],
    suggestedExperiment: 'Change ACTIVE to 1 to exchange which channel publishes and which subscribes.',
    expectedResult: {
      summary: 'One channel publishes and the other subscribes; both independent actions reach successful END.',
      composition: 'completed', states: 4, transitions: 4, safety: { kind: 'satisfied' },
    },
    nextStep: 'guards',
  }),
  example({
    id: 'guards', revision: 1, title: 'Guarded gauge', level: 'core',
    goal: 'Attach Boolean conditions to individual indexed action branches.',
    prerequisites: ['constant'], source: guardedGaugeSource, target: 'GAUGE', concepts: ['when', 'guards', 'indexed actions'],
    suggestedExperiment: 'Inspect states 0 and 2: lower is absent at zero and raise is absent at the upper bound.',
    expectedResult: {
      summary: 'The gauge has 3 states and 4 enabled transitions with no invalid boundary actions.',
      composition: 'completed', states: 3, transitions: 4, safety: { kind: 'satisfied' },
    },
    nextStep: 'range',
  }),
  example({
    id: 'range', revision: 1, title: 'Ranged lift', level: 'core',
    goal: 'Reuse a named inclusive integer range for a process parameter domain.',
    prerequisites: ['guards'], source: rangedLiftSource, target: 'LIFT', concepts: ['range', 'indexed states', 'indexed actions'],
    suggestedExperiment: 'Change FLOOR to 0..2 and compile; the top indexed state and its outgoing up action disappear.',
    expectedResult: {
      summary: 'Floors 0 through 3 produce 4 states and 6 transitions.',
      composition: 'completed', states: 4, transitions: 6, safety: { kind: 'satisfied' },
    },
    nextStep: 'constant',
  }),
  example({
    id: 'crew', revision: 1, title: 'Replicated task crew', level: 'core',
    goal: 'Expand independent labelled copies whose disjoint actions interleave without synchronization.',
    prerequisites: ['constant'], source: taskCrewSource, target: 'TEAM', concepts: ['forall', 'replication', 'independent composition'],
    suggestedExperiment: 'Under Graph & trace, choose Component animation and animate begin for one agent; confirm only that component participates, then compare the three-party rendezvous.',
    expectedResult: {
      summary: 'Three independent two-state tasks compose to 8 states and 24 transitions.',
      composition: 'completed', states: 8, transitions: 24, safety: { kind: 'satisfied' },
    },
    nextStep: 'rendezvous',
  }),
  example({
    id: 'progress-terminal', revision: 1, title: 'Progress at successful END', level: 'advanced',
    goal: 'Recognize successful END as an empty-cycle terminal Progress violation, not a repeatable action cycle.',
    prerequisites: ['progress'], source: terminalProgressSource, target: 'P', concepts: ['progress', 'END', 'terminal stuttering', 'empty cycle'],
    suggestedExperiment: 'Run Progress and inspect the END witness: its prefix is serve and its cycle is empty. Fair Choice excludes the infinite spin that forever avoids the enabled serve.',
    expectedResult: {
      summary: 'Under Fair Choice, SERVE has an END-terminal witness with prefix serve and an empty cycle; endless spin is not fair.',
      composition: 'completed', states: 2, transitions: 2, safety: { kind: 'satisfied' },
      progress: { property: 'SERVE', kind: 'violation', prefix: ['serve'], cycle: [], terminal: 'end' },
    },
    nextStep: 'minimal',
  }),
  example({
    id: 'determinization', revision: 1, title: 'Hidden and same-label choices', level: 'advanced',
    goal: 'Inspect tau and nondeterministic alternatives while determinization constructs visible-language subsets.',
    prerequisites: ['minimal'], source: determinizationSource, target: 'P', concepts: ['tau', 'hiding', 'nondeterminism', 'determinization'],
    suggestedExperiment: 'Follow hidden to reveal tau, then compare Original and Determinized after a and x; END does not hide the STOP deadlock.',
    expectedResult: {
      summary: 'The original exposes a tau transition and same-label a alternatives; determinization preserves the a, x deadlock witness.',
      composition: 'completed', states: 6, transitions: 6,
      safety: { kind: 'violation', failure: 'deadlock', prefix: ['a', 'x'], cycle: [] },
      transformations: {
        determinizedStates: 3, determinizedTransitions: 3,
        determinizedSafety: { kind: 'violation', failure: 'deadlock', prefix: ['a', 'x'], cycle: [] },
      },
    },
    nextStep: 'lossy-reduction',
  }),
  example({
    id: 'lossy-reduction', revision: 1, title: 'Tau loops without a lossy prepass', level: 'advanced',
    goal: 'Observe that weak-bisimulation minimization preserves internal nondeterministic branching and exact state kinds.',
    prerequisites: ['determinization'], source: lossyReductionSource, target: 'P', concepts: ['tau', 'weak bisimulation', 'minimization', 'non-lossy reduction'],
    suggestedExperiment: 'Minimize and inspect both tau successors. This engine intentionally does not apply a lossy tau-collapse prepass.',
    expectedResult: {
      summary: 'Original and Minimized each retain 3 states, 5 transitions, and both internal branches.',
      composition: 'completed', states: 3, transitions: 5,
      transformations: { minimizedStates: 3, minimizedTransitions: 5 },
    },
    nextStep: 'assertion',
  }),
]);

export const CURATED_PATH: readonly LearningExample[] = deepFreeze(
  [...EXAMPLES.filter(candidate => candidate.step !== undefined)]
    .sort((left, right) => left.step! - right.step!),
);

export const EXAMPLE_BY_ID: Readonly<Record<string, LearningExample>> = deepFreeze(
  Object.fromEntries(EXAMPLES.map(candidate => [candidate.id, candidate])),
);

export function getExample(id: string): LearningExample | undefined {
  return EXAMPLE_BY_ID[id];
}
