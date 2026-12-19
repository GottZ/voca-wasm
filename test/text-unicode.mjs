// Python's character semantics in the text stage against Python itself, for every code point (Node).
//   node test/text-unicode.mjs EXPECT_DIR      (EXPECT_DIR from test/unicode_expect.py)
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { checkUnicode } from './lib/unicode-check.mjs';
import { ROOT, TABLES } from './lib/text.mjs';
const dir = process.argv[2];
const outfile = ROOT + 'build/unicode-mod.mjs';
await build({ stdin: { contents: "export { PyUnicode } from './unicode'; export { PyRe } from './pyre';", resolveDir: ROOT + 'src/text', loader: 'ts' },
  bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile, logLevel: 'warning' });
const mod = await import(pathToFileURL(outfile).href);
const r = checkUnicode(mod, TABLES, new Uint8Array(readFileSync(dir + '/flags.bin')), JSON.parse(readFileSync(dir + '/strings.json', 'utf8')));
console.log(`node ${process.version} (Unicode ${process.versions.unicode}): ${r.summary}`);
process.exit(r.errors ? 1 : 0);
