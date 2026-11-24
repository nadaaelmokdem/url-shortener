/**
 * Fixed-window rate limiter backed by an atomic DynamoDB counter.
 * Each (scope, id, window) gets its own item; items expire through DynamoDB TTL.
 *
 * `store.increment(key, ttlEpochSeconds)` must atomically add 1 and return the new count.
 */
export function windowKey(scope, id, windowSeconds, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds;
  return { key: `${scope}#${id}#${windowStart}`, windowStart, resetAt: windowStart + windowSeconds };
}

export async function checkRateLimit(store, { scope, id, limit, windowSeconds = 60, nowMs = Date.now() }) {
  const { key, resetAt } = windowKey(scope, id, windowSeconds, nowMs);
  // Keep the item a little past its window so late reads still see it, then let TTL delete it.
  const count = await store.increment(key, resetAt + 60);
  const nowSec = Math.floor(nowMs / 1000);
  return {
    allowed: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfter: Math.max(1, resetAt - nowSec),
    resetAt,
  };
}

export function rateLimitHeaders(r) {
  return {
    'x-ratelimit-limit': String(r.limit),
    'x-ratelimit-remaining': String(r.remaining),
    'x-ratelimit-reset': String(r.resetAt),
    ...(r.allowed ? {} : { 'retry-after': String(r.retryAfter) }),
  };
}
