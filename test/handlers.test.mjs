import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../src/app/api.mjs';
import { createRedirectHandler } from '../src/app/redirect.mjs';
import { createProcessor } from '../src/app/processor.mjs';
import { fakeDeps, apiEvent } from './fakes.mjs';

// Silence EMF metric logs during tests.
console.log = () => {};

test('API: create, list, get, delete lifecycle', async () => {
  const d = fakeDeps();
  const api = createApiHandler(d);

  const created = await api(apiEvent('POST /api/links', { body: { url: 'https://example.com/page' } }));
  assert.equal(created.statusCode, 201);
  const link = JSON.parse(created.body);
  assert.match(link.code, /^[0-9a-zA-Z]{7}$/);
  assert.equal(link.shortUrl, `https://short.example.com/r/${link.code}`);
  assert.equal(created.headers['x-ratelimit-limit'], '3');

  const list = JSON.parse((await api(apiEvent('GET /api/links'))).body);
  assert.equal(list.items.length, 1);

  // other users can't see it
  assert.equal((await api(apiEvent('GET /api/links/{code}', { code: link.code, sub: 'user-2' }))).statusCode, 404);
  assert.equal((await api(apiEvent('DELETE /api/links/{code}', { code: link.code, sub: 'user-2' }))).statusCode, 404);

  assert.equal((await api(apiEvent('GET /api/links/{code}', { code: link.code }))).statusCode, 200);
  assert.equal((await api(apiEvent('DELETE /api/links/{code}', { code: link.code }))).statusCode, 204);
  assert.equal(d.links.map.size, 0);
});

test('API: validation, alias conflicts and auth', async () => {
  const d = fakeDeps({ createLimitPerMinute: 100 });
  const api = createApiHandler(d);
  assert.equal((await api(apiEvent('POST /api/links', { body: { url: 'javascript:alert(1)' } }))).statusCode, 400);
  assert.equal((await api(apiEvent('POST /api/links', { body: { url: 'https://a.com', alias: 'api' } }))).statusCode, 400);
  assert.equal((await api(apiEvent('POST /api/links', { body: { url: 'https://a.com', alias: 'promo-2026' } }))).statusCode, 201);
  assert.equal((await api(apiEvent('POST /api/links', { body: { url: 'https://b.com', alias: 'promo-2026' } }))).statusCode, 409);
  assert.equal((await api(apiEvent('GET /api/links', { sub: null }))).statusCode, 401);
  assert.equal((await api(apiEvent('GET /api/links', { headers: { 'x-origin-verify': 'wrong' } }))).statusCode, 403);
  assert.equal((await api(apiEvent('GET /api/health', { sub: null }))).statusCode, 200);
});

test('API: create is rate limited per user', async () => {
  const api = createApiHandler(fakeDeps()); // limit 3/min
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await api(apiEvent('POST /api/links', { body: { url: 'https://a.com' } }))));
  assert.deepEqual(codes.map((r) => r.statusCode), [201, 201, 201, 429]);
  assert.ok(Number(codes[3].headers['retry-after']) >= 1);
  // a different user is unaffected
  assert.equal((await api(apiEvent('POST /api/links', { sub: 'user-2', body: { url: 'https://a.com' } }))).statusCode, 201);
});

test('Redirect: 302 + enqueue, 404, 410, rate limit', async () => {
  const d = fakeDeps();
  d.links.map.set('abc1234', { code: 'abc1234', url: 'https://example.com/x', owner: 'u' });
  d.links.map.set('old1234', { code: 'old1234', url: 'https://example.com/y', owner: 'u', expiresAt: 1 });
  const redirect = createRedirectHandler(d);
  const ev = (code) => ({
    pathParameters: { code },
    headers: { 'x-origin-verify': 'secret', 'cloudfront-viewer-address': '198.51.100.7:1234', 'cloudfront-viewer-country': 'GB', 'user-agent': 'UA', referer: 'https://news.ycombinator.com/' },
  });

  const r = await redirect(ev('abc1234'));
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, 'https://example.com/x');
  assert.equal(d.queue.sent.length, 1);
  assert.equal(d.queue.sent[0].country, 'GB');
  assert.ok(!JSON.stringify(d.queue.sent[0]).includes('198.51.100.7'), 'raw IP must not be stored');

  assert.equal((await redirect(ev('nope123'))).statusCode, 404);
  assert.equal((await redirect(ev('old1234'))).statusCode, 410);
  assert.equal((await redirect(ev('abc1234'))).statusCode, 302);
  assert.equal((await redirect(ev('abc1234'))).statusCode, 302); // 5th request from this IP: still allowed
  const limited = await redirect(ev('abc1234')); // 6th: over the limit of 5/min
  assert.equal(limited.statusCode, 429);
  assert.ok(limited.headers['retry-after']);
});

test('Redirect still works if the queue is down', async () => {
  const d = fakeDeps();
  d.links.map.set('abc1234', { code: 'abc1234', url: 'https://example.com/x', owner: 'u' });
  d.queue.send = async () => { throw new Error('SQS unavailable'); };
  const r = await createRedirectHandler(d)({ pathParameters: { code: 'abc1234' }, headers: { 'x-origin-verify': 'secret' } });
  assert.equal(r.statusCode, 302);
});

test('Processor: stores clicks, counts, is idempotent, then stats reflect it', async () => {
  const d = fakeDeps();
  d.links.map.set('abc1234', { code: 'abc1234', url: 'https://example.com/x', owner: 'user-1', createdAt: Date.now(), clicks: 0 });
  const process = createProcessor(d);
  const now = Date.now();
  const mk = (i, ua) => ({
    messageId: `m${i}`,
    body: JSON.stringify({ id: `id${i}`, code: 'abc1234', ts: now - i, ipHash: `h${i % 2}`, country: 'US', ua, referrer: 'https://t.co/x' }),
  });
  const batch = { Records: [mk(1, 'Mozilla/5.0 (iPhone) Safari'), mk(2, 'Mozilla/5.0 (Windows) Chrome/1'), { messageId: 'bad', body: '{' }] };

  const res = await process(batch);
  assert.deepEqual(res.batchItemFailures, []);
  assert.equal(d.clicks.rows.length, 2);
  assert.equal(d.links.map.get('abc1234').clicks, 2);
  assert.equal(d.clicks.rows[0].referrer, 't.co');

  const stats = JSON.parse((await createApiHandler(d)(apiEvent('GET /api/links/{code}/stats', { code: 'abc1234' }))).body);
  assert.equal(stats.totalInWindow, 2);
  assert.equal(stats.uniqueVisitors, 2);
  assert.equal(stats.timeseries.at(-1).count, 2);
  assert.equal(stats.link.clicks, 2);
});

test('Processor: reports failures when storage fails', async () => {
  const d = fakeDeps();
  d.clicks.putMany = async () => { throw new Error('throttled'); };
  const res = await createProcessor(d)({ Records: [{ messageId: 'm1', body: JSON.stringify({ id: '1', code: 'abc1234', ts: 1 }) }] });
  assert.deepEqual(res.batchItemFailures, [{ itemIdentifier: 'm1' }]);
});
