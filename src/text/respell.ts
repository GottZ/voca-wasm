// respell_de.py of tiny-voca-de v0.2.0 in TypeScript: words eSpeak NG reads wrong in German, respelled so that it
// reads them right (st/sp compounds, English words, sounds of a conversation).
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { type Context, getOr } from './context';
import { type PyMatch, type PyPattern, pyEscape } from './pyre';
import { cpLength, pySlice } from './unicode';

const WORD = String.raw`[A-Za-zÄÖÜäöüß']+(?:-[A-Za-zÄÖÜäöüß']+)*`;
const SCH = String.raw`ʃ_?[tp]`;

export type Ipa = (word: string) => Promise<string>;

export class Respell {
  readonly denglisch: Map<string, string>;
  private readonly notCompounds: Set<string>;
  private readonly notInside: string[];
  private readonly phraseOnly: Set<string>;
  private readonly germanWords: Set<string>;
  private readonly endingPhonemes: Map<string, string>;
  private readonly participleOnly: Set<string>;
  private readonly silentE: Map<string, string>;
  private readonly laughs: Map<string, string>;
  private readonly devoiced: Map<string, string>;
  private readonly voiceless: Set<string>;
  readonly patterns: Record<string, PyPattern>;
  private readonly interjections: [PyPattern, string | null][];

  constructor(private readonly c: Context) {
    const t = c.t.respell;
    this.denglisch = new Map(t.denglisch);
    this.notCompounds = new Set(t.notCompounds);
    this.notInside = t.notInside;
    this.phraseOnly = new Set(t.phraseOnly);
    this.germanWords = new Set(t.germanWords);
    this.endingPhonemes = new Map(t.endingPhonemes);
    this.participleOnly = new Set(t.participleOnly);
    this.laughs = new Map(t.laugh);
    this.devoiced = new Map(t.devoiced);
    this.voiceless = new Set(t.voiceless);
    const byLen = (xs: string[]) => [...xs].sort((a, b) => cpLength(b) - cpLength(a));
    const stems = byLen([...this.denglisch.keys()].filter((s) => !s.endsWith('-')));
    this.silentE = new Map(stems.filter((s) => s.endsWith('e') && cpLength(s) > 3).map((s) => [pySlice(s, 0, -1), s]));
    const alt = (xs: string[]) => xs.map(pyEscape).join('|');
    const endings = t.endings.filter((e) => e).join('|');
    this.patterns = {
      _COMPOUND: c.p(String.raw`\b([A-ZÄÖÜa-zäöüß][a-zäöüß]{2,}?)(` + t.secondParts.join('|') + String.raw`)([a-zäöüß]*)\b`),
      _SCH: c.p(SCH),
      _WORD: c.p(WORD),
      _STEM_RE: c.p('(?i)^(ge)?(' + alt(stems) + ')(' + endings + ')?$'),
      _SILENT_E_RE: c.p('(?i)^ge(' + alt(byLen([...this.silentE.keys()])) + ')(t|st|te|ten)$'),
      _DOUBLED_RE: c.p('(?i)^(ge)?(' + alt(stems) + ')([bdgkmnpt])(en|et|est|t|st|te|ten|er|ern|e)$'),
      _COMPOUND_RE: c.p('(?i)^(' + t.heads.join('|') + ')([a-zäöüß]{4,})$'),
      _PARTICLE_RE: c.p('(?i)^(up|down|ein|aus|an|ab)ge(' + alt(stems) + ')(t|et|d)$'),
    };
    this.interjections = t.interjections.map(([pattern, said]) => [
      c.p(String.raw`(?i)(?<![\wÄÖÜäöüß-])` + pattern + String.raw`(?![\wÄÖÜäöüß-])`), said]);
  }

  private lower(s: string): string { return this.c.uni.lower(s); }
  private dict(key: string): string { return getOr(this.denglisch, key, (k) => this.c.uni.repr(k)); }

  // --- 1. compounds ---------------------------------------------------------------------------------------------

  /** Split the st/sp compounds that eSpeak reads with s: ipa(word) is eSpeak's IPA for one word. */
  async compounds(text: string, ipa: Ipa): Promise<string> {
    const { re } = this.c;
    const matches = [...re.finditer(this.patterns._COMPOUND, text)];
    const out: string[] = [];
    for (const m of matches) {
      const word = m.g(0)!, first = m.g(1)!, second = m.g(2)!, rest = m.g(3)!;
      const lower = this.lower(word);
      if (this.notCompounds.has(lower) || this.notInside.some((piece) => lower.includes(piece))) {
        out.push(word);
        continue;
      }
      const head = pySlice(lower, 0, 2);
      const expected = 1 + (head === 'st' || head === 'sp' ? 1 : 0);
      out.push(re.count(this.patterns._SCH, await ipa(word)) >= expected ? word : first + '-' + second + rest);
    }
    let result = '';
    let last = 0;
    matches.forEach((m, i) => {
      result += text.slice(last, m.start()) + out[i];
      last = m.end();
    });
    return result + text.slice(last);
  }

  // --- 2. Denglisch ---------------------------------------------------------------------------------------------

  private keepCase(old: string, neu: string): string {
    const first = pySlice(old, 0, 1);
    const head = pySlice(neu, 0, 1);
    if (!(first && this.c.uni.isUpper(first.codePointAt(0)!)) || 'ß['.includes(head)) return neu;
    return this.c.uni.upper_(head) + pySlice(neu, 1);
  }

  private englishNeighbour(words: string[], i: number): boolean {
    for (const j of [i - 1, i + 1]) {
      if (j >= 0 && j < words.length) {
        const w = this.lower(words[j]);
        if (this.denglisch.has(w) && !this.germanWords.has(w)) return true;
      }
    }
    return false;
  }

  private strip(u: string): string { return this.c.uni.lstrip(u, 'ˈˌ'); }

  /** German final devoicing of a phoneme list (b d g z v at the end or before a voiceless consonant). */
  devoice(units: string[]): string[] {
    const out = [...units];
    for (let i = out.length - 1; i >= 0; i--) {
      const core = this.strip(out[i]);
      const after = i + 1 < out.length ? this.strip(out[i + 1]) : null;
      if (core === 'd' && after === 'ʃ' && i + 2 < out.length) continue;
      if (this.devoiced.has(core) && (after === null || this.voiceless.has(after))) {
        out[i] = pySlice(out[i], 0, cpLength(out[i]) - cpLength(core)) + this.devoiced.get(core)!;
      }
    }
    return out.filter((u, i) => i === 0 || !(this.strip(u) === this.strip(out[i - 1]) && this.voiceless.has(u)));
  }

  /** A stem given as phonemes with ge- and a German ending, also as phonemes. */
  private phonemes(said: string, stem: string, ending: string, ge: boolean, englishPast = false): string {
    let units = pySlice(said, 2, -2).split('_');
    const last = this.strip(units[units.length - 1]);
    if (stem.endsWith('e') && !englishPast && (ending === 'n' || (['t', 'st', 'te', 'ten'].includes(ending) && (last === 't' || last === 'd')))) {
      ending = 'e' + ending;
    }
    let tail = getOr(this.endingPhonemes, ending, (k) => this.c.uni.repr(k)).split('_').filter((u) => u);
    const e0 = pySlice(ending, 0, 1);
    if (e0 === pySlice(stem, -1) && !'aeiou'.includes(e0) && cpLength(ending) > 1) tail = tail.slice(1);
    if (last === 'ɜ' && tail.length && tail[0] === 'ə') {
      if (tail.length > 1 && tail[1] === 'r') units = units.slice(0, -1);
      else tail = tail.slice(1);
    }
    return '[[' + this.devoice([...(ge ? ['ɡ', 'ə'] : []), ...units, ...tail]).join('_') + ']]';
  }

  private part(part: string, englishContext: boolean): string {
    return this.c.frame(() => this.partFrame(part, englishContext));
  }
  private partFrame(part: string, englishContext: boolean): string {
    const { re } = this.c;
    const P = this.patterns;
    const lower = this.lower(part);
    const d = re.match(P._DOUBLED_RE, part);
    if (d && this.lower(d.g(3)!) === this.lower(pySlice(d.g(2)!, -1)) && !re.match(P._STEM_RE, part) && !this.germanWords.has(lower)) {
      const start3 = (d.g(1) ?? '').length + d.g(2)!.length;
      part = part.slice(0, start3) + part.slice(start3 + d.g(3)!.length);   // spelling only: "bloggen" is said like "blogen"
    }
    const c = re.match(P._COMPOUND_RE, part);
    if (c && !this.denglisch.has(lower) && !this.germanWords.has(lower) && !re.match(P._STEM_RE, part)) {
      let head = this.dict(this.lower(c.g(1)!));
      head = head.startsWith('[[') ? head : this.keepCase(part, head);
      return head + '-' + this.part(c.g(2)!, false);
    }
    let m: PyMatch | null = re.match(P._PARTICLE_RE, part);
    if (m) {
      const p1 = this.lower(m.g(1)!);
      const particle = p1 === 'up' ? 'app' : p1 === 'down' ? 'daun' : p1;
      const stem = this.lower(m.g(2)!), said = this.dict(this.lower(m.g(2)!));
      if (said.startsWith('[[')) return this.keepCase(part, particle) + '-' + this.phonemes(said, stem, this.lower(m.g(3)!), true);
      const ending = stem.endsWith('e') && !said.endsWith('e') ? 'et' : this.lower(m.g(3)!);
      return this.keepCase(part, particle + '-ge' + said + ending);
    }
    m = re.match(P._STEM_RE, part);
    if (!m) {
      const e = re.match(P._SILENT_E_RE, part);
      if (!e || this.germanWords.has(this.lower(part))) return part;
      const stem = getOr(this.silentE, this.lower(e.g(1)!), (k) => this.c.uni.repr(k)), ending = this.lower(e.g(2)!);
      const said = this.dict(stem);
      if (said.startsWith('[[')) return this.phonemes(said, stem, ending, true, true);
      return this.keepCase(part, 'ge' + said + ending);
    }
    const ge = m.g(1) || '', stem = this.lower(m.g(2)!);
    let ending = this.lower(m.g(3) || '');
    if (this.germanWords.has(this.lower(part))) return part;
    if (this.phraseOnly.has(stem) && (ge || ending || !englishContext)) return part;
    if ((ge && !ending) || (this.participleOnly.has(ending) && !ge)) return part;
    const said = this.dict(stem);
    const englishPast = ending === 'd' || ending === 'ed';
    if (englishPast) ending = re.search(this.c.p(String.raw`[td]\]*$`), said) ? 'et' : 't';
    if (said.startsWith('[[')) return this.phonemes(said, stem, ending, Boolean(ge), englishPast);
    if (stem.endsWith('e') && !said.endsWith('e') && ['n', 't', 'st', 'te', 'ten'].includes(ending) && !englishPast) ending = 'e' + ending;
    return this.keepCase(part, re.sub(this.c.p(String.raw`(.)\1\1`), (x) => x.g(1)! + x.g(1)!, this.lower(ge) + said + ending));
  }

  /** _WORD.finditer(text), as a scan: [A-Za-zÄÖÜäöüß']+(?:-[A-Za-zÄÖÜäöüß']+)* (a JavaScript engine runs out of
   *  backtracking stack on millions of hyphenated parts; Python does not). */
  private words(text: string): { word: string; start: number; end: number }[] {
    const inWord = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x27 ||
      c === 0xc4 || c === 0xd6 || c === 0xdc || c === 0xe4 || c === 0xf6 || c === 0xfc || c === 0xdf;
    const out: { word: string; start: number; end: number }[] = [];
    let i = 0;
    while (i < text.length) {
      if (!inWord(text.charCodeAt(i))) { i++; continue; }
      const start = i;
      while (i < text.length && inWord(text.charCodeAt(i))) i++;
      while (i + 1 < text.length && text.charCodeAt(i) === 0x2d && inWord(text.charCodeAt(i + 1))) {
        i++;
        while (i < text.length && inWord(text.charCodeAt(i))) i++;
      }
      out.push({ word: text.slice(start, i), start, end: i });
    }
    return out;
  }

  denglischText(text: string): string { return this.c.frame(() => this.denglischFrame(text)); }
  private denglischFrame(text: string): string {
    const found = this.words(text);
    const words = found.map((m) => m.word);
    let out = '';
    let last = 0;
    found.forEach((m, index) => {
      const word = m.word;
      const lower = this.lower(word);
      const plural = !this.denglisch.has(lower) && this.denglisch.has(pySlice(lower, 0, -1)) && lower.endsWith('s');
      let neu: string;
      if (lower.includes('-') && (this.denglisch.has(lower) || plural)) {
        let said = plural ? this.dict(pySlice(lower, 0, -1)) : this.dict(lower);
        if (plural) said = said.startsWith('[[') ? pySlice(said, 0, -2) + '_s]]' : said + 's';
        neu = said.startsWith('[[') ? '[[' + this.devoice(pySlice(said, 2, -2).split('_')).join('_') + ']]' : this.keepCase(word, said);
      } else {
        const parts = word.split('-');
        const english = this.englishNeighbour(words, index);
        neu = this.c.frame(() => parts.map((p) => this.part(p, english || parts.length > 1)).join('-'));   // the genexpr's frame
      }
      out += text.slice(last, m.start) + neu;
      last = m.end;
    });
    return out + text.slice(last);
  }

  // --- 3. sounds ------------------------------------------------------------------------------------------------

  sounds(text: string): string {
    const laugh = (m: PyMatch) => {
      const word = this.c.uni.rstrip(this.lower(m.g(0)!), 'h');
      const said = getOr(this.laughs, pySlice(word, 0, 2), (k) => this.c.uni.repr(k));
      return Array(Math.floor(cpLength(word) / 2)).fill(said).join('-');
    };
    for (const [pattern, said] of this.interjections) text = this.c.re.sub(pattern, said === null ? laugh : said, text);
    return text;
  }

  /** Text as eSpeak should read it: sounds and English words in German spelling, then st/sp compounds split. */
  respell(text: string, ipa: Ipa): Promise<string> { return this.c.frameAsync(() => this.respellFrame(text, ipa)); }
  private async respellFrame(text: string, ipa: Ipa): Promise<string> {
    text = this.denglischText(this.sounds(text));
    return this.compounds(this.c.re.sub(this.c.p(String.raw`\]\]-\[\[`), '_', text), ipa);
  }
}
