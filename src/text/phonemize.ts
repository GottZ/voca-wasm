// The German parts of text.py of tiny-voca-de v0.2.0 in TypeScript, front end revision 3: normalize_text, chunks,
// parse_espeak, one_main_stress, canonical, tokenize and phonemize. eSpeak NG is asked through `Espeak`.
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { type Context } from './context';
import { Expressive } from './expressive';
import { Respell } from './respell';
import { Spell } from './spell';
import { cps, PythonError, pySlice } from './unicode';

/** eSpeak NG as text_de.espeak_ipa (one word, for the compound check) and espeak_ipa_many (the pieces). */
export interface Espeak {
  ipa(piece: string): Promise<string>;
  many(pieces: string[]): Promise<string[]>;
}

export class NothingToPronounce extends PythonError {
  constructor() { super('NothingToPronounce', 'the text has nothing to pronounce'); }
}

export interface Phonemized { symbols: string[]; ids: number[]; stress: number[]; unknown: string[] }
type Unit = [string, number];
type Piece = [true, string] | [false, Unit[][]] | ['para', string];

const PH_OPEN = '\ue000', PH_CLOSE = '\ue001', GLUE = '\ue002', PARA_OPEN = '\ue003', PARA_CLOSE = '\ue004';
const LANGUAGE_TAG = String.raw`\((?:_?[a-z0-9]_?){2,3}(?:-(?:_?[a-z0-9]_?)+)*\)`;
export const TEXT_PATTERNS: Record<string, [string, boolean]> = { _LANGUAGE_TAG: [LANGUAGE_TAG, false] };

export class Phonemizer {
  readonly expressive: Expressive;
  readonly spell: Spell;
  readonly respell: Respell;
  readonly symbols: string[];
  readonly symbolToId: Map<string, number>;
  private readonly phoneSet: Set<string>;
  private readonly vowelSet: Set<string>;
  private readonly paraSet: Set<string>;
  private readonly fallback: Map<string, string[]>;
  private readonly quotes: Map<string, string>;
  private readonly punctuation: Set<string>;
  private readonly abbreviations: Set<string>;
  private readonly wordIpa = new Map<string, string>();

  constructor(private readonly c: Context, private readonly espeak: Espeak) {
    const t = c.t.text;
    this.expressive = new Expressive(c);
    this.spell = new Spell(c);
    this.respell = new Respell(c);
    const phones = [...t.consonants, ...t.vowels];
    this.symbols = [...t.specials, ...t.punctuation, ...phones, ...c.t.expressive.paralinguistics];
    this.symbolToId = new Map(this.symbols.map((s, i) => [s, i]));
    this.phoneSet = new Set(phones);
    this.vowelSet = new Set(t.vowels);
    this.paraSet = new Set(c.t.expressive.paralinguistics);
    this.fallback = new Map(t.fallback);
    this.quotes = new Map(t.quotes);
    this.punctuation = new Set(t.punctuation);
    this.abbreviations = new Set(t.abbreviations);
  }

  normalizeText(text: string): string {
    const { re, uni } = this.c;
    text = cps(uni.normalize(text, 'NFKC')).map((ch) => this.quotes.get(ch) ?? ch).join('');
    text = re.sub(this.c.p(String.raw`\.{3,}`), '…', text);
    text = re.sub(this.c.p(String.raw`-{2,}|\s-\s`), '—', text);
    return uni.strip(re.sub(this.c.p(String.raw`\s+`), ' ', text));
  }

  /** chunks(text): [is_punctuation, piece] */
  chunks(text: string): [boolean, string][] {
    const { uni } = this.c;
    const a = cps(text);
    const at = (i: number) => (i >= 0 && i < a.length ? a[i].codePointAt(0)! : -1);
    const is = (i: number, f: (cp: number) => boolean) => at(i) >= 0 && f.call(uni, at(i));
    const out: [boolean, string][] = [];
    let start = 0;
    for (let i = 0; i < a.length; i++) {
      const char = a[i];
      if (!this.punctuation.has(char)) continue;
      if (char === "'" && is(i - 1, uni.isAlnum) && is(i + 1, uni.isAlnum)) continue;
      if ('.,:'.includes(char) && is(i - 1, uni.isDigit) && is(i + 1, uni.isDigit)) continue;
      if (char === '.') {
        const word = this.trailingAsciiWord(a, i);
        if (word && this.abbreviations.has(word.toLowerCase())) continue;
        if (is(i - 1, uni.isAlpha) && is(i + 1, uni.isAlpha)) continue;
      }
      const before = uni.strip(a.slice(start, i).join(''));
      if (before) out.push([false, before]);
      out.push([true, char]);
      start = i + 1;
    }
    const rest = uni.strip(a.slice(start).join(''));
    if (rest) out.push([false, rest]);
    return out;
  }

  /** re.search(r"([A-Za-z]+)$", text[:i])[1] or null ($ also before a final "\n"). */
  private trailingAsciiWord(a: string[], i: number): string | null {
    let end = i;
    if (end > 0 && a[end - 1] === '\n') end--;
    let s = end;
    while (s > 0 && /^[A-Za-z]$/.test(a[s - 1])) s--;
    return s < end ? a.slice(s, end).join('') : null;
  }

  parseEspeak(output: string): Unit[][] {
    const { re, uni } = this.c;
    const words: Unit[][] = [];
    for (const word of uni.split(re.sub(this.c.p(LANGUAGE_TAG), '', output))) {
      const units: Unit[] = [];
      for (let unit of word.split(this.c.t.text.separator)) {
        let stress = 0;
        for (const [mark, level] of this.c.t.text.stressMarks) {
          if (unit.includes(mark)) {
            stress = stress || level;
            unit = unit.replaceAll(mark, '');
          }
        }
        unit = cps(unit).filter((ch) => !uni.format.has(ch.codePointAt(0)!) && ch !== '(' && ch !== ')').join('');
        if (unit) units.push([unit, stress]);
      }
      if (units.length) words.push(units);
    }
    return words;
  }

  oneMainStress(words: Unit[][]): Unit[][] {
    return words.map((word) => {
      let seen = false;
      return word.map(([phone, level]) => {
        if (level === 1 && seen) level = 2;
        seen = seen || level === 1;
        return [phone, level] as Unit;
      });
    });
  }

  canonical(phone: string): string[] | null {
    if (this.phoneSet.has(phone)) return [phone];
    if (this.fallback.has(phone)) return this.fallback.get(phone)!;
    const { uni } = this.c;
    const stripped = cps(uni.normalize(phone, 'NFD')).filter((ch) => !uni.combining.has(ch.codePointAt(0)!)).join('');
    for (const candidate of [stripped, stripped.replaceAll('ː', ''), stripped + 'ː']) {
      if (candidate !== phone && this.phoneSet.has(candidate)) return [candidate];
      if (candidate !== phone && this.fallback.has(candidate)) return this.fallback.get(candidate)!;
    }
    return null;
  }

  tokenize(pieces: Piece[]): Phonemized {
    const symbols = ['<bos>'], stress = [0], unknown: string[] = [];
    const UNK = '<unk>', SP = '<sp>';
    for (const [kind, value] of pieces) {
      if (kind === 'para') {
        symbols.push(value as string);
        stress.push(0);
        continue;
      }
      if (kind) {
        if (symbols[symbols.length - 1] !== value) {
          symbols.push(value as string);
          stress.push(0);
        }
        continue;
      }
      for (const word of value as Unit[][]) {
        const prev = symbols[symbols.length - 1];
        if (this.phoneSet.has(prev) || prev === UNK) {
          symbols.push(SP);
          stress.push(0);
        }
        for (const [phone, level] of word) {
          let mapped = this.canonical(phone);
          if (mapped === null) {
            unknown.push(phone);
            mapped = [UNK];
          }
          let carrier = mapped.findIndex((item) => this.vowelSet.has(item));
          if (carrier < 0) carrier = 0;
          mapped.forEach((item, index) => {
            symbols.push(item);
            stress.push(index === carrier ? level : 0);
          });
        }
      }
    }
    symbols.push('<eos>');
    stress.push(0);
    if (!symbols.some((s) => this.phoneSet.has(s) || s === UNK || this.paraSet.has(s))) throw new NothingToPronounce();
    const ids = symbols.map((s) => {
      const id = this.symbolToId.get(s);
      if (id === undefined) throw new PythonError('KeyError', this.c.uni.repr(s));
      return id;
    });
    return { symbols, ids, stress, unknown };
  }

  /** text._word_ipa: eSpeak's IPA of one word (functools.lru_cache(maxsize=65536) in Python: the least recently used
   *  word leaves first). */
  private async wordIpaOf(word: string): Promise<string> {
    this.c.trace?.('word', word);
    let ipa = this.wordIpa.get(word);
    if (ipa !== undefined) {
      this.wordIpa.delete(word);
      this.wordIpa.set(word, ipa);
      return ipa;
    }
    ipa = await this.espeak.ipa(word);
    this.wordIpa.set(word, ipa);
    if (this.wordIpa.size > 65536) this.wordIpa.delete(this.wordIpa.keys().next().value!);
    return ipa;
  }

  /** _phonemize_de_v2_pieces: a German text span -> [is_punctuation, value] pieces. */
  private v2Pieces(text: string): Promise<Piece[]> { return this.c.frameAsync(() => this.v2PiecesFrame(text)); }
  private async v2PiecesFrame(text: string): Promise<Piece[]> {
    const { re, uni } = this.c;
    const trace = this.c.trace;
    const given: string[] = [];
    const spelled = this.spell.spell(this.normalizeText(text));
    trace?.('spell', spelled);
    text = await this.respell.respell(spelled, (w) => this.wordIpaOf(w));
    trace?.('respell', text);
    text = this.expressive.fixGermanPronunciation(text);
    trace?.('fix', text);
    text = re.sub(this.c.p(String.raw`\]\]-(?=[^\W\d_])`), ']]' + GLUE, re.sub(this.c.p(String.raw`(?<=[^\W\d_])-\[\[`), GLUE + '[[', text));
    text = re.sub(this.c.p(String.raw`\[\[([^\]]*)\]\]`), (m) => {
      given.push(m.g(1)!);
      return ` ${PH_OPEN}${given.length - 1}${PH_CLOSE} `;
    }, text);
    const parts = this.chunks(this.normalizeText(text));
    const segments: [boolean, string][][] = parts.filter(([punctuation]) => !punctuation).map(([, piece]) =>
      (re.split(this.c.p(String.raw`(\ue000\d+\ue001)`), piece) as string[])
        .filter((seg) => uni.strip(seg)).map((seg) => [seg.startsWith(PH_OPEN), uni.strip(seg)] as [boolean, string]));
    const asked = segments.flatMap((piece) => piece.filter(([placeholder]) => !placeholder).map(([, seg]) => uni.strip(seg, GLUE + ' ')));
    trace?.('many', asked);
    const pieces = asked.map((p) => uni.strip(p, '\n'));
    const ipas = pieces.length ? await this.espeak.many(pieces) : [];
    let next = 0;
    const said = segments.map((piece) => {
      let out = '';
      piece.forEach(([placeholder, seg], i) => {
        let ipa: string;
        if (placeholder) {
          ipa = uni.index(given, uni.int(pySlice(seg, 1, -1)));
        } else {
          if (next >= ipas.length) throw new PythonError('StopIteration', '');
          ipa = ipas[next++];
        }
        const glue = seg.startsWith(GLUE) || (i > 0 && piece[i - 1][1].endsWith(GLUE));
        out += out ? (glue ? '_' : ' ') + ipa : ipa;
      });
      return out;
    });
    let k = 0;
    return parts.map(([punctuation, piece]) => (punctuation ? [true, piece] : [false, this.oneMainStress(this.parseEspeak(said[k++]))]) as Piece);
  }

  /** phonemize(text), front end revision 3 */
  phonemize(text: string): Promise<Phonemized> { return this.c.frameAsync(() => this.phonemizeFrame(text)); }
  private async phonemizeFrame(text: string): Promise<Phonemized> {
    const { re, uni } = this.c;
    if (!uni.strip(text)) throw new PythonError('ValueError', 'text must not be empty');
    const pieces: Piece[] = [];
    const [, cleaned] = this.expressive.extractStyle(text);
    const [marked, paras] = this.expressive.extractParalinguisticPlaceholders(cleaned);
    if (!paras.length) {
      if (!uni.strip(marked)) throw new NothingToPronounce();
      return this.tokenize(await this.v2Pieces(marked));
    }
    for (const seg of re.split(this.c.p(String.raw`(\ue003\d+\ue004)`), marked) as string[]) {
      if (!seg || !uni.strip(seg)) continue;
      if (seg.startsWith(PARA_OPEN) && seg.endsWith(PARA_CLOSE)) {
        pieces.push(['para', uni.index(paras, uni.int(pySlice(seg, 1, -1)))]);
      } else {
        for (const piece of await this.v2Pieces(seg)) pieces.push(piece);
      }
    }
    return this.tokenize(pieces);
  }
}

