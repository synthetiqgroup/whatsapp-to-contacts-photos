// Tests of the schedule status (src/schedule-status.js). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSchedule, formatPeriod, MAX_INTERVAL_MS, parseInterval, parsePendingPeriod } from '../src/schedule-status.js';

// Real output of `termux-job-scheduler --pending` on the phone (2026-12-04).
const PENDING = 'Pending Job 4217: /data/data/com.termux/files/home/whatsapp-to-contacts-photos/termux/bin/scheduled-run.sh ' +
  '(periodic: 900000ms) (persisted) (network: NetworkRequest [ NONE id=0, [ Capabilities: INTERNET&TRUSTED&VALIDATED ] ])';
const MIN = 60_000;
const run = (start, trigger = 'scheduled') => ({
  start: new Date(start).toISOString(), end: new Date(start + 60_000).toISOString(),
  trigger, mode: 'run', ok: true, counts: { set: 0, updated: 0, failed: 0 },
});

test('schedule status: period parsed from the pending job', () => {
  assert.equal(parsePendingPeriod(PENDING, '4217'), 15 * MIN);
  assert.equal(parsePendingPeriod(PENDING, '1'), null);
  assert.equal(parsePendingPeriod('', '4217'), null);
  assert.equal(formatPeriod(15 * MIN), '15 min');
  assert.equal(formatPeriod(3 * 86_400_000), '3 d');
  assert.equal(formatPeriod(12 * 3_600_000), '12 h');
});

test('schedule status: next run estimated from the last scheduled run', () => {
  const t0 = Date.UTC(2026, 11, 4, 20, 0);
  const periodMs = 15 * MIN;
  const entries = [run(t0), run(t0 + 5 * MIN, 'manual')];

  let lines = describeSchedule({ periodMs, entries, now: new Date(t0 + 10 * MIN) });
  assert.match(lines[0], /every 15 min/);
  assert.match(lines[1], /^Last run: .* manual OK/);
  assert.match(lines[2], /^Last scheduled run: .* scheduled OK/);
  assert.match(lines[3], /^Next run: around .*may start it later/);

  lines = describeSchedule({ periodMs, entries, now: new Date(t0 + 20 * MIN) });
  assert.match(lines.at(-1), /due since .* should start soon/);

  lines = describeSchedule({ periodMs, entries, now: new Date(t0 + 40 * MIN) });
  assert.match(lines.at(-1), /overdue since .*run\.log/);
});

test('schedule status: no job, no scheduled run yet, unreadable history', () => {
  assert.match(describeSchedule({ periodMs: null, entries: [] })[0], /No scheduled job/);
  assert.match(describeSchedule({ periodMs: 15 * MIN, entries: [run(Date.now(), 'manual')] }).at(-1), /No scheduled run yet/);
  assert.match(describeSchedule({ periodMs: 15 * MIN, entries: null }).at(-1), /History unreadable/);
});

test('interval: from 15 minutes (Android) to 10 days (WhatsApp), with an explanation otherwise', () => {
  assert.equal(parseInterval('3d'), 3 * 86_400_000);
  assert.equal(parseInterval(' 12h '), 12 * 3_600_000);
  assert.equal(parseInterval('15m'), 15 * MIN);
  assert.equal(parseInterval('10d'), MAX_INTERVAL_MS);
  assert.throws(() => parseInterval('14m'), /15 minutes/);
  assert.throws(() => parseInterval('11d'), /10 days at most.*WhatsApp/);
  assert.throws(() => parseInterval('241h'), /10 days at most/);
  for (const bad of ['', '3', 'd', '3 days', '1.5d', null]) assert.throws(() => parseInterval(bad), /format/);
});
