// Load figures of a build in headless Chrome for each kind of text rules (py: Pyodide, ts: TypeScript):
//   - time from navigation until ready (models, runtimes and text rules loaded and warmed), empty cache and again
//     with the cache of the first visit; the worker's own figure beside it,
//   - bytes over the wire (page and worker, CDP encodedDataLength) and requests,
//   - memory of the page with its worker (performance.measureUserAgentSpecificMemory) after two texts,
//   - plan and first audio of two texts.
//   node test/measure.cjs BASE_URL OUT.json [RUNS]
const fs = require('fs');
const os = require('os');
const { launch, watch } = require('/root/kartoffel-wasm/test/lib/browser.cjs');
const [base, outFile, runsArg = '3'] = process.argv.slice(2);
const TEXTS = [
  'Das Update kommt nach dem Meeting um 14:30 Uhr, und das Feedback zum neuen Design war echt nice!',
  'Am 3. Mai 2026 kostet das Ticket 49,90 € statt 1.250 Euro. [begeistert] Wir haben es tatsächlich geschafft!',
];

async function visit(browser, url) {
  const page = await browser.newPage();
  const state = await watch(page);
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction(() => document.body.dataset.ready === '1' || document.body.dataset.error, { timeout: 180000 });
  const readyMs = Date.now() - t0;
  const info = await page.evaluate(() => ({ front: document.body.dataset.front, workerMs: Number(document.body.dataset.readyMs), error: document.body.dataset.error || null }));
  return { page, state, readyMs, ...info };
}

async function speak(page, text) {
  await page.$eval('#text', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, text);
  await page.evaluate(() => { delete document.body.dataset.done; });
  await page.click('#speak');
  await page.waitForFunction(() => document.body.dataset.done || document.body.dataset.error, { timeout: 120000 });
  return JSON.parse(await page.evaluate(() => document.body.dataset.done || '{}'));
}

(async () => {
  const out = { base, cpu: os.cpus()[0].model, logicalCores: os.cpus().length, runs: {} };
  for (const front of ['py', 'ts']) {
    out.runs[front] = [];
    for (let run = 0; run < Number(runsArg); run++) {
      const { browser, cleanup } = await launch();
      out.chrome = await browser.version();
      try {
        const cold = await visit(browser, `${base}?front=${front}`);
        const said = [];
        for (const t of TEXTS) said.push(await speak(cold.page, t));
        let memory;
        try { memory = await cold.page.evaluate(async () => (await performance.measureUserAgentSpecificMemory()).bytes); } catch (e) { memory = `unavailable: ${e.message}`; }
        const r = { front: cold.front, error: cold.error, coldReadyMs: cold.readyMs, coldWorkerMs: cold.workerMs, bytes: cold.state.bytes,
          requests: cold.state.urls.length, hosts: [...cold.state.hosts], problems: cold.state.problems.slice(0, 5), memoryBytes: memory,
          first: said.map((d) => ({ seconds: d.seconds, ms: d.ms, firstAudioMs: d.first })) };
        await cold.page.close();
        const warm = await visit(browser, `${base}?front=${front}`);
        r.warmReadyMs = warm.readyMs; r.warmWorkerMs = warm.workerMs; r.warmBytes = warm.state.bytes;
        await warm.page.close();
        out.runs[front].push(r);
        console.log(front, run, JSON.stringify(r));
      } finally { await cleanup(); }
    }
  }
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  out.median = {};
  for (const [front, rs] of Object.entries(out.runs)) {
    out.median[front] = { coldReadyMs: med(rs.map((r) => r.coldReadyMs)), coldWorkerMs: med(rs.map((r) => r.coldWorkerMs)),
      warmReadyMs: med(rs.map((r) => r.warmReadyMs)), warmWorkerMs: med(rs.map((r) => r.warmWorkerMs)), bytes: med(rs.map((r) => r.bytes)),
      warmBytes: med(rs.map((r) => r.warmBytes)), memoryBytes: med(rs.map((r) => (typeof r.memoryBytes === 'number' ? r.memoryBytes : NaN))),
      firstAudioMs: med(rs.map((r) => r.first[0].firstAudioMs)), firstAudioMs2: med(rs.map((r) => r.first[1].firstAudioMs)) };
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.median, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
