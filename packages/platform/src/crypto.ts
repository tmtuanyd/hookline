import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * For tokens we generate ourselves (API keys, sessions). They carry 256 random
 * bits, so there is nothing to guess and a slow password hash would only add
 * latency to every request.
 */
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function newToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Encrypts signing secrets at rest with AES-256-GCM. Layout: iv, tag, ciphertext. */
export class SecretBox {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The encryption key must be 32 bytes');
    this.#key = key;
  }

  /** `boundTo` is authenticated but not stored, so a ciphertext copied to another row will not open. */
  seal(plain: string, boundTo: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(Buffer.from(boundTo));
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }

  open(sealed: Buffer, boundTo: string): string {
    const decipher = createDecipheriv('aes-256-gcm', this.#key, sealed.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(boundTo));
    decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES), undefined, 'utf8') + decipher.final('utf8');
  }
}
