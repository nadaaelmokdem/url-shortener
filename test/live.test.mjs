import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createCognitoVerifier } from '../src/lib/jwt.mjs';
import { createWsHandler } from '../src/app/ws.mjs';
import { createProcessor } from '../src/app/processor.mjs';
import { fakeDeps } from './fakes.mjs';

console.log = () => {}; // silence EMF metric logs

const region = 'eu-north-1';
const userPoolId = 'eu-north-1_TEST';
const clientId = 'client-123';
const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function token(claims, { kid = 'k1', key = privateKey } = {}) {
  const head = b64({ alg: 'RS256', kid });
  const body = b64({ iss: issuer, token_use: 'access', client_id: clientId, sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}

const verifier = () => createCognitoVerifier({ region, userPoolId, clientId, fetchJwks: async () => jwks });

test('JWT: accepts a valid Cognito access token', async () => {
  const claims = await verifier()(token({}));
  assert.equal(claims.sub, 'user-1');
});

test('JWT: rejects forged, expired, wrong-client and id tokens', async () => {
  const v = verifier();
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(v(token({}, { key: other })), /bad signature/);
  await assert.rejects(v(token({ exp: Math.floor(Date.now() / 1000) - 5 })), /expired/);
  await assert.rejects(v(token({ client_id: 'someone-else' })), /wrong client/);
  await assert.rejects(v(token({ token_use: 'id' })), /not an access token/);
  await assert.rejects(v(token({ iss: 'https://evil.example.com' })), /wrong issuer/);
  await assert.rejects(v('not-a-token'), /malformed/);
});

function fakeConnections() {
  const rows = new Map();
  return {
    rows,
    async put(item) { rows.set(item.connectionId, item); },
    async remove(id) { rows.delete(id); },
    async listByOwner(owner) { return [...rows.values()].filter((r) => r.owner === owner).map((r) => r.connectionId); },
  };
}

test('WebSocket: $connect checks origin and token, $disconnect forgets the connection', async () => {
  const connections = fakeConnections();
  const ws = createWsHandler({ connections, verifyToken: verifier(), config: { publicBase: 'https://short.example.com' } });
  const ev = (routeKey, { origin = 'https://short.example.com', tok } = {}) => ({
    requestContext: { routeKey, connectionId: 'c1' },
    headers: { Origin: origin },
    queryStringParameters: tok ? { token: tok } : undefined,
  });

  assert.equal((await ws(ev('$connect', { origin: 'https://evil.example.com', tok: token({}) }))).statusCode, 403);
  assert.equal((await ws(ev('$connect'))).statusCode, 401);
  assert.equal(connections.rows.size, 0);

  assert.equal((await ws(ev('$connect', { tok: token({}) }))).statusCode, 200);
  assert.equal(connections.rows.get('c1').owner, 'user-1');

  assert.equal((await ws(ev('$disconnect'))).statusCode, 200);
  assert.equal(connections.rows.size, 0);
});

test('Processor: pushes new totals to the owner only, and drops closed connections', async () => {
  const d = fakeDeps();
  d.links.map.set('abc', { code: 'abc', owner: 'user-1', clicks: 4 });
  const connections = fakeConnections();
  await connections.put({ connectionId: 'open', owner: 'user-1' });
  await connections.put({ connectionId: 'closed', owner: 'user-1' });
  await connections.put({ connectionId: 'stranger', owner: 'user-2' });
  const posted = [];
  const live = { connections, post: async (id, msg) => { if (id === 'closed') return false; posted.push({ id, msg }); return true; } };

  const handler = createProcessor({ ...d, live });
  const rec = (i) => ({ messageId: `m${i}`, body: JSON.stringify({ code: 'abc', ts: 1700000000000 + i, id: `id${i}`, ua: '' }) });
  const res = await handler({ Records: [rec(1), rec(2)] });

  assert.deepEqual(res.batchItemFailures, []);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].id, 'open');
  assert.deepEqual(posted[0].msg.items[0], { code: 'abc', clicks: 6, added: 2, lastClickAt: 1700000000002 });
  assert.ok(!connections.rows.has('closed'));
  assert.ok(connections.rows.has('stranger'));
});

test('Processor: a failing live push never fails the click batch', async () => {
  const d = fakeDeps();
  d.links.map.set('abc', { code: 'abc', owner: 'user-1', clicks: 0 });
  const live = { connections: { listByOwner: async () => { throw new Error('ddb down'); } }, post: async () => true };
  const handler = createProcessor({ ...d, live });
  const res = await handler({ Records: [{ messageId: 'm1', body: JSON.stringify({ code: 'abc', ts: 1, id: 'x', ua: '' }) }] });
  assert.deepEqual(res.batchItemFailures, []);
  assert.equal(d.links.map.get('abc').clicks, 1);
});
