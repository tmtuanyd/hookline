import { describe, expect, it } from 'vitest';
import { toJsonLines, visibleLines, type JsonLine } from './json-lines.ts';

const print = (lines: JsonLine[] | null): string =>
  (lines ?? [])
    .map((line) => '  '.repeat(line.indent) + line.tokens.map((token) => token.text).join(''))
    .join('\n');

const value = {
  id: 'a"b',
  n: -1.5,
  ok: true,
  none: null,
  empty: {},
  list: [1, { deep: [] }],
  'odd key': '\n',
};

describe('toJsonLines', () => {
  it('prints exactly like JSON.stringify', () => {
    expect(print(toJsonLines(JSON.stringify(value)))).toBe(JSON.stringify(value, null, 2));
    expect(print(toJsonLines('"text"'))).toBe('"text"');
  });
  it('leaves other text alone', () => {
    expect(toJsonLines('<html>')).toBeNull();
    expect(toJsonLines('')).toBeNull();
  });
});

it('folds an object without hiding what follows it', () => {
  const lines = toJsonLines('{"a":{"b":1,"c":2},"d":3}') ?? [];
  const visible = visibleLines(lines, new Set([1]));
  expect(visible).toEqual([0, 1, 5, 6]);
  expect(lines[1]?.summary).toBe('2 fields },');
});
