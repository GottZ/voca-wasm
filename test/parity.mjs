// Parität der Engine (Textregeln + eSpeak-WASM + ONNX Runtime Web) gegen das Gold der Python-Referenz.
//   node test/parity.mjs [--front ts|py]      (py: tiny-voca-de's Python in Pyodide, ts: src/text; default py)
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import * as ort from 'onnxruntime-web';
import ESpeak from 'espeak-ng/dist/espeak-ng.js';
const W = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const front = process.argv.includes('--front') ? process.argv[process.argv.indexOf('--front') + 1] : 'py';
await build({ entryPoints: [W + '/src/engine.ts'], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile: W + '/build/engine.mjs', logLevel: 'warning' });
const { Engine } = await import(pathToFileURL(W + '/build/engine.mjs').href);
const t0 = Date.now();
const espeakWasm = await WebAssembly.compile(readFileSync(W + '/node_modules/espeak-ng/dist/espeak-ng.wasm'));
ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(readFileSync(W + '/.work/release/tiny-voca-de.onnx'), { executionProviders: ['wasm'] });
const metaJson = readFileSync(W + '/.work/release/tiny-voca-de.json', 'utf8');
const rules = front === 'ts'
  ? { textTables: JSON.parse(readFileSync(W + '/src/text/tables.json', 'utf8')) }
  : { pyodide: await (await import('pyodide')).loadPyodide(), frontFiles: JSON.parse(readFileSync(W + '/build/front.json', 'utf8')) };
const engine = new Engine({ ...rules, espeakFactory: ESpeak, espeakWasm, ort, session, metaJson });
await engine.init();
console.log('textregeln', engine.textRules, 'bereit nach', Date.now() - t0, 'ms');
const gold = JSON.parse(readFileSync(W + '/.work/gold/gold.json', 'utf8'));
let bad = 0, pieces = 0, worstRms = 0, tPlan = 0, tRun = 0, seconds = 0;
for (const [n, g] of gold.entries()) {
  let t = Date.now();
  const plan = await engine.plan(g.text, null);
  tPlan += Date.now() - t;
  const same = plan.length === g.pieces.length && plan.every((p, i) => JSON.stringify([p.ids, p.stress, p.style_index, p.piece]) === JSON.stringify([g.pieces[i].ids, g.pieces[i].stress, g.pieces[i].style_index, g.pieces[i].piece]));
  if (!same) { bad++; console.log('ABWEICHUNG Text', n, JSON.stringify(plan.map((p) => p.ids.length)), 'gold', JSON.stringify(g.pieces.map((p) => p.ids.length))); continue; }
  for (const [i, p] of plan.entries()) {
    t = Date.now();
    const waves = await engine.speakPiece(p, { voice: 0, speed: 1, pitchShift: 0, pitchRange: 1 });
    tRun += Date.now() - t;
    const a = waves[0]; pieces++; seconds += a.length / 24000;
    let s = 0; for (const x of a) s += x * x;
    const rms = Math.sqrt(s / a.length), rel = Math.abs(rms - g.pieces[i].rms) / g.pieces[i].rms;
    worstRms = Math.max(worstRms, rel);
    if (a.length !== g.pieces[i].samples || rel > 0.02) { bad++; console.log('TON weicht ab Text', n, 'Stück', i, a.length, g.pieces[i].samples, rms.toFixed(5), g.pieces[i].rms.toFixed(5)); }
  }
}
console.log(`texte ${gold.length}, stücke ${pieces}, abweichungen ${bad}, größte RMS-Abweichung ${(worstRms * 100).toFixed(3)} %`);
console.log(`textstufe ${tPlan} ms gesamt, modell ${tRun} ms für ${seconds.toFixed(1)} s Ton (Faktor ${(seconds / (tRun / 1000)).toFixed(1)}, 1 Thread)`);
process.exit(bad ? 1 : 0);
