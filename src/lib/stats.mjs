/** Aggregates raw click items into dashboard-ready series. */
export function aggregateClicks(items, { days = 30, nowMs = Date.now() } = {}) {
  const byDay = new Map();
  for (let i = days - 1; i >= 0; i--) {
    byDay.set(new Date(nowMs - i * 86400_000).toISOString().slice(0, 10), 0);
  }
  const tally = { countries: {}, referrers: {}, devices: {}, browsers: {}, os: {} };
  const bump = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };
  const visitors = new Set();
  let bots = 0;

  for (const c of items) {
    const day = new Date(c.ts).toISOString().slice(0, 10);
    if (byDay.has(day)) byDay.set(day, byDay.get(day) + 1);
    bump(tally.countries, c.country || 'unknown');
    bump(tally.referrers, c.referrer || 'direct');
    bump(tally.devices, c.device || 'unknown');
    bump(tally.browsers, c.browser || 'other');
    bump(tally.os, c.os || 'other');
    if (c.ipHash) visitors.add(c.ipHash);
    if (c.device === 'bot') bots++;
  }

  const top = (obj, n = 10) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([key, count]) => ({ key, count }));

  return {
    totalInWindow: items.length,
    uniqueVisitors: visitors.size,
    botClicks: bots,
    timeseries: [...byDay].map(([date, count]) => ({ date, count })),
    countries: top(tally.countries),
    referrers: top(tally.referrers),
    devices: top(tally.devices),
    browsers: top(tally.browsers),
    os: top(tally.os),
  };
}
