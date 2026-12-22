import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export type IdPrefix = 'ws' | 'key' | 'ep' | 'sec' | 'evt' | 'dlv';

/** A prefixed ULID: 48 bits of time and 80 random bits, so ids sort by creation time. */
export function newId(prefix: IdPrefix, at: number = Date.now()): string {
  let time = '';
  for (let rest = at, i = 0; i < 10; i += 1) {
    time = ALPHABET.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  let random = '';
  for (const byte of randomBytes(16)) random += ALPHABET.charAt(byte & 31);
  return `${prefix}_${time}${random}`;
}
