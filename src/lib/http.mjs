import { timingSafeEqual } from 'node:crypto';

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', ...SECURITY_HEADERS, ...headers },
    body: JSON.stringify(body),
  };
}

export const error = (statusCode, message, headers) => json(statusCode, { error: message }, headers);

export function header(event, name) {
  const h = event.headers || {};
  return h[name] ?? h[name.toLowerCase()];
}

/** Real client IP: CloudFront viewer address → X-Forwarded-For → API Gateway source IP. */
export function clientIp(event) {
  const viewer = header(event, 'cloudfront-viewer-address');
  if (viewer) return viewer.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const xff = header(event, 'x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return event.requestContext?.http?.sourceIp || 'unknown';
}

/**
 * Requests must arrive through CloudFront, which adds a secret header.
 * Direct calls to the execute-api URL are rejected (bypassing WAF/CDN is not allowed).
 */
export function fromTrustedOrigin(event, secret) {
  if (!secret) return true; // not configured (local tests)
  const got = header(event, 'x-origin-verify') || '';
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  if (raw.length > 8192) throw new Error('body too large');
  return JSON.parse(raw);
}
