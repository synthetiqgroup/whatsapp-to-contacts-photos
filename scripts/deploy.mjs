#!/usr/bin/env node
// Deploys apps-script/ to the existing web app, keeping its URL:
//   tests → clasp push → new version → the web app deployment moved to that version.
// Usage (repository root, after `clasp login`): npm run deploy -- "what changed"
// Uses the clasp pinned in package.json. Deployment ids are never printed: the web app URL is
// built from one of them and stays out of logs and of the repository.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLASP = fileURLToPath(new URL('../node_modules/.bin/clasp', import.meta.url));
const description = process.argv.slice(2).join(' ').trim();
if (!description) {
  console.error('Usage: npm run deploy -- "what changed"');
  process.exit(2);
}

const redact = (text) => text.replace(/AKfycb[A-Za-z0-9_-]+/g, 'AKfycb…');
const clasp = (args) => {
  try {
    return execFileSync(CLASP, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    throw new Error(`clasp ${args[0]} failed: ${redact(String(err.stderr || err.stdout || err.message)).trim()}`, { cause: err });
  }
};

try {
  execFileSync('node', ['--test', 'apps-script/test/*.test.mjs'], { cwd: ROOT, stdio: 'ignore' });
  console.log('Apps Script tests pass');

  // The single deployment that is not @HEAD is the web app (docs/INSTALL.md, section 1).
  const deployments = [...clasp(['list-deployments']).matchAll(/^- (\S+) @(\d+)/gm)].map((m) => ({ id: m[1], version: Number(m[2]) }));
  if (deployments.length !== 1) {
    throw new Error(`expected exactly one web app deployment, found ${deployments.length}: create or clean it up by hand (docs/INSTALL.md)`);
  }

  clasp(['push', '--force']);
  console.log('Code pushed');

  const created = /Created version (\d+)/i.exec(clasp(['create-version', description]));
  if (!created) throw new Error('could not read the new version number from clasp');
  const version = Number(created[1]);

  clasp(['update-deployment', deployments[0].id, '-V', String(version), '-d', description]);
  console.log(`Web app moved from version ${deployments[0].version} to ${version}: "${description}" (same URL)`);
  console.log('If appsscript.json asks for new permissions, run any function once in the editor to grant them.');
} catch (err) {
  console.error(`Deploy failed: ${err.message}`);
  process.exit(1);
}
