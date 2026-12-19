// The TypeScript text stage against upstream's shared cases (tests/fixtures/spell-de.json and respell-de.json, "every
// port must give exactly these outputs") and the model's front end fingerprint.
import { readFileSync } from 'node:fs';
import { loadText, META, ROOT, TABLES } from './lib/text.mjs';

const { TextFront } = await loadText();
const noEspeak = { ipa: async () => { throw new Error('no eSpeak here'); }, many: async () => { throw new Error('no eSpeak here'); } };
const front = new TextFront(TABLES, noEspeak);
let bad = 0, n = 0;
const check = (name, got, want) => { n++; if (got !== want) { bad++; console.log('ABWEICHUNG', name, JSON.stringify(got), '!=', JSON.stringify(want)); } };

const fp = await front.fingerprint();
check('fingerprint', fp, META.frontend_fingerprint);
check('fingerprint (tables)', fp, TABLES.text.fingerprint3);
const spell = JSON.parse(readFileSync(ROOT + '.work/upstream/tests/fixtures/spell-de.json', 'utf8'));
for (const [input, want] of spell.cases) check('spell ' + input, front.phonemizer.spell.spell(input), want);
const respell = JSON.parse(readFileSync(ROOT + '.work/upstream/tests/fixtures/respell-de.json', 'utf8'));
const ipa = async (w) => respell.ipa[w] ?? '';
for (const [input, want] of respell.cases) check('respell ' + input, await front.phonemizer.respell.respell(input, ipa), want);
console.log(`fixtures: ${n} Fälle (Fingerabdruck, ${spell.cases.length} spell, ${respell.cases.length} respell), ${bad} Abweichungen`);
process.exit(bad ? 1 : 0);
