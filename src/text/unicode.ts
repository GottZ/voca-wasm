// Python's character semantics (CPython 3.14, Unicode 16.0, as in Pyodide 314) from the tables that
// tools/build_text_tables.py writes, so the text stage does not depend on the Unicode version of the browser.
// Adapted from kartoffel-wasm's src/frontend/unicode.ts (same author, Apache-2.0 there); tables and methods extended for
// tiny-voca-de's text stage.

export interface UnicodeTables {
  python: string;
  version: string;
  space: number[];
  alpha: number[];
  word: number[];
  digit: number[];
  upper: number[];
  printable: number[];
  format: number[];
  combining: number[];
  unassigned: number[];
  decimalStarts: number[];
  ignoreCaseDomain: number;
  ignoreCase: Record<string, number[]>;
}

/** Sorted, disjoint, inclusive code point ranges given as [lo0, hi0, lo1, hi1, ...]. */
export class RangeSet {
  readonly bounds: Uint32Array;

  constructor(flat: readonly number[]) {
    if (flat.length % 2) throw new Error('range list of odd length');
    for (let i = 0; i < flat.length; i += 2) {
      if (flat[i] > flat[i + 1] || (i && flat[i] <= flat[i - 1])) throw new Error('range list not sorted');
    }
    this.bounds = Uint32Array.from(flat);
  }

  /** From the table form: differences to the previous bound. */
  static fromDelta(deltas: readonly number[]): RangeSet {
    const flat: number[] = [];
    let last = 0;
    for (const d of deltas) flat.push((last += d));
    return new RangeSet(flat);
  }

  static of(codePoints: Iterable<number>): RangeSet {
    const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
    const flat: number[] = [];
    for (const cp of sorted) {
      if (flat.length && flat[flat.length - 1] === cp - 1) flat[flat.length - 1] = cp;
      else flat.push(cp, cp);
    }
    return new RangeSet(flat);
  }

  has(cp: number): boolean {
    const b = this.bounds;
    let lo = 0;
    let hi = (b.length >> 1) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cp < b[2 * mid]) hi = mid - 1;
      else if (cp > b[2 * mid + 1]) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /** Union with another set (merging the ranges, no enumeration). */
  union(other: RangeSet): RangeSet {
    const all: [number, number][] = [];
    for (const set of [this, other]) for (let i = 0; i < set.bounds.length; i += 2) all.push([set.bounds[i], set.bounds[i + 1]]);
    all.sort((a, b) => a[0] - b[0]);
    const flat: number[] = [];
    for (const [lo, hi] of all) {
      const n = flat.length;
      if (n && lo <= flat[n - 1] + 1) flat[n - 1] = Math.max(flat[n - 1], hi);
      else flat.push(lo, hi);
    }
    return new RangeSet(flat);
  }

  /** Body of a JavaScript character class (for the u flag), without brackets. */
  classBody(): string {
    let out = '';
    const b = this.bounds;
    for (let i = 0; i < b.length; i += 2) {
      out += escapeCodePoint(b[i]);
      if (b[i + 1] > b[i]) out += (b[i + 1] === b[i] + 1 ? '' : '-') + escapeCodePoint(b[i + 1]);
    }
    return out;
  }
}

export function escapeCodePoint(cp: number): string {
  if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
    return String.fromCharCode(cp);
  }
  return `\\u{${cp.toString(16)}}`;
}

/** An exception the Python original raises (ValueError, KeyError, IndexError, ...), with Python's type name. */
export class PythonError extends Error {
  constructor(readonly pyType: string, readonly pyMessage: string) {
    super(`${pyType}: ${pyMessage}`);
    this.name = 'PythonError';
  }
}

const INT_MAX_STR_DIGITS = 4300; // sys.get_int_max_str_digits() default

/** Code points of a string (Python iterates and indexes a str by code point). */
export const cps = (s: string): string[] => Array.from(s);
/** len(s) */
export function cpLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}
/** s[start:end] with Python's slice rules (code points, negative indices). */
export function pySlice(s: string, start?: number, end?: number): string {
  const a = cps(s);
  const n = a.length;
  const norm = (x: number | undefined, d: number) => (x === undefined ? d : x < 0 ? Math.max(0, n + x) : Math.min(n, x));
  return a.slice(norm(start, 0), norm(end, n)).join('');
}

export class PyUnicode {
  readonly space: RangeSet;
  readonly alpha: RangeSet;
  readonly word: RangeSet;
  readonly digit: RangeSet;
  readonly upper: RangeSet;
  readonly printable: RangeSet;
  readonly format: RangeSet;
  readonly combining: RangeSet;
  readonly unassigned: RangeSet;
  readonly decimal: RangeSet;
  readonly decimalStarts: Uint32Array;
  readonly ignoreCaseDomain: number;
  readonly version: string;
  private readonly ignoreCase: Map<number, number[]>;
  private readonly unassignedRe: RegExp;

  constructor(t: UnicodeTables) {
    this.version = t.version;
    this.space = RangeSet.fromDelta(t.space);
    this.alpha = RangeSet.fromDelta(t.alpha);
    this.word = RangeSet.fromDelta(t.word);
    this.digit = RangeSet.fromDelta(t.digit);
    this.upper = RangeSet.fromDelta(t.upper);
    this.printable = RangeSet.fromDelta(t.printable);
    this.format = RangeSet.fromDelta(t.format);
    this.combining = RangeSet.fromDelta(t.combining);
    this.unassigned = RangeSet.fromDelta(t.unassigned);
    this.decimalStarts = Uint32Array.from(t.decimalStarts);
    const decimal: number[] = [];
    for (const start of t.decimalStarts) decimal.push(start, start + 9);
    this.decimal = new RangeSet(decimal);
    this.ignoreCaseDomain = t.ignoreCaseDomain;
    this.ignoreCase = new Map(Object.entries(t.ignoreCase).map(([k, v]) => [Number(k), v]));
    this.unassignedRe = new RegExp(`[${this.unassigned.classBody()}]`, 'u');
  }

  isSpace(cp: number): boolean {
    if (cp < 0x80) return cp === 0x20 || (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x1f);
    return this.space.has(cp);
  }
  isAlpha(cp: number): boolean {
    if (cp < 0x80) return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
    return this.alpha.has(cp);
  }
  /** str.isalnum() of one character */
  isAlnum(cp: number): boolean { return cp !== 0x5f && this.word.has(cp); }
  /** str.isdigit() of one character (decimal digits and others such as superscripts) */
  isDigit(cp: number): boolean { return this.digit.has(cp); }
  /** str.isupper() of one character */
  isUpper(cp: number): boolean { return this.upper.has(cp); }

  /** str predicates of a whole string as Python defines them for one-character strings and "" (False). */
  test(s: string, predicate: (cp: number) => boolean): boolean {
    if (!s) return false;
    for (const ch of s) if (!predicate.call(this, ch.codePointAt(0)!)) return false;
    return true;
  }

  /** Value of a decimal digit (category Nd, what re's \d and int() accept), -1 otherwise. */
  digitValue(cp: number): number {
    if (cp < 0x80) return cp >= 0x30 && cp <= 0x39 ? cp - 0x30 : -1;
    const s = this.decimalStarts;
    let lo = 0;
    let hi = s.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cp < s[mid]) hi = mid - 1;
      else if (cp > s[mid] + 9) lo = mid + 1;
      else return cp - s[mid];
    }
    return -1;
  }

  /** Every code point that Python's re.IGNORECASE lets match the literal cp. */
  caseVariants(cp: number): number[] {
    if (cp >= this.ignoreCaseDomain) {
      throw new Error(`no IGNORECASE data for U+${cp.toString(16)} (table covers code points below U+${this.ignoreCaseDomain.toString(16)})`);
    }
    return this.ignoreCase.get(cp) ?? [cp];
  }

  /** str.strip() without arguments, or str.strip(chars). */
  strip(s: string, chars?: string): string { return this.rstrip(this.lstrip(s, chars), chars); }
  lstrip(s: string, chars?: string): string {
    const a = cps(s);
    const drop = this.dropper(chars);
    let i = 0;
    while (i < a.length && drop(a[i])) i++;
    return a.slice(i).join('');
  }
  rstrip(s: string, chars?: string): string {
    const a = cps(s);
    const drop = this.dropper(chars);
    let j = a.length;
    while (j > 0 && drop(a[j - 1])) j--;
    return a.slice(0, j).join('');
  }
  private dropper(chars?: string): (ch: string) => boolean {
    if (chars === undefined) return (ch) => this.isSpace(ch.codePointAt(0)!);
    const set = new Set(cps(chars));
    return (ch) => set.has(ch);
  }

  /** str.split() without arguments: runs of whitespace, no empty strings. */
  split(s: string): string[] {
    const out: string[] = [];
    let cur = '';
    for (const ch of s) {
      if (this.isSpace(ch.codePointAt(0)!)) {
        if (cur) out.push(cur);
        cur = '';
      } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  /** The engine's normalize, run by run between code points Unicode 16.0 leaves unassigned (Python keeps those as
   *  they are; an engine with newer tables could otherwise map them). Assigned characters are stable. */
  normalize(s: string, form: 'NFKC' | 'NFD'): string {
    if (!this.unassignedRe.test(s)) return s.normalize(form);
    let out = '';
    let run = 0;
    for (let i = 0; i < s.length;) {
      const cp = s.codePointAt(i)!;
      const width = cp > 0xffff ? 2 : 1;
      if (this.unassigned.has(cp)) {
        out += s.slice(run, i).normalize(form) + s.slice(i, i + width);
        run = i + width;
      }
      i += width;
    }
    return out + s.slice(run).normalize(form);
  }

  /** str.lower(); code points unassigned in Unicode 16.0 stay as they are. */
  lower(s: string): string { return this.byRuns(s, (x) => x.toLowerCase()); }
  /** str.upper() */
  upper_(s: string): string { return this.byRuns(s, (x) => x.toUpperCase()); }
  private byRuns(s: string, f: (x: string) => string): string {
    // An engine with newer tables may map a character to one Unicode 16.0 does not have (U+A7D3 -> U+A7D2 in
    // Unicode 17): Python leaves such a character as it is.
    const known = (x: string) => {
      const y = f(x);
      if (!this.unassignedRe.test(y)) return y;
      let out = '';
      for (const ch of x) {
        const z = f(ch);
        out += this.unassignedRe.test(z) ? ch : z;
      }
      return out;
    };
    if (!this.unassignedRe.test(s)) return known(s);
    let out = '';
    let run = 0;
    for (let i = 0; i < s.length;) {
      const cp = s.codePointAt(i)!;
      const width = cp > 0xffff ? 2 : 1;
      if (this.unassigned.has(cp)) {
        out += known(s.slice(run, i)) + s.slice(i, i + width);
        run = i + width;
      }
      i += width;
    }
    return out + known(s.slice(run));
  }

  /** int(s) as Python parses a str in base 10: whitespace around, a sign, decimal digits of any script with single
   *  underscores between them; at most 4300 digits. */
  int(s: string): bigint {
    // CPython: "invalid literal ... %.200R" (the repr cut at 200 characters); whitespace is what Py_ISSPACE takes
    // among ASCII and str.isspace() above it (so not \x1c-\x1f).
    const bad = () => new PythonError('ValueError', `invalid literal for int() with base 10: ${pySlice(this.repr(s), 0, 200)}`);
    const space = (ch: string) => { const c = ch.codePointAt(0)!; return c < 0x80 ? c === 0x20 || (c >= 0x09 && c <= 0x0d) : this.isSpace(c); };
    let a = cps(s);
    let lo = 0, hi = a.length;
    while (lo < hi && space(a[lo])) lo++;
    while (hi > lo && space(a[hi - 1])) hi--;
    a = a.slice(lo, hi);
    let i = 0;
    let negative = false;
    if (a[0] === '+' || a[0] === '-') {
      negative = a[0] === '-';
      i = 1;
    }
    let digits = 0;
    let value = 0n;
    let chunk = 0;
    let chunkDigits = 0;
    for (; i < a.length; i++) {
      if (a[i] === '_') {
        if (!digits || i + 1 >= a.length || a[i + 1] === '_') throw bad();
        continue;
      }
      const d = this.digitValue(a[i].codePointAt(0)!);
      if (d < 0) throw bad();
      digits++;
      chunk = chunk * 10 + d;
      if (++chunkDigits === 15) {
        value = value * 1_000_000_000_000_000n + BigInt(chunk);
        chunk = 0;
        chunkDigits = 0;
      }
    }
    if (digits === 0) throw bad();
    if (digits > INT_MAX_STR_DIGITS) {
      throw new PythonError('ValueError', `Exceeds the limit (${INT_MAX_STR_DIGITS} digits) for integer string conversion: value has ${digits} digits; use sys.set_int_max_str_digits() to increase the limit`);
    }
    const n = value * 10n ** BigInt(chunkDigits) + BigInt(chunk);
    return negative ? -n : n;
  }

  /** list[i] with Python's negative indices and IndexError. */
  index<T>(list: readonly T[], i: bigint): T {
    const n = BigInt(list.length);
    const j = i < 0n ? i + n : i;
    if (j < 0n || j >= n) throw new PythonError('IndexError', 'list index out of range');
    return list[Number(j)];
  }

  /** repr() of a str, as CPython writes it (str.isprintable() decides what is escaped). */
  repr(s: string): string {
    const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
    let out = quote;
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if (ch === '\\' || ch === quote) out += '\\' + ch;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (cp === 0x20 || this.printable.has(cp)) out += ch;
      else if (cp < 0x100) out += '\\x' + cp.toString(16).padStart(2, '0');
      else if (cp < 0x10000) out += '\\u' + cp.toString(16).padStart(4, '0');
      else out += '\\U' + cp.toString(16).padStart(8, '0');
    }
    return out + quote;
  }
}
