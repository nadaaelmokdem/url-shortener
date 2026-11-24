import { generateCode, validateAlias, isValidCode } from '../lib/shortcode.mjs';
import { validateTargetUrl, validateExpiry } from '../lib/validate.mjs';
import { checkRateLimit, rateLimitHeaders } from '../lib/ratelimit.mjs';
import { aggregateClicks } from '../lib/stats.mjs';
import { json, error, parseBody, fromTrustedOrigin, clientIp } from '../lib/http.mjs';
import { emitMetric, log } from '../lib/metrics.mjs';

function presentLink(item, publicBase) {
  return {
    code: item.code,
    shortUrl: `${publicBase}/r/${item.code}`,
    url: item.url,
    clicks: item.clicks || 0,
    createdAt: new Date(item.createdAt).toISOString(),
    lastClickAt: item.lastClickAt ? new Date(item.lastClickAt).toISOString() : null,
    expiresAt: item.expiresAt ? new Date(item.expiresAt * 1000).toISOString() : null,
    title: item.title || null,
  };
}

/**
 * Authenticated management API, routed by API Gateway (JWT authorizer validates the Cognito token
 * before this code runs; we only read the verified claims).
 */
export function createApiHandler(deps) {
  const { links, clicks, rateLimit, config } = deps;

  async function createLink(event, user) {
    const rl = await checkRateLimit(rateLimit, { scope: 'create', id: user, limit: config.createLimitPerMinute });
    const rlh = rateLimitHeaders(rl);
    if (!rl.allowed) {
      emitMetric('RateLimited', 1, 'Count', { Route: 'create' });
      return error(429, 'Too many links created, slow down', rlh);
    }

    let body;
    try { body = parseBody(event); } catch { return error(400, 'Invalid JSON body', rlh); }

    const v = validateTargetUrl(body.url, config.selfHosts);
    if (v.error) return error(400, v.error, rlh);
    const exp = validateExpiry(body.expiresAt);
    if (exp.error) return error(400, exp.error, rlh);
    const title = typeof body.title === 'string' ? body.title.slice(0, 120) : undefined;

    const base = { url: v.url, owner: user, createdAt: Date.now(), clicks: 0, expiresAt: exp.expiresAt, title };

    if (body.alias) {
      const aliasErr = validateAlias(body.alias);
      if (aliasErr) return error(400, aliasErr, rlh);
      const ok = await links.putNew({ ...base, code: body.alias });
      if (!ok) return error(409, 'Alias already in use', rlh);
      emitMetric('LinkCreated');
      return json(201, presentLink({ ...base, code: body.alias }, config.publicBase), rlh);
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateCode();
      if (await links.putNew({ ...base, code })) {
        emitMetric('LinkCreated');
        return json(201, presentLink({ ...base, code }, config.publicBase), rlh);
      }
    }
    log('error', 'could not allocate code after 5 attempts');
    return error(503, 'Could not allocate a short code, try again', rlh);
  }

  async function listLinks(event, user) {
    let cursor;
    const c = event.queryStringParameters?.cursor;
    if (c) {
      try { cursor = JSON.parse(Buffer.from(c, 'base64url').toString()); } catch { return error(400, 'bad cursor'); }
      if (cursor.owner !== user) return error(400, 'bad cursor');
    }
    const limit = Math.min(100, Math.max(1, Number(event.queryStringParameters?.limit) || 50));
    const r = await links.listByOwner(user, { limit, cursor });
    return json(200, {
      items: r.items.map((i) => presentLink(i, config.publicBase)),
      cursor: r.cursor ? Buffer.from(JSON.stringify(r.cursor)).toString('base64url') : null,
    });
  }

  async function getOwned(code, user) {
    if (!isValidCode(code)) return { res: error(400, 'Invalid code') };
    const item = await links.get(code);
    // 404 (not 403) for other users' links so codes can't be enumerated.
    if (!item || item.owner !== user) return { res: error(404, 'Link not found') };
    return { item };
  }

  async function getLink(code, user) {
    const { item, res } = await getOwned(code, user);
    return res || json(200, presentLink(item, config.publicBase));
  }

  async function getStats(event, code, user) {
    const { item, res } = await getOwned(code, user);
    if (res) return res;
    const days = Math.min(90, Math.max(1, Number(event.queryStringParameters?.days) || 30));
    const since = Date.now() - days * 86400_000;
    const r = await clicks.queryRecent(code, since);
    return json(200, {
      link: presentLink(item, config.publicBase),
      days,
      truncated: r.truncated,
      ...aggregateClicks(r.items, { days }),
    });
  }

  async function deleteLink(code, user) {
    if (!isValidCode(code)) return error(400, 'Invalid code');
    const ok = await links.deleteOwned(code, user);
    if (!ok) return error(404, 'Link not found');
    emitMetric('LinkDeleted');
    return { statusCode: 204, headers: { 'cache-control': 'no-store' }, body: '' };
  }

  return async function handler(event) {
    if (!fromTrustedOrigin(event, config.originSecret)) return error(403, 'Forbidden');
    const route = event.routeKey;
    if (route === 'GET /api/health') return json(200, { ok: true, time: new Date().toISOString() });

    const user = event.requestContext?.authorizer?.jwt?.claims?.sub;
    if (!user) return error(401, 'Unauthorized');
    const code = event.pathParameters?.code;

    try {
      switch (route) {
        case 'POST /api/links': return await createLink(event, user);
        case 'GET /api/links': return await listLinks(event, user);
        case 'GET /api/links/{code}': return await getLink(code, user);
        case 'GET /api/links/{code}/stats': return await getStats(event, code, user);
        case 'DELETE /api/links/{code}': return await deleteLink(code, user);
        default: return error(404, 'Not found');
      }
    } catch (e) {
      log('error', 'unhandled', { route, err: e.message, stack: e.stack, ip: clientIp(event) });
      emitMetric('ApiError');
      return error(500, 'Internal error');
    }
  };
}
