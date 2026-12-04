// Thin wrapper around `termux-keystore sign` (Termux:API).
// The private keys never leave the Android hardware keystore: we only get signatures back.
import { spawn } from 'node:child_process';

export const SIGN_KEY_ALIAS = 'wcp-sign'; // EC P-256, signs requests to the Apps Script web app
export const SESSION_KEY_ALIAS = 'wcp-session'; // RSA 2048, deterministic signature → session encryption key

const DEFAULT_TIMEOUT_MS = 30_000; // termux-api hangs forever when the Termux:API app is missing

/**
 * Signs `data` with the key `alias`. Resolves with the raw signature bytes.
 * `command` can be overridden for tests.
 */
export function keystoreSign(alias, algorithm, data, { command = 'termux-keystore', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['sign', alias, algorithm], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`termux-keystore sign timed out after ${timeoutMs} ms (is the Termux:API app installed?)`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Cannot run ${command}: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const signature = Buffer.concat(out);
      if (code !== 0 || signature.length === 0) {
        const detail = Buffer.concat(err).toString('utf8').trim();
        reject(new Error(`termux-keystore sign ${alias} failed (exit ${code})${detail ? ': ' + detail : ''}`));
        return;
      }
      resolve(signature);
    });
    // A command that exits without reading its input (missing key, wrong arguments) closes the pipe:
    // the write then fails with EPIPE. The exit code, handled above, is the error to report.
    child.stdin.on('error', () => {});
    child.stdin.end(data);
  });
}
