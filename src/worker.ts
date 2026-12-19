// Worker of voca.gottz.de: loads the parts once (cached in Cache Storage), then speaks piece by piece.
import { loadPyodide } from 'pyodide';
import ESpeak from 'espeak-ng/dist/espeak-ng.js';
import * as ort from 'onnxruntime-web/wasm';
import { Engine, type Piece } from './engine';

declare const self: any;
const BASE = new URL('./', self.location.href).href;
const CACHE = 'voca-v1';
let engine: Engine | null = null;
let assets: Record<string, string> = {};        // logical name -> file name with content hash
const cancelled = new Set<number>();
const post = (message: any, transfer: Transferable[] = []) => self.postMessage(message, transfer);

// The production route sends "application/wasm; charset=UTF-8"; streaming compilation takes only the bare type, and
// Pyodide fetches its own .wasm. So a .wasm response is handed on with the bare type.
const plainFetch = self.fetch.bind(self);
self.fetch = async (input: any, init?: any): Promise<Response> => {
  const response: Response = await plainFetch(input, init);
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (!response.ok || !new URL(url, BASE).pathname.endsWith('.wasm')) return response;
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: { 'Content-Type': 'application/wasm' } });
};

async function fetchCached(name: string): Promise<Response> {
  const url = BASE + assets[name];
  const cache = 'caches' in self ? await caches.open(CACHE) : null;
  let response = cache ? await cache.match(url) : undefined;
  if (!response) {
    response = await fetch(url);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    if (cache) await cache.put(url, response.clone()).catch(() => {});
  }
  return response;
}
// The route does not compress, so the large files are stored as .gz and unpacked here.
async function bytes(name: string): Promise<ArrayBuffer> {
  const response = await fetchCached(name);
  if (!assets[name].endsWith('.gz')) return response.arrayBuffer();
  return new Response(response.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
async function dropOld(): Promise<void> {
  if (!('caches' in self)) return;
  const cache = await caches.open(CACHE);
  const keep = new Set(Object.values(assets).map((file) => BASE + file));
  for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
}

// The text rules: "py" (tiny-voca-de's Python modules in Pyodide) or "ts" (their TypeScript translation, src/text).
async function init(front: 'py' | 'ts'): Promise<void> {
  const started = performance.now();
  assets = await (await fetch(BASE + 'assets.json', { cache: 'no-cache' })).json();
  const stages = front === 'ts' ? ['model', 'espeak', 'ort', 'text'] : ['model', 'espeak', 'ort', 'front', 'pyodide'];
  let done = 0;
  const step = (stage: string) => post({ type: 'progress', stage, done: ++done, total: stages.length });
  const [model, espeak, ortWasm, rules, metaJson] = await Promise.all([
    bytes('model').then((b) => (step('model'), b)),
    bytes('espeak').then((b) => (step('espeak'), b)),
    bytes('ort').then((b) => (step('ort'), b)),
    bytes(front === 'ts' ? 'text' : 'front').then((b) => (step(front === 'ts' ? 'text' : 'front'), b)),
    fetchCached('meta').then((r) => r.text()),
  ]);
  const threads = self.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmBinary = ortWasm;
  ort.env.wasm.wasmPaths = { mjs: BASE + assets['ort-mjs'] } as any;
  const [pyodide, espeakWasm, session] = await Promise.all([
    front === 'ts' ? null : loadPyodide({ indexURL: BASE + 'pyodide/' }).then((p: any) => (step('pyodide'), p)),
    WebAssembly.compile(espeak),
    ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
  ]);
  const parsed = JSON.parse(new TextDecoder().decode(rules));
  engine = front === 'ts'
    ? new Engine({ textTables: parsed, espeakFactory: ESpeak as any, espeakWasm, ort, session, metaJson })
    : new Engine({ pyodide, frontFiles: parsed, espeakFactory: ESpeak as any, espeakWasm, ort, session, metaJson });
  await engine.init();
  // One short run warms eSpeak and the graph, so the first request is not the slow one.
  for (const piece of await engine.plan('Hallo.', null)) await engine.speakPiece(piece, { voice: 0, speed: 1, pitchShift: 0, pitchRange: 1 });
  dropOld().catch(() => {});
  post({ type: 'ready', meta: engine.meta, threads, front: engine.textRules, ms: Math.round(performance.now() - started) });
}

// tiny-voca-de's lead_in.py: the silence before the first sound of an answer, less 100 ms.
function leadIn(x: Float32Array, rate: number): number {
  const frame = Math.max(1, Math.floor(rate * 0.005)), count = Math.floor(x.length / frame);
  if (!count) return 0;
  const rms = new Float64Array(count);
  let loudest = 0;
  for (let f = 0; f < count; f++) {
    let s = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) s += x[i] * x[i];
    rms[f] = Math.sqrt(s / frame);
    if (rms[f] > loudest) loudest = rms[f];
  }
  if (loudest <= 0) return 0;
  const floor = loudest * 10 ** (-45 / 20);
  let first = 0;
  while (first < count && !(rms[first] > floor)) first++;
  if (first === count) first = 0;
  return Math.max(0, first * frame - Math.floor(rate * 0.10));
}
function limit(x: Float32Array): Float32Array {
  let peak = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
  if (peak > 0.99) { const g = 0.99 / peak; for (let i = 0; i < x.length; i++) x[i] *= g; }
  return x;
}

async function speak(m: any): Promise<void> {
  if (!engine) throw new Error('not ready');
  const started = performance.now();
  const plan: Piece[] = await engine.plan(m.text, m.style || null);
  post({ type: 'plan', id: m.id, pieces: plan.length, ms: Math.round(performance.now() - started) });
  let index = 0, samples = 0;
  for (const piece of plan) {
    if (cancelled.has(m.id)) break;
    for (const raw of await engine.speakPiece(piece, { voice: m.voice, speed: m.speed, pitchShift: m.pitchShift, pitchRange: m.pitchRange })) {
      if (cancelled.has(m.id)) break;
      let wave = limit(raw);
      if (index === 0) wave = wave.slice(leadIn(wave, engine.meta.sample_rate));
      samples += wave.length;
      post({ type: 'audio', id: m.id, index: index++, style: piece.style, samples: wave, ms: Math.round(performance.now() - started) }, [wave.buffer]);
    }
  }
  post({ type: 'done', id: m.id, stopped: cancelled.delete(m.id), seconds: samples / engine.meta.sample_rate, ms: Math.round(performance.now() - started) });
}

let queue: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent) => {
  const m = event.data;
  if (m.type === 'stop') { cancelled.add(m.id); return; }
  queue = queue.then(() => (m.type === 'init' ? init(m.front === 'ts' ? 'ts' : 'py') : speak(m))).catch((error) => {
    post({ type: 'error', id: m.id ?? null, message: String(error?.message ?? error) });
  });
};
