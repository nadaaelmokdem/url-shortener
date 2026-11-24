/* global Chart, APP_CONFIG */
'use strict';

const cfg = window.APP_CONFIG;
const $ = (id) => document.getElementById(id);
const AUTH = `https://${cfg.cognitoDomain}`;
const REDIRECT_URI = `${location.origin}/`;
const charts = {};
let currentCode = null;

// ---------- Auth: Cognito Hosted UI, authorization code flow + PKCE (no client secret in the browser) ----------
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = (n = 64) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function login() {
  const verifier = randomString();
  const state = randomString(16);
  sessionStorage.setItem('pkce_verifier', verifier);
  sessionStorage.setItem('pkce_state', state);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const p = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: REDIRECT_URI,
    scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  location.assign(`${AUTH}/oauth2/authorize?${p}`);
}
window.login = login;

function logout() {
  sessionStorage.removeItem('tokens');
  const p = new URLSearchParams({ client_id: cfg.clientId, logout_uri: REDIRECT_URI });
  location.assign(`${AUTH}/logout?${p}`);
}

async function tokenRequest(params) {
  const r = await fetch(`${AUTH}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, ...params }),
  });
  if (!r.ok) throw new Error(`token endpoint ${r.status}`);
  const t = await r.json();
  return { ...t, expires_at: Date.now() + (t.expires_in - 60) * 1000 };
}

async function handleCallback() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code')) return;
  const expected = sessionStorage.getItem('pkce_state');
  history.replaceState({}, '', '/');
  if (q.get('state') !== expected) throw new Error('state mismatch');
  const tokens = await tokenRequest({
    grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT_URI,
    code_verifier: sessionStorage.getItem('pkce_verifier'),
  });
  sessionStorage.removeItem('pkce_verifier');
  sessionStorage.setItem('tokens', JSON.stringify(tokens));
}

async function accessToken() {
  let t = JSON.parse(sessionStorage.getItem('tokens') || 'null');
  if (!t) return null;
  if (Date.now() > t.expires_at) {
    if (!t.refresh_token) { sessionStorage.removeItem('tokens'); return null; }
    const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    t = { ...fresh, refresh_token: t.refresh_token };
    sessionStorage.setItem('tokens', JSON.stringify(t));
  }
  return t.access_token;
}

function idClaims() {
  const t = JSON.parse(sessionStorage.getItem('tokens') || 'null');
  if (!t?.id_token) return {};
  try { return JSON.parse(atob(t.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; }
}

// ---------- API ----------
async function api(path, opts = {}) {
  const token = await accessToken();
  if (!token) { showSignedOut(); throw new Error('Not signed in'); }
  const r = await fetch(`${cfg.apiBase}${path}`, {
    ...opts,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 401) { sessionStorage.removeItem('tokens'); showSignedOut(); throw new Error('Session expired'); }
  if (r.status === 204) return null;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = body.error || `Request failed (${r.status})`;
    throw new Error(r.status === 429 ? `${msg} (retry in ${r.headers.get('retry-after') || 60}s)` : msg);
  }
  return body;
}

// ---------- UI ----------
function showSignedOut() {
  $('welcome').hidden = false; $('app').hidden = true;
  $('login-btn').hidden = false; $('logout-btn').hidden = true; $('user-email').textContent = '';
}
function showSignedIn() {
  $('welcome').hidden = true; $('app').hidden = false;
  $('login-btn').hidden = true; $('logout-btn').hidden = false;
  $('user-email').textContent = idClaims().email || '';
}

function setMsg(text, kind = '') { const m = $('create-msg'); m.textContent = text; m.className = `msg ${kind}`; }

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) e.append(c);
  return e;
}

async function loadLinks() {
  const { items } = await api('/api/links?limit=100');
  const tbody = $('links');
  tbody.replaceChildren();
  $('empty').hidden = items.length > 0;
  for (const l of items) {
    const copy = el('button', { className: 'btn ghost small', textContent: 'Copy', onclick: async () => {
      await navigator.clipboard.writeText(l.shortUrl); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
    } });
    const stats = el('button', { className: 'btn ghost small', textContent: 'Stats', onclick: () => showStats(l.code) });
    const del = el('button', { className: 'btn ghost small danger', textContent: 'Delete', onclick: async () => {
      if (!confirm(`Delete ${l.shortUrl}?`)) return;
      await api(`/api/links/${encodeURIComponent(l.code)}`, { method: 'DELETE' });
      if (currentCode === l.code) $('stats').hidden = true;
      loadLinks();
    } });
    tbody.append(el('tr', {},
      el('td', {}, el('a', { href: l.shortUrl, target: '_blank', rel: 'noopener', textContent: `/r/${l.code}` })),
      el('td', { className: 'dest', title: l.url, textContent: l.title ? `${l.title} — ${l.url}` : l.url }),
      el('td', { className: 'num', textContent: l.clicks.toLocaleString() }),
      el('td', { textContent: new Date(l.createdAt).toLocaleDateString() }),
      el('td', { className: 'actions' }, copy, ' ', stats, ' ', del),
    ));
  }
}

const PALETTE = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#14b8a6', '#f97316', '#64748b', '#ec4899'];

function drawChart(id, type, labels, data, extra = {}) {
  charts[id]?.destroy();
  charts[id] = new Chart($(id), {
    type,
    data: { labels, datasets: [{ data, backgroundColor: type === 'line' ? 'rgba(79,70,229,.15)' : PALETTE, borderColor: type === 'line' ? '#4f46e5' : undefined, fill: type === 'line', tension: 0.3 }] },
    options: {
      maintainAspectRatio: type !== 'line' ? true : false,
      plugins: { legend: { display: type === 'doughnut' } },
      scales: type === 'doughnut' ? {} : { y: { beginAtZero: true, ticks: { precision: 0 } } },
      ...extra,
    },
  });
}

async function showStats(code) {
  currentCode = code;
  $('stats').hidden = false;
  $('stats-code').textContent = `/r/${code}`;
  const s = await api(`/api/links/${encodeURIComponent(code)}/stats?days=${$('stats-days').value}`);
  $('k-total').textContent = s.link.clicks.toLocaleString();
  $('k-window').textContent = s.totalInWindow.toLocaleString() + (s.truncated ? '+' : '');
  $('k-unique').textContent = s.uniqueVisitors.toLocaleString();
  $('k-bots').textContent = s.botClicks.toLocaleString();
  drawChart('c-time', 'line', s.timeseries.map((p) => p.date.slice(5)), s.timeseries.map((p) => p.count));
  drawChart('c-country', 'bar', s.countries.map((x) => x.key), s.countries.map((x) => x.count), { indexAxis: 'y' });
  drawChart('c-ref', 'bar', s.referrers.map((x) => x.key), s.referrers.map((x) => x.count), { indexAxis: 'y' });
  drawChart('c-device', 'doughnut', s.devices.map((x) => x.key), s.devices.map((x) => x.count));
  drawChart('c-browser', 'doughnut', s.browsers.map((x) => x.key), s.browsers.map((x) => x.count));
  $('stats').scrollIntoView({ behavior: 'smooth' });
}

async function onCreate(e) {
  e.preventDefault();
  setMsg('Creating…');
  try {
    const body = { url: $('url').value.trim() };
    if ($('alias').value.trim()) body.alias = $('alias').value.trim();
    if ($('title').value.trim()) body.title = $('title').value.trim();
    if ($('expires').value) body.expiresAt = new Date(`${$('expires').value}T23:59:59`).toISOString();
    const link = await api('/api/links', { method: 'POST', body: JSON.stringify(body) });
    setMsg(`Created ${link.shortUrl}`, 'ok');
    $('create-form').reset();
    loadLinks();
  } catch (err) {
    setMsg(err.message, 'err');
  }
}

async function init() {
  $('login-btn').onclick = login;
  $('logout-btn').onclick = logout;
  $('create-form').onsubmit = onCreate;
  $('refresh').onclick = () => { loadLinks(); if (currentCode) showStats(currentCode); };
  $('stats-days').onchange = () => currentCode && showStats(currentCode);
  try { await handleCallback(); } catch (err) { console.error(err); }
  if (await accessToken().catch(() => null)) {
    showSignedIn();
    loadLinks().catch((err) => setMsg(err.message, 'err'));
  } else {
    showSignedOut();
  }
}
init();
