import { emitMetric, log } from '../lib/metrics.mjs';

/**
 * WebSocket API handler ($connect / $disconnect) for the live click counter.
 * $connect checks the Cognito access token (query string, since browsers cannot set headers on
 * a WebSocket) and the Origin header, then records connectionId -> owner so the click processor
 * can push updates to the owner's open dashboards.
 */
export function createWsHandler({ connections, verifyToken, config, now = () => Date.now() }) {
  return async function handler(event) {
    const ctx = event.requestContext || {};
    const id = ctx.connectionId;

    if (ctx.routeKey === '$connect') {
      const origin = (event.headers || {}).Origin || (event.headers || {}).origin || '';
      if (config.publicBase && origin !== config.publicBase) {
        emitMetric('LiveRejected');
        return { statusCode: 403, body: 'forbidden origin' };
      }
      let claims;
      try {
        claims = await verifyToken((event.queryStringParameters || {}).token);
      } catch (e) {
        log('warn', 'live connect rejected', { err: e.message });
        emitMetric('LiveRejected');
        return { statusCode: 401, body: 'unauthorized' };
      }
      // Expire the record with the token; a stale row is also cleaned up on the first failed push.
      const ttl = Math.min(claims.exp, Math.floor(now() / 1000) + 2 * 3600);
      await connections.put({ connectionId: id, owner: claims.sub, ttl });
      emitMetric('LiveConnected');
      return { statusCode: 200 };
    }

    if (ctx.routeKey === '$disconnect') {
      await connections.remove(id);
      return { statusCode: 200 };
    }

    return { statusCode: 400, body: 'unsupported route' };
  };
}
