import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const API = 'http://127.0.0.1:4117';
const proxy = Object.fromEntries(
  ['/api', '/v1', '/docs', '/openapi.json'].map((path) => [path, { target: API }]),
);

/** Compresses once at build time and at the highest level, so the API only has to send the file. */
function precompress(): Plugin {
  return {
    name: 'precompress',
    apply: 'build',
    async writeBundle({ dir }) {
      if (dir === undefined) return;
      const names = (await readdir(join(dir, 'assets'))).filter((name) => /\.(js|css)$/.test(name));
      await Promise.all(
        names.map(async (name) => {
          const path = join(dir, 'assets', name);
          await writeFile(`${path}.br`, await promisify(brotliCompress)(await readFile(path)));
        }),
      );
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), precompress()],
  server: { port: 4107, strictPort: true, proxy },
  preview: { port: 4107, strictPort: true, proxy },
  // The CSP does not allow data: fonts, so small files must stay files.
  build: { assetsInlineLimit: 0, sourcemap: true },
});
