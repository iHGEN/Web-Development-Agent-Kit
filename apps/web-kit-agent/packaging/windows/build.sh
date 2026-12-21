#!/usr/bin/env bash
# Build the GUI installer with an embedded Windows x64 CLI from the same release.
set -euo pipefail
[[ $# -eq 2 && -f "$1" ]] || { echo "usage: $0 AGENT_EXE OUTPUT_FOLDER" >&2; exit 2; }
agent="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
cd "$(dirname "$0")"
tmp="$(mktemp -d "$out/.wk-build.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
target=x86_64-pc-windows-gnullvm
opts=(--target "$target" --edition 2021 -Dwarnings -C opt-level=s -C panic=abort -C lto=thin -C strip=symbols -C codegen-units=1)
if [[ -n "${CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER:-}" ]]; then
    opts+=(-C linker="$CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER")
fi
rustc "${opts[@]}" --cfg launch_at_login bootstrap.rs -o "$tmp/login.exe"
WK_AGENT_BINARY="$agent" WK_STARTUP_BINARY="$tmp/login.exe" rustc "${opts[@]}" bootstrap.rs -o "$tmp/installer.exe"
mv "$tmp/installer.exe" "$out/Install Web Kit Agent.exe"
