// test/lib/unicode-check.mjs in headless Chrome: the page's JavaScript engine (V8 regexes, ICU's normalize and case
// mappings of this Chrome) against Python, for every code point.
//   node test/text-unicode-chrome.cjs EXPECT_DIR [STRIDE] [CASE_SAMPLE]
// Normalization and case mappings (the engine's ICU) are checked for every code point; with STRIDE and CASE_SAMPLE
// the pattern checks (V8 as in Node, where test/text-unicode.mjs checks them all) on a part of the code points.
const fs = require('fs');
const { launch } = require('./lib/browser.cjs');
const ROOT = __dirname + '/..';
(async () => {
  const esbuild = require(ROOT + '/node_modules/esbuild');
  const check = fs.readFileSync(ROOT + '/test/lib/unicode-check.mjs', 'utf8').replace('export function checkUnicode', 'function checkUnicode');
  const bundle = esbuild.buildSync({ stdin: { contents: "export { PyUnicode } from './unicode'; export { PyRe } from './pyre';", resolveDir: ROOT + '/src/text', loader: 'ts' },
    bundle: true, format: 'iife', globalName: 'TextMod', target: 'es2022', write: false }).outputFiles[0].text;
  const dir = process.argv[2];
  const flags = fs.readFileSync(dir + '/flags.bin').toString('base64');
  const strings = fs.readFileSync(dir + '/strings.json', 'utf8');
  const tables = fs.readFileSync(ROOT + '/src/text/tables.json', 'utf8');
  const { browser, cleanup } = await launch({ protocolTimeout: 3600000 });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><title>unicode</title>');
    await page.addScriptTag({ content: bundle + '\n' + check + '\nwindow.checkUnicode = checkUnicode;' });
    const opts = { stride: Number(process.argv[3] ?? 1), caseSample: Number(process.argv[4] ?? 0) || undefined };
    const r = await page.evaluate((flags64, stringsJson, tablesJson, o) => {
      const bin = Uint8Array.from(atob(flags64), (c) => c.charCodeAt(0));
      const lines = [];
      const res = window.checkUnicode(window.TextMod, JSON.parse(tablesJson), bin, JSON.parse(stringsJson), (l) => lines.push(l), o);
      return { summary: res.summary, errors: res.errors, lines };
    }, flags, strings, tables, opts);
    for (const l of r.lines.slice(0, 30)) console.log(l);
    console.log(`${await browser.version()}: ${r.summary}`);
    process.exitCode = r.errors ? 1 : 0;
  } finally { await cleanup(); }
})().catch((e) => { console.error(e); process.exit(1); });
