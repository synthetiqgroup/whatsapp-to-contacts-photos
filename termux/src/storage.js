// Local data directory, encrypted files and the single-run lock.
// Data lives outside the git checkout so it can never be committed by mistake.
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, uptime } from 'node:os';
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
 * The lock records the pid and the current boot. It is taken over when its process no longer
 * exists, or when it was left by an earlier boot (phone restarted during a run: the pid may
 * now belong to another process).
 * Returns a function that releases the lock.
 */
export async function acquireLock(dir = dataDir(), { boot = currentBoot } = {}) {
  await ensureDataDir(dir);
  const path = join(dir, 'run.lock');
  const thisBoot = await boot();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, boot: thisBoot }));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const lock = parseLock(await readFile(path, 'utf8').catch(() => ''));
      if (lock.pid && isAlive(lock.pid) && sameBoot(lock.boot, thisBoot)) {
        throw new Error(`Another run is in progress (pid ${lock.pid})`, { cause: err });
      }
      await rm(path, { force: true }); // stale lock
    }
  }
  throw new Error('Could not acquire the run lock');
}

/** Identifies the current boot: the kernel boot id, or else the boot time (ms). */
export async function currentBoot() {
  try {
    const id = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
    if (id) return id;
  } catch {
    // not readable: fall back to the boot time
  }
  return Math.round(Date.now() - uptime() * 1000);
}

function sameBoot(a, b) {
  if (a === undefined) return true; // old lock format (pid only): rely on the pid check
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 60_000; // clock adjustments
  return a === b;
}

function parseLock(text) {
  try {
    const lock = JSON.parse(text);
    if (typeof lock === 'number') return { pid: lock }; // old format: just the pid
    return lock && typeof lock === 'object' ? lock : {};
  } catch {
    return {};
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}
