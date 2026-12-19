// End to end in headless Chrome against a local server with the production headers:
//   node test/e2e.cjs URL OUTDIR        (URL with ?front=ts or ?front=py checks that those text rules run)
const fs = require('fs');
const { launch } = require('./lib/browser.cjs');
const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 900 });
    const errors = [], hosts = new Set(), sizes = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('response', async (r) => { if (r.status() >= 400) console.log('     HTTP', r.status(), r.url()); hosts.add(new URL(r.url()).host); const l = Number(r.headers()['content-length'] || 0); if (l) sizes.push(l); });
    const t0 = Date.now();
    await page.goto(url);
    await page.waitForFunction(() => document.body.dataset.ready === '1' || document.body.dataset.error, { timeout: 180000 });
    const status = await page.$eval('#status', (e) => e.textContent);
    check('ready', await page.evaluate(() => document.body.dataset.ready === '1'), `${Date.now() - t0} ms; ${status}`);
    check('crossOriginIsolated', await page.evaluate(() => self.crossOriginIsolated));
    const front = await page.evaluate(() => document.body.dataset.front);
    const wanted = new URL(url).searchParams.get('front');
    check('text rules', !wanted || front === wanted, `${front}${wanted ? ' (asked ' + wanted + ')' : ''}`);
    check('one host', hosts.size === 1, [...hosts].join(','));
    console.log('     geladen', (sizes.reduce((a, b) => a + b, 0) / 1e6).toFixed(1), 'MB in', sizes.length, 'Antworten');
    await page.screenshot({ path: `${out}/1-ready.png`, fullPage: true });
    const speak = async (text, style, voice) => {
      await page.$eval('#text', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, text);
      if (style) await page.select('#style', style);
      if (voice) await page.select('#voice', voice);
      await page.evaluate(() => { delete document.body.dataset.done; });
      await page.click('#speak');
      await page.waitForFunction(() => document.body.dataset.done || document.body.dataset.error, { timeout: 120000 });
      return JSON.parse(await page.evaluate(() => document.body.dataset.done || '{}'));
    };
    const a = await speak('Das Update kommt nach dem Meeting um 14:30 Uhr, und das Feedback zum neuen Design war echt nice!', null, null);
    check('speak', a.seconds > 3 && a.seconds < 9, JSON.stringify(a));
    const b = await speak('[begeistert] Oh wow, schau dir das an! Wir haben es tatsächlich geschafft! Und jetzt noch ein dritter Satz, damit es drei Stücke sind.', 'warm', '1');
    check('speak, voice DE-M, three sentences', b.seconds > 4, JSON.stringify(b));
    const save = await page.$eval('#save', (e) => e.getAttribute('href'));
    check('wav link', !!save && save.startsWith('blob:'));
    check('wav download name', (await page.$eval('#save', (e) => e.getAttribute('download'))) === 'voca.wav' && !(await page.$eval('#save', (e) => e.hidden)));
    await page.screenshot({ path: `${out}/2-done.png`, fullPage: true });
    check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | ').slice(0, 400));
    // second visit: from the browser's cache
    const page2 = await browser.newPage(); let net = 0;
    page2.on('response', (r) => { if (/\.gz$/.test(new URL(r.url()).pathname) && !r.fromCache()) net += Number(r.headers()['content-length'] || 0); });
    const t1 = Date.now();
    await page2.goto(url);
    await page2.waitForFunction(() => document.body.dataset.ready === '1' || document.body.dataset.error, { timeout: 180000 });
    check('second visit ready', await page2.evaluate(() => document.body.dataset.ready === '1'), `${Date.now() - t1} ms, .gz aus dem Netz ${(net / 1e6).toFixed(1)} MB`);
  } catch (e) { failed++; console.log('FAIL', String(e).slice(0, 500)); } finally { await cleanup(); }
  process.exit(failed ? 1 : 0);
})();
