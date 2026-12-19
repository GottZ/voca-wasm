// The TypeScript text stage for Node tests: bundles src/text/front.ts into build/text.mjs and loads it with the tables.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export const ROOT = new URL('../..', import.meta.url).pathname;
export const META = JSON.parse(readFileSync(ROOT + '.work/release/tiny-voca-de.json', 'utf8'));
export const TABLES = JSON.parse(readFileSync(ROOT + 'src/text/tables.json', 'utf8'));

export async function loadText() {
  const outfile = ROOT + 'build/text.mjs';
  await build({ entryPoints: [ROOT + 'src/text/front.ts'], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile, logLevel: 'warning' });
  return import(pathToFileURL(outfile).href + '?' + Date.now());
}
