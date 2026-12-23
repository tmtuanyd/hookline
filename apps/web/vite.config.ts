import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = 'http://127.0.0.1:4117';
const proxy = Object.fromEntries(
  ['/api', '/v1', '/docs', '/openapi.json'].map((path) => [path, { target: API }]),
);

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: { port: 4107, strictPort: true, proxy },
  preview: { port: 4107, strictPort: true, proxy },
  // The CSP does not allow data: fonts, so small files must stay files.
  build: { assetsInlineLimit: 0, sourcemap: true },
});
