/**
 * Dead man's switch: every phone run reports its result (web app action "reportRun"); a daily
 * time-driven trigger e-mails the account owner when no run has succeeded for too long
 * (phone off, job cancelled, Termux removed, WhatsApp session revoked...).
 *
 * Setup, once, from the editor: run installHeartbeatTrigger() (asks for the extra permissions:
 * send mail as you, manage triggers). testHeartbeatMail() sends a test e-mail.
 * Script properties used: LAST_RUN, LAST_OK_AT, HEARTBEAT_SINCE, HEARTBEAT_ALERT_AT,
 * and optionally HEARTBEAT_MAX_AGE_DAYS (default 7).
 */

const HEARTBEAT_DEFAULT_MAX_AGE_DAYS = 7;
const HEARTBEAT_REMIND_EVERY_MS = 3 * 24 * 3600 * 1000; // while it stays broken, remind every 3 days
const HEARTBEAT_HOUR = 9;
const DAY_MS = 24 * 3600 * 1000;

/** Web app action: stores the result of a phone run. */
function reportRun_(params, now) {
  const p = params || {};
  const at = new Date(now || Date.now()).toISOString();
  const run = {
    at: at,
    ok: p.ok === true,
    set: Number(p.set) || 0,
    updated: Number(p.updated) || 0,
    failed: Number(p.failed) || 0,
    error: p.error ? String(p.error).slice(0, 300) : undefined,
  };
  const props = PropertiesService.getScriptProperties();
  props.setProperty('LAST_RUN', JSON.stringify(run));
  if (run.ok) {
    props.setProperty('LAST_OK_AT', at);
    props.deleteProperty('HEARTBEAT_ALERT_AT');
  }
  return { recorded: true };
}

/** Daily trigger. Sends an e-mail when the last successful run is too old (at most every 3 days). */
function checkHeartbeat(now) {
  now = typeof now === 'number' ? now : Date.now();
  const props = PropertiesService.getScriptProperties();
  const maxAgeDays = Number(props.getProperty('HEARTBEAT_MAX_AGE_DAYS')) || HEARTBEAT_DEFAULT_MAX_AGE_DAYS;
  const lastOk = Date.parse(props.getProperty('LAST_OK_AT') || '') || 0;
  const since = Date.parse(props.getProperty('HEARTBEAT_SINCE') || '') || 0;
  const reference = Math.max(lastOk, since);
  if (!reference || now - reference <= maxAgeDays * DAY_MS) return { alert: false };

  const lastAlert = Date.parse(props.getProperty('HEARTBEAT_ALERT_AT') || '') || 0;
  if (lastAlert && now - lastAlert < HEARTBEAT_REMIND_EVERY_MS) return { alert: false, reminded: true };

  const lastRun = props.getProperty('LAST_RUN');
  const days = Math.floor((now - reference) / DAY_MS);
  const body = [
    'No successful run of whatsapp-to-contacts-photos for ' + days + ' days.',
    '',
    'Last successful run: ' + (lastOk ? new Date(lastOk).toISOString() : 'never'),
    'Last reported run: ' + (lastRun || 'none'),
    '',
    'On the phone, in ~/whatsapp-to-contacts-photos/termux:',
    '  npm run schedule -- status',
    '  npm run history',
    '  tail -n 30 ~/.local/share/whatsapp-to-contacts-photos/run.log',
    '',
    'WhatsApp unlinks a device unused for about 30 days. See docs/OPERATIONS.md.',
  ].join('\n');
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(),
    'whatsapp-to-contacts-photos: no successful run for ' + days + ' days', body);
  props.setProperty('HEARTBEAT_ALERT_AT', new Date(now).toISOString());
  return { alert: true, days: days };
}

/** Run once from the editor: (re)creates the daily trigger. */
function installHeartbeatTrigger() {
  removeHeartbeatTrigger();
  ScriptApp.newTrigger('checkHeartbeat').timeBased().everyDays(1).atHour(HEARTBEAT_HOUR).create();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('HEARTBEAT_SINCE', new Date().toISOString());
  console.log('Daily heartbeat check installed (around %s:00). Alert after %s days without a successful run.',
    HEARTBEAT_HOUR, Number(props.getProperty('HEARTBEAT_MAX_AGE_DAYS')) || HEARTBEAT_DEFAULT_MAX_AGE_DAYS);
}

function removeHeartbeatTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkHeartbeat') ScriptApp.deleteTrigger(t);
  });
}

/** Sends a test e-mail and prints the heartbeat state. */
function testHeartbeatMail() {
  const props = PropertiesService.getScriptProperties();
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'whatsapp-to-contacts-photos: test e-mail',
    'The heartbeat check can send you e-mails.\n\nLast successful run: ' +
    (props.getProperty('LAST_OK_AT') || 'never') + '\nLast reported run: ' + (props.getProperty('LAST_RUN') || 'none'));
  console.log('Test e-mail sent. Triggers: %s', ScriptApp.getProjectTriggers()
    .map(function (t) { return t.getHandlerFunction(); }).join(', ') || 'none');
}
