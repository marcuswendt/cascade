import { createHash } from 'node:crypto';

/**
 * Hex digest of text or bytes: the one spelling of `createHash(…).update(…).digest('hex')`.
 * `length` keeps the first characters. Names files and keys, never a secret.
 */
export function digestHex(data: string | Uint8Array, algorithm: 'sha256' | 'sha1' = 'sha256', length?: number): string {
  const hex = createHash(algorithm).update(data).digest('hex');
  return length === undefined ? hex : hex.slice(0, length);
}
