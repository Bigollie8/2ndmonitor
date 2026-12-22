// Lets `node --test scripts/viz-perf/` work on Node 22+, which resolves a folder to its index.js.
// The held candidate's tests are not run from here: see held/README.md.
import('./govern-host-hint.test.mjs');
import('./governor-open-problem.test.mjs');
