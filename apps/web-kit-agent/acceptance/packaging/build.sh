#!/usr/bin/env bash
# Build on Linux or macOS with Python 3 and rcodesign. Inputs are thin Mach-O binaries.
set -euo pipefail
if [[ $# != 4 ]]; then
  echo "Usage: build.sh ARM64_BINARY X86_64_BINARY RESOURCE_DIRECTORY OUTPUT_DIRECTORY" >&2
  exit 2
fi
src=$(cd "$(dirname "$0")" && pwd)
app="Web Kit Rollover Test.app"
mkdir -p "$4"
[[ ! -e "$4/$app" && ! -L "$4/$app" ]] || { echo "That app already exists. Select another destination." >&2; exit 1; }
tmp=$(mktemp -d "$4/.wk-build.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
python3 "$src/bundle.py" "$1" "$2" "$3" "$tmp/$app"
"${RCODESIGN:-rcodesign}" sign "$tmp/$app"
python3 "$src/verify.py" "$tmp/$app" "$3"
mv "$tmp/$app" "$4/"
