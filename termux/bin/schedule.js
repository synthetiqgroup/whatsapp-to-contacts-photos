#!/usr/bin/env node
// Periodic run with termux-job-scheduler (Android JobScheduler: survives reboots, runs only with network).
// Usage: npm run schedule -- <interval> | off | status
//   <interval>  3d (default suggested by setup.sh), 12h, 15m...: from 15 minutes (Android) to 10 days (WhatsApp)
//   status      the job, the last run and an estimate of the next one (Android does not give it)
// The interval is kept in config.json and sent with each run's report, so that the alert e-mail
// (apps-script/Heartbeat.gs) waits 2 intervals + 1 day.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveSessionKey } from '../src/crypto.js';
import { readConfig, writeConfig } from '../src/config.js';
import { readHistory } from '../src/history.js';
import { describeSchedule, parseInterval, parsePendingPeriod } from '../src/schedule-status.js';

const JOB_ID = '4217'; // arbitrary, fixed: scheduling again replaces the previous job
const SCRIPT = fileURLToPath(new URL('./scheduled-run.sh', import.meta.url));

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
    let periodMs;
    try {
      periodMs = parseInterval(arg);
    } catch (err) {
      console.error(`${err.message}\nUsage: npm run schedule -- 3d | 12h | 15m | off | status`);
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
    await writeConfig({ ...(await readConfig()), scheduleIntervalMs: periodMs });
  }
} catch (err) {
  console.error('termux-job-scheduler failed:', err.stderr?.toString().trim() || err.message);
  process.exitCode = 1;
}
