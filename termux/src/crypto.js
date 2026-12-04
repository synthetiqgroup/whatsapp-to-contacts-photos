// Encryption at rest for local secrets (WhatsApp session, journal).
//
// Key: the Android keystore can only sign, so the encryption key is derived from an RSA
// PKCS#1 v1.5 signature (deterministic) of a fixed challenge, through HKDF-SHA256.
// Blob format: MAGIC (4) | IV (12) | GCM tag (16) | AES-256-GCM ciphertext.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { keystoreSign, SESSION_KEY_ALIAS } from './keystore.js';

const CHALLENGE = Buffer.from('whatsapp-to-contacts-photos/session-key/v1');
const HKDF_SALT = Buffer.from('whatsapp-to-contacts-photos');
const HKDF_INFO = Buffer.from('aes-256-gcm/at-rest/v1');
const RSA_2048_SIGNATURE_LENGTH = 256;

const MAGIC = Buffer.from('WCP1');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + IV_LENGTH + TAG_LENGTH;

/**
 * Derives the 32-byte encryption key from the keystore.
 * With `checkDeterminism`, signs twice and refuses to continue if the signatures differ
 * (a non-deterministic key would make every encrypted file unreadable on the next run).
 */
export async function deriveSessionKey({ sign = keystoreSign, checkDeterminism = false } = {}) {
  const signature = await sign(SESSION_KEY_ALIAS, 'SHA256withRSA', CHALLENGE);
  if (signature.length !== RSA_2048_SIGNATURE_LENGTH) {
    throw new Error(`Unexpected ${SESSION_KEY_ALIAS} signature length ${signature.length} (expected an RSA 2048 key)`);
  }
  if (checkDeterminism) {
    const again = await sign(SESSION_KEY_ALIAS, 'SHA256withRSA', CHALLENGE);
    if (again.length !== signature.length || !timingSafeEqual(again, signature)) {
      throw new Error(`${SESSION_KEY_ALIAS} signatures are not deterministic: cannot derive a stable key`);
    }
  }
  return Buffer.from(hkdfSync('sha256', signature, HKDF_SALT, HKDF_INFO, 32));
}

export function encrypt(key, plaintext, aad) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

export function decrypt(key, blob, aad) {
  if (blob.length < HEADER_LENGTH || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Not an encrypted file (bad header)');
  }
  const iv = blob.subarray(MAGIC.length, MAGIC.length + IV_LENGTH);
  const tag = blob.subarray(MAGIC.length + IV_LENGTH, HEADER_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(blob.subarray(HEADER_LENGTH)), decipher.final()]);
  } catch {
    throw new Error('Cannot decrypt: wrong key or corrupted file');
  }
}
