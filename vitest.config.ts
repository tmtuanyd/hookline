import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        // Unit tests read the source of the other packages, so they need no build.
        resolve: { alias: { '@hookline/core': source('core'), '@hookline/sdk': source('sdk') } },
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}'],
        },
      },
      {
        // Integration tests run the compiled code, the same files production runs.
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/integration/support/global-setup.ts'],
          // They share one database and one receiver port.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});

function source(name: string): string {
  return new URL(`./packages/${name}/src/index.ts`, import.meta.url).pathname;
}
