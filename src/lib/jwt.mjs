import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

/**
 * Verifies a Cognito access token (RS256) without any dependency:
 * signature against the user pool's JWKS, issuer, client, token_use and expiry.
 * Used by the WebSocket $connect handler, where API Gateway's JWT authorizer is not available.
 */
export function createCognitoVerifier({ region, userPoolId, clientId, fetchJwks = defaultFetch, now = () => Date.now() }) {
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  let keys = null; // kid -> KeyObject, cached for the life of the Lambda container

  async function keyFor(kid) {
    if (!keys || !keys.has(kid)) {
      const jwks = await fetchJwks(`${issuer}/.well-known/jwks.json`);
      keys = new Map(jwks.keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
    }
    return keys.get(kid);
  }

  return async function verifyToken(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('malformed token');
    const [h, p, s] = parts;
    const header = JSON.parse(Buffer.from(h, 'base64url').toString());
    if (header.alg !== 'RS256') throw new Error('unexpected alg');
    const key = await keyFor(header.kid);
    if (!key) throw new Error('unknown key');
    const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
    if (!ok) throw new Error('bad signature');

    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (claims.iss !== issuer) throw new Error('wrong issuer');
    if (claims.token_use !== 'access') throw new Error('not an access token');
    if (claims.client_id !== clientId) throw new Error('wrong client');
    if (!claims.exp || claims.exp * 1000 <= now()) throw new Error('expired');
    if (!claims.sub) throw new Error('no subject');
    return claims;
  };
}

async function defaultFetch(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`jwks ${r.status}`);
  return r.json();
}
