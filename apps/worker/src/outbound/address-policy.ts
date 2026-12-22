import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

/**
 * Protection against server-side request forgery. Customers choose the URLs
 * that this service calls from inside our network, so every address must be
 * proven public before a connection is opened.
 */
export class BlockedAddressError extends Error {
  override readonly name = 'BlockedAddressError';
}

/**
 * Public addresses that are still cloud infrastructure. Every other metadata
 * address (169.254.169.254, fd00:ec2::254, 100.100.100.200) already falls in a
 * range that is not public.
 */
const BLOCKED_PUBLIC_ADDRESSES = new Set(['168.63.129.16']);

/**
 * Allows only globally routable unicast addresses. An allow-list, so a range
 * nobody thought of, such as NAT64 or 6to4 which can smuggle a private IPv4
 * address, is refused by default.
 */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  // `process` turns ::ffff:10.0.0.1 into 10.0.0.1 first.
  const parsed = ipaddr.process(address);
  return parsed.range() === 'unicast' && !BLOCKED_PUBLIC_ADDRESSES.has(parsed.toString());
}

/** Checks what can be checked without DNS. Returns the parsed URL. */
export function parseExternalUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:') throw new BlockedAddressError('Only https addresses are allowed');
  if (url.username !== '' || url.password !== '') {
    throw new BlockedAddressError('Addresses with a user name or password are not allowed');
  }
  // The URL parser has already normalised forms such as 0x7f.1 and 2130706433.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Node connects to a literal address without a lookup, so the lookup below never sees it.
  if (isIP(host) !== 0 && !isPublicAddress(host)) throw notPublic(host);
  return url;
}

export type Resolver = (
  hostname: string,
  options: LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/**
 * A DNS lookup for `net.connect` that refuses any answer containing an address
 * that is not public. The socket connects to exactly the addresses checked
 * here, so there is no second lookup for an attacker to answer differently
 * (DNS rebinding).
 */
export function createGuardedLookup(resolve: Resolver = dnsLookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) return void callback(error, '');
      const blocked = addresses.find(({ address }) => !isPublicAddress(address));
      if (blocked !== undefined) return void callback(notPublic(blocked.address), '');
      const [first] = addresses;
      if (first === undefined) return void callback(new Error(`No address found for ${hostname}`), '');
      if (options.all === true) return void callback(null, addresses);
      callback(null, first.address, first.family);
    });
  };
}

function notPublic(address: string): BlockedAddressError {
  return new BlockedAddressError(`${address} is not a public address`);
}
