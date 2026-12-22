/**
 * Signing and verification as described by Standard Webhooks
 * (https://www.standardwebhooks.com). Built on Web Crypto, so the same code
 * runs in Node, Deno, Bun, browsers and edge runtimes.
 */

const SECRET_PREFIX = 'whsec_';
const SIGNATURE_VERSION = 'v1';
const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

export type WebhookHeaders = {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
};

export type VerificationFailure = 'missing_header' | 'invalid_timestamp' | 'too_old' | 'too_new' | 'no_match';

export class WebhookVerificationError extends Error {
  override readonly name = 'WebhookVerificationError';
  constructor(
    readonly reason: VerificationFailure,
    message: string,
  ) {
    super(message);
  }
}

/** Creates the three headers for one delivery attempt, with one signature per secret. */
export async function sign(options: {
  id: string;
  timestamp: Date;
  body: string;
  /** More than one while a rotation overlaps, so receivers can switch at any moment. */
  secrets: readonly [string, ...string[]];
}): Promise<WebhookHeaders> {
  const seconds = Math.floor(options.timestamp.getTime() / 1000).toString();
  const content = signedContent(options.id, seconds, options.body);
  const signatures = await Promise.all(
    options.secrets.map(async (secret) => {
      const key = await importKey(secret, 'sign');
      const signature = await crypto.subtle.sign('HMAC', key, content);
      return `${SIGNATURE_VERSION},${toBase64(new Uint8Array(signature))}`;
    }),
  );
  return {
    'webhook-id': options.id,
    'webhook-timestamp': seconds,
    'webhook-signature': signatures.join(' '),
  };
}

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

/**
 * Checks a webhook and returns its parsed body. Throws WebhookVerificationError
 * if it cannot be trusted.
 *
 * Pass the raw request body. Parsing and re-serialising it changes the bytes
 * and makes a genuine signature fail.
 */
export async function verify(options: {
  headers: HeaderSource;
  body: string;
  secret: string;
  toleranceSeconds?: number;
  now?: Date;
}): Promise<unknown> {
  const id = requireHeader(options.headers, 'webhook-id');
  const timestamp = requireHeader(options.headers, 'webhook-timestamp');
  const signatureHeader = requireHeader(options.headers, 'webhook-signature');

  checkTimestamp(timestamp, options.now ?? new Date(), options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS);

  const key = await importKey(options.secret, 'verify');
  const content = signedContent(id, timestamp, options.body);
  for (const signature of parseSignatures(signatureHeader)) {
    // subtle.verify compares in constant time.
    if (await crypto.subtle.verify('HMAC', key, signature, content)) return JSON.parse(options.body);
  }
  throw new WebhookVerificationError('no_match', 'No signature matches this body and secret');
}

export function generateSecret(): string {
  return SECRET_PREFIX + toBase64(crypto.getRandomValues(new Uint8Array(32)));
}

function checkTimestamp(value: string, now: Date, toleranceSeconds: number): void {
  if (!/^\d+$/.test(value)) {
    throw new WebhookVerificationError('invalid_timestamp', 'webhook-timestamp is not a number of seconds');
  }
  const ageSeconds = now.getTime() / 1000 - Number(value);
  if (ageSeconds > toleranceSeconds) {
    throw new WebhookVerificationError('too_old', 'The webhook was signed too long ago');
  }
  if (ageSeconds < -toleranceSeconds) {
    throw new WebhookVerificationError('too_new', 'The webhook timestamp is in the future');
  }
}

function requireHeader(headers: HeaderSource, name: string): string {
  const value = headers instanceof Headers ? headers.get(name) : headers[name];
  if (typeof value !== 'string' || value === '') {
    throw new WebhookVerificationError('missing_header', `The ${name} header is missing`);
  }
  return value;
}

/** The header is a space-separated list of `version,base64`. Versions we do not know are skipped. */
function parseSignatures(header: string): Uint8Array<ArrayBuffer>[] {
  return header.split(' ').flatMap((entry) => {
    const [version, encoded] = entry.split(',');
    if (version !== SIGNATURE_VERSION || encoded === undefined) return [];
    const bytes = fromBase64(encoded);
    return bytes === null ? [] : [bytes];
  });
}

function signedContent(id: string, timestamp: string, body: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${id}.${timestamp}.${body}`);
}

function importKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  const bytes = fromBase64(encoded);
  if (bytes === null || bytes.length < 24) {
    throw new TypeError('A signing secret is "whsec_" followed by at least 24 base64-encoded bytes');
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}
