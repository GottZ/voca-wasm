// Parity of the TypeScript text stage with the Python one (records of test/text_ref.py or test/text-pyodide.mjs):
// the same trace (text after spell_de, respell and the pronunciation fixes, every request to eSpeak), the same plan
// (pieces, styles, tokens, stress) or the same exception, and the same replan.
//
//   node test/text-parity.mjs CORPUS.jsonl REF_DIR [--diff FILE] [--live] [--py-stack BELOW,LIMIT]
//
// --py-stack: where Python's recursion limit lies for the records (src/text/context.ts): CPython in test/text_ref.py
// 3,998; Pyodide in test/text-pyodide.mjs 2,998; without it the page's (1,998).
// eSpeak answers come from REF_DIR/answers-*.jsonl (what eSpeak NG gave the Python run); --live asks the npm
// espeak-ng 1.0.2 build in this process instead (one fresh instance per run, as the page's engine does).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadText, META, TABLES } from './lib/text.mjs';

const args = process.argv.slice(2);
const [corpusFile, refDir] = args.filter((a, i) => !a.startsWith('--') && !['--diff', '--py-stack'].includes(args[i - 1]));
const stackArg = args.includes('--py-stack') ? args[args.indexOf('--py-stack') + 1].split(',').map(Number) : null;
const diffFile = args.includes('--diff') ? args[args.indexOf('--diff') + 1] : null;
const live = args.includes('--live');
const { TextFront, PythonError, pyJson } = await loadText();

const readJsonl = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const answers = new Map();
const refs = new Map();
for (const f of readdirSync(refDir).sort()) {
  if (/^answers-.*\.jsonl$/.test(f)) for (const [request, reply] of readJsonl(`${refDir}/${f}`)) answers.set(keyOf(request), reply);
  if (/^refs-.*\.jsonl$/.test(f)) for (const r of readJsonl(`${refDir}/${f}`)) refs.set(r.id, r);
}
function keyOf(request) { return pyJson(new Map(Object.entries(request))); }
const rstripNl = (s) => s.replace(/\n+$/, '');
let missing = 0;
function answer(request) {
  const reply = answers.get(keyOf(request));
  if (reply === undefined) { missing++; throw new Error('no eSpeak answer for ' + JSON.stringify(request).slice(0, 200)); }
  return reply;
}
let espeak = { ipa: async (piece) => answer({ text: rstripNl(piece) + '\n' }).ipa, many: async (pieces) => answer({ pieces }).ipas };
if (live) espeak = await liveEspeak();

const front = new TextFront(TABLES, espeak);
if (stackArg) front.pyStack = { below: stackArg[0], limit: stackArg[1] };
await front.check(META);
const items = readJsonl(corpusFile);
const asError = (e) => (e instanceof PythonError ? { error: [e.pyType, e.pyMessage] } : { error: ['JS', String(e?.message ?? e)] });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stats = { inputs: 0, noRef: 0, trace: 0, out: 0, errors: 0, sameErrors: 0, replans: 0, replan: 0, pieces: 0, tokens: 0 };
const diffs = [];
const started = Date.now();
for (const item of items) {
  const ref = refs.get(item.id);
  if (!ref) { stats.noRef++; continue; }
  stats.inputs++;
  const trace = [];
  front.trace = (kind, value) => trace.push([kind, Array.isArray(value) ? [...value] : value]);
  let out;
  try { out = await front.plan(item.text, item.style ?? null, META); } catch (e) { out = asError(e); }
  front.trace = null;
  const problems = [];
  if (!same(trace, ref.trace)) {
    stats.trace++;
    const i = trace.findIndex((t, k) => !same(t, ref.trace[k]));
    problems.push({ what: 'trace', at: i < 0 ? Math.min(trace.length, ref.trace.length) : i, ts: trace[i] ?? null, py: ref.trace[i < 0 ? trace.length : i] ?? null });
  }
  if (!same(out, ref.out)) { stats.out++; problems.push({ what: 'out', ts: out, py: ref.out }); }
  if (ref.out.error) { stats.errors++; if (same(out, ref.out)) stats.sameErrors++; } else if (Array.isArray(out)) {
    stats.pieces += out.length;
    for (const p of out) stats.tokens += p.ids.length;
  }
  if (ref.replan) {
    stats.replans++;
    const got = [];
    for (const p of Array.isArray(out) ? out : []) {
      try { got.push(await front.replan(p.piece, p.style, META)); } catch (e) { got.push(asError(e)); }
    }
    if (!same(got, ref.replan)) { stats.replan++; problems.push({ what: 'replan', ts: got, py: ref.replan }); }
  }
  if (problems.length) diffs.push({ id: item.id, text: item.text.length > 300 ? item.text.slice(0, 300) + '…' : item.text, style: item.style ?? null, problems });
}
const seconds = (Date.now() - started) / 1000;
if (diffFile) writeFileSync(diffFile, diffs.map((d) => JSON.stringify(d)).join('\n') + (diffs.length ? '\n' : ''), { mode: 0o600 });
for (const d of diffs.slice(0, 8)) console.log('ABWEICHUNG', JSON.stringify(d).slice(0, 700));
console.log(`eingaben ${stats.inputs} (ohne Referenz ${stats.noRef}), abweichend ${diffs.length}: trace ${stats.trace}, plan ${stats.out}, replan ${stats.replan} von ${stats.replans}; ` +
  `fehler in Python ${stats.errors} (gleich ${stats.sameErrors}); stücke ${stats.pieces}, tokens ${stats.tokens}; eSpeak fehlend ${missing}; ${seconds.toFixed(1)} s${live ? ' (eSpeak live)' : ''}`);
process.exit(diffs.length || stats.noRef ? 1 : 0);

async function liveEspeak() {
  const ESpeak = (await import('espeak-ng/dist/espeak-ng.js')).default;
  const { ROOT } = await import('./lib/text.mjs');
  const compiled = await WebAssembly.compile(readFileSync(ROOT + 'node_modules/espeak-ng/dist/espeak-ng.wasm'));
  const FLAGS = ['--phonout', 'out', '--sep=_', '-q', '-b', '1', '--ipa', '-v', 'de', '-f', 'in.txt'];
  const clean = (ipa) => ipa.trim().replaceAll('??', 'ʊɐ');
  const run = async (text) => {
    const instantiateWasm = (imports, done) => { WebAssembly.instantiate(compiled, imports).then((i) => done(i, compiled)); return {}; };
    const m = await ESpeak({ preRun: [(mod) => mod.FS.writeFile('in.txt', text)], arguments: FLAGS, instantiateWasm, print: () => {}, printErr: () => {} });
    try { return m.FS.readFile('out', { encoding: 'utf8' }); } catch { return ''; }
  };
  const one = async (text) => clean(await run(text.replace(/\n*$/, '\n')));
  return {
    ipa: one,
    many: async (pieces) => {
      if (pieces.length > 1 && pieces.every((x) => x.trim() && !x.includes('\n'))) {
        const lines = (await run(pieces.join('\n\n') + '\n')).split('\n').map((l) => l.trim()).filter(Boolean);
        if (lines.length === pieces.length) return lines.map(clean);
      }
      const out = [];
      for (const x of pieces) out.push(await one(x));
      return out;
    },
  };
}
