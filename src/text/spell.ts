// spell_de.py of tiny-voca-de v0.2.0 in TypeScript: German text with every number, abbreviation and code in words.
// Numbers are exact integers (BigInt), as Python's int.
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { type Context } from './context';
import { pyEscape } from './pyre';
import { cpLength, cps, pySlice } from './unicode';

const W = '[\\wÄÖÜäöüß]';
const NOT_IN_WORD_BEFORE = `(?<!${W})`;
const NOT_IN_WORD_AFTER = `(?!${W})`;

const byLengthDesc = (xs: string[]) => [...xs].sort((a, b) => cpLength(b) - cpLength(a));

export class Spell {
  private readonly ones: string[];
  private readonly tens: string[];
  private readonly large: [bigint, string, string][];
  private readonly months: string[];
  private readonly monthShort: Map<string, number>;
  private readonly units: Map<string, string>;
  private readonly unitWords: Set<string>;
  private readonly singular: Map<string, string>;
  private readonly gender: Map<string, string>;
  private readonly strong: Map<string, string>;
  private readonly ordinalEn: Set<string>;
  private readonly ordinalE: Set<string>;
  private readonly starters: Set<string>;
  private readonly prepositions: Set<string>;
  constructor(private readonly c: Context) {
    const t = c.t.spell;
    this.ones = t.ones;
    this.tens = t.tens;
    this.large = t.large.map(([size, one, many]) => [BigInt(size), one, many]);
    this.months = t.months;
    this.monthShort = new Map(t.monthShort);
    this.units = new Map(t.units);
    this.unitWords = new Set(t.units.map(([, v]) => v));
    this.singular = new Map(t.singular);
    this.gender = new Map(t.gender);
    this.strong = new Map(t.strong);
    this.ordinalEn = new Set(t.ordinalEn);
    this.ordinalE = new Set(t.ordinalE);
    this.starters = new Set(t.starters);
    this.prepositions = new Set(t.prepositions);
  }

  /** 0 <= n -> German words, written as one word below a million ("dreihundertvierzig"). */
  cardinal(n: bigint): string {
    if (n < 0n) return 'minus ' + this.cardinal(-n);
    for (const [size, one, many] of this.large) {
      if (n >= size) {
        const count = n / size, rest = n % size;
        const head = count === 1n ? `eine ${one}` : `${this.cardinal(count)} ${many}`;
        return head + (rest ? ' ' + this.cardinal(rest) : '');
      }
    }
    if (n < 20n) return this.ones[Number(n)];
    if (n < 100n) {
      const tens = Number(n / 10n), ones = Number(n % 10n);
      return (ones ? (ones === 1 ? 'ein' : this.ones[ones]) + 'und' : '') + this.tens[tens];
    }
    if (n < 1000n) {
      const hundreds = Number(n / 100n), rest = n % 100n;
      return (hundreds === 1 ? 'ein' : this.ones[hundreds]) + 'hundert' + (rest ? this.cardinal(rest) : '');
    }
    const thousands = n / 1000n, rest = n % 1000n;
    return (thousands === 1n ? 'ein' : this.cardinal(thousands)) + 'tausend' + (rest ? this.cardinal(rest) : '');
  }

  /** Ordinal stem plus ending: ordinal(3, "en") -> "dritten". */
  ordinal(n: bigint, ending = 'e'): string {
    if (n === 0n) return 'nullt' + ending;
    let words = this.cardinal(n);
    const r = n % 100n;
    if (r && r < 20n) {
      for (const [tail, stem] of [['eins', 'ers'], ['drei', 'drit'], ['sieben', 'sieb'], ['acht', 'ach']]) {
        if (words.endsWith(tail) && !words.endsWith('dreizehn')) return words.slice(0, words.length - tail.length) + stem + 't' + ending;
      }
      return words + 't' + ending;
    }
    if (words.startsWith('eine ') && (words.endsWith('Million') || words.endsWith('Milliarde'))) words = this.c.uni.lower(words.slice(5));
    return words.replaceAll(' ', '') + 'st' + ending;
  }

  /** 1100-1999 in hundreds ("neunzehnhundertneunzig"), other years as cardinals. */
  year(n: bigint): string {
    if (n >= 1100n && n <= 1999n) {
      const hundreds = n / 100n, rest = n % 100n;
      return this.cardinal(hundreds) + 'hundert' + (rest ? this.cardinal(rest) : '');
    }
    return this.cardinal(n);
  }

  digits(text: string): string {
    return cps(text).map((d) => this.ones[Number(this.c.uni.int(d))]).join(' ');
  }

  private ending(before: string, noun: string): string {
    const words = this.c.uni.split(before);
    const last = words.length ? this.c.uni.lower(words[words.length - 1]) : '';
    if (this.ordinalEn.has(last)) return 'en';
    if (last === 'der') return words.length > 1 && this.prepositions.has(this.c.uni.lower(words[words.length - 2])) ? 'en' : 'e';
    if (this.ordinalE.has(last)) return 'e';
    if (['ein', 'kein', 'mein', 'dein', 'sein', 'ihr', 'unser', 'euer'].includes(last)) {
      return this.gender.get(noun) !== 'f' ? this.strong.get(this.gender.get(noun) ?? 'm')! : 'e';
    }
    const g = this.gender.get(noun);
    return (g !== undefined ? this.strong.get(g) : undefined) ?? 'e';
  }

  private dateEnding(before: string): string {
    const words = this.c.uni.split(before);
    const last = words.length ? this.c.uni.rstrip(this.c.uni.lower(words[words.length - 1]), ',') : '';
    if (this.prepositions.has(last)) return 'en';
    return this.ending(before, 'Tag');
  }

  /** One number as words, looking at the word after it for "ein"/"eine" and years. */
  private number(text: string, following = ''): string {
    const { uni } = this.c;
    if (cpLength(text) > 1 && text.startsWith('0')) return this.digits(text);
    const n = uni.int(text);
    const noun = uni.strip(following) ? uni.rstrip(uni.strip(following).split(' ')[0], '.,;:!?') : '';
    const first = cps(noun).slice(0, 1).join('');
    const upperFirst = first !== '' && uni.isUpper(first.codePointAt(0)!);
    if (n === 1n && upperFirst) return this.gender.get(this.singular.get(noun) ?? noun) === 'f' ? 'eine' : 'ein';
    if (n >= 1100n && n <= 1999n && !(upperFirst && this.gender.has(noun)) && !this.unitWords.has(noun)) return this.year(n);
    return this.cardinal(n);
  }

  spell(text: string): string {
    const { re, uni } = this.c;
    const p = (s: string) => this.c.p(s);
    text = text.replaceAll('\u00a0', ' ').replaceAll('\u202f', ' ');
    text = re.sub(p(String.raw`(?<=[a-zäöüß])str\.`), 'straße', text);
    for (const [short, long] of this.c.t.spell.abbreviations) {
      text = re.sub(p(NOT_IN_WORD_BEFORE + String.raw`(?<!\d)(?<!\d )` + pyEscape(short) + NOT_IN_WORD_AFTER),
        (m) => long + (m.end() === m.string.length && m.g(0)!.endsWith('.') ? '.' : ''), text);
    }
    const codes = [...this.c.t.spell.codes].sort((a, b) => cpLength(b[0]) - cpLength(a[0]));
    for (const [code, said] of codes) text = re.sub(p(NOT_IN_WORD_BEFORE + pyEscape(code) + NOT_IN_WORD_AFTER), said, text);

    // Dates and times.
    const months = byLengthDesc(this.c.t.spell.monthShort.map(([k]) => pyEscape(k))).join('|');
    text = re.sub(p(String.raw`((?:^|\s)\S+\s)?(\d{1,2})\.\s?(` + months + String.raw`)\b`), (m) => {
      const before = m.g(1) || '';
      return before + this.ordinal(uni.int(m.g(2)!), this.dateEnding(before)) + ' ' + this.months[this.monthShort.get(m.g(3)!)! - 1];
    }, text);
    text = re.sub(p(String.raw`((?:^|\s)\S+\s)?\b(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?`), (m) => {
      const day = uni.int(m.g(2)!), month = uni.int(m.g(3)!);
      if (!(day >= 1n && day <= 31n && month >= 1n && month <= 12n)) return m.g(0)!;
      const before = m.g(1) || '';
      const said = before + this.ordinal(day, this.dateEnding(before)) + ' ' + this.months[Number(month) - 1];
      return said + (m.g(4) ? ' ' + this.year(uni.int(m.g(4)!)) : '');
    }, text);
    text = re.sub(p(String.raw`\b(\d{1,2}):(\d{2})(?:\s?Uhr\b)?`), (m) => {
      const hours = uni.int(m.g(1)!), minutes = uni.int(m.g(2)!);
      if (hours > 24n || minutes > 59n) return m.g(0)!;
      return `${this.cardinal(hours)} Uhr` + (minutes ? ` ${this.cardinal(minutes)}` : '');
    }, text);
    text = re.sub(p(String.raw`\b(\d{1,3}(?:\.\d{3})+)(?![\d,])`), (m) => m.g(1)!.replaceAll('.', ''), text);

    // Money with cents, decimals.
    text = re.sub(p(String.raw`\b(\d+),(\d{2}|-)\s?(€|\$|£)`), (m) => {
      const whole = m.g(1)!, cents = m.g(2)!, unit = this.units.get(m.g(3)!)!;
      const said = this.number(whole, unit) + ' ' + unit;
      return said + (uni.strip(cents, '0-') ? ' ' + this.cardinal(uni.int(cents)) : '');
    }, text);
    const units = byLengthDesc(this.c.t.spell.units.map(([k]) => pyEscape(k))).join('|');
    text = re.sub(p(String.raw`((?:\d+,)?\d+)\s?(` + units + String.raw`)(?![\wÄÖÜäöüß])`), (m) => {
      const word = this.units.get(m.g(2)!)!;
      return m.g(1)! + ' ' + (m.g(1) === '1' ? this.singular.get(word) ?? word : word);
    }, text);
    text = re.sub(p(String.raw`\b(\d+),(\d+)\b`), (m) => this.cardinal(uni.int(m.g(1)!)) + ' Komma ' + this.digits(m.g(2)!), text);

    // Decades, line names, letter-number codes.
    text = re.sub(p(String.raw`\b(\d+)er(-?Jahre\w*)?\b`), (m) => {
      const n = uni.int(m.g(1)!);
      return (n >= 100n ? this.year(n) : this.cardinal(n)) + 'er' + (m.g(2) ? m.g(2)!.replaceAll('-', ' ') : '');
    }, text);
    text = re.sub(p(String.raw`\b([A-ZÄÖÜ]{1,2})(\d{1,3})\b`), (m) => m.g(1)! + ' ' + this.number(m.g(2)!), text);
    text = re.sub(p(String.raw`\b(\d{1,3})([A-Z])\b`), (m) => this.number(m.g(1)!) + ' ' + m.g(2)!, text);

    // Ordinals: before a capitalised word or a hyphen, numbers below 1000.
    text = re.sub(p(String.raw`((?:^|[\s(])(?:[^\s\d]+\s){0,2})?\b(\d{1,3})\.(\s?-\s?|\s+)([A-ZÄÖÜ][\wäöüß]*)`), (m) => {
      const before = m.g(1) || '', n = uni.int(m.g(2)!), joint = m.g(3)!, noun = m.g(4)!;
      if (this.starters.has(noun) && !joint.includes('-')) return m.g(0)!;
      if (uni.strip(joint, ' ').startsWith('-')) {
        const word = this.ordinal(n, 'e');
        return before + uni.upper_(pySlice(word, 0, 1)) + pySlice(word, 1) + '-' + noun;
      }
      return before + this.ordinal(n, this.ending(before, noun)) + ' ' + noun;
    }, text);

    // Ranges, negative numbers, units, symbols.
    text = re.sub(p(String.raw`\b([1-9]\d*)\s?[-–]\s?(\d+)\b`), (m) => m.g(1)! + ' bis ' + m.g(2)!, text);
    text = re.sub(p(String.raw`(^|[\s(])[-−](\d)`), (m) => m.g(1)! + 'minus ' + m.g(2)!, text);
    for (const [symbol, word] of this.c.t.spell.symbols) text = text.replaceAll(symbol, word);

    const all = text;
    text = re.sub(p(String.raw`\d+`), (m) => this.number(m.g(0)!, pySlice(all.slice(m.end()), 0, 40)), text);
    return uni.strip(re.sub(p(String.raw`\s+`), ' ', text));
  }
}
