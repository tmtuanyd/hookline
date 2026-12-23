import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Fails when what a visitor downloads grows past its budget. Sizes are gzip, in kilobytes. */
const dist = resolve(import.meta.dirname, '../apps/web/dist');
const assets = await readdir(resolve(dist, 'assets'));

async function gzipKb(name: string): Promise<number> {
  return gzipSync(await readFile(resolve(dist, 'assets', name))).length / 1_000;
}
const scripts = assets.filter((name) => name.endsWith('.js'));
const html = await readFile(resolve(dist, 'index.html'), 'utf8');

const initial = scripts.filter((name) => html.includes(name));
const sum = async (names: string[]): Promise<number> =>
  (await Promise.all(names.map(gzipKb))).reduce((total, size) => total + size, 0);

const budgets = [
  { name: 'JavaScript of the landing page', size: await sum(initial), limit: 120 },
  { name: 'JavaScript of the whole app', size: await sum(scripts), limit: 210 },
  { name: 'Styles', size: await sum(assets.filter((name) => name.endsWith('.css'))), limit: 25 },
];
for (const { name, size, limit } of budgets) {
  console.log(`${size > limit ? 'OVER' : 'ok  '} ${name}: ${size.toFixed(1)} kB of ${limit} kB`);
}
if (initial.length === 0) throw new Error('index.html names no script, so nothing was measured');
if (budgets.some(({ size, limit }) => size > limit)) process.exitCode = 1;
