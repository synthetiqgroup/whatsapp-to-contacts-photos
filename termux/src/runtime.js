// Versions of the runtime environment, recorded with every run, and a check of the Node major version.
// Node is held on the phone (`apt-mark hold nodejs-lts`, docs/INSTALL.md § 2.2); npm dependencies are pinned
// by package-lock.json. If Node changes anyway, runs go on but say so (log, history, notification).
import { readFileSync } from 'node:fs';

export const EXPECTED_NODE_MAJOR = 24; // keep in line with "engines" in package.json

export function runtimeVersions() {
  return { node: process.versions.node, baileys: packageVersion('baileys') };
}

/** A warning when Node is not the expected major version, otherwise null. */
export function nodeVersionWarning(nodeVersion = process.versions.node) {
  const major = Number(String(nodeVersion).split('.')[0]);
  return major === EXPECTED_NODE_MAJOR
    ? null
    : `Node ${nodeVersion} instead of ${EXPECTED_NODE_MAJOR}.x: run npm test and a dry run, see docs/INSTALL.md § 2.2`;
}

function packageVersion(name) {
  try {
    const url = new URL(`../node_modules/${name}/package.json`, import.meta.url);
    return JSON.parse(readFileSync(url, 'utf8')).version;
  } catch {
    return null;
  }
}
