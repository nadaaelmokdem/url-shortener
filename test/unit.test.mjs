import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCode, validateAlias, isValidCode } from '../src/lib/shortcode.mjs';
import { validateTargetUrl, validateExpiry } from '../src/lib/validate.mjs';
import { parseUserAgent, referrerHost } from '../src/lib/useragent.mjs';
import { checkRateLimit, windowKey } from '../src/lib/ratelimit.mjs';
import { aggregateClicks } from '../src/lib/stats.mjs';
import { clientIp, fromTrustedOrigin } from '../src/lib/http.mjs';

test('generateCode: length, alphabet, uniqueness', () => {
  const seen = new Set();
  for (let i = 0; i < 5000; i++) {
    const c = generateCode();
    assert.match(c, /^[0-9a-zA-Z]{7}$/);
    seen.add(c);
  }
  assert.equal(seen.size, 5000);
});

test('validateAlias rejects reserved and malformed', () => {
  assert.equal(validateAlias('my-link_1'), null);
  assert.ok(validateAlias('api'));
  assert.ok(validateAlias('ab'));
  assert.ok(validateAlias('has space'));
  assert.ok(isValidCode('abc1234'));
  assert.ok(!isValidCode('../etc'));
});

test('validateTargetUrl', () => {
  assert.equal(validateTargetUrl('https://example.com/a?b=1').url, 'https://example.com/a?b=1');
  for (const bad of ['', 'ftp://x.com', 'javascript:alert(1)', 'not a url', 'http://localhost/x',
    'http://127.0.0.1', 'http://10.1.2.3', 'http://192.168.0.1', 'http://169.254.169.254/latest',
    'http://[::1]/', 'https://user:pw@example.com', 'https://short.example.com/r/abc', 'https://x.com/' + 'a'.repeat(3000)]) {
    assert.ok(validateTargetUrl(bad, ['short.example.com']).error, `should reject ${bad.slice(0, 40)}`);
  }
});

test('validateExpiry', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(validateExpiry(undefined, now).expiresAt, undefined);
  assert.equal(validateExpiry('2026-02-01T00:00:00Z', now).expiresAt, Date.parse('2026-02-01T00:00:00Z') / 1000);
  assert.ok(validateExpiry('2025-01-01', now).error);
  assert.ok(validateExpiry('garbage', now).error);
  assert.ok(validateExpiry('2040-01-01', now).error);
});

test('parseUserAgent buckets', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
  assert.deepEqual(parseUserAgent(iphone), { device: 'mobile', browser: 'Safari', os: 'iOS', bot: false });
  const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
  assert.equal(parseUserAgent(chromeWin).browser, 'Chrome');
  assert.equal(parseUserAgent(chromeWin).device, 'desktop');
  assert.equal(parseUserAgent('Mozilla/5.0 ... Edg/120.0').browser, 'Edge');
  assert.equal(parseUserAgent('Googlebot/2.1').device, 'bot');
  assert.equal(parseUserAgent('k6/0.50').device, 'bot');
  assert.equal(referrerHost('https://www.twitter.com/x'), 'twitter.com');
  assert.equal(referrerHost(''), 'direct');
});

test('rate limiter: fixed window', async () => {
  const counts = new Map();
  const store = { async increment(k) { counts.set(k, (counts.get(k) || 0) + 1); return counts.get(k); } };
  const nowMs = 1_700_000_030_000;
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await checkRateLimit(store, { scope: 's', id: 'u', limit: 3, nowMs }));
  assert.deepEqual(results.map((r) => r.allowed), [true, true, true, false]);
  assert.equal(results[3].remaining, 0);
  assert.ok(results[3].retryAfter >= 1 && results[3].retryAfter <= 60);
  // next window resets
  const next = await checkRateLimit(store, { scope: 's', id: 'u', limit: 3, nowMs: nowMs + 60_000 });
  assert.equal(next.allowed, true);
  assert.notEqual(windowKey('s', 'u', 60, nowMs).key, windowKey('s', 'u', 60, nowMs + 60_000).key);
});

test('aggregateClicks', () => {
  const now = Date.parse('2026-03-10T12:00:00Z');
  const items = [
    { ts: now, country: 'US', referrer: 'twitter.com', device: 'mobile', browser: 'Safari', os: 'iOS', ipHash: 'a' },
    { ts: now - 86400_000, country: 'US', referrer: 'direct', device: 'desktop', browser: 'Chrome', os: 'Windows', ipHash: 'a' },
    { ts: now - 86400_000, country: 'DE', referrer: 'direct', device: 'bot', browser: 'bot', os: 'other', ipHash: 'b' },
  ];
  const s = aggregateClicks(items, { days: 7, nowMs: now });
  assert.equal(s.timeseries.length, 7);
  assert.equal(s.timeseries.at(-1).count, 1);
  assert.equal(s.timeseries.at(-2).count, 2);
  assert.deepEqual(s.countries[0], { key: 'US', count: 2 });
  assert.equal(s.uniqueVisitors, 2);
  assert.equal(s.botClicks, 1);
});

test('clientIp and origin verification', () => {
  assert.equal(clientIp({ headers: { 'cloudfront-viewer-address': '198.51.100.7:4433' } }), '198.51.100.7');
  assert.equal(clientIp({ headers: { 'cloudfront-viewer-address': '[2001:db8::1]:443' } }), '2001:db8::1');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }), '1.2.3.4');
  assert.equal(clientIp({ headers: {}, requestContext: { http: { sourceIp: '9.9.9.9' } } }), '9.9.9.9');
  assert.ok(fromTrustedOrigin({ headers: { 'x-origin-verify': 'abc' } }, 'abc'));
  assert.ok(!fromTrustedOrigin({ headers: { 'x-origin-verify': 'abd' } }, 'abc'));
  assert.ok(!fromTrustedOrigin({ headers: {} }, 'abc'));
});

test('validateTargetUrl blocks private-address bypasses found with SecLists-style probing', () => {
  for (const u of ['http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]', 'http://[0:0:0:0:0:ffff:10.0.0.1]',
    'http://localhost.', 'http://[::]', 'http://100.64.0.1', 'http://2130706433', 'http://0x7f000001']) {
    assert.ok(validateTargetUrl(u).error, `${u} should be blocked`);
  }
  for (const u of ['http://[::ffff:8.8.8.8]', 'https://100.128.0.1', 'https://example.com']) {
    assert.ok(validateTargetUrl(u).url, `${u} should be allowed`);
  }
});
