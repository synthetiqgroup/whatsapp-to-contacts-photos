// Local data directory, encrypted files and the single-run lock.
// Data lives outside the git checkout so it can never be committed by mistake.
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decrypt, encrypt } from './crypto.js';

export function dataDir() {
  return process.env.WCP_DATA_DIR || join(homedir(), '.local', 'share', 'whatsapp-to-contacts-photos');
}

export async function ensureDataDir(dir = dataDir()) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Decrypted content of `path`, or null when the file does not exist. */
export async function readEncrypted(path, key, aad) {
  let blob;
  try {
    blob = await readFile(path);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return decrypt(key, blob, aad);
}

/** Atomic write (temp file + rename), readable by the owner only. */
export async function writeEncrypted(path, key, plaintext, aad) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, encrypt(key, plaintext, aad), { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Prevents two runs (scheduled + manual) from using the WhatsApp session at the same time.
 * A lock left by a process that no longer exists is taken over.
 * Returns a function that releases the lock.
 */
export async function acquireLock(dir = dataDir()) {
  await ensureDataDir(dir);
  const path = join(dir, 'run.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number((await readFile(path, 'utf8').catch(() => '')).trim());
      if (pid && isAlive(pid)) throw new Error(`Another run is in progress (pid ${pid})`);
      await rm(path, { force: true }); // stale lock
    }
  }
  throw new Error('Could not acquire the run lock');
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}
