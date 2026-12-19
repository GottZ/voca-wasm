// The text stage's reading of eSpeak's output (parse_espeak, one_main_stress, canonical, tokenize) against Python for
// the synthetic outputs of test/espeak_synth.py.
//   node test/text-synth.mjs CASES.jsonl
import { readFileSync } from 'node:fs';
import { loadText, TABLES } from './lib/text.mjs';
const { TextFront } = await loadText();
const ph = new TextFront(TABLES, { ipa: async () => '', many: async () => [] }).phonemizer;
let n = 0, bad = 0;
for (const line of readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean)) {
  const c = JSON.parse(line);
  n++;
  const words = ph.oneMainStress(ph.parseEspeak(c.ipa));
  let out;
  try { const p = ph.tokenize([[false, words]]); out = { symbols: p.symbols, ids: p.ids, stress: p.stress, unknown: p.unknown }; } catch (e) { out = e.pyType === 'NothingToPronounce' ? { nothing: true } : { error: String(e) }; }
  if (JSON.stringify([words, out]) !== JSON.stringify([c.words, c.out])) { if (bad++ < 10) console.log('ABWEICHUNG', JSON.stringify(c.ipa), JSON.stringify(out).slice(0, 200), JSON.stringify(c.out).slice(0, 200)); }
}
console.log(`eSpeak-Ausgaben ${n}: ${bad} Abweichungen (parse_espeak, one_main_stress, canonical, tokenize)`);
process.exit(bad ? 1 : 0);
