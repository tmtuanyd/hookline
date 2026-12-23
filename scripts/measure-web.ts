/// <reference lib="dom" />
import { chromium, type CDPSession, type Page } from '@playwright/test';

/**
 * Measures the production build that `npm start` serves. The page load runs on
 * a simulated mid-range phone: CPU four times slower, 1.6 Mbit/s, 150 ms.
 */
const BASE = 'http://localhost:4117';
const RUNS = 5;

type Vitals = { lcpMs: number; cls: number; blockedMs: number };
declare global {
  interface Window {
    vitals: Vitals;
  }
}
type LayoutShift = PerformanceEntry & { value: number; hadRecentInput: boolean };

/** Runs in the page before any of its scripts. */
function observeVitals(): void {
  window.vitals = { lcpMs: 0, cls: 0, blockedMs: 0 };
  const observe = (type: string, onEntry: (entry: PerformanceEntry) => void): void => {
    new PerformanceObserver((list) => list.getEntries().forEach(onEntry)).observe({ type, buffered: true });
  };
  observe('largest-contentful-paint', (entry) => (window.vitals.lcpMs = entry.startTime));
  observe('layout-shift', (entry) => {
    const shift = entry as LayoutShift;
    if (!shift.hadRecentInput) window.vitals.cls += shift.value;
  });
  observe('longtask', (entry) => (window.vitals.blockedMs += Math.max(0, entry.duration - 50)));
}

async function slowDown(page: Page): Promise<CDPSession> {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: 1_600_000 / 8,
    uploadThroughput: 750_000 / 8,
  });
  return session;
}

const median = (values: number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const browser = await chromium.launch();
try {
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const setup = await browser.newContext(phone);
  const first = await setup.newPage();
  await first.goto(BASE);
  await first.getByRole('button', { name: 'Open a live workspace' }).click();
  await first.waitForURL('**/app');
  const storageState = await setup.storageState();
  await setup.close();

  for (const path of ['/', '/app', '/app/deliveries']) {
    const runs: Vitals[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const context = await browser.newContext({ ...phone, storageState });
      const page = await context.newPage();
      await page.addInitScript(observeVitals);
      await slowDown(page);
      await page.goto(BASE + path);
      await page.waitForTimeout(6_000);
      runs.push(await page.evaluate(() => window.vitals));
      await context.close();
    }
    console.log(path, {
      lcpMs: Math.round(median(runs.map((run) => run.lcpMs))),
      cls: Number(median(runs.map((run) => run.cls)).toFixed(3)),
      blockedMs: Math.round(median(runs.map((run) => run.blockedMs))),
    });
  }

  // What the live board costs while it runs: main thread time over ten seconds, without throttling.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState });
  const page = await context.newPage();
  await page.goto(`${BASE}/app`);
  await page.waitForTimeout(3_000);
  const session = await context.newCDPSession(page);
  await session.send('Performance.enable');
  const busySeconds = async (): Promise<number> => {
    const { metrics } = await session.send('Performance.getMetrics');
    return metrics.find((metric) => metric.name === 'TaskDuration')?.value ?? 0;
  };
  const before = await busySeconds();
  await page.waitForTimeout(10_000);
  console.log('live board', {
    mainThreadBusyPercent: Number((((await busySeconds()) - before) * 10).toFixed(1)),
  });
  await context.close();
} finally {
  await browser.close();
}
