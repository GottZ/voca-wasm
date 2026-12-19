// textsplit.py of tiny-voca-de v0.2.0 in TypeScript (German front end): sentences, the full stop at the end, and
// shorter pieces for a sentence that is too long.
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { type Context } from './context';
import { cps } from './unicode';

const SPACE = '[\\s\ufeff]+';
const SENTENCE_END = String.raw`(?:(?<=[.!?…])|(?<=[.!?…]["')\]“»]))\s+(?=["'(\[„»]?[A-ZÄÖÜ0-9])`;
const NOT_AN_END_DE = String.raw`(?:(?:^|(?<=[\s(]))(?:ca|bzw|usw|vgl|ggf|evtl|inkl|exkl|zzgl|bspw|sog|nr|str|tel|abs|hr|fr|dr|prof|st|mio|mrd|jh|` +
  String.raw`jan|feb|mär|apr|jun|jul|aug|sep|sept|okt|nov|dez|[a-zäöü])|\d)\.$`;
const CLAUSE_END = String.raw`(?<=[,;:—])\s+`;
const TEXT_END = '[\\s\ufeff]+$';
const ANSWERS_DE = String.raw`(?i)^((?:mach(?:e)? ich|machen wir|wird gemacht|geht klar|alles klar|kein problem|erledigt|verstanden|` +
  String.raw`passt|stimmt|fertig|gerne?)),`;
const REPLY_DE = ANSWERS_DE + String.raw`\s+(?=(\w+)\W)`;
const REPLY_OPEN_DE = ANSWERS_DE + String.raw`\s*\w*$`;
/** Python's names of the patterns above, for the comparison with the compiled originals. */
export const TEXTSPLIT_PATTERNS: Record<string, [string, boolean]> = {
  _SPACE: [SPACE, false], _SENTENCE_END: [SENTENCE_END, false], _NOT_AN_END_DE: [NOT_AN_END_DE, true],
  _CLAUSE_END: [CLAUSE_END, false], _TEXT_END: [TEXT_END, false], _REPLY_DE: [REPLY_DE, true],
  _REPLY_OPEN_DE: [REPLY_OPEN_DE, true],
};

export class TextSplit {
  private readonly joining: Set<string>;
  private readonly closing: string;
  constructor(private readonly c: Context) {
    this.joining = new Set(c.t.textsplit.joining);
    this.closing = c.t.textsplit.closing;
  }

  private anyAlnum(s: string): boolean {
    for (const ch of s) if (this.c.uni.isAlnum(ch.codePointAt(0)!)) return true;
    return false;
  }

  /** _reply(text): [answer, rest], "wait" or null */
  private reply(text: string): [string, string] | 'wait' | null {
    const { re } = this.c;
    const found = re.match(this.c.p(REPLY_DE), text);
    if (found === null) return re.match(this.c.p(REPLY_OPEN_DE), text) ? 'wait' : null;
    if (this.joining.has(this.c.uni.lower(found.g(2)!))) return null;
    return [found.g(1)! + '.', text.slice(found.end())];
  }

  private replies(part: string): string[] {
    const split = this.reply(part);
    return Array.isArray(split) && this.c.uni.strip(split[1]) ? [split[0], split[1]] : [part];
  }

  sentences(text: string): string[] {
    const { re, uni } = this.c;
    const notAnEnd = this.c.p(NOT_AN_END_DE, true);
    const parts: string[] = [];
    let current = '';
    for (const piece of re.split(this.c.p(SENTENCE_END), uni.strip(re.sub(this.c.p(SPACE), ' ', text))) as string[]) {
      current = current ? `${current} ${piece}` : piece;
      if (!re.search(notAnEnd, current)) {
        parts.push(current);
        current = '';
      }
    }
    if (current) parts.push(current);
    const out: string[] = [];
    for (const part of parts) if (this.anyAlnum(part)) out.push(...this.replies(part));
    return out;
  }

  finished(text: string): string {
    const { re, uni } = this.c;
    const body = re.sub(this.c.p(TEXT_END), '', text);
    if (!body) return text;
    const words = re.split(this.c.p(SPACE), body) as string[];
    const last = words[words.length - 1];
    let marked: boolean;
    if (this.anyAlnum(last)) {
      const tail = cps(uni.rstrip(last, this.closing)).slice(-1).join('');
      marked = tail !== '' && '.!?…,;:'.includes(tail);
    } else {
      marked = cps(last).some((ch) => '.!?…'.includes(ch)) || last === ',' || last === ';' || last === ':';
    }
    return marked ? text : body + '.';
  }

  shorter(text: string): string[] {
    const pieces = this.c.re.split(this.c.p(CLAUSE_END), text) as string[];
    if (pieces.length > 1) return pieces;
    const words = text.split(' ');
    if (words.length < 2) return [];
    const half = Math.floor((words.length + 1) / 2);
    return [words.slice(0, half).join(' '), words.slice(half).join(' ')];
  }
}
