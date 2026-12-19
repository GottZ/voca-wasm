// Python `re` for the patterns of tiny-voca-de's text stage: translates the Python syntax into JavaScript RegExp
// source with Python's meaning (CPython 3.14, Unicode 16.0) of \d \s \w \b, ^ $ . and re.IGNORECASE, so the result
// does not depend on the JavaScript engine's Unicode tables:
//   \d  decimal digits (category Nd)          \s  str.isspace()
//   \w  str.isalnum() or "_"                    \b  boundary between \w and not \w
//   ^   start of the text                       $   end of the text or before a final "\n"
//   .   any character but "\n"
//   IGNORECASE: every literal and class member is replaced by the code points that Python's sre matches for it
//   (lower-case folding plus its extra cases such as i/ı/İ, s/ſ, k/K), from the generated tables.
// Supported: literals, escapes (also \uXXXX, \xXX, \UXXXXXXXX), back references \1-\9, classes with ranges and
// \d\s\w\D\S\W, groups (?:..), (?=..), (?!..), (?<=..), (?<!..), a leading (?i), alternation, greedy and lazy
// quantifiers. Anything else throws, so an unsupported pattern cannot be mistranslated silently.
// The classes stand for Python's full sets, but a JavaScript engine compiles a pattern with \w (about 800 ranges) in
// tens of milliseconds. So each pattern is compiled for the text it is applied to: below U+0300 with the full sets,
// above only with the code points that occur in that text (exact for that text, and small; cached by those points).
// Adapted from kartoffel-wasm's src/frontend/pyre.ts (same author, Apache-2.0 there).

import { escapeCodePoint, PyUnicode, RangeSet } from './unicode';

const HEX = /^[0-9a-fA-F]+$/;

/** Code points from here on enter a compiled class only if the text has them. */
export const NARROW_FROM = 0x300;

type Narrow = (set: RangeSet) => RangeSet;

class Translator {
  private pos = 0;
  private readonly cps: number[];
  private readonly wordClass: string;
  groups = 0;

  constructor(private readonly pattern: string, private readonly ignoreCase: boolean, private readonly uni: PyUnicode,
    private readonly narrow: Narrow) {
    this.cps = Array.from(pattern, (c) => c.codePointAt(0)!);
    this.wordClass = `[${narrow(uni.word).classBody()}]`;
  }

  translate(): string {
    const out = this.alternation();
    if (this.pos !== this.cps.length) this.fail('unbalanced parenthesis');
    return out;
  }

  private fail(message: string): never {
    throw new Error(`pyre: ${message} at ${this.pos} in ${JSON.stringify(this.pattern)}`);
  }

  private peek(offset = 0): string {
    const cp = this.cps[this.pos + offset];
    return cp === undefined ? '' : String.fromCodePoint(cp);
  }

  private startsWith(text: string): boolean {
    return Array.from(text).every((c, i) => this.peek(i) === c);
  }

  private alternation(): string {
    let out = this.sequence();
    while (this.peek() === '|') {
      this.pos++;
      out += '|' + this.sequence();
    }
    return out;
  }

  private sequence(): string {
    let out = '';
    while (this.pos < this.cps.length && this.peek() !== '|' && this.peek() !== ')') out += this.atom() + this.quantifier();
    return out;
  }

  private quantifier(): string {
    let q = '';
    const c = this.peek();
    if (c === '?' || c === '*' || c === '+') {
      q = c;
      this.pos++;
    } else if (c === '{') {
      let j = this.pos + 1;
      let body = '';
      while (j < this.cps.length && this.cps[j] !== 0x7d) body += String.fromCodePoint(this.cps[j++]);
      if (!/^\d+(,\d*)?$/.test(body)) this.fail('unsupported brace');
      q = `{${body}}`;
      this.pos = j + 1;
    } else {
      return '';
    }
    if (this.peek() === '?') {
      q += '?';
      this.pos++;
    }
    if ('?*+{'.includes(this.peek()) && this.peek() !== '') this.fail('possessive or repeated quantifier');
    return q;
  }

  private atom(): string {
    const c = this.peek();
    if (c === '(') return this.group();
    if (c === '[') return this.charClass();
    if (c === '\\') return this.escape();
    this.pos++;
    if (c === '.') return '[^\\n]';
    if (c === '^') return '(?<![\\s\\S])';
    if (c === '$') return '(?=\\n?(?![\\s\\S]))';
    if (c === '?' || c === '*' || c === '+' || c === '{' || c === ')') this.fail(`unexpected ${c}`);
    return this.literal(c.codePointAt(0)!);
  }

  private group(): string {
    this.pos++;
    let open: string;
    if (this.startsWith('?:') || this.startsWith('?=') || this.startsWith('?!')) {
      open = '(' + this.peek() + this.peek(1);
      this.pos += 2;
    } else if (this.startsWith('?<=') || this.startsWith('?<!')) {
      open = '(?<' + this.peek(2);
      this.pos += 3;
    } else if (this.peek() === '?') {
      this.fail('unsupported group');
    } else {
      open = '(';
      this.groups++;
    }
    const body = this.alternation();
    if (this.peek() !== ')') this.fail('missing )');
    this.pos++;
    return open + body + ')';
  }

  private categorySet(letter: string): RangeSet | null {
    switch (letter) {
      case 'd': return this.narrow(this.uni.decimal);
      case 's': return this.narrow(this.uni.space);
      case 'w': return this.narrow(this.uni.word);
      default: return null;
    }
  }

  /** \uXXXX, \xXX, \UXXXXXXXX after the backslash and the letter; null for other letters. */
  private numericEscape(letter: string): number | null {
    const width = letter === 'x' ? 2 : letter === 'u' ? 4 : letter === 'U' ? 8 : 0;
    if (!width) return null;
    let digits = '';
    for (let i = 0; i < width; i++) digits += this.peek(i);
    if (digits.length !== width || !HEX.test(digits)) this.fail(`bad \\${letter} escape`);
    this.pos += width;
    const cp = parseInt(digits, 16);
    if (cp > 0x10ffff) this.fail('escape beyond U+10FFFF');
    return cp;
  }

  private escape(): string {
    this.pos++;
    const c = this.peek();
    if (c === '') this.fail('trailing backslash');
    this.pos++;
    const set = this.categorySet(c.toLowerCase());
    if (set && 'dsw'.includes(c)) return `[${set.classBody()}]`;
    if (set && 'DSW'.includes(c)) return `[^${set.classBody()}]`;
    const w = this.wordClass;
    if (c === 'b') return `(?:(?<=${w})(?!${w})|(?<!${w})(?=${w}))`;
    if (c === 'B') return `(?:(?<=${w})(?=${w})|(?<!${w})(?!${w}))`;
    if (/[1-9]/.test(c) && !/[0-9]/.test(this.peek())) {
      if (Number(c) > this.groups) this.fail('back reference to a later group');
      if (this.ignoreCase) this.fail('back reference under IGNORECASE');
      return `\\${c}`;
    }
    const numeric = this.numericEscape(c);
    if (numeric !== null) return this.literal(numeric);
    if (/[A-Za-z0-9]/.test(c)) this.fail(`unsupported escape \\${c}`);
    return this.literal(c.codePointAt(0)!);
  }

  private literal(cp: number): string {
    if (!this.ignoreCase) return escapeCodePoint(cp);
    const variants = this.uni.caseVariants(cp);
    if (variants.length === 1) return escapeCodePoint(cp);
    const set = this.narrow(RangeSet.of(variants));
    return set.bounds.length ? `[${set.classBody()}]` : escapeCodePoint(cp);
  }

  private charClass(): string {
    this.pos++;
    let negate = false;
    if (this.peek() === '^') {
      negate = true;
      this.pos++;
    }
    const members: number[] = [];
    let sets: RangeSet | null = null;
    const negated: RangeSet[] = [];
    let first = true;
    for (;;) {
      const c = this.peek();
      if (c === '') this.fail('unterminated class');
      if (c === ']' && !first) {
        this.pos++;
        break;
      }
      first = false;
      let lo: number;
      if (c === '\\') {
        this.pos++;
        const e = this.peek();
        this.pos++;
        const set = this.categorySet(e.toLowerCase());
        if (set && 'dsw'.includes(e)) {
          // \d \s \w do not change under IGNORECASE (checked by tools/build_text_tables.py)
          sets = sets ? sets.union(set) : set;
          continue;
        }
        if (set && 'DSW'.includes(e)) {
          negated.push(set);
          continue;
        }
        const numeric = this.numericEscape(e);
        if (numeric !== null) lo = numeric;
        else {
          if (/[A-Za-z0-9]/.test(e)) this.fail(`unsupported class escape \\${e}`);
          lo = e.codePointAt(0)!;
        }
      } else {
        this.pos++;
        lo = c.codePointAt(0)!;
      }
      let hi = lo;
      if (this.peek() === '-' && this.peek(1) !== ']' && this.peek(1) !== '') {
        this.pos++;
        let h = this.peek();
        this.pos++;
        if (h === '\\') {
          const e = this.peek();
          this.pos++;
          const numeric = this.numericEscape(e);
          if (numeric !== null) h = String.fromCodePoint(numeric);
          else if (/[A-Za-z0-9]/.test(e)) this.fail('unsupported range end');
          else h = e;
        }
        hi = h.codePointAt(0)!;
        if (hi < lo) this.fail('bad range');
      }
      if (hi - lo > 0x2000) this.fail('range too large');
      for (let cp = lo; cp <= hi; cp++) {
        if (this.ignoreCase) members.push(...this.uni.caseVariants(cp));
        else members.push(cp);
      }
    }
    let set = this.narrow(RangeSet.of(members));
    if (sets) set = set.union(sets);
    if (!negated.length) return set.bounds.length || negate ? `[${negate ? '^' : ''}${set.classBody()}]` : '[^\\s\\S]';
    // [^\W\d_] and the like: a class with a negated category is an alternation of lookahead-checked parts.
    // Python: a character is in the class if it is in a member set or outside one of the negated sets.
    if (negated.length !== 1) this.fail('more than one negated category in a class');
    const inside = `[${set.classBody()}]`;
    const outside = `[^${negated[0].classBody()}]`;
    const any = set.bounds.length ? `(?:${inside}|${outside})` : outside;
    return negate ? `(?:(?!${any})[\\s\\S])` : any;
  }
}

export interface PyMatch {
  /** m[0], m[1], ...: null where Python gives None */
  g(i: number): string | null;
  /** m.start() / m.end() of the whole match, in UTF-16 units of `string` */
  start(): number;
  end(): number;
  readonly string: string;
}

export interface PyPattern {
  readonly source: string;        // the Python pattern
  readonly ignoreCase: boolean;
  readonly body: string;          // without a leading (?i)
}

interface Compiled { g: RegExp; y: RegExp }

function wrap(m: RegExpExecArray, s: string): PyMatch {
  return {
    g: (i: number) => {
      if (i < 0 || i >= m.length) throw new Error(`no group ${i}`);
      return m[i] === undefined ? null : m[i];
    },
    start: () => m.index,
    end: () => m.index + m[0].length,
    string: s,
  };
}

/** The compiled patterns of one front end, with the Python sources they were made from. */
export class PyRe {
  private readonly patterns = new Map<string, PyPattern>();
  private readonly compiledFor = new Map<string, Compiled>();
  /** Every pattern used, in order of first use: lets a test compare them with Python's. */
  readonly compiled: { source: string; ignoreCase: boolean }[] = [];
  constructor(readonly uni: PyUnicode) {}

  compile(pattern: string, ignoreCase = false): PyPattern {
    let body = pattern;
    if (body.startsWith('(?i)')) {
      body = body.slice(4);
      ignoreCase = true;
    }
    const key = (ignoreCase ? 'i' : '-') + body;
    let p = this.patterns.get(key);
    if (!p) {
      p = { source: pattern, ignoreCase, body };
      new Translator(body, ignoreCase, this.uni, (set) => set).translate();   // refuse an unsupported pattern now
      this.patterns.set(key, p);
      this.compiled.push({ source: pattern, ignoreCase });
    }
    return p;
  }

  /** The pattern with Python's full sets (for the tests). */
  full(p: PyPattern): RegExp {
    return new RegExp(new Translator(p.body, p.ignoreCase, this.uni, (set) => set).translate(), 'gu');
  }

  /** The pattern compiled for the text s (exact on s). */
  private regex(p: PyPattern, s: string): Compiled {
    const above = new Set<number>();
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < NARROW_FROM) continue;
      const cp = s.codePointAt(i)!;
      above.add(cp);
      if (cp > 0xffff) i++;
    }
    const points = [...above].sort((a, b) => a - b);
    let key = (p.ignoreCase ? 'i' : '-') + p.body + '\u0000';
    for (const x of points) key += x < 0xd800 || x > 0xdfff ? String.fromCodePoint(x) : `\\${x}`;
    let c = this.compiledFor.get(key);
    if (!c) {
      const narrow: Narrow = (set) => {
        const flat: number[] = [];
        const b = set.bounds;
        for (let i = 0; i < b.length && b[i] < NARROW_FROM; i += 2) flat.push(b[i], Math.min(b[i + 1], NARROW_FROM - 1));
        const extra = points.filter((cp) => set.has(cp));
        return extra.length ? new RangeSet(flat).union(RangeSet.of(extra)) : new RangeSet(flat);
      };
      const js = new Translator(p.body, p.ignoreCase, this.uni, narrow).translate();
      c = { g: new RegExp(js, 'gu'), y: new RegExp(js, 'yu') };
      if (this.compiledFor.size >= 4096) this.compiledFor.clear();
      this.compiledFor.set(key, c);
    }
    return c;
  }

  /** re.finditer */
  *finditer(p: PyPattern, s: string): Generator<PyMatch> {
    const re = this.regex(p, s).g;
    re.lastIndex = 0;
    for (;;) {
      const m = re.exec(s);
      if (!m) return;
      if (m[0] === '') re.lastIndex = advance(s, re.lastIndex);
      const lastIndex = re.lastIndex;
      yield wrap(m, s);
      re.lastIndex = lastIndex;
    }
  }

  /** re.search */
  search(p: PyPattern, s: string): PyMatch | null {
    const re = this.regex(p, s).g;
    re.lastIndex = 0;
    const m = re.exec(s);
    return m ? wrap(m, s) : null;
  }

  /** re.match: anchored at the start */
  match(p: PyPattern, s: string): PyMatch | null {
    const re = this.regex(p, s).y;
    re.lastIndex = 0;
    const m = re.exec(s);
    return m ? wrap(m, s) : null;
  }

  /** re.sub with a function or a template without backslashes (Python reads backslashes in templates). */
  sub(p: PyPattern, repl: string | ((m: PyMatch) => string), s: string): string {
    if (typeof repl === 'string' && repl.includes('\\')) throw new Error('backslash templates are not supported');
    let out = '';
    let last = 0;
    for (const m of [...this.finditer(p, s)]) {
      out += s.slice(last, m.start()) + (typeof repl === 'string' ? repl : repl(m));
      last = m.end();
    }
    return out + s.slice(last);
  }

  /** re.split, with the groups of the pattern in the result (null for a group that did not take part) */
  split(p: PyPattern, s: string): (string | null)[] {
    const out: (string | null)[] = [];
    let last = 0;
    for (const m of [...this.finditer(p, s)]) {
      out.push(s.slice(last, m.start()));
      for (let i = 1; ; i++) {
        let g: string | null;
        try { g = m.g(i); } catch { break; }
        out.push(g);
      }
      last = m.end();
    }
    out.push(s.slice(last));
    return out;
  }

  /** len(p.findall(s)) */
  count(p: PyPattern, s: string): number {
    return [...this.finditer(p, s)].length;
  }
}

function advance(s: string, i: number): number {
  const c = s.charCodeAt(i);
  return c >= 0xd800 && c <= 0xdbff && i + 1 < s.length ? i + 2 : i + 1;
}

/** re.escape (CPython 3.7+: the special characters only). */
const SPECIAL = new Set(Array.from('()[]{}?*+-|^$\\.&~# \t\n\r\v\f'));
export function pyEscape(text: string): string {
  let out = '';
  for (const ch of text) out += SPECIAL.has(ch) ? '\\' + ch : ch;
  return out;
}
