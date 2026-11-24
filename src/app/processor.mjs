import { parseUserAgent, referrerHost } from '../lib/useragent.mjs';
import { emitMetric, log } from '../lib/metrics.mjs';

/**
 * SQS consumer: enriches raw click events, stores them, and bumps per-link counters.
 * Uses partial batch responses so one bad message doesn't make the whole batch retry.
 */
export function createProcessor(deps) {
  const { links, clicks, config } = deps;

  return async function handler(event) {
    const failures = [];
    const rows = [];
    const counts = new Map(); // code -> { n, last, msgIds }

    for (const rec of event.Records || []) {
      try {
        const c = JSON.parse(rec.body);
        if (!c.code || !c.ts || !c.id) throw new Error('malformed click');
        const ua = parseUserAgent(c.ua);
        rows.push({
          code: c.code,
          sk: `${c.ts}#${c.id}`, // sort key: time-ordered, unique; also makes retries idempotent
          ts: c.ts,
          ipHash: c.ipHash,
          country: c.country,
          referrer: referrerHost(c.referrer),
          device: ua.device,
          browser: ua.browser,
          os: ua.os,
          ttl: Math.floor(c.ts / 1000) + config.clickRetentionDays * 86400,
        });
        const agg = counts.get(c.code) || { n: 0, last: 0, msgIds: [] };
        agg.n++; agg.last = Math.max(agg.last, c.ts); agg.msgIds.push(rec.messageId);
        counts.set(c.code, agg);
      } catch (e) {
        log('warn', 'dropping malformed click', { messageId: rec.messageId, err: e.message });
        emitMetric('ClickMalformed');
        // Malformed messages are dropped, not retried; they'd never succeed.
      }
    }

    try {
      await clicks.putMany(rows);
    } catch (e) {
      log('error', 'click batch write failed', { err: e.message });
      return { batchItemFailures: (event.Records || []).map((r) => ({ itemIdentifier: r.messageId })) };
    }

    for (const [code, agg] of counts) {
      try {
        await links.addClicks(code, agg.n, agg.last);
      } catch (e) {
        log('error', 'counter update failed', { code, err: e.message });
        failures.push(...agg.msgIds.map((itemIdentifier) => ({ itemIdentifier })));
      }
    }

    emitMetric('ClickProcessed', rows.length);
    return { batchItemFailures: failures };
  };
}
