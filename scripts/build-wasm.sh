#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BLOOD_BIN="${BLOOD_BIN:-$(command -v blood || echo "$HOME/.blood/bin/blood")}"

if [ ! -x "$BLOOD_BIN" ]; then
  echo "error: blood compiler not found (set BLOOD_BIN or install from https://blood-lang.org/)" >&2
  exit 1
fi

mkdir -p "$ROOT_DIR/src/lib/wasm"
cd "$ROOT_DIR/wasm/panels-blood"
"$BLOOD_BIN" check
"$BLOOD_BIN" test
"$BLOOD_BIN" build panels_wasm.root \
  -o "$ROOT_DIR/src/lib/wasm/panels_wasm.wasm" \
  --emit cdylib \
  --target wasm32-unknown-unknown

echo "Built $ROOT_DIR/src/lib/wasm/panels_wasm.wasm ($(wc -c < "$ROOT_DIR/src/lib/wasm/panels_wasm.wasm") bytes)"
