// k6 load test for the URL shortener.
//
//   Scale test (proves serverless auto-scaling; raise redirect_limit_per_minute first, see README):
//     k6 run -e BASE_URL=https://dxxxx.cloudfront.net -e CODE=abc1234 loadtest/k6-redirect.js
//
//   Abuse test (proves rate limiting + fires the "rate-limited-spike" alarm):
//     k6 run -e MODE=abuse -e BASE_URL=... -e CODE=abc1234 loadtest/k6-redirect.js
//
//   Optional: -e TOKEN=<Cognito access token> to also exercise authenticated link creation.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL;
const MODE = __ENV.MODE || 'scale';
const TOKEN = __ENV.TOKEN;

const redirected = new Counter('redirect_302');
const limited = new Counter('rate_limited_429');
const redirectLatency = new Trend('redirect_latency', true);

const scenarios = {
  scale: {
    redirects: {
      executor: 'ramping-arrival-rate',
      exec: 'redirect',
      startRate: 10,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 600,
      stages: [
        { target: 50, duration: '1m' },   // warm-up
        { target: 200, duration: '2m' },  // ramp
        { target: 400, duration: '2m' },  // peak: ~400 redirects/s
        { target: 0, duration: '30s' },   // ramp-down
      ],
    },
    ...(TOKEN ? {
      creators: {
        executor: 'constant-arrival-rate', exec: 'create', rate: 5, timeUnit: '1s',
        duration: '5m', preAllocatedVUs: 10,
      },
    } : {}),
  },
  abuse: {
    flood: {
      executor: 'constant-arrival-rate', exec: 'redirect', rate: 50, timeUnit: '1s',
      duration: '3m', preAllocatedVUs: 50, maxVUs: 200,
    },
  },
};

export const options = {
  scenarios: scenarios[MODE],
  thresholds: MODE === 'scale'
    ? { http_req_failed: ['rate<0.01'], redirect_latency: ['p(95)<500'] }
    : { rate_limited_429: ['count>100'] }, // the limiter MUST kick in
};
http.setResponseCallback(http.expectedStatuses(200, 201, 302, 429));

export function setup() {
  if (!BASE) throw new Error('set -e BASE_URL=https://<cloudfront domain>');
  let code = __ENV.CODE;
  if (!code && TOKEN) {
    const r = http.post(`${BASE}/api/links`, JSON.stringify({ url: 'https://example.com/?from=k6', title: 'k6 load test' }),
      { headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } });
    code = r.json('code');
  }
  if (!code) throw new Error('set -e CODE=<short code> or -e TOKEN=<access token>');
  console.log(`mode=${MODE} target=${BASE}/r/${code}`);
  return { code };
}

const UAS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36',
];
const REFS = ['https://twitter.com/', 'https://www.linkedin.com/', 'https://news.ycombinator.com/', ''];

export function redirect(data) {
  const r = http.get(`${BASE}/r/${data.code}`, {
    redirects: 0,
    headers: { 'user-agent': UAS[__ITER % UAS.length], referer: REFS[__ITER % REFS.length] },
    tags: { name: 'redirect' },
  });
  if (r.status === 302) { redirected.add(1); redirectLatency.add(r.timings.duration); }
  if (r.status === 429) limited.add(1);
  check(r, { 'redirect or rate-limited': (res) => res.status === 302 || res.status === 429 });
}

export function create() {
  const r = http.post(`${BASE}/api/links`,
    JSON.stringify({ url: `https://example.com/item/${__VU}-${__ITER}` }),
    { headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, tags: { name: 'create' } });
  check(r, { 'created or limited': (res) => res.status === 201 || res.status === 429 });
  sleep(0.1);
}
