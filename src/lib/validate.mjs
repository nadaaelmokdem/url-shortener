import { isIP } from 'node:net';

export const MAX_URL_LENGTH = 2048;

function isPrivateV4(h) {
  const [a, b] = h.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127); // carrier-grade NAT (RFC 6598)
}

function isPrivateHost(host) {
  // "localhost." (trailing dot) is the same host as "localhost"
  const h = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  const v = isIP(h);
  if (v === 4) return isPrivateV4(h);
  if (v === 6) {
    if (h === '::' || h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
    // IPv4-mapped IPv6 (::ffff:7f00:1 is 127.0.0.1): check the embedded IPv4 address
    const m = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (m) {
      const hi = parseInt(m[1], 16); const lo = parseInt(m[2], 16);
      return isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const dotted = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return isPrivateV4(dotted[1]);
  }
  return false;
}

/**
 * Validates a destination URL. Returns { url } (normalised) or { error }.
 * `selfHosts` are our own hostnames, blocked to prevent redirect loops.
 */
export function validateTargetUrl(input, selfHosts = []) {
  if (typeof input !== 'string' || !input.trim()) return { error: 'url is required' };
  const raw = input.trim();
  if (raw.length > MAX_URL_LENGTH) return { error: `url must be at most ${MAX_URL_LENGTH} characters` };
  let u;
  try { u = new URL(raw); } catch { return { error: 'url is not a valid absolute URL' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'only http and https URLs are allowed' };
  if (u.username || u.password) return { error: 'URLs with embedded credentials are not allowed' };
  if (isPrivateHost(u.hostname)) return { error: 'private or local addresses are not allowed' };
  if (selfHosts.map((s) => s.toLowerCase()).includes(u.hostname.toLowerCase())) {
    return { error: 'cannot shorten a link to this service' };
  }
  return { url: u.toString() };
}

/** Accepts ISO date or omitted. Returns { expiresAt } (epoch seconds | undefined) or { error }. */
export function validateExpiry(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return { expiresAt: undefined };
  const t = Date.parse(value);
  if (Number.isNaN(t)) return { error: 'expiresAt must be an ISO-8601 date' };
  if (t <= now) return { error: 'expiresAt must be in the future' };
  if (t > now + 5 * 365 * 86400_000) return { error: 'expiresAt must be within 5 years' };
  return { expiresAt: Math.floor(t / 1000) };
}
