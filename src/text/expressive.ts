// expressive_de.py of tiny-voca-de v0.2.0 in TypeScript: inline style tags, the paralinguistic tags and the German
// pronunciation fixes of front end revision 3.
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { type Context } from './context';
import { PythonError } from './unicode';

const TAG_RE = String.raw`(<([A-Za-z_]+)>|\[([^\[\]]{1,32})\]|\(([^()]{1,32})\))`;

export class Expressive {
  readonly styles: string[];
  readonly enabled: Set<string>;
  private readonly styleAliases: Map<string, string>;
  private readonly paraAliases: Map<string, string>;
  constructor(private readonly c: Context) {
    const t = c.t.expressive;
    this.styles = t.styles;
    this.enabled = new Set(t.enabled);
    this.styleAliases = new Map(t.styleAliases);
    this.paraAliases = new Map(t.paralinguisticAliases);
  }

  fixGermanPronunciation(text: string): string {
    for (const [pattern, ignoreCase, repl] of this.c.t.expressive.fixes) text = this.c.re.sub(this.c.p(pattern, ignoreCase), repl, text);
    return text;
  }

  /** resolve_style(name, available) */
  resolveStyle(name: string | null, available: readonly string[] = this.styles): string {
    if (!name) return available.length ? available[0] : 'neutral';
    const key = this.c.uni.lower(this.c.uni.strip(name));
    const canonical = this.styleAliases.get(key) ?? key;
    if (!available.includes(canonical)) {
      throw new PythonError('ValueError', `unknown style ${this.c.uni.repr(name)}; expected one of ${available.join(', ')}`);
    }
    return canonical;
  }

  private raw(m: { g(i: number): string | null }): string {
    return this.c.uni.lower(this.c.uni.strip(m.g(2) || m.g(3) || m.g(4) || ''));
  }

  /** extract_style(text, default, available) -> [style, cleaned text] */
  extractStyle(text: string, fallback = 'neutral', available: readonly string[] = this.styles): [string, string] {
    let style = fallback;
    if (!available.length) return [style, text];
    const cleaned = this.c.re.sub(this.c.p(TAG_RE), (m) => {
      const raw = this.raw(m);
      if (this.paraAliases.has(raw)) return m.g(0)!;
      const mapped = this.styleAliases.get(raw);
      if (mapped && available.includes(mapped)) {
        style = mapped;
        return ' ';
      }
      return m.g(0)!;
    }, text);
    return [style, this.c.uni.strip(this.c.re.sub(this.c.p(String.raw`\s+`), ' ', cleaned))];
  }

  /** extract_paralinguistic_placeholders(text) -> [text with \ue003N\ue004, tokens] */
  extractParalinguisticPlaceholders(text: string, enabled: Set<string> | null = this.enabled): [string, string[]] {
    const found: string[] = [];
    const replaced = this.c.re.sub(this.c.p(TAG_RE), (m) => {
      const token = this.paraAliases.get(this.raw(m));
      if (token === undefined) return m.g(0)!;
      if (enabled !== null && !enabled.has(token)) return ' ';
      found.push(token);
      return ` \ue003${found.length - 1}\ue004 `;
    }, text);
    return [replaced, found];
  }
}
