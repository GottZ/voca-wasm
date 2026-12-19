// Puts dist/ together: hashed file names, .gz for the large files (the route does not compress), assets.json.
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const W = new URL('..', import.meta.url).pathname;
const hash = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const assets = {};
// bytes of a first visit with each kind of text rules: "py" loads front and Pyodide, "ts" loads text
const total = { py: 0, ts: 0 };
const ONLY = { front: 'py', text: 'ts' };
function put(name, base, ext, data, gz = false) {
  const out = gz ? gzipSync(data, { level: 9 }) : data;
  const file = `${base}.${hash(data)}.${ext}${gz ? '.gz' : ''}`;
  writeFileSync(`${W}dist/${file}`, out);
  if (name) assets[name] = file;
  for (const k of Object.keys(total)) if (!ONLY[name] || ONLY[name] === k) total[k] += out.length;
  return file;
}
put('model', 'tiny-voca-de', 'onnx', readFileSync(`${W}.work/release/tiny-voca-de.onnx`), true);
put('meta', 'tiny-voca-de', 'json', readFileSync(`${W}.work/release/tiny-voca-de.json`));
put('espeak', 'espeak-ng', 'wasm', readFileSync(`${W}node_modules/espeak-ng/dist/espeak-ng.wasm`), true);
put('ort', 'ort-wasm-simd-threaded', 'wasm', readFileSync(`${W}node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm`), true);
put('ort-mjs', 'ort-wasm-simd-threaded', 'mjs', readFileSync(`${W}node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs`));
put('front', 'front', 'json', readFileSync(`${W}build/front.json`), true);
put('text', 'text', 'json', readFileSync(`${W}src/text/tables.json`), true);
for (const f of ['pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) {
  copyFileSync(`${W}node_modules/pyodide/${f}`, `${W}dist/pyodide/${f}`);
  total.py += readFileSync(`${W}node_modules/pyodide/${f}`).length;
}
writeFileSync(`${W}dist/assets.json`, JSON.stringify(assets));
// worker.js keeps its name (the page finds it beside app.js); app and style are hashed.
writeFileSync(`${W}dist/worker.js`, readFileSync(`${W}build/js/worker.js`));
for (const k of Object.keys(total)) total[k] += readFileSync(`${W}build/js/worker.js`).length;
let app = readFileSync(`${W}build/js/main.js`, 'utf8');
const appFile = put(null, 'app', 'js', Buffer.from(app));
const styleFile = put(null, 'style', 'css', readFileSync(`${W}web/style.css`));
const html = readFileSync(`${W}web/index.html`, 'utf8').replace('APP_FILE', appFile).replace('STYLE_FILE', styleFile).replaceAll('ASSET_MB_PY', String(Math.round(total.py / 1e6))).replaceAll('ASSET_MB_TS', String(Math.round(total.ts / 1e6)));
writeFileSync(`${W}dist/index.html`, html);
writeFileSync(`${W}dist/LICENSES.txt`, readFileSync(`${W}tools/licenses/LICENSES.txt`));
writeFileSync(`${W}dist/SOURCE.txt`, readFileSync(`${W}web/SOURCE.txt`));
writeFileSync(`${W}dist/favicon.svg`, readFileSync(`${W}web/favicon.svg`));
writeFileSync(`${W}dist/favicon.ico`, readFileSync(`${W}web/favicon.svg`));
console.log(`dist: ${Object.keys(assets).length} assets; first visit ${(total.py / 1e6).toFixed(1)} MB with Pyodide, ${(total.ts / 1e6).toFixed(1)} MB with the TypeScript text rules`);
