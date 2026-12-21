#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/stub" <<'STUB'
#!/bin/sh
case "$1" in
    start|stop) echo "$1" >> "$WK_DISPOSABLE_HOME/events";;
    status) printf 'running\nWeb Kit Agent\nProject discovery · ready\n';;
    *) exit 1;;
esac
STUB
chmod +x "$tmp/stub"
printf keep > "$tmp/checkpoints"
"$src/build.sh" "$tmp/stub" "$tmp"
WEB_KIT_AGENT_PAYLOAD="$tmp/stub" rustc --edition=2021 --test -D warnings "$src/installer.rs" -o "$tmp/check"
env -i HOME="$tmp/User Space 100%" XDG_CONFIG_HOME="$tmp/My Config" WK_DISPOSABLE_HOME="$tmp" PATH=/usr/bin:/bin "$tmp/check"
