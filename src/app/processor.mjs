import { parseUserAgent, referrerHost } from '../lib/useragent.mjs';
import { emitMetric, log } from '../lib/metrics.mjs';

/**
 * SQS consumer: enriches raw click events, stores them, and bumps per-link counters.
 * Uses partial batch responses so one bad message doesn't make the whole batch retry.
 */
export function createProcessor(deps) {
  const { links, clicks, config, live } = deps;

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

    const updates = new Map(); // owner -> [{ code, clicks, lastClickAt }]
    for (const [code, agg] of counts) {
      try {
        const res = await links.addClicks(code, agg.n, agg.last);
        if (res?.owner) {
          const list = updates.get(res.owner) || [];
          list.push({ code, clicks: res.clicks, added: agg.n, lastClickAt: agg.last });
          updates.set(res.owner, list);
        }
      } catch (e) {
        log('error', 'counter update failed', { code, err: e.message });
        failures.push(...agg.msgIds.map((itemIdentifier) => ({ itemIdentifier })));
      }
    }

    if (live && updates.size) await pushLive(live, updates);

    emitMetric('ClickProcessed', rows.length);
    return { batchItemFailures: failures };
  };
}

/**
 * Best-effort push of new click totals to each owner's open dashboards (WebSocket).
 * Never throws: the clicks are already stored, and a missed live update only means the
 * dashboard shows the new number on its next refresh.
 */
async function pushLive(live, updates) {
  let sent = 0;
  for (const [owner, items] of updates) {
    try {
      const ids = await live.connections.listByOwner(owner);
      await Promise.all(ids.map(async (id) => {
        const ok = await live.post(id, { type: 'clicks', items });
        if (ok) sent++; else await live.connections.remove(id); // closed tab: forget it
      }));
    } catch (e) {
      log('warn', 'live push failed', { err: e.message });
      emitMetric('LivePushFailed');
    }
  }
  if (sent) emitMetric('LivePushSent', sent);
}
