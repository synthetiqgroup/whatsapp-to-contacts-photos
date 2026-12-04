#!/usr/bin/env node
// Periodic run with termux-job-scheduler (Android JobScheduler: survives reboots, runs only with network).
// Usage: npm run schedule -- 3d | 15m | 12h | off | status
// status: the job, the last run and an estimate of the next one (Android does not give it).
// Android does not allow a period shorter than 15 minutes.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveSessionKey } from '../src/crypto.js';
import { readHistory } from '../src/history.js';
import { describeSchedule, parsePendingPeriod } from '../src/schedule-status.js';

const JOB_ID = '4217'; // arbitrary, fixed: scheduling again replaces the previous job
const SCRIPT = fileURLToPath(new URL('./scheduled-run.sh', import.meta.url));
const MIN_PERIOD_MS = 15 * 60_000;
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };

const arg = process.argv[2];
const scheduler = (args) => execFileSync('termux-job-scheduler', args, { encoding: 'utf8', timeout: 30_000 }).trim();

try {
  if (arg === 'status') {
    const periodMs = parsePendingPeriod(scheduler(['--pending']), JOB_ID);
    const entries = periodMs === null ? [] : await deriveSessionKey().then(readHistory).catch(() => null);
    for (const line of describeSchedule({ periodMs, entries })) console.log(line);
  } else if (arg === 'off') {
    console.log(scheduler(['--cancel', '--job-id', JOB_ID]) || 'Cancelled.');
  } else {
    const m = /^(\d+)([mhd])$/.exec(arg || '');
    const periodMs = m ? Number(m[1]) * UNITS[m[2]] : NaN;
    if (!(periodMs >= MIN_PERIOD_MS)) {
      console.error('Usage: npm run schedule -- 3d | 15m | 12h | off | status   (15m minimum)');
      process.exit(2);
    }
    console.log(scheduler([
      '--job-id', JOB_ID,
      '--script', SCRIPT,
      '--period-ms', String(periodMs),
      '--network', 'any',
      '--battery-not-low', 'false',
      '--persisted', 'true',
    ]) || `Scheduled every ${arg}.`);
  }
} catch (err) {
  console.error('termux-job-scheduler failed:', err.stderr?.toString().trim() || err.message);
  process.exitCode = 1;
}
