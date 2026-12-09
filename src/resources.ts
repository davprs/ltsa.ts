import type { SourceSpan } from './diagnostics.js';

export const DEFAULT_MAX_STATES = 500_000;
export const DEFAULT_MAX_TRANSITIONS = 500_000;
/** Defensive operation-work ceiling; independent of the state/transition ceilings in ADR 0008. */
export const DEFAULT_MAX_STEPS = 10_000_000;

export type ResourceFailureCode = 'cancelled' | 'search-limit' | 'state-limit' | 'transition-limit';

/** Internal control-flow signal converted to a structured result at the public boundary. */
export class ResourceFailure extends Error {
  constructor(readonly code: ResourceFailureCode, message: string, readonly span: SourceSpan | null = null) {
    super(message);
  }
}

export function validLimit(value: unknown): boolean {
  return value === undefined || Number.isSafeInteger(value) && (value as number) >= 0;
}

export function validCancellation(value: unknown): boolean {
  return value === undefined || typeof value === 'function';
}

/** A deterministic work budget with host-neutral cooperative cancellation checkpoints. */
export class WorkBudget {
  private steps = 0;
  private visited = 0;

  constructor(
    private readonly operation: string,
    readonly maxSteps = DEFAULT_MAX_STEPS,
    private readonly shouldCancel?: () => boolean,
  ) {}

  get statistics(): { readonly visitedStates: number; readonly searchSteps: number } {
    return { visitedStates: this.visited, searchSteps: this.steps };
  }

  checkCancellation(span: SourceSpan | null = null): void {
    if (this.shouldCancel?.()) throw new ResourceFailure('cancelled', `${this.operation} was cancelled`, span);
  }

  visit(span: SourceSpan | null = null): void {
    this.checkCancellation(span);
    this.visited++;
  }

  step(span: SourceSpan | null = null): void {
    this.checkCancellation(span);
    if (this.steps >= this.maxSteps) {
      throw new ResourceFailure('search-limit', `${this.operation} exceeded the ${this.maxSteps}-step budget`, span);
    }
    this.steps++;
  }

  ensureStates(nextCount: number, maxStates: number, message: string, span: SourceSpan | null = null): void {
    this.checkCancellation(span);
    if (nextCount > maxStates) throw new ResourceFailure('state-limit', message, span);
  }

  /** Limits are inclusive: exactly maxTransitions is accepted and the next generated edge fails. */
  ensureTransitions(nextCount: number, maxTransitions: number, message: string, span: SourceSpan | null = null): void {
    this.checkCancellation(span);
    if (nextCount > maxTransitions) throw new ResourceFailure('transition-limit', message, span);
  }
}
