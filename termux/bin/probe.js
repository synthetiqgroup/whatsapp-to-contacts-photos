#!/usr/bin/env node
// Validation tool: for the given numbers, shows whether they are on WhatsApp and what the
// profile photo request returns (photo id, URL, size), twice, to check the id is stable.
// Changes nothing, neither in WhatsApp nor in Google Contacts.
// Usage: npm run probe -- +33612345678 [+33...]
import { useEncryptedAuthState } from '../src/auth-state.js';
import { deriveSessionKey } from '../src/crypto.js';
import { acquireLock, ensureDataDir } from '../src/storage.js';
import { close, connect, createLogger, fetchProfilePhoto, lookupNumbers } from '../src/whatsapp.js';

const numbers = process.argv.slice(2).filter((a) => /^\+[1-9]\d{7,14}$/.test(a));
if (numbers.length === 0) {
  console.error('Usage: npm run probe -- +33612345678 [+33...]');
  process.exit(2);
}

const release = await acquireLock(await ensureDataDir());
let sock;
try {
  const auth = await useEncryptedAuthState(await deriveSessionKey());
  sock = await connect(auth, createLogger());
  console.log(`Connected as ${auth.state.creds.me?.id}`);

  const raw = await sock.onWhatsApp(...numbers);
  console.log('onWhatsApp raw result:', JSON.stringify(raw));
  const jids = await lookupNumbers(sock, numbers);

  for (const number of numbers) {
    const jid = jids.get(number);
    console.log(`\n${number}: ${jid ? 'on WhatsApp as ' + jid : 'not on WhatsApp'}`);
    if (!jid) continue;
    for (const round of [1, 2]) {
      const photo = await fetchProfilePhoto(sock, jid);
      if (!photo) {
        console.log(`  round ${round}: no photo (or hidden from me)`);
        continue;
      }
      const url = new URL(photo.url);
      console.log(`  round ${round}: id=${photo.id}  path=${url.pathname}`);
      console.log(`  round ${round}: picture attrs=${JSON.stringify({ ...photo.attrs, url: undefined })}`);
      if (round === 1) {
        const res = await fetch(photo.url);
        const bytes = Buffer.from(await res.arrayBuffer());
        console.log(`  download: HTTP ${res.status}, ${bytes.length} bytes, ${res.headers.get('content-type')}, ${jpegSize(bytes)}`);
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  await close(sock);
  await auth.flush();
  process.exitCode = 0;
} catch (err) {
  if (sock) await close(sock);
  console.error('Probe failed:', err.message);
  process.exitCode = 1;
} finally {
  await release();
}
process.exit(process.exitCode ?? 0);

/** Width×height read from the JPEG SOF marker, or '?'. */
function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return '?';
    const marker = buf[i + 1];
    const length = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return `${buf.readUInt16BE(i + 7)}×${buf.readUInt16BE(i + 5)} px`;
    i += 2 + length;
  }
  return '?';
}
