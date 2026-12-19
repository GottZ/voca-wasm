#!/usr/bin/env bash
# The whole parity run of the text stage (test/corpus_all.py):
#   1. the Python stage natively, eSpeak NG through tiny-voca-de's Node worker (npm espeak-ng 1.0.2): records and
#      eSpeak's answers, and VERIFY answers asked again the way the page's engine asks (test/text_ref.py),
#   2. the TypeScript port on the same inputs and answers (test/text-parity.mjs),
#   3. the Python stage in Pyodide on the same inputs and answers (test/text-pyodide.mjs), and the port against it,
#   4. the narrowed patterns against Python's full classes (test/text-narrow.mjs).
#   bash test/run-text-parity.sh OUT_DIR [VERIFY] [ANSWERS_DIR]     (ANSWERS_DIR: eSpeak answers of an earlier run)
#   TEXT_REF_ARGS="--exact --workers 16" bash test/run-text-parity.sh ...   (each request as the engine asks it)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:?OUT_DIR}
VERIFY=${2:-1500}
REUSE=()
if [ -n "${3:-}" ]; then REUSE=(--answers "$3"); fi
mkdir -p -m 700 "$OUT"
python3 -I test/corpus_all.py "$OUT/corpus.jsonl"
python3 -I tools/pack_front.py
rm -rf "$OUT/ref" && mkdir -m 700 "$OUT/ref"
# shellcheck disable=SC2086
.work/venv/bin/python -I test/text_ref.py "$OUT/corpus.jsonl" "$OUT/ref" --verify "$VERIFY" "${REUSE[@]}" ${TEXT_REF_ARGS:-}
rc=0
node test/text-parity.mjs "$OUT/corpus.jsonl" "$OUT/ref" --diff "$OUT/diff-ts.jsonl" --py-stack 3,998 || rc=1
node test/text-pyodide.mjs "$OUT/corpus.jsonl" "$OUT/ref" "$OUT/pyodide" || rc=1
node test/text-parity.mjs "$OUT/corpus.jsonl" "$OUT/pyodide" --diff "$OUT/diff-ts-pyodide.jsonl" --py-stack 2,998 || rc=1
node test/text-narrow.mjs "$OUT/corpus.jsonl" 400 || rc=1
exit $rc
