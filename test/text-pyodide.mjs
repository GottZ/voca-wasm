// The Python text stage in Pyodide (as the live page runs it) over a corpus, eSpeak answered from a reference run's
// answers: the cross-check that native CPython and Pyodide give the same records.
//
//   node test/text-pyodide.mjs CORPUS.jsonl REF_DIR OUT_DIR
//
// Writes OUT_DIR/refs-pyodide.jsonl and OUT_DIR/answers-0.jsonl (a copy of REF_DIR's answers, so that
// test/text-parity.mjs can run against OUT_DIR).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadPyodide } from 'pyodide';
const W = new URL('..', import.meta.url).pathname;
const [corpusFile, refDir, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const t0 = Date.now();
const py = await loadPyodide();
const files = JSON.parse(readFileSync(W + 'build/front.json', 'utf8'));
files['text_trace.py'] = readFileSync(W + 'test/text_trace.py', 'utf8');
for (const [path, text] of Object.entries(files)) {
  const full = `/front/${path}`;
  py.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
  py.FS.writeFile(full, text);
}
let answers = '';
for (const f of readdirSync(refDir).sort()) if (/^answers-.*\.jsonl$/.test(f)) answers += readFileSync(`${refDir}/${f}`, 'utf8');
writeFileSync(`${outDir}/answers-0.jsonl`, answers, { mode: 0o600 });
py.globals.set('ANSWERS', answers);
py.globals.set('META', readFileSync(W + '.work/release/tiny-voca-de.json', 'utf8'));
py.runPython(`
import sys, json, unicodedata
sys.path.insert(0, "/front")
import voca_front as F
import text_trace
assert F.setup(META) == json.loads(META)["frontend_fingerprint"]
TABLE = {}
for line in ANSWERS.splitlines():
    request, reply = json.loads(line)
    TABLE[json.dumps(request, ensure_ascii=False, sort_keys=True)] = reply
def ask(request):
    return TABLE[json.dumps(request, ensure_ascii=False, sort_keys=True)]
text_trace.install(ask)
def run_line(line, replan):
    return json.dumps(text_trace.run(json.loads(line), META, replan=replan), ensure_ascii=False)
`);
console.log('pyodide bereit nach', Date.now() - t0, 'ms; Python', py.runPython('sys.version.split()[0]'), 'Unicode', py.runPython('unicodedata.unidata_version'));
const runLine = py.globals.get('run_line');
const refs = new Map();
for (const f of readdirSync(refDir)) if (/^refs-.*\.jsonl$/.test(f)) for (const l of readFileSync(`${refDir}/${f}`, 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); refs.set(r.id, r); }
const lines = readFileSync(corpusFile, 'utf8').split('\n').filter(Boolean);
const out = [];
let n = 0, differ = 0;
const t1 = Date.now();
for (const line of lines) {
  const id = JSON.parse(line).id;
  const ref = refs.get(id);
  if (!ref) continue;
  const rec = JSON.parse(runLine(line, Boolean(ref.replan)));
  out.push(JSON.stringify(rec));
  n++;
  if (JSON.stringify(rec) !== JSON.stringify(ref)) { differ++; if (differ <= 5) console.log('UNTERSCHIED', id, JSON.stringify(rec).slice(0, 300), '| nativ', JSON.stringify(ref).slice(0, 300)); }
  if (n % 1000 === 0) console.log(n, 'in', ((Date.now() - t1) / 1000).toFixed(0), 's');
}
writeFileSync(`${outDir}/refs-pyodide.jsonl`, out.join('\n') + '\n', { mode: 0o600 });
console.log(`pyodide gegen nativ: ${n} Eingaben, ${differ} unterschiedliche Records, ${((Date.now() - t1) / 1000).toFixed(1)} s`);
process.exit(differ ? 1 : 0);
