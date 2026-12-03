#!/usr/bin/env node

const fs = require('node:fs');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Gets the route of the featured session from the generated homepage.
 *
 * The public site owns session-slug construction: it may use its display
 * activity name and add a collision suffix.  Verification must therefore use
 * the artifact just deployed, rather than reimplementing that policy here.
 */
function derivePublishedSessionPath(homeHtml, sessionDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
    throw new Error(`Invalid latest-session date: ${sessionDate}`);
  }

  const routePattern = new RegExp(
    `href=["'](/sessions/${escapeRegExp(sessionDate)}-[a-z0-9-]+/)["']`,
    'g',
  );
  const paths = [...homeHtml.matchAll(routePattern)].map((match) => match[1]);
  const uniquePaths = [...new Set(paths)];

  if (uniquePaths.length !== 1) {
    throw new Error(
      `Expected exactly one featured session route for ${sessionDate} in the generated homepage; found ${uniquePaths.length}.`,
    );
  }

  return uniquePaths[0];
}

function main() {
  const [homePath, snapshotPath] = process.argv.slice(2);
  if (!homePath || !snapshotPath) {
    throw new Error('Usage: derive-published-session-path.cjs <homepage-html> <latest-session-json>');
  }

  const homeHtml = fs.readFileSync(homePath, 'utf8');
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  process.stdout.write(derivePublishedSessionPath(homeHtml, String(snapshot.sessionDate ?? '')));
}

if (require.main === module) {
  main();
}

module.exports = { derivePublishedSessionPath };
