# voca-wasm

[tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de) v0.2.0, a German text-to-speech model of 20 MB, running
unchanged in the browser: https://voca.gottz.de

- **Text rules:** the model's own Python modules, unchanged, in Pyodide (`py/voca_front.py` is a thin layer after
  `OnnxVoice.speak` of tiny-voca-de).
- **Phonemes:** eSpeak NG as WebAssembly, npm `espeak-ng` 1.0.2, the build the model was trained with; called as
  `tools/espeak-de.mjs` of tiny-voca-de calls it.
- **Model:** the released ONNX graph in ONNX Runtime Web, in a worker; audio is played piece by piece.

`./build.sh` builds `dist/` and installs it (`BUILD_ONLY=1` builds only). It expects the release files under
`.work/release/` (checked against `upstream.sha256`), tiny-voca-de at v0.2.0 under `.work/upstream/`, and `npm ci`.

Checks, after a build (`BUILD_ONLY=1 ./build.sh`): `test/gold.py` (reference in Python, writes `.work/gold/`),
`test/parity.mjs` (the engine under Node against that reference), `test/e2e.cjs URL OUTDIR` (headless Chrome with a
globally installed puppeteer).

Licenses: this repository Apache-2.0; what the page serves: `tools/licenses/LICENSES.txt`, `web/SOURCE.txt`.
