// In-memory stand-ins for DynamoDB/SQS so handlers can be tested without AWS.
export function fakeDeps(overrides = {}) {
  const linkMap = new Map();
  const clickRows = [];
  const counters = new Map();
  const sent = [];

  const links = {
    map: linkMap,
    async get(code) { return linkMap.get(code); },
    async putNew(item) { if (linkMap.has(item.code)) return false; linkMap.set(item.code, { ...item }); return true; },
    async listByOwner(owner) {
      return { items: [...linkMap.values()].filter((l) => l.owner === owner).sort((a, b) => b.createdAt - a.createdAt) };
    },
    async deleteOwned(code, owner) {
      const l = linkMap.get(code); if (!l || l.owner !== owner) return false; linkMap.delete(code); return true;
    },
    async addClicks(code, n, last) {
      const l = linkMap.get(code); if (!l) return null;
      l.clicks = (l.clicks || 0) + n; l.lastClickAt = last;
      return { owner: l.owner, clicks: l.clicks };
    },
  };
  const clicks = {
    rows: clickRows,
    async putMany(items) {
      for (const it of items) {
        const i = clickRows.findIndex((r) => r.code === it.code && r.sk === it.sk);
        if (i >= 0) clickRows[i] = it; else clickRows.push(it);
      }
    },
    async queryRecent(code, since) { return { items: clickRows.filter((r) => r.code === code && r.ts >= since), truncated: false }; },
  };
  const rateLimit = { async increment(key) { const n = (counters.get(key) || 0) + 1; counters.set(key, n); return n; } };
  const queue = { sent, async send(m) { sent.push(m); } };
  const config = {
    publicBase: 'https://short.example.com',
    selfHosts: ['short.example.com'],
    originSecret: 'secret',
    ipSalt: 'salt',
    createLimitPerMinute: 3,
    redirectLimitPerMinute: 5,
    clickRetentionDays: 90,
  };
  return { links, clicks, rateLimit, queue, config: { ...config, ...overrides } };
}

export function apiEvent(routeKey, { sub = 'user-1', body, code, query, headers = {} } = {}) {
  const [, path] = routeKey.split(' ');
  return {
    routeKey,
    rawPath: path.replace('{code}', code || ''),
    headers: { 'x-origin-verify': 'secret', ...headers },
    pathParameters: code ? { code } : undefined,
    queryStringParameters: query,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { http: { sourceIp: '203.0.113.9' }, authorizer: sub ? { jwt: { claims: { sub } } } : undefined },
  };
}
