// Page of voca.gottz.de: controls, streaming playback of the pieces as the worker makes them, WAV download.
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = $<HTMLTextAreaElement>('text'), voice = $<HTMLSelectElement>('voice'), style = $<HTMLSelectElement>('style');
const speed = $<HTMLInputElement>('speed'), pitch = $<HTMLInputElement>('pitch'), range = $<HTMLInputElement>('range');
const speakButton = $<HTMLButtonElement>('speak'), stopButton = $<HTMLButtonElement>('stop'), save = $<HTMLAnchorElement>('save');
const status = $<HTMLParagraphElement>('status'), bar = $<HTMLProgressElement>('bar');
const STYLE_NAMES: Record<string, string> = {
  neutral: 'neutral', warm: 'warm', happy: 'fröhlich', excited: 'begeistert', amused: 'amüsiert', empathetic: 'einfühlsam',
  sad: 'traurig', surprised: 'überrascht', thinking: 'nachdenklich', serious: 'seriös', whisper: 'flüsternd', annoyed: 'genervt',
};
const STAGES: Record<string, string> = { model: 'Sprachmodell', espeak: 'Lautumschrift (eSpeak NG)', ort: 'Rechenkern', front: 'Textregeln', pyodide: 'Python-Laufzeit', text: 'Textregeln' };
// The text rules: tiny-voca-de's Python modules in Pyodide ("py") or their TypeScript translation ("ts"). The build
// sets the default (VOCA_FRONT); ?front=ts or ?front=py chooses for one visit.
declare const VOCA_FRONT: string;
const asked = new URLSearchParams(location.search).get('front');
const FRONT = asked === 'ts' || asked === 'py' ? asked : VOCA_FRONT === 'ts' ? 'ts' : 'py';
$('rules-py').hidden = FRONT !== 'py';
$('rules-ts').hidden = FRONT !== 'ts';
$('asset-mb').textContent = $('asset-mb').dataset[FRONT] ?? '';
const EXAMPLES = [
  'Hallo! Ich bin ein kleines deutsches Sprachmodell und laufe komplett in deinem Browser.',
  'Das Update kommt nach dem Meeting um 14:30 Uhr, und das Feedback zum neuen Design war echt nice!',
  '[begeistert] Oh wow, schau dir das an! Wir haben es tatsächlich geschafft!',
  '[warm] [puh] Endlich geschafft, alles läuft wieder stabil.',
  'Am 3. Mai 2026 kostet das Ticket 49,90 € statt 1.250 Euro.',
];

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let ready = false, rate = 24000, current = 0, running = false;
let context: AudioContext | null = null, nextTime = 0, sources: AudioBufferSourceNode[] = [], chunks: Float32Array<ArrayBuffer>[] = [];
let firstAt = 0, startedAt = 0, saveUrl = '';

const say = (message: string) => { status.textContent = message; };
function controls(): void {
  speakButton.disabled = !ready || running || !text.value.trim();
  stopButton.disabled = !running;
}
for (const input of [speed, pitch, range]) {
  const show = () => { $(input.id + '-value').textContent = input.id === 'pitch' ? `${Number(input.value) > 0 ? '+' : ''}${input.value} Halbtöne` : `${Number(input.value).toFixed(2)}×`; };
  input.addEventListener('input', show); show();
}
text.addEventListener('input', controls);
const examples = $<HTMLDivElement>('examples');
EXAMPLES.forEach((example, i) => {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'chip'; button.textContent = `Beispiel ${i + 1}`; button.title = example;
  button.addEventListener('click', () => { text.value = example; controls(); text.focus(); });
  examples.append(button);
});

function wav(samples: Float32Array, sampleRate: number): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  return new Blob([view], { type: 'audio/wav' });
}
function silence(): void {
  for (const source of sources) { try { source.stop(); } catch { /* already ended */ } }
  sources = [];
}

speakButton.addEventListener('click', () => {
  context ??= new AudioContext();
  void context.resume();
  silence(); chunks = []; firstAt = 0; startedAt = performance.now(); nextTime = 0;
  save.hidden = true; if (saveUrl) URL.revokeObjectURL(saveUrl);
  running = true; controls(); say('Liest den Text …');
  worker.postMessage({ type: 'speak', id: ++current, text: text.value, voice: Number(voice.value), style: style.value,
    speed: Number(speed.value), pitchShift: Number(pitch.value) * 0.0578, pitchRange: Number(range.value) });
});
stopButton.addEventListener('click', () => {
  worker.postMessage({ type: 'stop', id: current });
  silence(); say('Angehalten.');
});

worker.onmessage = (event: MessageEvent) => {
  const m = event.data;
  if (m.type === 'progress') { bar.max = m.total; bar.value = m.done; say(`Lädt: ${STAGES[m.stage] ?? m.stage} (${m.done} von ${m.total}) …`); return; }
  if (m.type === 'ready') {
    ready = true; rate = m.meta.sample_rate; bar.hidden = true;
    m.meta.voices.forEach((name: string, i: number) => voice.add(new Option(name === 'DE-F' ? 'DE-F (weiblich)' : name === 'DE-M' ? 'DE-M (männlich)' : name, String(i))));
    m.meta.styles.forEach((name: string) => style.add(new Option(STYLE_NAMES[name] ?? name, name)));
    say(`Bereit nach ${(m.ms / 1000).toFixed(1)} s (${m.threads} ${m.threads === 1 ? 'Thread' : 'Threads'}). Alles rechnet in diesem Browser, kein Text verlässt das Gerät.`);
    document.body.dataset.front = m.front;
    document.body.dataset.readyMs = String(m.ms);
    document.body.dataset.ready = '1';
    controls(); return;
  }
  if (m.type === 'error') { running = false; controls(); say(`Fehler: ${m.message}`); document.body.dataset.error = m.message; return; }
  if (m.id !== current) return;
  if (m.type === 'audio' && context) {
    const samples = new Float32Array(m.samples as ArrayBuffer | Float32Array);
    chunks.push(samples);
    if (!firstAt) firstAt = performance.now() - startedAt;
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(context.destination);
    nextTime = Math.max(nextTime, context.currentTime + 0.03);
    source.start(nextTime); nextTime += buffer.duration; sources.push(source);
    say(`Spricht … (erster Ton nach ${Math.round(firstAt)} ms)`);
  }
  if (m.type === 'done') {
    running = false; controls();
    const total = chunks.reduce((n, c) => n + c.length, 0);
    if (total) {
      const all = new Float32Array(total); let at = 0;
      for (const c of chunks) { all.set(c, at); at += c.length; }
      saveUrl = URL.createObjectURL(wav(all, rate)); save.href = saveUrl; save.hidden = false;
    }
    const factor = m.ms > 0 ? m.seconds / (m.ms / 1000) : 0;
    document.body.dataset.done = JSON.stringify({ seconds: m.seconds, ms: m.ms, first: Math.round(firstAt), stopped: m.stopped });
    say(m.stopped ? 'Angehalten.' : total ? `${m.seconds.toFixed(1)} s Ton in ${(m.ms / 1000).toFixed(2)} s gerechnet (${factor.toFixed(0)}-fach Echtzeit), erster Ton nach ${Math.round(firstAt)} ms.` : 'In diesem Text ist nichts Aussprechbares.');
  }
};
worker.onerror = (event) => { say(`Fehler im Worker: ${event.message}`); document.body.dataset.error = event.message; };
text.value = EXAMPLES[0];
controls(); say('Lädt …');
worker.postMessage({ type: 'init', front: FRONT });
