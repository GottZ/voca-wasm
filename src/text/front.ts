// The text stage of voca.gottz.de in TypeScript: what py/voca_front.py does with tiny-voca-de's Python modules
// (sentences, the style of each piece, its phonemes, the cut of a piece that is too long), without Pyodide.
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { Context, type PyStack, type Tables, type Trace } from './context';
import { NothingToPronounce, Phonemizer, type Espeak } from './phonemize';
import { TextSplit } from './textsplit';
import { pySlice, PythonError } from './unicode';

export type { Espeak, PyStack, Tables, Trace };
export { PythonError };

export interface FrontMeta { styles?: string[]; max_tokens: number; frontend_fingerprint?: string }
export interface PlannedPiece { piece: string; style: string; style_index: number; ids: number[]; stress: number[] }

const MARGIN = 12; // as OnnxVoice: max_tokens - 12

export class TextFront {
  readonly c: Context;
  readonly phonemizer: Phonemizer;
  readonly split: TextSplit;
  constructor(tables: Tables, espeak: Espeak) {
    this.c = new Context(tables);
    this.phonemizer = new Phonemizer(this.c, espeak);
    this.split = new TextSplit(this.c);
  }

  set trace(trace: Trace | null) { this.c.trace = trace; }
  /** Where Python's recursion limit lies (see context.ts); the page's default fits voca_front in Pyodide. */
  set pyStack(stack: PyStack) { this.c.stack = stack; }

  /** The fingerprint of this front end (revision 3), computed from its own tables as text.frontend_fingerprint. */
  async fingerprint(): Promise<string> {
    const t = this.c.t;
    const sorted = (xs: string[]) => [...xs].sort(byCodePoint);
    const tables = pyJson([t.respell.secondParts, sorted(t.respell.notCompounds), t.respell.notInside, new Map(t.respell.denglisch),
      sorted(t.respell.phraseOnly), sorted(t.respell.germanWords), t.respell.endings, t.spell.abbreviations,
      new Map(t.spell.codes), t.respell.interjections]);
    const identity = new Map<string, unknown>([
      ['frontend_version', 'de-3'], ['phonemizer', t.text.espeakBuild], ['flags', t.text.espeakFlags],
      ['normalizer', 'spell_de'], ['normalizer_version', t.spell.version], ['respell_version', t.respell.version],
      ['expressive_version', t.expressive.version], ['tables', await sha256(tables)], ['one_main_stress', true],
      ['voice', 'de'], ['separator', t.text.separator], ['symbols', this.phonemizer.symbols],
      ['paralinguistics', t.expressive.paralinguistics], ['fallback', new Map(t.text.fallback)],
    ]);
    return sha256(pyJson(identity));
  }

  /** setup(meta): the front end must be the one the model was trained with. */
  async check(meta: FrontMeta): Promise<string> {
    const used = await this.fingerprint();
    if (meta.frontend_fingerprint && meta.frontend_fingerprint !== used) {
      throw new Error('the model was trained with another phoneme front end than this one (revision 3 of tiny-voca-de v0.2.0)');
    }
    return used;
  }

  private read(piece: string, pieceStyle: string, styles: string[], limit: number, out: PlannedPiece[]): Promise<void> {
    return this.c.frameAsync(() => this.readFrame(piece, pieceStyle, styles, limit, out));
  }
  private async readFrame(piece: string, pieceStyle: string, styles: string[], limit: number, out: PlannedPiece[]): Promise<void> {
    const ex = this.phonemizer.expressive;
    let styleIndex = 0;
    if (styles.length) {
      [pieceStyle, piece] = ex.extractStyle(piece, pieceStyle, styles);
      if (!piece) return;
      styleIndex = styles.indexOf(ex.resolveStyle(pieceStyle, styles));
    }
    let phones;
    try {
      phones = await this.phonemizer.phonemize(piece);
    } catch (error) {
      if (error instanceof NothingToPronounce) return;
      throw error;
    }
    if (phones.ids.length <= limit) {
      out.push({ piece, style: pieceStyle, style_index: styleIndex, ids: phones.ids, stress: phones.stress });
      return;
    }
    const parts = this.split.shorter(piece);
    if (!parts.length) throw new PythonError('ValueError', `one word is too long to speak: ${this.c.uni.repr(pySlice(piece, 0, 40))}`);
    for (const part of parts) await this.read(part, pieceStyle, styles, limit, out);
  }

  /** The pieces to speak, in order: piece, style, style_index, ids, stress. */
  plan(text: string, style: string | null, meta: FrontMeta): Promise<PlannedPiece[]> {
    return this.c.entry(() => this.planFrame(text, style, meta));
  }
  private async planFrame(text: string, style: string | null, meta: FrontMeta): Promise<PlannedPiece[]> {
    const styles = [...(meta.styles ?? [])];
    const limit = Math.trunc(meta.max_tokens) - MARGIN;
    const defaultStyle = style || (styles.length ? styles[0] : 'neutral');
    const out: PlannedPiece[] = [];
    for (const sentence of this.split.sentences(this.split.finished(text))) await this.read(sentence, defaultStyle, styles, limit, out);
    return out;
  }

  /** The same for the smaller pieces of `piece` (after the model refused it as too long); [] if it has none. */
  replan(piece: string, style: string, meta: FrontMeta): Promise<PlannedPiece[]> {
    return this.c.entry(() => this.replanFrame(piece, style, meta));
  }
  private async replanFrame(piece: string, style: string, meta: FrontMeta): Promise<PlannedPiece[]> {
    const styles = [...(meta.styles ?? [])];
    const limit = Math.trunc(meta.max_tokens) - MARGIN;
    const out: PlannedPiece[] = [];
    for (const part of this.split.shorter(piece)) await this.read(part, style, styles, limit, out);
    return out;
  }
}

const byCodePoint = (a: string, b: string): number => {
  const x = Array.from(a), y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
};

/** json.dumps(value, sort_keys=True, ensure_ascii=False) for the value types the fingerprint uses. */
export function pyJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('pyJson: only integers');
    return String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(pyJson).join(', ') + ']';
  if (value instanceof Map) {
    const keys = [...value.keys()].map(String).sort(byCodePoint);
    return '{' + keys.map((k) => `${JSON.stringify(k)}: ${pyJson(value.get(k))}`).join(', ') + '}';
  }
  throw new Error('pyJson: unsupported value');
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}


