// Local configuration (outside the git checkout): config.json in the data directory.
// Holds the web app URL, which is not a secret on its own but is kept out of the repository.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir, ensureDataDir } from './storage.js';
import { isWebAppUrl } from './google.js';

export function configPath(dir = dataDir()) {
  return join(dir, 'config.json');
}

export async function readConfig(path = configPath()) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`Cannot read ${path}: ${err.message}`, { cause: err });
  }
}

export async function writeConfig(config, path = configPath()) {
  await ensureDataDir();
  await writeFile(path, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}

export async function webAppUrl() {
  const { webAppUrl: url } = await readConfig();
  if (!url) throw new Error('Web app URL not configured: run `npm run set-url -- <url>`');
  if (!isWebAppUrl(url)) throw new Error(`Invalid web app URL in ${configPath()}`);
  return url;
}
