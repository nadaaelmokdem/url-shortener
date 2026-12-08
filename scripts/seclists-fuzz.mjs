// Feeds SecLists payloads to MicroURL's real handlers (in-memory fakes: no AWS, no network).
// Usage: git clone --depth 1 --filter=blob:none --sparse https://github.com/danielmiessler/SecLists.git /tmp/SecLists
//        (cd /tmp/SecLists && git sparse-checkout set Fuzzing)
//        node scripts/seclists-fuzz.mjs /tmp/SecLists
import { readFileSync } from 'node:fs';
import { createApiHandler } from '../src/app/api.mjs';
import { createRedirectHandler } from '../src/app/redirect.mjs';
import { validateTargetUrl } from '../src/lib/validate.mjs';
import { fakeDeps, apiEvent } from '../test/fakes.mjs';

const SL = process.argv[2];
console.log = () => {}; // silence EMF metric logs
const out = (...a) => process.stdout.write(a.join(' ') + '\n');

const lists = [
  'Fuzzing/XSS/human-friendly/XSS-Jhaddix.txt',
  'Fuzzing/XSS/human-friendly/XSS-RSNAKE.txt',
  'Fuzzing/XSS/human-friendly/XSS-Cheat-Sheet-PortSwigger.txt',
  'Fuzzing/Databases/SQLi/Generic-SQLi.txt',
  'Fuzzing/Databases/SQLi/SQLi-Polyglots.txt',
  'Fuzzing/Databases/SQLi/NoSQL.txt',
  'Fuzzing/LFI/LFI-Jhaddix.txt',
  'Fuzzing/command-injection-commix.txt',
  'Fuzzing/FormatString-Jhaddix.txt',
  'Fuzzing/template-engines-special-vars.txt',
  'Fuzzing/big-list-of-naughty-strings.txt',
  'Fuzzing/Unicode.txt',
  'Fuzzing/Metacharacters.fuzzdb.txt',
];
const payloads = [];
for (const f of lists) {
  const lines = readFileSync(`${SL}/${f}`, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  payloads.push(...lines);
  out(`loaded ${String(lines.length).padStart(5)}  ${f}`);
}
out(`total payloads: ${payloads.length}\n`);

const d = fakeDeps({ createLimitPerMinute: 1e9, redirectLimitPerMinute: 1e9 });
const api = createApiHandler(d);
const redirect = createRedirectHandler(d);
const tally = {};
const problems = [];
const bump = (k, status) => { tally[k] ||= {}; tally[k][status] = (tally[k][status] || 0) + 1; };

async function call(kind, fn, ev, p) {
  try {
    const r = await fn(ev);
    bump(kind, r.statusCode);
    if (r.statusCode >= 500) problems.push({ kind, p, status: r.statusCode, body: r.body });
    return r;
  } catch (e) {
    bump(kind, 'THREW');
    problems.push({ kind, p, err: e.message });
    return null;
  }
}

for (const p of payloads) {
  // 1. payload as the whole destination URL
  const a = await call('url=<payload>', api, apiEvent('POST /api/links', { body: { url: p } }), p);
  if (a?.statusCode === 201) {
    const link = JSON.parse(a.body);
    if (!/^https?:\/\//i.test(link.url)) problems.push({ kind: 'accepted non-http url', p, url: link.url });
  }
  // 2. payload inside a valid URL's query string
  await call('url=https://x/?q=<payload>', api, apiEvent('POST /api/links', { body: { url: `https://example.com/?q=${p}` } }), p);
  // 3. payload as custom alias and as title
  const al = await call('alias=<payload>', api, apiEvent('POST /api/links', { body: { url: 'https://example.com', alias: p } }), p);
  if (al?.statusCode === 201) {
    const code = JSON.parse(al.body).code;
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(code)) problems.push({ kind: 'alias outside charset', p, code });
  }
  await call('title=<payload>', api, apiEvent('POST /api/links', { body: { url: 'https://example.com', title: p } }), p);
  // 4. payload as a short code on the public redirect and on the stats endpoint
  const rd = await call('GET /r/<payload>', redirect, {
    routeKey: 'GET /r/{code}', rawPath: `/r/${p}`, pathParameters: { code: p },
    headers: { 'x-origin-verify': 'secret', 'user-agent': 'fuzz' }, requestContext: { http: { sourceIp: '203.0.113.9', method: 'GET' } },
  }, p);
  if (rd?.statusCode === 302 && !/^https?:\/\//i.test(rd.headers?.location || rd.headers?.Location || '')) {
    problems.push({ kind: 'redirect to non-http', p, loc: rd.headers });
  }
  await call('stats code=<payload>', api, apiEvent('GET /api/links/{code}/stats', { code: p }), p);
}

// 5. Redirects: every created link must point at http(s), never javascript:/data:/file:
for (const l of d.links.map.values()) {
  if (!/^https?:\/\//i.test(l.url)) problems.push({ kind: 'stored non-http url', url: l.url });
}

out('status codes per test (payload count each):');
for (const [k, v] of Object.entries(tally)) out(`  ${k.padEnd(26)} ${JSON.stringify(v)}`);
out(`\nlinks stored: ${d.links.map.size}`);

// 6. Private-address filter bypasses (the filter exists so short links can't point users at intranet hosts)
const bypasses = [
  'http://127.0.0.1', 'http://2130706433', 'http://0x7f000001', 'http://0177.0.0.1', 'http://127.1',
  'http://0.0.0.0', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]', 'http://[0:0:0:0:0:ffff:127.0.0.1]',
  'http://169.254.169.254/latest/meta-data/', 'http://[fd00::1]', 'http://localhost.', 'http://LOCALHOST',
  'http://100.64.0.1', 'http://[::]', 'http://192.168.1.1.nip.io', 'http://127.0.0.1.nip.io',
];
out('\nprivate-address filter:');
for (const u of bypasses) {
  const r = validateTargetUrl(u);
  out(`  ${r.error ? 'blocked ' : 'ALLOWED '} ${u.padEnd(42)} ${r.error ? '' : '-> ' + r.url}`);
}

out(`\nproblems: ${problems.length}`);
for (const pr of problems.slice(0, 25)) out('  ' + JSON.stringify(pr).slice(0, 300));
