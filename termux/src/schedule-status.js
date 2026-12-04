// Status of the periodic job: Android does not tell when the next run will happen, so it is
// estimated from the last scheduled run in the history plus the job's period.
import { formatEntry } from './history.js';

/** Period (ms) of our job in `termux-job-scheduler --pending` output, or null when not scheduled. */
export function parsePendingPeriod(pendingText, jobId) {
  const line = String(pendingText).split('\n').find((l) => l.includes(`Job ${jobId}:`));
  if (!line) return null;
  const m = /periodic: (\d+)ms/.exec(line);
  return m ? Number(m[1]) : 0; // 0: scheduled once, not periodic
}

export function formatPeriod(ms) {
  if (ms % 86_400_000 === 0) return `${ms / 86_400_000} d`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  return `${Math.round(ms / 60_000)} min`;
}

const time = (d) => d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });

/** Lines to print for `npm run schedule -- status`. `entries` is the run history (null if unreadable). */
export function describeSchedule({ periodMs, entries, now = new Date() }) {
  if (periodMs === null) return ['No scheduled job (npm run schedule -- 3d to create one).'];
  const lines = [periodMs ? `Scheduled job: every ${formatPeriod(periodMs)}.` : 'Scheduled job: once (not periodic).'];
  if (!entries) return [...lines, 'History unreadable: last and next run unknown.'];

  const last = entries.at(-1);
  if (last) lines.push(`Last run: ${formatEntry(last)}`);
  const lastScheduled = [...entries].reverse().find((e) => e.trigger === 'scheduled');
  if (!lastScheduled) return [...lines, 'No scheduled run yet: the first one should start within one period.'];

  if (lastScheduled !== last) lines.push(`Last scheduled run: ${formatEntry(lastScheduled)}`);
  if (!periodMs) return lines;
  const next = new Date(new Date(lastScheduled.start).getTime() + periodMs);
  if (next > now) {
    lines.push(`Next run: around ${time(next)} (Android may start it later, e.g. while the phone sleeps).`);
  } else if (now - next > periodMs) {
    lines.push(`Next run: overdue since ${time(next)}, more than one period late. Check that the phone has a network, ` +
      'that Termux and Termux:API are not force-stopped, and the end of run.log.');
  } else {
    lines.push(`Next run: due since ${time(next)}, should start soon.`);
  }
  return lines;
}
