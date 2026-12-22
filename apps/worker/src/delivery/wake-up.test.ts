import { expect, it } from 'vitest';
import { WakeUp } from './wake-up.js';

const elapsed = async (work: () => Promise<void>): Promise<number> => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

it('remembers a signal that arrives while nobody waits', async () => {
  const wakeUp = new WakeUp();
  wakeUp.wake();
  expect(await elapsed(() => wakeUp.wait(1_000))).toBeLessThan(100);
  // Once only.
  expect(await elapsed(() => wakeUp.wait(60))).toBeGreaterThan(50);
});

it('ends a wait that has started', async () => {
  const wakeUp = new WakeUp();
  setTimeout(() => wakeUp.wake(), 10);
  expect(await elapsed(() => wakeUp.wait(1_000))).toBeLessThan(200);
});
