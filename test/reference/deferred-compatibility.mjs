import { guidedFixtures } from './fixtures.mjs';

// Kept as a no-op compatibility entry point while the existing package script still names it.
// The strict runner discovers, executes, and reports these fixtures in its single JSON census.
console.log(`${guidedFixtures.length} guided fixtures are included in test/reference/compatibility.mjs; not executing a duplicate deferred census.`);
