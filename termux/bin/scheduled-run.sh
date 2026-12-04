#!/data/data/com.termux/files/usr/bin/sh
# Started by termux-job-scheduler (see bin/schedule.js). Output goes to run.log in the data directory.
# The job may start with a minimal environment: set what Termux normally provides.
export PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export HOME="${HOME:-/data/data/com.termux/files/home}"
export PATH="$PREFIX/bin:$PATH"
export TMPDIR="${TMPDIR:-$PREFIX/tmp}"

DATA="${WCP_DATA_DIR:-$HOME/.local/share/whatsapp-to-contacts-photos}"
mkdir -p "$DATA" || exit 1
LOG="$DATA/run.log"

# Keep the log small: past ~1 MB, only the last 2000 lines are kept.
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1000000 ]; then
  tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

# Written before anything else, so the log shows that Android started the job even if node fails right away.
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) scheduled job started (pid $$)" >> "$LOG"
cd "$(dirname "$0")/.." || { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) cannot cd to the project" >> "$LOG"; exit 1; }
node bin/run.js --scheduled >> "$LOG" 2>&1
code=$?
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) scheduled job ended (exit $code)" >> "$LOG"
exit $code
