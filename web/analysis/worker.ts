import { installAnalysisWorker } from './runtime.js';
import type { AnalysisWorkerScope } from './runtime.js';

// Bundle this entry as the dedicated classic analysis Worker. It intentionally has no DOM access.
installAnalysisWorker(globalThis as unknown as AnalysisWorkerScope);
