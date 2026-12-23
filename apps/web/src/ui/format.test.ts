import { expect, it } from 'vitest';
import { formatDuration, formatPercent } from './format.ts';

it.each([
  [86.4, '86 ms'],
  [999.4, '999 ms'],
  [2_345, '2.3 s'],
  [4_010, '4 s'],
  [9_960, '10 s'],
  [41_000, '41 s'],
  [180_000, '3 min'],
  [7_200_000, '2 h'],
  [-5, '0 ms'],
])('formats %d ms', (ms, expected) => expect(formatDuration(ms)).toBe(expected));

it.each([
  [0, 0, '–'],
  [3, 3, '100%'],
  [9_999, 10_000, '99.9%'],
  [0, 4, '0.0%'],
  [659, 836, '78.8%'],
])('formats %d of %d', (part, total, expected) => expect(formatPercent(part, total)).toBe(expected));
