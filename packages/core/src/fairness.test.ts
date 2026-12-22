import { expect, it } from 'vitest';
import { shareCapacity } from './fairness.js';

it.each([
  { capacity: 10, wanted: [100, 1, 2], granted: [7, 1, 2] },
  { capacity: 2, wanted: [5, 5, 5], granted: [1, 1, 0] },
  { capacity: 50, wanted: [3, 0, 4], granted: [3, 0, 4] },
  { capacity: 0, wanted: [3], granted: [0] },
  { capacity: 5, wanted: [], granted: [] },
])('shares $capacity between $wanted', ({ capacity, wanted, granted }) => {
  expect(shareCapacity(capacity, wanted)).toEqual(granted);
});
