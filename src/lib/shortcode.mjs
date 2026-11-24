import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const CODE_LENGTH = 7; // 62^7 ≈ 3.5 trillion combinations
const ALIAS_RE = /^[A-Za-z0-9_-]{3,32}$/;

// Paths that would collide with the app itself.
const RESERVED = new Set(['api', 'r', 'admin', 'login', 'logout', 'callback', 'static', 'assets', 'health', 'index', 'config']);

/** Uniform random base62 code (rejection sampling avoids modulo bias). */
export function generateCode(length = CODE_LENGTH) {
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248) out += ALPHABET[b % 62]; // 248 = 62 * 4
      if (out.length === length) break;
    }
  }
  return out;
}

export function validateAlias(alias) {
  if (!ALIAS_RE.test(alias)) return 'Alias must be 3-32 characters: letters, digits, "-" or "_"';
  if (RESERVED.has(alias.toLowerCase())) return `Alias "${alias}" is reserved`;
  return null;
}

export function isValidCode(code) {
  return typeof code === 'string' && ALIAS_RE.test(code);
}
