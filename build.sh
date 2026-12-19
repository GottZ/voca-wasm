#!/usr/bin/env bash
# Builds voca.gottz.de into dist/ and installs it to $DEPLOY_DIR (BUILD_ONLY=1: build only).
# Needs: .work/release/tiny-voca-de.{onnx,json} (release v0.2.0, checked against upstream.sha256),
# .work/upstream (tiny-voca-de at v0.2.0), node_modules (npm ci). See README.md.
# VOCA_FRONT=ts makes the TypeScript text rules the default (else Pyodide; ?front=ts|py chooses per visit).
set -euo pipefail
cd "$(dirname "$0")"
DEPLOY_DIR=${DEPLOY_DIR:-/var/www/gottz.voca}
sha256sum -c --quiet upstream.sha256
python3 -I tools/pack_front.py
TINY_VOCA_ESPEAK=wasm python3 -I tools/build_text_tables.py --check
npx --no-install tsc --noEmit -p .
rm -rf dist && mkdir -p dist/pyodide
VOCA_FRONT=${VOCA_FRONT:-py}
case "$VOCA_FRONT" in py|ts) ;; *) echo "VOCA_FRONT must be py or ts" >&2; exit 1;; esac
npx --no-install esbuild src/main.ts src/worker.ts --bundle --format=esm --target=es2022 --minify --outdir=build/js --log-level=warning \
  --define:VOCA_FRONT="\"$VOCA_FRONT\"" \
  --external:node:* --external:fs --external:path --external:url --external:module --external:crypto --external:worker_threads --external:ws --external:child_process --external:vm
node tools/assemble.mjs
if [ "${BUILD_ONLY:-0}" = 1 ]; then echo "built dist/ (not installed)"; exit 0; fi
install -d -m 755 "$DEPLOY_DIR" "$DEPLOY_DIR/pyodide"
find "$DEPLOY_DIR" -maxdepth 1 -type f -delete
install -m 644 dist/*.* "$DEPLOY_DIR"/
install -m 644 dist/pyodide/* "$DEPLOY_DIR/pyodide"/
echo "installed to $DEPLOY_DIR"
