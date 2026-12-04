// Baileys auth state (credentials + Signal keys) kept in one encrypted file.
// Same contract as Baileys' useMultiFileAuthState, but nothing is ever written in clear.
import { join } from 'node:path';
import { BufferJSON, initAuthCreds, proto } from 'baileys';
import { dataDir, readEncrypted, writeEncrypted } from './storage.js';

const AAD = 'wcp-whatsapp-session-v1';

export function sessionPath(dir = dataDir()) {
  return join(dir, 'session.enc');
}

/**
 * True once WhatsApp accepted the pairing. Baileys never sets `creds.registered`, and
 * `creds.me` is already filled while a pairing code is pending; `creds.account` (the signed
 * device identity) only arrives with the pair-success.
 */
export function isPaired(creds) {
  return Boolean(creds.account && creds.me?.id);
}

/**
 * Loads (or creates in memory) the session. Every change is written back, encrypted;
 * writes are serialized and coalesced so the file always holds the latest state.
 * With `fresh`, ignores the stored state and starts from new credentials (new pairing).
 */
export async function useEncryptedAuthState(key, { path = sessionPath(), fresh = false } = {}) {
  const raw = fresh ? null : await readEncrypted(path, key, AAD);
  const stored = raw ? JSON.parse(raw.toString('utf8'), BufferJSON.reviver) : {};
  const creds = stored.creds || initAuthCreds();
  const keys = stored.keys || {};

  let writing = null;
  let again = false;
  const save = () => {
    if (writing) {
      again = true; // the running write loop will pick up the latest state
      return writing;
    }
    writing = (async () => {
      do {
        again = false;
        const json = JSON.stringify({ creds, keys }, BufferJSON.replacer);
        await writeEncrypted(path, key, Buffer.from(json, 'utf8'), AAD);
      } while (again);
    })().finally(() => { writing = null; });
    return writing;
  };

  return {
    exists: raw !== null,
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          for (const id of ids) {
            let value = keys[type]?.[id];
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            out[id] = value;
          }
          return out;
        },
        set: async (data) => {
          for (const type of Object.keys(data)) {
            keys[type] ??= {};
            for (const id of Object.keys(data[type])) {
              const value = data[type][id];
              if (value) keys[type][id] = value;
              else delete keys[type][id];
            }
          }
          await save();
        },
      },
    },
    saveCreds: save,
    /** Waits for any pending write. */
    flush: async () => { if (writing) await writing; },
  };
}
