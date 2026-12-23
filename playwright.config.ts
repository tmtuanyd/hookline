import { defineConfig, devices } from '@playwright/test';

/** Runs against the production build with a real database, queue and worker. */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  forbidOnly: process.env['CI'] !== undefined,
  use: { baseURL: 'http://localhost:4117', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
  webServer: {
    command: 'npm start',
    url: 'http://localhost:4117/readyz',
    reuseExistingServer: true,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 30_000 },
  },
});
