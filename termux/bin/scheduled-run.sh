#!/data/data/com.termux/files/usr/bin/sh
# Started by termux-job-scheduler (see bin/schedule.js). Output goes to run.log in the data directory.
# The job may start with a minimal environment: make sure Termux binaries are found.
export PATH="/data/data/com.termux/files/usr/bin:$PATH"
DATA="${WCP_DATA_DIR:-$HOME/.local/share/whatsapp-to-contacts-photos}"
mkdir -p "$DATA"
cd "$(dirname "$0")/.." || exit 1
exec node bin/run.js --scheduled >> "$DATA/run.log" 2>&1
