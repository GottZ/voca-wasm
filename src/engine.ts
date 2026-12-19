// The speech engine of voca.gottz.de, the same in the browser's worker and under Node (tests):
// text -> tiny-voca-de's text rules -> eSpeak NG (WebAssembly, npm espeak-ng 1.0.2, the build the model was trained
// with) -> tokens -> the released ONNX graph (ONNX Runtime Web) -> 24 kHz audio.
// The text rules run one of two ways: tiny-voca-de's own Python modules in Pyodide ("py"), or their TypeScript
// translation in src/text ("ts"); both give the same pieces (test/text-parity.mjs).
import { TextFront, type Tables } from './text/front';

export interface Meta {
  sample_rate: number; voices: string[]; styles: string[]; max_tokens: number; frontend_fingerprint: string;
}
export interface Piece { piece: string; style: string; style_index: number; ids: number[]; stress: number[] }
export interface Controls { voice: number; speed: number; pitchShift: number; pitchRange: number }
export interface Parts {
  pyodide?: any;                       // "py": a loaded Pyodide
  frontFiles?: Record<string, string>; // "py": path below /front -> text (tiny_voca/*.py, *.json, voca_front.py)
  textTables?: Tables;                 // "ts": src/text/tables.json
  espeakFactory: (options: any) => Promise<any>;   // default export of espeak-ng/dist/espeak-ng.js
  espeakWasm: WebAssembly.Module;     // compiled espeak-ng.wasm
  ort: any;                           // onnxruntime-web
  session: any;                       // ort.InferenceSession of tiny-voca-de.onnx
  metaJson: string;                   // tiny-voca-de.json as text
}

// eSpeak NG exactly as tiny-voca-de's tools/espeak-de.mjs runs it (Apache-2.0): one fresh instance per run.
const FLAGS = ['--phonout', 'out', '--sep=_', '-q', '-b', '1', '--ipa', '-v', 'de', '-f', 'in.txt'];
const clean = (ipa: string) => ipa.trim().replaceAll('??', 'ʊɐ');

export class Engine {
  readonly meta: Meta;
  private front: any;
  private ts: TextFront | null = null;
  constructor(private p: Parts) { this.meta = JSON.parse(p.metaJson); }

  /** Which text rules run: "ts" (TypeScript) or "py" (Pyodide). */
  get textRules(): 'ts' | 'py' { return this.ts ? 'ts' : 'py'; }

  async init(): Promise<void> {
    if (this.p.textTables) {
      this.ts = new TextFront(this.p.textTables, { ipa: (word) => this.one(word), many: (pieces) => this.many(pieces) });
      const used = await this.ts.check(this.meta);
      if (used !== this.meta.frontend_fingerprint) throw new Error('front end fingerprint differs from the model');
      return;
    }
    const py = this.p.pyodide;
    for (const [path, text] of Object.entries(this.p.frontFiles!)) {
      const full = `/front/${path}`;
      py.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
      py.FS.writeFile(full, text);
    }
    py.runPython('import sys\nsys.path.insert(0, "/front")\nimport voca_front\nvoca_front.install_cache()');
    this.front = py.pyimport('voca_front');
    const used = this.front.setup(this.p.metaJson);
    if (used !== this.meta.frontend_fingerprint) throw new Error('front end fingerprint differs from the model');
  }

  private async espeak(text: string): Promise<string> {
    const compiled = this.p.espeakWasm;
    const instantiateWasm = (imports: any, done: any) => {
      WebAssembly.instantiate(compiled, imports).then((i) => done(i, compiled));
      return {};
    };
    const m = await this.p.espeakFactory({
      preRun: [(mod: any) => mod.FS.writeFile('in.txt', text)], arguments: FLAGS, instantiateWasm,
      print: () => {}, printErr: () => {},
    });
    try { return m.FS.readFile('out', { encoding: 'utf8' }); } catch { return ''; }
  }
  private async one(text: string): Promise<string> { return clean(await this.espeak(text.replace(/\n*$/, '\n'))); }
  private async many(pieces: string[]): Promise<string[]> {
    if (pieces.length > 1 && pieces.every((x) => x.trim() && !x.includes('\n'))) {
      const lines = (await this.espeak(pieces.join('\n\n') + '\n')).split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === pieces.length) return lines.map(clean);
    }
    const out: string[] = [];
    for (const x of pieces) out.push(await this.one(x));
    return out;
  }

  private async ask(name: 'plan' | 'replan', ...args: (string | null)[]): Promise<Piece[]> {
    for (let round = 0; round < 64; round++) {
      const reply = JSON.parse(this.front.call(name, ...args));
      if (reply.ok) return reply.ok;
      const request = JSON.parse(reply.need);
      const answer = request.pieces ? { ipas: await this.many(request.pieces) } : { ipa: await this.one(request.text) };
      this.front.answer(reply.need, JSON.stringify(answer));
    }
    throw new Error('the text front end kept asking eSpeak');
  }

  /** The pieces of `text` in speaking order (sentences, their style, their phonemes). */
  plan(text: string, style: string | null): Promise<Piece[]> {
    return this.ts ? this.ts.plan(text, style, this.meta) : this.ask('plan', text, style, this.p.metaJson);
  }

  private async run(piece: Piece, c: Controls): Promise<Float32Array> {
    const { ort, session } = this.p;
    const n = piece.ids.length;
    const i64 = (v: number[]) => new ort.Tensor('int64', BigInt64Array.from(v.map((x) => BigInt(x))), [1, v.length]);
    const feed: Record<string, any> = {
      tokens: i64(piece.ids), stress: i64(piece.stress),
      voice: new ort.Tensor('int64', BigInt64Array.from([BigInt(c.voice)]), [1]),
      speed: new ort.Tensor('float32', Float32Array.from([c.speed]), [1]),
      pitch_shift: new ort.Tensor('float32', Float32Array.from([c.pitchShift]), [1]),
      pitch_range: new ort.Tensor('float32', Float32Array.from([c.pitchRange]), [1]),
    };
    if (this.meta.styles?.length) feed.style = new ort.Tensor('int64', BigInt64Array.from([BigInt(piece.style_index)]), [1]);
    if (n === 0) return new Float32Array(0);
    const out = await session.run(feed, ['audio']);
    const audio = out.audio.data as Float32Array;
    for (let i = 0; i < audio.length; i++) if (!Number.isFinite(audio[i])) throw new Error('model produced non-finite audio');
    return new Float32Array(audio);
  }

  /** Audio of one planned piece; a piece the graph refuses as too long is read in its smaller pieces. */
  async speakPiece(piece: Piece, c: Controls): Promise<Float32Array[]> {
    try { return [await this.run(piece, c)]; } catch (error) {
      const parts = this.ts ? await this.ts.replan(piece.piece, piece.style, this.meta)
        : await this.ask('replan', piece.piece, piece.style, this.p.metaJson);
      if (!parts.length) throw error;
      const waves: Float32Array[] = [];
      for (const part of parts) waves.push(...await this.speakPiece(part, c));
      return waves;
    }
  }
}
