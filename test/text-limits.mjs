// The TypeScript text stage at the limits (inputs and Python's results from test/text_limits.py): the same plan or
// exception, the same eSpeak requests in the same order, and int() as Python.
//   node test/text-limits.mjs CASES.jsonl
import { readFileSync } from 'node:fs';
import { loadText, META, TABLES } from './lib/text.mjs';
const { TextFront, PythonError } = await loadText();
let requests = [];
const espeak = {
  ipa: async (piece) => { const text = piece.replace(/\n+$/, '') + '\n'; requests.push({ text }); return text.startsWith('Zz') ? 'ʃ_t_ˈa_t' : 'b_ˈa_l'; },
  many: async (pieces) => { requests.push({ pieces }); return pieces.map(() => 'h_ˈa_l_oː'); },
};
const front = new TextFront(TABLES, espeak);
front.pyStack = { below: 2, limit: 998 };   // CPython: plan called from main() of a script
let n = 0, bad = 0;
for (const line of readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean)) {
  const c = JSON.parse(line);
  n++;
  if (c.id === 'int') {
    let got;
    try { const v = front.c.uni.int(c.text); const s = (v < 0n ? -v : v).toString(); got = s.length <= 30 ? v.toString() : `${v.toString().length} digits`; } catch (e) { got = { error: [e.pyType, e.pyMessage] }; }
    if (JSON.stringify(got) !== JSON.stringify(c.int)) { bad++; console.log('ABWEICHUNG int', JSON.stringify(c.text).slice(0, 60), JSON.stringify(got).slice(0, 120), JSON.stringify(c.int).slice(0, 120)); }
    continue;
  }
  requests = [];
  let out;
  const t = Date.now();
  try { out = await front.plan(c.text, null, META); } catch (e) { out = e instanceof PythonError ? { error: [e.pyType, e.pyMessage] } : { error: ['JS', String(e?.message ?? e)] }; }
  const sameOut = JSON.stringify(out) === JSON.stringify(c.out), sameRequests = JSON.stringify(requests) === JSON.stringify(c.requests);
  if (!sameOut || !sameRequests) bad++;
  console.log(`${sameOut && sameRequests ? 'ok  ' : 'ABWEICHUNG'} ${c.id}: ${Array.isArray(out) ? out.length + ' Stücke' : out.error[0]}` +
    `${sameOut ? '' : ' (Python: ' + (Array.isArray(c.out) ? c.out.length + ' Stücke' : c.out.error.join(': ').slice(0, 90)) + ')'}` +
    `, eSpeak ${requests.length}${sameRequests ? '' : ' (Python ' + c.requests.length + ')'}, ${Date.now() - t} ms`);
}
console.log(`grenzfälle ${n}: ${bad} Abweichungen`);
process.exit(bad ? 1 : 0);
