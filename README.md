# voca-wasm

[tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de) v0.2.0, a German text-to-speech model of 20 MB, running
unchanged in the browser: https://voca.gottz.de

- **Text rules:** the model's own Python modules, unchanged, in Pyodide (`py/voca_front.py` is a thin layer after
  `OnnxVoice.speak` of tiny-voca-de); or their translation to TypeScript in `src/text/` (`?front=ts` for one visit,
  `VOCA_FRONT=ts ./build.sh` as the default), which gives the same pieces, tokens and stress on the parity corpus
  below and loads 20 kB of tables instead of 13 MB of Python. `src/text/NOTICE` says what was changed.
- **Phonemes:** eSpeak NG as WebAssembly, npm `espeak-ng` 1.0.2, the build the model was trained with; called as
  `tools/espeak-de.mjs` of tiny-voca-de calls it.
- **Model:** the released ONNX graph in ONNX Runtime Web, in a worker; audio is played piece by piece.

`./build.sh` builds `dist/` and installs it (`BUILD_ONLY=1` builds only). It expects the release files under
`.work/release/` (checked against `upstream.sha256`), tiny-voca-de at v0.2.0 under `.work/upstream/`, and `npm ci`.

Checks, after a build (`BUILD_ONLY=1 ./build.sh`): `test/gold.py` (reference in Python, writes `.work/gold/`),
`test/parity.mjs` (the engine under Node against that reference), `test/e2e.cjs URL OUTDIR` (headless Chrome with a
globally installed puppeteer).

Checks of the TypeScript text rules (`test/run-text-parity.sh OUT_DIR` runs the whole comparison):
`test/text-fixtures.mjs` (upstream's shared cases and the model's front end fingerprint), `test/unicode_expect.py`
with `test/text-unicode.mjs` and `test/text-unicode-chrome.cjs` (Python's character semantics for every code point),
`test/corpus_all.py` (19063 inputs: `test/corpus/make_corpus.py` writes them from the rules and tables, and
`test/corpus/coverage.py` shows that they reach every rule), `test/text_ref.py` (the Python stage with real eSpeak,
a trace of every stage) against `test/text-parity.mjs` (the port) and `test/text-pyodide.mjs` (Pyodide),
`test/text-narrow.mjs`, `test/text-mutants.mjs`, `test/espeak_synth.py` with `test/text-synth.mjs`, and
`test/text_limits.py` with `test/text-limits.mjs` (very long inputs, Python's recursion limit, int()).
`test/measure.cjs BASE_URL OUT.json` measures both kinds of text rules in headless Chrome.

Licenses: this repository Apache-2.0; what the page serves: `tools/licenses/LICENSES.txt`, `web/SOURCE.txt`.
