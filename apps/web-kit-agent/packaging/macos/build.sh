#!/usr/bin/env bash
# Usage: build.sh ARM64_AGENT INTEL_AGENT OUTPUT_DIR
# Requires rustc with both Mac targets, python3, and rcodesign.
# Cross-builds use the two standard Cargo Apple linker environment variables.
set -euo pipefail
test "$#" -eq 3 || { echo "Expected Apple Silicon agent, Intel agent and output directory" >&2; exit 2; }
src=$(cd "$(dirname "$0")" && pwd)
signer=${RCODESIGN:-rcodesign}
version=$(awk -F'"' '/^version = / {print $2; exit}' "$src/../../Cargo.toml")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
app="Install Web Kit Agent.app"
mkdir -p "$3"
test ! -e "$3/$app" || { echo "Choose an empty destination" >&2; exit 1; }
for arch in aarch64 x86_64; do
    target="$arch-apple-darwin"
    args=()
    if [[ "$arch" == aarch64 ]]; then linker=${CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER:-}
    else linker=${CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER:-}; fi
    if [[ -n "$linker" ]]; then args+=("-C" "linker=$linker"); fi
    rustc --edition=2021 --target "$target" "${args[@]}" -C opt-level=s -C strip=symbols -C panic=abort "$src/setup.rs" -o "$tmp/$arch"
done
python3 "$src/bundle.py" "$tmp" "$version" "$1" "$2"
"$signer" sign "$tmp/$app"
python3 "$src/verify.py" "$tmp/$app"
mv "$tmp/$app" "$3/"
