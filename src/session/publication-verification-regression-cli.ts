import assert from 'node:assert/strict';

// The verifier must use the public site's generated route, not a locally
// reconstructed title slug. The display name may legitimately differ from the
// Pacer session title, as it did for the Dec 3 recovery run.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { derivePublishedSessionPath } = require('../../scripts/derive-published-session-path.cjs') as {
  derivePublishedSessionPath(homeHtml: string, sessionDate: string): string;
};

const dec3Homepage = `
  <a href="/sessions/2026-12-03-recovery-run-heat-awareness/">View full breakdown</a>
`;

assert.equal(
  derivePublishedSessionPath(dec3Homepage, '2026-12-03'),
  '/sessions/2026-12-03-recovery-run-heat-awareness/',
  'verification follows the generated public route when it differs from the Pacer title slug',
);
assert.throws(
  () => derivePublishedSessionPath('<a href="/sessions/2026-12-02-recovery-run/">old</a>', '2026-12-03'),
  /exactly one featured session route/,
  'a missing current-session link remains a verification failure',
);
assert.throws(
  () => derivePublishedSessionPath(`
    <a href="/sessions/2026-12-03-first/">one</a>
    <a href="/sessions/2026-12-03-second/">two</a>
  `, '2026-12-03'),
  /exactly one featured session route/,
  'an ambiguous generated homepage must not be accepted',
);

console.log('Publication verification path regression checks passed.');
