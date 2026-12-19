// Compares the text stage's Python character semantics with Python itself for every code point (expectations from
// test/unicode_expect.py). Pure: runs under Node (test/text-unicode.mjs) and in a browser page (test/e2e-text.cjs).
// `mod` is the bundle of src/text (PyUnicode, PyRe), `flags` the bytes of flags.bin, `strings` strings.json.
// opts.stride: test the patterns on every n-th code point only (and on all below U+3000); opts.caseSample: test the
// IGNORECASE literals on Python's matches and on this many random code points instead of all of them.
export function checkUnicode(mod, tables, flags, strings, log = console.log, opts = {}) {
  const stride = opts.stride ?? 1;
  const timer = { t: Date.now() };
  const phase = (name) => { log(`phase ${name}: ${Date.now() - timer.t} ms`); timer.t = Date.now(); };
  const { PyUnicode, PyRe } = mod;
  const uni = new PyUnicode(tables.unicode);
  const re = new PyRe(uni);
  const full = (p, i = false) => new RegExp(`^(?:${re.full(re.compile(p, i)).source})$`, 'u');
  const space = full(String.raw`\s`), digit = full(String.raw`\d`), word = full(String.raw`\w`);
  const boundary = new RegExp(`^a(?:${re.full(re.compile(String.raw`\b`)).source})[\\s\\S]$`, 'u');
  const letters = new RegExp(`^(?:${re.full(re.compile(String.raw`[^\W\d_]`)).source})$`, 'u');
  const counts = {};
  let errors = 0;
  const fail = (what, detail) => { counts[what] = (counts[what] ?? 0) + 1; if (errors++ < 60) log(`DIFF ${what} ${detail}`); };
  const hex = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  for (let cp = 0; cp < 0x110000; cp++) {
    const f = flags[3 * cp], value = flags[3 * cp + 1], g = flags[3 * cp + 2];
    const ch = String.fromCodePoint(cp);
    const isWord = (f & 4) !== 0, isDecimal = (f & 8) !== 0;
    if (uni.isSpace(cp) !== ((f & 1) !== 0)) fail('isspace', hex(cp));
    if (uni.isAlpha(cp) !== ((f & 2) !== 0)) fail('isalpha', hex(cp));
    if (uni.word.has(cp) !== isWord) fail('word', hex(cp));
    if (uni.isAlnum(cp) !== (isWord && cp !== 0x5f)) fail('isalnum', hex(cp));
    if (uni.digitValue(cp) !== (isDecimal ? value : -1)) fail('decimal', hex(cp));
    if (uni.unassigned.has(cp) !== ((f & 16) !== 0)) fail('unassigned', hex(cp));
    if (uni.isDigit(cp) !== ((f & 32) !== 0)) fail('isdigit', hex(cp));
    if (uni.isUpper(cp) !== ((f & 64) !== 0)) fail('isupper', hex(cp));
    if (uni.printable.has(cp) !== ((f & 128) !== 0)) fail('isprintable', hex(cp));
    if (uni.format.has(cp) !== ((g & 1) !== 0)) fail('category Cf', hex(cp));
    if (uni.combining.has(cp) !== ((g & 2) !== 0)) fail('combining', hex(cp));
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (cp >= 0x3000 && cp % stride) continue;
    if (space.test(ch) !== ((f & 1) !== 0)) fail('\\s', hex(cp));
    if (digit.test(ch) !== isDecimal) fail('\\d', hex(cp));
    if (word.test(ch) !== isWord) fail('\\w', hex(cp));
    if (boundary.test('a' + ch) !== !isWord) fail('\\b', hex(cp));
    if (letters.test(ch) !== (isWord && !isDecimal && cp !== 0x5f)) fail('[^\\W\\d_]', hex(cp));
  }
  phase('tables and patterns');
  const engine = { NFKC: 0, NFD: 0, lower: 0, upper: 0 };
  for (const form of ['NFKC', 'NFD']) {
    const changed = new Map(strings.single[form]);
    for (let cp = 0; cp < 0x110000; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      const want = changed.get(cp) ?? ch;
      if (uni.normalize(ch, form) !== want) fail(form, hex(cp));
      if (ch.normalize(form) !== want) engine[form]++;
    }
  }
  phase('NFKC, NFD');
  const cases = new Map(strings.cases.map(([cp, lo, up]) => [cp, [lo, up]]));
  for (let cp = 0; cp < 0x110000; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    const [lo, up] = cases.get(cp) ?? [ch, ch];
    if (uni.lower(ch) !== lo) fail('lower', hex(cp));
    if (uni.upper_(ch) !== up) fail('upper', hex(cp));
    if (ch.toLowerCase() !== lo) engine.lower++;
    if (ch.toUpperCase() !== up) engine.upper++;
  }
  phase('lower, upper');
  let seqEngine = 0;
  for (const [s, nfkc, nfd, lo, up] of strings.sequences) {
    if (uni.normalize(s, 'NFKC') !== nfkc) fail('NFKC sequence', JSON.stringify(s));
    if (uni.normalize(s, 'NFD') !== nfd) fail('NFD sequence', JSON.stringify(s));
    if (uni.lower(s) !== lo) fail('lower sequence', JSON.stringify(s));
    if (uni.upper_(s) !== up) fail('upper sequence', JSON.stringify(s));
    if (s.normalize('NFKC') !== nfkc || s.normalize('NFD') !== nfd || s.toLowerCase() !== lo || s.toUpperCase() !== up) seqEngine++;
  }
  phase('sequences');
  // re.IGNORECASE: the literals the case-insensitive patterns use, against every code point (or a sample)
  let sampleSeed = 7;
  const sampled = opts.caseSample ? Array.from({ length: opts.caseSample }, () => { sampleSeed = (sampleSeed * 48271) % 2147483647; return sampleSeed % 0x110000; }) : null;
  const used = new Set(Array.from("abcdefghijklmnopqrstuvwxyzäöüßÄÖÜABCDEFGHIJKLMNOPQRSTUVWXYZ'- ", (c) => c.codePointAt(0)));
  let literals = 0;
  for (const [cp, want] of strings.ignoreCase) {
    if (!used.has(cp)) continue;
    literals++;
    const c = String.fromCodePoint(cp);
    const r2 = full(/[A-Za-z0-9\u00c0-\u00ff]/.test(c) ? c : '\\' + c, true);
    const set = new Set(want);
    const xs = sampled ? [...want, ...sampled, ...Array.from({ length: 0x3000 }, (_, i) => i)] : null;
    const each = (fn) => { if (xs) xs.forEach(fn); else for (let x = 0; x < 0x110000; x++) fn(x); };
    each((x) => {
      if (x >= 0xd800 && x <= 0xdfff) return;
      if (r2.test(String.fromCodePoint(x)) !== set.has(x)) fail('IGNORECASE', `${hex(cp)} ${hex(x)}`);
    });
  }
  phase('IGNORECASE');
  const summary = `code points 0x110000${stride > 1 ? ` (patterns on every ${stride}th above U+3000)` : ''}${opts.caseSample ? `, IGNORECASE on Python's matches, U+0000-U+2FFF and ${opts.caseSample} random code points` : ''}; NFKC ${strings.single.NFKC.length} / NFD ${strings.single.NFD.length} single changes, ` +
    `${strings.sequences.length} sequences, ${strings.cases.length} case mappings, ${literals} IGNORECASE literals: ${errors} differences` +
    (errors ? ' ' + JSON.stringify(counts) : '') +
    `; the engine alone would differ on NFKC ${engine.NFKC}, NFD ${engine.NFD}, lower ${engine.lower}, upper ${engine.upper} code points and ${seqEngine} sequences`;
  return { errors, counts, engine, seqEngine, summary };
}
