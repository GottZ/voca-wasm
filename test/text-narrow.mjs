// The patterns of the text stage compiled for one text (classes narrowed to the code points of that text, see
// src/text/pyre.ts) against the same patterns with Python's full sets: every match (position and groups) of every
// pattern the port uses, on random texts from many scripts and on the texts of a corpus.
//   node test/text-narrow.mjs CORPUS.jsonl [RANDOM_COUNT]
import { readFileSync } from 'node:fs';
import { loadText, META, TABLES } from './lib/text.mjs';
const [corpusFile, randomCount = '400'] = process.argv.slice(2);
const { TextFront } = await loadText();
const front = new TextFront(TABLES, { ipa: async () => 'b_ˈɑː_n', many: async (p) => p.map(() => 'h_ˈa_l_oː') });
const items = readFileSync(corpusFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
for (const item of items.slice(0, 3000)) { try { await front.plan(item.text, item.style ?? null, META); } catch { /* errors are fine here */ } }
const re = front.c.re;
const patterns = re.compiled.map(({ source, ignoreCase }) => re.compile(source, ignoreCase));
// random texts: German, digits, punctuation, IPA, the case variants Python's IGNORECASE adds, other scripts, astral
let seed = 20261219;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pools = [
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZäöüÄÖÜß', '0123456789', ' .,;:!?-–—…"\'()[]<>/€$£%°&+§#@=_\n\t',
  'İıſKẞÅΣσςµ', 'ˈˌːɛʃɾɪəɡŋʊɜɔ', '٣३𝟑١٠０', '\u00a0\u202f\u2009\u3000\u1680\u0085\u001c\ufeff\u200b\u00ad\u200d',
  'ΑβγДжЯאבגعربي中文字かな한국', '😀🥔👍🏽🇩🇪\u{1F9D1}\u200d\u{1F4BB}', '\ue000\ue001\ue002\ue003\ue004', '\u0301\u0308\u0327',
  '\u{16D40}\u{11380}\u{10D40}\u{1CC00}\u{A7D3}\u{A7D5}',
];
const randomText = () => {
  let s = '';
  for (let i = 0, n = 1 + rnd(40); i < n; i++) { const pool = Array.from(pools[rnd(pools.length)]); s += pool[rnd(pool.length)]; }
  return s;
};
const subjects = [...Array.from({ length: Number(randomCount) }, randomText), ...items.slice(0, 600).map((x) => x.text.slice(0, 400))];
const all = (rx, s) => { const out = []; rx.lastIndex = 0; let m; while ((m = rx.exec(s))) { out.push([m.index, ...m]); if (m[0] === '') rx.lastIndex++; } return JSON.stringify(out); };
let runs = 0, bad = 0;
const fulls = patterns.map((p) => re.full(p));
for (const s of subjects) {
  patterns.forEach((p, i) => {
    runs++;
    const narrowed = JSON.stringify([...re.finditer(p, s)].map((m) => { const g = []; for (let k = 0; ; k++) { try { g.push(m.g(k)); } catch { break; } } return [m.start(), ...g.map((x) => x ?? undefined)]; }));
    if (narrowed !== all(fulls[i], s)) { if (bad++ < 10) console.log('ABWEICHUNG', JSON.stringify(p.source).slice(0, 80), JSON.stringify(s)); }
  });
}
console.log(`muster ${patterns.length}, texte ${subjects.length}, läufe ${runs}: ${bad} Abweichungen zwischen eingeengten und vollen Klassen`);
process.exit(bad ? 1 : 0);
