// Does the corpus see a wrong port? Each mutant changes one thing in a copy of src/text (a Python semantic the port
// emulates, or a rule); test/text-parity.mjs then runs the mutant against the reference records. A mutant that
// shows no deviation names a blind spot of the corpus.
//   node test/text-mutants.mjs CORPUS.jsonl REF_DIR OUT_DIR [PARALLEL]     (REF_DIR from test/text_ref.py)
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { ROOT } from './lib/text.mjs';
const [corpus, refDir, outDir, parallel = '1'] = process.argv.slice(2);
const MUTANTS = [
  ['ascii-b: \\b of JavaScript (ASCII) instead of Python\'s', 'pyre.ts', "if (c === 'b') return `(?:(?<=${w})(?!${w})|(?<!${w})(?=${w}))`;", "if (c === 'b') return '\\\\b';"],
  ['ascii-d: \\d of JavaScript (ASCII) instead of category Nd', 'pyre.ts', "case 'd': return this.narrow(this.uni.decimal);", "case 'd': return this.narrow(new RangeSet([0x30, 0x39]));"],
  ['js-s: \\s of JavaScript instead of str.isspace', 'pyre.ts', "case 's': return this.narrow(this.uni.space);", "case 's': return this.narrow(RangeSet.of([9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]));"],
  ['no-ignorecase-variants: re.IGNORECASE without i/ı/İ, s/ſ, k/K', 'pyre.ts', 'const variants = this.uni.caseVariants(cp);', 'const variants = this.uni.caseVariants(cp).filter((x) => x < 0x80);'],
  ['ascii-strip: str.strip() as String.trim()', 'unicode.ts', '    if (chars === undefined) return (ch) => this.isSpace(ch.codePointAt(0)!);', "    if (chars === undefined) return (ch) => ch.trim() === '';"],
  ['plain-nfkc: String.normalize without the Unicode 16.0 guard', 'unicode.ts', "    if (!this.unassignedRe.test(s)) return s.normalize(form);", '    return s.normalize(form);'],
  ['utf16-slice: s[:n] in UTF-16 units', 'unicode.ts', '  const a = cps(s);\n  const n = a.length;', '  const a = s.split(\'\');\n  const n = a.length;'],
  ['int-ascii: int() of ASCII digits only', 'unicode.ts', "      const d = this.digitValue(a[i].codePointAt(0)!);", "      const d = /[0-9]/.test(a[i]) ? a[i].charCodeAt(0) - 48 : -1;"],
  ['isupper-ascii: str.isupper() of A-Z only', 'unicode.ts', '  isUpper(cp: number): boolean { return this.upper.has(cp); }', '  isUpper(cp: number): boolean { return cp >= 0x41 && cp <= 0x5a; }'],
  ['rule: ordinal after "im" with -e', 'spell.ts', "    if (this.ordinalEn.has(last)) return 'en';", "    if (this.ordinalEn.has(last)) return 'e';"],
  ['rule: no full stop kept after an abbreviation at the end', 'spell.ts', "(m) => long + (m.end() === m.string.length && m.g(0)!.endsWith('.') ? '.' : ''), text);", '(m) => long, text);'],
  ['rule: phrase-only words respelled alone', 'respell.ts', "if (this.phraseOnly.has(stem) && (ge || ending || !englishContext)) return part;", "if (this.phraseOnly.has(stem) && (ge || ending)) return part;"],
  ['rule: devoicing off', 'respell.ts', "      if (this.devoiced.has(core) && (after === null || this.voiceless.has(after))) {", '      if (false) {'],
  ['rule: one main stress off', 'phonemize.ts', '        if (level === 1 && seen) level = 2;', ''],
  ['rule: answers not split off', 'textsplit.ts', "    return Array.isArray(split) && this.c.uni.strip(split[1]) ? [split[0], split[1]] : [part];", '    return [part];'],
  ['rule: disabled sound tags kept', 'expressive.ts', "      if (enabled !== null && !enabled.has(token)) return ' ';", ''],
];
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const run = (args, env) => new Promise((resolve) => {
  const p = spawn('node', args, { env });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', () => resolve({ stdout: out, stderr: err }));
});
async function one(index, [name, file, from, to]) {
  const dir = `${outDir}/m${index}/src`;
  rmSync(`${outDir}/m${index}`, { recursive: true, force: true });
  cpSync(ROOT + 'src/text', dir, { recursive: true });
  const text = readFileSync(`${dir}/${file}`, 'utf8');
  if (!text.includes(from)) return [name, 'NICHT ANWENDBAR'];
  writeFileSync(`${dir}/${file}`, text.replace(from, to));
  const r = await run([ROOT + 'test/text-parity.mjs', corpus, refDir, '--py-stack', '3,998'], { ...process.env, VOCA_TEXT_SRC: dir });
  rmSync(`${outDir}/m${index}`, { recursive: true, force: true });
  const summary = (r.stdout.trim().split('\n').pop() || r.stderr.trim().split('\n').pop() || '').slice(0, 300);
  const m = /abweichend (\d+)/.exec(summary);
  return [name, m ? Number(m[1]) : 'Fehler: ' + summary];
}
const rows = new Array(MUTANTS.length);
let next = 0;
await Promise.all(Array.from({ length: Number(parallel) }, async () => {
  while (next < MUTANTS.length) {
    const i = next++;
    rows[i] = await one(i, MUTANTS[i]);
    console.log(rows[i][0], '->', typeof rows[i][1] === 'number' ? `${rows[i][1]} abweichende Eingaben` : rows[i][1]);
  }
}));
writeFileSync(`${outDir}/mutants.json`, JSON.stringify(rows, null, 1));
const blind = rows.filter(([, n]) => n === 0);
console.log(`mutanten ${rows.length}, gesehen ${rows.filter(([, n]) => typeof n === 'number' && n > 0).length}, blind ${blind.length}${blind.length ? ': ' + blind.map(([n]) => n).join('; ') : ''}`);
