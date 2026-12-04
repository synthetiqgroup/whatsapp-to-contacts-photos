// Tests of apps-script/Heartbeat.gs (dead man's switch) with fake Apps Script services.
// Run: node --test 'apps-script/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../Heartbeat.gs', import.meta.url), 'utf8');
const DAY = 24 * 3600 * 1000;
const T0 = Date.UTC(2026, 11, 5, 9, 0);

function sandbox() {
  const props = new Map();
  const mails = [];
  const triggers = [];
  const ctx = vm.createContext({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, String(v)),
        deleteProperty: (k) => props.delete(k),
      }),
    },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    ScriptApp: {
      newTrigger: (fn) => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create: () => triggers.push(fn) }) }) }) }),
      getProjectTriggers: () => triggers.map((fn) => ({ getHandlerFunction: () => fn })),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t.getHandlerFunction()), 1),
    },
    console: { log() {} },
  });
  vm.runInContext(code, ctx);
  return { ctx, props, mails, triggers };
}

test('heartbeat: a successful run resets the clock, a failed one does not', () => {
  const { ctx, props } = sandbox();
  ctx.reportRun_({ ok: true, set: 3 }, T0);
  assert.equal(props.get('LAST_OK_AT'), new Date(T0).toISOString());
  ctx.reportRun_({ ok: false, failed: 2, error: 'x'.repeat(1000) }, T0 + DAY);
  assert.equal(props.get('LAST_OK_AT'), new Date(T0).toISOString());
  const last = JSON.parse(props.get('LAST_RUN'));
  assert.equal(last.ok, false);
  assert.equal(last.error.length, 300);
});

test('heartbeat: no mail while runs succeed, one mail when too old, then a reminder every 3 days', () => {
  const { ctx, mails, props } = sandbox();
  ctx.reportRun_({ ok: true }, T0);
  assert.equal(ctx.checkHeartbeat(T0 + 6 * DAY).alert, false);
  assert.equal(ctx.checkHeartbeat(T0 + 8 * DAY).alert, true);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@example.com');
  assert.match(mails[0].subject, /no successful run for 8 days/);
  assert.match(mails[0].body, /npm run schedule -- status/);
  assert.equal(ctx.checkHeartbeat(T0 + 9 * DAY).alert, false, 'not every day');
  assert.equal(ctx.checkHeartbeat(T0 + 11 * DAY).alert, true, 'reminder');
  assert.equal(mails.length, 2);

  ctx.reportRun_({ ok: true }, T0 + 12 * DAY); // fixed
  assert.equal(props.has('HEARTBEAT_ALERT_AT'), false);
  assert.equal(ctx.checkHeartbeat(T0 + 13 * DAY).alert, false);
});

test('heartbeat: never reported → counted from installation; configurable age', () => {
  const { ctx, mails, props, triggers } = sandbox();
  assert.equal(ctx.checkHeartbeat(T0).alert, false, 'nothing installed, nothing reported');
  ctx.installHeartbeatTrigger();
  ctx.installHeartbeatTrigger();
  assert.deepEqual(triggers, ['checkHeartbeat'], 'installing twice keeps one trigger');
  const since = Date.parse(props.get('HEARTBEAT_SINCE'));
  props.set('HEARTBEAT_MAX_AGE_DAYS', '2');
  assert.equal(ctx.checkHeartbeat(since + 1 * DAY).alert, false);
  assert.equal(ctx.checkHeartbeat(since + 3 * DAY).alert, true);
  assert.match(mails[0].body, /Last successful run: never/);
  ctx.removeHeartbeatTrigger();
  assert.deepEqual(triggers, []);
});

test('heartbeat: the delay follows the interval reported by the phone (2 intervals + 1 day)', () => {
  const { ctx, mails, props } = sandbox();
  ctx.reportRun_({ ok: true, intervalMs: 7 * DAY }, T0);
  assert.equal(props.get('RUN_INTERVAL_MS'), String(7 * DAY));
  assert.equal(ctx.checkHeartbeat(T0 + 14 * DAY).alert, false, '7-day interval: 15 days');
  assert.equal(ctx.checkHeartbeat(T0 + 16 * DAY).alert, true);
  assert.match(mails[0].body, /Alert delay: 15 days \(2 run intervals \+ 1 day\)/);
});

test('heartbeat: an interval out of range is ignored; HEARTBEAT_MAX_AGE_DAYS wins over the computed delay', () => {
  const { ctx, props } = sandbox();
  ctx.reportRun_({ ok: true, intervalMs: 30 * DAY }, T0);
  ctx.reportRun_({ ok: true, intervalMs: 60 * 1000 }, T0);
  assert.equal(props.has('RUN_INTERVAL_MS'), false);
  assert.equal(ctx.checkHeartbeat(T0 + 8 * DAY).alert, true, 'default 3-day interval: 7 days');

  const s2 = sandbox();
  s2.ctx.reportRun_({ ok: true, intervalMs: 10 * DAY }, T0);
  s2.props.set('HEARTBEAT_MAX_AGE_DAYS', '4');
  assert.equal(s2.ctx.checkHeartbeat(T0 + 5 * DAY).alert, true);
  assert.match(s2.mails[0].body, /4 days \(HEARTBEAT_MAX_AGE_DAYS\)/);
});
