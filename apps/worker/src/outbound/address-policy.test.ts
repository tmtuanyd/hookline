import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import {
  BlockedAddressError,
  createGuardedLookup,
  isPublicAddress,
  parseExternalUrl,
} from './address-policy.js';

describe('isPublicAddress', () => {
  it.each([
    ['loopback', '127.0.0.1'],
    ['loopback, other', '127.8.8.8'],
    ['private 10/8', '10.0.0.5'],
    ['private 172.16/12', '172.31.255.1'],
    ['private 192.168/16', '192.168.1.1'],
    ['link-local and AWS, GCP, Azure metadata', '169.254.169.254'],
    ['ECS task metadata', '169.254.170.2'],
    ['Alibaba metadata, carrier-grade NAT', '100.100.100.200'],
    ['Azure wire server', '168.63.129.16'],
    ['unspecified', '0.0.0.0'],
    ['broadcast', '255.255.255.255'],
    ['multicast', '224.0.0.1'],
    ['documentation', '203.0.113.7'],
    ['IPv6 loopback', '::1'],
    ['IPv6 unspecified', '::'],
    ['IPv6 link-local', 'fe80::1'],
    ['IPv6 unique local, AWS metadata', 'fd00:ec2::254'],
    ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
    ['IPv4-mapped metadata, hexadecimal', '::ffff:a9fe:a9fe'],
    ['NAT64 to a private address', '64:ff9b::a00:1'],
    ['6to4 to a private address', '2002:a00:1::'],
    ['Teredo', '2001::1'],
    ['not an address', 'localhost'],
  ])('refuses %s (%s)', (_, address) => expect(isPublicAddress(address)).toBe(false));

  it.each(['93.184.215.14', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (address) =>
    expect(isPublicAddress(address)).toBe(true),
  );
});

describe('parseExternalUrl', () => {
  it.each([
    'http://example.com',
    'ftp://example.com',
    'https://user:pass@example.com',
    'https://127.0.0.1/hook',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://0177.0.0.1/',
    'https://127.1/',
    'https://[::1]/',
    'https://[::ffff:169.254.169.254]/latest/meta-data',
  ])('refuses %s', (url) => expect(() => parseExternalUrl(url)).toThrow(BlockedAddressError));

  it('allows a normal address and leaves host names to the lookup', () => {
    expect(parseExternalUrl('https://hooks.example.com:8443/in').host).toBe('hooks.example.com:8443');
  });
});

describe('createGuardedLookup', () => {
  function resolveTo(...addresses: string[]): Promise<LookupAddress[]> {
    const answer = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    const lookup = createGuardedLookup((_, __, callback) => callback(null, answer));
    return new Promise((resolve, reject) =>
      lookup('hooks.example.com', { all: true }, (error, found) =>
        error === null ? resolve(found as LookupAddress[]) : reject(error),
      ),
    );
  }

  it('hands the checked addresses to the socket', async () => {
    await expect(resolveTo('93.184.215.14')).resolves.toEqual([{ address: '93.184.215.14', family: 4 }]);
  });
  it('refuses a public name that points inside', async () => {
    await expect(resolveTo('169.254.169.254')).rejects.toThrow(BlockedAddressError);
  });
  it('refuses a mixed answer, or the socket could fall back to the private address', async () => {
    await expect(resolveTo('93.184.215.14', '10.0.0.1')).rejects.toThrow(BlockedAddressError);
  });
});
