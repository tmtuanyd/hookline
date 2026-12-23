import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { SecretBox } from './crypto.ts';

const box = new SecretBox(randomBytes(32));

it('opens what it sealed and never seals the same way twice', () => {
  const sealed = box.seal('whsec_a', 'ep_1');
  expect(box.open(sealed, 'ep_1')).toBe('whsec_a');
  expect(box.seal('whsec_a', 'ep_1')).not.toEqual(sealed);
});

it('refuses a secret that was copied to another endpoint, changed, or sealed with another key', () => {
  const sealed = box.seal('whsec_a', 'ep_1');
  expect(() => box.open(sealed, 'ep_2')).toThrow();
  const changed = Buffer.from(sealed);
  changed.writeUInt8(changed.readUInt8(changed.length - 1) ^ 1, changed.length - 1);
  expect(() => box.open(changed, 'ep_1')).toThrow();
  expect(() => new SecretBox(randomBytes(32)).open(sealed, 'ep_1')).toThrow();
});
