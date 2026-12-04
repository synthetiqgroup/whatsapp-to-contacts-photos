#!/data/data/com.termux/files/usr/bin/sh
# Installs or updates whatsapp-to-contacts-photos on a phone, in Termux. Safe to run again:
# every step checks what is already done and skips it.
#
#   sh ~/whatsapp-to-contacts-photos/termux/setup.sh           install, or finish an install
#   sh ~/whatsapp-to-contacts-photos/termux/setup.sh update    move to the latest release, reinstall, test
#
# First install (bootstrap), in a fresh Termux from F-Droid:
#   pkg install -y git && git clone https://github.com/synthetiqgroup/whatsapp-to-contacts-photos.git ~/whatsapp-to-contacts-photos && sh ~/whatsapp-to-contacts-photos/termux/setup.sh
#
# Everything is inside main(), called on the last line: the shell has read the whole file before it
# runs anything, so checking out another release while this script runs is safe.

main() {
  set -eu
  TERMUX_DIR=$(cd "$(dirname "$0")" && pwd)
  REPO_DIR=$(dirname "$TERMUX_DIR")
  DATA_DIR="${WCP_DATA_DIR:-$HOME/.local/share/whatsapp-to-contacts-photos}"
  MODE="${1:-install}"
  SKIP_CHECKOUT="${WCP_SKIP_CHECKOUT:-}"

  case "$MODE" in
    install|update) ;;
    *) echo "Usage: sh termux/setup.sh [install|update]"; exit 2 ;;
  esac

  # 1. Code: the latest release tag (vX.Y.Z), then this script again from that release.
  if [ -z "$SKIP_CHECKOUT" ]; then
    step "Release"
    git -C "$REPO_DIR" fetch --quiet --tags --force origin
    tag=$(git -C "$REPO_DIR" tag -l 'v*' --sort=-v:refname | head -n 1)
    if [ -n "$tag" ]; then
      current=$(git -C "$REPO_DIR" describe --tags --exact-match 2>/dev/null || echo none)
      if [ "$current" != "$tag" ]; then
        git -C "$REPO_DIR" checkout --quiet "$tag"
        ok "now on $tag (was $current)"
      else
        ok "already on $tag"
      fi
    else
      ok "no release tag yet: staying on $(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD)"
    fi
    WCP_SKIP_CHECKOUT=1 exec sh "$TERMUX_DIR/setup.sh" "$MODE"
  fi

  # 2. Apps: Termux and Termux:API from F-Droid.
  step "Termux apps"
  release=$(termux-info 2>/dev/null | sed -n 's/^TERMUX_APK_RELEASE=//p' | head -n 1)
  if [ "$release" != "F_DROID" ]; then
    fail "Termux does not come from F-Droid (TERMUX_APK_RELEASE=${release:-unknown}). Reinstall Termux and Termux:API from F-Droid (docs/INSTALL.md, 2.1)."
  fi
  ok "Termux from F-Droid"

  # 3. Packages. Configuration files changed locally are kept (no interactive question).
  step "Packages"
  pkg update -y
  apt-get -y -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef upgrade
  pkg install -y nodejs-lts git termux-api
  apt-mark hold nodejs-lts >/dev/null
  expected=$(sed -n 's/^export const EXPECTED_NODE_MAJOR = \([0-9]*\).*/\1/p' "$TERMUX_DIR/src/runtime.js")
  major=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$major" != "$expected" ]; then
    fail "Node $major is installed, the project expects Node $expected (docs/INSTALL.md, 2.2)."
  fi
  ok "Node $(node --version), held (apt-mark hold nodejs-lts)"

  # 4. Termux:API answers (it hangs forever when the app is missing or from another source).
  step "Termux:API"
  if ! timeout 30 termux-battery-status >/dev/null 2>&1; then
    fail "termux-battery-status does not answer: install Termux:API from F-Droid, open it once, then run this script again."
  fi
  ok "Termux:API answers"

  # 5. Keystore keys (never exported; see docs/INSTALL.md, 2.4).
  step "Keystore keys"
  keys=$(termux-keystore list)
  if echo "$keys" | grep -q '"wcp-sign"'; then ok "wcp-sign exists"; else
    termux-keystore generate wcp-sign -a EC -s 256 >/dev/null
    ok "wcp-sign created"
  fi
  if echo "$keys" | grep -q '"wcp-session"'; then ok "wcp-session exists"; else
    termux-keystore generate wcp-session -a RSA -s 2048 >/dev/null
    ok "wcp-session created"
  fi

  # 6. Node dependencies (pinned by package-lock.json) and tests.
  step "Dependencies and tests"
  cd "$TERMUX_DIR"
  npm ci --no-audit --no-fund
  npm test >/dev/null 2>&1 || { npm test; fail "tests failed"; }
  ok "tests pass"

  if [ "$MODE" = update ]; then
    step "Check"
    npm run --silent google-check
    npm run --silent schedule -- status
    echo
    echo "Updated. The scheduled job keeps running with the new code."
    exit 0
  fi

  # 7. Apps Script web app: public key, then URL.
  step "Google web app"
  if [ -f "$DATA_DIR/config.json" ] && grep -q '"webAppUrl"' "$DATA_DIR/config.json"; then
    ok "web app URL already saved"
  else
    echo "Copy the whole line below, braces included, into the Apps Script script property SIGNING_PUBLIC_KEY"
    echo "(Project Settings > Script properties; docs/INSTALL.md, section 1), and save it before going on:"
    echo
    npm run --silent public-key
    echo
    echo "Then paste the web app URL, ending in /exec (editor: Deploy > Manage deployments > Web app > URL):"
    read -r url
    npm run --silent set-url -- "$url"
  fi
  npm run --silent google-check || fail "the web app refuses this phone: check SIGNING_PUBLIC_KEY and the URL (npm run set-url), then run this script again."

  # 8. WhatsApp pairing.
  step "WhatsApp"
  if [ -f "$DATA_DIR/session.enc" ]; then
    ok "already paired"
  else
    echo "Your own WhatsApp number: + then country code then number without its leading 0, no spaces"
    echo "(e.g. 06 12 34 56 78 in France -> +33612345678):"
    read -r number
    npm run --silent pair -- "$number"
  fi

  # 9. Dry run, then scheduling.
  step "Dry run (writes nothing)"
  npm run --silent sync -- --dry-run

  step "Scheduling"
  while :; do
    echo "Run every how long? From 15m to 10d, e.g. 3d, 7d, 12h. Enter = 3d, 'no' = do not schedule:"
    read -r interval
    case "$interval" in
      no|n|N|non) echo "Not scheduled. Later: npm run schedule -- 3d"; break ;;
      '') interval=3d ;;
    esac
    if npm run --silent schedule -- "$interval"; then
      npm run --silent schedule -- status
      break
    fi
  done

  echo
  echo "Done. Android often starts the first scheduled run right away: if the status above says RUNNING, it is"
  echo "the first real run (follow it: tail -f $DATA_DIR/run.log). Otherwise start it: cd $TERMUX_DIR && npm run sync"
  echo "Also check, in Android settings, that Termux and Termux:API have an unrestricted battery (docs/INSTALL.md, 2.1)."
}

step() { printf '\n== %s\n' "$1"; }
ok() { printf '   ok: %s\n' "$1"; }
fail() { printf '\n   FAILED: %s\n' "$1" >&2; exit 1; }

main "$@"
