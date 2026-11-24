import { createHash, randomUUID } from 'node:crypto';
import { isValidCode } from '../lib/shortcode.mjs';
import { checkRateLimit, rateLimitHeaders } from '../lib/ratelimit.mjs';
import { header, clientIp, fromTrustedOrigin } from '../lib/http.mjs';
import { emitMetric, log } from '../lib/metrics.mjs';

const html = (statusCode, title, msg, headers = {}) => ({
  statusCode,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers },
  body: `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
    `<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
    `<h1>${title}</h1><p>${msg}</p><p><a href="/">Go to the shortener</a></p></body>`,
});

/**
 * Public hot path: GET /r/{code}.
 * Looks up the link, enqueues a click event (SQS) and redirects. The write-heavy analytics work
 * happens asynchronously in the click processor so redirects stay fast under load.
 */
export function createRedirectHandler(deps) {
  const { links, rateLimit, queue, config } = deps;

  return async function handler(event) {
    if (!fromTrustedOrigin(event, config.originSecret)) return html(403, 'Forbidden', 'Direct access is not allowed.');

    const code = event.pathParameters?.code;
    if (!isValidCode(code)) return html(404, 'Link not found', 'This short link does not exist.');

    const ip = clientIp(event);
    const ipHash = createHash('sha256').update(config.ipSalt + ip).digest('hex').slice(0, 32);

    try {
      // Rate limit and lookup run in parallel to keep latency low.
      const [rl, link] = await Promise.all([
        checkRateLimit(rateLimit, { scope: 'redir', id: ipHash, limit: config.redirectLimitPerMinute }),
        links.get(code),
      ]);

      if (!rl.allowed) {
        emitMetric('RateLimited', 1, 'Count', { Route: 'redirect' });
        return html(429, 'Slow down', 'Too many requests from your network. Try again shortly.', rateLimitHeaders(rl));
      }
      if (!link) {
        emitMetric('RedirectNotFound');
        return html(404, 'Link not found', 'This short link does not exist.');
      }
      if (link.expiresAt && link.expiresAt * 1000 < Date.now()) {
        emitMetric('RedirectExpired');
        return html(410, 'Link expired', 'This short link has expired.');
      }

      const click = {
        id: randomUUID(),
        code,
        ts: Date.now(),
        ipHash, // raw IP is never stored
        country: header(event, 'cloudfront-viewer-country') || 'unknown',
        ua: (header(event, 'user-agent') || '').slice(0, 300),
        referrer: (header(event, 'referer') || '').slice(0, 500),
      };
      try {
        await queue.send(click);
      } catch (e) {
        // Analytics must never break the redirect itself.
        log('error', 'failed to enqueue click', { code, err: e.message });
        emitMetric('ClickEnqueueFailed');
      }

      emitMetric('RedirectServed');
      return {
        statusCode: 302, // 302 (not 301) so browsers don't cache and every click is counted
        headers: { location: link.url, 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer-when-downgrade' },
        body: '',
      };
    } catch (e) {
      log('error', 'redirect failed', { code, err: e.message, stack: e.stack });
      emitMetric('RedirectError');
      return html(500, 'Something went wrong', 'Please try again.');
    }
  };
}
