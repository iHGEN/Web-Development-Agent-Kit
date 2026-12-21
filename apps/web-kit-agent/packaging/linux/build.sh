#!/usr/bin/env bash
# Build on Linux x64 with Rust 1.90+ and the GTK 3 runtime.
set -euo pipefail
[[ $# == 2 ]] || { echo "Expected AGENT OUTPUT_DIR" >&2; exit 2; }
src=$(cd "$(dirname "$0")" && pwd)
export WEB_KIT_AGENT_PAYLOAD="$(realpath "$1")"
test -x "$WEB_KIT_AGENT_PAYLOAD"
mkdir -p "$2"
output="$2/Install Web Kit Agent"
test ! -e "$output" || { echo "Installer already exists" >&2; exit 1; }
rustc --edition=2021 -D warnings -C opt-level=s -C strip=symbols -C lto=thin \
      "$src/installer.rs" -o "$output"
